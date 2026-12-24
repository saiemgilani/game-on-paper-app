/**
 * The Data API reads behind the play-style chips (BB-G17, behind 'bball-play-styles'): sdv-db's play-style tables (BB-D20,
 * sdv-db #200), written by sdv-py's nba_player_play_styles / nba_team_play_styles / mbb_play_styles (#1112) and
 * wnba_play_styles (#1651).
 * - NBA players: `nba_stats.player_play_styles`, keyed by the stats.nba.com person id (the page's id): an offensive
 *   archetype (2015-16 on) and a defensive one (2017-18 on).
 * - NBA teams: `nba_stats.team_play_styles`, defense only. sdv-py publishes no team offense archetype: its clusters did not
 *   beat a no-structure null on the holdout seasons.
 * - College players: `mbb.player_play_styles` / `wbb.player_play_styles`, keyed by ESPN's athlete id (the page's id), one
 *   box-based archetype per team the player played for (2024-25 on).
 * - WNBA players (NM-0406, also behind 'wnba-play-styles'): `wnba.player_play_styles` (the ESPN-keyed game schema,
 *   BASKETBALL.wnba.gamesSource), one box-based archetype per player-season (2006 on), keyed by ESPN's athlete id with the
 *   stats.wnba.com person id (the page's id) beside it as `wnba_player_id`, which the read filters on. A player with no
 *   crosswalk match has a null id and so no chip.
 * Every label, runner-up and margin is the producer's. Reads are strict and bounded by the game page's read timeout, so an
 * outage or a stall is the chips' "unavailable" line, never a player with no style.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { leagueSource, type BasketballLeague } from '../utils/league';
import type { AdvancedRow, MatchupRow } from '../utils/playerRoles';
import type { ZoneRow } from '../utils/similarPlayers';
import { BASKETBALL } from '../basketball/config';

/** The season products move once a day: the season pages' window. */
const TTL = 6 * 60 * 60;
/** One row per NBA player-season or team-season, one per team in college; the cap keeps a bad filter from paging. */
const LIMIT = '5';

/** The leagues with player play styles (the WNBA's also needs 'wnba-play-styles'). */
export const PLAYER_PLAY_STYLE_LEAGUES: readonly BasketballLeague[] = ['nba', 'wnba', 'mbb', 'wbb'];

/** One producer row, as read: the chips pick their columns by prefix (utils/playStyles.ts). */
export type PlayStyleRow = Record<string, unknown>;

const STYLE = (p: string) => [`${p}archetype`, `${p}second_archetype`, `${p}margin`];
const NBA_PLAYER_SELECT = [...STYLE('off_'), ...STYLE('def_')].join(',');
const COLLEGE_PLAYER_SELECT = ['min', ...STYLE('')].join(',');
const NBA_TEAM_SELECT = STYLE('def_').join(',');

// the WNBA's table is ESPN-keyed, so it lives in the game schema, not wnba_stats
const source = (league: BasketballLeague) => (league === 'wnba' ? BASKETBALL.wnba.gamesSource : leagueSource(league));
const read = (league: BasketballLeague, table: string, query: Record<string, string>) =>
    retrieveRowsFrom<PlayStyleRow>(source(league), table, { ...query, limit: LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS);

/** The player's season rows: one for the pros, one per team in college. Call only for PLAYER_PLAY_STYLE_LEAGUES. */
export function retrievePlayerPlayStyle(league: BasketballLeague, season: number, personId: number): Promise<PlayStyleRow[]> {
    const select = league === 'nba' ? NBA_PLAYER_SELECT : COLLEGE_PLAYER_SELECT;
    // the WNBA table's player_id is ESPN's; the page's stats.wnba.com id is its wnba_player_id
    const id = league === 'wnba' ? 'wnba_player_id' : 'player_id';
    return read(league, 'player_play_styles', { season: String(season), [id]: String(personId), select });
}

/** An NBA team-season's defensive row, keyed by the stats.nba.com team id (the page's id). */
export function retrieveTeamPlayStyle(season: number, teamId: number): Promise<PlayStyleRow[]> {
    return read('nba', 'team_play_styles', { season: String(season), team_id: String(teamId), select: NBA_TEAM_SELECT });
}

/** One row a season (one a team in college): well past any career. */
const CAREER_LIMIT = '60';
/** A league-season of players: under 700 in the NBA, one zone row a team. */
const SEASON_LIMIT = '1500';
const strict = <T>(source: ReturnType<typeof leagueSource>, table: string, query: Record<string, string>) => retrieveRowsFrom<T>(source, table, query, TTL, true, NBA_READ_TIMEOUT_MS);

/** Every season's play-style row for one player ('bball-player-roles', ACC-2026-0502). */
export function retrievePlayStyleHistory(league: BasketballLeague, personId: number): Promise<PlayStyleRow[]> {
    return strict<PlayStyleRow>(source(league), 'player_play_styles', { [league === 'wnba' ? 'wnba_player_id' : 'player_id']: String(personId),
        select: `season,${league === 'nba' ? NBA_PLAYER_SELECT : COLLEGE_PLAYER_SELECT}`, limit: CAREER_LIMIT });
}

/** The season's regular-season advanced line of every NBA or WNBA player. */
const retrieveAdvancedSeason = (league: BasketballLeague, season: number) => strict<AdvancedRow>(leagueSource(league), 'player_stats_advanced',
    { season: String(season), season_type: 'Regular Season', select: 'player_id,player_name,gp,min,usg_pct,ast_pct,oreb_pct,dreb_pct,tm_tov_pct', limit: SEASON_LIMIT });

/** Every NBA player's archetypes that season ('bball-lineup-builder', ACC-2026-0513). */
export const retrieveSeasonStyles = (season: number) => strict<PlayStyleRow>(leagueSource('nba'), 'player_play_styles', { season: String(season), select: 'player_id,off_archetype,def_archetype', limit: SEASON_LIMIT });

/** Who one NBA player guarded in the regular season (2017-18 on), with every player's role and usage to sort them by ('bball-player-roles', ACC-2026-0503). */
export const MATCHUPS_FROM = 2018;
export async function retrieveGuarded(season: number, personId: number): Promise<{ matchups: MatchupRow[]; styles: PlayStyleRow[]; advanced: AdvancedRow[] }> {
    const nba = leagueSource('nba');
    const [matchups, styles, advanced] = await Promise.all([
        strict<MatchupRow>(nba, 'matchups', { season: String(season), def_player_id: String(personId), season_type: 'regular-season', per_mode: 'totals',
            select: 'off_player_id,off_player_name,partial_poss,player_pts,matchup_fgm,matchup_fga', limit: SEASON_LIMIT }),
        strict<PlayStyleRow>(nba, 'player_play_styles', { season: String(season), select: 'player_id,off_archetype', limit: SEASON_LIMIT }),
        retrieveAdvancedSeason('nba', season),
    ]);
    return { matchups, styles, advanced };
}

/** The season's players behind the similar-player lists ('bball-similar-players', ACC-2026-0464). */
export async function retrieveSimilarPool(league: BasketballLeague, season: number): Promise<{ advanced: AdvancedRow[]; zones: ZoneRow[] }> {
    const [advanced, zones] = await Promise.all([
        retrieveAdvancedSeason(league, season),
        strict<ZoneRow>(leagueSource(league), 'player_shot_zones', { season: String(season), select: 'player_id,fga,rim_fga,mid_fga,corner_3_fga,above_break_3_fga', limit: SEASON_LIMIT }),
    ]);
    return { advanced, zones };
}
