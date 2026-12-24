/**
 * The Data API reads behind talent against results ('cfb-talent-results'), hometowns ('cfb-hometowns') and role changes
 * ('cfb-role-changes'): one season of a table at one URL, strict and timed (resources/playerScores.ts readSeason). A table without rows
 * beside another with them is an outage; all of them empty, a season that has not started.
 */
import type { CampusRow, HometownRow } from '../utils/hometowns';
import type { RoomTeamRow } from '../utils/positionRooms';
import type { GameDateRow, UsageGameRow } from '../utils/roleChanges';
import type { ResultTeamRow, TalentTeamRow } from '../utils/talentResults';
import { readSeason, retrieveListTeams } from './playerScores';

function whole<T extends unknown[][]>(season: number, tables: T): T | null {
    if (tables.every((t) => t.length === 0)) return null;
    if (tables.some((t) => t.length === 0)) throw new Error(`a ${season} table answered without rows`);
    return tables;
}

export async function retrieveTalentResults(season: number): Promise<{ talent: TalentTeamRow[]; results: ResultTeamRow[] } | null> {
    const [talent, results] = await Promise.all([
        readSeason<TalentTeamRow>('team_talent', season, 'team_id,talent_composite,blue_chip_ratio'),
        readSeason<ResultTeamRow>('team_summaries', season, 'team_id,pos_team,net_adj_epa'),
    ]);
    // the talent table fills before the season does
    if (!results.length) return null;
    return whole(season, [talent, results]) && { talent, results };
}

/** The FBS half of the table, about 16,000 rows a season. */
const ROSTER = 'team_id,birth_place_state,birth_place_country,home_latitude,home_longitude,cfbd_home_latitude,cfbd_home_longitude';
export async function retrieveHometowns(season: number): Promise<{ rows: HometownRow[]; campuses: CampusRow[]; teams: RoomTeamRow[] } | null> {
    const [rows, campuses, teams] = await Promise.all([
        readSeason<HometownRow>('rosters', season, ROSTER, { division: 'fbs' }),
        readSeason<CampusRow>('team_info', null, 'team_id,state,latitude,longitude') /* one row a team, no season */,
        retrieveListTeams(season),
    ]);
    // rosters and team info fill before the first game
    if (!teams.length) return null;
    return whole(season, [rows, campuses, teams]) && { rows, campuses, teams };
}

export async function retrieveRoleRows(season: number): Promise<{ rows: UsageGameRow[]; games: GameDateRow[]; teams: RoomTeamRow[] } | null> {
    const [rows, games, teams] = await Promise.all([
        readSeason<UsageGameRow>('adv_player_usage', season, 'game_id,pos_team_id,player_id,player_name,position_group,rushes,targets,team_targets', {}, 40_000),
        readSeason<GameDateRow>('schedule', season, 'game_id,start_date'),
        retrieveListTeams(season),
    ]);
    if (!rows.length) return null;
    return whole(season, [rows, games, teams]) && { rows, games, teams };
}
