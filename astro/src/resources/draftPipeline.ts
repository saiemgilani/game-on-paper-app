/** The Data API reads behind the draft pages ('cfb-draft-pipeline'): the NFL's player list, the schools, and the rosters of the season before a draft. */
import { leagueSource } from '../utils/league';
import { DRAFT_FIRST_YEAR, DRAFT_HOME_FIRST_YEAR, type DraftHomeRow, type DraftRow, type DraftSchoolRow } from '../utils/draftPipeline';
import { withDeadline } from './footballBestGames';
import { readSeason } from './playerScores';
import { retrieveRowsFrom } from './sdv';

const LIMIT = 20_000, DAY = 24 * 60 * 60;
const PICK = 'display_name,position,position_group,espn_id,college_name,draft_year,draft_round,draft_pick,draft_team';

/** Every pick since 2008 (about 4,900): one URL, whatever the page's filters. */
export async function retrieveDraftPicks(): Promise<DraftRow[]> {
    const rows = await withDeadline(retrieveRowsFrom<DraftRow>(leagueSource('nfl'), 'players', { draft_year__gte: String(DRAFT_FIRST_YEAR), select: PICK, limit: String(LIMIT) }, DAY, true, 12_000), 14_000, 'the draft list read');
    // the API cuts a read at `limit` without saying so
    if (!rows.length || rows.length >= LIMIT) throw new Error(`the draft list answered with ${rows.length} rows`);
    return rows;
}
/** Every school's name and level. */
export async function retrieveDraftSchools(): Promise<DraftSchoolRow[]> {
    const schools = await readSeason<DraftSchoolRow>('team_info', null, 'team_id,school,classification');
    if (!schools.length) throw new Error('the school list answered without rows');
    return schools;
}
export async function retrieveDraft(): Promise<{ rows: DraftRow[]; schools: DraftSchoolRow[] }> {
    const [rows, schools] = await Promise.all([retrieveDraftPicks(), retrieveDraftSchools()]);
    return { rows, schools };
}

const HOME = 'athlete_id,birth_place_city,birth_place_state,birth_place_country';
/** Every Division I roster of the season before the draft. The API has no `in` filter, so both halves of the table are read. */
export async function retrieveDraftHomes(draft: number): Promise<DraftHomeRow[]> {
    if (draft < DRAFT_HOME_FIRST_YEAR) return [];
    const halves = await Promise.all(['fbs', 'fcs'].map((division) => readSeason<DraftHomeRow>('rosters', draft - 1, HOME, { division })));
    if (halves.some((h) => !h.length)) throw new Error(`the ${draft - 1} rosters answered without rows`);
    return halves.flat();
}
