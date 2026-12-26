/**
 * The Data API reads behind the free poll tables and the analytic views of /rankings, and the NFL's GoP Power Rankings
 * ('rankings-analytics', S10): a season of polls (`cfb.poll_analytics`), its week summaries (`cfb.poll_week_summary`) and each league's `ratings_weekly`.
 * A season at a time, so one KV entry serves every poll, week and team of it. Strict and timed: an outage is told apart
 * from a season without rows.
 */
import { leagueSource } from '../utils/league';
import { withoutRepeatedSelection, withoutRepeatedSummary, type CfbRating, type NflRating, type PollRow, type PollSummary } from '../utils/rankings';
import type { MarketLine } from '../utils/marketRating';
import type { FpiRank } from '../utils/pollRatings';
import { nflTeamIdByAbbr } from '../utils/teams';
import { withDeadline } from './footballBestGames';
import { ttlOf } from './form';
import { retrieveRowsFrom } from './sdv';

const TTL = ttlOf(3 * 60 * 60);
const TIMEOUT_MS = 8000;
const DEADLINE_MS = 10_000;

const POLL_COLUMNS = 'season_type,week,poll,team_id,rank,prev_rank,entered,exited,points,first_place_votes';
const SUMMARY_COLUMNS = 'season_type,week,poll,volatility,chaos,entries,exits';
const CFB_RATING_COLUMNS = 'team_id,through_week,net_rank,games';
const FPI_COLUMNS = 'team_id,season_type,week,rank,last_updated,snapshot_out_of_sequence';
const LINE_COLUMNS = 'season_type,week,neutral_site,home_team_id,away_team_id,spread';
const NFL_RATING_COLUMNS = 'team_id,as_of_week,net_rank,off_rank,def_rank,adj_net';
/** Past the largest season of any of them (2,312 rows, FPI 2025). */
export const RANKINGS_LIMIT = 5000;

async function season<T>(league: 'cfb' | 'nfl', table: string, year: number, select: string): Promise<T[]> {
    const rows = await withDeadline(retrieveRowsFrom<T>(leagueSource(league), table, { season: String(year), select, limit: String(RANKINGS_LIMIT) }, TTL, true, TIMEOUT_MS), DEADLINE_MS, `the ${league} ${table} read`);
    // the API cuts a read at `limit` without saying so (`next` stays null)
    if (rows.length >= RANKINGS_LIMIT) throw new Error(`${league} ${table} reached the ${RANKINGS_LIMIT}-row limit: the read is truncated`);
    return rows;
}

type Raw<T> = Omit<T, 'team_id'> & { team_id: string | number };
/** The season's AP, Coaches and committee rankings, a row per ranked team and one for each team that just dropped out. */
export const retrievePolls = async (year: number): Promise<PollRow[]> =>
    withoutRepeatedSelection((await season<Raw<PollRow>>('cfb', 'poll_analytics', year, POLL_COLUMNS)).map((r) => ({ ...r, team_id: String(r.team_id) })));
export const retrievePollSummaries = async (year: number): Promise<PollSummary[]> =>
    withoutRepeatedSummary(await season<PollSummary>('cfb', 'poll_week_summary', year, SUMMARY_COLUMNS));
export const retrieveCfbRatingsByWeek = async (year: number): Promise<CfbRating[]> =>
    (await season<Raw<CfbRating>>('cfb', 'ratings_weekly', year, CFB_RATING_COLUMNS)).map((r) => ({ ...r, team_id: String(r.team_id) }));
/** Every weekly FPI snapshot of a season ('cfb-poll-ratings'). */
export const retrieveFpiByWeek = async (year: number): Promise<FpiRank[]> =>
    (await season<Raw<FpiRank>>('cfb', 'fpi_weekly', year, FPI_COLUMNS)).map((r) => ({ ...r, team_id: String(r.team_id) }));
/** Every closing spread of a season's games between two FBS teams ('cfb-poll-ratings'). */
export const retrieveClosingLines = async (year: number): Promise<MarketLine[]> =>
    (await season<Omit<MarketLine, 'home_team_id' | 'away_team_id'> & Record<'home_team_id' | 'away_team_id', string | number>>('cfb', 'matchup_line', year, LINE_COLUMNS))
        .map((r) => ({ ...r, home_team_id: String(r.home_team_id), away_team_id: String(r.away_team_id) }));
/** The NFL table names a team by nflverse abbreviation ("LA", "WAS"); the site's links and logos are keyed by ESPN id. */
export const retrieveNflRatingsByWeek = async (year: number): Promise<NflRating[]> =>
    (await season<NflRating>('nfl', 'ratings_weekly', year, NFL_RATING_COLUMNS)).map((r) => {
        const id = nflTeamIdByAbbr(r.team_id);
        if (id === null) throw new Error(`nfl ratings_weekly names an unknown team: ${r.team_id}`);
        return { ...r, team_id: String(id) };
    });
