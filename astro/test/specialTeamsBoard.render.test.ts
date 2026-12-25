import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { modifyMetricForCategory } from '../src/utils/misc';
import { SDV_TEAM_METRIC_CATEGORIES, teamBoardColumns, teamCategoryFirstSeason } from '../src/utils/constants';
import { joinSpecialTeams } from '../src/resources/sdv';
import { flaggedTeamCategories, prepareTeamCategory } from '../src/routes/leaderboards';
import { isPlusGatedPage, teamBoardLive } from '../src/utils/plus';
import { phaseCell, specialTeamsFirstSeason } from '../src/utils/specialTeamsPhase';
import { PHASES } from '../src/utils/specialTeamsColumns';

// ACC-2026-0493 'special-teams-board': every team's punts, kickoffs, returns and field goals on one sortable board, both
// leagues, rendered from every 2025 row of the two special_teams_phase releases (test/fixtures/README.md) joined to the
// team keys of the season's team_summaries.
const json = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url)).toString()).data;
const KEYS = ['pos_team', 'team_id', 'season', 'conference', 'division', 'fbs_class'];
const teams = (rows: any[]) => rows.map((r) => Object.fromEntries(KEYS.filter((k) => k in r).map((k) => [k, r[k]])));
const DATA = {
    cfb: { teams: teams(json('cfb-situational-2025.json')), phases: json('special-teams-board-cfb-2025.json') },
    nfl: { teams: teams(json('nfl-situational-2025.json')), phases: json('special-teams-board-nfl-2025.json') },
} as Record<'cfb' | 'nfl', { teams: any[]; phases: any[] }>;
type L = keyof typeof DATA;

const state = vi.hoisted(() => ({ down: false }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => {
    const m = await orig<typeof import('../src/resources/sdv')>();
    return {
        ...m,
        retrieveTeamSummaries: async () => { throw new Error('the board reads special_teams_phase'); },
        // the real join over the released rows
        retrieveSpecialTeamsBoard: async (_s: number, _p: unknown, league: L) => {
            if (state.down) throw new Error('down');
            return m.joinSpecialTeams(DATA[league].teams, DATA[league].phases);
        },
        retrievePercentiles: async () => [],
        sdvIngestStamp: async () => undefined,
    };
});

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
beforeEach(() => { state.down = false; });

const ON = { 'special-teams-board': true };
const prefix = (l: L) => (l === 'nfl' ? '/nfl' : '');
async function render(league: L, metric?: string) {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: 2025, category: 'special-teams', metric: metric ?? modifyMetricForCategory('special-teams', 'net_adj_epa', league) },
        request: new Request(`https://gameonpaper.com${prefix(league)}/year/2025/teams/special-teams`),
        locals: { league, flagOverrides: ON } as any,
    });
}
const order = (html: string, l: L) => [...new Set([...html.matchAll(new RegExp(`href="${prefix(l)}/year/2025/team/(\\d+)"`, 'g'))].map((m) => m[1]))];

/** board column -> the release's rank column */
const RANKS: Record<string, string> = {
    st_epa_per_game: 'st_rank', punt_epa_edge: 'punt_rank', kickoff_epa_edge: 'kickoff_rank',
    punt_return_epa_edge: 'punt_return_rank', kick_return_epa_edge: 'kick_return_rank', fg_moe_shrunk: 'fg_rank',
};

describe.each([['cfb', 136], ['nfl', 32]] as [L, number][])("'special-teams-board': the %s board", (league, count) => {
    test('every team, every column signed, the total first', async () => {
        const html = await render(league);
        for (const h of Object.values(SDV_TEAM_METRIC_CATEGORIES['special-teams'])) expect(html).toContain(h);
        expect(html).toContain('data-flag="special-teams-board"');
        const table = html.slice(html.indexOf('<tbody'), html.lastIndexOf('</tbody>')).replace(/<[^>]*>/g, ' ');
        expect(table).not.toMatch(/NaN|undefined|N\/A|[+-][+-]|\+0\.00%/);
        // six signed values a team
        expect(table.match(/[+-]\d+\.\d/g)!.length).toBeGreaterThanOrEqual(6 * count);
        const ids = order(html, league);
        expect(ids.length).toBe(count);
        const by = new Map(DATA[league].phases.map((r) => [String(r.team_id), r]));
        expect(by.get(ids[0]).st_rank).toBe(1);
        const best = by.get(ids[0]).st_epa_per_game;
        expect(html).toContain(`+${best.toFixed(2)}`);
        expect(html).toMatch(/[+-]\d+\.\d%/);
        // the board says what its numbers leave out, and does not borrow the EPA boards' garbage-time note
        expect(html).toContain('Garbage time is left out.');
        expect(html).not.toContain('Adj EPA/Play');
        // every 2025 team is above the field goal model, so the board says where the average team sits
        expect(html).toContain(`which the average team beat by ${league === 'nfl' ? '3.2' : '3.4'} percentage points in 2025.`);
        expect(html.match(/Regular season games only/g)?.length ?? 0).toBe(league === 'nfl' ? 1 : 0);
        expect(html).toContain(league === 'nfl' ? 'Regular season games only.' : 'FBS vs FBS games only.');
    }, 60_000);

    test.each(Object.entries(RANKS))('sorted by %s, the teams come in the order of the producer\'s %s', async (metric, rank) => {
        const by = new Map(DATA[league].phases.map((r) => [String(r.team_id), r[rank]]));
        const ranks = order(await render(league, metric), league).map((id) => by.get(id));
        expect(ranks.length).toBe(count);
        expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    }, 60_000);

    test('a value falls as its rank does, so the sort and the numbers agree', () => {
        const rows = joinSpecialTeams(DATA[league].teams, DATA[league].phases) as any[];
        for (const m of Object.keys(RANKS)) {
            const sorted = [...rows].sort((a, b) => a[`${m}_rank`] - b[`${m}_rank`]);
            for (let i = 1; i < sorted.length; i++) {
                if (sorted[i][`${m}_rank`] > sorted[i - 1][`${m}_rank`]) expect(sorted[i][m], `${m} ${sorted[i].pos_team}`).toBeLessThanOrEqual(sorted[i - 1][m] + 1e-9);
            }
        }
    });

    test('a failed read says so', async () => {
        state.down = true;
        const html = await render(league);
        expect(html).toContain('The special teams board could not be loaded.');
        expect(order(html, league)).toEqual([]);
    }, 60_000);

    test('off, it is not offered and its route is not live; on, it is free', () => {
        const path = `${prefix(league)}/year/2025/teams/special-teams`;
        expect(flaggedTeamCategories(league, { flagOverrides: { 'special-teams-board': false } } as any)).not.toContain('special-teams');
        expect(flaggedTeamCategories(league, { flagOverrides: ON } as any)).toContain('special-teams');
        expect(teamBoardLive('special-teams', 2025, () => false, league)).toBe(false);
        const route = (on: boolean) => prepareTeamCategory({
            params: { year: '2025', category: 'special-teams' }, url: new URL(`https://gameonpaper.com${path}`), locals: { flagOverrides: { 'special-teams-board': on } },
        } as any, league);
        expect(route(false)).toEqual({ notFound: true });
        expect(route(true)).toEqual({ season: 2025, category: 'special-teams', metric: 'st_epa_per_game' });
        expect(isPlusGatedPage(path, { preview: true, flagOverrides: { 'gop-plus': true, ...ON } })).toBe(false);
    });
});

describe('the join', () => {
    test("the board's values are the team page table's", () => {
        for (const league of ['cfb', 'nfl'] as L[]) {
            const rows = joinSpecialTeams(DATA[league].teams, DATA[league].phases) as any[];
            for (const row of rows) {
                const p = DATA[league].phases.find((x) => x.team_id === row.team_id);
                for (const { key } of PHASES) expect(row[`${key}_epa_edge`]).toBe(phaseCell(p, key)!.perKick);
                expect(Object.keys(teamBoardColumns('special-teams', league) ?? {}).every((c) => row[`${c}_rank`] >= 1)).toBe(true);
            }
        }
    });

    test('a team with no kick in a phase has neither value nor rank there, and a team outside the season\'s list is left out', () => {
        const [a, b] = DATA.cfb.phases;
        const rows = joinSpecialTeams(DATA.cfb.teams.filter((t) => t.team_id === a.team_id), [{ ...a, punt_return_n: 0, punt_return_epa_shrunk: null, punt_return_epa_per_game: null }, b]) as any[];
        expect(rows.map((r) => r.team_id)).toEqual([a.team_id]);
        expect([rows[0].punt_return_epa_edge, rows[0].punt_return_epa_edge_rank]).toEqual([null, null]);
        expect(rows[0].punt_epa_edge_rank).toBe(a.punt_rank);
    });

    test('the college board starts with the release', () => {
        expect(teamCategoryFirstSeason('special-teams', 'cfb')).toBe(specialTeamsFirstSeason('cfb'));
        expect(teamBoardLive('special-teams', 2013, () => true, 'cfb')).toBe(false);
    });
});
