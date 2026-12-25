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
    return travelGames(locations, schedule, zones);
}
