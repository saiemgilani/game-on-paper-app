import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';
import { buildSiteCss, publishedLeanCss, runtimePrefixes, selectorText, SITE } from '../scripts/lean-css.mjs';

// 'lean-site-css' (on since 2026-12-26): an ordinary page links site-lean.css, and a scoreboard schedule-lean.css, in place
// of the sheets scripts/lean-css.mjs builds them from. Off, the head is those sheets' links, in order, nothing between them.
type Site = (typeof SITE)[number];
const [PAGE, SCHEDULE] = SITE as [Site, Site];
const link = (file: string) => `<link href="/assets/css/${file}" rel="stylesheet"${file === 'bootstrap.min.css' ? ' crossorigin="anonymous"' : ''}>`;
const sheets = (site: Site) => site.sheets.map(link).join('');
const lean = (site: Site) => link(site.output.split('/').pop()!);
const selectors = (css: string) => new Set<string>(selectorText(css).split('\n').flatMap((s: string) => s.split(',').map((x) => x.trim().replace(/\s+/g, ' '))));

describe.each(SITE.map((s: Site) => [s.output.split('/').pop()!, s] as const))('%s', (_name, site) => {
    const committed = publishedLeanCss(undefined, site.output);

    test('the committed sheet is what scripts/lean-css.mjs builds today (run `node scripts/lean-css.mjs` if not)', async () => {
        expect(committed.length).toBeGreaterThan(50_000);
        expect(committed === (await buildSiteCss(site))).toBe(true);
    }, 120_000);

    test('add-only: a rule the last published sheet had stays, and only that rule is new; --prune drops it', async () => {
        // a page cached before a deploy links the old hash, which is answered with the current sheet (utils/assetUrl.ts)
        const rule = '.form-control-plaintext';
        expect(readFileSync(new URL('../public/assets/css/bootstrap.min.css', import.meta.url), 'utf8')).toContain(`${rule}{`);
        expect(committed).not.toContain(rule);
        const kept = await buildSiteCss(site, undefined, `${committed}${rule}{color:red}\n`);
        expect(kept).toContain(rule);
        const [before, after] = [selectors(committed), selectors(kept)];
        expect([...before].filter((s) => !after.has(s))).toEqual([]);
        const added = [...after].filter((s) => !before.has(s));
        expect(added).toContain(rule);
        expect(added.filter((s) => !s.startsWith(rule))).toEqual([]);
        expect(await buildSiteCss(site, undefined, kept)).toBe(kept);
        expect(await buildSiteCss(site, undefined, '')).not.toContain(rule);
    }, 120_000);

    test('@charset first, then the sheets in order, with their fonts and dark rules', () => {
        expect(committed.startsWith('@charset "UTF-8";')).toBe(true);
        const at = site.sheets.slice(1).map((s) => committed.indexOf(`/* ${s} */`));
        expect(at.every((i, n) => i > 0 && (n === 0 || i > at[n - 1]!))).toBe(true);
        expect(committed).toContain("url('../fonts/chivo/Chivo-Regular.woff2')");
        expect(committed).toContain('@media (prefers-color-scheme: dark)');
        expect(committed).not.toContain('sourceMappingURL');
    });
});

test('a class whose end is filled in at runtime keeps every rule that starts like it', () => {
    expect(runtimePrefixes('class={`row-cols-lg-${n} px-2`}; <i class="bi bi-{icon}">; "btn-" + kind')).toEqual(['bi-', 'btn-', 'row-cols-lg-']);
    expect(runtimePrefixes('`${a}-b` + x; "plain" + y; `x: ${z}`')).toEqual([]);
    // CollegeLeaders and the like size their grid this way
    expect(publishedLeanCss(undefined, PAGE.output)).toMatch(/\.row-cols-lg-[1-6]/);
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

const generic = async (locals: Record<string, unknown>) => container.renderToString((await import('../src/layouts/GenericPage.astro')).default, {
    props: { title: 'T', subtitle: 'S', slug: '/x', breadcrumbs: [] }, slots: { default: '<p>1</p>' },
    request: new Request('https://gameonpaper.com/kneel'), locals: { league: 'cfb', ...locals } as any,
});
const team = (id: string, location: string) => ({ id, score: '7', team: { id, abbreviation: location.slice(0, 3), location, color: '000000' }, curatedRank: { current: 99 }, records: [] });
const scoreboard = async (locals: Record<string, unknown>) => {
    const status = { period: 4, clock: 0, type: { id: '3', name: 'STATUS_FINAL', completed: true, detail: 'Final', shortDetail: 'Final' } };
    const game = { id: '1', date: '2025-11-07T01:15Z', status };
    return container.renderToString((await import('../src/components/schedule/SchedulePage.astro')).default, {
        props: { title: 'T', season: 2025, week: 10, seasontype: 2, isScoreboard: true, games: [{ ...game, competitions: [{ ...game, notes: [], competitors: [team('7', 'Denver'), team('13', 'Vegas')] }] }] },
        request: new Request('https://gameonpaper.com/nfl'), locals: { league: 'nfl', ...locals } as any,
    });
};
const OFF = { flagOverrides: { 'lean-site-css': false } };
const plain = (h: string) => h.replace(/uid="[^"]*"/g, '');

describe.each([['an ordinary page', PAGE, generic], ['a scoreboard', SCHEDULE, scoreboard]] as const)('%s', (_name, site, render) => {
    test('public and preview viewers get the one link; off, the links it stands for are there and nothing else moves', async () => {
        for (const locals of [{}, { preview: true }]) {
            const [on, off] = [await render(locals), await render({ ...locals, ...OFF })];
            expect(off).toContain(sheets(site));
            expect(off).not.toContain('-lean.css');
            expect(on.split(lean(site))).toHaveLength(2);
            for (const s of site.sheets) expect(on).not.toContain(`/assets/css/${s}`);
            expect(plain(on.replace(lean(site), sheets(site)))).toBe(plain(off));
        }
    }, 60_000);

    test('every rule whose classes are all on the rendered page is still in its sheet', async () => {
        const html = await render({ preview: true });
        const used = new Set([...html.matchAll(/\sclass="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/)));
        const kept = selectors(publishedLeanCss(undefined, site.output));
        const needed = site.sheets.flatMap((s) => [...selectors(readFileSync(new URL(`../public/assets/css/${s}`, import.meta.url), 'utf8'))]).filter((sel) => {
            const classes = [...sel.replace(/:not\([^)]*\)/g, '').matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]!);
            return classes.length > 0 && classes.every((c) => used.has(c)) && !/#|\[/.test(sel);
        });
        expect(needed.length).toBeGreaterThan(100);
        expect(needed.filter((sel) => !kept.has(sel))).toEqual([]);
    }, 60_000);
});
