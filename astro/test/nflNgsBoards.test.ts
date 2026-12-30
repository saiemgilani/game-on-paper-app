import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { checkEveryColumn } from './helpers/columnPicker';
import { ngsTeamsCheck, ngsBoardCheck, ngsTTL, ngsWeeksCheck } from '../src/resources/ngs';
import { NGS_BOARDS, formatNgs, ngsBoard, ngsBoardPath, ngsRows, ngsSeasons, ngsWeek, ngsWeekLabel } from '../src/utils/ngs';

// The NFL Next Gen Stats boards ('nfl-ngs', ACC-2026-0181), from real 2025 rows: test/fixtures/nfl-ngs-2025.json
// (captured 2026-12-07; the season boards, week 3 receiving with its preseason rows, and nfl.team_info).
const fx = JSON.parse(readFileSync(new URL('./fixtures/nfl-ngs-2025.json', import.meta.url)).toString());
const teams = new Map<number, { abbr: string; espnId: string }>(fx.team_info.map((t: any) => [t.nflverse_team_id, { abbr: t.abbreviation, espnId: String(t.team_id) }]));

const reads: string[] = [];
let down = false;
let indexDown = false;
let teamsDown = false;
let omitTeam = false;
vi.mock('../src/resources/ngs', async (orig) => ({
    ...(await orig<typeof import('../src/resources/ngs')>()),
    retrieveNgsRows: async (board: { slug: string }, season: number, week: number | null) => {
        reads.push(`${board.slug} ${season} ${week}`);
        if (down) throw new Error('Data API down');
        return week === 3 ? fx.receiving_week3 : fx[board.slug];
    },
    retrieveNgsTeams: async () => {
        if (teamsDown) throw new Error('private team response');
        if (omitTeam) {
            const partial = new Map(teams);
            partial.delete(Number(fx.receiving[0].team_id));
            return partial;
        }
        return teams;
    },
    retrieveNgsWeeks: async () => {
        if (indexDown) throw new Error('private index response');
        return [1, 2, 3, 19];
    },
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

    test("?week= is 1 to the season's last postseason week (18 + 4 since 2021, 17 + 4 before) or the season board", () => {
        const wk = (q: string, season = 2025) => ngsWeek(new URLSearchParams(q), season);
        expect(wk('week=3')).toBe(3);
        expect(wk('week=22')).toBe(22);
        expect(wk('week=21', 2019)).toBe(21);
        expect(wk('week=22', 2019)).toBeNull();
        for (const w of ['0', '23', '3.5', 'x', '', '-1', '003']) expect(wk(`week=${w}`), w).toBeNull();
        expect(wk('')).toBeNull();
    });

    test('postseason weeks read as their round: the count runs on from 17 regular-season weeks before 2021, 18 since', () => {
        expect(ngsWeekLabel(5, 2025)).toBe('Week 5');
        expect(ngsWeekLabel(18, 2025)).toBe('Week 18');
        expect(ngsWeekLabel(19, 2025)).toBe('Wild Card');
        expect(ngsWeekLabel(22, 2025)).toBe('Super Bowl');
        expect(ngsWeekLabel(18, 2019)).toBe('Wild Card');
        expect(ngsWeekLabel(21, 2019)).toBe('Super Bowl');
    });

    test('the free season cache rejects weekly rows and a weekly cache rejects another period', () => {
        // The original capture selected the metric columns only. Restore
        // the exact season/week query values recorded in fixtures/README.
        const page = (rows: Record<string, unknown>[], week: number) => ({
            data: rows.map(row => ({ ...row, season: 2025, week })), next: null, count: rows.length,
        });
        for (const board of NGS_BOARDS) {
            const check = ngsBoardCheck(board, 2025, null);
            expect(check(page(fx[board.slug], 0))).toBe(true);
            const other = NGS_BOARDS.find(b => b.slug !== board.slug)!;
            expect(check(page(fx[other.slug], 0))).toBe(false);
            const volume = { passing: 'attempts', rushing: 'rush_attempts', receiving: 'targets' }[board.slug];
            const sample = fx[board.slug][0];
            for (const count of [-1, 1.25]) expect(check(page([{ ...sample, [volume]: count }], 0))).toBe(false);
        }
        const receiving = ngsBoard('receiving')!;
        const free = ngsBoardCheck(receiving, 2025, null);
        const season = page(fx.receiving, 0);
        const weekly = page(fx.receiving_week3, 3);
        const week = ngsBoardCheck(receiving, 2025, 3);
        expect(week(weekly)).toBe(true);
        const reg = fx.receiving_week3.find((r: { season_type: string }) => r.season_type === 'REG');
        expect(week(page([...fx.receiving_week3, reg], 3))).toBe(false);
        expect(week(page([{ ...reg, player_gsis_id: ' ' }], 3))).toBe(false);
        expect(week(page([{ ...reg, player_gsis_id: reg.player_gsis_id.slice(3) }], 3))).toBe(false);
        // The feed can report a null metric. A missing or malformed column means
        // this row cannot be sorted alongside the rest of the published board.
        const { avg_separation, ...short } = reg;
        expect(week(page([short], 3))).toBe(false);
        expect(week(page([{ ...short, avg_separation: String(avg_separation) }], 3))).toBe(false);
        expect(week(page([{ ...short, avg_separation: null }], 3))).toBe(true);
        for (const patch of [{ receptions: reg.targets + 1 }, { receptions: -1 }, { catch_percentage: 101 },
            { catch_percentage: reg.catch_percentage / 100 }]) {
            expect(week(page([{ ...reg, ...patch }], 3))).toBe(false);
        }
        for (const pct of [18.7, 18.75, 18.8]) {
            expect(week(page([{ ...reg, targets: 16, receptions: 3, catch_percentage: pct }], 3))).toBe(true);
        }
        expect(week(page([{ ...reg, catch_percentage: null }], 3))).toBe(true);
        const padded = fx.receiving_week3.find((r: { season_type: string; team_id: string }) =>
            r.season_type === 'REG' && r.team_id.startsWith('0'));
        const numeric = { ...padded, team_id: Number(padded.team_id) };
        expect(week(page([numeric], 3))).toBe(true);
        expect(week(page([padded, numeric], 3))).toBe(false);
        const secondTeam = { ...padded, team_id: numeric.team_id + 1 };
        expect(week(page([padded, secondTeam], 3))).toBe(false);
        const postseason = [padded, secondTeam].map(row => ({ ...row, season_type: 'POST', week: 19 }));
        const wildcard = ngsBoardCheck(receiving, 2025, 19);
        expect(wildcard(page(postseason.slice(0, 1), 19))).toBe(true);
        expect(wildcard(page(postseason, 19))).toBe(false);
        expect(ngsBoardCheck(receiving, 2025, 23)(page([{ ...postseason[0], week: 23 }], 23))).toBe(false);
        expect(week(page([{ ...reg, team_id: null }], 3))).toBe(false);
        const pre = fx.receiving_week3.filter((r: { season_type: string }) => r.season_type === 'PRE');
        expect(ngsBoardCheck(receiving, 2025, 19)(page(pre, 19))).toBe(false);
        expect(free(weekly)).toBe(false);
        expect(week(season)).toBe(false);
        expect(ngsBoardCheck(receiving, 2025, 2)(weekly)).toBe(false);
        expect(ngsBoardCheck(receiving, 2024, null)(season)).toBe(false);
        expect(free({ ...season, next: 'more' })).toBe(false);
        expect(free({ ...season, count: season.count + 1 })).toBe(false);
        expect(free({ ...season, data: [...season.data.slice(1), weekly.data.at(-1)!] })).toBe(false);
        expect(free(page(fx.receiving_week3, 0))).toBe(false);
    });

    test('rushing shares and passing percentages use the units printed on the board', () => {
        for (const [slug, key, max] of [
            ['rushing', 'rush_pct_over_expected', 1], ['rushing', 'percent_attempts_gte_eight_defenders', 100],
            ['passing', 'expected_completion_percentage', 100], ['passing', 'aggressiveness', 100],
        ] as const) {
            const check = ngsBoardCheck(ngsBoard(slug)!, 2025, null);
            const row = { ...fx[slug][0], season: 2025, week: 0 };
            // Isolate the unit boundary. A nonzero CPOE would make one
            // endpoint impossible regardless of the xComp scale.
            if (key === 'expected_completion_percentage') row.completion_percentage_above_expectation = 0;
            const valid = (v: number | null) => check({ data: [{ ...row, [key]: v }], count: 1, next: null });
            for (const v of [null, 0, row[key], max]) expect(valid(v), key).toBe(true);
            for (const v of [-0.01, max + 0.01]) expect(valid(v), key).toBe(false);
        }
    });

    test('both the board and the week selector retry when only preseason games have arrived', () => {
        const pre = fx.receiving_week3.filter((r: { season_type: string }) => r.season_type === 'PRE');
        expect(pre.length).toBeGreaterThan(0);
        expect(ngsTTL({ data: [] })).toBe(60);
        expect(ngsTTL({ data: pre })).toBe(60);
        expect(ngsTTL({ data: fx.receiving_week3 })).toBe(21600);
        expect(ngsTTL({ data: fx.receiving })).toBe(21600);
    });

    test('a week index must be complete, in season and linked to a valid round', () => {
        const data = fx.receiving_week3.map(({ season_type }: { season_type: string }) => ({ season: 2025, week: 3, season_type }));
        const page = { data, count: data.length, next: null };
        const check = ngsWeeksCheck(2025);
        expect(check(page)).toBe(true);
        expect(check({ ...page, next: 'more' })).toBe(false);
        expect(check({ ...page, count: page.count + 1 })).toBe(false);
        expect(check({ ...page, count: 5000, data: Array(5000).fill(data[0]) })).toBe(false);
        for (const patch of [{ season: 2024 }, { week: 0 }, { week: 23 }, { week: '3' }, { season_type: 'POST' }]) {
            expect(check({ ...page, data: [{ ...data[0], ...patch }, ...data.slice(1)] })).toBe(false);
        }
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

    test('efficiency sorts lowest first (lower is more north-south), missing values still last', () => {
        const rows = ngsRows(fx.rushing, teams, ngsBoard('rushing')!, 'efficiency');
        const best = fx.rushing.reduce((a: any, b: any) => (b.efficiency < a.efficiency ? b : a));
        expect(rows[0].gsis).toBe(best.player_gsis_id);
        const withNull = ngsRows([{ ...fx.rushing[0], player_gsis_id: '00-0000001', efficiency: null }, ...fx.rushing], teams, ngsBoard('rushing')!, 'efficiency');
        expect(withNull[withNull.length - 1].gsis).toBe('00-0000001');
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
        expect(html).toContain('href="/nfl/year/2025/ngs/receiving?week=19">Wild Card<');
    }, 60_000);

    test('?sort= a board column re-sorts; any other value keeps the default', async () => {
        const html = await (await render('rushing', '?sort=efficiency')).text();
        const least = fx.rushing.reduce((a: any, b: any) => (b.efficiency < a.efficiency ? b : a));
        expect(order(html)[0]).toBe(least.player_gsis_id);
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

    test('equal values share a rank ("T-<n>") and unequal ones do not; the sorted column carries the arrow', async () => {
        const rank = (html: string) => [...html.matchAll(/<tr[^>]*>\s*<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1].trim());
        const tgt = await (await render('receiving', '?sort=targets')).text();
        const counts: number[] = fx.receiving.map((r: any) => r.targets).sort((a: number, b: number) => b - a);
        const want = counts.map((v) => `${counts.filter((x) => x === v).length > 1 ? 'T-' : ''}${counts.indexOf(v) + 1}`);
        expect(want.some((r) => r.startsWith('T-'))).toBe(true);
        expect(rank(tgt)).toEqual(want);
        expect(tgt).toMatch(/>Tgt<\/a>\s*<i class="bi bi-arrow-down"/);
        expect(rank(await (await render('receiving')).text())).toEqual(counts.map((_, i) => String(i + 1)));
        expect(await (await render('rushing', '?sort=efficiency')).text()).toMatch(/>Efficiency<\/a>\s*<i class="bi bi-arrow-up"/);
    }, 60_000);

    test('every board has the Hide columns menu, with the sorted column locked', async () => {
        for (const [slug, locked] of [['passing', 'CPOE'], ['receiving', 'Separation'], ['rushing', 'RYOE/Att']]) {
            const html = await (await render(slug)).text();
            await checkEveryColumn(html, `https://gameonpaper.com/nfl/year/2025/ngs/${slug}`, { locked: [locked] });
        }
        await checkEveryColumn(await (await render('rushing', '?sort=efficiency')).text(), 'https://gameonpaper.com/nfl/year/2025/ngs/rushing?sort=efficiency', { locked: ['Efficiency'] });
        expect(await (await render('passing', '', { 'nfl-ngs': true, 'hide-columns': false })).text()).not.toContain('data-flag="hide-columns"');
    }, 60_000);

    test('a truncated or ambiguous team map cannot supply ranking links', () => {
        const data = fx.team_info;
        const page = { data, count: data.length, next: null };
        expect(ngsTeamsCheck(page)).toBe(true);
        expect(ngsTeamsCheck({ ...page, next: 2 })).toBe(false);
        expect(ngsTeamsCheck({ ...page, count: data.length + 1 })).toBe(false);
        for (const patch of [{ team_id: data[1].team_id }, { nflverse_team_id: data[1].nflverse_team_id },
            { abbreviation: '' }, { team_id: 'invalid' }]) {
            expect(ngsTeamsCheck({ ...page, data: [{ ...data[0], ...patch }, ...data.slice(1)] })).toBe(false);
        }
    });

    test('the boards explain units and ranks without deriving tracking rates from total volume', async () => {
        const passing = await (await render('passing')).text();
        expect(passing).toContain('CPOE is measured in percentage points');
        expect(passing).toContain('Time to Throw (s)');
        const receiving = await (await render('receiving')).text();
        expect(receiving).toContain('Air Yds Share %');
        expect(receiving).toContain('Ranks use unrounded values');
        const rushing = await (await render('rushing')).text();
        expect(rushing).toContain('Time to LOS (s)');
        expect(rushing).toContain('carries with an estimate');
        const henry = fx.rushing.find((r: any) => r.player_display_name === 'Derrick Henry');
        expect((henry.rush_yards_over_expected / henry.rush_attempts).toFixed(2)).toBe('1.04');
        const row = rushing.split('Derrick Henry</strong>')[1].split('</tr>')[0];
        for (const value of ['+1.05', '43.4', '39.1']) expect(row).toContain('>' + value + '<');
    }, 60_000);

    test('a partial team directory retains available links and all ranks without caching', async () => {
        omitTeam = true;
        try {
            const res = await render('receiving');
            const html = await res.text();
            expect(html).toContain('Some team links are unavailable.');
            expect(html).toMatch(/href="\/nfl\/year\/2025\/team\/\d+">[A-Z]{2,3}</);
            expect(order(html)).toHaveLength(120);
            expect(res.headers.get('Cache-Control')).toBe('no-store');
        } finally { omitTeam = false; }
    }, 60_000);

    test('team lookup failures preserve the ordered board and week links without caching', async () => {
        const intact = await (await render('receiving', '?week=3')).text();
        teamsDown = true;
        try {
            const res = await render('receiving', '?week=3');
            const html = await res.text();
            expect(order(html)).toEqual(order(intact));
            expect(order(html)).toHaveLength(fx.receiving_week3.filter((r: any) => r.season_type === 'REG').length);
            expect(html).toContain('Team links are unavailable.');
            expect(html).toContain('data-ngs-weeks');
            expect(html).not.toMatch(/href="\/nfl\/year\/2025\/team\/\d+">[A-Z]{2,3}</);
            expect(html).not.toContain('private team response');
            expect(res.headers.get('Cache-Control')).toBe('no-store');
        } finally { teamsDown = false; }
    }, 60_000);

    test('a failed week index keeps the published board and season link available uncached', async () => {
        indexDown = true;
        try {
            const res = await render('receiving', '?week=3');
            const html = await res.text();
            expect(order(html)).toHaveLength(fx.receiving_week3.filter((r: any) => r.season_type === 'REG').length);
            expect(html).toContain('Weekly links are unavailable.');
            expect(html).toContain('href="/nfl/year/2025/ngs/receiving">Season</a>');
            expect(html).not.toContain('private index response');
            expect(html).not.toContain('data-ngs-weeks');
            expect(res.headers.get('Cache-Control')).toBe('no-store');
        } finally { indexDown = false; }
    }, 60_000);

    test('a failed read: the outage note, never an empty board, and the response is not cached', async () => {
        down = true;
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const res = await render('passing');
            const html = await res.text();
            expect(html).toContain('Next Gen Stats are unavailable right now.');
            expect(order(html)).toEqual([]);
            expect(html).toContain('href="/nfl/year/2025/ngs/passing?week=19">Wild Card<');
            indexDown = true;
            try {
                const week = await (await render('receiving', '?week=3&sort=targets')).text();
                expect(week).toContain('href="/nfl/year/2025/ngs/receiving?sort=targets">Season</a>');
            } finally { indexDown = false; }
            expect(res.headers.get('Cache-Control')).toBe('no-store');
            expect(JSON.stringify(log.mock.calls)).not.toContain('Data API down');
        } finally { down = false; log.mockRestore(); }
    }, 60_000);

    test("flag off, the NFL site off, or a board NGS does not have: the site's 404, and no read", async () => {
        reads.length = 0;
        await expect(render('defense')).rejects.toThrow(/route \/404/);
        const cases: Record<string, boolean>[] = [{ 'nfl-ngs': false }, { 'nfl-ngs': true, nfl: false }];
        for (const flags of cases) {
            // the container has no /404 page, so the page's rewrite to it surfaces as this error (as test/agentDemo.render.test.ts)
            await expect(render('passing', '', flags)).rejects.toThrow(/route \/404/);
        }
        expect(reads).toEqual([]);
    }, 60_000);
});
