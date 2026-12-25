/**
 * The Data API reads behind talent against results ('cfb-talent-results'), hometowns ('cfb-hometowns'), role changes
 * ('cfb-role-changes'), transfer classes ('cfb-transfer-classes') and offense styles ('cfb-team-styles'): one season of a table at one URL, strict and timed (resources/playerScores.ts readSeason). A table without rows
 * beside another with them is an outage; all of them empty, a season that has not started.
 */
import type { CampusRow, HometownRow } from '../utils/hometowns';
import type { RoomTeamRow } from '../utils/positionRooms';
import type { GameDateRow, UsageGameRow } from '../utils/roleChanges';
import type { ResultTeamRow, TalentTeamRow } from '../utils/talentResults';
import { METRIC_YEAR } from '../utils/constants';
import { STYLE_COLUMNS, type StyleGameRow, type StyleTeamRow, type TendencyRow } from '../utils/teamStyles';
import type { ClassRosterRow, ClassStatRow, ClassStats } from '../utils/transferClasses';
import type { NamedRosterRow } from '../utils/transferMoves';
import { BATTLE_GAME_COLUMNS, BATTLE_LOG_COLUMNS, type BattleGameRow, type BattleLogRow } from '../utils/unitBattles';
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

/** Every division's rosters for a season: 23,000 to 27,000 rows. */
const classRosters = (season: number, more: Record<string, string> = {}) => readSeason<ClassRosterRow>('rosters', season, 'athlete_id,team_id', more, 50_000);
/** Touches, dropbacks and tackles (with assists) by player and team. */
async function classStats(season: number): Promise<ClassStats | null> {
    type Raw = Record<string, string | number | null>;
    const [usage, passing, tackles] = await Promise.all([
        readSeason<Raw>('usage_players', season, 'player_id,pos_team_id,touches'),
        readSeason<Raw>('passing', season, 'player_id,team_id,dropbacks'),
        readSeason<Raw>('usage_tackles', season, 'player_id,def_pos_team_id,tackles,assists'),
    ]);
    const rows = (from: Raw[], team: string, ...of: string[]): ClassStatRow[] =>
        from.map((r) => ({ player: Number(r.player_id), team: Number(r[team]), value: of.reduce((a, c) => a + (Number(r[c]) || 0), 0) }));
    return whole(season, [usage, passing, tackles]) && { touches: rows(usage, 'pos_team_id', 'touches'), dropbacks: rows(passing, 'team_id', 'dropbacks'), tackles: rows(tackles, 'def_pos_team_id', 'tackles', 'assists') };
}
/** `everyone` reads the season's rosters in every division, for where a team's own players went; the classes are the same either way. */
export async function retrieveTransferClasses(season: number, everyone = false): Promise<{ before: ClassRosterRow[]; now: ClassRosterRow[]; next: ClassRosterRow[] | null; was: ClassStats; is: ClassStats; teams: RoomTeamRow[] } | null> {
    const [before, now, next, was, is, teams] = await Promise.all([
        classRosters(season - 1), classRosters(season, everyone ? {} : { division: 'fbs' }), season < METRIC_YEAR ? classRosters(season + 1) : null,
        classStats(season - 1), classStats(season), retrieveListTeams(season),
    ]);
    // rosters fill before the first game
    if (!is || !teams.length) return null;
    if (!was || !before.length || !now.length || next?.length === 0) throw new Error(`a table beside the ${season} rosters answered without rows`);
    return { before, now, next, was, is, teams };
}

/** One team's players by name in a season and the one before it, that season's FBS teams, and every school's name ('cfb-transfer-players'). */
export async function retrieveTransferNames(season: number, team: string): Promise<{ named: NamedRosterRow[]; before: RoomTeamRow[]; schools: Map<number, string> }> {
    const names = (s: number) => readSeason<NamedRosterRow>('rosters', s, 'athlete_id,team_id,full_name,position_abbreviation', { team_id: team });
    const [was, is, before, schools] = await Promise.all([names(season - 1), names(season), retrieveListTeams(season - 1), readSeason<{ team_id: number; school: string }>('team_info', null, 'team_id,school')]);
    if (!is.length || !before.length || !schools.length) throw new Error(`a table beside the ${season} rosters answered without rows`);
    return { named: [...was, ...is], before, schools: new Map(schools.map((s) => [Number(s.team_id), s.school])) };
}

/** One row a team, every division; the schedule says who each defense faced. */
export async function retrieveTeamStyles(season: number): Promise<{ rows: TendencyRow[]; teams: StyleTeamRow[]; games: StyleGameRow[] } | null> {
    const [rows, teams, games] = await Promise.all([
        readSeason<TendencyRow>('team_tendencies', season, STYLE_COLUMNS), retrieveListTeams(season),
        readSeason<StyleGameRow>('schedule', season, 'start_date,home_id,away_id,completed'),
    ]);
    // the schedule and the team list are out before the season is
    if (!rows.length && !teams.length) return null;
    return whole(season, [rows, teams, games]) && { rows, teams, games };
}

/** One row a game between two FBS teams, and what each offense then did in it. */
export async function retrieveUnitBattles(season: number): Promise<{ games: BattleGameRow[]; log: BattleLogRow[]; lastLog: BattleLogRow[] } | null> {
    const [games, log, lastLog] = await Promise.all([
        readSeason<BattleGameRow>('matchup_line', season, BATTLE_GAME_COLUMNS),
        ...[season, season - 1].map((s) => readSeason<BattleLogRow>('adv_team_gamelog', s, BATTLE_LOG_COLUMNS)),
    ]);
    if (!games.length) return null;
    // every chance leans on last season; before the first game this season's log is empty
    if (!lastLog.length) throw new Error(`the ${season - 1} team game log answered without rows`);
    if (!log.length && games.some((g) => g.home_points !== null)) throw new Error(`the ${season} team game log answered without rows`);
    return { games, log, lastLog };
}
