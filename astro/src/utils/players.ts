/**
 * Individual player pages: the path shapes the 'player-pages' flag gates, and
 * the pure arithmetic the page does over the Data API's player-keyed reads
 * (`/v1/{league}/players/{espn id}[/seasons|/games|/splits]`, sdv-db #71).
 *
 * Two rules come from the API's own contract and are load-bearing here:
 *
 * 1. `/seasons` is a DIFFERENT producer from `/games` and `/splits` — CFB's
 *    passer rows key on ESPN's completion/incompletion player rather than
 *    `passer_player_id`, so its counts are not the pbp counts. The page's
 *    season summary tiles therefore come from the GAME LOG, which shares the
 *    `/splits` population exactly; the season line table shows the producer's
 *    own rows (with their `_rank`/`_pct`) beside them, never mixed in.
 * 2. **A CFB passer's `EPAplay` is per dropback, not per play.** The season
 *    leaderboards already label it `EPA/DB` (`SDV_PLAYER_METRIC_CATEGORIES`);
 *    the career roll-up recomputes it the same way rather than dividing by
 *    plays, which would silently publish a different number.
 */

import { SDV_PLAYER_METRIC_CATEGORIES, SDV_PLAYER_METRIC_FORMATTING_VALUES, SDV_PLAYER_PERCENT_COLUMNS, playerColumnMissing, playerMetricsFor } from './constants';
import { isFeatureEnabled } from './features';
import { leaguePath, type League } from './league';
import { formatStat, groupCount, numberOrNull } from './misc';
import { madeOf, num, pct } from './usage';
import type { SDVPlayerSplit } from '../resources/sdv';

/** The season-table categories, in the order the page shows them. */
export const PLAYER_CATEGORIES = ['passing', 'rushing', 'receiving'] as const;
export type PlayerCategory = (typeof PLAYER_CATEGORIES)[number];

/**
 * What a player has to do to be ranked in a category, in the season
 * leaderboards' own words: a per-team-game volume floor per category. The producer
 * publishes `_rank`/`_pct` only for rows that clear it, so a player below the
 * bar gets numbers with no ranks -- and the page has to say why rather than
 * show a table of blanks (review on #267).
 */
export const PLAYER_STAT_MINIMUMS: Record<string, string> = {
    passing: 'min. 14 dropbacks per team-game',
    rushing: 'min. 6.25 carries per team-game',
    receiving: 'min. 1.875 targets per team-game',
};

/**
 * The position groups (the rows' own `position_group`, read through gamePercentileGroup) a
 * category's player to watch is drawn from. Green Bay's 2026 preview named Tucker Kraft, a tight
 * end with 4 carries (+1.56 EPA), as its rusher; rows with no group (ESPN's "TEAM" line) never count.
 */
const WATCH_POSITIONS: Record<PlayerCategory, string[]> = {
    passing: ['QB'],
    rushing: ['RB', 'QB'],
    receiving: ['WR', 'TE', 'RB'],
};

/**
 * A team's "player to watch" in a category, from the players at WATCH_POSITIONS who qualify
 * (PLAYER_STAT_MINIMUMS: the producer ranks only the rows that clear it, so a `TEPA_rank` is the
 * mark). The passer is the one with the most dropbacks (ties to total EPA): by total EPA alone a
 * 1-dropback backup with one long completion outranked the starter (Kent State's Da'Realyst Clark,
 * 2026: 1 db, +2.07 EPA). The rusher and receiver are the qualifiers' most valuable by total EPA.
 * When nobody at the position qualifies yet (Green Bay 2026: the lead back's 61 carries are short
 * of 62.5), it is the one with the most carries or targets -- volume, so a 4-carry cameo never wins.
 */
export function watchLeader<T extends { TEPA: number; position_group?: string | null }>(rows: T[], category: PlayerCategory): T | null {
    const n = (r: T, k: string) => Number((r as Record<string, unknown>)[k]) || 0;
    // a row without a position_group is never eligible: it is ESPN's TEAM line, or not a summary row
    const eligible = rows.filter((r) => WATCH_POSITIONS[category].includes(gamePercentileGroup(r.position_group) ?? ''));
    const qualified = eligible.filter((r) => numberOrNull((r as Record<string, unknown>).TEPA_rank) !== null);
    const pool = qualified.length > 0 ? qualified : eligible;
    const volume = category === 'passing' ? 'dropbacks' : qualified.length > 0 ? null : 'plays';
    return pool.toSorted((a, b) => (volume ? n(b, volume) - n(a, volume) : 0) || b.TEPA - a.TEPA)[0] ?? null;
}

/** The column the player leaderboard sorts on, and whether that column is a rank (sorted ascending). */
export interface PlayerBoardSort {
    sortBy: string;
    ranked: boolean;
    /** Data API filters the read adds: a `qualifiersOnly` metric keeps the producer's qualifiers (a TEPA_rank) */
    filters?: Record<string, string>;
}

/**
 * How the player leaderboard sorts a metric: a `counting` metric in the dropdown's own
 * config (SDV_PLAYER_METRIC_CATEGORIES, plus the consistency and box-score columns when on) by value,
 * a `qualifiersOnly` one by value over the qualifiers, the rest by rank (ranked = ascending).
 */
export function playerBoardSort(category: string, metric: string, consistency = false, box = false): PlayerBoardSort {
    const m = playerMetricsFor(category, consistency, box)?.[metric];
    if (m?.counting === true) return { sortBy: metric, ranked: false };
    if (m?.qualifiersOnly === true) return { sortBy: metric, ranked: false, filters: { TEPA_rank__isnull: 'false' } };
    return { sortBy: `${metric}_rank`, ranked: true };
}

/**
 * 'player-box-columns': the rows with the rates worked out here added (blank with no denominator) and the values a season
 * never recorded blanked, their rank and percentile with them.
 */
export function withBoxColumns<T extends object>(rows: T[], category: string, league: string, season?: number): T[] {
    const metrics = Object.entries(playerMetricsFor(category, false, true));
    return rows.map((row) => {
        const out = { ...row } as Record<string, unknown>;
        for (const [key, m] of metrics) {
            if (m.derived) {
                const [num, den] = m.derived.map((c) => numberOrNull(out[c]));
                out[key] = num !== null && den !== null && den > 0 ? num / den : null;
            } else if (playerColumnMissing(league, category, key, season ?? Number(out.season))) {
                out[key] = out[`${key}_rank`] = out[`${key}_pct`] = null;
            }
        }
        return out as T;
    });
}

/**
 * A roster height, which both leagues publish as INCHES, as the site writes one
 * ("6-3"). Anything that is not a number of inches reads as absent.
 */
export function formatHeight(v: unknown): string | null {
    const inches = numberOrNull(v);
    if (inches === null || inches <= 0) return null;
    return `${Math.floor(inches / 12)}-${Math.round(inches % 12)}`;
}

/**
 * The seasons, ascending, in which the producer published NO rank for any metric
 * on any of that season's rows -- which is how the payload says "did not qualify";
 * the rows themselves are real, only their ranks and percentiles are withheld. Per
 * season, not all-or-nothing: a career with one unqualified year says which one
 * (review on #267). A traded player's season qualifies if either team row does.
 */
export function unrankedSeasons(rows: Record<string, unknown>[]): number[] {
    const ranked = (r: Record<string, unknown>) => Object.keys(r)
        .some((k) => k.endsWith('_rank') && numberOrNull(r[k]) !== null);
    const seasons = [...new Set(rows.map((r) => Number(r.season)))];
    return seasons.filter((y) => !rows.some((r) => Number(r.season) === y && ranked(r))).sort((a, b) => a - b);
}

/** The name column each category's rows carry, as the leaderboards read it. */
export const PLAYER_NAME_FIELD: Record<PlayerCategory, string> = {
    passing: 'passer_player_name',
    rushing: 'rusher_player_name',
    receiving: 'receiver_player_name',
};

/**
 * `/splits` rows, in the order they are shown; `all` is the population the rest
 * partition. Only the two down-type splits carry a definition -- every other
 * label says what it is -- and it renders as an `<abbr title>`, which is how
 * the rest of the site offers hover copy.
 */
export const PLAYER_SPLITS: { key: string; label: string; title?: string }[] = [
    { key: 'standard_downs', label: 'Standard downs', title: '1st down, 2nd and short of 8, 3rd or 4th and short of 5' },
    { key: 'passing_downs', label: 'Passing downs', title: '2nd and 8 or more, 3rd or 4th and 5 or more' },
    { key: 'red_zone', label: 'Red zone' },
    { key: 'first_half', label: '1st half' },
    { key: 'second_half', label: '2nd half' },
    { key: 'overtime', label: 'Overtime' },
    { key: 'all', label: 'All plays' },
];

/** The two splits that partition `all` by down type, and the three that partition it by period. */
export const SPLIT_PARTITIONS: string[][] = [
    ['standard_downs', 'passing_downs'],
    ['first_half', 'second_half', 'overtime'],
];

/**
 * `/players/<id>` and `/nfl/players/<id>`, segment-exact. The bare `/players` and
 * `/nfl/players` are NOT player pages: they redirect to the season leaderboards,
 * which are public, so gating them 404'd a public URL (review on #267).
 */
export function isPlayerPath(pathname: string): boolean {
    const p = pathname === '/nfl' || pathname.startsWith('/nfl/') ? pathname.slice(4) || '/' : pathname;
    return /^\/players\/[^/]+/.test(p);
}

/** The all-time player boards' URLs, both leagues: the namespace the 'all-time-leaderboards' flag gates. */
export function isAllTimePath(pathname: string): boolean {
    const p = pathname === '/nfl' || pathname.startsWith('/nfl/') ? pathname.slice(4) || '/' : pathname;
    return /^\/all-time(\/|$)/.test(p);
}

export function playerPath(league: League | undefined, espnId: string | number, season?: number | null): string {
    const base = leaguePath(league, `/players/${espnId}`);
    return season ? `${base}?season=${season}` : base;
}

/**
 * An NFL gsis id (`00-0031381`) as the season leaderboard tables key on, versus
 * the ESPN athlete id the pages and the API are keyed on. The NFL leaderboard
 * rows carry the former, so `/nfl/players/00-0031381` resolves the crosswalk
 * once and redirects to the canonical ESPN-id URL.
 */
export const isGsisId = (id: string): boolean => /^\d{2}-\d{7}$/.test(id);

/** An ESPN athlete id: digits only. Anything else never reaches the API. */
export const isEspnAthleteId = (id: string): boolean => /^\d{1,12}$/.test(id);

/**
 * The ids a league's season tables carry, which are wider than the ids a player page takes. ESPN files a play it credits to
 * no player (a kneel-down, a spike) under "TEAM" with a negative id (`-7088`), and nflverse gives a player with no gsis id
 * an `XX` one (`XX-0000001`, the 1999 Browns). Both are real rows with real counts; neither gets a link or a headshot.
 */
export const isSeasonRowId = (id: unknown, league: League): boolean =>
    (league === 'nfl' ? /^(\d{2}|XX)-\d{7}$/ : /^-?\d{1,12}$/).test(String(id));

/** the first season the team page's leaders card shows ESPN headshots and player links; earlier seasons show the no-photo image */
export const LEADER_HEADSHOT_FIRST_SEASON = 2014;

/** a season team page's leader in one table: the row with the most plays, or null for an empty table */
export const topByPlays = <T extends { plays: number }>(rows: T[]): T | null =>
    rows.length === 0 ? null : rows.toSorted((a, b) => b.plays - a.plays)[0];

/**
 * The ESPN athlete ids of an NFL team page's leaders. The NFL season tables key on
 * nflverse gsis ids (`00-0033873`), which ESPN's headshot and player URLs answer with a
 * 404, so each distinct gsis id is resolved through the crosswalk (`resolve`). A gsis id
 * the crosswalk does not have maps to null; a read that failed is left out and sets
 * `failed`, so the caller keeps that render out of the cache. College ids are already
 * ESPN ids: no read.
 */
export async function leaderEspnIds(
    league: League,
    ids: Array<string | number | null | undefined>,
    resolve: (gsis: string) => Promise<string | null>,
): Promise<{ ids: Record<string, string | null>; failed: boolean }> {
    if (league !== 'nfl') return { ids: {}, failed: false };
    const gsis = [...new Set(ids.map((id) => (id == null ? '' : String(id))).filter(isGsisId))];
    const out: Record<string, string | null> = {};
    let failed = false;
    await Promise.all(gsis.map(async (g) => {
        try {
            out[g] = await resolve(g);
        } catch (e: any) {
            console.error(`ERROR while resolving gsis ${g} for a team leader: ${e}`);
            failed = true;
        }
    }));
    return { ids: out, failed };
}

/**
 * The id a leader card links and shows a headshot for: an NFL gsis id becomes its ESPN
 * athlete id (null when it did not resolve, so the card shows the no-photo image);
 * anything else is passed through unchanged.
 */
export function leaderAthleteId(
    id: string | number | null | undefined,
    league: League | undefined,
    resolved: Record<string, string | null>,
): string | number | null | undefined {
    const key = id == null ? '' : String(id);
    return league === 'nfl' && isGsisId(key) ? (resolved[key] ?? null) : id;
}

/**
 * The href a player's name gets, or null when it gets none -- ONE decision for
 * every surface that names a player (`components/player/PlayerLink.astro`, the
 * game page's usage box and its advanced box score). A public link into a gated
 * namespace is a link to the site's 404, so the flag is part of the decision;
 * so is the id shape, because an id the API cannot key on would 404 too.
 */
export function playerHref(
    id: string | number | null | undefined,
    locals: { league?: League; preview?: boolean } | undefined,
    season?: number | null,
): string | null {
    const key = id === null || id === undefined ? '' : String(id);
    const linkable = isEspnAthleteId(key) || (locals?.league === 'nfl' && isGsisId(key));
    if (!linkable || !isFeatureEnabled('player-pages', locals)) return null;
    return playerPath(locals?.league, key, season);
}

export interface PlayerGameRow {
    game_id?: string | null;
    season?: number;
    week?: number | null;
    season_type?: string | null;
    game_date?: string | null;
    team_id?: string | number | null;
    opponent_id?: string | number | null;
    opponent?: string | null;
    home_away?: string | null;
    team_score?: number | null;
    opponent_score?: number | null;
    result?: string | null;
    box?: Record<string, unknown>;
    plays?: number | null;
    epa?: number | null;
    successes?: number | null;
    [k: string]: unknown;
}

/**
 * The ESPN event id for a game-log row, or null when there is none.
 *
 * The CFB log already keys on it; the NFL log keys on nflverse game ids, which
 * the schedule crosswalk maps. Both the row's game link and the live badge
 * resolve the id here, so they can never disagree about which game a row is.
 */
export function espnGameId(row: PlayerGameRow, espnGameIds: Record<string, string> = {}): string | null {
    const id = row.game_id ? String(row.game_id) : null;
    if (!id) return null;
    return (/^\d+$/.test(id) ? id : espnGameIds[id]) ?? null;
}

export interface PlayerTotals {
    games: number;
    plays: number;
    epa: number;
    successes: number;
    epa_per_play: number | null;
    success_rate: number | null;
}

/** A summable reading of a producer column: absent counts as nothing to add. */
const n = (v: unknown): number => numberOrNull(v) ?? 0;

/**
 * The season summary tiles: the additive game-log columns, summed, with the two
 * rates recomputed from them. Equal to the `all` split by construction — the
 * API aggregates the same pbp population per game that it aggregates per season.
 */
export function totalGameLog(games: PlayerGameRow[]): PlayerTotals {
    const plays = games.reduce((t, g) => t + n(g.plays), 0);
    const epa = games.reduce((t, g) => t + n(g.epa), 0);
    const successes = games.reduce((t, g) => t + n(g.successes), 0);
    return {
        games: games.length,
        plays,
        epa,
        successes,
        epa_per_play: plays > 0 ? epa / plays : null,
        success_rate: plays > 0 ? successes / plays : null,
    };
}

export type SeasonRow = Record<string, unknown> & { category: string; season: number };

/** Columns that add across team-seasons; everything else is recomputed from them. */
const ADDITIVE = ['games', 'plays', 'dropbacks', 'sack_adj_yards', 'TEPA', 'yards', 'comp', 'att', 'targets'];

/**
 * A career (or multi-team-season) roll-up for one category: additive columns
 * summed, rate columns recomputed from the sums. `success` is a play-weighted
 * mean, not an average of averages. Returns null for fewer than two rows —
 * there is nothing to roll up, and a duplicate row is noise.
 */
export function rollUpSeasons(rows: SeasonRow[]): Record<string, number | string> | null {
    if (rows.length < 2) return null;
    const out: Record<string, number | string> = { category: rows[0].category };
    for (const k of ADDITIVE) {
        if (rows.some((r) => numberOrNull(r[k]) !== null)) out[k] = rows.reduce((t, r) => t + n(r[k]), 0);
    }
    const plays = n(out.plays);
    const games = n(out.games);
    // a CFB passer's EPA/play is per DROPBACK; every other category is per play
    const epaDenom = rows[0].category === 'passing' ? n(out.dropbacks) : plays;
    const rate = (num: number, den: number) => (den > 0 ? num / den : null);
    // a rate any rolled-up season leaves unpublished stays unset (the line prints "—"): the producer withholds the
    // receiving rates for seasons where ESPN names no receiver on most incompletions, and rebuilding one from that
    // season's counts would publish the rate it judged unsound (a null success would also count as 0)
    const set = (k: string, v: number | null) => { if (v !== null && rows.every((r) => numberOrNull(r[k]) !== null)) out[k] = v; };
    set('EPAplay', rate(n(out.TEPA), epaDenom));
    set('yardsdropback', rate(n(out.sack_adj_yards), n(out.dropbacks)));
    set('yardsplay', rate(n(out.yards), plays));
    set('yardsgame', rate(n(out.yards), games));
    set('playsgame', rate(plays, games));
    set('EPAgame', rate(n(out.TEPA), games));
    // a season's Cmp% counts interceptions as attempts; the college `att` leaves them out, so read its denominator back
    const attempts = (r: SeasonRow) => numberOrNull(r.comppct_n) ?? (n(r.comppct) > 0 ? Math.round(n(r.comp) / n(r.comppct)) : n(r.att));
    set('comppct', rate(n(out.comp), rows.reduce((t, r) => t + attempts(r), 0)));
    set('catchpct', rate(n(out.comp), n(out.targets)));
    // play-weighted, so a 3-game stint cannot drag a 14-game season to its own rate
    set('success', rate(rows.reduce((t, r) => t + n(r.success) * n(r.plays), 0), plays));
    return out;
}

/** The columns a category's line table shows: the leaderboards' own set, games first. */
export function categoryColumns(category: string): [string, string][] {
    const cols = SDV_PLAYER_METRIC_CATEGORIES[category];
    return cols ? [['games', 'G'], ...Object.entries(cols).map(([k, m]): [string, string] => [k, m.title])] : [];
}

/**
 * The 0-100 percentile beside a metric, when the producer computed one: `_pct`
 * among every qualifier, or with `withinPosition` the `_pos_pct` among his own
 * position group's qualifiers, falling back to `_pct` where there is none (CFB
 * before 2014, a player with no roster position).
 *
 * A player's own season line reads his position's (audit D3: CFB rushing pools
 * QBs with RBs, so 24 of the 27 qualifiers at EPA/rush >= 90th were QBs and the
 * best RB read 93.7 against 99.5 among RBs). A leaderboard reads `_pct`: its rows
 * are ranked across positions, and its shading follows the rank beside it.
 */
export function percentileOf(row: object, metric: string, withinPosition = false): number | null {
    // A typed season row need not have a string index signature. Only read
    // published percentile columns, treating their raw values as untrusted.
    const column = (key: string): unknown => Object.hasOwn(row, key) ? Reflect.get(row, key) : null;
    const v = (withinPosition ? numberOrNull(column(`${metric}_pos_pct`)) : null) ?? numberOrNull(column(`${metric}_pct`));
    return v === null ? null : Math.min(Math.max(v, 0), 100);
}

/**
 * One metric cell, formatted exactly as the season leaderboards format it
 * (`SDV_PLAYER_METRIC_FORMATTING_VALUES`: multiplier, power10, fixed) so the
 * same number reads identically on both surfaces. A value the producer did not
 * publish is `blank`: "—" on the player page, an empty cell on the boards.
 *
 * `group` ('football-count-grouping', the caller's per-request read): a whole count (a column formatted with no
 * decimals and no %: games, dropbacks, carries, catches, targets, yards) prints grouped by thousands, "4,191". Rates,
 * percentages and decimals are never grouped, and with `group` off the text is today's.
 */
export function formatPlayerMetric(category: string, key: string, value: unknown, blank = '—', group = false): string {
    const [multiplier, power10, fixed] = SDV_PLAYER_METRIC_FORMATTING_VALUES[category]?.[key] ?? [1, 2, 2];
    const percent = SDV_PLAYER_PERCENT_COLUMNS.includes(key);
    const text = formatStat(value, power10, fixed, multiplier, percent ? '%' : '');
    return (fixed === 0 && !percent ? groupCount(text, group) : text) || blank;
}

/**
 * The three stat-line phrases every surface that prints one uses: the player
 * page's game log (`PlayerGameLog`) and the game page's advanced box score
 * (`game/metrics/PlayerBoxScore`), which used to spell its own. One formatter,
 * so "12/19, 158 yds, 1 TD, 0 INT" reads the same on both. A caller with more
 * to say (xQBR, air yards, fumbles, the game's longest) appends its own tail.
 */
export function passingStatLine(v: { comp?: unknown; att?: unknown; yards?: unknown; tds?: unknown; ints?: unknown }): string {
    const q = (x: unknown) => numberOrNull(x) ?? 0;
    return `${q(v.comp)}/${q(v.att)}, ${q(v.yards)} yds, ${q(v.tds)} TD, ${q(v.ints)} INT`;
}

export function rushingStatLine(v: { carries?: unknown; yards?: unknown; tds?: unknown }): string {
    const q = (x: unknown) => numberOrNull(x) ?? 0;
    return `${q(v.carries)} car, ${q(v.yards)} yds, ${q(v.tds)} TD`;
}

/** `targets` present gives "5/8 tgt"; absent (CFB's box has none) gives "5 rec". */
export function receivingStatLine(v: { receptions?: unknown; targets?: unknown; yards?: unknown; tds?: unknown }): string {
    const q = (x: unknown) => numberOrNull(x) ?? 0;
    const tgt = numberOrNull(v.targets);
    const caught = tgt === null ? `${q(v.receptions)} rec` : `${q(v.receptions)}/${tgt} tgt`;
    return `${caught}, ${q(v.yards)} yds, ${q(v.tds)} TD`;
}

export function kickerStatLine(k: { fg_attempts: number, fg_made: number, fg_long: number | null,  fg_blocked?: number, fg_0_39_made?: number, fg_0_39_attempts?: number, fg_40_49_made?: number, fg_40_49_attempts?: number, fg_50_plus_made?: number, fg_50_plus_attempts?: number, xp_made: number, xp_attempts: number, kickoffs: number, kickoff_avg?: number | null, kickoff_return_avg_allowed?: number | null, kickoff_touchback_rate?: number | null, kickoff_returns_allowed?: number, kickoff_return_tds_allowed?: number }): string {
    let content: string[] = []
    const fgByRange = () => `${madeOf(k.fg_0_39_made, k.fg_0_39_attempts)} / ${madeOf(k.fg_40_49_made, k.fg_40_49_attempts)} / ${madeOf(k.fg_50_plus_made, k.fg_50_plus_attempts)}`;
    if (k.fg_attempts) {
        content = content.concat(`FG: ${madeOf(k.fg_made, k.fg_attempts)}${k.fg_0_39_attempts == null ? '' : ` <abbr title="Field goals by range: 0-39 / 40-49 / 50+.">(${fgByRange()})</abbr>`}${k.fg_long != null ? `, ${k.fg_long} LNG` : ''}${!!k.fg_blocked && k.fg_blocked > 0 ? `, ${k.fg_blocked} blocked` : ''}`)
    }
    if (k.xp_attempts) {
        content = content.concat(`XP: ${madeOf(k.xp_made, k.xp_attempts)}`)
    }

    if (k.kickoffs) {
        content = content.concat(`KO: ${k.kickoffs}, ${num(k.kickoff_avg, 1)} yds avg, ${pct(k.kickoff_touchback_rate, 0)} TB${!!k.kickoff_returns_allowed && k.kickoff_returns_allowed > 0 ? `, ${num(k.kickoff_return_avg_allowed, 1)} yds/return allowed` : ''}${!!k.kickoff_return_tds_allowed && k.kickoff_return_tds_allowed > 0 ? `, ${k.kickoff_return_tds_allowed} return TD allowed` : ''}`)   
    }
    return content.map((p: string) => `<span>${p}</span>`).join("\n");
}

export function punterStatLine(v: { punts: number, punt_avg: number | null, punt_net_avg: number | null, punt_long: number | null, punt_inside_20: number, punt_touchbacks: number, punt_fair_catches: number, punt_returns_allowed?: number, punt_return_avg_allowed?: number | null, punt_blocked?: number }): string {
    let baseBox = `${v.punts} punts, ${num(v.punt_avg, 1)} yds avg, ${num(v.punt_net_avg, 1)} <abbr title="Net punt = gross - return yards - 20 per touchback">net</abbr>`;
    if (v.punt_long) {
        baseBox += `, ${v.punt_long} LNG`
    }
    if (v.punt_inside_20) {
        baseBox += `, ${v.punt_inside_20} inside 20`
    }
    if (v.punt_touchbacks) {
        baseBox += `, ${v.punt_touchbacks} TB`
    }
    if (v.punt_fair_catches) {
        baseBox += `, ${v.punt_fair_catches} FC`
    }
    if (v.punt_returns_allowed) {
        baseBox += `, ${num(v.punt_return_avg_allowed, 1)} yds/return allowed`
    }
    if (v.punt_blocked) {
        baseBox += `, ${v.punt_blocked} blocked`
    }
    return baseBox
}

export function blockerStatLine(v: { punt_blocks: number, fg_blocks: number}): string {
    let content: string[] = []
    if (v.punt_blocks) {
        content = content.concat([`${v.punt_blocks} punt${v.punt_blocks > 1 ? 's' : ''} blocked`])
    }
    if (v.fg_blocks) {
        content = content.concat([`${v.fg_blocks} FG${v.fg_blocks > 1 ? 's' : ''} blocked`])
    }
    return content.join(", ");
}

export function returnerStatLine(r: { punt_returns: number, punt_return_yards: number, punt_return_avg: number | null, punt_return_long: number | null, punt_return_tds: number, kick_returns: number, kick_return_yards: number, kick_return_avg: number | null, kick_return_long: number | null, kick_return_tds: number  }): string {
    let content: string[] = []
    if (r.punt_returns) {
        content = content.concat([`PR: ${r.punt_returns} for ${r.punt_return_yards} yds (${num(r.punt_return_avg, 1)} yds avg${r.punt_return_long != null ? `, ${r.punt_return_long} LNG` : ''})${r.punt_return_tds > 0 ? `, ${r.punt_return_tds} TD` : ''}`])
    }
    if (r.kick_returns) {
        content = content.concat([`KR: ${r.kick_returns} for ${r.kick_return_yards} yds (${num(r.kick_return_avg, 1)} yds avg${r.kick_return_long != null ? `, ${r.kick_return_long} LNG` : ''})${r.kick_return_tds > 0 ? `, ${r.kick_return_tds} TD` : ''}`])
    }
    return content.join(", ");
}

/**
 * The game log's league percentiles rank a game among games like it: the same
 * position group, and at least this many plays (sdv-db `players/games/percentiles`
 * `position_group` + `min_plays`). Over every player-game of every position, 43% of
 * them 3 plays or fewer, a p90 QB game read as the 73rd (audit D1, 2026-10-08).
 *
 * Why 5, from CFB 2025's 22,330 player-games: it is the smallest floor that clears
 * the one- and two-play games that fill a ladder's ends (success rate exactly 1.0 is
 * 4.4% of QB, 4.4% of RB, 15.8% of WR and 28.4% of TE games with no floor; at 5 it is
 * 0.0 / 0.3 / 2.0 / 2.5%), while every cohort keeps a ladder: TE keeps 555 games
 * (8 leaves 106, 10 leaves 37 -- under the API's 30-game minimum early in a season).
 * NFL 2026 through week 5 still has 77 TE games at 5. A game under the floor is not
 * on the ladder, so it is not read against it either.
 */
export const GAME_PERCENTILE_MIN_PLAYS = 5;

/** Roster position -> the API's `position_group`; CFB rosters spell it out from 2025 on. */
const GAME_PERCENTILE_GROUPS: Record<string, string> = {
    QB: 'QB', QUARTERBACK: 'QB',
    RB: 'RB', 'RUNNING BACK': 'RB', FB: 'RB', FULLBACK: 'RB',
    WR: 'WR', 'WIDE RECEIVER': 'WR',
    TE: 'TE', 'TIGHT END': 'TE',
};

/**
 * The cohort a player's games are ranked in, or null for a position the API has
 * no cohort for -- those read the all-player ladder at the same play floor.
 */
export function gamePercentileGroup(position: unknown): string | null {
    return GAME_PERCENTILE_GROUPS[String(position ?? '').trim().toUpperCase()] ?? null;
}

/**
 * The cohort for the season being shown. sdv-db groups a season's games by that
 * season's roster, so the producer's per-season `position_group` on the season rows
 * wins; the identity's (latest) position is only the fallback for a season whose rows
 * carry none, so a converted player's old season is not read in his new group.
 */
export function seasonGamePercentileGroup(rows: SeasonRow[], season: number, position: unknown): string | null {
    const g = rows.find((r) => Number(r.season) === season && String(r.position_group ?? '').trim() !== '')?.position_group;
    return g !== undefined ? gamePercentileGroup(g) : gamePercentileGroup(position);
}

/** The population a game-log ladder is over: a position group (null = every player) and a play floor (0 = none). */
export interface GameLadderCohort { group: string | null; minPlays: number }

/** No ladder was read: every player, no floor. */
export const NO_COHORT: GameLadderCohort = { group: null, minPlays: 0 };

/**
 * The whole-number percentile of `value` in a 101-breakpoint distribution
 * (`players/games/percentiles`, sdv-db): index 0 is the 0th percentile and index
 * 100 the 100th, so the largest index at or below the value IS its percentile.
 * `null` when there is no value or no distribution to read it against.
 *
 * A value several breakpoints EQUAL reads the middle of that run (midrank), not
 * its top: success rate is exactly 1.0 in 13% of player-games, and the top of
 * that run printed every one of them as the 100th.
 */
export function percentileFromBreaks(breaks: number[] | undefined, value: unknown): number | null {
    const v = numberOrNull(value);
    if (v === null || !breaks || breaks.length === 0) return null;
    // index of the first breakpoint above v (upper) and the first at or above it (lower)
    const bound = (above: boolean) => {
        let lo = 0, hi = breaks.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (above ? breaks[mid] <= v : breaks[mid] < v) lo = mid + 1; else hi = mid;
        }
        return lo;
    };
    const top = bound(true) - 1;
    if (top < 0) return 0;
    const first = breaks[top] === v ? bound(false) : top;
    return Math.round((first + top) / 2);
}

/** The split metrics shaded and ranked (Situational Splits): the rate/value cells; plays is a count and gets neither. */
const SPLIT_SHADED_KEYS = ['epa_per_play', 'epa', 'success_rate'] as const;

/** Where a split's number sits in its league-season distribution, 0..100; null under the play floor or with no breaks. */
export function splitLeaguePct(row: SDVPlayerSplit | undefined, key: string, breaks: Record<string, Record<string, number[]>>, minPlays: number): number | null {
    return row && (numberOrNull(row.plays) ?? 0) >= minPlays
        ? percentileFromBreaks(breaks[row.split]?.[key], row[key as keyof SDVPlayerSplit])
        : null;
}

/**
 * The Situational Splits panel subtitle: what the printed percentiles rank against, naming the season (Akshay on #326:
 * the year, not "that season"; a panel subtitle like the other panels'). The cohort is per split (a position group's, or
 * every player's when that group had too few), so a mix is spelled out. null when no split shows a percentile.
 */
export function splitPercentileCaption(splits: SDVPlayerSplit[], breaks: Record<string, Record<string, number[]>>, cohorts: Record<string, string | null>, league: League, season: number | string, minPlays: number): string | null {
    const by = new Map(splits.map((s) => [s.split, s]));
    const shown = PLAYER_SPLITS.filter((s) => (numberOrNull(by.get(s.key)?.plays) ?? 0) > 0
        && SPLIT_SHADED_KEYS.some((key) => splitLeaguePct(by.get(s.key), key, breaks, minPlays) !== null));
    if (shown.length === 0) return null;
    const scope = `in the ${league === 'cfb' ? 'nation' : 'league'} in ${season}, min ${minPlays} plays in the split`;
    const of = (group: string | null) => `Percentile among every ${group ? `${group} ` : ''}player-season ${scope}`;
    const groups = [...new Set(shown.map((s) => cohorts[s.key] ?? null))];
    if (groups.length === 1) return `${of(groups[0])}.`;
    const grouped = groups.find((g) => g !== null) ?? null;
    const everyone = shown.filter((s) => (cohorts[s.key] ?? null) === null).map((s) => s.label);
    return `${of(grouped)}, except ${everyone.join(', ')}, which rank against every player-season.`;
}

/**
 * The game-log stat line, per league, because the two box shapes share nothing:
 * CFB's rows are ESPN's box (camelCase, string values), the NFL's are nflverse
 * weekly stats (snake_case, numeric). Both map onto the three phrases above.
 *
 * **Sacks are pass plays, so they are not carries.** ESPN's COLLEGE box follows the
 * NCAA scoring convention and books a sack as a rushing attempt with negative rushing
 * yards -- Kyle McCord's 2024 opener is "5 car, -1 yds" there against four real
 * carries for +8 -- and nothing else on the site counts it that way: sdv-py's rushing
 * box is `rush == True`, which a sack never is (review on #267). So the CFB line reads
 * the play-derived `rusher_carries` / `rusher_yards` / `rusher_tds` the Data API serves
 * beside the box (sdv-db), and only falls back to ESPN's own rushing columns for a row
 * that predates them. nflverse already counts the NFL's way, so the NFL line is the
 * box's.
 */
export function gameStatLine(row: Record<string, unknown> | undefined, league: League): string {
    const box = (row?.box ?? undefined) as Record<string, unknown> | undefined;
    if (!box) return '';
    const q = (k: string) => numberOrNull(box[k]);
    const parts: string[] = [];
    if (league === 'cfb') {
        // ESPN's box is strings, so count on the NUMBER: `"0"` and `"0/0"` are
        // truthy, and printed a phantom "0 car, 0 yds, 0 TD" line for anyone the
        // box listed with an empty category
        const comp = box['completions/passingAttempts'] ? String(box['completions/passingAttempts']) : null;
        const [c, a] = (comp ?? '/').split('/');
        if (comp && (q('passingAttempts') ?? Number(a ?? 0)) > 0) {
            parts.push(passingStatLine({ comp: c, att: a, yards: box.passingYards, tds: box.passingTouchdowns, ints: box.interceptions }));
        }
        const carries = numberOrNull(row?.rusher_carries);
        const rush = carries === null
            ? { carries: box.rushingAttempts, yards: box.rushingYards, tds: box.rushingTouchdowns }
            : { carries, yards: row?.rusher_yards, tds: row?.rusher_tds };
        if ((numberOrNull(rush.carries) ?? 0) > 0) parts.push(rushingStatLine(rush));
        if ((q('receptions') ?? 0) > 0) parts.push(receivingStatLine({ receptions: box.receptions, yards: box.receivingYards, tds: box.receivingTouchdowns }));
        return parts.join('; ');
    }
    if ((q('attempts') ?? 0) > 0) parts.push(passingStatLine({ comp: box.completions, att: box.attempts, yards: box.passing_yards, tds: box.passing_tds, ints: box.interceptions }));
    if ((q('carries') ?? 0) > 0) parts.push(rushingStatLine({ carries: box.carries, yards: box.rushing_yards, tds: box.rushing_tds }));
    if ((q('targets') ?? 0) > 0) parts.push(receivingStatLine({ receptions: box.receptions, targets: box.targets, yards: box.receiving_yards, tds: box.receiving_tds }));
    return parts.join('; ');
}

/**
 * 'leaderboards-v2' All Players: the rows listed under the qualifier divider. The read asks for rows with no rank on the
 * sorted metric (the producer ranks only qualifiers), the most used first; this keeps those with a value, in that order
 * (by the metric, a one-dropback 4.50 EPA/DB led the 2025 NFL list), and never invents a rank.
 */
export function unqualifiedRows<T extends Record<string, unknown>>(rows: readonly T[], metric: string): T[] {
    return rows.filter((r) => numberOrNull(r[`${metric}_rank`]) === null && numberOrNull(r[metric]) !== null);
}
