import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
    COACH_BOARDS,
    COACH_BOARD_SLUGS,
    COACH_MIN_PLAYS,
    coachBoard,
    coachBoardColumn,
    coachBoardColumns,
    coachBestDir,
    coachBoardSlugs,
    coachGamesFloor,
    coachNextDir,
    coachOpenDir,
    parseCoachDir,
    coachMetricColumns,
    coachRankedCount,
    coachSourceColumns,
    formatCoachCell,
    formatCoachRecord,
    formatCoachValue,
    formatSeasonSpan,
    numericValue,
    rankCoachRows,
    withSchoolNames,
    resolveCoachSort,
    sortCoachRows,
    splitByMinPlays,
    teamsWithoutCoach,
    winLossRecord,
    withDerivedColumns,
    type CoachRow,
} from '../src/utils/coaches';
import { COACH_BOARD_COPY } from '../src/utils/seo';
import { prepareCoachBoard, prepareCoachCareers, prepareCoachIndex } from '../src/routes/leaderboards';
import { CURRENT_YEAR, METRIC_YEAR } from '../src/utils/constants';

// The head-coach boards against the real 2024 builder output
// (fixtures/nfl-coaches-2024.json): every column a board names must be one
// the payload carries, because one unknown column in `select` is a 400 and
// an empty page.
const fx = JSON.parse(readFileSync(new URL('./fixtures/nfl-coaches-2024.json', import.meta.url)).toString()) as {
    team_tendencies: CoachRow[]; coach_tendencies: CoachRow[]; coach_careers: CoachRow[];
};

// The Situations board's columns postdate this capture; they are checked against
// fixtures/coach-situations.json in their own block below.
const FIXTURE_BOARDS = Object.values(COACH_BOARDS).filter((b) => b.slug !== 'situations');

describe('board definitions', () => {
    test('the seven public boards, each with a default sort it owns', () => {
        expect(COACH_BOARD_SLUGS).toEqual(['pace', 'tendencies', 'efficiency', 'scoring', 'fourth-downs', 'defense', 'situations']);
        for (const b of Object.values(COACH_BOARDS)) {
            expect(b.columns.map((c) => c.key), b.slug).toContain(b.defaultSort);
            expect(new Set(b.columns.map((c) => c.key)).size).toBe(b.columns.length);
        }
    });

    test('every board column exists in all three real payloads', () => {
        for (const [table, rows] of Object.entries(fx)) {
            const keys = new Set(Object.keys(rows[0]));
            for (const c of FIXTURE_BOARDS.flatMap((b) => b.columns.flatMap((col) => coachSourceColumns(col.key)))) expect(keys.has(c), `${c} in ${table}`).toBe(true);
        }
        // and the key columns the resource selects
        const season = new Set(Object.keys(fx.coach_tendencies[0]));
        for (const k of ['season', 'pos_team_id', 'pos_team', 'coach', 'role', 'games', 'plays', 'drives']) expect(season.has(k), k).toBe(true);
        const career = new Set(Object.keys(fx.coach_careers[0]));
        for (const k of ['coach', 'role', 'teams', 'seasons', 'first_season', 'last_season', 'games', 'plays', 'drives']) expect(career.has(k), k).toBe(true);
    });

    test('pct columns hold 0-1 fractions and the point-scaled columns do not (the format convention)', () => {
        const rows = withDerivedColumns(fx.coach_tendencies.concat(fx.coach_careers));
        for (const b of FIXTURE_BOARDS) {
            for (const c of b.columns) {
                const vals = rows.map((r) => numericValue(r, c.key)).filter((v): v is number => v !== null);
                expect(vals.length, c.key).toBeGreaterThan(0);
                const maxAbs = Math.max(...vals.map(Math.abs));
                if (c.format === 'pct') expect(maxAbs, `${c.key} formatted as pct`).toBeLessThanOrEqual(1);
            }
        }
        // the percentage-POINT columns would render as 2700% under pct; a total of
        // points runs past 100, so only the per-decision value carries a % sign
        const colOf = (k: string) => Object.values(COACH_BOARDS).flatMap((b) => b.columns).find((c) => c.key === k);
        for (const k of ['third_down_over_expected_rate', 'fourth_wp_left']) expect(colOf(k)?.format, k).toMatch(/^num/);
        expect(colOf('fourth_wp_left_per_decision')?.format).toBe('pct_format');
        // ...and that is the real rule: a column printed with % never goes past 100 on the fixture
        for (const b of Object.values(COACH_BOARDS)) {
            for (const c of b.columns.filter((c) => c.format === 'pct_format')) {
                const vals = rows.map((r) => numericValue(r, c.key)).filter((v): v is number => v !== null);
                expect(Math.max(...vals.map(Math.abs)), `${c.key} printed with %`).toBeLessThanOrEqual(100);
            }
        }
        // the total is the column that does pass 100, which is why it is not a percent
        const totals = rows.map((r) => numericValue(r, 'fourth_wp_left')).filter((v): v is number => v !== null);
        expect(Math.max(...totals)).toBeGreaterThan(100);
        expect(Math.max(...fx.coach_tendencies.map((r) => numericValue(r, 'fourth_wp_left') as number))).toBeGreaterThan(1);
    });

    test('resolveCoachSort honours a column the board has and falls back otherwise', () => {
        expect(resolveCoachSort('pace', 'plays_per_game')).toBe('plays_per_game');
        expect(resolveCoachSort('pace', 'go_rate')).toBe('sec_per_play'); // a fourth-down column, not on pace
        expect(resolveCoachSort('pace', null)).toBe('sec_per_play');
        expect(resolveCoachSort('pace', 'plays_per_game; drop table')).toBe('sec_per_play');
        expect(resolveCoachSort('bogus', 'sec_per_play')).toBe('');
        // inherited names are not boards (an `in` check would have returned Object.prototype.toString)
        expect(resolveCoachSort('toString', 'sec_per_play')).toBe('');
        expect(resolveCoachSort('constructor', null)).toBe('');
        expect(coachBoard('toString')).toBeUndefined();
        expect(coachBoard('hasOwnProperty')).toBeUndefined();
        expect(coachBoard('pace')?.slug).toBe('pace');
        expect(coachBoardColumn('constructor', 'go_rate')).toBeUndefined();
    });
});

// Live Data API rows (fixtures/coach-situations.json): CFB 2025 and careers,
// NFL 2024 and careers, trimmed to the keys and the game-context columns.
const sx = JSON.parse(readFileSync(new URL('./fixtures/coach-situations.json', import.meta.url)).toString()) as Record<
    'cfb_coach_tendencies_2025' | 'cfb_coach_careers' | 'nfl_coach_tendencies_2024' | 'nfl_coach_careers', CoachRow[]
>;
const VS_RANKED = ['games_vs_ranked', 'win_rate_vs_ranked', 'epa_per_play_vs_ranked', 'def_epa_per_play_vs_ranked'];

describe('situations board', () => {
    const board = COACH_BOARDS.situations;

    test('every column is in the CFB payloads; the NFL list drops the four vs-ranked columns and the rest are in its payloads', () => {
        const cfb = coachBoardColumns(board, 'cfb').map((c) => c.key);
        expect(cfb).toEqual(board.columns.map((c) => c.key));
        for (const t of ['cfb_coach_tendencies_2025', 'cfb_coach_careers'] as const) {
            const keys = new Set(Object.keys(sx[t][0]));
            for (const k of cfb) expect(keys.has(k), `${k} in ${t}`).toBe(true);
        }
        const nfl = coachBoardColumns(board, 'nfl').map((c) => c.key);
        expect(nfl).toEqual(cfb.filter((k) => !VS_RANKED.includes(k)));
        for (const t of ['nfl_coach_tendencies_2024', 'nfl_coach_careers'] as const) {
            const keys = new Set(Object.keys(sx[t][0]));
            for (const k of nfl) expect(keys.has(k), `${k} in ${t}`).toBe(true);
            for (const k of VS_RANKED) expect(keys.has(k), `${k} not in ${t}`).toBe(false);
        }
        // the default select never asks the NFL for a column it lacks (a 400 and an empty board)
        for (const k of VS_RANKED) {
            expect(coachMetricColumns('nfl')).not.toContain(k);
            expect(coachMetricColumns('cfb')).toContain(k);
        }
        expect(board.defaultSort).toBe('win_rate_one_score_game');
    });

    test('win rates are pct fractions shown as one W–L cell over their games; no separate games columns', () => {
        const rows = Object.values(sx).flat();
        for (const c of board.columns) {
            if (c.key.startsWith('win_rate_')) {
                expect([c.format, c.record], c.key).toEqual(['pct', true]);
                const vals = rows.map((r) => numericValue(r, c.key)).filter((v): v is number => v !== null);
                expect(vals.length, c.key).toBeGreaterThan(0);
                expect(Math.max(...vals), c.key).toBeLessThanOrEqual(1);
            }
            expect(c.key, 'a games count is inside its record cell, not a column').not.toMatch(/^games_/);
            expect(c.games, c.key).toMatch(/^games_/);
            expect(c.gamesLabel, c.key).toBeTruthy();
        }
        // 12 stat columns (8 games/rate + Plays + Seasons + 2 EPA) are now Seasons + 4 records + 2 EPA
        expect(coachBoardColumns(board, 'cfb').map((c) => c.label)).toEqual(['After Bye', 'Openers', 'One-Score', 'vs Ranked', 'EPA/Play vs Ranked', 'EPA/Play Allowed vs Ranked']);
        expect(coachBoardColumns(board, 'nfl').map((c) => c.label)).toEqual(['After Bye', 'Openers', 'One-Score']);
        // the select still asks for each record's games count
        for (const k of ['games_after_bye', 'games_opener', 'games_one_score_game']) expect(coachMetricColumns('nfl')).toContain(k);
        expect(coachMetricColumns('cfb')).toContain('games_vs_ranked');
    });

    test('only the situations board drops Plays, pages at 50 and sticks the coach column', () => {
        expect([board.hidePlays, board.pageSize, board.stickyCoach]).toEqual([true, 50, true]);
        for (const b of Object.values(COACH_BOARDS).filter((x) => x.slug !== 'situations')) {
            expect([b.hidePlays, b.pageSize, b.stickyCoach], b.slug).toEqual([undefined, undefined, undefined]);
            expect(b.columns.some((c) => c.record), b.slug).toBe(false);
        }
    });

    test('W–L is shown only when rate x games is a whole number', () => {
        expect(winLossRecord(8 / 9, 9)).toEqual([8, 1]);
        expect(winLossRecord(0.5480769230769231, 104)).toEqual([57, 47]);
        expect(winLossRecord(0, 3)).toEqual([0, 3]);
        expect(winLossRecord(1, 4)).toEqual([4, 0]);
        // not wins / games (a rounded rate, or a tie as half a win): no record rather than a rounded one
        expect(winLossRecord(0.889, 9)).toBeNull();
        expect(winLossRecord(4.5 / 9, 9)).toBeNull();
        expect(winLossRecord(null, 9)).toBeNull();
        expect(winLossRecord(0.5, 0)).toBeNull();
        expect(winLossRecord(0.5, null)).toBeNull();
        expect(winLossRecord(0.5, 4.5)).toBeNull();
        // every live rate in the fixtures is exact, and matches the producer's wins column
        for (const r of Object.values(sx).flat()) {
            for (const c of board.columns.filter((x) => x.record)) {
                const rate = numericValue(r, c.key);
                if (rate === null) continue;
                const wins = numericValue(r, c.key.replace('win_rate_', 'wins_'));
                const games = numericValue(r, c.games!)!;
                expect(winLossRecord(rate, games), `${r.coach} ${c.key}`).toEqual([wins, games - wins!]);
            }
        }
    });

    test('the tables carry no ties, so an NFL record is wins of games, never W–L (a tie is no loss)', () => {
        // the builder writes wins_<ctx> and games_<ctx> only; a ties_<ctx> column would make W–L–T possible
        for (const [t, rows] of Object.entries(sx)) {
            expect(Object.keys(rows[0]).filter((k) => /(^|_)ties?(_|$)/.test(k)), t).toEqual([]);
        }
        // win, tie, loss in three one-score games: the rate is wins / games; the NFL cell never calls the tie a loss
        const one = board.columns.find((c) => c.key === 'win_rate_one_score_game')!;
        expect(winLossRecord(1 / 3, 3)).toEqual([1, 2]);
        expect(formatCoachRecord({ games_one_score_game: 3, win_rate_one_score_game: 1 / 3 }, one, 'nfl')).toBe('1 of 3 · 33.3%');
        // college football has no ties (overtime), so its cell stays W–L
        expect(formatCoachRecord({ games_one_score_game: 3, win_rate_one_score_game: 1 / 3 }, one)).toBe('1–2 · 33.3%');
        // the NFL 2024 one-score rows: wins of games, whatever ended tied
        for (const r of sx.nfl_coach_tendencies_2024) {
            const games = numericValue(r, 'games_one_score_game');
            if (!games) continue;
            const wins = numericValue(r, 'wins_one_score_game')!;
            expect(formatCoachCell(r, one, 'nfl'), String(r.coach)).toMatch(new RegExp(`^${wins} of ${games} · `));
        }
    });

    test('a record cell reads "W–L · rate", keeps the sample when inexact, a dash with no game', () => {
        const one = board.columns.find((c) => c.key === 'win_rate_one_score_game')!;
        expect(formatCoachRecord({ games_one_score_game: 9, win_rate_one_score_game: 8 / 9 }, one)).toBe('8–1 · 88.9%');
        expect(formatCoachCell({ games_one_score_game: '9', win_rate_one_score_game: '0.8888888888888888' }, one)).toBe('8–1 · 88.9%');
        expect(formatCoachRecord({ games_one_score_game: 9, win_rate_one_score_game: 0.889 }, one)).toBe('88.9% · 9 G');
        expect(formatCoachRecord({ games_one_score_game: 0, win_rate_one_score_game: null }, one)).toBe('—');
        // a non-record column formats as before
        const epa = board.columns.find((c) => c.key === 'epa_per_play_vs_ranked')!;
        expect(formatCoachCell({ epa_per_play_vs_ranked: 0.1234, games_vs_ranked: 3 }, epa)).toBe('0.12');
    });

    test('the default sort needs 15 one-score games over a career (3 in a season): an 8–1 two-season record is not rank 1', () => {
        const one = board.columns.find((c) => c.key === board.defaultSort)!;
        expect(coachGamesFloor(board, one, true)).toEqual({ key: 'games_one_score_game', min: 15, label: 'one-score games' });
        expect(coachGamesFloor(board, one, false)).toEqual({ key: 'games_one_score_game', min: 3, label: 'one-score games' });
        // the other situations keep the board's floor
        const opener = board.columns.find((c) => c.key === 'win_rate_opener')!;
        expect(coachGamesFloor(board, opener, true)).toEqual({ key: 'games_opener', min: 5, label: 'openers' });
        expect(coachGamesFloor(board, opener, false)?.min).toBe(1);
        expect(coachGamesFloor(COACH_BOARDS.pace, COACH_BOARDS.pace.columns[0], true)).toBeUndefined();

        const floor = coachGamesFloor(board, one, true)!;
        const { qualified, partial } = splitByMinPlays(sortCoachRows(sx.cfb_coach_careers, one), COACH_MIN_PLAYS.careers, floor);
        const moore = sx.cfb_coach_careers.find((r) => r.coach === 'Sherrone Moore')!;
        expect(formatCoachRecord(moore, one)).toBe('8–1 · 88.9%');
        expect(partial).toContain(moore);
        expect(numericValue(qualified[0], 'games_one_score_game')!).toBeGreaterThanOrEqual(15);
        for (const r of qualified) expect(numericValue(r, 'games_one_score_game')!).toBeGreaterThanOrEqual(15);
        // under the old 5-game floor he was rank 1
        expect(splitByMinPlays(sortCoachRows(sx.cfb_coach_careers, one), COACH_MIN_PLAYS.careers, { key: floor.key, min: 5 }).qualified[0]).toBe(moore);
    });

    test("both ways ('coach-sort-dir'): the rows turn round, blanks stay last, and a heading's link flips only the sorted column", () => {
        const kick = COACH_BOARDS['fourth-downs'].columns.find((c) => c.key === 'go_rate_when_model_says_kick')!;
        const go = COACH_BOARDS['fourth-downs'].columns.find((c) => c.key === 'go_rate')!;
        const opener = board.columns.find((c) => c.key === 'win_rate_opener')!;
        // low is best for this one, and it opens highest first all the same
        expect([coachBestDir(kick), coachOpenDir(kick), coachBestDir(go), coachOpenDir(go)]).toEqual(['asc', 'desc', 'desc', 'desc']);
        const values = (dir?: 'asc' | 'desc') => sortCoachRows(sx.nfl_coach_careers, opener, dir).map((r) => numericValue(r, opener.key));
        const known = (v: (number | null)[]) => v.filter((x): x is number => x !== null);
        const blanks = values().length - known(values()).length;
        expect(blanks).toBeGreaterThan(0);
        for (const dir of ['asc', 'desc'] as const) {
            const v = values(dir);
            expect(v.slice(-blanks).every((x) => x === null), dir).toBe(true);
            expect(known(v)).toEqual([...known(v)].sort((a, b) => (dir === 'asc' ? a - b : b - a)));
        }
        expect(values()).toEqual(values('desc'));
        expect([coachNextDir(go, 'go_rate', 'desc'), coachNextDir(go, 'go_rate', 'asc'), coachNextDir(kick, 'go_rate', 'asc'), coachNextDir(kick, kick.key, 'desc')]).toEqual(['asc', undefined, undefined, 'asc']);
        expect(['asc', 'desc', 'ASC', '', null].map(parseCoachDir)).toEqual(['asc', 'desc', undefined, undefined, undefined]);
    });

    test('a ?sort the league lacks falls back to the default', () => {
        expect(resolveCoachSort('situations', 'win_rate_vs_ranked', 'cfb')).toBe('win_rate_vs_ranked');
        expect(resolveCoachSort('situations', 'win_rate_vs_ranked', 'nfl')).toBe('win_rate_one_score_game');
        expect(resolveCoachSort('situations', 'win_rate_opener', 'nfl')).toBe('win_rate_opener');
    });

    test('qualification uses the sorted column\'s games: 0 openers renders a dash, unranked, never 0%', () => {
        // Bill Callahan: 44 NFL games and 2,785 plays, over the careers plays floor, but no opener in the table
        const col = board.columns.find((c) => c.key === 'win_rate_opener')!;
        const callahan = sx.nfl_coach_careers.find((r) => r.coach === 'Bill Callahan')!;
        expect([callahan.games_opener, callahan.win_rate_opener]).toEqual([0, null]);
        expect(numericValue(callahan, 'plays')).toBeGreaterThanOrEqual(COACH_MIN_PLAYS.careers);
        expect(formatCoachValue(numericValue(callahan, col.key), col.format)).toBe('—');
        const sorted = sortCoachRows(sx.nfl_coach_careers, col);
        const { qualified, partial } = splitByMinPlays(sorted, COACH_MIN_PLAYS.careers, { key: col.games!, min: board.minGames!.careers });
        expect(partial).toContain(callahan);
        expect(qualified).not.toContain(callahan);
        for (const r of qualified) expect(numericValue(r, 'games_opener')!).toBeGreaterThanOrEqual(board.minGames!.careers);
        expect(rankCoachRows(qualified, col.key).every((r) => r !== null)).toBe(true);
        // without the games floor he would be ranked on the plays floor alone
        expect(splitByMinPlays(sorted, COACH_MIN_PLAYS.careers).qualified).toContain(callahan);
        // a season needs one game in the situation
        expect(board.minGames!.season).toBe(1);
    });

    test('coach-situations is on: listed, routable and in the sitemap list; a flag override can still drop it', () => {
        expect(COACH_BOARD_SLUGS).toContain('situations');
        expect(coachBoardSlugs({})).toContain('situations');
        // 'splits' is still behind 'coach-all-time'
        expect(COACH_BOARD_SLUGS).not.toContain('splits');
        expect(coachBoardSlugs({ preview: true })).toContain('splits');
        expect(coachBoardSlugs({ preview: true }).filter((b) => b !== 'splits')).toEqual(COACH_BOARD_SLUGS);
        expect(coachBoardSlugs({ flagOverrides: { 'coach-situations': false } })).not.toContain('situations');
        const off = (p: string, params: Record<string, string>) => ({ ...fakeAstro(p, params), locals: { flagOverrides: { 'coach-situations': false } } });
        expect(prepareCoachCareers(off('/coaches/situations', { board: 'situations' }), 'cfb')).toEqual({ notFound: true });
        expect(prepareCoachBoard(off('/nfl/year/2024/coaches/situations', { board: 'situations', year: '2024' }), 'nfl')).toEqual({ notFound: true });
        const on = (p: string, params: Record<string, string>) => fakeAstro(p, params); // public: the flag is on
        expect(prepareCoachCareers(on('/coaches/situations', { board: 'situations' }), 'cfb')).toEqual({ board: 'situations', metric: 'win_rate_one_score_game' });
        expect(prepareCoachBoard(on('/nfl/year/2024/coaches/situations?sort=win_rate_vs_ranked', { board: 'situations', year: '2024' }), 'nfl'))
            .toEqual({ season: 2024, board: 'situations', metric: 'win_rate_one_score_game' });
        expect(COACH_BOARD_COPY.situations).toBeDefined();
        expect(COACH_BOARD_COPY.situations.title(2024, 'nfl').replace(/ \| Game on Paper$/, '').length).toBeLessThanOrEqual(80);
        expect(COACH_BOARD_COPY.situations.description(2024, 'nfl')).not.toMatch(/ranked/);
    });
});

describe('third downs over expected', () => {
    test('a rate per 100 third downs, in percentage points, read from the count and the opportunities', () => {
        const col = COACH_BOARDS.efficiency.columns.find((c) => c.key === 'third_down_over_expected_rate')!;
        expect(col.hover).toMatch(/rate .* percentage points/);
        // Texas Tech 2025: +24.6 conversions over expected on 216 third downs
        const [tt] = withDerivedColumns([{ third_down_over_expected: 24.6, third_down_opportunities: 216 }]);
        expect(formatCoachValue(numericValue(tt, 'third_down_over_expected_rate'), col.format)).toBe('11.4');
        const [none] = withDerivedColumns([{ third_down_over_expected: 0, third_down_opportunities: 0 }]);
        expect(numericValue(none, 'third_down_over_expected_rate')).toBeNull();
        // the API is asked for the inputs, never for the derived name (an unknown column is a 400)
        expect(coachMetricColumns()).toEqual(expect.arrayContaining(['third_down_over_expected', 'third_down_opportunities']));
        expect(coachMetricColumns()).not.toContain('third_down_over_expected_rate');
    });

    test('careers rank the rate, not the career total', () => {
        const rows = withDerivedColumns(fx.coach_careers);
        const col = COACH_BOARDS.efficiency.columns.find((c) => c.key === 'third_down_over_expected_rate')!;
        const top = sortCoachRows(rows, col)[0];
        const best = Math.max(...rows.map((r) => 100 * (numericValue(r, 'third_down_over_expected') as number) / (numericValue(r, 'third_down_opportunities') as number)));
        expect(numericValue(top, 'third_down_over_expected_rate')).toBeCloseTo(best, 9);
    });
});

describe('style columns', () => {
    test('pace, pass rate, go rate and decision counts are unshaded; quality columns keep the ramp', () => {
        for (const c of COACH_BOARDS.pace.columns.concat(COACH_BOARDS.tendencies.columns)) expect(c.neutral, c.key).toBe(true);
        const fourth = (k: string) => COACH_BOARDS['fourth-downs'].columns.find((c) => c.key === k)!;
        expect(fourth('go_rate').neutral).toBe(true);
        expect(fourth('fourth_decisions').neutral).toBe(true);
        expect(fourth('fourth_agreement_rate').neutral).toBeFalsy();
        expect(fourth('fourth_wp_left').neutral).toBeFalsy();
        for (const b of ['efficiency', 'scoring', 'defense']) {
            for (const c of COACH_BOARDS[b].columns) expect(c.neutral, `${b}.${c.key}`).toBeFalsy();
        }
    });
});

describe('teams without a head coach row', () => {
    test('the FBS teams the coach table has no row for, by name, sorted', () => {
        const fbs = [
            { team_id: 12, pos_team: 'Arizona' },
            { team_id: 99, pos_team: 'LSU' },
            { team_id: 213, pos_team: 'Penn State' },
            { team_id: 2, pos_team: 'Auburn' },
        ];
        const coached = [{ pos_team_id: '12', coach: 'Brent Brennan' }];
        expect(teamsWithoutCoach(fbs, coached, (t) => String(t.pos_team))).toEqual(['Auburn', 'LSU', 'Penn State']);
        expect(teamsWithoutCoach([], coached, (t) => String(t.pos_team))).toEqual([]);
    });
});

describe('sorting and ranking', () => {
    const col = (key: string, lowerIsBetter = false) => ({ key, label: key, hover: '', format: 'num2' as const, lowerIsBetter });
    const rows: CoachRow[] = [
        { coach: 'a', v: 0.5 },
        { coach: 'b', v: null },
        { coach: 'c', v: 0.9 },
        { coach: 'd', v: undefined },
        { coach: 'e', v: 0.1 },
        { coach: 'f', v: 0.9 },
        { coach: 'g', v: 'NA' },
    ];

    test('descending by default, nulls (null, undefined, "NA") last in input order', () => {
        expect(sortCoachRows(rows, col('v')).map((r) => r.coach)).toEqual(['c', 'f', 'a', 'e', 'b', 'd', 'g']);
    });

    test('lowerIsBetter sorts ascending, nulls still last', () => {
        expect(sortCoachRows(rows, col('v', true)).map((r) => r.coach)).toEqual(['e', 'a', 'c', 'f', 'b', 'd', 'g']);
    });

    test('ties share a rank, the next distinct value skips, nulls get none', () => {
        const sorted = sortCoachRows(rows, col('v'));
        expect(rankCoachRows(sorted, 'v')).toEqual([1, 1, 3, 4, null, null, null]);
    });

    test('the real fixture: the fastest offense ranks first on pace, the highest go rate first on fourth downs', () => {
        const pace = sortCoachRows(fx.coach_tendencies, COACH_BOARDS.pace.columns[0]);
        const secs = pace.map((r) => numericValue(r, 'sec_per_play') as number);
        expect(secs).toEqual([...secs].sort((a, b) => a - b));
        const go = sortCoachRows(fx.coach_tendencies, COACH_BOARDS['fourth-downs'].columns.find((c) => c.key === 'go_rate')!);
        const rates = go.map((r) => numericValue(r, 'go_rate') as number);
        expect(rates).toEqual([...rates].sort((a, b) => b - a));
        expect(rankCoachRows(go, 'go_rate')[0]).toBe(1);
        expect(rankCoachRows(go, 'go_rate')).toHaveLength(32);
    });

    test('sorting does not mutate the input', () => {
        const copy = rows.map((r) => ({ ...r }));
        sortCoachRows(rows, col('v'));
        expect(rows).toEqual(copy);
    });
});

describe('formatting', () => {
    test('each format, and a dash for anything missing', () => {
        expect(formatCoachValue(0.4567, 'pct')).toBe('45.7%');
        expect(formatCoachValue(-0.0261, 'pct')).toBe('-2.6%');
        expect(formatCoachValue(27.4, 'num1')).toBe('27.4');
        expect(formatCoachValue(0.2345, 'num2')).toBe('0.23');
        expect(formatCoachValue(126.6, 'int')).toBe('127');
        expect(formatCoachValue(null, 'pct')).toBe('—');
        expect(formatCoachValue(undefined, 'num1')).toBe('—');
        expect(formatCoachValue(NaN, 'num2')).toBe('—');
    });

    test('a value that rounds to zero carries no minus sign (/coaches/situations showed "-0.00")', () => {
        expect(formatCoachValue(-0.004, 'num2')).toBe('0.00');
        expect(formatCoachValue(-0.04, 'num1')).toBe('0.0');
        expect(formatCoachValue(-0.0004, 'pct')).toBe('0.0%');
        expect(formatCoachValue(-0.04, 'pct_format')).toBe('0.0%');
        expect(formatCoachValue(-0.4, 'int')).toBe('0');
        // a value that does not round to zero keeps its sign
        expect(formatCoachValue(-0.006, 'num2')).toBe('-0.01');
        expect(formatCoachValue(-0.06, 'num1')).toBe('-0.1');
    });

    test('numericValue reads numbers, numeric strings, and treats blanks/NA as null', () => {
        expect(numericValue({ x: 1.5 }, 'x')).toBe(1.5);
        expect(numericValue({ x: '1.5' }, 'x')).toBe(1.5);
        expect(numericValue({ x: 'NA' }, 'x')).toBeNull();
        expect(numericValue({ x: '' }, 'x')).toBeNull();
        expect(numericValue({}, 'x')).toBeNull();
    });

    test('season span for a career row', () => {
        expect(formatSeasonSpan({ first_season: 2023, last_season: 2024, seasons: 2 })).toBe('2023–2024 (2)');
        expect(formatSeasonSpan({ first_season: 2024, last_season: 2024, seasons: 1 })).toBe('2024');
        expect(formatSeasonSpan({})).toBe('—');
    });
});

describe('the plays floor', () => {
    test('season: 300 plays; every 2024 head-coach season qualifies', () => {
        expect(COACH_MIN_PLAYS.season).toBe(300);
        const { qualified, partial } = splitByMinPlays(fx.coach_tendencies, COACH_MIN_PLAYS.season);
        expect(qualified).toHaveLength(32);
        expect(partial).toHaveLength(0);
    });

    test('careers: 1,500 plays; interim stints fall below the divider in their sort order', () => {
        expect(COACH_MIN_PLAYS.careers).toBe(1500);
        const sorted = sortCoachRows(fx.coach_careers, COACH_BOARDS.efficiency.columns[0]);
        const { qualified, partial } = splitByMinPlays(sorted, COACH_MIN_PLAYS.careers);
        expect(qualified.length + partial.length).toBe(42);
        expect(partial.map((r) => r.coach)).toEqual(expect.arrayContaining(['Giff Smith', 'Chris Tabor', 'Josh McDaniels']));
        expect(qualified.map((r) => r.coach)).toEqual(expect.arrayContaining(['Andy Reid', 'Dan Campbell']));
        for (const r of qualified) expect(numericValue(r, 'plays')).toBeGreaterThanOrEqual(1500);
        for (const r of partial) expect(numericValue(r, 'plays')).toBeLessThan(1500);
        // each half keeps the sort order it arrived in
        const epa = (rs: CoachRow[]) => rs.map((r) => numericValue(r, 'epa_per_play') as number);
        expect(epa(partial)).toEqual([...epa(partial)].sort((a, b) => b - a));
    });
});

describe('glossary entries', () => {
    test('the six coach terms exist, and no source URL carries the {season} placeholder (only definitions are substituted)', () => {
        const g = JSON.parse(readFileSync(new URL('../src/static/glossary.json', import.meta.url)).toString()) as Record<string, { term: string; definition: string; source: string }[]>;
        const all = Object.values(g).flat();
        for (const term of ['Situation-neutral pass rate', 'Seconds per play', 'Scripted drives', 'Scoring opportunity', 'Fourth-down agreement rate', 'Win probability left on the field']) {
            expect(all.map((e) => e.term), term).toContain(term);
        }
        for (const e of all) expect(e.source, e.term).not.toContain('{');
    });
});

describe('copy', () => {
    test('every board has copy that names the head coach, the league and its subject', () => {
        for (const b of COACH_BOARD_SLUGS) {
            const k = COACH_BOARD_COPY[b];
            expect(k, b).toBeDefined();
            for (const league of ['cfb', 'nfl'] as const) {
                const name = league === 'nfl' ? 'NFL' : 'College Football';
                for (const s of [2024, null]) {
                    const text = [k.h1(s, league), k.title(s, league), k.description(s, league)].join(' ');
                    expect(text).toMatch(/head coach/i);
                    expect(text).toContain(name);
                    if (s !== null) expect(k.title(s, league)).toContain('2024');
                    else expect(k.title(s, league)).toContain('Career');
                }
            }
            expect(k.variables.length).toBeGreaterThan(0);
        }
        expect(COACH_BOARD_COPY['fourth-downs'].title(2024, 'nfl')).toMatch(/fourth down/i);
        expect(COACH_BOARD_COPY.pace.title(2024, 'nfl')).toMatch(/pace/i);
        expect(COACH_BOARD_COPY.tendencies.h1(2024, 'cfb')).toMatch(/pass rate/i);
    });

    test('titles stay near the SERP truncation', () => {
        for (const b of COACH_BOARD_SLUGS) {
            const t = COACH_BOARD_COPY[b].title(2024, 'nfl').replace(/ \| Game on Paper$/, '');
            expect(t.length, t).toBeLessThanOrEqual(80);
        }
    });
});

function fakeAstro(path: string, params: Record<string, string>) {
    return { params, url: new URL(`https://gameonpaper.com${path}`), locals: {} as any } as any;
}

describe('coach loaders', () => {
    test('season board: unknown board or malformed year is a 404, the current season redirects, ?sort is validated', () => {
        expect(prepareCoachBoard(fakeAstro('/year/2024/coaches/bogus', { year: '2024', board: 'bogus' }), 'cfb')).toEqual({ notFound: true });
        expect(prepareCoachBoard(fakeAstro('/year/2024x/coaches/pace', { year: '2024x', board: 'pace' }), 'cfb')).toEqual({ notFound: true });
        // Object.prototype names: `in` would admit them and the page would crash on .columns
        for (const inherited of ['toString', 'constructor', 'hasOwnProperty', '__proto__']) {
            expect(prepareCoachBoard(fakeAstro(`/year/2024/coaches/${inherited}`, { year: '2024', board: inherited }), 'cfb'), inherited).toEqual({ notFound: true });
        }
        const a = fakeAstro(`/nfl/year/${CURRENT_YEAR}/coaches/pace`, { year: `${CURRENT_YEAR}`, board: 'pace' });
        if (METRIC_YEAR != CURRENT_YEAR) {
            expect(prepareCoachBoard(a, 'nfl')).toEqual({ redirect: `/nfl/year/${METRIC_YEAR}/coaches/pace` });
        } else {
            expect(prepareCoachBoard(a, 'nfl')).toEqual({ season: 2026, board: 'pace', metric: 'sec_per_play' });
        }
        expect(a.locals.league).toBe('nfl');
        expect(prepareCoachBoard(fakeAstro('/nfl/year/2024/coaches/fourth-downs?sort=fourth_agreement_rate', { year: '2024', board: 'fourth-downs' }), 'nfl'))
            .toEqual({ season: 2024, board: 'fourth-downs', metric: 'fourth_agreement_rate' });
        expect(prepareCoachBoard(fakeAstro('/year/2024/coaches/pace?sort=nope', { year: '2024', board: 'pace' }), 'cfb'))
            .toEqual({ season: 2024, board: 'pace', metric: 'sec_per_play' });
    });

    test('?season_view=current is the current season Situations board\'s opt-out: kept and noindex there, ignored elsewhere', () => {
        const withResponse = (p: string, params: Record<string, string>) => ({ ...fakeAstro(p, params), response: { headers: new Headers() } });
        const y = `${CURRENT_YEAR}`;
        const cur = withResponse(`/year/${y}/coaches/situations?season_view=current`, { year: y, board: 'situations' });
        if (METRIC_YEAR == CURRENT_YEAR) {
            expect(prepareCoachBoard(cur, 'cfb')).toEqual({ season: CURRENT_YEAR, board: 'situations', metric: 'win_rate_one_score_game', seasonView: 'current' });
            expect(cur.response.headers.get('X-Robots-Tag')).toBe('noindex');
            // the bare board is indexable, and no other value opts out
            const bare = withResponse(`/nfl/year/${y}/coaches/situations?season_view=all`, { year: y, board: 'situations' });
            expect(prepareCoachBoard(bare, 'nfl')).toEqual({ season: CURRENT_YEAR, board: 'situations', metric: 'win_rate_one_score_game' });
            expect(bare.response.headers.get('X-Robots-Tag')).toBeNull();
            // a board without the fallback ignores it
            const pace = withResponse(`/year/${y}/coaches/pace?season_view=current`, { year: y, board: 'pace' });
            expect(prepareCoachBoard(pace, 'cfb')).toEqual({ season: CURRENT_YEAR, board: 'pace', metric: 'sec_per_play' });
            expect(pace.response.headers.get('X-Robots-Tag')).toBeNull();
        }
        // a past season ignores it
        const past = withResponse('/year/2024/coaches/situations?season_view=current&sort=win_rate_opener', { year: '2024', board: 'situations' });
        expect(prepareCoachBoard(past, 'cfb')).toEqual({ season: 2024, board: 'situations', metric: 'win_rate_opener' });
        expect(past.response.headers.get('X-Robots-Tag')).toBeNull();
        // only the Situations board carries the fallback
        expect(Object.values(COACH_BOARDS).filter((b) => b.previousSeasonEarly).map((b) => b.slug)).toEqual(['splits', 'situations']);
    });

    test('coachRankedCount counts the rows the table ranks: the plays floor and the sorted column\'s games floor', () => {
        const def = COACH_BOARDS.situations;
        const rows: CoachRow[] = [
            { plays: 400, games_one_score_game: 3, games_opener: 1, win_rate_one_score_game: 0.5 },
            { plays: 400, games_one_score_game: 2, games_opener: 1, win_rate_one_score_game: 0.5 },
            { plays: 299, games_one_score_game: 5, games_opener: 1, win_rate_one_score_game: 0.4 },
        ];
        expect(coachRankedCount(rows, def, 'win_rate_one_score_game', 'cfb')).toBe(1);
        expect(coachRankedCount(rows, def, 'win_rate_opener', 'nfl')).toBe(2);
        // a column the league does not carry ranks no one
        expect(coachRankedCount(rows, def, 'win_rate_vs_ranked', 'nfl')).toBe(0);
        // a board with no games floor counts the plays floor alone
        expect(coachRankedCount(rows, COACH_BOARDS.pace, 'sec_per_play', 'cfb')).toBe(2);
    });

    test('careers board: no season, same board and sort checks', () => {
        expect(prepareCoachCareers(fakeAstro('/coaches/bogus', { board: 'bogus' }), 'cfb')).toEqual({ notFound: true });
        for (const inherited of ['toString', 'constructor', 'valueOf']) {
            expect(prepareCoachCareers(fakeAstro(`/nfl/coaches/${inherited}`, { board: inherited }), 'nfl'), inherited).toEqual({ notFound: true });
        }
        expect(prepareCoachCareers(fakeAstro('/nfl/coaches/defense?sort=def_success_rate', { board: 'defense' }), 'nfl'))
            .toEqual({ board: 'defense', metric: 'def_success_rate' });
        expect(prepareCoachCareers(fakeAstro('/coaches/pace', { board: 'pace' }), 'cfb')).toEqual({ board: 'pace', metric: 'sec_per_play' });
    });

    test('the hubs redirect to the default board', () => {
        expect(prepareCoachIndex(fakeAstro('/coaches', {}), 'cfb')).toEqual({ redirect: '/coaches/pace' });
        expect(prepareCoachIndex(fakeAstro('/nfl/coaches', {}), 'nfl')).toEqual({ redirect: '/nfl/coaches/pace' });
        expect(prepareCoachIndex(fakeAstro('/year/2024/coaches', { year: '2024' }), 'cfb')).toEqual({ redirect: '/year/2024/coaches/pace' });
        if (METRIC_YEAR != CURRENT_YEAR) {
            expect(prepareCoachIndex(fakeAstro(`/nfl/year/${METRIC_YEAR}/coaches`, { year: `${METRIC_YEAR}` }), 'nfl')).toEqual({ redirect: `/nfl/year/${METRIC_YEAR}/coaches/pace` });
        }
        expect(prepareCoachIndex(fakeAstro('/year/abcd/coaches', { year: 'abcd' }), 'cfb')).toEqual({ notFound: true });
    });
});

describe('withSchoolNames: CFB coach boards name the school alone (ACC-2026-0381)', () => {
    test('a season row by team id, a career row by its comma-joined display names', () => {
        const schools = new Map([['2', 'Auburn'], ['2655', 'Tulane']]);
        const [season, career, other, unknown] = withSchoolNames([
            { pos_team_id: 2, pos_team: 'Auburn Tigers' },
            { teams: 'Georgia Bulldogs, Alabama Crimson Tide' },
            { pos_team_id: 2655, pos_team: 'Tulane Green Wave' },
            { pos_team_id: 999999, pos_team: 'Nowhere Nomads', teams: 'Nowhere Nomads, Auburn Tigers' },
        ], schools);
        expect(season.pos_team).toBe('Auburn');
        expect(career.teams).toBe('Georgia, Alabama');
        expect(other.pos_team).toBe('Tulane');
        // a name with no school is left as it was; the rest of the string still maps
        expect(unknown.pos_team).toBe('Nowhere Nomads');
        expect(unknown.teams).toBe('Nowhere Nomads, Auburn');
    });

    test('a team the season map lacks falls back to the static team list', () => {
        const [row] = withSchoolNames([{ pos_team_id: 2, pos_team: 'Auburn Tigers' }], new Map());
        expect(row.pos_team).toBe('Auburn');
    });
});
