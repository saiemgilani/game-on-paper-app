/** The Data API reads behind college football's daily games ('cfb-daily-games', ACC-2026-0542). All strict: a failed one fails the page. */
import { FIRST_SEASON, YARD_STATS, yardsFloor, type GameRow, type PlayerRow, type RankRow } from '../utils/cfbDailyGames';
import { readSeason } from './playerScores';

/** Finished seasons don't change; a table answering with no rows is being loaded, so that answer is kept a minute. */
const ttl = (body: { data: unknown[] }) => (body.data.length ? 24 * 60 * 60 : 60);
const read = <T>(table: string, season: number | null, select: string, more: Record<string, string>): Promise<T[]> => readSeason<T>(table, season, select, more, 20_000, ttl);
const SINCE = { season__gte: String(FIRST_SEASON) };
/** Every committee ranking there is, 25 teams each. */
export const retrieveAllRankings = (): Promise<RankRow[]> => read<RankRow>('poll_analytics', null, 'season,season_type,week,team_id,rank', { poll: 'cfp', ...SINCE });
/** A season's regular-season games with an FBS team in them. */
export const retrieveRegularGames = (season: number): Promise<GameRow[]> =>
    read<GameRow>('schedule', season, 'season,week,completed,home_id,home_points,away_id,away_points', { fbs_participant: 'true', season_type_id: '2' });
export interface TeamSeasonRow { season: number; team_id: number | string; pos_team: string; conference: string | null }
/** Every FBS team's name and conference, season by season. */
export const retrieveTeamSeasons = (): Promise<TeamSeasonRow[]> => read<TeamSeasonRow>('team_summaries', null, 'season,team_id,pos_team,conference', SINCE);
/** Every player season with enough yards in one of the three stats, once each. */
export async function retrieveBigSeasons(): Promise<PlayerRow[]> {
    const lists = await Promise.all(YARD_STATS.map((stat) => read<PlayerRow>('player_seasons_wide', null,
        'season,player_id,player_name,team_id,games,pass_yards,pass_td,rush_yards,rush_td,rec_yards,rec_td', { ...SINCE, [`${stat}__gte`]: String(yardsFloor(stat)) })));
    return [...new Map(lists.flat().map((r) => [`${r.season} ${r.player_id}`, r])).values()];
}
