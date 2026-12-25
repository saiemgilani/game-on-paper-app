/**
 * The Data API reads behind the basketball leaderboards (BB-G8, behind 'bball-leaderboards-v2'). One board, one season,
 * one capped read (plus the lineup board's names):
 * - Impact: `player_impact` in the games schema (`nba` / `wnba`, the regular season), or `ncaa_rapm` (`mbb` / `wbb`); the NBA's
 *   Season vs Current view adds the games schema's `current_impact` rows at the season's latest `as_of` (BB-D39), joined
 *   to the season rows by player id;
 * - Teams: `team_season_rates` (split `all`; BB-D3), `team_strength` (BB-D19) or `team_season_flow` (BB-D27) in the
 *   league's season schema;
 * - Lineups: `lineup_seasons` (BB-D4) for one unit size, named from the season's shot_season_players (the pros' stats ids)
 *   or ncaa_rapm (college's stats.ncaa.org ids).
 * Every value, `_rank` and `_pct` is the producer's (rule B6); the board reads, orders and formats. Reads are strict, so
 * an outage is never shown as an empty board.
 */
import { boardChecks } from './sdv/rowChecks';
import { retrieveRows, retrieveRowsFrom } from './sdv';
import { retrieveSeasonPlayerRows } from './nbaShots';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import { leagueSource, PRO_LEAGUES, type BasketballLeague } from '../utils/league';
import { boardSpec, impactViewsFor, srcFor, BASES, ncaaName, type Board, type BoardSpec, type ImpactView, type TeamGroup, type UnitSize } from '../utils/leaderboards';

/** The season products are rebuilt once a day: the season pages' window. */
const TTL = 6 * 60 * 60;

/** Most rows a board reads. A college season has ~4,000 rated players and ~365 teams; the impact and lineup reads keep the most-used. */
export const BOARD_CAP = 500;
/** A class board's read (ACC-2026-0118): the whole pool over the board's floor, so a class's leaders are never a cut of the
 *  most-used 500 (a college season has ~4,000 players over the impact floor and ~1,900 over the POE floor). */
export const CLASS_CAP = 10_000;
const TEAM_CAP = '400';
/** A college season's ncaa_rapm rows over the lineup floor (4,048 in 2025-26 at 100): the lineup board's names. */
const NAME_CAP = '6000';

/** The impact read's floor, in offensive possessions: below it a player is never listed, even with "all players". */
export const IMPACT_FLOOR: Record<BasketballLeague, number> = { nba: 250, wnba: 100, mbb: 100, wbb: 100 };
/**
 * The lineup read's floor, in offensive possessions: about half the board's qualifier (LINEUP_QUALIFIED_POSS, 400
 * offensive plus defensive possessions in the NBA, 200 in the WNBA and college), so "all units" adds the near-misses.
 */
export const LINEUP_FLOOR: Record<BasketballLeague, number> = { nba: 150, wnba: 75, mbb: 75, wbb: 75 };
/** BB-G27's POE read floor, in field-goal attempts: a third of the board's qualifier (POE_QUALIFIED_FGA). */
export const POE_FLOOR: Record<BasketballLeague, number> = { nba: 100, wnba: 50, mbb: 40, wbb: 40 };

/** Producer columns with no `_rank` / `_pct`: counts and samples. Every other column a board shows is ranked by the producer. */
const UNRANKED = new Set(['games', 'gp', 'min', 'off_poss', 'def_poss', 'poss', 'pts', 'opp_pts', 'wins', 'minutes', 'plus_minus', 'runs_10', 'opp_runs_10', 'kills', 'double_kills']);

/** The read's `select`: the board's columns on every basis, their producer rank and percentile, the identity columns and what marks a qualifier. */
export function selectFor(spec: BoardSpec, identity: readonly string[], ranked: boolean): string {
    const srcs = spec.cols.flatMap((c) => BASES.map((b) => srcFor(c, b))).filter((s): s is string => s != null);
    const rankCols = ranked ? srcs.filter((s) => !UNRANKED.has(s)).flatMap((s) => [`${s}_rank`, `${s}_pct`]) : [];
    return [...new Set([...identity, ...srcs, ...rankCols, ...(spec.qualifiedBy ? [spec.qualifiedBy] : []), ...(spec.gate ? [spec.gate.col] : [])])].join(',');
}

export type BoardRow = Record<string, unknown>;
export interface BoardReads {
    rows: BoardRow[];
    /** lineups: player id -> name; empty for the other boards */
    names: Map<string, string>;
    /** Season vs Current: the current_impact rows' date; null when the season has none yet */
    asOf?: string | null;
    /** Season vs Current: a current_impact read failed or timed out, so the season rows stand alone (not cached) */
    currentFailed?: true;
}

const TEAM_TABLE: Record<TeamGroup, string> = { ratings: 'team_season_rates', factors: 'team_season_rates', strength: 'team_strength', flow: 'team_season_flow' };
const LINEUP_IDENTITY = ['team_id', 'lineup_id', 'n_players', 'player_1', 'player_2', 'player_3', 'player_4', 'player_5'] as const;
const PRO_IMPACT_IDENTITY = ['player_id', 'player_name', 'team_id', 'team_abbreviation', 'teams'] as const;
const COLLEGE_IMPACT_IDENTITY = ['player_id', 'player', 'team'] as const;
export const VALUE_IDENTITY = ['player_id', 'player_name', 'team_id', 'teams'] as const;
/** player_war ranks VORP and WAR only (sdv-py attach_ranks), so the read asks for those four and no other `_rank` / `_pct`. */
const VALUE_RANKS = ['vorp_rank', 'vorp_pct', 'war_rank', 'war_pct'] as const;
export const POE_IDENTITY = ['person_id', 'team_id', 'team_tricode'] as const;

/** Current impact's columns, copied onto the season row: the trio, and any `_rank` / `_pct` the producer ships for them. */
const CURRENT_COL = /^(o_|d_)?current_impact(_rank|_pct)?$/;

/**
 * Season vs Current (#463 Q18): the season rows (the Impact board's own read, the reml_rapm trio selected) and the
 * season's latest current_impact rows, read as #463's player page reads them (games schema, season-filtered, latest
 * `as_of`; current_impact is unselected, so a rank the producer adds arrives with it). Nothing is computed: current
 * impact's columns are copied onto the season row with the same player id (both bigint; compared as numbers), and a
 * player without a current row shows dashes.
 * ponytail: inline until #463 merges; then its resources/currentImpact.ts owns the current_impact read.
 */
async function retrieveSeasonVsCurrent(league: BasketballLeague, s: string, q: Record<string, string>): Promise<BoardReads> {
    const games = BASKETBALL[league].gamesSource;
    const select = [...PRO_IMPACT_IDENTITY, 'gp', 'off_poss', 'def_poss', 'o_reml_rapm', 'd_reml_rapm', 'reml_rapm'].join(',');
    // a failed or stalled current read leaves the season rows without current columns, not an unavailable board
    let currentFailed = false;
    const currentRows = <T>(cq: Record<string, string>) => retrieveRowsFrom<T>(games, 'current_impact', cq, TTL, true, NBA_READ_TIMEOUT_MS, cq.as_of ? boardChecks.current(cq.as_of) : boardChecks.latest).catch((e): T[] => {
        currentFailed = true;
        console.error(`ERROR while reading ${league} current_impact for ${s}: ${e}`);
        return [];
    });
    const [rows, latest] = await Promise.all([
        retrieveRowsFrom<BoardRow>(games, 'player_impact', { ...q, season_type: 'Regular Season', select }, TTL, true, NBA_READ_TIMEOUT_MS, boardChecks.players),
        currentRows<{ as_of: string }>({ season: s, select: 'as_of', order: '-as_of', limit: '1' }),
    ]);
    const asOf = latest[0]?.as_of ?? null;
    const current = asOf ? await currentRows<BoardRow>({ season: s, as_of: asOf, order: '-off_poss', limit: String(BOARD_CAP) }) : [];
    const byId = new Map(current.map((r) => [Number(r.player_id), r]));
    const joined = rows.map((r) => ({ ...r, ...Object.fromEntries(Object.entries(byId.get(Number(r.player_id)) ?? {}).filter(([k]) => CURRENT_COL.test(k))) }));
    return { rows: joined, names: new Map(), asOf, ...(currentFailed ? { currentFailed: true as const } : {}) };
}

/**
 * ACC-2026-0389 ('bball-leaderboards-conference'): the college Impact board's rows carry a stats.ncaa.org player id and a
 * team name, no ESPN team id, so a conference filter maps each player to his ESPN team through the season's
 * ncaa_player_crosswalk (BB-D37). Strict: a failed read is the board's "unavailable" line. A player with two pairs (a
 * mid-season transfer) keeps both teams, so his season row shows under either team's conference, whatever the read's order.
 */
export async function retrieveNcaaPlayerTeams(league: BasketballLeague, season: number): Promise<Map<string, number[]>> {
    const pairs = await retrieveRowsFrom<{ ncaa_player_id: unknown; espn_team_id: unknown }>(leagueSource(league), 'ncaa_player_crosswalk',
        { season: String(season), select: 'ncaa_player_id,espn_team_id', limit: String(CLASS_CAP) }, TTL, true, NBA_READ_TIMEOUT_MS);
    // 2019-2026 peaks at 5,791 pairs a league-season: a full page may have dropped some
    if (pairs.length >= CLASS_CAP) throw new Error(`${league} ${season} ncaa_player_crosswalk filled its ${CLASS_CAP}-row limit`);
    const teamsOf = new Map<string, number[]>();
    for (const p of pairs) {
        if (p.ncaa_player_id == null || p.espn_team_id == null || !Number.isSafeInteger(Number(p.espn_team_id))) continue;
        const id = String(p.ncaa_player_id);
        const team = Number(p.espn_team_id);
        const teams = teamsOf.get(id) ?? [];
        if (!teams.includes(team)) teams.push(team);
        teamsOf.set(id, teams);
    }
    return teamsOf;
}

export async function retrieveBoard(league: BasketballLeague, season: number, board: Board, group: TeamGroup, unit: UnitSize, impact: ImpactView = 'measures', cap = BOARD_CAP): Promise<BoardReads> {
    const s = String(season);
    const spec = boardSpec(board, league, group, impact);
    if (board === 'value') {
        // the season schema's player_war (sdv-db #202): the regular season for the pros; strict, so a 404 before its
        // backfill is the board's "unavailable" line, never an empty board
        const select = `${selectFor(spec, VALUE_IDENTITY, false)},${VALUE_RANKS.join(',')}`;
        const rows = await retrieveRowsFrom<BoardRow>(leagueSource(league), 'player_war', { season: s, poss__gte: String(IMPACT_FLOOR[league]), order: '-poss', select, limit: String(cap) }, TTL, true, NBA_READ_TIMEOUT_MS, boardChecks.players);
        return { rows, names: new Map() };
    }
    if (board === 'poe') {
        // shot_quality_season's player rows (one per player and team), named from the season players: the same person id
        // (stats.nba.com's for the pros, ESPN's in college) the player pages use
        const [rows, names] = await Promise.all([
            retrieveRowsFrom<BoardRow>(leagueSource(league), 'shot_quality_season', { season: s, level: 'player', attempts__gte: String(POE_FLOOR[league]), order: '-attempts', select: selectFor(spec, POE_IDENTITY, false), limit: String(cap) }, TTL, true, NBA_READ_TIMEOUT_MS, boardChecks.shots),
            retrieveSeasonPlayerRows(season, league).then((ps) => ps.map((p) => [String(p.person_id), p.player_name] as const)),
        ]);
        return { rows, names: new Map(names) };
    }
    const pro = PRO_LEAGUES.includes(league);
    if (board === 'impact') {
        const q = { season: s, off_poss__gte: String(IMPACT_FLOOR[league]), order: '-off_poss', limit: String(cap) };
        // parseControls already offered the view only where it shows (the WNBA's behind 'wnba-current-impact')
        if (impact === 'current' && impactViewsFor(league, true).includes('current')) return retrieveSeasonVsCurrent(league, s, q);
        const rows = pro
            ? await retrieveRowsFrom<BoardRow>(BASKETBALL[league].gamesSource, 'player_impact', { ...q, season_type: 'Regular Season', select: selectFor(spec, PRO_IMPACT_IDENTITY, true) }, TTL, true, undefined, boardChecks.players)
            : await retrieveRows<BoardRow>(league, 'ncaa_rapm', { ...q, estimand: 'league', select: selectFor(spec, COLLEGE_IMPACT_IDENTITY, false) }, TTL, true, boardChecks.players);
        return { rows, names: new Map() };
    }
    if (board === 'teams') {
        const split: Record<string, string> = TEAM_TABLE[group] === 'team_season_rates' ? { split: 'all' } : {};
        const rows = await retrieveRows<BoardRow>(league, TEAM_TABLE[group], { season: s, ...split, select: selectFor(spec, ['team_id'], true), limit: TEAM_CAP }, TTL, true, boardChecks.teams);
        return { rows, names: new Map() };
    }
    const floor = String(LINEUP_FLOOR[league]);
    const [rows, names] = await Promise.all([
        retrieveRows<BoardRow>(league, 'lineup_seasons', { season: s, n_players: String(unit), poss__gte: floor, order: '-poss', select: selectFor(spec, LINEUP_IDENTITY, true), limit: String(cap) }, TTL, true, boardChecks.lineups(unit)),
        pro
            ? retrieveSeasonPlayerRows(season, league).then((ps) => ps.map((p) => [String(p.person_id), p.player_name] as const))
            // a player in a listed unit has at least the floor's possessions himself
            : retrieveRows<{ player_id: string; player: string | null }>(league, 'ncaa_rapm', { season: s, estimand: 'league', off_poss__gte: floor, select: 'player_id,player', limit: NAME_CAP }, TTL, true, boardChecks.players)
                .then((ps) => ps.filter((p) => p.player).map((p) => [String(p.player_id), ncaaName(p.player!)] as const)),
    ]);
    return { rows, names: new Map(names) };
}
