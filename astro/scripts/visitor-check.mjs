// What a visitor gets once a pull request that turns flags on is live. pr-evidence and the evidence cards force the preview
// flags on, so neither shows the public page: this one serves the build as it ships, opens every page the opened flags' evidence
// entries name, on a phone and a desktop, and follows one link of each shape it finds. It fails on a page that does not
// answer 200, a missing section, a console error, sideways overflow on a phone, a section still in preview, words about Plus
// before it is on sale, and a link to a 404.
//
//   node scripts/visitor-check.mjs --base-astro ../base/astro --base http://127.0.0.1:4321 --out /tmp/visitor [--add /nba,/mbb]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DEVICES, launchOptions, loadChromium, newThemedContext, slugger } from './lib/browser.mjs';
import { evidenceRegistry } from './lib/evidence-registry.mjs';
import { failedAnswer, leaked, linkSamples, opened, soldColumns, soldData, soldEarly, unvisited, visits, withSwitches } from './lib/visitor-check.mjs';

const { values: opt } = parseArgs({ options: { 'base-astro': { type: 'string' }, base: { type: 'string' }, out: { type: 'string' }, add: { type: 'string', default: '' }, links: { type: 'string', default: '1500' }, count: { type: 'boolean' } } });
if (!opt['base-astro'] || (!opt.count && (!opt.base || !opt.out))) { console.error('needs --base-astro, --base and --out'); process.exit(2); }
const before = await evidenceRegistry(opt['base-astro']);
const now = await evidenceRegistry(fileURLToPath(new URL('..', import.meta.url)));
const flags = opened(before.FLAGS, now.FLAGS);
// just how many, for the workflow to skip the build when there are none
if (opt.count) { console.log(flags.length); process.exit(0); }
if (!flags.length) { console.log('no flag is turned on: nothing to visit'); process.exit(0); }
const manifest = withSwitches(before.FLAG_EVIDENCE);
const pages = visits(manifest, flags, opt.add.split(',').filter(Boolean), now.FLAGS['gop-plus'] === 'on');
const missed = unvisited(manifest, flags);
mkdirSync(opt.out, { recursive: true });
console.log(`${flags.length} flags turned on, ${pages.size} pages`);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const slug = slugger([...pages.keys()]);
const chromium = await loadChromium();
const browser = await chromium.launch(launchOptions());
const results = [], hrefs = new Map();

async function visit(route, wanted, device) {
    const context = await newThemedContext(browser, device, 'light', { deviceScaleFactor: 1 });
    const page = await context.newPage();
    const problems = [], errors = [];
    page.on('pageerror', (e) => errors.push(`script error: ${String(e.message).slice(0, 200)}`));
    // the page reports its own script errors (components/Scripts.astro), some of which never reach pageerror
    page.on('request', (r) => {
        if (!r.url().endsWith('/api/client-log')) return;
        let e = {};
        try { e = JSON.parse(r.postData() ?? '{}'); } catch {}
        if (e.type === 'js_error' && !String(e.name).startsWith('ResizeObserver loop')) errors.push(`script error: ${String(e.name).slice(0, 200)}`);
    });
    page.on('response', (r) => { const u = new URL(r.url()); if (u.origin === opt.base && failedAnswer(r.status(), u.pathname)) errors.push(`${r.status()} ${u.pathname}${u.search}`); });
    try {
        const res = await page.goto(opt.base + route, { waitUntil: 'load', timeout: 90_000 });
        const html = await res.text();
        // to the end and back, so the islands below the fold hydrate before anything is judged
        await page.evaluate(async () => { for (let y = 0; y < document.body.scrollHeight; y += innerHeight) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } scrollTo(0, 0); });
        await page.waitForTimeout(1200);
        if (res.status() !== 200) problems.push(`HTTP ${res.status()}`);
        const seen = await page.evaluate(() => ({
            roots: [...document.querySelectorAll('[data-flag]')].map((e) => e.dataset.flag),
            heads: [...document.querySelectorAll('th')].map((e) => e.textContent ?? ''),
            text: document.body.innerText, over: document.documentElement.scrollWidth - innerWidth,
            links: [...document.querySelectorAll('a[href]')].map((a) => a.href), head: `${document.title} ${document.querySelector('meta[name="description"]')?.getAttribute('content') ?? ''}`,
        }));
        for (const { flag, selector } of wanted) if (!(await page.$(selector))) problems.push(`no ${flag} section (${selector})`);
        const out = leaked(seen.roots, now.FLAGS, now.PLUS);
        if (out.length) problems.push(`not open to visitors, shown anyway: ${out.join(', ')}`);
        const sold = soldColumns(route, seen.heads, now.FLAGS);
        if (sold.length) problems.push(`Plus columns: ${sold.join(', ')}`);
        const data = soldData(route, html, now.FLAGS);
        if (data.length) problems.push(`Plus numbers in the page's data: ${data.join(', ')}`);
        for (const words of soldEarly(`${seen.head} ${seen.text}`, now.FLAGS)) problems.push(`says "${words}"`);
        if (/\b(undefined|NaN)\b/.test(seen.text)) problems.push('prints undefined or NaN');
        if (device.name === 'mobile' && seen.over > 1) problems.push(`${seen.over}px wider than the phone`);
        for (const l of seen.links) if (l.startsWith(opt.base + '/') && !hrefs.has(l.slice(opt.base.length))) hrefs.set(l.slice(opt.base.length), route);
        await page.screenshot({ path: join(opt.out, `${slug(route)}-${device.name}.jpg`), type: 'jpeg', quality: 60, fullPage: device.name === 'mobile' });
    } catch (e) { problems.push(`did not load: ${String(e.message).split('\n')[0]}`); }
    await context.close();
    return [...problems, ...new Set(errors)];
}

for (const [route, wanted] of pages) {
    results.push(...await Promise.all(DEVICES.map(async (device) => {
        let problems = await visit(route, wanted, device);
        // the Data API paces a fast runner: one more try before a page counts as broken
        if (problems.length) { await wait(15_000); problems = await visit(route, wanted, device); }
        console.log(`${problems.length ? 'FAIL' : 'ok  '} ${device.name.padEnd(7)} ${route}${problems.length ? ` — ${problems.join('; ')}` : ''}`);
        return { route, device: device.name, problems };
    })));
    await wait(700);
}
await browser.close();

// one link of each shape, from every page visited; a redirect counts as what it lands on, unless that is another site
const dead = [];
const shapes = linkSamples([...hrefs.keys()].filter((h) => !/^\/(admin|account)(\/|$)/.test(h)));
const samples = shapes.slice(0, Number(opt.links));
for (const href of samples) {
    const get = () => fetch(opt.base + href, { signal: AbortSignal.timeout(90_000) }).then((r) => { r.body?.cancel(); return new URL(r.url).origin === opt.base ? r.status : 200; }, () => 0);
    let status = await get();
    if (status === 0 || status >= 400) { await wait(8000); status = await get(); }
    if (status === 0 || status >= 400) { dead.push({ href, status, from: hrefs.get(href) }); console.log(`LINK ${status} ${href} (on ${hrefs.get(href)})`); }
    await wait(300);
}
const bad = results.filter((r) => r.problems.length);
writeFileSync(join(opt.out, 'result.json'), JSON.stringify({ flags, pages: pages.size, results, links: samples.length, linkShapes: shapes.length, missed, dead }, null, 1));
const md = [`## Visitor check: ${flags.length} flags turned on`, '', `${pages.size} pages on a phone and a desktop, as a visitor: ${results.length - bad.length} of ${results.length} loads clean. ${samples.length} of ${shapes.length} link shapes followed, ${dead.length} dead.`, '',
    ...(missed.length ? [`No page to visit for: ${missed.join(', ')}. Give each an evidence entry with a route before it opens.`, ''] : []),
    ...(bad.length ? ['| Page | Device | Problem |', '|---|---|---|', ...bad.map((r) => `| \`${r.route}\` | ${r.device} | ${r.problems.join('; ').replaceAll('|', '\\|')} |`), ''] : []),
    ...(dead.length ? ['| Dead link | Status | Found on |', '|---|---|---|', ...dead.map((d) => `| \`${d.href}\` | ${d.status || 'no answer'} | \`${d.from}\` |`), ''] : [])].join('\n');
writeFileSync(join(opt.out, 'summary.md'), md);
console.log(`\n${md}`);
process.exit(bad.length || dead.length || missed.length ? 1 : 0);
