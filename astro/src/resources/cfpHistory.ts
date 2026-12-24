/** The playoffs after the ones kept in the repository (utils/cfpHistory.ts), from cfb.schedule's postseason rows. */
import { CFP_LAST_KEPT, type CfpScheduleRow } from '../utils/cfpHistory';
import { leagueSource } from '../utils/league';
import { withDeadline } from './footballBestGames';
import { retrieveRowsFrom } from './sdv';

/** The table follows the nightly load; its stamp is in the cache key. */
const TTL = 6 * 60 * 60;
/** A season has about 90 postseason rows, every division's. */
const LIMIT = 5000;
const COLUMNS = 'game_id,season,start_date,completed,home_id,home_team,home_conference,home_points,home_rank,away_id,away_team,away_conference,away_points,away_rank,notes';

/** Strict and timed: half an answer would be a wrong bracket. */
export async function retrieveLaterPlayoffs(): Promise<CfpScheduleRow[]> {
    const rows = await withDeadline(retrieveRowsFrom<CfpScheduleRow>(leagueSource('cfb'), 'schedule', {
        season__gte: String(CFP_LAST_KEPT + 1), season_type_id: '3', select: COLUMNS, order: 'start_date', limit: String(LIMIT),
    }, TTL, true, 8000), 10_000, 'the later playoffs');
    if (rows.length >= LIMIT) throw new Error(`cfb.schedule reached the ${LIMIT}-row limit: the read is truncated`);
    return rows;
}
