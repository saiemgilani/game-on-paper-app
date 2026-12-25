/**
 * The Data API reads behind player scores, player lists, position rooms and the starter grid ('cfb-player-scores', 'cfb-player-lists', 'cfb-position-rooms'): one
 * season of every FBS player's plays and EPA, one URL a table, so every page shares the cached copy. Strict and timed: a missing
 * table would move every score, so any failure fails them all.
 */
import { leagueSource } from '../utils/league';
import type { KickRow, PassingRow, PuntRow, TackleRow, UsageRow } from '../utils/depthChart';
import { positionScores, type PlayerScoreRead, type RoomPosition, type ScorePassingRow, type ScorePosition, type ScorePuntRow, type ScoreUsageRow } from '../utils/playerScores';
import type { RoomKickRow, RoomTeamRow } from '../utils/positionRooms';
import type { TeamWeek } from '../utils/movers';
import { withDeadline } from './footballBestGames';
import { retrieveRowsFrom } from './sdv';

const LIMIT = 20_000;
/** One season of a table, or all of it (`season` null) for one that has no season column. */
export async function readSeason<T>(table: string, season: number | null, select: string, more: Record<string, string> = {}, limit = LIMIT, ttl: number | ((body: { data: unknown[] }) => number) = 24 * 60 * 60): Promise<T[]> {
    const rows = await withDeadline(retrieveRowsFrom<T>(leagueSource('cfb'), table, { ...(season === null ? {} : { season: String(season) }), ...more, select, limit: String(limit) }, ttl, true, 12_000), 14_000, `the ${season ?? 'whole'} ${table} read`);
    // the API cuts a read at `limit` without saying so
    if (rows.length >= limit) throw new Error(`${table} reached the ${limit}-row limit: the read is truncated`);
    return rows;
}

// one URL a table, wide enough for the lists too, so the pages share one cached copy
const PASSING = 'player_id,team_id,passer_player_name,position_group,plays,TEPA,dropbacks,sacked,EPAplay,yards,passing_td,pass_int,games';
const USAGE = 'player_id,pos_team_id,player_name,position_group,games,rushes,targets,rush_epa,target_epa,opportunities,touches,rush_yards,receiving_yards,touchdowns,epa_per_opportunity';
const PUNTING = 'player_id,pos_team_id,player_name,punts,punt_epa,punt_avg,punt_inside_20,games';
const TEAM = 'team_id,pos_team,conference,plays_off,playsgame_off,line_yards_off,play_stuffed_off,line_yards_def,play_stuffed_def,EPAplay_def_pass,havoc_def';

export type PassingListRow = ScorePassingRow & PassingRow;
export type UsageListRow = ScoreUsageRow & UsageRow;
export type PuntListRow = ScorePuntRow & PuntRow;
export interface PlayerTables { passing: PassingListRow[]; usage: UsageListRow[]; punting: PuntListRow[]; teams: RoomTeamRow[] }

/** One table without rows beside others with them is an outage; all of them empty, a season without games yet. */
function whole(season: number, tables: unknown[][]): boolean {
    if (tables.every((t) => t.length === 0)) return false;
    if (tables.some((t) => t.length === 0)) throw new Error(`a ${season} player table answered without rows`);
    return true;
}

export const retrieveListTeams = (season: number): Promise<RoomTeamRow[]> => readSeason<RoomTeamRow>('team_summaries', season, TEAM);

/** The tables the positions are scored from (utils/playerScores.ts playerValues). Null when the season has no players yet. */
export async function retrievePlayerTables(season: number, positions: readonly RoomPosition[] = ['QB', 'P']): Promise<PlayerTables | null> {
    const [usage, teams, passing, punting] = await Promise.all([
        readSeason<UsageListRow>('usage_players', season, USAGE), retrieveListTeams(season),
        positions.includes('QB') ? readSeason<PassingListRow>('passing', season, PASSING) : null,
        positions.includes('P') ? readSeason<PuntListRow>('usage_st_punters', season, PUNTING) : null,
    ]);
    if (!whole(season, [usage, teams, passing, punting].filter((t) => t !== null))) return null;
    return { usage, teams, passing: passing ?? [], punting: punting ?? [] };
}
/** The rooms' five tables. */
export async function retrieveRoomRows(season: number): Promise<(PlayerTables & { kicks: RoomKickRow[] }) | null> {
    const [tables, kicks] = await Promise.all([retrievePlayerTables(season), readSeason<RoomKickRow>('usage_st_kickers', season, KICKING)]);
    if (!whole(season, [tables ? tables.usage : [], kicks])) return null;
    return { ...tables!, kicks };
}

const KICKING = 'player_id,pos_team_id,player_name,fg_epa,kickoff_epa,fg_attempts,kickoffs,fg_made,fg_long,xp_made,xp_attempts,games';
export type KickListRow = RoomKickRow & KickRow;
export const retrieveKickers = (season: number): Promise<KickListRow[]> => readSeason<KickListRow>('usage_st_kickers', season, KICKING);
export interface TackleListRow extends TackleRow { def_pos_team_id: number; player_name: string | null; position_group: string | null }
export const retrieveTacklers = (season: number, group: string): Promise<TackleListRow[]> =>
    readSeason<TackleListRow>('usage_tackles', season, 'player_id,def_pos_team_id,player_name,position_group,tackles,assists,tackle_share,games', { position_group: group });

/** Each player's class by id, from the season's rosters. A position code nobody uses that season answers empty; all of them empty is an outage. */
export async function retrieveClasses(season: number, positions: readonly string[]): Promise<Record<string, string>> {
    const lists = await Promise.all(positions.map((p) => readSeason<{ athlete_id: number; experience_abbreviation: string | null }>('rosters', season, 'athlete_id,experience_abbreviation', { position_abbreviation: p })));
    const rows = lists.flat();
    if (rows.length === 0) throw new Error(`the ${season} rosters answered without rows`);
    return Object.fromEntries(rows.flatMap((r) => (r.experience_abbreviation ? [[String(r.athlete_id), r.experience_abbreviation]] : [])));
}

/** One player's score with where it stands ('cfb-player-scores'); null when the season does not score him. */
export async function retrievePlayerScore(position: ScorePosition, id: string, season: number): Promise<PlayerScoreRead | null> {
    const tables = await retrievePlayerTables(season, [position]);
    const scores = tables && positionScores(tables, position, season);
    const at = scores ? scores.players.findIndex((p) => p.id === id) : -1;
    if (!scores || at < 0) return null;
    const { players, ...of } = scores;
    return { ...of, position, player: players[at], rank: at + 1, count: players.length };
}

/** Every team's ratings after each week of a season ('cfb-movers'). */
export const retrieveTeamWeeks = (season: number): Promise<TeamWeek[]> => readSeason<TeamWeek>('ratings_weekly', season, 'team_id,through_week,games,adj_net,net_rank,adj_off_epa,adj_def_epa');
