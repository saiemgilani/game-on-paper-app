// The NFL Next Gen Stats player boards ('nfl-ngs', ACC-2026-0181): /nfl/year/<y>/ngs/<board> for passing, receiving and
// rushing, read from the Data API's nfl.ngs_passing / ngs_receiving / ngs_rushing (SportsDataverse's own scrape of
// nextgenstats.nfl.com, the nfl-ngs-raw and nfl-ngs-data repos).
// The pure half: the boards, their seasons and weeks, and which view Plus gates. The reads are resources/ngs.ts.
//
// Free: the season board (the NFL's qualified players, regular season, week 0 rows). Plus: a week's board (?week=N),
// gated like the other Plus pages while 'gop-plus' is on (utils/plus.ts isPlusGatedPage). NGS is NFL-owned data: whether
// Plus may sell any NGS-derived view is with counsel (ACC-2026-0185), so the weekly gate must not go live before that answer.

import { LEAGUES, nflRegularSeasonWeeks, weekLabel } from './league';

/** The first season NGS publishes (the Data API's ngs_* tables start in 2016). */
export const NGS_FIRST_SEASON = 2016;
/**
 * The last week a season's NGS rows can carry: its regular-season weeks (17 before 2021, 18 since) plus the four
 * postseason rounds, which nflverse numbers on from the regular season (2025: weeks 19-22; 2016-2020: 18-21).
 */
const ngsMaxWeek = (season: number): number => nflRegularSeasonWeeks(season) + 4;

export interface NgsColumn {
    key: string;
    label: string;
    /** the hover text */
    help: string;
    digits: number;
    /** multiply before showing (a 0-1 share shown as a percent) */
    scale?: number;
    /** show a + on positive values (the over-expected columns) */
    signed?: boolean;
    /** lower is better: the sort puts the lowest first (efficiency) */
    lowFirst?: boolean;
}

export interface NgsBoard {
    slug: 'passing' | 'receiving' | 'rushing';
    title: string;
    table: string;
    /** the default sort */
    sort: string;
    columns: NgsColumn[];
}

const n = (key: string, label: string, help: string, digits: number, extra: Partial<NgsColumn> = {}): NgsColumn => ({ key, label, help, digits, ...extra });

export const NGS_BOARDS: readonly NgsBoard[] = [
    {
        slug: 'passing', title: 'Passing', table: 'ngs_passing', sort: 'completion_percentage_above_expectation',
        columns: [
            n('attempts', 'Att', 'Pass attempts.', 0),
            n('completion_percentage_above_expectation', 'CPOE', 'Completion percentage over expected: completion % minus the completion probability NGS gives each throw, in percentage points.', 1, { signed: true }),
            n('expected_completion_percentage', 'xComp%', 'The completion % NGS expects from these throws (receiver separation, air distance, pressure).', 1),
            n('avg_time_to_throw', 'Time to Throw (s)', 'Seconds from the snap to the throw, on average.', 2),
            n('aggressiveness', 'Aggressive %', 'Share of attempts thrown into tight coverage: a defender within a yard of the receiver at the catch point.', 1),
            n('avg_intended_air_yards', 'Intended Air Yds', 'Air yards per attempt, completed or not.', 1),
            n('avg_completed_air_yards', 'Completed Air Yds', 'Air yards per completion.', 1),
            n('avg_air_yards_to_sticks', 'Air Yds to Sticks', 'Air yards past (or short of) the first-down marker, per attempt.', 1, { signed: true }),
        ],
    },
    {
        slug: 'receiving', title: 'Receiving', table: 'ngs_receiving', sort: 'avg_separation',
        columns: [
            n('targets', 'Tgt', 'Targets.', 0),
            n('receptions', 'Rec', 'Receptions.', 0),
            n('avg_separation', 'Separation', 'Yards between the receiver and the nearest defender at the catch or incompletion, on average.', 1),
            n('avg_cushion', 'Cushion', 'Yards between the receiver and the defender lined up across from him at the snap, on targets, on average.', 1),
            n('avg_intended_air_yards', 'Intended Air Yds', 'Air yards per target.', 1),
            n('percent_share_of_intended_air_yards', 'Air Yds Share %', "Share of the team's intended air yards thrown at this receiver.", 1),
            n('catch_percentage', 'Catch %', 'Receptions per target.', 1),
            n('avg_yac_above_expectation', 'YAC over Exp', 'Yards after the catch per reception, over what NGS expects from where and how the ball was caught.', 1, { signed: true }),
        ],
    },
    {
        slug: 'rushing', title: 'Rushing', table: 'ngs_rushing', sort: 'rush_yards_over_expected_per_att',
        columns: [
            n('rush_attempts', 'Att', 'Rush attempts.', 0),
            n('rush_yards', 'Yds', 'Rush yards.', 0),
            n('rush_yards_over_expected', 'RYOE', 'Rush yards over expected: yards gained minus what NGS expects from the blockers and defenders around the ball carrier at the handoff.', 0, { signed: true }),
            n('rush_yards_over_expected_per_att', 'RYOE/Att', 'Rush yards over expected, per attempt.', 2, { signed: true }),
            n('rush_pct_over_expected', 'Rush % over Exp', 'Share of carries that gained more than NGS expected.', 1, { scale: 100 }),
            n('efficiency', 'Efficiency', 'Yards the runner travelled for every yard gained. Lower is more north-south; sorted lowest first.', 2, { lowFirst: true }),
            n('percent_attempts_gte_eight_defenders', '8+ Box %', 'Share of carries against eight or more defenders in the box.', 1),
            n('avg_time_to_los', 'Time to LOS (s)', 'Seconds the ball carrier takes to reach the line of scrimmage, on average.', 2),
        ],
    },
];

export const ngsBoard = (slug: string): NgsBoard | undefined => NGS_BOARDS.find((b) => b.slug === slug);

/** The seasons a board serves: NGS's first season to the site's last NFL season. */
export function ngsSeasons(): number[] {
    return LEAGUES.nfl.seasons.filter((s) => s >= NGS_FIRST_SEASON);
}

/** An NGS board URL, as its board and season; null for any other path or a season the boards do not serve. */
export function ngsBoardPath(path: string): { board: NgsBoard; season: number } | null {
    const m = /^\/nfl\/year\/(\d{4})\/ngs\/([a-z]+)\/?$/.exec(path);
    const board = m ? ngsBoard(m[2]) : undefined;
    if (!m || !board) return null;
    const season = Number(m[1]);
    return ngsSeasons().includes(season) ? { board, season } : null;
}

/** `?week=N`, a whole number from 1 to the season's last postseason week; null (the season board) for anything else. */
export function ngsWeek(query: URLSearchParams, season: number): number | null {
    const w = query.get('week');
    return w && /^\d{1,2}$/.test(w) && Number(w) >= 1 && Number(w) <= ngsMaxWeek(season) ? Number(w) : null;
}

/** A week as a reader names it: 'Week 5', or the postseason round ('Wild Card' ... 'Super Bowl'). */
export const ngsWeekLabel = (week: number, season: number): string =>
    weekLabel('nfl', week, week > nflRegularSeasonWeeks(season) ? 'POST' : 'REG', season);

/** Whether the viewer's flags render the NGS boards at all: the NFL site and 'nfl-ngs'. Off, the route is the 404. */
export const ngsLive = (enabled: (flag: string) => boolean): boolean => enabled('nfl') && enabled('nfl-ngs');

/** The view Plus gates: a week's board on a board URL the viewer's flags render. The season board stays free. */
export function isNgsPlusView(path: string, query: URLSearchParams, enabled: (flag: string) => boolean): boolean {
    const at = ngsBoardPath(path);
    return ngsLive(enabled) && at !== null && ngsWeek(query, at.season) !== null;
}

/** One board row as the table shows it. */
export interface NgsRow {
    gsis: string;
    name: string;
    position: string;
    team?: { abbr: string; espnId: string };
    values: Record<string, number | null>;
}

/**
 * The Data API rows as the board shows them: preseason rows dropped (a week number repeats across PRE and REG), a team from
 * nfl.team_info (keyed by its nflverse_team_id, which NGS's zero-padded team_id names), sorted by `sort` high first (low first for a
 * `lowFirst` column) with missing values last. A relocated team shows its current abbreviation in older seasons (the id does not change).
 */
export function ngsRows(rows: Record<string, any>[], teams: Map<number, { abbr: string; espnId: string }>, board: NgsBoard, sort: string): NgsRow[] {
    const low = board.columns.find((c) => c.key === sort)?.lowFirst === true;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return rows
        .filter((r) => r.season_type !== 'PRE' && typeof r.player_gsis_id === 'string')
        .map((r) => ({
            gsis: r.player_gsis_id,
            name: (typeof r.player_display_name === 'string' && r.player_display_name.trim()) || r.player_gsis_id,
            position: [r.player_position, r.position].find(v => typeof v === 'string' && v.trim())?.trim() ?? '',
            team: teams.get(Number(r.team_id)),
            values: Object.fromEntries(board.columns.map((c) => [c.key, num(r[c.key])])),
        }))
        .sort((a, b) => {
            const x = a.values[sort], y = b.values[sort];
            if (x === null || y === null) return (x === null ? 1 : 0) - (y === null ? 1 : 0);
            return low ? x - y : y - x;
        });
}

/** A value as its column shows it; `group` ('football-count-grouping') groups a whole-number column by thousands. */
export function formatNgs(v: number | null, c: NgsColumn, group = false): string {
    if (v === null) return '';
    const x = v * (c.scale ?? 1);
    // grouped from toFixed's own text, so the digits and sign ("-0" included) are exactly today's, only with commas
    const s = group && c.digits === 0 ? x.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',') : x.toFixed(c.digits);
    return c.signed && x > 0 ? `+${s}` : s;
}
