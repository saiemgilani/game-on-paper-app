// The computed colors, fonts and font sizes of every element on a set of pages, as JSON, for a CSS change that
// must not show: dump before it, dump after it, and the two files must be identical.
//
//   BASE=http://localhost:4321 OUT=/tmp/before.json npm run style-dump -- /glossary /nfl/glossary
//   (make the change, rebuild, restart the preview)
//   OUT=/tmp/after.json npm run style-dump -- /glossary /nfl/glossary && cmp /tmp/before.json /tmp/after.json
//
// Desktop and mobile, light and dark. Besides the page as rendered, each route is dumped with every class the
// hand-written sheets style on its own element (`#style-dump`), and every combination a selector asks for (.a.b), so a
// rule no local page happens to use (the hulk-* ramp needs live data) is covered too. Computed values say nothing about
// hover, focus and print, nor does a probe match a rule through its parent (.a .b): read those rules.
// The browser is visual-check.mjs's (same environment variables). Exits 1, leaving OUT as it was, if a route fails to
// load or an island does not hydrate. One that waits to be scrolled to (client:visible) is dumped as the server sent it.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { appliedScheme, DEVICES, launchOptions, loadChromium, newThemedContext, SCHEMES } from './lib/browser.mjs';

const BASE = process.env.BASE ?? 'http://localhost:4321';
const OUT = process.env.OUT ?? 'style-dump.json';
const routes = process.argv.slice(2);
if (!routes.length) routes.push('/', '/nfl', '/glossary');

const CSS = new URL('../public/assets/css/', import.meta.url);
const selectors = readdirSync(CSS).filter((f) => f.endsWith('.css') && !/^bootstrap|-lean\.css$/.test(f))
    .map((f) => readFileSync(new URL(f, CSS), 'utf8').replace(/\/\*[^]*?\*\/|\{[^{}]*\}/g, ' ')).join(' ');
/** Each class alone, then each group of classes one element must carry together, as className strings. */
const classes = [...new Set([/\.-?[a-z_][\w-]*/gi, /(?:\.-?[a-z_][\w-]*){2,}/gi]
    .flatMap((re) => selectors.match(re) ?? []).map((s) => s.slice(1).replaceAll('.', ' ')))].sort();

/** Runs in the page: `path: values` for every element, in document order. */
function dump(classes) {
    const box = document.createElement('div');
    box.id = 'style-dump';
    for (const c of classes) for (const tag of ['div', 'a', 'button']) box.append(Object.assign(document.createElement(tag), { className: c, textContent: c }));
    document.body.append(box);
    const style = document.createElement('style');
    style.textContent = '*, *::before, *::after { transition: none !important; animation: none !important }';
    document.head.append(style);
    const PROPS = ['color', 'background-color', 'background-image', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
        'outline-color', 'box-shadow', 'fill', 'stroke', 'font-family', 'font-size'];
    return [...document.querySelectorAll('html, body, body *')].flatMap((el) => ['', '::before', '::after', '::placeholder'].flatMap((pseudo) => {
        const s = getComputedStyle(el, pseudo || undefined);
        if (pseudo && (pseudo === '::placeholder' ? !('placeholder' in el) : s.content === 'none')) return [];
        return `${el.localName}${el.id && `#${el.id}`}${el.getAttribute('class') ? `.${el.getAttribute('class').trim().replace(/\s+/g, '.')}` : ''}${pseudo}: ${PROPS.map((p) => s.getPropertyValue(p)).join(' | ')}`;
    }));
}

const chromium = await loadChromium();
const browser = await chromium.launch(launchOptions());
const out = {};
const failures = [];
for (const device of DEVICES) for (const scheme of SCHEMES) {
    const context = await newThemedContext(browser, device, scheme, { deviceScaleFactor: 1 });
    for (const route of routes) {
        const page = await context.newPage();
        const name = `${route} ${device.name} ${scheme}`;
        try {
            const res = await page.goto(BASE + route, { waitUntil: 'load', timeout: 30_000 });
            if (!res?.ok()) throw new Error(`HTTP ${res?.status()}`);
            if ((await appliedScheme(page)) !== scheme) throw new Error('wrong color scheme');
            await page.waitForFunction(() => !document.querySelector('astro-island[ssr]:not([client="visible"])'), null, { timeout: 5_000 })
                .catch(() => { throw new Error('an island had not hydrated after 5 s'); });
            out[name] = await page.evaluate(dump, classes);
        } catch (e) {
            failures.push(`${name}: ${e.message}`);
        }
        await page.close();
    }
    await context.close();
}
await browser.close();
if (failures.length) {
    console.error(`${failures.join('\n')}\n${OUT} not written`);
    process.exit(1);
}
writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
console.log(`${Object.values(out).reduce((n, v) => n + v.length, 0)} elements over ${Object.keys(out).length} page views -> ${OUT}`);
