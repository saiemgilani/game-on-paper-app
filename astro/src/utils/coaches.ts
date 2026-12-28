/**
 * Head-coach tendency boards: which columns each board shows, how a value is
 * formatted, and the pure sorting/ranking/qualification steps the tables use.
 *
 * The three tables (`team_tendencies`, `coach_tendencies`, `coach_careers`)
 * share one metric vocabulary, so a board definition serves the season pages
 * and the careers page alike. Rates are 0-1 fractions; the three columns in
 * percentage POINTS (`third_down_over_expected_rate`, `fourth_wp_left*`) are not
 * fractions: `third_down_over_expected_rate` and the season/career total
 * `fourth_wp_left` carry a numeric format, and only `fourth_wp_left_per_decision`,
 * a share of one game's win probability and so never over 100, prints with `%`
 * (`pct_format`). A total runs into the thousands over a career, where "2967.1%"
 * would read as a percent. The fixture-backed test pins all of this, so a builder
 * change that moves a column between the conventions fails loudly.
 */

import { isFeatureEnabled } from './features';
import type { League } from './league';
import { cfbSchoolName } from './teams';
import { MBB_TEAMS } from '../nba/data/mbbTeams';

export type CoachColumnFormat = 'pct' | 'num1' | 'num2' | 'int' | 'pct_format';

export interface CoachBoardColumn {
    key: string;
    label: string;
    /** the <abbr title> explaining the number */
    hover: string;
    format: CoachColumnFormat;
    /** rank 1 is the smallest value (pace, WP left, everything a defense allows) */
    lowerIsBetter?: boolean;
    /** a style, not a quality (pace, pass rate, go rate): ranked, never shaded good/bad */
    neutral?: boolean;
    /** the leagues whose tables carry the column; absent means both (the NFL has no poll, so no vs-ranked) */
    leagues?: League[];
    /** the games count a situational rate is over: a board with `minGames` qualifies on it when sorted by this column */
    games?: string;
    /** the games count's noun for the floor copy ("one-score games") */
    gamesLabel?: string;
    /** a win rate shown as its record and rate in one cell ("8–1 · 88.9%"), read from `games` */
    record?: boolean;
    /** this column's games floor, over the board's `minGames`: a rate over a handful of games is luck */
    minGames?: { season: number; careers: number };
    /** a season total that is best when low: over every season the shortest would lead, so the All-Time view leaves it out */
    notAllTime?: boolean;
    /** opens highest first though low is better ('coach-sort-dir'): the end readers look for */
    highFirst?: boolean;
}

export interface CoachBoard {
    slug: string;
    title: string;
    /** column key the board opens sorted by */
    defaultSort: string;
    columns: CoachBoardColumn[];
    /** a preview flag the board sits behind, on top of 'coaches': off, it is not listed and its routes 404 */
    flag?: string;
    /** besides the plays floor, the sorted column's `games` count must reach this for a rank */
    minGames?: { season: number; careers: number };
    /** no Plays column: it is only the qualifier, which the copy already states */
    hidePlays?: boolean;
    /** rows past this many are hidden behind a "Show all" toggle (all are server-rendered) */
    pageSize?: number;
    /** the coach column sticks to the left edge when the table scrolls sideways (phones) */
    stickyCoach?: boolean;
    /**
     * the current season's board shows the previous season while fewer than
     * COACH_EARLY_SEASON_MIN_RANKED coaches clear its floors (`?season_view=current` opts out)
     */
    previousSeasonEarly?: boolean;
    /** no All-Time view: over single seasons its rates are 3-0 records, with 137 college seasons level at the top (2026-12-22) */
    notAllTime?: boolean;
}

export type CoachRow = Record<string, string | number | null | undefined>;

const pct = (key: string, label: string, hover: string, lowerIsBetter = false): CoachBoardColumn => ({ key, label, hover, format: 'pct', lowerIsBetter });
const num = (key: string, label: string, hover: string, format: 'num1' | 'num2', lowerIsBetter = false): CoachBoardColumn => ({ key, label, hover, format, lowerIsBetter });

const style = (c: CoachBoardColumn): CoachBoardColumn => ({ ...c, neutral: true });

const NEUTRAL = 'win probability between 20% and 80%, in regulation, outside the last two minutes of a half';

export const COACH_BOARDS: Record<string, CoachBoard> = {
    pace: {
        slug: 'pace',
        title: 'Pace',
        defaultSort: 'sec_per_play',
        columns: [
            style(num('sec_per_play', 'Sec/Play', 'Seconds of game clock per offensive play, over drives with a clock; lower is faster', 'num1', true)),
            style(num('sec_per_play_neutral', 'Neutral Sec/Play', `Seconds of game clock per offensive play in situation-neutral snaps (${NEUTRAL}); lower is faster`, 'num1', true)),
            style(num('plays_per_game', 'Plays/Game', 'Offensive plays per game', 'num1')),
            style(num('plays_per_drive', 'Plays/Drive', 'Offensive plays per drive', 'num2')),
            style(num('drives_per_game', 'Drives/Game', 'Offensive drives per game', 'num1')),
            style(pct('pace_coverage', 'Clock Coverage', 'Share of drives with a usable game clock; the pace columns are blank when it is zero')),
        ],
    },
    tendencies: {
        slug: 'tendencies',
        title: 'Run/Pass',
        defaultSort: 'pass_rate_neutral',
        columns: [
            style(pct('pass_rate', 'Pass Rate', 'Share of offensive plays that were passes (attempts and sacks)')),
            style(pct('pass_rate_neutral', 'Neutral Pass Rate', `Situation-neutral pass rate: passes per play when ${NEUTRAL}`)),
            style(pct('pass_rate_early_down', 'Early Down', 'Pass rate on first and second down')),
            style(pct('pass_rate_d1', '1st Down', 'Pass rate on first down')),
            style(pct('pass_rate_d2', '2nd Down', 'Pass rate on second down')),
            style(pct('pass_rate_d3', '3rd Down', 'Pass rate on third down')),
            style(pct('pass_rate_leading', 'Leading', 'Pass rate while ahead on the scoreboard')),
            style(pct('pass_rate_tied', 'Tied', 'Pass rate while tied')),
            style(pct('pass_rate_trailing', 'Trailing', 'Pass rate while behind on the scoreboard')),
        ],
    },
    // ACC-2026-0450: what the Run/Pass and Efficiency boards leave out, the same numbers split by play type and down
    splits: {
        slug: 'splits',
        title: 'Run/Pass Splits',
        defaultSort: 'epa_per_pass',
        flag: 'coach-all-time',
        // an option offense throws 100 passes a season, and Army's 2018 would lead EPA per pass over all of history
        minGames: { season: 200, careers: 1000 },
        previousSeasonEarly: true,
        columns: [
            { ...num('epa_per_rush', 'EPA/Rush', 'Expected points added per rush', 'num2'), games: 'rushes', gamesLabel: 'rushes' },
            { ...num('epa_per_pass', 'EPA/Pass', 'Expected points added per dropback', 'num2'), games: 'passes', gamesLabel: 'passes' },
            { ...pct('success_rate_rush', 'Rush Success', 'Share of rushes with positive EPA'), games: 'rushes', gamesLabel: 'rushes' },
            { ...pct('success_rate_pass', 'Pass Success', 'Share of dropbacks with positive EPA'), games: 'passes', gamesLabel: 'passes' },
            { ...num('ypp_rush', 'Yards/Rush', 'Yards per rush', 'num1'), games: 'rushes', gamesLabel: 'rushes' },
            { ...num('ypp_pass', 'Yards/Pass', 'Yards per dropback', 'num1'), games: 'passes', gamesLabel: 'passes' },
            style(pct('pass_rate_standard_down', 'Standard Down Pass', 'Pass rate on first down, second and under 8, and third or fourth and under 5')),
            style(pct('pass_rate_passing_down', 'Passing Down Pass', 'Pass rate on second and 8 or more, and third or fourth and 5 or more')),
        ],
    },
    efficiency: {
        slug: 'efficiency',
        title: 'Efficiency',
        defaultSort: 'epa_per_play',
        columns: [
            num('epa_per_play', 'EPA/Play', 'Expected points added per offensive play', 'num2'),
            pct('success_rate', 'Success Rate', 'Share of plays with positive EPA'),
            pct('explosive_rate', 'Explosive Rate', 'Share of plays gaining a big chunk of EPA'),
            pct('explosive_rate_rush', 'Explosive Rush', 'Explosive rate on rushes'),
            pct('explosive_rate_pass', 'Explosive Pass', 'Explosive rate on dropbacks'),
            num('ypp', 'Yards/Play', 'Yards per offensive play', 'num1'),
            pct('third_down_rate', '3rd Down Conv', 'Share of third downs converted'),
            num('third_down_over_expected_rate', '3rd Down Over Exp', 'Third-down conversion rate minus what the distances to go would predict, in percentage points', 'num1'),
            num('pts_per_drive', 'Pts/Drive', 'Points per offensive drive', 'num2'),
        ],
    },
    scoring: {
        slug: 'scoring',
        title: 'Scoring',
        defaultSort: 'rz_td_rate',
        columns: [
            pct('rz_trip_rate', 'RZ Trip Rate', 'Share of drives that reached the red zone (inside the 20)'),
            pct('rz_td_rate', 'RZ TD Rate', 'Share of red-zone trips ending in a touchdown'),
            pct('rz_conversion_rate', 'RZ Score Rate', 'Share of red-zone trips ending in any score'),
            num('rz_pts_per_trip', 'RZ Pts/Trip', 'Points per red-zone trip', 'num2'),
            pct('so_trip_rate', 'SO Trip Rate', 'Share of drives that became a scoring opportunity (a run or pass inside the 40)'),
            pct('so_td_rate', 'SO TD Rate', 'Share of scoring opportunities ending in a touchdown'),
            pct('so_conversion_rate', 'SO Score Rate', 'Share of scoring opportunities ending in any score'),
            num('so_pts_per_trip', 'SO Pts/Trip', 'Points per scoring opportunity', 'num2'),
            num('scripted_epa_per_play', 'Scripted EPA/Play', 'EPA per play on the scripted drives (the first two of each half)', 'num2'),
            pct('scripted_success_rate', 'Scripted Success', 'Success rate on the scripted drives (the first two of each half)'),
            num('scripted_pts_per_drive', 'Scripted Pts/Drive', 'Points per drive on the scripted drives (the first two of each half)', 'num2'),
            num('non_scripted_epa_per_play', 'Unscripted EPA/Play', 'EPA per play on every drive after the scripted ones', 'num2'),
            num('non_scripted_pts_per_drive', 'Unscripted Pts/Drive', 'Points per drive after the scripted ones', 'num2'),
        ],
    },
    'fourth-downs': {
        slug: 'fourth-downs',
        title: 'Fourth Downs',
        defaultSort: 'go_rate',
        columns: [
            style({ key: 'fourth_decisions', label: 'Decisions', hover: 'Fourth-down runs, passes, sacks, punts and field goals that stood, plus any non-kick snap the defense\'s foul made a first down; kneels and other snaps a penalty wiped out are left out', format: 'int' }),
            style(pct('go_rate', 'Go Rate', 'Share of fourth-down decisions where the offense went for it')),
            pct('fourth_agreement_rate', 'Model Agreement', 'Share of fourth-down decisions matching the model\'s exact call: go, field goal or punt'),
            pct('go_rate_when_model_says_go', 'Went When Told Go', 'Go rate on the fourth downs where the model said go'),
            { ...pct('go_rate_when_model_says_kick', 'Went When Told Kick', 'Go rate on the fourth downs where the model said kick or punt', true), highFirst: true },
            pct('fourth_conversion_rate', 'Conversion Rate', 'Share of fourth-down attempts converted'),
            { key:'fourth_wp_left_per_decision', label:'WP Left/Decision', hover:'Win probability left on the field per fourth-down decision, in percentage points; lower is better', format: 'pct_format', lowerIsBetter: true },
            { ...num('fourth_wp_left', 'Total WP Left', 'Win probability left on the field over every fourth-down decision, in percentage points; lower is better', 'num1', true), notAllTime: true },
        ],
    },
    defense: {
        slug: 'defense',
        title: 'Defense',
        defaultSort: 'def_epa_per_play',
        columns: [
            num('def_epa_per_play', 'EPA/Play Allowed', 'Expected points added per play by opposing offenses; lower is better', 'num2', true),
            pct('def_success_rate', 'Success Allowed', 'Opponent success rate; lower is better', true),
            pct('def_explosive_rate', 'Explosive Allowed', 'Opponent explosive-play rate; lower is better', true),
            pct('def_third_down_rate', '3rd Down Allowed', 'Opponent third-down conversion rate; lower is better', true),
            pct('def_rz_td_rate', 'RZ TD Allowed', 'Opponent red-zone touchdown rate; lower is better', true),
            pct('def_so_td_rate', 'SO TD Allowed', 'Opponent scoring-opportunity touchdown rate; lower is better', true),
            num('def_pts_per_drive', 'Pts/Drive Allowed', 'Points allowed per opponent drive; lower is better', 'num2', true),
        ],
    },
    situations: {
        slug: 'situations',
        title: 'Situations',
        defaultSort: 'win_rate_one_score_game',
        flag: 'coach-situations',
        notAllTime: true,
        // one opener a season, so a season needs one game in the situation; a career needs five
        minGames: { season: 1, careers: 5 },
        hidePlays: true,
        pageSize: 50,
        stickyCoach: true,
        // three one-score games is about a month of football, so September's board ranks a handful
        previousSeasonEarly: true,
        columns: [
            situation('after_bye', 'After Bye', 'games after a bye', 'regular-season games played at least 12 days after the team\'s previous game'),
            situation('opener', 'Openers', 'openers', 'season openers (the team\'s first regular-season game)'),
            // the default sort: about five a season, so 9 games over two seasons ranked first on luck;
            // a career needs 15 (about three seasons), a season three
            { ...situation('one_score_game', 'One-Score', 'one-score games', 'games decided by 8 points or fewer'), minGames: { season: 3, careers: 15 } },
            situation('vs_ranked', 'vs Ranked', 'games vs ranked', 'games against an opponent ranked at kickoff', ['cfb']),
            { ...num('epa_per_play_vs_ranked', 'EPA/Play vs Ranked', 'Offensive EPA per play against opponents ranked at kickoff', 'num2'), games: 'games_vs_ranked', gamesLabel: 'games vs ranked', leagues: ['cfb'] },
            { ...num('def_epa_per_play_vs_ranked', 'EPA/Play Allowed vs Ranked', 'EPA per play allowed to opponents ranked at kickoff; lower is better', 'num2', true), games: 'games_vs_ranked', gamesLabel: 'games vs ranked', leagues: ['cfb'] },
        ],
    },
};

/** A game-context split: one cell with the record over its games and the share won, sorted and shaded by the share. */
function situation(ctx: string, label: string, gamesLabel: string, what: string, leagues?: League[]): CoachBoardColumn {
    return {
        key: `win_rate_${ctx}`,
        label,
        hover: `Record (wins–losses) in ${what}, and the share won; a dash with no such game`,
        format: 'pct',
        record: true,
        games: `games_${ctx}`,
        gamesLabel,
        leagues,
    };
}

/**
 * The games floor a board applies when sorted by `column`: the column's own
 * floor, else the board's; none for a column without a games count or a board
 * without `minGames`.
 */
export function coachGamesFloor(board: CoachBoard, column: CoachBoardColumn, careers: boolean): { key: string; min: number; label: string } | undefined {
    const floor = column.minGames ?? board.minGames;
    if (!floor || !column.games) return undefined;
    return { key: column.games, min: careers ? floor.careers : floor.season, label: column.gamesLabel ?? 'games' };
}

/** The board's columns the league's tables carry (the vs-ranked columns are college only). */
export function coachBoardColumns(board: CoachBoard, league: League, allTime = false): CoachBoardColumn[] {
    return board.columns.filter((c) => (!c.leagues || c.leagues.includes(league)) && !(allTime && c.notAllTime));
}

/** The boards this viewer can open: a board behind its own flag is listed only when the flag is on for them. */
export function coachBoardSlugs(locals?: Parameters<typeof isFeatureEnabled>[1]): string[] {
    return Object.values(COACH_BOARDS).filter((b) => !b.flag || isFeatureEnabled(b.flag, locals)).map((b) => b.slug);
}

/** The public boards (the sitemap's): a flagged board joins once its flag is 'on'. */
export const COACH_BOARD_SLUGS = coachBoardSlugs();
export const DEFAULT_COACH_BOARD = 'pace';

/**
 * Whether a pathname is one of the head-coach board routes the 'coaches' flag
 * gates: `/coaches`, `/coaches/<board>`, `/year/<N>/coaches[/<board>]`, and the
 * same four under `/nfl`. Segment-exact, so `/coachesx` and a team named
 * "coaches" elsewhere in a path are not matched.
 */
export function isCoachBoardPath(pathname: string): boolean {
    const p = pathname === '/nfl' || pathname.startsWith('/nfl/') ? pathname.slice(4) || '/' : pathname;
    return /^\/coaches(\/|$)/.test(p) || /^\/year\/[^/]+\/coaches(\/|$)/.test(p);
}

/** `/coaches/<board>?view=seasons` ('coach-all-time'): every coach's every season on one board, COACH_ALL_TIME_PAGE to a page (`&page=`). */
export const COACH_VIEW_SEASONS = 'seasons';
export const COACH_ALL_TIME_PAGE = 100;
/** `?page=`: 1 for anything but a whole number from 1 up, and no further than the last page. */
export const coachPage = (page: string | null | undefined, pages: number): number => (/^[1-9]\d{0,5}$/.test(page ?? '') ? Math.min(Number(page), Math.max(1, pages)) : 1);

/** Rows with fewer plays sit below a divider, unranked: interim stints and partial seasons. */
export const COACH_MIN_PLAYS = { season: 300, careers: 1500 } as const;

/**
 * Board columns the tables do not carry, as [count, opportunities]: the board
 * shows 100 x count / opportunities. Third downs over expected is a count, so
 * summed over a career it ranked longevity; per 100 third downs it is a rate.
 */
const COACH_DERIVED_COLUMNS: Record<string, [string, string]> = {
    third_down_over_expected_rate: ['third_down_over_expected', 'third_down_opportunities'],
};

/** The table columns a board column reads: its own key, or a derived column's inputs. */
export function coachSourceColumns(key: string): string[] {
    return Object.hasOwn(COACH_DERIVED_COLUMNS, key) ? COACH_DERIVED_COLUMNS[key] : [key];
}

/** Rows with every derived column filled in (null when there are no opportunities). */
export function withDerivedColumns<T extends CoachRow>(rows: T[]): T[] {
    return rows.map((row) => {
        const out: CoachRow = { ...row };
        for (const [key, [count, per]] of Object.entries(COACH_DERIVED_COLUMNS)) {
            const n = numericValue(row, count);
            const d = numericValue(row, per);
            out[key] = n !== null && d ? (100 * n) / d : null;
        }
        return out as T;
    });
}

/** The table columns a board column needs: its source columns plus its games count (a record cell and the games floor read it). */
export function coachColumnSources(column: CoachBoardColumn): string[] {
    return column.games ? [...coachSourceColumns(column.key), column.games] : coachSourceColumns(column.key);
}

/** Every table column any board reads, once -- the `select` for the API calls. */
export function coachMetricColumns(league: League = 'cfb'): string[] {
    return [...new Set(Object.values(COACH_BOARDS).flatMap((b) => coachBoardColumns(b, league).flatMap(coachColumnSources)))];
}

/**
 * FBS teams with no head-coach row, by name. College coaches are credited per
 * team-season, only to a coach who led at least 80% of the games, so a school
 * that changed coach mid-season has no row at all.
 */
export function teamsWithoutCoach(teams: CoachRow[], rows: CoachRow[], nameOf: (team: CoachRow) => string): string[] {
    const coached = new Set(rows.map((r) => String(r.pos_team_id)));
    return teams
        .filter((t) => !coached.has(String(t.team_id)))
        .map(nameOf)
        .toSorted((a, b) => a.localeCompare(b));
}

/**
 * ESPN college display name ("Georgia Tech Yellow Jackets") to team id. ESPN gives a school one id and one display name
 * across its college sports, so the basketball list names every FBS school, past ones too (Idaho Vandals).
 */
const COLLEGE_ID_BY_DISPLAY = new Map(MBB_TEAMS.map((t) => [t.name, String(t.espn_id)]));

/**
 * College coach rows with each team named by its school alone ("Georgia Tech", not "Georgia Tech Yellow Jackets"), as
 * the other college boards do (ACC-2026-0381; the Usage board, #849). `schools` is team_summaries' team id to pos_team
 * (ESPN's location); a team it lacks takes the site's index name. A season row's team goes by its id; a career's
 * comma-joined `teams` by the id ESPN gives each display name. A name with no school stays as it is.
 */
export function withSchoolNames(rows: CoachRow[], schools: ReadonlyMap<string, string>): CoachRow[] {
    const school = (id: string | undefined) => (id === undefined ? null : schools.get(id) || cfbSchoolName(id));
    return rows.map((r) => {
        const out = { ...r };
        if (r.pos_team_id != null && typeof r.pos_team === 'string') out.pos_team = school(String(r.pos_team_id)) ?? r.pos_team;
        if (typeof r.teams === 'string') out.teams = r.teams.split(/,\s*/).map((name) => school(COLLEGE_ID_BY_DISPLAY.get(name)) ?? name).join(', ');
        return out;
    });
}

/** The board for a slug, or undefined: an own-key lookup, so 'toString' is not a board. */
export function coachBoard(board: string | undefined): CoachBoard | undefined {
    return board !== undefined && Object.hasOwn(COACH_BOARDS, board) ? COACH_BOARDS[board] : undefined;
}

export function coachBoardColumn(board: string, key: string): CoachBoardColumn | undefined {
    return coachBoard(board)?.columns.find((c) => c.key === key);
}

/** The column to sort by: the `?sort=` value when the board has it in this league, else the board's default. */
export function resolveCoachSort(board: string, sort: string | null | undefined, league: League = 'cfb', allTime = false): string {
    const b = coachBoard(board);
    if (!b) return '';
    return sort && coachBoardColumns(b, league, allTime).some((c) => c.key === sort) ? sort : b.defaultSort;
}

export function numericValue(row: CoachRow, key: string): number | null {
    const v = row[key];
    if (v === null || v === undefined || v === '' || v === 'NA') return null;
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : null;
}

/** toFixed without the sign of a value that rounds to zero: -0.004 reads "0.00", never "-0.00" (as misc.ts roundNumber). */
function fixed(value: number, digits: number): string {
    const out = value.toFixed(digits);
    return /^-0(\.0*)?$/.test(out) ? out.slice(1) : out;
}

/** "—" for a missing value (pace columns when there is no clock), else the column's format. */
export function formatCoachValue(value: number | null | undefined, format: CoachColumnFormat): string {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    switch (format) {
        case 'pct': return `${fixed(value * 100, 1)}%`;
        case 'pct_format': return `${fixed(value, 1)}%`;
        case 'num1': return fixed(value, 1);
        case 'num2': return fixed(value, 2);
        case 'int': return String(Math.round(value) || 0);
    }
}

/**
 * Wins and losses from a win rate and its games, only when they are exact:
 * rate x games must be a whole number to within float error. Null otherwise
 * (no games, a missing rate, or a rate that is not wins / games), so a record
 * is never rounded into existence. Losses are games not won: the builder
 * (sportsdataverse.football.tendencies) writes `wins_<ctx>` and `games_<ctx>`
 * but no ties count, so the NFL's cell is wins of games instead (an NFL tie is
 * a win for nobody, and W–L would print it as a loss; formatCoachRecord).
 */
export function winLossRecord(rate: number | null, games: number | null): [number, number] | null {
    if (rate === null || games === null || !Number.isInteger(games) || games <= 0 || rate < 0 || rate > 1) return null;
    const x = rate * games;
    const wins = Math.round(x);
    return Math.abs(x - wins) <= 1e-6 * games ? [wins, games - wins] : null;
}

/**
 * A record cell: "8–1 · 88.9%", and the NFL's "8 of 9 · 88.9%": with no ties count
 * an NFL record's losses would hold its ties (the #540 review). When the record is
 * not exact the rate keeps its sample ("88.9% · 9 G"); no game in the situation is a dash.
 */
export function formatCoachRecord(row: CoachRow, column: CoachBoardColumn, league: League = 'cfb'): string {
    const rate = numericValue(row, column.key);
    if (rate === null) return '—';
    const games = column.games ? numericValue(row, column.games) : null;
    const share = formatCoachValue(rate, column.format);
    const wl = winLossRecord(rate, games);
    if (wl) return league === 'nfl' ? `${wl[0]} of ${games} · ${share}` : `${wl[0]}–${wl[1]} · ${share}`;
    return games === null ? share : `${share} · ${formatCoachValue(games, 'int')} G`;
}

/** A board cell's text: a record column's record, else the value in the column's format. */
export function formatCoachCell(row: CoachRow, column: CoachBoardColumn, league: League = 'cfb'): string {
    return column.record ? formatCoachRecord(row, column, league) : formatCoachValue(numericValue(row, column.key), column.format);
}

export type CoachSortDir = 'asc' | 'desc';

/** `?dir=`, or undefined for anything else (the column then opens its own way). */
export const parseCoachDir = (dir: string | null | undefined): CoachSortDir | undefined => (dir === 'asc' || dir === 'desc' ? dir : undefined);

/** The direction that puts a column's rank 1 on top. */
export const coachBestDir = (column: CoachBoardColumn): CoachSortDir => (column.lowerIsBetter ? 'asc' : 'desc');

/** The direction a column opens in: best first, except a column marked `highFirst`. */
export const coachOpenDir = (column: CoachBoardColumn): CoachSortDir => (column.highFirst ? 'desc' : coachBestDir(column));

/** The `dir` a heading's link asks for: a click on the sorted column turns it round. Undefined (no parameter) when the link opens the column its own way. */
export function coachNextDir(column: CoachBoardColumn, sortKey: string, dir: CoachSortDir): CoachSortDir | undefined {
    const opens = coachOpenDir(column);
    if (column.key !== sortKey) return undefined;
    const next = dir === 'asc' ? 'desc' : 'asc';
    return next === opens ? undefined : next;
}

/** Sort by a column: nulls last either way, best first unless a direction is given. Stable. */
export function sortCoachRows<T extends CoachRow>(rows: T[], column: CoachBoardColumn, order: CoachSortDir = coachBestDir(column)): T[] {
    const dir = order === 'asc' ? 1 : -1;
    return rows
        .map((row, i) => ({ row, i, v: numericValue(row, column.key) }))
        .sort((a, b) => {
            if (a.v === null && b.v === null) return a.i - b.i;
            if (a.v === null) return 1;
            if (b.v === null) return -1;
            return (a.v - b.v) * dir || a.i - b.i;
        })
        .map((x) => x.row);
}

/**
 * Competition ranks ("1224") for already-sorted rows: equal values share the
 * rank, the next distinct value takes the position after them, nulls get none.
 */
export function rankCoachRows<T extends CoachRow>(sorted: T[], key: string): (number | null)[] {
    const ranks: (number | null)[] = [];
    let prev: number | null = null;
    let prevRank = 0;
    sorted.forEach((row, i) => {
        const v = numericValue(row, key);
        if (v === null) { ranks.push(null); return; }
        const rank = prev !== null && v === prev ? prevRank : i + 1;
        ranks.push(rank);
        prev = v;
        prevRank = rank;
    });
    return ranks;
}

/**
 * Split rows at the plays floor (and, for a situational board, a floor on the
 * sorted column's games count); the partial rows keep their sort order but are never ranked.
 */
export function splitByMinPlays<T extends CoachRow>(rows: T[], minPlays: number, minGames?: { key: string; min: number }): { qualified: T[]; partial: T[] } {
    const qualified: T[] = [];
    const partial: T[] = [];
    const ok = (r: T) => (numericValue(r, 'plays') ?? 0) >= minPlays && (!minGames || (numericValue(r, minGames.key) ?? 0) >= minGames.min);
    for (const r of rows) (ok(r) ? qualified : partial).push(r);
    return { qualified, partial };
}

/**
 * The fewest ranked coaches a current-season board with `previousSeasonEarly`
 * shows before it falls back to the previous season. Ten is the smallest list
 * that still reads as a leaderboard (a top ten) rather than a few names over a
 * long unranked tail, and the rank shading is a ramp over the ranked rows, so
 * under ten it paints two or three coaches as the extremes. It is a fixed
 * count, not a share: about a third of the NFL's 32 coaches and under a tenth
 * of FBS, so both boards return to their own season once a top ten exists,
 * well before most coaches have reached the floors.
 */
export const COACH_EARLY_SEASON_MIN_RANKED = 10;

/** The opt-out query value: `?season_view=current` renders the sparse current season. */
export const COACH_SEASON_VIEW_CURRENT = 'current';

/**
 * How many of a season's (or the all-time view's) rows get a rank under `sortKey`: the plays
 * floor and the sorted column's games floor, exactly as the table splits them.
 */
export function coachRankedCount(rows: CoachRow[], board: CoachBoard, sortKey: string, league: League, allTime = false): number {
    const column = coachBoardColumns(board, league, allTime).find((c) => c.key === sortKey);
    if (!column) return 0;
    const floor = coachGamesFloor(board, column, false);
    return splitByMinPlays(rows, COACH_MIN_PLAYS.season, floor && { key: floor.key, min: floor.min }).qualified.length;
}

/** "2019-2024 (6)" for a career row; a single season is just the year. */
export function formatSeasonSpan(row: CoachRow): string {
    const first = numericValue(row, 'first_season');
    const last = numericValue(row, 'last_season');
    const n = numericValue(row, 'seasons');
    if (first === null || last === null) return '—';
    const span = first === last ? `${first}` : `${first}–${last}`;
    return n !== null && n > 1 ? `${span} (${n})` : span;
}
