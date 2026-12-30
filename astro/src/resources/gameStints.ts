/**
 * BB-G38 ('bball-shot-filters'): the ON/OFF shot filter's reads, sdv-db's game_stints (BB-D32) in the league's season
 * schema, mapped to ESPN athlete ids so the filter names the same players as the page's box. The pros' stints are keyed
 * by stats.nba.com / stats.wnba.com ids: the game through the games schema's schedule_crosswalk (retrieveProGameId, the
 * Impact box's own read) and the players through its player_crosswalk. College stints are keyed by the stats.ncaa.org
 * contest and player ids: the contest from ncaa_player_box (the Impact box's own query, so one cache entry) and the
 * players through ncaa_player_crosswalk (BB-D37). Every read is season-filtered and capped, and strict: an outage is never
 * shown as a game with no stints.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveCollegeBox, retrieveGamePlayerImpact, retrieveProGameId } from './impactBox';
import { BASKETBALL } from '../basketball/config';
import { PRO_LEAGUES, leagueSource, type BasketballLeague } from '../utils/league';

/** The tables are rebuilt once a day (16:00 UTC season products): the season pages' window. */
const TTL = 6 * 60 * 60;
/** A game's stints: ~100 rows (about 20 players a side, a handful each); the cap keeps a bad filter from paging. */
const STINT_LIMIT = '600';
/** One team-season's crosswalk: a roster, plus a row per team for a mid-season mover. */
const ROSTER_LIMIT = '60';

/** One stretch on the floor: the period and its clock (seconds left in the period) at the check-in and the check-out. */
export type Stint = [period: number, clockIn: number, clockOut: number];
/** Each mapped player's stints, keyed by the ESPN athlete id (as a string). A player the crosswalk cannot map is left out. */
export type GameStints = Record<string, Stint[]>;

/** One stint row as read: its clock and, for BB-G36's shift chart, the producer's points and possessions while on. */
interface StintRow {
    player_id: number | string; period: number; clock_in: number; clock_out: number
    seconds: number | null; poss: number | null; opp_poss: number | null; pts: number | null; opp_pts: number | null; plus_minus: number | null
}
// one select for both readers (these shot filters and BB-G36's shift chart): the two panels share one cache entry
const STINT_SELECT = 'player_id,period,clock_in,clock_out,seconds,poss,opp_poss,pts,opp_pts,plus_minus';
/** A stint row mapped to its player's ESPN athlete id and side (the crosswalk read that mapped him). */
export interface MappedStint extends StintRow { espn: string; side: 'home' | 'away' }

/** The reads for one ESPN game (`homeId` / `awayId` are the ESPN team ids); {} when the game or its stints are not built. */
export async function retrieveGameStints(league: BasketballLeague, season: number, espnGameId: string, homeId: number, awayId: number): Promise<GameStints> {
    const out: GameStints = {};
    for (const r of await retrieveGameStintRows(league, season, espnGameId, homeId, awayId)) (out[r.espn] ??= []).push([Number(r.period), Number(r.clock_in), Number(r.clock_out)]);
    return out;
}

/** The same reads, each mapped row whole in the producer's order; [] when the game or its stints are not built. */
async function retrieveGameStintRows(league: BasketballLeague, season: number, espnGameId: string, homeId: number, awayId: number): Promise<MappedStint[]> {
    return (await readStints(league, season, espnGameId, homeId, awayId, false)).stints;
}

/**
 * BB-G36's shift chart: the mapped stints and each mapped player's minutes (ESPN athlete id -> minutes) from the producer's
 * per-player game line, game_player_impact, by the Impact box's own query (one cache entry). The chart's MIN reads these
 * minutes; it never sums the stints (#455 Q6). Empty when the game or its stints are not built.
 */
export interface ShiftReads { stints: MappedStint[]; minutes: Record<string, number | null> }
export function retrieveShiftReads(league: BasketballLeague, season: number, espnGameId: string, homeId: number, awayId: number): Promise<ShiftReads> {
    return readStints(league, season, espnGameId, homeId, awayId, true);
}

const seasonRead = (season: number) => <T>(source: Parameters<typeof retrieveRowsFrom>[0], table: string, q: Record<string, string>) =>
    retrieveRowsFrom<T>(source, table, { season: String(season), ...q }, TTL, true, NBA_READ_TIMEOUT_MS);

/** The game id the producer's per-game tables use (the pros' stats game id, college's stats.ncaa.org contest id); null when the ESPN game is not mapped. */
export async function retrieveProducerGameId(league: BasketballLeague, season: number, espnGameId: string): Promise<string | null> {
    if (PRO_LEAGUES.includes(league)) return retrieveProGameId(league, season, espnGameId);
    const box = await retrieveCollegeBox(league, season, espnGameId);
    return box[0]?.contest_id ? String(box[0].contest_id) : null;
}

// Keep team-season mappings separate for rows with a known side. A traded player may appear in both.
export async function retrieveEspnRosters(league: BasketballLeague, season: number, homeId: number, awayId: number,
    scope: 'team' | 'game' = 'team') {
    const pro = PRO_LEAGUES.includes(league);
    // the crosswalk's producer-id column: nba_player_id / wnba_player_id, ncaa_player_id in college
    const idCol = pro ? `${league}_player_id` : 'ncaa_player_id';
    const roster = (teamId: number) => seasonRead(season)<Record<string, string | number | null>>(BASKETBALL[league].gamesSource, pro ? 'player_crosswalk' : 'ncaa_player_crosswalk',
        { espn_team_id: String(teamId), select: `${idCol},espn_athlete_id`, limit: ROSTER_LIMIT });
    const [home, away] = await Promise.all([roster(homeId), roster(awayId)]);
    if ([home, away].some(rows => rows.length >= Number(ROSTER_LIMIT))) {
        throw new Error('A capped roster cannot establish unique player links');
    }
    // A crossed roster link can put another player's clock on a profile.
    // Require agreement in both directions, independent of feed order.
    const index = (rows: typeof home, opponent: typeof away) => {
        const byPlayer = new Map<string, string | null>();
        const byAthlete = new Map<string, string | null>();
        for (const row of rows) {
            if (row[idCol] == null || row.espn_athlete_id == null) continue;
            const player = String(row[idCol]).trim(), athlete = String(row.espn_athlete_id).trim();
            if (!player || !athlete) continue;
            byPlayer.set(player, byPlayer.has(player) && byPlayer.get(player) !== athlete ? null : athlete);
            byAthlete.set(athlete, byAthlete.has(athlete) && byAthlete.get(athlete) !== player ? null : player);
        }
        // A traded player can appear on both season rosters. Stints
        // have no team column, so neither ID may identify an opponent.
        // Check raw rows, including links the other index will discard.
        if (scope === 'game') {
            for (const row of opponent) {
                if (row[idCol] != null) byPlayer.delete(String(row[idCol]).trim());
                if (row.espn_athlete_id != null) byAthlete.delete(String(row.espn_athlete_id).trim());
            }
        }
        const links = new Map<string, string>();
        for (const [player, athlete] of byPlayer) {
            if (athlete !== null && byAthlete.get(athlete) === player) links.set(player, athlete);
        }
        return links;
    };
    return { home: index(home, away), away: index(away, home) };
}

/** Stints lack a team ID in STINT_SELECT. Require unique links across both rosters. */
export async function retrieveEspnPlayers(league: BasketballLeague, season: number, homeId: number, awayId: number) {
    const rosters = await retrieveEspnRosters(league, season, homeId, awayId, 'game');
    const players = new Map<string, { espn: string; side: 'home' | 'away' }>();
    for (const side of ['home', 'away'] as const) {
        for (const [id, espn] of rosters[side]) players.set(id, { espn, side });
    }
    return players;
}

async function readStints(league: BasketballLeague, season: number, espnGameId: string, homeId: number, awayId: number, withMinutes: boolean): Promise<ShiftReads> {
    const gameId = await retrieveProducerGameId(league, season, espnGameId);
    if (!gameId) return { stints: [], minutes: {} };
    const [stints, espn, impact] = await Promise.all([
        seasonRead(season)<StintRow>(leagueSource(league), 'game_stints', { game_id: gameId, select: STINT_SELECT, limit: STINT_LIMIT }),
        retrieveEspnPlayers(league, season, homeId, awayId),
        withMinutes ? retrieveGamePlayerImpact(league, season, gameId) : [],
    ]);
    const minutes: ShiftReads['minutes'] = {};
    for (const r of impact) { const m = espn.get(String(r.player_id).trim()); if (m) minutes[m.espn] = r.minutes; }
    return { stints: stints.flatMap((r) => { const m = espn.get(String(r.player_id).trim()); return m ? [{ ...r, ...m }] : []; }), minutes };
}
