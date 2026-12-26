/**
 * A final's player box by period and by garbage time (ACC-2026-0227, behind 'bball-box-splits'): sdv-db's
 * `game_player_box_splits` in the league's season schema, one row per player and split. The producer keys games and
 * players as `game_stints` does, so the game and the players are mapped by the same reads (resources/gameStints.ts); a
 * college player the crosswalk cannot map keeps the name stats.ncaa.org's box has for him. Season-filtered, capped and
 * strict: an outage is never shown as a game with no splits.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveCollegeBox, titleCase } from './impactBox';
import { retrieveEspnPlayers, retrieveProducerGameId } from './gameStints';
import type { BoxSplitRow } from '../utils/boxSplits';
import { PRO_LEAGUES, leagueSource, type BasketballLeague } from '../utils/league';

/** The tables are rebuilt once a day: the season pages' window. */
const TTL = 6 * 60 * 60;
/** Two garbage rows and one per period for each player: ~150 a game, ~350 for two deep benches and four overtimes. */
const SPLIT_LIMIT = 600;
const SELECT = 'team_id,player_id,family,split,period,seconds,points,fgm,fga,fg3m,fg3a,ftm,fta,reb,ast,stl,blk,tov,pf';

/** The game's split rows, each with its player's ESPN athlete id or, unmapped, the producer's name; [] when the game or its splits are not built. */
export async function retrieveBoxSplits(league: BasketballLeague, season: number, espnGameId: string, homeId: number, awayId: number): Promise<BoxSplitRow[]> {
    const gameId = await retrieveProducerGameId(league, season, espnGameId);
    if (!gameId) return [];
    const [rows, espn, names] = await Promise.all([
        retrieveRowsFrom<Omit<BoxSplitRow, 'espn' | 'side' | 'name'>>(leagueSource(league), 'game_player_box_splits',
            { season: String(season), game_id: gameId, family__ne: 'all', select: SELECT, limit: String(SPLIT_LIMIT) }, TTL, true, NBA_READ_TIMEOUT_MS),
        retrieveEspnPlayers(league, season, homeId, awayId),
        // the read that found the contest, so no second request
        PRO_LEAGUES.includes(league) ? [] : retrieveCollegeBox(league, season, espnGameId),
    ]);
    if (rows.length >= SPLIT_LIMIT) throw new Error(`game_player_box_splits: ${rows.length} rows, at the ${SPLIT_LIMIT} cap`);
    // a team's side: college's team ids are ESPN's; a pro team's is its mapped players'
    const side = new Map<string, 'home' | 'away'>([[String(homeId), 'home'], [String(awayId), 'away']]);
    for (const r of rows) { const m = espn.get(String(r.player_id)); if (m) side.set(String(r.team_id), m.side); }
    const named = new Map(names.filter((r) => r.player_id).map((r) => [String(r.player_id), r.clean_name || titleCase(String(r.player ?? ''))]));
    return rows.flatMap((r) => {
        const s = side.get(String(r.team_id));
        return s ? [{ ...r, side: s, espn: espn.get(String(r.player_id))?.espn ?? null, name: named.get(String(r.player_id)) || null }] : [];
    });
}
