/** The Data API reads behind the travel board (/travel, 'cfb-travel'): where each game of a season was, the schedule and the teams' time zones. */
import { LOCATION_COLUMNS, TRAVEL_SCHEDULE_COLUMNS, travelGames, type LocationRow, type TeamZoneRow, type TravelGame, type TravelScheduleRow } from '../utils/travel';
import { readSeason } from './playerScores';

/** Empty for a season without a schedule yet. */
export async function retrieveTravel(season: number): Promise<TravelGame[]> {
    const [locations, schedule, zones] = await Promise.all([
        readSeason<LocationRow>('game_locations', season, LOCATION_COLUMNS),
        readSeason<TravelScheduleRow>('schedule', season, TRAVEL_SCHEDULE_COLUMNS, { fbs_participant: 'true' }),
        readSeason<TeamZoneRow>('team_info', null, 'team_id,timezone'),
    ]);
    if (schedule.length && !locations.length) throw new Error(`no game locations for ${season}`);
    if (!zones.length) throw new Error('the team list answered without rows');
    // The board includes scheduled trips. A missing team-game understates
    // the season even if kickoff hasn't happened or the scores are unknown.
    const ids = new Set(schedule.map(game => String(game.game_id)));
    if (ids.size !== schedule.length) throw new Error(`duplicate travel game in ${season}`);
    const games = travelGames(locations, schedule, zones);
    const covered = new Set(games.map(g => `${g.id}:${g.team}`));
    for (const game of schedule) {
        for (const side of ['home', 'away'] as const) {
            if (game[`${side}_division`] === 'fbs' && !covered.has(`${game.game_id}:${game[`${side}_id`]}`)) {
                throw new Error(`missing travel row for a scheduled game in ${season}`);
            }
        }
    }
    return games;
}
