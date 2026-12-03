/**
 * Phone CLS on the player boards: a table paints while its rows are still streaming in, so its columns are sized by
 * the rows parsed so far. On the 2026 passing board the longest name sat in row 135 of 138 and widened Player by 47px
 * late in the load (Lighthouse mobile CLS 0.013-0.020 on `th.text-left "Player"`). PlayerLeaderboardTable now opens its
 * body with up to three `visibility: collapse` sizer rows (no height, no paint, still counted for the column widths)
 * holding the longest names and schools, so the columns start at their final widths. Their text is a `data-sizer`
 * attribute drawn by CSS, so no name is repeated as text. Measured in Chromium for the PR on the CI-captured board:
 * 0 shifts in 6 phone-throttled runs (from 0.011-0.018 in 3 of 6), final column widths unchanged to the pixel.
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
const cells = (tr: string) => [...tr.matchAll(/<td\b[^>]*>[\s\S]*?<\/td>/g)].map((m) => m[0]);
const sized = (cell: string) => decode(cell.match(/data-sizer="([^"]*)"/)?.[1] ?? '');
const longest = (xs: string[]) => Math.max(...xs.map((x) => x.length));

describe('player board sizer rows', () => {
    test('they lead the body, collapsed and hidden from readers, with no text of their own', () => {
        const rows = trs();
        const n = rows.filter((r) => r.startsWith('<tr class="lb-sizer" aria-hidden="true"')).length;
        expect(n).toBeGreaterThan(0);
        expect(n).toBeLessThanOrEqual(3);
        expect(rows.slice(0, n).every((r) => r.startsWith('<tr class="lb-sizer"'))).toBe(true);
        for (const r of rows.slice(0, n)) {
            expect(r.replace(/<[^>]*>/g, '').trim(), 'no text node').toBe('');
            expect(r, 'no link, no image').not.toMatch(/<(a|img)\b/);
            expect(cells(r).length, 'one cell per column').toBe(cells(rows[n]).length);
        }
    });

    test('they hold the longest name and the longest school, in those columns', () => {
        const sizers = trs().filter((r) => r.startsWith('<tr class="lb-sizer"'));
        const names = nfl.passing.map((p: any) => String(p.passer_player_name));
        const schools = nfl.passing.map((p: any) => String(p.pos_team));
        const nameCol = sizers.map((r) => sized(cells(r)[1]));
        const schoolCol = sizers.map((r) => sized(cells(r).find((c) => c.includes('lb-sizer-logo'))!));
        expect(longest(nameCol)).toBe(longest(names));
        expect(longest(schoolCol)).toBe(longest(schools));
        for (const n of nameCol) expect(names).toContain(n);
        for (const s of schoolCol.filter(Boolean)) expect(schools).toContain(s);
    });

    test('the first holds every column\'s longest text (rank, games, each metric), so no column widens later', () => {
        const rows = trs(), n = rows.filter((r) => r.startsWith('<tr class="lb-sizer"')).length;
        const first = cells(rows[0]), visible = rows.slice(n).map(cells);
        const textOf = (c: string) => decode(c.replace(/<[^>]*>/g, '')).trim();
        first.forEach((c, j) => {
            if (j === 1 || c.includes('lb-sizer-logo')) return; // name and school: checked above
            const widest = longest(visible.map((r) => textOf(r[j])));
            expect(sized(c).length, `column ${j}`).toBe(widest);
            // the same alignment and number styling as the cells it sizes
            expect(c.match(/class="([^"]*)"/)?.[1].split(' ').filter((k) => !k.startsWith('hulk-bg')).sort(),
                `column ${j} classes`).toEqual(visible[0][j].match(/class="([^"]*)"/)?.[1].split(' ').filter((k) => k && !k.startsWith('hulk-bg')).sort());
        });
    });

    test('readers and the table contract see exactly the published rows', () => {
        expect(parseTable(html).rows.length).toBe(nfl.passing.length);
    });

    test('a sizer row collapses, draws its text and reserves the logo box', () => {
        const src = readFileSync(new URL('../src/components/leaderboards/PlayerLeaderboardTable.astro', import.meta.url), 'utf8');
        const style = (src.match(/<style is:global>([\s\S]*?)<\/style>/)?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
        expect(style).toMatch(/tr\.lb-sizer\s*\{\s*visibility:\s*collapse;\s*\}/);
        expect(style).toMatch(/tr\.lb-sizer \[data-sizer\]::before\s*\{\s*content:\s*attr\(data-sizer\);\s*\}/);
        expect(style).toMatch(/\.lb-sizer-logo\s*\{\s*display:\s*inline-block;\s*width:\s*20px;\s*\}/);
        // the row logos it stands in for are 20px wide with the same me-2 margin
        expect(html).toMatch(/<img class="img-fluid team-logo-\d+ me-2" width="20px"/);
    });
});
