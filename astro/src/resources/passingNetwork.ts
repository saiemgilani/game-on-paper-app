/**
 * The reads behind /<league>/teams/networks ('bball-networks'): the team's played games (schedule), then their assisted baskets and blocks
 * (pbp, split by season, indexed by team and by game). The team's own plays are read by season and team. A block by the team sits on the
 * opponent's row, so those are read by game id. All strict but that last one: the Data API refuses a list filter until its next release,
 * and the page then leaves those blocks out and says so. The player links are a read of their own.
 */
import { BASKETBALL } from '../basketball/config';
import { PRO_LEAGUES, type BasketballLeague } from '../utils/league';
import type { LinkRow } from '../utils/passingNetwork';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveSeasonPlayerRows } from './nbaShots';
import { retrieveRowsFrom } from './sdv';

const TTL = 6 * 60 * 60;
/** The Data API takes 100 values in a list filter. */
const GAMES_A_READ = 100;
/** About 30 assisted baskets and 12 blocks a game, both teams. */
const PLAY_LIMIT = 10_000;
const COLUMNS = 'game_id,season_type,team_id,type_text,score_value,shooter_player_id,shooter_player_name';

/** `made` is false when the blocks by the team could not be read: `blocks` then holds only the team's own shots blocked. */
export async function retrieveLinks(league: BasketballLeague, season: number, espnId: number): Promise<{ assists: LinkRow[]; blocks: LinkRow[]; made: boolean }> {
    const source = BASKETBALL[league].gamesSource, own = { season: String(season), team_id: String(espnId) };
    const played = (side: 'home_id' | 'away_id') => retrieveRowsFrom<{ game_id: number | string; status_type_completed: boolean | string | null }>(source, 'schedule',
        { season: String(season), [side]: String(espnId), select: 'game_id,status_type_completed', order: 'game_id', limit: '200' }, TTL, true, NBA_READ_TIMEOUT_MS);
    const ids = [...new Set((await Promise.all([played('home_id'), played('away_id')])).flat().filter((r) => String(r.status_type_completed) === 'true').map((r) => String(r.game_id)))].sort();
    if (!ids.length) return { assists: [], blocks: [], made: true };
    const read = async (kind: 'assist' | 'block', filter: Record<string, string>) => {
        const rows = await retrieveRowsFrom<LinkRow>(source, 'pbp', { ...filter, [`${kind}_player_id__isnull`]: 'false', select: `${COLUMNS},${kind}_player_id,${kind}_player_name`, limit: String(PLAY_LIMIT) }, TTL, true, NBA_READ_TIMEOUT_MS);
        if (rows.length >= PLAY_LIMIT) throw new Error(`${league} pbp ${kind}s of team ${espnId} filled the ${PLAY_LIMIT}-row limit`);
        return rows;
    };
    const byGame = Promise.all(Array.from({ length: Math.ceil(ids.length / GAMES_A_READ) }, (_, i) => read('block', { game_id__in: ids.slice(i * GAMES_A_READ, (i + 1) * GAMES_A_READ).join(',') })))
        .then((r) => r.flat().filter((b) => Number(b.team_id) !== espnId), (e) => (console.error(`ERROR while loading the ${league} ${season} blocks by team ${espnId}: ${e}`), null));
    const [assists, blocked, made] = await Promise.all([read('assist', own), read('block', own), byGame]);
    const done = new Set(ids), finished = (rows: LinkRow[]) => rows.filter((r) => done.has(String(r.game_id)));
    return { assists: finished(assists), blocks: [...finished(blocked), ...(made ?? [])], made: made !== null };
}

/** ESPN athlete id -> the id of the player's page, for the players who have one that season. */
export async function retrievePlayerPages(league: BasketballLeague, season: number): Promise<Map<string, string>> {
    const pro = PRO_LEAGUES.includes(league), column = `${league}_player_id`;
    const [players, pairs] = await Promise.all([
        retrieveSeasonPlayerRows(season, league),
        pro ? retrieveRowsFrom<Record<string, number | string | null>>(BASKETBALL[league].gamesSource, 'player_crosswalk', { season: String(season), select: `espn_athlete_id,${column}`, limit: '2000' }, TTL, true, NBA_READ_TIMEOUT_MS) : [],
    ]);
    const pages = new Set(players.map((r) => String(r.person_id)));
    if (!pro) return new Map([...pages].map((id) => [id, id]));
    return new Map(pairs.filter((r) => r.espn_athlete_id != null && pages.has(String(r[column]))).map((r) => [String(r.espn_athlete_id), String(r[column])]));
}
