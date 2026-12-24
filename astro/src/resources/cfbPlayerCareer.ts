/** The reads behind a college player's career panel ('cfb-player-careers'): his usage rows and his NFL draft line. */
import { CAREER_USAGE_COLUMNS, DRAFT_COLUMNS, type CareerRows, type CareerUsageRow, type DraftRow } from '../utils/cfbPlayerCareer';
import { leagueSource } from '../utils/league';
import { retrieveRowsFrom } from './sdv';

const DAY = 24 * 60 * 60;

/** Throws on a failed read. A failed draft read fails the panel too: without it "went undrafted" and "unknown" look alike. */
export async function retrieveCfbPlayerCareer(espnId: string): Promise<CareerRows> {
    const [usage, draft] = await Promise.all([
        // a career is a handful of rows: the limit is a bound, not a page
        retrieveRowsFrom<CareerUsageRow>(leagueSource('cfb'), 'usage_players', { player_id: espnId, select: CAREER_USAGE_COLUMNS.join(','), limit: '40' }, DAY / 4, true, 8000),
        retrieveRowsFrom<DraftRow>(leagueSource('nfl'), 'players', { espn_id: espnId, select: DRAFT_COLUMNS.join(','), limit: '1' }, DAY, true, 8000),
    ]);
    return { usage, draft: draft[0] ?? null };
}
