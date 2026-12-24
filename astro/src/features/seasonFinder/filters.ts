/**
 * The two season finders' URLs (ACC-2026-0373): Season Finder (`/search/seasons`, players) and Team Season Finder
 * (`/search/team-seasons`), each with an /nfl twin, and the GraphQL variables they become (data.ts). Pure and data-client-free:
 * the middleware, the cache key and the tests read it.
 *
 * `?stat1=pass_yards&val1=3000&stat2=pass_int&op2=max&val2=5&from=2015&to=2025&team=333&conference=sec&pos=QB&sort=pass_epa&dir=asc`:
 * up to six conditions, each one stat, `op` min (at least, the default, left out) or max (at most) and a value in the unit the
 * table prints (45 for a 45% success rate). Season Search's links (`?pass_yards=3000&rush_yards=1000`) still work: each is an
 * "at least" condition. The whitelists here are all that reaches the API: field and order names come from them, values are numbers.
 */
import { CONFERENCE_LINES } from '../../utils/conferenceLadder';
import { conferenceSlug, NFL_FILTER_OPTIONS } from '../../utils/conferenceFilter';
import { STAT_FILTERS } from '../../utils/statSearch';

export type FinderLeague = 'cfb' | 'nfl';
export type FinderKind = 'player' | 'team';

export interface FinderStat {
    /** the column header and the stat select's text */
    label: string;
    /** what it is, in full (the header's tooltip) */
    title: string;
    /** the stat select's group */
    group: string;
    /** the GraphQL field; its filter has the same name and its order is the name in upper snake case */
    field: string;
    /** decimals printed */
    digits: number;
    /** a fraction in the API, a percentage on the page and in the URL */
    pct?: true;
    /** a whole number in the API (its filter takes no decimals) */
    int?: true;
    /** the best value is the lowest, so a sort on it opens ascending */
    low?: true;
    /** only the NFL's table has it */
    nflOnly?: true;
}

const count = (label: string, title: string, group: string, field: string, extra: Partial<FinderStat> = {}): FinderStat =>
    ({ label, title, group, field, digits: 0, int: true, ...extra });

/** Player-season stats, by URL key. The first eight are Season Search's keys, so its links keep working. */
export const PLAYER_STATS: Record<string, FinderStat> = {
    pass_yards: count('Pass Yds', 'Passing yards', 'Passing', 'passYards'),
    pass_td: count('Pass TD', 'Passing touchdowns', 'Passing', 'passTouchdowns'),
    pass_int: count('INT', 'Interceptions thrown', 'Passing', 'interceptionsThrown', { low: true }),
    pass_cmp: count('Cmp', 'Completions', 'Passing', 'passCompletions'),
    pass_att: count('Att', 'Pass attempts', 'Passing', 'passAttempts'),
    pass_epa: { label: 'Pass EPA', title: 'Total expected points added on passes', group: 'Passing', field: 'passEpa', digits: 1 },
    rush_yards: count('Rush Yds', 'Rushing yards', 'Rushing', 'rushYards'),
    rush_td: count('Rush TD', 'Rushing touchdowns', 'Rushing', 'rushTouchdowns'),
    rush_att: count('Rush Att', 'Rushing attempts', 'Rushing', 'rushAttempts'),
    rush_epa: { label: 'Rush EPA', title: 'Total expected points added on rushes', group: 'Rushing', field: 'rushEpa', digits: 1 },
    rec: count('Rec', 'Receptions', 'Receiving', 'receptions'),
    targets: count('Targets', 'Targets', 'Receiving', 'targets', { nflOnly: true }),
    rec_yards: count('Rec Yds', 'Receiving yards', 'Receiving', 'receivingYards'),
    rec_td: count('Rec TD', 'Receiving touchdowns', 'Receiving', 'receivingTouchdowns'),
    rec_epa: { label: 'Rec EPA', title: 'Total expected points added on targets', group: 'Receiving', field: 'receivingEpa', digits: 1 },
    scrimmage_yards: count('Scrim Yds', 'Scrimmage yards (rushing plus receiving)', 'Total', 'scrimmageYards'),
    scrimmage_td: count('Scrim TD', 'Scrimmage touchdowns (rushing plus receiving)', 'Total', 'scrimmageTouchdowns'),
    games: count('Games', 'Games played', 'Total', 'games'),
};

/** A team rate for both sides of the ball. `low` is the side whose best value is the lowest. */
function sides(key: string, field: string, label: string, title: string, digits: number, low: 'offense' | 'defense', extra: Partial<FinderStat> = {}, defense: { label?: string; title?: string } = {}): Record<string, FinderStat> {
    const side = (s: 'offense' | 'defense', l: string, t: string): FinderStat =>
        ({ label: l, title: t, group: s === 'offense' ? 'Offense' : 'Defense', field: `${s}${field}`, digits, ...extra, ...(low === s ? { low: true } : {}) });
    return {
        [`off_${key}`]: side('offense', `Off ${label}`, `${title}, offense`),
        [`def_${key}`]: side('defense', defense.label ?? `Def ${label}`, defense.title ?? `${title}, allowed by the defense`),
    };
}
const PCT = { pct: true } as const;

/** Team-season metrics, by URL key: sdv-db's team summaries, the columns the team boards rank. */
export const TEAM_STATS: Record<string, FinderStat> = {
    net_adj_epa: { label: 'Net Adj EPA/Play', title: 'EPA per play margin, adjusted for schedule', group: 'Overall', field: 'netAdjustedEpa', digits: 3 },
    epa_margin: { label: 'EPA/Play Margin', title: 'EPA per play, offense minus defense', group: 'Overall', field: 'epaPerPlayMargin', digits: 3 },
    success_margin: { label: 'SR% Margin', title: 'Success rate, offense minus defense, in percentage points', group: 'Overall', field: 'successRateMargin', digits: 1, ...PCT },
    deserved_wins: { label: 'Deserved Wins', title: "Games the team's play earned, by the model", group: 'Overall', field: 'deservedWins', digits: 1 },
    turnover_luck: { label: 'Turnover Luck (pts/G)', title: 'Turnover luck: points per game from turnovers above what was expected', group: 'Overall', field: 'turnoverLuck', digits: 2 },
    epa_margin_rank: { label: 'Margin Rank', title: 'Rank in EPA per play margin that season', group: 'Overall', field: 'epaPerPlayMarginRank', digits: 0, low: true },
    off_epa_rank: { label: 'Off EPA Rank', title: 'Rank in offensive EPA per play that season', group: 'Overall', field: 'offenseEpaPerPlayRank', digits: 0, low: true },
    def_epa_rank: { label: 'Def EPA Rank', title: 'Rank in defensive EPA per play that season', group: 'Overall', field: 'defenseEpaPerPlayRank', digits: 0, low: true },
    games: count('Games', 'Games played', 'Overall', 'games'),
    ...sides('epa_play', 'EpaPerPlay', 'EPA/Play', 'EPA per play', 3, 'defense'),
    ...sides('success', 'SuccessRate', 'SR%', 'Success rate', 1, 'defense', PCT),
    ...sides('explosive', 'ExplosiveRate', 'Explosive%', 'Explosive play rate', 1, 'defense', PCT),
    ...sides('pass_epa', 'PassEpaPerPlay', 'Pass EPA/Play', 'EPA per pass play', 3, 'defense'),
    ...sides('rush_epa', 'RushEpaPerPlay', 'Rush EPA/Play', 'EPA per rush', 3, 'defense'),
    ...sides('pass_success', 'PassSuccessRate', 'Pass SR%', 'Success rate on pass plays', 1, 'defense', PCT),
    ...sides('rush_success', 'RushSuccessRate', 'Rush SR%', 'Success rate on rushes', 1, 'defense', PCT),
    ...sides('yards_play', 'YardsPerPlay', 'Yds/Play', 'Yards per play', 2, 'defense'),
    ...sides('yards_game', 'YardsPerGame', 'Yds/Game', 'Yards per game', 1, 'defense'),
    ...sides('epa_game', 'EpaPerGame', 'EPA/Game', 'EPA per game', 1, 'defense'),
    ...sides('epa_drive', 'EpaPerDrive', 'EPA/Drive', 'EPA per drive', 2, 'defense'),
    ...sides('points_drive', 'PointsPerDrive', 'Pts/Drive', 'Points per drive', 2, 'defense'),
    ...sides('points_opp', 'PointsPerOpportunity', 'Pts/Opp', 'Points per scoring opportunity', 2, 'defense'),
    ...sides('avail_yards', 'AvailableYardsPct', 'Avail Yds%', 'Share of the available yards gained', 1, 'defense', PCT),
    ...sides('third_down', 'ThirdDownSuccessRate', '3rd Down SR%', 'Third-down success rate', 1, 'defense', PCT),
    ...sides('red_zone', 'RedZoneSuccessRate', 'Red Zone SR%', 'Red zone success rate', 1, 'defense', PCT),
    ...sides('line_yards', 'LineYards', 'Line Yds', 'Line yards per rush', 2, 'defense'),
    ...sides('stuffed', 'StuffedRate', 'Stuffed%', 'Rushes stopped at or behind the line', 1, 'offense', PCT, { title: 'Opponent rushes stopped at or behind the line' }),
    ...sides('havoc', 'HavocRate', 'Havoc%', 'Havoc rate', 1, 'offense', PCT, { title: 'Havoc rate the defense created' }),
    ...sides('start_position', 'StartPosition', 'Start Pos', 'Average drive start, in yards from the end zone', 1, 'offense', {}, { title: "Opponents' average drive start, in yards from the end zone" }),
    ...sides('turnovers', 'Turnovers', 'Giveaways/G', 'Giveaways per game', 2, 'offense', {}, { label: 'Takeaways/G', title: 'Takeaways per game' }),
};

export const finderStats = (kind: FinderKind, league: FinderLeague): Record<string, FinderStat> =>
    kind === 'team' ? TEAM_STATS
        : league === 'nfl' ? PLAYER_STATS
            : Object.fromEntries(Object.entries(PLAYER_STATS).filter(([, s]) => !s.nflOnly));

/** The columns every table has, after the ones the search names. */
const DEFAULT_COLUMNS: Record<FinderKind, string[]> = {
    player: [...Object.keys(STAT_FILTERS), 'pass_epa', 'rush_epa', 'rec_epa'],
    team: ['off_epa_play', 'def_epa_play', 'epa_margin', 'off_success', 'def_success', 'net_adj_epa', 'deserved_wins'],
};

export const POSITIONS = { QB: 'Quarterback', RB: 'Running back', WR: 'Wide receiver', TE: 'Tight end', other: 'Any other position' } as const;
export type FinderPosition = keyof typeof POSITIONS;

/** College rosters spell positions out in recent seasons and abbreviate them in older ones; the NFL's always abbreviates. */
const POSITION_GROUP: Record<string, FinderPosition> = {
    qb: 'QB', quarterback: 'QB',
    rb: 'RB', hb: 'RB', tb: 'RB', fb: 'RB', 'running back': 'RB', fullback: 'RB',
    wr: 'WR', 'wide receiver': 'WR',
    te: 'TE', 'tight end': 'TE',
};
/** null when the source lists none: such a player is in no position's results. */
export function positionGroup(position: string | null | undefined): FinderPosition | null {
    const p = position?.trim().toLowerCase();
    if (!p || p === 'unknown' || p === '?') return null;
    return POSITION_GROUP[p] ?? 'other';
}

export interface FinderConference { slug: string; name: string; field: 'conference' | 'division'; values: string[] }

/** The NFL's conferences and divisions; college football's FBS conferences since 2004, a renamed one under its last name. */
export function finderConferences(league: FinderLeague): FinderConference[] {
    if (league === 'nfl') return NFL_FILTER_OPTIONS.map((o) => ({ slug: o.slug, name: o.name, field: o.column ?? 'conference', values: [o.name] }));
    return [...CONFERENCE_LINES, 'FBS Independents'].sort((a, b) => a.localeCompare(b))
        .map((name) => ({ slug: conferenceSlug(name), name, field: 'conference', values: name === 'Pac-12' ? ['Pac-12', 'Pac-10'] : [name] }));
}

export const FINDER_CONDITIONS = 6;
const SLOTS = Array.from({ length: FINDER_CONDITIONS }, (_, i) => i + 1);
/** Every URL parameter the slots add; utils/cacheKey.ts keys on them (they are read in a loop its scan cannot see). */
export const CONDITION_PARAMS: string[] = SLOTS.flatMap((i) => [`stat${i}`, `op${i}`, `val${i}`]);

export interface FinderCondition { stat: string; op: 'min' | 'max'; value: number }
export interface SeasonFinderFilter {
    conditions: FinderCondition[];
    from: number;
    to: number;
    team: number | null;
    conference: string | null;
    /** players only */
    position: FinderPosition | null;
    /** a stat key, or 'season' */
    sort: string;
    dir: 'asc' | 'desc';
}

/** What a number input can send, exponent included. Past a billion either way no stat reaches it, and the API's whole numbers end soon after. */
const NUMBER_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;
const LIMIT = 1_000_000_000;
const number = (raw: string | null): number | null => {
    const v = raw?.trim() ?? '';
    return NUMBER_RE.test(v) ? Math.min(Math.max(Number(v), -LIMIT), LIMIT) + 0 : null;
};
const own = <T extends object>(o: T, k: string | null): k is Extract<keyof T, string> => k !== null && Object.hasOwn(o, k);

/** The sort a search opens on: its first condition's stat, best end first for the side it asked about; else the kind's headline stat. */
export function defaultSort(conditions: FinderCondition[], kind: FinderKind): string {
    return conditions[0]?.stat ?? (kind === 'team' ? 'net_adj_epa' : 'scrimmage_yards');
}
function defaultDir(sort: string, conditions: FinderCondition[], stats: Record<string, FinderStat>): 'asc' | 'desc' {
    const op = conditions.find((c) => c.stat === sort)?.op;
    return op === 'max' ? 'asc' : op === 'min' ? 'desc' : stats[sort]?.low ? 'asc' : 'desc';
}

export interface FinderOptions { kind: FinderKind; league: FinderLeague; seasons: readonly number[]; teamIds: readonly number[] }

/** An unknown or malformed value is dropped, never guessed at; the same stat and side twice keeps the first. */
export function parseSeasonFinder(q: URLSearchParams, { kind, league, seasons, teamIds }: FinderOptions): SeasonFinderFilter {
    const stats = finderStats(kind, league);
    const conditions: FinderCondition[] = [];
    const add = (stat: string | null, op: 'min' | 'max', value: number | null) => {
        if (!own(stats, stat) || value === null || conditions.length >= FINDER_CONDITIONS) return;
        if (!conditions.some((c) => c.stat === stat && c.op === op)) conditions.push({ stat, op, value });
    };
    for (const i of SLOTS) add(q.get(`stat${i}`), q.get(`op${i}`) === 'max' ? 'max' : 'min', number(q.get(`val${i}`)));
    // Season Search's own links: `?pass_yards=3000`
    if (kind === 'player') for (const key of Object.keys(STAT_FILTERS)) if (q.has(key)) add(key, 'min', number(q.get(key)));

    const first = seasons[0], last = seasons[seasons.length - 1];
    const season = (raw: string | null, fallback: number) => (raw && seasons.includes(Number(raw)) ? Number(raw) : fallback);
    const a = season(q.get('from'), first), b = season(q.get('to'), last);
    const team = Number(q.get('team'));
    const conference = q.get('conference');
    const position = q.get('pos');
    const wanted = q.get('sort');
    const sort = wanted === 'season' || own(stats, wanted) ? wanted : defaultSort(conditions, kind);
    const dir = q.get('dir');
    return {
        conditions, from: Math.min(a, b), to: Math.max(a, b),
        team: teamIds.includes(team) ? team : null,
        conference: finderConferences(league).some((c) => c.slug === conference) ? conference : null,
        position: kind === 'player' && own(POSITIONS, position) ? position : null,
        sort, dir: dir === 'asc' || dir === 'desc' ? dir : defaultDir(sort, conditions, stats),
    };
}

/** A search needs a stat condition or a narrower span than every season (spec §7): without one the page is the form. */
export const isSearch = (f: SeasonFinderFilter, seasons: readonly number[]): boolean =>
    f.conditions.length > 0 || f.from > seasons[0] || f.to < seasons[seasons.length - 1];

/** The search's shortest link: defaults left out. */
export function seasonFinderSearch(f: SeasonFinderFilter, { kind, league, seasons }: FinderOptions): string {
    const stats = finderStats(kind, league);
    const q = new URLSearchParams();
    f.conditions.forEach((c, i) => {
        q.set(`stat${i + 1}`, c.stat);
        if (c.op === 'max') q.set(`op${i + 1}`, 'max');
        q.set(`val${i + 1}`, String(c.value));
    });
    if (f.from !== seasons[0]) q.set('from', String(f.from));
    if (f.to !== seasons[seasons.length - 1]) q.set('to', String(f.to));
    if (f.team !== null) q.set('team', String(f.team));
    if (f.conference) q.set('conference', f.conference);
    if (f.position) q.set('pos', f.position);
    if (f.sort !== defaultSort(f.conditions, kind)) q.set('sort', f.sort);
    if (f.dir !== defaultDir(f.sort, f.conditions, stats)) q.set('dir', f.dir);
    const s = q.toString();
    return s ? `?${s}` : '';
}

/** The link a column header is: that stat's best end first, or the other end when the table is already sorted that way. */
export function sortedBy(f: SeasonFinderFilter, sort: string, { kind, league }: FinderOptions): SeasonFinderFilter {
    const dir = defaultDir(sort, f.conditions, finderStats(kind, league));
    return { ...f, sort, dir: f.sort === sort && f.dir === dir ? (dir === 'asc' ? 'desc' : 'asc') : dir };
}

/** The table's stat columns: the search's own (conditions, then the sort), then the kind's. */
export function finderColumns(f: SeasonFinderFilter, kind: FinderKind): string[] {
    // season and games have their own columns beside the name
    return [...new Set([...f.conditions.map((c) => c.stat), f.sort, ...DEFAULT_COLUMNS[kind]])].filter((k) => k !== 'season' && k !== 'games');
}

const upperSnake = (field: string) => field.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase();

/** The GraphQL `filter` and `orderBy`. A player search's conference is not here: the player table has none (data.ts). */
export function finderVariables(f: SeasonFinderFilter, kind: FinderKind, league: FinderLeague): { filter: Record<string, Record<string, unknown>>; orderBy: string } {
    const stats = finderStats(kind, league);
    const filter: Record<string, Record<string, unknown>> = { season: { gte: f.from, lte: f.to } };
    for (const { stat, op, value } of f.conditions) {
        const s = stats[stat];
        // toPrecision drops the float noise a division leaves (45.1 / 100); a whole-number filter takes no decimals
        const v = s.pct ? Number((value / 100).toPrecision(12)) : s.int ? (op === 'min' ? Math.ceil(value) : Math.floor(value)) + 0 : value;
        filter[s.field] = { ...filter[s.field], [op === 'min' ? 'gte' : 'lte']: v };
    }
    if (f.team !== null) filter.teamId = { eq: String(f.team) };
    const conference = finderConferences(league).find((c) => c.slug === f.conference);
    if (conference) filter[conference.field] = { in: conference.values };
    if (kind === 'player' && f.position) filter.position = { eq: f.position.toUpperCase() };
    return { filter, orderBy: `${f.sort === 'season' ? 'SEASON' : upperSnake(stats[f.sort].field)}_${f.dir.toUpperCase()}` };
}

/** A condition in words: "Pass Yds at least 3,000". */
export function conditionText({ stat, op, value }: FinderCondition, stats: Record<string, FinderStat>): string {
    const s = stats[stat];
    return `${s.label} at ${op === 'min' ? 'least' : 'most'} ${value.toLocaleString('en-US', { maximumFractionDigits: 20 })}${s.pct ? '%' : ''}`;
}
