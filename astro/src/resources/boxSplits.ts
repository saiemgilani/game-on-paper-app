/**
 * A final's player box by period and by garbage time (ACC-2026-0227, behind 'bball-box-splits'): sdv-db's
 * `game_player_box_splits` in the league's season schema, one row per player and split. The producer keys games and
 * players as `game_stints` does, so the game and the players are mapped by the same reads (resources/gameStints.ts); a
 * college player the crosswalk cannot map keeps the name stats.ncaa.org's box has for him. Season-filtered, capped and
 * strict: an outage is never shown as a game with no splits.
 */
import type { TableCheck } from './sdv/response';
import { regulationFor } from '../basketball/config';
import { PUBLICATION_RETRY_SECONDS } from './sdv/publication';
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveCollegeBox, retrieveProGame, titleCase, validBoxTeams } from './impactBox';
import { retrieveEspnRosters } from './gameStints';
import { splitCoverage, type BoxSplitRow } from '../utils/boxSplits';
import { PRO_LEAGUES, leagueSource, type BasketballLeague } from '../utils/league';

/** The tables are rebuilt once a day: the season pages' window. */
const TTL = 6 * 60 * 60;
/** Two garbage rows and one per period for each player: ~150 a game, ~350 for two deep benches and four overtimes. */
const SPLIT_LIMIT = 600;
const SELECT = 'season,game_id,team_id,player_id,family,split,period,seconds,points,fgm,fga,fg3m,fg3a,ftm,fta,reb,ast,stl,blk,tov,pf';

const id = (value: unknown, padded = false) => typeof value === 'number'
    ? Number.isSafeInteger(value) && value > 0
    : typeof value === 'string' && (padded ? /^0*[1-9]\d*$/ : /^[1-9]\d*$/).test(value);

// Reject a wrong partition or a repeated player split before it reaches
// the six-hour cache. A genuinely empty game still uses the short retry.
export function splitCheck(season: number, gameId: string): TableCheck {
    return ({ data, count, next }) => {
        if (next !== null || count !== data.length || data.length >= SPLIT_LIMIT) return false;
        const seen = new Set<string>();
        for (const row of data) {
            if (row.season !== season || !id(row.game_id, true) || String(row.game_id) !== gameId
                || !id(row.team_id) || !id(row.player_id)
                || typeof row.seconds !== 'number' || !Number.isFinite(row.seconds) || row.seconds < 0) return false;
            if (row.family === 'period') {
                if (!Number.isSafeInteger(row.period) || Number(row.period) < 1 || row.split !== 'p' + row.period) return false;
            } else if (row.family !== 'garbage' || row.period !== null
                || (row.split !== 'garbage_time' && row.split !== 'not_garbage_time')) return false;
            const key = [row.team_id, row.player_id, row.split].join('/');
            if (seen.has(key)) return false;
            seen.add(key);
        }
        return true;
    };
}

/** The game's split rows, each with its player's ESPN athlete id or, unmapped, the producer's name; [] when the game or its splits are not built. */
export async function retrieveBoxSplits(league: BasketballLeague, season: number, espnGameId: string, homeId: number, awayId: number, requiredPeriods = regulationFor(league, season).periods): Promise<BoxSplitRow[]> {
    const pro = PRO_LEAGUES.includes(league);
    const game = pro ? await retrieveProGame(league, season, espnGameId) : null;
    const names = pro ? [] : await retrieveCollegeBox(league, season, espnGameId);
    const gameId = game?.gameId ?? names[0]?.contest_id;
    if (!gameId) return [];
    // A player can appear on both season rosters after a trade. The game's
    // team crosswalk owns the side, never the last mapped player on a team.
    const { home, away } = game?.teams ?? { home: homeId, away: awayId };
    if (!validBoxTeams(home, away))
        throw new Error('Invalid team mapping for box splits');
    const side = new Map<string, 'home' | 'away'>([[String(home), 'home'], [String(away), 'away']]);
    const [rows, espn] = await Promise.all([
        retrieveRowsFrom<Omit<BoxSplitRow, 'espn' | 'side' | 'name'>>(leagueSource(league), 'game_player_box_splits',
            { season: String(season), game_id: String(gameId), family__ne: 'all', select: SELECT, limit: String(SPLIT_LIMIT) },
            // A stale crosswalk can leave two teams in every period, but the wrong pair.
            ({ data }) => data.some(r => !side.has(String(r.team_id))) || splitCoverage(data, requiredPeriods).pending
                ? PUBLICATION_RETRY_SECONDS : TTL,
            true, NBA_READ_TIMEOUT_MS, splitCheck(season, String(gameId))),
        retrieveEspnRosters(league, season, homeId, awayId),
    ]);
    if (rows.length >= SPLIT_LIMIT) throw new Error(`game_player_box_splits: ${rows.length} rows, at the ${SPLIT_LIMIT} cap`);
    const named = new Map(names.filter((r) => r.player_id).map((r) => [String(r.player_id), r.clean_name || titleCase(String(r.player ?? ''))]));
    return rows.map((r) => {
        const s = side.get(String(r.team_id));
        if (!s) throw new Error('Unexpected team in box splits');
        const id = String(r.player_id);
        return { ...r, side: s, espn: espn[s].get(id) ?? null, name: named.get(id) || null };
    });
}
