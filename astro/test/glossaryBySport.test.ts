// astro/test/glossaryBySport.test.ts
import { selectElement } from '../src/utils/selectElement';
import { jumpToSection } from '../src/utils/sectionJump';
// One glossary for six leagues: each term carries its sport (football or basketball) and the leagues whose pages show
// it; the request-rendered page carries a term once one of those leagues is public, and is for a sport once one of that
// sport's leagues is. For two sports it gains a sport filter, a sport (or league) badge on each term and a two-sport
// heading, and the Header's and Footer's link from a league opens it filtered to that league's sport. The search works
// with one sport or two. The filter script runs here on the rendered page.
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { LEAGUES, type League } from '../src/utils/league';

afterEach(() => { vi.doUnmock('../src/utils/features'); vi.resetModules(); });

const ALL_BB: League[] = ['nfl', 'nba', 'wnba', 'mbb', 'wbb'];
/** the glossary module with these league flags public and 'glossary-filter' on (unless `filter` is false), every other flag as it is */
async function withLeagues(on: League[], filter = true) {
    vi.resetModules();
    vi.doMock('../src/utils/features', async (orig) => {
        const m = await orig<typeof import('../src/utils/features')>();
        const flags = { ...m.FLAGS };
        for (const lg of ['nfl', 'nba', 'wnba', 'mbb', 'wbb'] as League[]) flags[lg] = on.includes(lg) ? 'on' : 'preview';
        flags['glossary-filter'] = filter ? 'on' : 'preview';
        return { ...m, FLAGS: flags };
    });
    return import('../src/resources/glossary');
}
const termsOf = (g: Map<string, { term: string }[]>) => [...g.values()].flat().map((t) => t.term);
/** a container per render: it has to come after the module reset, or it renders with the old modules */
async function render(on: League[], what: 'glossary' | 'nflGlossary' | 'header' | 'footer', locals: Record<string, unknown> = {}, filter = true) {
    await withLeagues(on, filter);
    const { experimental_AstroContainer } = await import('astro/container');
    const { loadRenderers } = await import('astro:container');
    const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
    const container = await experimental_AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
    const { default: C } = what === 'glossary' ? await import('../src/pages/glossary.astro')
        : what === 'nflGlossary' ? await import('../src/pages/nfl/glossary.astro')
        : what === 'header' ? await import('../src/components/Header.astro') : await import('../src/components/Footer.astro');
    const path = what === 'nflGlossary' ? '/nfl/glossary' : '/glossary/';
    return container.renderToString(C, { request: new Request('https://gameonpaper.com' + path), locals: locals as any });
}
const page = (on: League[]) => render(on, 'glossary');

describe('each term carries its sport and leagues', () => {
    test('football terms are football, for cfb and nfl; basketball terms basketball, for the four basketball leagues', async () => {
        const g = await withLeagues(ALL_BB);
        const all = [...g.generateGlossaryItems().values()].flat();
        const epa = all.find((t) => t.term === 'Expected points added (EPA)')!;
        expect([epa.sports, epa.leagues]).toEqual([['football'], ['cfb', 'nfl']]);
        const ts = all.find((t) => t.term === 'True shooting percentage (TS%)')!;
        expect([ts.sports, ts.leagues]).toEqual([['basketball'], ['nba', 'wnba', 'mbb', 'wbb']]);
        // the sport is on the entry now, not in the name
        expect(all.filter((t) => /basketball\)/.test(t.term)).map((t) => t.term)).toEqual([]);
    });

    test('a basketball term joins once one of its leagues is public, and only then', async () => {
        const none = termsOf((await withLeagues(['nfl'])).generateGlossaryItems());
        expect(none).not.toContain('Four factors');
        expect(none).toContain('Expected points added (EPA)');
        // college only: the college terms and the shared ones, not the pro-only PIE or playoff series
        const college = termsOf((await withLeagues(['nfl', 'mbb'])).generateGlossaryItems());
        expect(college).toEqual(expect.arrayContaining(['Four factors', 'Tournament run', 'Pace']));
        expect(college).not.toContain('PIE (Player Impact Estimate)');
        expect(college).not.toContain('Playoff series');
        // the NBA alone: the pro terms, not the college tournament run
        const nba = termsOf((await withLeagues(['nfl', 'nba'])).generateGlossaryItems());
        expect(nba).toEqual(expect.arrayContaining(['PIE (Player Impact Estimate)', 'Playoff series', 'Playoff shift']));
        expect(nba).not.toContain('Tournament run');
    });

    test('the WNBA style note is available to metric help but stays out of the public glossary during preview', async () => {
        const g = await withLeagues(['wnba']);
        const term = 'Play style (WNBA)';
        expect(termsOf(g.generateGlossaryItems())).not.toContain(term);
        const entry = [...g.generateGlossaryItems(true).values()].flat().find(t => t.term === term);
        expect(entry).toMatchObject({ flag: 'wnba-play-styles', leagues: ['wnba'] });
    });

    test('metric help (withFlagged) reads the basketball terms while their leagues are in preview', async () => {
        const g = await withLeagues(['nfl']);
        expect(termsOf(g.generateGlossaryItems(true))).toEqual(expect.arrayContaining(['Four factors', 'Usage rate (USG%)', 'Tournament run']));
        expect(termsOf(g.generateGlossaryItems())).not.toContain('Four factors');
    });

    test('every leagues and leagueNotes key is a league of the term\'s sports, and a definition stands without its notes', () => {
        const SPORT: Record<string, string> = { football: 'football', basketball: 'basketball' };
        for (const [file, sport] of [['glossary.json', 'football'], ['glossary-basketball.json', 'basketball']] as const) {
            const raw = JSON.parse(readFileSync(new URL(`../src/static/${file}`, import.meta.url), 'utf8')) as Record<string, any[]>;
            for (const e of Object.values(raw).flat()) {
                const sports: string[] = e.sports ?? [SPORT[sport]];
                for (const lg of [...(e.leagues ?? []), ...Object.keys(e.leagueNotes ?? {})]) {
                    expect(LEAGUES[lg as League], `${e.term}: ${lg}`).toBeDefined();
                    expect(sports, `${e.term}: ${lg}`).toContain(LEAGUES[lg as League].sport);
                }
                // metric help and the JSON-LD show the definition alone: it must not point at the notes
                if (e.leagueNotes) expect(e.definition, e.term).not.toMatch(/\bnotes?\b|\b(see|listed|shown|minutes) below\b|by league(?! percentile)/i); // any pointer to notes the popover omits ("below the break" is court geography)
            }
        }
    });
});

describe("the sports the page is for, and the Header's and Footer's link", () => {
    test('a sport counts once one of its leagues is public, whatever the terms say', async () => {
        const { glossarySports } = await withLeagues(['nfl']);
        expect(glossarySports()).toEqual(['football']);
        expect((await withLeagues(['nfl', 'wbb'])).glossarySports()).toEqual(['football', 'basketball']);
    });
    test('one sport: the plain page from every league; two: filtered to the league\'s sport', async () => {
        const { glossaryNavHref } = await withLeagues([]);
        for (const lg of Object.keys(LEAGUES) as League[]) expect(glossaryNavHref(lg, ['football'], true)).toBe('/glossary');
        const both = ['football', 'basketball'] as const;
        expect((['cfb', 'nfl'] as League[]).map((lg) => glossaryNavHref(lg, both, true))).toEqual(['/glossary/#sport=football', '/glossary/#sport=football']);
        expect((['nba', 'wnba', 'mbb', 'wbb'] as League[]).map((lg) => glossaryNavHref(lg, both, true))).toEqual(Array(4).fill('/glossary/#sport=basketball'));
        // the filter off ('glossary-filter' in preview): the plain page, two sports or not
        for (const lg of Object.keys(LEAGUES) as League[]) expect(glossaryNavHref(lg, both, false)).toBe('/glossary');
    });
    test('the Header and Footer render it: plain today, filtered once a basketball league is public', { timeout: 60_000 }, async () => {
        const link = (html: string) => /<a href="([^"]*)" class="dropdown-item">Glossary<\/a>/.exec(html)?.[1];
        expect(link(await render(['nfl'], 'header', { league: 'nba' }))).toBe('/glossary');
        expect(link(await render(['nfl', 'nba'], 'header', { league: 'nba' }))).toBe('/glossary/#sport=basketball');
        expect(link(await render(ALL_BB, 'header', {
            league: 'nba', preview: true, flagOverrides: { 'bball-site-pages': true },
        }))).toBe('/nba/glossary/#sport=basketball');
        expect(link(await render(['nfl', 'nba'], 'header', { league: 'cfb' }))).toBe('/glossary/#sport=football');
        expect(link(await render(['nfl', 'nba'], 'header', { league: 'nba' }, false))).toBe('/glossary');
        // the Footer's tags carry its scoped-style attribute (data-astro-cid-...)
        const foot = (html: string) => /stats used in our <a href="([^"]*)"[^>]*>Glossary<\/a>/.exec(html)?.[1];
        expect(foot(await render(['nfl'], 'footer', { league: 'wbb' }))).toBe('/glossary');
        expect(foot(await render(['nfl', 'wbb'], 'footer', { league: 'wbb' }))).toBe('/glossary/#sport=basketball');
    });
});

// each render builds its own container after a module reset (render()): slower than a shared one
describe('the page', { timeout: 30_000 }, () => {
    test("'glossary-filter' off: no search, no chips, no filter script; the list as it was", async () => {
        const html = await render(['nfl', 'nba'], 'glossary', {}, false);
        expect(html).not.toContain('id="glossary-filter"');
        expect(html).not.toContain('glossaryFilter');
        expect(html).toContain('id="expected-points-added-epa"');
    });
    test.each([
        ['glossary', ['nfl'], 'College Football', 'College Football Advanced Stats Glossary'],
        ['nflGlossary', ['nfl'], 'NFL', 'NFL Advanced Stats Glossary'],
        ['nflGlossary', ALL_BB, 'NFL', 'Advanced Stats Glossary: Football and Basketball'],
    ] as const)('%s with public leagues %j uses the %s title and heading "%s"', async (route, leagues, league, heading) => {
        const html = await render([...leagues], route);
        const doc = new JSDOM(html).window.document;
        const title = league + ' Advanced Stats Glossary: EPA, Success Rate, Win Probability | Game on Paper';
        expect([...doc.querySelectorAll('h1')].map(h => h.textContent)).toEqual([heading]);
        expect(doc.title).toBe(title);
        for (const attr of ['property="og:title"', 'name="twitter:title"', 'name="title"']) {
            expect(doc.querySelector(`meta[${attr}]`)?.getAttribute('content')).toBe(title);
        }
        const canonical = 'https://gameonpaper.com/glossary/';
        expect(doc.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(canonical);
        const schemas = [...doc.querySelectorAll('script[type="application/ld+json"]')].map(s => JSON.parse(s.textContent!));
        expect(schemas).toContainEqual(expect.objectContaining({ '@type': 'DefinedTermSet', '@id': canonical, name: heading }));
        expect(html).toContain('"url":"https://gameonpaper.com/glossary/#havoc-rate"');
    });

    test('football only (today): the page as it was, plus a search box hidden until the script shows it', async () => {
        const html = await page(['nfl']);
        expect(html).toMatch(/<h1[^>]*>\s*College Football Advanced Stats Glossary\s*<\/h1>/);
        expect(html).toContain('id="glossary-search"');
        expect(html).not.toMatch(/<button[^>]*data-glossary-sport=/);
        expect(html).not.toMatch(/class="[^"]*glossary-sport-badge/);
        // the box and the letter wrappers carry no d-* class: Bootstrap's !important utilities would beat [hidden]
        expect(html).toMatch(/<div id="glossary-filter" data-flag="glossary-filter" hidden>/);
        expect([...html.matchAll(/<span class="([^"]*)" data-glossary-letter=/g)].every((m) => !/\bd-/.test(m[1]))).toBe(true);
    });

    test('both sports: the heading names both, a chip each, every term its sport or leagues, notes per league', async () => {
        const html = await page(ALL_BB);
        expect(html).toMatch(/<h1[^>]*>\s*Advanced Stats Glossary: Football and Basketball\s*<\/h1>/);
        expect([...html.matchAll(/data-glossary-sport="([a-z]*)"/g)].map((m) => m[1])).toEqual(['', 'football', 'basketball']);
        const entry = (slug: string) => { const at = html.indexOf(`id="${slug}"`); return html.slice(at, html.indexOf('glossary-entry"', at)); };
        expect(entry('pace')).toContain('>Basketball</span>');
        expect(entry('pie-player-impact-estimate')).toContain('>NBA · WNBA</span>');
        expect(entry('tournament-run')).toContain('>MBB · WBB</span>');
        const usage = entry('usage-rate-usg');
        expect(usage).toMatch(/<strong>NBA:<\/strong> from the league's stats site/);
        expect(usage).toMatch(/<strong>WBB:<\/strong> box-score usage from ESPN box scores/);
        expect(entry('expected-points-added-epa')).toContain('>Football</span>');
        // the <title> stays the football query the page ranks for (owner, 2026-12-02); the structured data names both
        expect(/<title>([^<]*)<\/title>/.exec(html)?.[1]).toBe('College Football Advanced Stats Glossary: EPA, Success Rate, Win Probability | Game on Paper');
        expect(html).toContain('"name":"Advanced Stats Glossary: Football and Basketball"');
    });
});

describe('the filter, run on the rendered page', { timeout: 30_000 }, () => {
    /** the page in a browser at `hash`, after its scripts ran */
    async function browse(html: string, hash = '') {
        // the Header's islands (site search) would load their bundles here: only the page's own inline scripts run
        const own = html.replace(/<astro-island[\s\S]*?<\/astro-island>/g, '').replace(/<script type="module"[\s\S]*?<\/script>/g, '');
        const dom = new JSDOM(own, { url: `https://gameonpaper.com/glossary/${hash}`, runScripts: 'dangerously' });
        await new Promise((r) => dom.window.addEventListener('load', r));
        const d = dom.window.document;
        const visible = () => [...d.querySelectorAll<HTMLElement>('.glossary-entry')].filter((e) => !e.hidden).map((e) => e.dataset.sports);
        return { dom, d, visible };
    }

    test('#sport=basketball opens on the basketball terms, set on <html> before the list; All shows every term again', async () => {
        const { d, visible } = await browse(await page(ALL_BB), '#sport=basketball');
        expect(d.getElementById('glossary-filter')!.hidden).toBe(false);
        expect(d.documentElement.dataset.gsport).toBe('basketball');
        const shown = visible();
        expect(shown.length).toBeGreaterThan(10);
        expect(shown.every((s) => s!.split(' ').includes('basketball'))).toBe(true);
        expect(d.querySelector('[data-glossary-sport="basketball"]')!.getAttribute('aria-pressed')).toBe('true');
        // a letter only football has is hidden, with its nav entry and its picker option
        expect(d.querySelector<HTMLElement>('.glossary-section[data-letter="H"]')!.hidden).toBe(true);
        expect(d.querySelector<HTMLElement>('.glossary-letter[data-glossary-letter="H"]')!.hidden).toBe(true);
        expect(d.querySelector<HTMLOptionElement>('option[data-glossary-letter="H"]')!.disabled).toBe(true);
        d.querySelector<HTMLButtonElement>('[data-glossary-sport=""]')!.click();
        expect(visible().length).toBe(d.querySelectorAll('.glossary-entry').length);
        expect(d.documentElement.dataset.gsport).toBeUndefined();
        expect(d.getElementById('glossary-count')!.textContent).toBe('');
    });

    test('an in-page anchor (a letter, a cross-link) keeps the sport; only a #sport= hash changes it', async () => {
        const { dom, d, visible } = await browse(await page(ALL_BB), '#sport=basketball');
        const before = visible().length;
        dom.window.location.hash = '#glossary-section-P';
        dom.window.dispatchEvent(new dom.window.HashChangeEvent('hashchange'));
        expect(visible().length).toBe(before);
        expect(d.querySelector('[data-glossary-sport="basketball"]')!.getAttribute('aria-pressed')).toBe('true');
        dom.window.location.hash = '#sport=football';
        dom.window.dispatchEvent(new dom.window.HashChangeEvent('hashchange'));
        expect(visible().every((s) => s!.split(' ').includes('football'))).toBe(true);
    });

    test('a link to something the search hides clears the search, so it lands', async () => {
        const { dom, d, visible } = await browse(await page(['nfl']));
        const input = d.getElementById('glossary-search') as HTMLInputElement;
        // 'havoc rate', not 'havoc': the public Deserved wins entry names havoc among its margins
        input.value = 'havoc rate';
        input.dispatchEvent(new dom.window.Event('input'));
        expect(visible()).toHaveLength(1);
        // the A-Z nav's A links to a section the search has emptied
        d.querySelector<HTMLAnchorElement>('.glossary-letter[data-glossary-letter="A"] a')!.click();
        expect(input.value).toBe('');
        expect(visible().length).toBe(d.querySelectorAll('.glossary-entry').length);
    });

    test("a term's own anchor leaves the page unfiltered, so the link lands", async () => {
        const { d, visible } = await browse(await page(['nfl', 'nba']), '#expected-points-added-epa');
        expect(visible().length).toBe(d.querySelectorAll('.glossary-entry').length);
        expect(d.documentElement.dataset.gsport).toBeUndefined();
    });

    test('basketball chip keeps history state and can filter while writes are throttled', async () => {
        const { dom, d, visible } = await browse(await page(ALL_BB));
        const w = dom.window;
        w.history.replaceState({ scroll: 42 }, '');
        d.querySelector<HTMLButtonElement>('[data-glossary-sport="basketball"]')!.click();
        expect(w.history.state).toEqual({ scroll: 42 });
        w.history.replaceState = () => { throw new w.DOMException('blocked', 'SecurityError'); };
        d.querySelector<HTMLButtonElement>('[data-glossary-sport=""]')!.click();
        expect(visible()).toHaveLength(d.querySelectorAll('.glossary-entry').length);
        w.close();
    });

    test('returning to a hidden definition reveals the exact target without clearing an unrelated filter', async () => {
        const { dom, d } = await browse(await page(ALL_BB), '#sport=basketball');
        const input = d.getElementById('glossary-search') as HTMLInputElement;
        input.value = 'no such term';
        input.dispatchEvent(new dom.window.Event('input'));
        const target = d.getElementById('expected-points-added-epa')!;
        expect(target.hidden).toBe(true);
        target.scrollIntoView = vi.fn();
        dom.window.location.hash = '#expected-points-added-epa';
        dom.window.dispatchEvent(new dom.window.HashChangeEvent('hashchange'));
        expect(target.hidden).toBe(false);
        expect(input.value).toBe('');
        expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
        dom.window.close();
    });

    test('decodes a hidden target, tolerates malformed escapes and moves focus to the restored entry', async () => {
        const { dom, d } = await browse(await page(ALL_BB), '#sport=basketball');
        const target = d.getElementById('expected-points-added-epa')!;
        const w = dom.window;
        for (const hash of ['#bad%xx', '#%65xpected-points-added-epa']) {
            w.history.replaceState(null, '', hash);
            w.dispatchEvent(new w.HashChangeEvent('hashchange'));
            expect(target.hidden).toBe(hash === '#bad%xx');
        }
        expect(d.activeElement).toBe(target);
    });

    test('restores search after navigation, ignores external actions and clears the query with Escape', async () => {
        const { dom, d, visible } = await browse(await page(ALL_BB), '#sport=football');
        const w = dom.window;
        const input = d.querySelector<HTMLInputElement>('#glossary-search')!;
        const total = visible().length;
        input.value = 'no such term';
        w.dispatchEvent(new w.Event('pageshow'));
        expect(visible()).toHaveLength(0);
        const link = d.createElement('a');
        link.href = '#expected-points-added-epa';
        d.body.appendChild(link);
        w.addEventListener('click', e => e.preventDefault());
        for (const attr of ['target', 'download']) {
            link.setAttribute(attr, '_blank');
            link.click();
            link.removeAttribute(attr);
            expect(input.value).toBe('no such term');
        }
        input.focus();
        for (const ctrlKey of [true, false]) {
            input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', ctrlKey }));
            expect(visible()).toHaveLength(ctrlKey ? 0 : total);
        }
        expect(d.activeElement).toBe(input);
    });

    test('phone section jumps are repeatable and follow the current filter', async () => {
        const { dom, d } = await browse(await page(ALL_BB));
        const picker = selectElement(d, '#glossary-section-picker')!;
        const input = d.querySelector<HTMLInputElement>('#glossary-search')!;
        const target = d.getElementById('glossary-section-H')!;
        target.scrollIntoView = vi.fn();
        for (const matches of [true, false]) {
            picker.focus();
            picker.value = '#' + target.id;
            jumpToSection(picker, { matchMedia: vi.fn().mockReturnValue({ matches }) });
            expect(picker.selectedIndex).toBe(0);
            expect(d.activeElement).toBe(target);
            expect(target.scrollIntoView).toHaveBeenLastCalledWith({ behavior: matches ? 'instant' : 'smooth' });
        }
        input.focus();
        expect(target.hasAttribute('tabindex')).toBe(false);
        picker.value = '#' + target.id;
        input.value = 'no such term';
        input.dispatchEvent(new dom.window.Event('input'));
        expect(picker.disabled).toBe(true);
        expect(picker.selectedIndex).toBe(0);
        input.value = '';
        input.dispatchEvent(new dom.window.Event('search'));
        expect(picker.disabled).toBe(false);
    });

    test('typographic hyphens match a copied glossary term', async () => {
        const { dom, d, visible } = await browse(await page(ALL_BB));
        const input = d.querySelector<HTMLInputElement>('#glossary-search')!;
        const name = [...d.querySelectorAll('.glossary-entry')].map(e => e.textContent!.match(/[a-z]+-[a-z]+/i)?.[0]).find(Boolean)!;
        input.value = name;
        input.dispatchEvent(new dom.window.Event('input'));
        const before = visible();
        expect(before.length).toBeGreaterThan(0);
        input.value = name.replace('-', '‑');
        input.dispatchEvent(new dom.window.Event('input'));
        expect(visible()).toEqual(before);
    });

    test('Back preserves text entered after following an older definition link', async () => {
        const { dom, d, visible } = await browse(await page(ALL_BB), '#expected-points-added-epa');
        const input = d.querySelector<HTMLInputElement>('#glossary-search')!;
        input.value = 'no such term';
        input.dispatchEvent(new dom.window.Event('input'));
        dom.window.dispatchEvent(new dom.window.PageTransitionEvent('pageshow', { persisted: true }));
        expect(visible()).toHaveLength(0);
        expect(input.value).toBe('no such term');
    });

    test('search matches a name or a definition, not the sport badge, and says when nothing does', async () => {
        const { dom, d, visible } = await browse(await page(ALL_BB));
        const input = d.getElementById('glossary-search') as HTMLInputElement;
        const type = (v: string) => { input.value = v; input.dispatchEvent(new dom.window.Event('input')); };
        type('HAVOC   RATE');
        expect(visible()).toHaveLength(1);
        type('HAVOC RATE');
        expect(visible()).toHaveLength(1);
        expect(d.getElementById('glossary-count')!.textContent).toMatch(/^1 of \d+ terms$/);
        // every basketball term carries a "Basketball" badge: the search must not match on it
        type('basketball');
        expect(visible().length).toBeLessThan(d.querySelectorAll('.glossary-entry[data-sports="basketball"]').length);
        type('zzzz-no-such-term');
        expect(visible()).toHaveLength(0);
        expect(d.getElementById('glossary-none')!.hidden).toBe(false);
    });
});

describe('the data', () => {
    test('no entry carries an empty sports or leagues list (it would vanish from the page)', () => {
        for (const file of ['glossary.json', 'glossary-basketball.json']) {
            const raw = JSON.parse(readFileSync(new URL(`../src/static/${file}`, import.meta.url), 'utf8')) as Record<string, any[]>;
            for (const e of Object.values(raw).flat()) {
                if ('sports' in e) expect(e.sports.length, e.term).toBeGreaterThan(0);
                if ('leagues' in e) expect(e.leagues.length, e.term).toBeGreaterThan(0);
            }
        }
    });
});
