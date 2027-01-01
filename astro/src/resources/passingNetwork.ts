/**
 * The reads behind /<league>/teams/networks ('bball-networks'): the team's played games (schedule), then their assisted baskets and blocks
 * (pbp). pbp is indexed by game, so the plays are read by game id, never by season. All strict; the player links are a read of their own.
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

export async function retrieveLinks(league: BasketballLeague, season: number, espnId: number): Promise<{ assists: LinkRow[]; blocks: LinkRow[] }> {
    const source = BASKETBALL[league].gamesSource;
    const played = (side: 'home_id' | 'away_id') => retrieveRowsFrom<{ game_id: number | string; status_type_completed: boolean | string | null }>(source, 'schedule',
        { season: String(season), [side]: String(espnId), select: 'game_id,status_type_completed', order: 'game_id', limit: '200' }, TTL, true, NBA_READ_TIMEOUT_MS);
    const ids = [...new Set((await Promise.all([played('home_id'), played('away_id')])).flat().filter((r) => String(r.status_type_completed) === 'true').map((r) => String(r.game_id)))].sort();
    const read = async (kind: 'assist' | 'block', extra: Record<string, string>) => (await Promise.all(Array.from({ length: Math.ceil(ids.length / GAMES_A_READ) }, async (_, i) => {
        const rows = await retrieveRowsFrom<LinkRow>(source, 'pbp', { game_id__in: ids.slice(i * GAMES_A_READ, (i + 1) * GAMES_A_READ).join(','), [`${kind}_player_id__isnull`]: 'false', ...extra,
            select: `${COLUMNS},${kind}_player_id,${kind}_player_name`, limit: String(PLAY_LIMIT) }, TTL, true, NBA_READ_TIMEOUT_MS);
        if (rows.length >= PLAY_LIMIT) throw new Error(`${league} pbp ${kind}s of team ${espnId} filled the ${PLAY_LIMIT}-row limit`);
        return rows;
    }))).flat();
    const [assists, blocks] = await Promise.all([read('assist', { team_id: String(espnId) }), read('block', {})]);
    return { assists, blocks };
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
