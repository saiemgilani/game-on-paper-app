/** The reads behind the freshman classes ('cfb-freshman-classes'): this season's NCAA rosters and last season's (the high school page's own URLs), ESPN's FBS rosters, the FBS teams and their states. */
import type { NcaaRosterRow } from '../utils/highSchools';
import type { EspnRosterRow, FreshmanTeam } from '../utils/freshmanClasses';
import { retrieveNcaaRosters } from './highSchools';
import { readSeason, retrieveListTeams } from './playerScores';

/** Null while the season has no rosters or no FBS teams yet. */
export async function retrieveFreshmanRows(season: number): Promise<{ now: NcaaRosterRow[]; last: NcaaRosterRow[]; espn: EspnRosterRow[]; teams: FreshmanTeam[] } | null> {
    const [now, last, espn, teams, places] = await Promise.all([
        retrieveNcaaRosters(season), retrieveNcaaRosters(season - 1),
        readSeason<EspnRosterRow>('rosters', season, 'team_id,full_name,birth_place_city,birth_place_state,birth_place_country,experience_abbreviation', { division: 'fbs' }),
        retrieveListTeams(season),
        readSeason<{ team_id: number; state: string | null }>('team_info', null, 'team_id,state') /* one row a team, no season */,
    ]);
    if (!now.length || !teams.length) return null;
    if (!last.length || !espn.length || !places.length) throw new Error(`the ${season - 1} rosters, ESPN's ${season} rosters or the school list answered without rows`);
    const state = new Map(places.map((p) => [Number(p.team_id), p.state]));
    return { now, last, espn, teams: teams.map((t) => ({ id: Number(t.team_id), name: t.pos_team ?? String(t.team_id), state: state.get(Number(t.team_id)) ?? null })) };
}
