/**
 * The pool behind 'similar-team-seasons': every team-season of a league from its first comparable one, one row a team. One URL a
 * league, shared by every team page, so the edge holds two of them (about 2,400 college rows, 900 NFL).
 */
import { leagueSource } from '../utils/league';
import { SIMILAR_TEAM_MEASURES, SIMILAR_TEAMS_FIRST_SEASON, SIMILAR_TEAMS_PLUS, similarTeams, type SimilarTeamLeague, type SimilarTeamRow, type SimilarTeamsRead } from '../utils/teamSimilarSeasons';
import { retrieveRowsFrom } from './sdv';
import type { TableCheck } from './sdv/response';

const LIMIT = 5000;
const TTL = 24 * 60 * 60;
export const SIMILAR_TEAM_COLUMNS = ['season', 'team_id', 'pos_team', 'plays_off', 'net_adj_epa_rank', ...SIMILAR_TEAM_MEASURES.map((m) => m.key)];

/**
 * Checked before the answer is cached, so a bad one is asked for again: the API cuts a read at `limit` without saying so, and no
 * season has zero teams, so an empty answer is a failed read and not a league without a past.
 */
const wholePool: TableCheck = ({ data }) => data.length > 0 && data.length < LIMIT;

/** The team-season's closest matches, as many as Plus lists: the panel cuts them. Throws on a failed or truncated read. */
export async function retrieveSimilarTeams(league: SimilarTeamLeague, teamId: string, season: number): Promise<SimilarTeamsRead> {
    const rows = await retrieveRowsFrom<SimilarTeamRow>(leagueSource(league), 'team_summaries', {
        season__gte: String(SIMILAR_TEAMS_FIRST_SEASON[league]), select: SIMILAR_TEAM_COLUMNS.join(','), limit: String(LIMIT),
    }, TTL, true, 8000, wholePool);
    return { found: similarTeams(rows, teamId, season, SIMILAR_TEAM_MEASURES, SIMILAR_TEAMS_PLUS) };
}
