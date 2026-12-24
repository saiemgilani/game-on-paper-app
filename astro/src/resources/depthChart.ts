/**
 * The Data API reads behind the college roster and depth page ('cfb-depth-chart'): one team-season of the roster, its starts, and the
 * season usage, passing, tackle and kicking tables. Strict and timed: a missing table would reorder the chart, so any failure fails it.
 */
import { leagueSource } from '../utils/league';
import type { DepthRows, KickRow, PassingRow, PuntRow, RosterRow, StartRow, TackleRow, UsageRow } from '../utils/depthChart';
import { withDeadline } from './footballBestGames';
import { retrieveRowsFrom } from './sdv';

const LIMIT = 1000;
async function read<T>(table: string, query: Record<string, string>): Promise<T[]> {
    const rows = await withDeadline(retrieveRowsFrom<T>(leagueSource('cfb'), table, { ...query, limit: String(LIMIT) }, 24 * 60 * 60, true, 8000), 10_000, `the ${table} read`);
    // the API cuts a read at `limit` without saying so
    if (rows.length >= LIMIT) throw new Error(`${table} reached the ${LIMIT}-row limit: the read is truncated`);
    return rows;
}

export async function retrieveDepthRows(season: number, teamId: string): Promise<DepthRows> {
    const s = String(season), team = { season: s, team_id: teamId }, off = { season: s, pos_team_id: teamId };
    const [roster, starts, usage, passing, tackles, kicking, punting] = await Promise.all([
        read<RosterRow>('rosters', { ...team, select: 'athlete_id,full_name,jersey,position_abbreviation,experience_abbreviation,height,weight,birth_place_city,birth_place_state,birth_place_country' }),
        read<StartRow>('game_rosters', { ...team, starter: 'true', select: 'athlete_id,game_id' }),
        read<UsageRow>('usage_players', { ...off, select: 'player_id,touches,targets,opportunities,rush_yards,receiving_yards,touchdowns,epa_per_opportunity,rushes,rush_epa,games' }),
        read<PassingRow>('passing', { ...team, select: 'player_id,dropbacks,EPAplay,yards,passing_td,pass_int,games' }),
        read<TackleRow>('usage_tackles', { season: s, def_pos_team_id: teamId, select: 'player_id,tackles,assists,tackle_share,games' }),
        read<KickRow>('usage_st_kickers', { ...off, select: 'player_id,fg_made,fg_attempts,fg_long,xp_made,xp_attempts,kickoffs,games' }),
        read<PuntRow>('usage_st_punters', { ...off, select: 'player_id,punts,punt_avg,punt_inside_20,games' }),
    ]);
    return { roster, starts, usage, passing, tackles, kicking, punting };
}
