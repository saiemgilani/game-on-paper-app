import { describe, expect, test } from 'vitest';
import sample from './fixtures/wnba-series-2026.json';
import { missingSides, seriesEvidence, teamOnlyPoints, wnbaEvidence } from '../scripts/lib/basketball-season-report.mjs';
import { firstGame, postseason, producerRows, regularSeason, rowsOf } from '../scripts/lib/basketball-freshness.mjs';

// SDV API field projections from the 2026-12-22 live checks. Negative cases drop rows or damage a field.
const opener = { season: 2027, id: 401920983, game_date: '2026-11-01', status_type_completed: true, season_type: 2 };
const wbit = { season: 2026, id: 401864970, game_date: '2026-03-19', status_type_completed: true, season_type: 3, tournament_id: 62 };
const firstFour = { season: 2026, id: 401859470, game_date: '2026-03-18', status_type_completed: true, season_type: 3, tournament_id: 22 };
const runs = ['2026-22-2617', '2026-22-2623'].map(run_id => ({ season: 2026, run_id }));
const games = runs.map(run => ({ ...run, completed: true, game_id: firstFour.id, tournament_kind: 'ncaa' }));

describe('basketball producer diagnostics', () => {
    test('a complete empty response differs from failed, paginated, malformed and wrong-season responses', () => {
        const empty = { count: 0, data: [], next: null };
        expect(rowsOf(empty, 2027)).toEqual([]);
        for (const body of [null, { ...empty, next: 'page2' }, { ...empty, count: 1 },
            { ...empty, count: 1, data: [firstFour] }, { ...empty, count: 1, data: [null] }]) {
            expect(rowsOf(body, 2027)).toBeNull();
        }
        expect(postseason('nba', null, [], [], [])).toMatchObject({ state: 'unavailable', reason: 'schedule' });
        expect(postseason('nba', [], [], [], [])).toMatchObject({ state: 'waiting', scheduled: 0 });
        expect(postseason('nba', [], [], [], [], true)).toMatchObject({ state: 'unavailable' });
    });

    test('only the first completed game query can use a single row with more pages', () => {
        const page = { data: [opener], count: 2, next: 'page2' };
        expect(firstGame(page, 2027)).toEqual([opener]);
        expect(rowsOf(page, 2027)).toBeNull();
        expect(firstGame(page, 2026)).toBeNull();
        expect(firstGame({ ...page, count: 0 }, 2027)).toBeNull();
        expect(firstGame({ ...page, data: [] }, 2027)).toBeNull();
        expect(firstGame({ ...page, data: [opener, opener] }, 2027)).toBeNull();
        expect(firstGame({ data: [], count: 0, next: null }, 2027)).toEqual([]);
    });

    test('a completed WBB regular game establishes demand for each producer independently', () => {
        expect(regularSeason([opener], [], [])).toEqual({
            firstCompleted: '2026-11-01', ncaa_rapm: 'missing', coach_seasons: 'missing',
        });
        expect(regularSeason([opener], [{ season: 2027 }], null)).toMatchObject({
            ncaa_rapm: 'present', coach_seasons: 'unavailable',
        });
        expect(regularSeason([], [], []).coach_seasons).toBe('waiting');
        expect(regularSeason(null, [], []).coach_seasons).toBe('unavailable');
    });

    test('WBIT finals and upcoming NCAA placeholders do not establish an NCAA producer gap', () => {
        expect(postseason('wbb', [wbit], [], [], [])).toMatchObject({ state: 'waiting', scheduled: 0 });
        const upcoming = { season: 2027, id: 401940167, game_date: '2027-03-16', status_type_completed: false, season_type: 3, tournament_id: 22 };
        const placeholder = { season: 2027, run_id: '2027-22--1', game_id: 401940167, completed: false, tournament_kind: 'ncaa' };
        expect(postseason('mbb', [upcoming], [placeholder], [], [])).toMatchObject({
            state: 'waiting', firstScheduled: '2027-03-16', firstCompleted: null, games: 0,
        });
    });

    test('both sides and their team and player feeds must cover the eligible WBB game', () => {
        expect(postseason('wbb', [firstFour, wbit], games, runs, runs)).toMatchObject({
            state: 'present', games: 1, completed: 1, firstCompleted: '2026-03-18',
        });
        expect(postseason('wbb', [firstFour], [games[0], games[0]], runs, runs)).toMatchObject({ state: 'missing', missing: ['games'] });
        expect(postseason('wbb', [firstFour], games, [runs[0]], [runs[1]])).toMatchObject({ state: 'missing', missing: ['teams', 'players'] });
        expect(postseason('wbb', [], games, runs, runs).state).toBe('unavailable');
        expect(postseason('wbb', [firstFour], games, null, runs).state).toBe('unavailable');
    });

    test('NBA final requires one series per game', () => {
        const schedule = { season: 2026, id: 401869190, game_date: '2026-04-18', status_type_completed: true, season_type: 3 };
        const series = { season: 2026, series_id: '2026-10-13' };
        const game = { ...series, completed: true, game_id: 401869190 };
        expect(postseason('nba', [schedule], [game], [series], [series]).state).toBe('present');
        expect(postseason('nba', [schedule], [], [], []).state).toBe('missing');
        expect(postseason('nba', [schedule], [{ ...game, series_id: null }], [], []).state).toBe('unavailable');
    });
});

test('a season stamp cannot hide unusable college coach or RAPM rows', () => {
    // 2026 WBB Data API projections captured 2026-12-22.
    const coach = { season: 2026, team_id: 2, coach_id: 45832, coach: 'Larry Vickers', games: 32 };
    const player = { season: 2026, player_id: '9341835', rapm_net: 19.67137785227147, off_poss: 1954, def_poss: 1954 };
    expect(producerRows('coach_seasons', [coach])).toEqual([coach]);
    expect(producerRows('ncaa_rapm', [player])).toEqual([player]);
    expect(producerRows('coach_seasons', [{ ...coach, games: null }])).toBeNull();
    expect(producerRows('ncaa_rapm', [{ ...player, rapm_net: null }])).toBeNull();
    expect(producerRows('ncaa_rapm', [])).toEqual([]);
});

test('postseason evidence checks coverage even with a current-season row', () => {
    const grade = (result: ReturnType<typeof postseason>, incomplete = false) =>
        seriesEvidence({ league: 'wbb', season: 2026, postseason: result, incomplete }).status;
    expect(grade(postseason('wbb', [wbit], [], [], []))).toBe('warn');
    expect(grade(postseason('wbb', [firstFour], games.slice(1), runs, runs))).toBe('fail');
    const complete = postseason('wbb', [firstFour], games, runs, runs);
    expect(grade(complete)).toBe('pass');
    expect(grade(complete, true)).toBe('fail');
});

// 2026 WNBA series, exact game, team and athlete projections from the December 22 Data API.
test('a series needs both sides and player boxes that reconcile to team points', () => {
    const { games, teams, players } = sample;
    expect(missingSides(false, games, teams, players)).toEqual([]);
    expect(missingSides(false, games, teams.slice(1), players)).toContain('teams');
    expect(missingSides(false, games, teams, players.slice(1))).toContain('players');
    expect(missingSides(false, games, teams, [...players, players[0]])).toContain('players');
    expect(missingSides(false, games, teams, players.slice(0, 1))).toContain('players');
    const schedule = games.map(g => ({ id: g.game_id, game_date: g.game_date, status_type_completed: true, season_type: 3 }));
    expect(postseason('wnba', schedule, games, teams, players).state).toBe('present');
    const waiting = postseason('wnba', [], [], [], []);
    expect(seriesEvidence({ league: 'wnba', season: 2025, postseason: waiting, control: true }).status).toBe('fail');
});

test('WNBA sample checks the exact projections and league IDs', async () => {
    const arike = {"season": 2025, "wnba_player_id": 1629481, "min": 967.0, "archetype": "heavy-minutes starter", "second_archetype": "starter", "margin": 1.6665967901758048};
    // Captured from the full game response. The projected request still returned HTTP 400.
    const choice = {"game_id": "1022600040", "period": 1, "offense_team_id": 1611661323, "two_for_one": "went", "change_clock": 41.5, "extra_possession": true, "sequence_net": -1, "first_shot_clock": 36.5, "margin_at_change": 3, "is_garbage_time": false};
    const result = (row: object, expected: string) => async (path: string) => {
        expect(path).toBe(expected);
        return { status: 200, body: { data: [row] } };
    };
    for (const [flag, row, request] of [
        ['wnba-play-styles', arike, 'wnba/player_play_styles?season=2025&wnba_player_id=1629481&select=season,wnba_player_id,min,archetype,second_archetype,margin&limit=1'],
        ['bball-two-for-one', choice, 'wnba_stats/possessions?season=2026&game_id=1022600040&select=game_id,period,offense_team_id,two_for_one,change_clock,extra_possession,sequence_net,first_shot_clock,margin_at_change,is_garbage_time&limit=1'],
    ] as const) {
        expect((await wnbaEvidence(flag, result(row, request))).status).toBe('pass');
        for (const drop of Object.keys(row)) {
            const partial = Object.fromEntries(Object.entries(row).filter(([key]) => key !== drop));
            expect((await wnbaEvidence(flag, result(partial, request))).status).toBe('fail');
        }
        if (flag === 'bball-two-for-one') {
            expect((await wnbaEvidence(flag, result({ ...choice, game_id: 1022600040 }, request))).status).toBe('pass');
        } else {
            expect((await wnbaEvidence(flag, result({ ...arike, wnba_player_id: 203827 }, request))).status).toBe('fail');
        }
    }
    expect((await wnbaEvidence('bball-two-for-one', async () => ({ status: 400 })))).toMatchObject({ status: 'fail', http: 400 });
});

test('UCLA vs UCF has a team basket at 1:28 of the first half, separate from the player box', async () => {
    const play = {"game_id": 401856496, "team_id": 26, "scoring_play": true, "text": "team  makes 82-foot shot", "score_value": 2, "athlete_id_1": null};
    const side = { team_id: 26, run_id: '2026-22-26' };
    const game = { ...side, game_id: 401856496, completed: true };
    const reconcile = (row: object) => teamOnlyPoints([game], [{ ...side, pts: 132 }],
        [32, 28, 21, 20, 19, 4, 3, 3, 0, 0].map(pts => ({ ...side, pts })), async () => [row]);
    expect(await reconcile(play)).toEqual([{ ...side, score_value: 2 }]);
    expect(await reconcile({ ...play, athlete_id_1: 5105794 })).toEqual([]);
    expect(await reconcile({ ...play, game_id: 401856559 })).toEqual([]);
    expect(await reconcile({ ...play, scoring_play: false })).toEqual([]);
});
