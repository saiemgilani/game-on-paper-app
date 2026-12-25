/**
 * The Data API reads behind the college roster and depth page ('cfb-depth-chart'): one team-season of the roster, its starts, and the
 * season usage, passing, tackle and kicking tables. Strict and timed: a missing table would reorder the chart, so any failure fails it.
 * Last season's rosters, read once for every team, only name where a player came from: a failure there leaves that out.
 */
import { leagueSource } from '../utils/league';
import { PREVIOUS_FIRST_SEASON, type DepthRows, type KickRow, type PassingRow, type PreviousRow, type PuntRow, type RosterRow, type StartRow, type TackleRow, type UsageRow } from '../utils/depthChart';
import { withDeadline } from './footballBestGames';
import { retrieveRowsFrom } from './sdv';

const LIMIT = 1000;
/** every division's rosters for a season: 23,000 to 27,000 rows */
const SEASON_LIMIT = 50_000;
async function read<T>(table: string, query: Record<string, string>, limit = LIMIT): Promise<T[]> {
    const rows = await withDeadline(retrieveRowsFrom<T>(leagueSource('cfb'), table, { ...query, limit: String(limit) }, 24 * 60 * 60, true, 8000), 10_000, `the ${table} read`);
    // the API cuts a read at `limit` without saying so
    if (rows.length >= limit) throw new Error(`${table} reached the ${limit}-row limit: the read is truncated`);
    return rows;
}

/** Null when the season has none to compare with, or the read failed or came back empty (`failed`). */
async function retrievePrevious(season: number): Promise<{ previous: PreviousRow[] | null; failed: boolean }> {
    if (season < PREVIOUS_FIRST_SEASON) return { previous: null, failed: false };
    try {
        const previous = await read<PreviousRow>('rosters', { season: String(season - 1), select: 'athlete_id,team_id,team_location' }, SEASON_LIMIT);
        if (previous.length) return { previous, failed: false };
        console.error(`no ${season - 1} rosters: previous teams are left out`);
    } catch (e) {
        console.error(`the ${season - 1} rosters failed: previous teams are left out`, e);
    }
    return { previous: null, failed: true };
}

/** `previous` false leaves out where each player was the season before, and its read. */
export async function retrieveDepthRows(season: number, teamId: string, previous = true): Promise<DepthRows & { previousFailed: boolean }> {
    const s = String(season), team = { season: s, team_id: teamId }, off = { season: s, pos_team_id: teamId };
    const [roster, starts, usage, passing, tackles, kicking, punting, last] = await Promise.all([
        read<RosterRow>('rosters', { ...team, select: 'athlete_id,full_name,jersey,position_abbreviation,experience_abbreviation,height,weight,birth_place_city,birth_place_state,birth_place_country' }),
        read<StartRow>('game_rosters', { ...team, starter: 'true', select: 'athlete_id,game_id' }),
        read<UsageRow>('usage_players', { ...off, select: 'player_id,touches,targets,opportunities,rush_yards,receiving_yards,touchdowns,epa_per_opportunity,rushes,rush_epa,games' }),
        read<PassingRow>('passing', { ...team, select: 'player_id,dropbacks,EPAplay,yards,passing_td,pass_int,games' }),
        read<TackleRow>('usage_tackles', { season: s, def_pos_team_id: teamId, select: 'player_id,tackles,assists,tackle_share,games' }),
        read<KickRow>('usage_st_kickers', { ...off, select: 'player_id,fg_made,fg_attempts,fg_long,xp_made,xp_attempts,kickoffs,games' }),
        read<PuntRow>('usage_st_punters', { ...off, select: 'player_id,punts,punt_avg,punt_inside_20,games' }),
        previous ? retrievePrevious(season) : { previous: null, failed: false },
    ]);
    return { roster, starts, usage, passing, tackles, kicking, punting, previous: last.previous, previousFailed: last.failed };
}
