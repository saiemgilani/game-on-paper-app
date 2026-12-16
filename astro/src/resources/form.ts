/**
 * The Data API read behind the Form page (S1, 'form'): one unit, metric and window of `{league}.rolling_windows`, and the
 * season's teams from `team_summaries` (the same read as the Usage board's), which name each row's team and keep the
 * college page to FBS, as every college board is: the producer ranks any team ESPN has play-by-play for. Strict and
 * timed: an outage is told apart from a season without rows.
 */
import { leagueSource } from '../utils/league';
import { withDeadline } from './footballBestGames';
import { retrieveRowsFrom } from './sdv';
import { FORM_UNITS, type FormLeague, type FormRow, type FormState } from '../utils/form';

export const FORM_COLUMNS = 'entity_id,entity_name,team_id,cur,prev,season_start,career_baseline,delta_prev,delta_season,delta_career,'
    + 'delta_prev_rank,last_event_date,as_of_date';
/** Past the largest view (1,002 rows, college receivers' last 30 targets, 2026). */
export const FORM_LIMIT = 5000;
/** An empty answer is kept in KV for a minute, so one bad moment of the API does not stick. */
export const ttlOf = (ttl: number) => (c: { data?: unknown[] }) => (c?.data?.length ? ttl : 60);
const TTL = ttlOf(3 * 60 * 60);
const TEAMS_TTL = ttlOf(3 * 24 * 60 * 60);
const TIMEOUT_MS = 8000;
const DEADLINE_MS = 10_000;

/**
 * `qualified=true` is the producer's mark for a full window (n = window_n). The rows without it average fewer plays than
 * the window's name says, down to one, and have no previous window, career or rank, so none of them is read.
 */
export async function retrieveFormRows(league: FormLeague, season: number, { unit, metric, windowN }: Pick<FormState, 'unit' | 'metric' | 'windowN'>): Promise<FormRow[]> {
    const source = leagueSource(league);
    const [rows, teams] = await withDeadline(Promise.all([
        // team_id is a number in cfb and a string in nfl
        retrieveRowsFrom<Omit<FormRow, 'team' | 'team_id'> & { team_id: string | number }>(source, 'rolling_windows', {
            season: String(season), metric, window_unit: unit, window_n: String(windowN), entity_type: FORM_UNITS[unit].entity,
            qualified: 'true', select: FORM_COLUMNS, limit: String(FORM_LIMIT),
        }, TTL, true, TIMEOUT_MS),
        retrieveRowsFrom<{ team_id: string | number; pos_team: string | null }>(source, 'team_summaries', { season: String(season), select: 'team_id,pos_team', limit: '400' }, TEAMS_TTL, true, TIMEOUT_MS),
    ]), DEADLINE_MS, 'the form page reads');
    // the API cuts a read at `limit` without saying so (`next` stays null)
    if (rows.length >= FORM_LIMIT) throw new Error(`rolling_windows reached the ${FORM_LIMIT}-row limit: the read is truncated`);
    const names = new Map(teams.map((t) => [String(t.team_id), t.pos_team ?? '']));
    // every season the site serves has teams, so none is an outage, whatever the windows answered
    if (names.size === 0) throw new Error(`no ${league} teams for ${season}`);
    return rows.flatMap((r) => {
        const team_id = String(r.team_id);
        return names.has(team_id) ? [{ ...r, entity_id: String(r.entity_id), team_id, team: names.get(team_id)! }] : [];
    });
}
