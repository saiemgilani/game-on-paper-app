import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { NGS_BOARDS, formatNgs, ngsBoard, ngsBoardPath, ngsRows, ngsSeasons, ngsWeek } from '../src/utils/ngs';

// The NFL Next Gen Stats boards ('nfl-ngs', ACC-2026-0181), from real 2025 rows: test/fixtures/nfl-ngs-2025.json
// (captured 2026-12-07; the season boards, week 3 receiving with its preseason rows, and nfl.team_info).
const fx = JSON.parse(readFileSync(new URL('./fixtures/nfl-ngs-2025.json', import.meta.url)).toString());
const teams = new Map<number, { abbr: string; espnId: string }>(fx.team_info.map((t: any) => [t.nflverse_team_id, { abbr: t.abbreviation, espnId: String(t.team_id) }]));

const reads: string[] = [];
let down = false;
vi.mock('../src/resources/ngs', async (orig) => ({
    ...(await orig<typeof import('../src/resources/ngs')>()),
    retrieveNgsRows: async (board: { slug: string }, season: number, week: number | null) => {
        reads.push(`${board.slug} ${season} ${week}`);
        if (down) throw new Error('Data API down');
        return week === 3 ? fx.receiving_week3 : fx[board.slug];
    },
    retrieveNgsTeams: async () => teams,
    retrieveNgsWeeks: async () => [1, 2, 3, 19],
}));

describe('the NGS boards (pure)', () => {
    test('board URLs: three boards, 2016 on, trailing slash allowed; anything else is not a board', () => {
        expect(ngsBoardPath('/nfl/year/2025/ngs/passing')?.board.table).toBe('ngs_passing');
        expect(ngsBoardPath('/nfl/year/2016/ngs/rushing/')?.season).toBe(2016);
        for (const p of ['/nfl/year/2015/ngs/passing', '/nfl/year/2025/ngs/defense', '/year/2025/ngs/passing', '/nfl/year/2025/ngs/passing/x']) {
            expect(ngsBoardPath(p), p).toBeNull();
        }
        expect(ngsSeasons()[0]).toBe(2016);
    });

    test('?week= is 1 to 22 or the season board', () => {
        expect(ngsWeek(new URLSearchParams('week=3'))).toBe(3);
        expect(ngsWeek(new URLSearchParams('week=22'))).toBe(22);
        for (const w of ['0', '23', '3.5', 'x', '', '-1', '003']) expect(ngsWeek(new URLSearchParams({ week: w })), w).toBeNull();
        expect(ngsWeek(new URLSearchParams())).toBeNull();
    });

    test('every board column is a column of its Data API rows', () => {
        for (const b of NGS_BOARDS) {
            const keys = Object.keys(fx[b.slug][0]);
            for (const c of b.columns) expect(keys, `${b.slug}.${c.key}`).toContain(c.key);
            expect(b.columns.map((c) => c.key)).toContain(b.sort);
        }
    });

    test('rows: every qualified player, each with a team, sorted high first', () => {
        const board = ngsBoard('receiving')!;
        const rows = ngsRows(fx.receiving, teams, board, 'avg_separation');
        expect(rows.length).toBe(120);
        expect(rows.every((r) => r.team !== undefined)).toBe(true);
        const best = fx.receiving.reduce((a: any, b: any) => (b.avg_separation > a.avg_separation ? b : a));
        expect(rows[0].gsis).toBe(best.player_gsis_id);
        for (let i = 1; i < rows.length; i++) expect(rows[i - 1].values.avg_separation!).toBeGreaterThanOrEqual(rows[i].values.avg_separation!);
    });

    test('a week: preseason rows that share the week number are dropped', () => {
        const rows = ngsRows(fx.receiving_week3, teams, ngsBoard('receiving')!, 'avg_separation');
        expect(fx.receiving_week3.length).toBe(109);
        expect(rows.length).toBe(fx.receiving_week3.filter((r: any) => r.season_type === 'REG').length);
    });

    test('formatting: digits, a + on over-expected columns, a share shown as a percent', () => {
        const rush = ngsBoard('rushing')!.columns;
        const col = (k: string) => rush.find((c) => c.key === k)!;
        expect(formatNgs(1.10328, col('rush_yards_over_expected_per_att'))).toBe('+1.10');
        expect(formatNgs(-0.5, col('rush_yards_over_expected_per_att'))).toBe('-0.50');
        expect(formatNgs(0.3333, col('rush_pct_over_expected'))).toBe('33.3');
        expect(formatNgs(null, col('efficiency'))).toBe('');
    });
});

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function render(board: string, query = '', flags: Record<string, boolean> = { 'nfl-ngs': true }) {
    const { default: Page } = await import('../src/pages/nfl/year/[year]/ngs/[board].astro');
    return container.renderToResponse(Page, {
        params: { year: '2025', board },
        request: new Request(`https://gameonpaper.com/nfl/year/2025/ngs/${board}${query}`),
        locals: { flagOverrides: flags } as any,
    });
}

/** The players in board order (each name links /nfl/players/<gsis id>). */
const order = (html: string) => [...html.matchAll(/href="\/nfl\/players\/(00-\d{7})[^"]*"/g)].map((m) => m[1]);

describe('the NGS board pages', () => {
    test('the season receiving board: its columns, every qualified player, best separation first, team links', async () => {
        const res = await render('receiving');
        const html = await res.text();
        for (const h of ['Separation', 'Cushion', 'YAC over Exp', 'Air Yds Share']) expect(html).toContain(h);
        expect(html).toContain('data-flag="nfl-ngs"');
        expect(html).toContain('2025 NFL Next Gen Stats: Receiving');
        const ids = order(html);
        expect(ids.length).toBe(120);
        const best = fx.receiving.reduce((a: any, b: any) => (b.avg_separation > a.avg_separation ? b : a));
        expect(ids[0]).toBe(best.player_gsis_id);
        expect(html).toMatch(/href="\/nfl\/year\/2025\/team\/\d+">[A-Z]{2,3}</);
        // the week links: the season and every week with rows
        expect(html).toContain('href="/nfl/year/2025/ngs/receiving?week=19"');
    }, 60_000);

    test('?sort= a board column re-sorts; any other value keeps the default', async () => {
        const html = await (await render('rushing', '?sort=efficiency')).text();
        const most = fx.rushing.reduce((a: any, b: any) => (b.efficiency > a.efficiency ? b : a));
        expect(order(html)[0]).toBe(most.player_gsis_id);
        const dflt = await (await render('rushing', '?sort=passer_rating')).text();
        const best = fx.rushing.reduce((a: any, b: any) => (b.rush_yards_over_expected_per_att > a.rush_yards_over_expected_per_att ? b : a));
        expect(order(dflt)[0]).toBe(best.player_gsis_id);
    }, 60_000);

    test('a week board reads that week and drops the preseason', async () => {
        reads.length = 0;
        const html = await (await render('receiving', '?week=3')).text();
        expect(reads).toContain('receiving 2025 3');
        expect(order(html).length).toBe(fx.receiving_week3.filter((r: any) => r.season_type === 'REG').length);
        expect(html).toContain('Week 3');
    }, 60_000);

    test('a failed read: the outage note, never an empty board, and the response is not cached', async () => {
        down = true;
        try {
            const res = await render('passing');
            const html = await res.text();
            expect(html).toContain('Next Gen Stats are unavailable right now.');
            expect(order(html)).toEqual([]);
            expect(res.headers.get('Cache-Control')).toBe('no-store');
        } finally { down = false; }
    }, 60_000);

    test("flag off, the NFL site off, or a board NGS does not have: the site's 404, and no read", async () => {
        reads.length = 0;
        await expect(render('defense')).rejects.toThrow(/route \/404/);
        for (const flags of [{ 'nfl-ngs': false }, { 'nfl-ngs': true, nfl: false }]) {
            // the container has no /404 page, so the page's rewrite to it surfaces as this error (as test/agentDemo.render.test.ts)
            await expect(render('passing', '', flags)).rejects.toThrow(/route \/404/);
        }
        expect(reads).toEqual([]);
    }, 60_000);
});
