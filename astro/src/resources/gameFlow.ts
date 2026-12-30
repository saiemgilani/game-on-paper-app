/**
 * The Data API read behind BB-G28 (behind 'bball-game-flow'): sdv-db's game_flow (one row per team and game, every
 * season type for the pros), BB-D27, sdv-db #197, in the league's season schema. The season board (team_season_flow) is
 * the leaderboards' Teams board's Game flow group (BB-G8). As the Impact box (resources/impactBox.ts): the pro tables are keyed by
 * stats.nba.com / stats.wnba.com ids, so an ESPN game is mapped through schedule_crosswalk; the college tables by the
 * stats.ncaa.org contest id with ESPN team ids, so ncaa_player_box (by the ESPN game id) gives the contest. Every
 * number is the producer's (sdv-py `_common.game_flow`); the page reads and formats. Reads are strict: an outage is
 * never shown as a game with no flow.
 */
import { retrieveRowsFrom } from './sdv';
import type { Row, TableCheck } from './sdv/response';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveProGame } from './impactBox';
import { PRO_LEAGUES, leagueSource, type BasketballLeague } from '../utils/league';

/** The tables are rebuilt once a day (the 16:00 UTC season products): the season pages' window. */
const TTL = 6 * 60 * 60;

/** One team's flow in one game (sdv-py nba_game_flow's columns). */
export interface GameFlowRow {
    game_id: string;
    team_id: number;
    opp_team_id: number | null;
    is_home: boolean;
    pts: number | null;
    opp_pts: number | null;
    game_seconds: number | null;
    lead_sec: number | null;
    trail_sec: number | null;
    tied_sec: number | null;
    lead_pct: number | null;
    lead_changes: number | null;
    times_tied: number | null;
    largest_lead: number | null;
    largest_deficit: number | null;
    comeback: number | null;
    max_run: number | null;
    runs_10: number | null;
    opp_runs_10: number | null;
    longest_drought_sec: number | null;
    avg_margin: number | null;
    avg_wp: number | null;
    def_poss: number | null;
    stops: number | null;
    kills: number | null;
    double_kills: number | null;
}
const GAME_SELECT = 'game_id,team_id,opp_team_id,is_home,pts,opp_pts,game_seconds,lead_sec,trail_sec,tied_sec,lead_pct,lead_changes,times_tied,largest_lead,largest_deficit,comeback,max_run,runs_10,opp_runs_10,longest_drought_sec,avg_margin,avg_wp,def_poss,stops,kills,double_kills';

export interface GameFlowReads {
    /** the producer's game id; null when the game is not mapped */
    gameId: string | null;
    home: GameFlowRow | null;
    away: GameFlowRow | null;
}
/** No producer rows for the game (not mapped, or not built yet). */
export const EMPTY_FLOW: GameFlowReads = { gameId: null, home: null, away: null };

const counts = ['pts', 'opp_pts', 'lead_changes', 'times_tied', 'largest_lead', 'largest_deficit', 'runs_10', 'opp_runs_10', 'def_poss', 'stops'];
const nonnegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

const sameTime = (a: number, b: number) => Math.abs(a - b) < 0.000001;

function validFlow(row: Row): boolean {
    if (counts.some(key => row[key] != null && (!nonnegative(row[key]) || !Number.isSafeInteger(row[key])))) return false;
    for (const share of [row.avg_wp, row.lead_pct]) {
        if (share != null && (!nonnegative(share) || share > 1)) return false;
    }
    const { game_seconds: total, lead_sec: lead, trail_sec: trail, tied_sec: tied, stops, def_poss: possessions } = row;
    if (nonnegative(stops) && nonnegative(possessions) && stops > possessions) return false;
    if (total != null && (!nonnegative(total) || total === 0)) return false;
    for (const seconds of [lead, trail, tied, row.longest_drought_sec]) {
        if (seconds != null && (!nonnegative(seconds) || (nonnegative(total) && seconds > total))) return false;
    }
    // WNBA feeds include fractional seconds. Allow floating-point addition noise.
    return !nonnegative(total) || !nonnegative(lead) || !nonnegative(trail) || !nonnegative(tied)
        || sameTime(lead + trail + tied, total);
}

// A missing measure is not a second vote. Compare only values present on both sides.
function mirrors(a: Row, b: Row): boolean {
    const opposite = (key: string, other = key) => a[key] == null || b[other] == null || a[key] === b[other];
    const clocksAgree = (one: unknown, other: unknown) =>
        one == null || other == null || (nonnegative(one) && nonnegative(other) && sameTime(one, other));
    return clocksAgree(a.lead_sec, b.trail_sec) && clocksAgree(a.tied_sec, b.tied_sec)
        && opposite('pts', 'opp_pts') && opposite('runs_10', 'opp_runs_10')
        && opposite('largest_lead', 'largest_deficit') && opposite('lead_changes')
        && opposite('times_tied') && opposite('game_seconds');
}

// Team IDs are the crosswalk's in the pros and ESPN's in college. A
// non-D1 opponent may have no mapped row. Never fill it with the wrong side.
function flowCheck(gameId: string, teams: { home: number; away: number }, college: boolean): TableCheck {
    return ({ data, count, next }) => {
        if (next != null || (count != null && count !== data.length) || data.length > 2) return false;
        const sides = new Set<boolean>();
        for (const row of data) {
            if (!validFlow(row)) return false;
            const home = row.is_home;
            if (row.game_id !== gameId || typeof home !== 'boolean' || sides.has(home)) return false;
            sides.add(home);
            const team = home ? teams.home : teams.away;
            const opponent = home ? teams.away : teams.home;
            if (team === opponent || row.team_id !== team) return false;
            if (row.opp_team_id !== opponent && !(college && data.length === 1 && row.opp_team_id === null)) return false;
        }
        return data.length < 2 || (mirrors(data[0], data[1]) && mirrors(data[1], data[0]));
    };
}

/**
 * One ESPN game's two rows, strict: the id mapping, then one read of at most two rows. `homeId` / `awayId` are the ESPN
 * team ids (college keys its rows by them; the pros by the crosswalk's stats ids).
 */
export async function retrieveGameFlow(league: BasketballLeague, season: number, espnGameId: string, homeId: number, awayId: number): Promise<GameFlowReads> {
    const s = String(season);
    const src = leagueSource(league);
    let gameId: string;
    let teams: { home: number; away: number };
    const pro = PRO_LEAGUES.includes(league);
    if (pro) {
        const x = await retrieveProGame(league, season, espnGameId);
        if (!x) return EMPTY_FLOW;
        ({ gameId, teams } = x);
    } else {
        const [box] = await retrieveRowsFrom<{ contest_id: string | null }>(src, 'ncaa_player_box', { season: s, espn_game_id: espnGameId, select: 'contest_id', limit: '1' }, TTL, true, NBA_READ_TIMEOUT_MS);
        if (!box?.contest_id) return EMPTY_FLOW;
        gameId = String(box.contest_id);
        teams = { home: homeId, away: awayId };
    }
    const rows = await retrieveRowsFrom<GameFlowRow>(src, 'game_flow', { season: s, game_id: gameId, select: GAME_SELECT, limit: '2' }, TTL, true, NBA_READ_TIMEOUT_MS,
        flowCheck(gameId, teams, !pro));
    // a non-D1 opponent has no ESPN-keyed row: that side stays null
    const of = (id: number) => rows.find((r) => Number(r.team_id) === id) ?? null;
    return { gameId, home: of(teams.home), away: of(teams.away) };
}
