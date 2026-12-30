/**
 * Phone CLS on the player boards: a table paints while its rows are still streaming in, so its columns are sized by
 * the rows parsed so far. On the 2026 passing board the longest name sat in row 135 of 138 and widened Player by 47px
 * late in the load (Lighthouse mobile CLS 0.013-0.020 on `th.text-left "Player"`). PlayerLeaderboardTable now opens its
 * body with three sizer rows: zero-height and unpainted (`visibility: collapse`, plus cell rules that do the same where
 * collapse acts as hidden), still counted for the column widths. The k-th holds each column's k-th longest text, so
 * the columns start at their final widths. The text is a `data-sizer` attribute drawn by CSS, so no name is repeated as
 * text, and the logo stand-in is a blank image with the row logos' class and width. Measured in Chromium for the PR on
 * the CI-captured board: shifts in 2 of 22 phone-throttled runs (from 8 of 12 on main), final widths unchanged.
 * Fixture: real published rows, `nfl-summaries-2025.json` (fixtures/README.md).
 */
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { loadJson, locals, parseTable } from './helpers/tables';

const nfl = loadJson('nfl-summaries-2025.json');

vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrievePlayerSummaries: async () => nfl.passing,
}));

let html: string;
beforeAll(async () => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: Table } = await import('../src/components/leaderboards/PlayerLeaderboardTable.astro');
    html = await container.renderToString(Table, {
        props: { season: 2025, category: 'passing', metric: 'EPAplay' },
        request: new Request('https://gameonpaper.com/nfl/year/2025/players/passing'),
        locals: locals('nfl'),
    });
}, 60_000);

const decode = (s: string) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const trs = () => [...html.match(/<tbody[\s\S]*?<\/tbody>/)![0].matchAll(/<tr\b[\s\S]*?<\/tr>/g)].map((m) => m[0]);
const isSizer = (r: string) => r.startsWith('<tr class="lb-sizer" aria-hidden="true"');
const cells = (tr: string) => [...tr.matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/g)].map((m) => m[0]);
const sized = (cell: string) => decode(cell.match(/data-sizer="([^"]*)"/)?.[1] ?? '');
const textOf = (c: string) => decode(c.replace(/<[^>]*>/g, '')).trim();
const classes = (c: string) => (c.match(/class="([^"]*)"/)?.[1] ?? '').split(' ').filter((k) => k && !k.startsWith('hulk-bg')).sort();
/** A column's distinct texts, longest first (ties in first-seen order, as the component sorts). */
const ranked = (xs: string[]) => [...new Set(xs)].toSorted((a, b) => b.length - a.length);

describe('player board sizer rows', () => {
    test('three lead the body, hidden from readers, with no text node, link or fetched image', () => {
        const rows = trs(), n = rows.filter(isSizer).length;
        expect(n).toBe(3);
        expect(rows.slice(0, n).every(isSizer)).toBe(true);
        for (const r of rows.slice(0, n)) {
            expect(r.replace(/<[^>]*>/g, '').trim(), 'no text node').toBe('');
            expect(r, 'no link').not.toMatch(/<a\b/);
            for (const src of r.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)) expect(src[1], 'no image fetched').toMatch(/^data:/);
            expect(cells(r).length, 'one cell per column').toBe(cells(rows[n]).length);
        }
    });

    test('the k-th sizer row holds each column\'s k-th longest text, with the classes of the cells it sizes', () => {
        const rows = trs(), n = rows.filter(isSizer).length;
        const visible = rows.slice(n).map(cells);
        rows.slice(0, n).map(cells).forEach((sizer, k) => sizer.forEach((c, j) => {
            const column = ranked(visible.map((r) => textOf(r[j])));
            expect(sized(c), `row ${k} column ${j}`).toBe(column[k] ?? '');
            expect(classes(c), `column ${j} classes`).toEqual(classes(visible[0][j]));
        }));
    });

    test('it covers the longest name and school, in their own columns', () => {
        const first = cells(trs()[0]);
        const len = (xs: any[]) => Math.max(...xs.map((x) => String(x).length));
        expect(sized(first[1]).length).toBe(len(nfl.passing.map((p: any) => p.passer_player_name)));
        expect(sized(first.find((c) => c.includes('<img'))!).length).toBe(len(nfl.passing.map((p: any) => p.pos_team)));
    });

    test('the logo stand-in has the row logos\' class and width', () => {
        const stand = trs()[0].match(/<img\b[^>]*>/)![0];
        const real = html.match(/<img class="team-logo-\d+ me-2" width="20px"[^>]*>/)![0];
        expect(stand).toMatch(/class="me-2"/);
        expect(stand.match(/width="([^"]*)"/)![1]).toBe(real.match(/width="([^"]*)"/)![1]);
    });

    test('readers and the table contract see exactly the published rows', () => {
        expect(parseTable(html).rows.length).toBe(nfl.passing.length);
    });

    test('a sizer row has no height and no paint, collapse supported or not, and draws its text', () => {
        const src = readFileSync(new URL('../src/components/leaderboards/PlayerLeaderboardTable.astro', import.meta.url), 'utf8');
        const style = (src.match(/<style is:global>([\s\S]*?)<\/style>/)?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
        const rule = (sel: string) => Object.fromEntries([...(style.match(new RegExp(sel.replace(/[.[\]>()]/g, '\\$&') + '\\s*\\{([^}]*)\\}'))?.[1] ?? '')
            .matchAll(/([\w-]+)\s*:\s*([^;]+);/g)].map((d) => [d[1], d[2].trim()]));
        expect(rule('tr.lb-sizer')).toEqual({ visibility: 'collapse' });
        expect(rule('tr.lb-sizer > td')).toEqual({ visibility: 'hidden', 'padding-top': '0', 'padding-bottom': '0',
            'border-top-width': '0', 'border-bottom-width': '0', 'line-height': '0' });
        expect(rule('tr.lb-sizer img')).toEqual({ height: '0' });
        expect(rule('tr.lb-sizer ~ tr a img.me-2')).toEqual({ display: 'inline-block', width: '20px', height: '20px', overflow: 'hidden', 'object-fit': 'contain' });
        expect(rule('tr.lb-sizer [data-sizer]::before')).toEqual({ content: 'attr(data-sizer)' });
    });
});
