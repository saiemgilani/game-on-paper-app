// 'bball-inside-the-game': nba.com's Inside the Game numbers on the NBA/WNBA player page, the NBA team page and an NBA
// game page. The season rows below are stats.nba.com's own 2025-26 leaders rows (sdv-py's captured fixtures
// cap_*leaders_nba.json, renamed to the compile's snake_case columns); the game report rows follow sdv-py's
// nba_game_report parser. The tables do not exist on the Data API until the first nightly after the releases, so the
// reads answer 500 today: every read here is mocked, and a 500 is checked to be the panel's "unavailable" line.
// Only the six NBA season tables are served (SERVED in resources/insideTheGame.ts); the held-off WNBA and game report
// paths are tested with SERVED patched.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { bballOnly } from './helpers/flags';
import { seasonPlayerRows } from './nba/rows';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const fetched: string[] = [];
vi.stubGlobal('fetch', async (input: RequestInfo | URL) => { fetched.push(String(input instanceof Request ? input.url : input)); throw new Error('no network in tests'); });
afterAll(() => { vi.unstubAllGlobals(); expect(fetched).toEqual([]); });

const sdv = vi.hoisted(() => ({ rows: vi.fn(), from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRows: (...a: unknown[]) => sdv.rows(...a),
    retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a),
}));
const pro = vi.hoisted(() => ({ game: vi.fn() }));
vi.mock('../src/resources/impactBox', async (orig) => ({ ...(await orig<typeof import('../src/resources/impactBox')>()), retrieveProGame: (...a: unknown[]) => pro.game(...a) }));
vi.mock('../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async () => seasonPlayerRows(),
    retrieveLeagueContextRows: async () => [{ season: 2026, kind: 'total', key1: null, key2: null, attempts: 2000, makes: 890, fg3a: 0, fg3m: 0 }],
    retrievePlayerShots: async () => [],
    retrieveTeamShots: async () => [{ game_id: '0022500001', x_legacy: 0, y_legacy: 40, shot_distance: 4, shot_value: 2, shot_result: 'Made Shot' }],
    retrievePlayerGameRows: async () => [],
    retrievePlayerSeasons: async () => [2026],
}));

import PlayerInsideTheGame from '../src/components/nba/PlayerInsideTheGame.astro';
import TeamInsideTheGame from '../src/components/nba/TeamInsideTheGame.astro';
import NbaInsideTheGame from '../src/components/nba/game/NbaInsideTheGame.astro';
import { NBA_READ_TIMEOUT_MS } from '../src/resources/nbaGames';
import { SERVED, hasGameReport, hasTeamItg, playerTables, retrieveGameItg, retrievePlayerItg, retrieveTeamItg } from '../src/resources/insideTheGame';
import { prepareBasketballPlayer } from '../src/routes/basketball/player';
import { prepareBasketballTeam } from '../src/routes/basketball/team';
import { FLAGS } from '../src/utils/features';
import { clipHref, clockSeconds, shotsInOrder, signed, spotlightsByModule, teamLeaders, teamShotLines, zoneByType } from '../src/utils/insideTheGame';

// stats.nba.com 2025-26 regular season (sdv-py tests/nba/fixtures/cap_*leaders_nba.json)
const DEROZAN = { player_id: 201942, first_name: 'DeMar', last_name: 'DeRozan', team_id: 1610612758, team_abbreviation: 'SAC', fga: 984, fgm: 496, fg_pct: 0.50406504065,
    avg_shot_quality: 0.438, avg_made_shot_quality: 0.475, avg_missed_shot_quality: 0.401, fg_pct_above_expected: 0.066, fg3_pct_above_expected: -0.016,
    avg_defender_pressure_score: 0.879, avg_defender_ball_distance: 28.4, avg_shot_quality_rank: 40, fg_pct_above_expected_rank: 5 };
const DURANT = { player_id: 201142, first_name: 'Kevin', last_name: 'Durant', team_id: 1610612745, team_abbreviation: 'HOU', games_played: 78, frames: 416894, avg_gravity_score: 16.1957346,
    avg_on_ball_perimeter_gravity_score: 13.5634965, avg_off_ball_perimeter_gravity_score: 18.491637, avg_on_ball_interior_gravity_score: 10.6744494, avg_off_ball_interior_gravity_score: 12.536709,
    on_ball_perimeter_frames: 102215, off_ball_perimeter_frames: 227376, on_ball_interior_frames: 24174, off_ball_interior_frames: 63129 };
const SGA = { player_id: 1628983, first_name: 'Shai', last_name: 'Gilgeous-Alexander', team_id: 1610612760, team_abbreviation: 'OKC', games_played: 68,
    offense: 0.3228602941, defense: 0.1463147058, full: 0.4691764705, shooting: 0.156242647, turnovers: -0.1149088235, rebounds: 0.0420441176, creation: 0.2915455882, on_ball_def: 0.0883191176 };
const ATL_ZONE = { type: 'defense', team_id: 1610612737, gp: 82, poss: 7992, poss_zone: 89, pct_poss_zone: 0.011, pts_per_poss_zone: 1.022, pts_per_poss_no_zone: 0.79,
    fg_pct_zone: 0.5, fg_pct_no_zone: 0.458, fg3_pct_zone: 0.432, fg3_pct_no_zone: 0.356, pct_tov_zone: 0.067, pct_tov_no_zone: 0.107 };
const HANDLE = { game_id: '0022500123', game_date: '2025-11-20', home_team_abbreviation: 'SAC', away_team_abbreviation: 'LAL', team_id: 1610612758, period: 3, start_game_clock: '5:12', handle_score: 84.2, dribbles: 9, total_maneuvers: 4, max_speed: 14.1, video_med_url: 'https://videos.nba.com/clip.mp4' };
const DUNK = { game_id: '0022500123', game_date: '2025-11-20', matchup: 'SAC vs. LAL', period: 1, game_clock_time: '7:03', dunk_score: 71.5, jump_subscore: 60.1, power_subscore: 80.2, style_subscore: 40.3, defensive_contest_subscore: 10 };
const shot = (o: Record<string, unknown>) => ({ period: 1, game_clock: '10:00', shot_type: '2pt', shot_made: false, shooter_player_id: 201942, shooter_first_name: 'DeMar', shooter_last_name: 'DeRozan',
    shooter_team_id: 1610612758, shooter_team_abbreviation: 'SAC', defender_player_id: 2544, defender_first_name: 'LeBron', defender_last_name: 'James', contest_distance: 3.1, shot_distance: 14, exp_fg_pct: 0.4, ...o });

const NBA_STATS = { apiBase: 'https://data.sportsdataverse.org/v1/nba_stats', schema: 'nba_stats', namespace: 'nba' };
const err500 = () => Object.assign(new Error('500 relation does not exist'), { status: 500 });

let container: AstroContainer;
beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-12T16:00:00Z'));
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { sdv.rows.mockReset(); sdv.from.mockReset(); pro.game.mockReset(); });

/** Run `fn` with SERVED patched, restoring it after (the held-off reads' code paths stay tested). */
const served = async (patch: Partial<typeof SERVED>, fn: () => unknown) => {
    const was = { ...SERVED };
    Object.assign(SERVED, patch);
    try { await fn(); } finally { Object.assign(SERVED, was); }
};

describe('the seasons each surface has', () => {
    test("the flag is 'preview'", () => { expect(FLAGS['bball-inside-the-game']).toBe('preview'); });
    test('only the six NBA season tables are served: the game reports and the WNBA stay off', () => {
        expect(SERVED).toEqual({ gameReports: false, wnba: false });
        expect(playerTables('wnba', 2025)).toEqual([]);
        expect(hasGameReport('nba', 2027)).toBe(false);
    });
    test('player tables: NBA 2025-26 on (dunks 2024-25 on), WNBA (once served) shot quality and gravity 2025 on, nothing else', () => served({ wnba: true }, () => {
        expect(playerTables('nba', 2026)).toEqual(['shot_quality', 'gravity', 'leverage', 'handle_scores', 'dunk_scores']);
        expect(playerTables('nba', 2025)).toEqual(['dunk_scores']);
        expect(playerTables('nba', 2024)).toEqual([]);
        expect(playerTables('wnba', 2025)).toEqual(['shot_quality', 'gravity']);
        expect(playerTables('wnba', 2024)).toEqual([]);
        expect(playerTables('mbb', 2026)).toEqual([]);
    }));
    test('team: the NBA from 2025-26; game reports (once served): the NBA from 2026-27', () => served({ gameReports: true }, () => {
        expect([hasTeamItg('nba', 2026), hasTeamItg('nba', 2025), hasTeamItg('wnba', 2026)]).toEqual([true, false, false]);
        expect([hasGameReport('nba', 2027), hasGameReport('nba', 2026), hasGameReport('wnba', 2027), hasGameReport('nba', null)]).toEqual([true, false, false, false]);
    }));
});

describe('the reads', () => {
    test('player: each table by season, regular season and person id, strict and bounded; a 500 is that table null', async () => {
        sdv.from.mockImplementation(async (_s: unknown, table: string) => { if (table === 'leverage') throw err500(); return table === 'shot_quality' ? [DEROZAN] : []; });
        const r = await retrievePlayerItg('nba', 2026, 201942);
        expect(r).toEqual({ shotQuality: [DEROZAN], gravity: [], leverage: null, handles: [], dunks: [] });
        expect(sdv.from).toHaveBeenCalledTimes(5);
        for (const [source, , q, , strict, timeout] of sdv.from.mock.calls) {
            expect(source).toEqual(NBA_STATS);
            expect(q).toMatchObject({ season: '2026', season_type: 'regular-season', player_id: '201942' });
            expect([strict, timeout]).toEqual([true, NBA_READ_TIMEOUT_MS]);
        }
        expect(sdv.from.mock.calls.find((c) => c[1] === 'handle_scores')![2]).toMatchObject({ order: '-handle_score', limit: '10' });
    });
    test('WNBA: no read while not served; once served, wnba_stats shot quality and gravity only', async () => {
        sdv.from.mockResolvedValue([]);
        expect(await retrievePlayerItg('wnba', 2025, 1628932)).toEqual({});
        expect(sdv.from).not.toHaveBeenCalled();
        await served({ wnba: true }, async () => {
            expect(Object.keys(await retrievePlayerItg('wnba', 2025, 1628932))).toEqual(['shotQuality', 'gravity']);
            expect(sdv.from.mock.calls.map((c) => [c[0].schema, c[1]])).toEqual([['wnba_stats', 'shot_quality'], ['wnba_stats', 'gravity']]);
        });
    });
    test('team: zone rows and the three leaders tables by team id; every read failing is four nulls, never a throw', async () => {
        sdv.from.mockRejectedValue(err500());
        expect(await retrieveTeamItg('nba', 2026, 1610612737)).toEqual({ zone: null, shotQuality: null, gravity: null, leverage: null });
        expect(sdv.from.mock.calls.map((c) => c[2].team_id)).toEqual(Array(4).fill('1610612737'));
    });
    test('game: no crosswalk row is no read; a mapped game reads its three tables by the stats game id; a 500 throws (the panel null)', async () => {
        pro.game.mockResolvedValue(null);
        expect(await retrieveGameItg('nba', 2027, '401909088')).toEqual({ gameId: null, shots: [], spotlights: [], moments: [] });
        expect(sdv.from).not.toHaveBeenCalled();
        pro.game.mockResolvedValue({ gameId: '0022600300', teams: { home: 1, away: 2 } });
        sdv.from.mockResolvedValue([]);
        await retrieveGameItg('nba', 2027, '401909088');
        expect(sdv.from.mock.calls.map((c) => [c[1], c[2].game_id])).toEqual([['game_report_shots', '0022600300'], ['game_report_spotlights', '0022600300'], ['game_report_moments', '0022600300']]);
        sdv.from.mockRejectedValueOnce(err500());
        await expect(retrieveGameItg('nba', 2027, '401909088')).rejects.toThrow('500');
    });
});

describe('the pure steps', () => {
    test('signed, leaders, zone views', () => {
        expect([signed(0.066, 3), signed(-0.1149, 3), signed(null)]).toEqual(['+0.066', '−0.115', '—']);
        expect(teamLeaders([{ v: 1 }, { v: null }, { v: 3 }, { v: 2 }, { v: 0 }], (r) => r.v)).toEqual([{ v: 3 }, { v: 2 }, { v: 1 }]);
        expect(zoneByType([ATL_ZONE as any, { ...ATL_ZONE, type: 'offense' } as any])).toMatchObject({ defense: { type: 'defense' }, offense: { type: 'offense' } });
        expect(zoneByType([])).toEqual({ defense: null, offense: null });
    });
    test('shots in game order, and each team’s expected makes as the sum of its expected FG%', () => {
        expect([clockSeconds('11:42'), clockSeconds('PT05M03.00S'), clockSeconds('x')]).toEqual([702, 303, null]);
        const shots = [shot({ period: 2, game_clock: '11:00' }), shot({ game_clock: '2:00', shot_made: true, exp_fg_pct: 0.6 }), shot({ game_clock: '9:30' })] as any[];
        expect(shotsInOrder(shots).map((s) => `${s.period} ${s.game_clock}`)).toEqual(['1 9:30', '1 2:00', '2 11:00']);
        const [line] = teamShotLines(shots);
        expect(line).toMatchObject({ team: 'SAC', shots: 3, makes: 1, counted: 3 });
        expect(line.expected).toBeCloseTo(1.4);
    });
    test('an unreadable clock follows the period’s readable ones in read order; a shot without a result or xFG% is not counted', () => {
        const mixed = [shot({ game_clock: '5:00' }), shot({ game_clock: null, shot_type: 'a' }), shot({ game_clock: '10:00' }), shot({ game_clock: 'x', shot_type: 'b' })] as any[];
        expect(shotsInOrder(mixed).map((s) => s.game_clock ?? s.shot_type)).toEqual(['10:00', '5:00', 'a', 'x']);
        const [line] = teamShotLines([shot({ shot_made: null }), shot({ exp_fg_pct: null }), shot({ shot_made: true })] as any[]);
        expect(line).toMatchObject({ shots: 3, makes: 1, counted: 1 });
    });
    test('a clip link is drawn only for an https URL', () => {
        expect([clipHref('https://videos.nba.com/a.mp4'), clipHref('javascript:alert(1)'), clipHref('http://x'), clipHref(null)]).toEqual(['https://videos.nba.com/a.mp4', null, null, null]);
    });
    test('spotlights by module, in nba.com’s order, a row without a player left out', () => {
        const rows = [{ module: 'defensive', player_id: 1 }, { module: 'gravity', player_id: 2 }, { module: 'leverage', player_id: null }] as any[];
        expect(spotlightsByModule(rows).map((g) => g.module)).toEqual(['gravity', 'defensive']);
    });
});

describe('the player page step', () => {
    const PID = 1629008; // a Net in seasonPlayerRows()
    const fake = (on: boolean, season = 2026, path = '/nba/players') => {
        const cache: unknown[] = [];
        return { astro: { params: { id: String(PID) }, url: new URL(`https://gameonpaper.com${path}/${PID}?season=${season}`), locals: { preview: true, flagOverrides: { ...bballOnly(), 'bball-inside-the-game': on } }, cache: { set: (v: unknown) => cache.push(v) }, response: { headers: new Headers() } } as any, cache };
    };
    const ok = <T extends object>(r: T | { notFound: true } | { unavailable: true }): T => { if ('notFound' in r || 'unavailable' in r) throw new Error(JSON.stringify(r)); return r as T; };
    test('off: no Inside the Game read and no itg key', async () => {
        const r = ok(await prepareBasketballPlayer(fake(false).astro, 'nba'));
        expect('itg' in r).toBe(false);
        expect(sdv.from.mock.calls.filter((c) => ['shot_quality', 'gravity', 'leverage', 'handle_scores', 'dunk_scores'].includes(c[1]))).toEqual([]);
    });
    test('on, the tables not there yet (500): the page renders, each table null, never cached', async () => {
        sdv.from.mockRejectedValue(err500());
        const a = fake(true);
        const r = ok(await prepareBasketballPlayer(a.astro, 'nba'));
        expect(r.itg).toEqual({ shotQuality: null, gravity: null, leverage: null, handles: null, dunks: null });
        expect(a.cache.at(-1)).toBe(false);
    });
    test('on, a season with no table (2023-24): no read and no key', async () => {
        const r = ok(await prepareBasketballPlayer(fake(true, 2024).astro, 'nba'));
        expect('itg' in r).toBe(false);
        expect(sdv.from).not.toHaveBeenCalled();
    });
});

describe('the team page step', () => {
    const NETS = 1610612751;
    const fake = (on: boolean, season = 2026) => {
        const cache: unknown[] = [];
        return { astro: { params: { id: String(NETS) }, url: new URL(`https://gameonpaper.com/nba/team/${NETS}?season=${season}`), locals: { preview: true, flagOverrides: { ...bballOnly(), 'bball-inside-the-game': on } }, cache: { set: (v: unknown) => cache.push(v) }, response: { headers: new Headers() } } as any, cache };
    };
    const ITG = ['zone_defense', 'shot_quality', 'gravity', 'leverage'];
    test('off: no Inside the Game read and no itg key', async () => {
        const r: any = await prepareBasketballTeam(fake(false).astro, 'nba');
        expect('roster' in r && !('itg' in r)).toBe(true);
        expect(sdv.from.mock.calls.filter((c) => ITG.includes(c[1]))).toEqual([]);
    });
    test('on, the tables not there yet (500): the page renders, every part null, never cached', async () => {
        sdv.from.mockRejectedValue(err500());
        const a = fake(true);
        const r: any = await prepareBasketballTeam(a.astro, 'nba');
        expect(r.itg).toEqual({ zone: null, shotQuality: null, gravity: null, leverage: null });
        expect(a.cache.at(-1)).toBe(false);
    });
    test('on, a season before zone defense (2024-25): no read', async () => {
        await prepareBasketballTeam(fake(true, 2025).astro, 'nba');
        expect(sdv.from.mock.calls.filter((c) => ITG.includes(c[1]))).toEqual([]);
    });
});

describe('the panels', () => {
    const clean = (html: string) => expect(html).not.toMatch(/undefined|NaN|null|n\/a|\[object/);
    const player = (data: Record<string, unknown>, league = 'nba') => container.renderToString(PlayerInsideTheGame, { props: { data, season: 2026, name: 'DeMar DeRozan' }, locals: { league } as any });
    test('player: his numbers as published, with the source; every table present', async () => {
        const html = await player({ shotQuality: [DEROZAN], gravity: [DURANT], leverage: [SGA], handles: [HANDLE], dunks: [DUNK] });
        expect(html).toContain('data-flag="bball-inside-the-game"');
        expect(html).toContain('NBA.com Inside the Game');
        expect(html).toMatch(/Average shot quality<\/th>\s*<td[^>]*>43\.8%/);
        expect(html).toContain('+6.6 pts');
        expect(html).toMatch(/Overall<\/th>\s*<td[^>]*>16\.2<\/td>/);
        expect(html).toContain('+0.469');
        expect(html).toContain('href="https://videos.nba.com/clip.mp4"');
        expect(html).toContain('71.5');
        clean(html);
    });
    // NM-0899: real rows (no women's capture has every table), drawn under each league, which only picks the words
    test("player: the captions' words follow the league", async () => {
        const data = { gravity: [DURANT], handles: [HANDLE], dunks: [DUNK] };
        const [nba, wnba] = [await player(data), await player(data, 'wnba')];
        for (const s of ['toward him, per', 'His best handles', 'His highest-scoring dunks']) expect(nba).toContain(s);
        for (const s of ['toward her, per', 'Her best handles', 'Her highest-scoring dunks']) expect(wnba).toContain(s);
        expect(wnba).not.toMatch(/\b(his|he|him)\b/i);
    });
    test('player: a 500 is "unavailable", no row is "not on the list" with the qualifier, an absent table draws nothing', async () => {
        const html = await player({ shotQuality: null, gravity: [], handles: [] }, 'wnba');
        expect(html).toContain('Shot quality is temporarily unavailable.');
        expect(html).toMatch(/not on nba\.com’s 2026 gravity list: nba\.com lists only qualified players/);
        expect(html).not.toContain('id="itg-leverage"');
        expect(html).not.toContain('id="itg-dunks"');
        clean(html);
    });
    test('team: zone views and the leaders; every read failed is unavailable lines', async () => {
        const render = (data: unknown) => container.renderToString(TeamInsideTheGame, { props: { data, season: 2026, teamName: 'Atlanta Hawks', q: '?season=2026' }, locals: { league: 'nba' } as any });
        const html = await render({ zone: [ATL_ZONE], shotQuality: [DEROZAN], gravity: [DURANT], leverage: [SGA] });
        expect(html).toContain('data-view="defense"');
        expect(html).toContain('Share of possessions</th><td class="numeral text-end">1.1%</td>');
        expect(html).toContain('Possessions</th><td class="numeral text-end">89</td><td class="numeral text-end">7,903</td>');
        expect(html).toContain('<a href="/nba/players/201942?season=2026">DeMar DeRozan</a>');
        clean(html);
        const down = await render({ zone: null, shotQuality: null, gravity: null, leverage: null });
        expect(down).toContain('Zone defense is temporarily unavailable.');
        expect(down.match(/temporarily unavailable/g)).toHaveLength(4);
        clean(down);
    });
    test('game: team lines, spotlights, moments and every shot; null and no report each say so', async () => {
        const render = (itg: unknown) => container.renderToString(NbaInsideTheGame, { props: { itg, season: 2027 }, locals: { league: 'nba' } as any });
        const html = await render({ gameId: '0022600300', shots: [shot({ shot_made: true }), shot({})], moments: [{ rank: 1, title: 'The dagger', summary: 'A late three', player_id: 201942, medium_url: null }],
            spotlights: [{ module: 'gravity', team_id: 1610612758, player_id: 201942, player_first_name: 'DeMar', player_last_name: 'DeRozan', summary: null, gravity_overall: 15.2, leverage_overall: null, matchup_player_id: null, matchup_player_first_name: null, matchup_player_last_name: null, matchup_player_points: null, matchup_fgm: null, matchup_fga: null }] });
        expect(html).toContain('1/2');
        expect(html).toContain('+0.2');
        expect(html).toContain('The dagger');
        expect(html).toContain('Every shot (2)');
        clean(html);
        expect(await render(null)).toContain('The Inside the Game report is temporarily unavailable.');
        expect(await render({ gameId: null, shots: [], spotlights: [], moments: [] })).toContain('nba.com has no Inside the Game report for this game yet.');
    });
});
