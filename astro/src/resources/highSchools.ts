/** The Data API read behind the high school page ('cfb-high-schools'): one season's NCAA rosters, every Division I team. */
import type { NcaaRosterRow } from '../utils/highSchools';
import { LEAGUES, type SdvSource } from '../utils/league';
import { withDeadline } from './footballBestGames';
import { retrieveRowsFrom } from './sdv';

/** stats.ncaa.org's own rosters sit beside the league's schema, not in it. */
export const NCAA_FOOTBALL: SdvSource = { apiBase: LEAGUES.cfb.sdvApiBase.replace(/cfb$/, 'ncaa_mfb'), schema: 'ncaa_mfb', namespace: 'ncaa-mfb' };
/** The API's own ceiling. A season is about 30,000 rows. */
const LIMIT = 50_000;

export async function retrieveNcaaRosters(season: number): Promise<NcaaRosterRow[]> {
    const rows = await withDeadline(retrieveRowsFrom<NcaaRosterRow>(NCAA_FOOTBALL, 'rosters', { season: String(season), select: 'team_name,player_name,player_class,position,hometown,high_school', limit: String(LIMIT) }, 24 * 60 * 60, true, 15_000), 17_000, `the ${season} NCAA rosters read`);
    if (rows.length >= LIMIT) throw new Error(`the ${season} NCAA rosters reached the ${LIMIT}-row limit: the read is truncated`);
    return rows;
}
