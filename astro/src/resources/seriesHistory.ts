/** Every finished game between two teams, by ESPN team id, from the league's `schedule` table (2002 on): one read for each team at home. Strict. */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import type { BasketballLeague } from '../utils/league';
import type { MeetingRow } from '../utils/seriesHistory';

const TTL = 6 * 60 * 60;
/** Two teams have met at one's home at most 80 or so times since 2002. */
const LIMIT = '500';
const SELECT = 'game_id,season,season_type,game_date,home_id,away_id,home_score,away_score,neutral_site,notes_headline';

export async function retrieveMeetings(league: BasketballLeague, a: number, b: number): Promise<MeetingRow[]> {
    const at = (home: number, away: number) => retrieveRowsFrom<MeetingRow>(BASKETBALL[league].gamesSource, 'schedule',
        { home_id: String(home), away_id: String(away), status_type_completed: 'true', select: SELECT, limit: LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS);
    return (await Promise.all([at(a, b), at(b, a)])).flat();
}
