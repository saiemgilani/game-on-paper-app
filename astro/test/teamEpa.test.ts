import type { AstroGlobal } from 'astro';
import { beforeEach, expect, test, vi } from 'vitest';
import { prepareTeamEpa } from '../src/routes/teamEpa';
import { metrics, seasonsForRange, teamTimeline } from '../src/utils/teamEpa';
import { retrieveRows } from '../src/resources/sdv';
import cfb from './fixtures/team-epa-cfb.json';
import nfl from './fixtures/team-epa-nfl.json';
import TeamEpaRoute from '../src/components/routes/TeamEpaRoute.astro';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { PLUS_OPEN } from './helpers/plusLock';

// The schedule can already be live in August while the ranked metrics still use the prior season.
vi.mock('../src/utils/constants', async orig => ({
    ...(await orig<typeof import('../src/utils/constants')>()), CURRENT_YEAR: 2026, METRIC_YEAR: 2025,
}));
vi.mock('../src/resources/sdv', () => ({ retrieveRows: vi.fn() }));
beforeEach(() => { vi.resetAllMocks(); });

const from = '2025-08-01', to = '2026-02-28';
test.each([
    { team: 333, season: cfb, games: 15, expected: [83.33, 37.02, -14.96, 87.19, -5.08] },
    { team: 12, season: nfl, games: 17, expected: [29.370084, 21.695165, -18.291986, 10.08383, 20.490374] },
])('2025 team $team: every prefix reconciles to both captured boxes', ({ team, season, games, expected }) => {
    const result = teamTimeline([...season.schedule].reverse(), season.boxes, team, from, to);
    expect(result.games).toHaveLength(games);
    expect(result.missing).toEqual([]);
    const ids = new Set<number>();
    for (const game of result.games) {
        ids.add(game.id);
        const rows = season.boxes.filter(b => ids.has(b.game_id));
        const own = rows.filter(r => r.pos_team_id === team);
        const other = rows.filter(r => r.pos_team_id !== team);
        expect(game.running.offense).toBeCloseTo(own.reduce((a, b) => a + b.EPA_overall_offense, 0), 8);
        expect(game.running.pass).toBeCloseTo(own.reduce((a, b) => a + b.EPA_passing_overall, 0), 8);
        expect(game.running.rush).toBeCloseTo(own.reduce((a, b) => a + b.EPA_rushing_overall, 0), 8);
        expect(game.running.defense).toBeCloseTo(-other.reduce((a, b) => a + b.EPA_overall_offense, 0), 8);
        expect(game.running.special).toBeCloseTo(own.reduce((a, b) => a + b.EPA_special_teams, 0)
            - other.reduce((a, b) => a + b.EPA_special_teams, 0), 8);
    }
    metrics.forEach((key, i) => expect(result.totals[key]).toBeCloseTo(expected[i], 5));
});

test('inclusive Eastern dates reset the baseline and include postseason', () => {
    const game = teamTimeline(nfl.schedule, nfl.boxes, 12, '2025-09-05', '2025-09-05');
    expect(game.games).toHaveLength(1);
    expect(game.games[0].id).toBe(401772714);
    expect(game.games[0].values).toEqual(game.games[0].running);
    expect(teamTimeline(cfb.schedule, cfb.boxes, 333, '2026-01-01', to).games.length).toBeGreaterThan(0);
});

test('missing or duplicate boxes are gaps and duplicate finals reject the schedule', () => {
    const box = cfb.boxes[0];
    for (const boxes of [cfb.boxes.slice(1), [...cfb.boxes, box]]) {
        const result = teamTimeline(cfb.schedule, boxes, 333, from, to);
        expect(result.missing.map(g => g.id)).toEqual([box.game_id]);
        expect(result.games).toHaveLength(14);
    }
    expect(() => teamTimeline([...cfb.schedule, cfb.schedule[0]], cfb.boxes, 333, from, to)).toThrow('duplicate');
});

test('uncovered historical finals retain the team and explain gaps without filling missing stats', () => {
    const complete = teamTimeline(nfl.schedule, nfl.boxes, 12, from, to);
    const uncovered = teamTimeline(nfl.schedule, [], 12, from, to);
    expect(uncovered.name).toBe(complete.name);
    expect(uncovered.teams).toEqual([[12, complete.name]]);
    expect(uncovered.games).toEqual([]);
    expect(uncovered.missing.map(g => g.reason)).toEqual(Array(17).fill('No team boxes'));

    const first = nfl.boxes[0];
    const pair = nfl.boxes.filter(b => b.game_id === first.game_id);
    for (const [boxes, reason] of [
        [[first], 'Only one team box'],
        [[first, first], 'Conflicting team boxes'],
        [pair.map(b => ({ ...b, EPA_special_teams: NaN })), 'Incomplete EPA values'],
    ] as const) {
        const rows = [...boxes, ...nfl.boxes.filter(b => b.game_id !== first.game_id)];
        const { games, missing, totals } = teamTimeline(nfl.schedule, rows, 12, from, to);
        expect(missing).toMatchObject([{ id: first.game_id, reason }]);
        expect(games).toHaveLength(16);
        for (const key of metrics) {
            expect(totals[key]).toBeCloseTo(complete.totals[key] - complete.games[0].values[key], 8);
        }
    }
});

test('requests span at most four available seasons', () => {
    const available = [2021, 2022, 2023, 2024, 2025];
    expect(seasonsForRange('2022-08-01', to, available)).toEqual([2022, 2023, 2024, 2025]);
    expect(seasonsForRange('2022-08-01', to, [2022, 2024, 2025])).toEqual([]);
    for (const invalid of ['2021-12-01', '2025-02-29', '2028-01-01', 'invalid', '2026-03-01']) {
        expect(seasonsForRange(invalid, to, available)).toEqual([]);
    }
});

function ctx(query: string, preview = false) {
    return { url: new URL('https://gameonpaper.com/charts/team-epa?' + query), locals: { preview },
        cache: { set: vi.fn() }, response: { headers: new Headers(), status: 200 } } as unknown as AstroGlobal;
}

test('an explicit timeline override changes access before fetching a captured season', async () => {
    const request = ctx(`team=333&from=${from}&to=${to}`);
    request.locals.flagOverrides = { 'team-epa-timeline': false };
    expect(await prepareTeamEpa(request, 'cfb')).toBeNull();
    expect(retrieveRows).not.toHaveBeenCalled();
    request.locals.flagOverrides = { 'team-epa-timeline': true };
    vi.mocked(retrieveRows).mockResolvedValueOnce(cfb.schedule).mockResolvedValueOnce(cfb.boxes);
    const page = await prepareTeamEpa(request, 'cfb');
    expect(page?.result?.games).toHaveLength(15);
});

test('team-epa-timeline stays private, rejects invalid requests and never caches a failed read', async () => {
    expect(await prepareTeamEpa(ctx(''), 'cfb')).toBeNull();
    const bad = ctx('team=-1', true);
    await prepareTeamEpa(bad, 'cfb');
    expect(bad.response.status).toBe(400);
    expect(retrieveRows).not.toHaveBeenCalled();
    vi.mocked(retrieveRows).mockRejectedValue(new Error('offline'));
    const failed = ctx('', true);
    await prepareTeamEpa(failed, 'cfb');
    expect(failed.response.status).toBe(503);
    expect(failed.response.headers.get('cache-control')).toContain('no-store');
});

test('team-epa-timeline uses the NFL ESPN schedule and two strict reads for a whole season', async () => {
    vi.mocked(retrieveRows).mockResolvedValueOnce(nfl.schedule).mockResolvedValueOnce(nfl.boxes);
    const page = await prepareTeamEpa(ctx(`team=12&from=${from}&to=${to}`, true), 'nfl');
    expect(page?.result?.games).toHaveLength(17);
    expect(vi.mocked(retrieveRows).mock.calls.map(([lg, table, query, , strict]) => [lg, table, query, strict]))
        .toEqual([
            ['nfl', 'espn_schedule', {
                season: '2025', limit: '10000',
                select: 'game_id,start_date,completed,season_type_id,home_id,home_team,away_id,away_team',
            }, true],
            ['nfl', 'adv_team', {
                season: '2025', limit: '10000',
                select: 'game_id,pos_team_id,EPA_overall_offense,EPA_passing_overall,EPA_rushing_overall,EPA_special_teams',
            }, true],
        ]);
});

test('before ranked metrics open, the default timeline still requests the current schedule and boxes', async () => {
    vi.mocked(retrieveRows).mockResolvedValue([]);
    await prepareTeamEpa(ctx('', true), 'nfl');
    expect(vi.mocked(retrieveRows).mock.calls.map(([, , query]) => query.season))
        .toEqual(['2026', '2026']);
});

test('once Plus opened, a reader without it gets the default team this season, whatever the address asks for', async () => {
    vi.mocked(retrieveRows).mockResolvedValue([]);
    const request = ctx(`team=12&from=${from}&to=${to}`);
    request.locals.flagOverrides = { ...PLUS_OPEN.flagOverrides, 'team-epa-timeline': true };
    const free = await prepareTeamEpa(request, 'cfb');
    expect(free).toMatchObject({ team: 333, locked: true });
    expect(vi.mocked(retrieveRows).mock.calls.map(([, , query]) => query.season)).toEqual(['2026', '2026']);

    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const result = teamTimeline(nfl.schedule, nfl.boxes, 12, from, to);
    const draw = (locked: boolean) => container.renderToString(TeamEpaRoute, {
        props: { league: 'nfl', team: 12, from, to, result, error: '', locked } as any, locals: { league: 'nfl' } as any,
        request: new Request('https://gameonpaper.com/nfl/charts/team-epa'),
    });
    expect(await draw(false)).toMatch(/<select[^>]*name="team"|<form method="get"[^>]*team-epa/);
    const html = await draw(true);
    expect(html).toContain('id="team-epa-plus"');
    expect(html).not.toMatch(/<form method="get"[^>]*team-epa/);
});
