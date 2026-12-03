// astro/test/glossaryBySport.test.ts
// One glossary for six leagues: each term carries its sport (football or basketball) and the leagues whose pages show
// it; the prerendered page carries a term once one of those leagues is public. With both sports on the page it gains a
// sport filter, a sport on each term and per-league notes, and the Header's link from a league opens it filtered to
// that league's sport. The search works with one sport or two. The filter script runs here on the rendered page.
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { League } from '../src/utils/league';

afterEach(() => { vi.doUnmock('../src/utils/features'); vi.resetModules(); });

/** the glossary module (and the page) with these league flags public, every other flag as it is */
async function withLeagues(on: League[]) {
    vi.resetModules();
    vi.doMock('../src/utils/features', async (orig) => {
        const m = await orig<typeof import('../src/utils/features')>();
        const flags = { ...m.FLAGS };
        for (const lg of ['nfl', 'nba', 'wnba', 'mbb', 'wbb'] as League[]) flags[lg] = on.includes(lg) ? 'on' : 'preview';
        return { ...m, FLAGS: flags };
    });
    return import('../src/resources/glossary');
}
const termsOf = (g: Map<string, { term: string }[]>) => [...g.values()].flat().map((t) => t.term);
async function page(on: League[]) {
    await withLeagues(on);
    // a container per render: it has to come after the module reset, or it renders with the old modules
    const { experimental_AstroContainer } = await import('astro/container');
    const { loadRenderers: load } = await import('astro:container');
    const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
    const container = await experimental_AstroContainer.create({ renderers: await load([getContainerRenderer()]) });
    const { default: Page } = await import('../src/pages/glossary.astro');
    return container.renderToString(Page, { request: new Request('https://gameonpaper.com/glossary/') });
}

describe('each term carries its sport and leagues', () => {
    test('football terms are football, for cfb and nfl; basketball terms basketball, for the four basketball leagues', async () => {
        const g = await withLeagues(['nfl', 'nba', 'wnba', 'mbb', 'wbb']);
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

    test('metric help (withFlagged) reads the basketball terms while their leagues are in preview', async () => {
        const g = await withLeagues(['nfl']);
        expect(termsOf(g.generateGlossaryItems(true))).toEqual(expect.arrayContaining(['Four factors', 'Usage rate (USG%)', 'Tournament run']));
        expect(termsOf(g.generateGlossaryItems())).not.toContain('Four factors');
    });
});

describe("the Header and Footer's glossary link", () => {
    test('one sport on the page: the plain page from every league', async () => {
        const { glossaryNavHref } = await withLeagues([]);
        for (const lg of ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'] as League[]) expect(glossaryNavHref(lg, new Set(['football']))).toBe('/glossary');
    });
    test("two sports: filtered to the league's sport", async () => {
        const { glossaryNavHref } = await withLeagues([]);
        const both = new Set(['football', 'basketball'] as const);
        expect((['cfb', 'nfl'] as League[]).map((lg) => glossaryNavHref(lg, both))).toEqual(['/glossary/#sport=football', '/glossary/#sport=football']);
        expect((['nba', 'wnba', 'mbb', 'wbb'] as League[]).map((lg) => glossaryNavHref(lg, both))).toEqual(Array(4).fill('/glossary/#sport=basketball'));
    });
    test('the sports follow what the page carries', async () => {
        expect([...(await withLeagues(['nfl'])).glossarySports()]).toEqual(['football']);
        expect([...(await withLeagues(['nfl', 'wbb'])).glossarySports()].sort()).toEqual(['basketball', 'football']);
    });
});

// each render builds its own container after a module reset (page()): slower than a shared one
describe('the page', { timeout: 30_000 }, () => {
    test('football only (today): the page as it was, plus a search box; no sport chips or badges', async () => {
        const html = await page(['nfl']);
        expect(html).toContain('<h1');
        expect(html).toMatch(/<h1[^>]*>\s*College Football Advanced Stats Glossary\s*<\/h1>/);
        expect(html).toContain('id="glossary-search"');
        expect(html).not.toContain('data-glossary-sport=');
        expect(html).not.toContain('>Basketball</span>');
    });

    test('both sports: the heading names both, a chip each, every term its sport, Pace its per-league lengths', async () => {
        const html = await page(['nfl', 'nba', 'wnba', 'mbb', 'wbb']);
        expect(html).toMatch(/<h1[^>]*>\s*Advanced Stats Glossary: Football and Basketball\s*<\/h1>/);
        expect([...html.matchAll(/data-glossary-sport="([a-z]*)"/g)].map((m) => m[1])).toEqual(['', 'football', 'basketball']);
        const at = html.indexOf('id="pace"');
        const pace = html.slice(at, html.indexOf('glossary-entry"', at));
        expect(pace).toContain('data-sports="basketball"');
        expect(pace).toContain('>Basketball</span>');
        expect(pace).toMatch(/<strong>NBA:<\/strong> per 48 minutes/);
        expect(pace).toMatch(/<strong>WBB:<\/strong> per 40 minutes/);
        // the <title> stays the football query the page ranks for
        expect(html).not.toContain('<title>Advanced Stats Glossary');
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

    test('#sport=basketball opens on the basketball terms; All shows every term again', async () => {
        const { d, visible } = await browse(await page(['nfl', 'nba', 'wnba', 'mbb', 'wbb']), '#sport=basketball');
        expect(d.getElementById('glossary-filter')!.hidden).toBe(false);
        const shown = visible();
        expect(shown.length).toBeGreaterThan(10);
        expect(shown.every((s) => s!.split(' ').includes('basketball'))).toBe(true);
        expect(d.querySelector('[data-glossary-sport="basketball"]')!.getAttribute('aria-pressed')).toBe('true');
        // a letter only football has is hidden, with its nav entry
        expect(d.querySelector<HTMLElement>('.glossary-section[data-letter="H"]')!.hidden).toBe(true);
        expect(d.querySelector<HTMLElement>('span[data-glossary-letter="H"]')!.hidden).toBe(true);
        d.querySelector<HTMLButtonElement>('[data-glossary-sport=""]')!.click();
        expect(visible().length).toBe(d.querySelectorAll('.glossary-entry').length);
        expect(d.getElementById('glossary-count')!.textContent).toBe('');
    });

    test("a term's own anchor leaves the page unfiltered, so the link lands", async () => {
        const { d, visible } = await browse(await page(['nfl', 'nba']), '#expected-points-added-epa');
        expect(visible().length).toBe(d.querySelectorAll('.glossary-entry').length);
    });

    test('search matches a name or a definition, case-insensitively, and says when nothing does', async () => {
        const { dom, d, visible } = await browse(await page(['nfl']));
        const input = d.getElementById('glossary-search') as HTMLInputElement;
        input.value = 'HAVOC';
        input.dispatchEvent(new dom.window.Event('input'));
        expect(visible()).toHaveLength(1);
        expect(d.getElementById('glossary-count')!.textContent).toMatch(/^1 of \d+ terms$/);
        input.value = 'zzzz-no-such-term';
        input.dispatchEvent(new dom.window.Event('input'));
        expect(visible()).toHaveLength(0);
        expect(d.getElementById('glossary-none')!.hidden).toBe(false);
    });
});
