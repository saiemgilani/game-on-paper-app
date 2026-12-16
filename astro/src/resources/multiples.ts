/**
 * The Data API reads behind the league small multiples (S11, 'league-multiples'): the season's `team_opponent_splits`,
 * every team-game at once because a conference's defense is its opponents' rows, so one KV entry serves every conference;
 * the season's teams from `team_summaries`; and the team colors. The first two are strict and timed: an outage is told
 * apart from a season without games. Without colors the lines draw in the theme's blue.
 */
import { leagueSource } from '../utils/league';
import type { MultiplesLeague, SeasonTeam, SplitRow } from '../utils/multiples';
import { withDeadline } from './footballBestGames';
import { ttlOf } from './form';
import { retrieveRowsFrom, retrieveTeamColors } from './sdv';

export const MULTIPLES_COLUMNS = 'season_type,week,game_id,team_id,opponent_id,is_home,neutral_site,points_for,points_against,epa_per_play,game_date';
/** Past the largest season (1,912 rows, college 2025). */
export const MULTIPLES_LIMIT = 5000;
const TTL = ttlOf(3 * 60 * 60);
const TEAMS_TTL = ttlOf(3 * 24 * 60 * 60);
const TIMEOUT_MS = 8000;
const DEADLINE_MS = 10_000;
const COLORS_DEADLINE_MS = 3000;

type Raw<T> = { [K in keyof T]: K extends 'game_id' | 'team_id' | 'opponent_id' ? string | number : T[K] };
export type TeamColors = Awaited<ReturnType<typeof retrieveTeamColors>>;

export async function retrieveMultiples(league: MultiplesLeague, season: number): Promise<{ splits: SplitRow[]; teams: SeasonTeam[]; colors: TeamColors }> {
    const source = leagueSource(league);
    // only the college table names the opponent (an FCS one is in no team list), and only the NFL has divisions to pick
    const nfl = league === 'nfl';
    const [[splits, teams], colors] = await Promise.all([
        withDeadline(Promise.all([
            retrieveRowsFrom<Raw<SplitRow>>(source, 'team_opponent_splits', { season: String(season), select: nfl ? MULTIPLES_COLUMNS : `${MULTIPLES_COLUMNS},opponent`, limit: String(MULTIPLES_LIMIT) }, TTL, true, TIMEOUT_MS),
            retrieveRowsFrom<Raw<SeasonTeam>>(source, 'team_summaries', { season: String(season), select: nfl ? 'team_id,pos_team,conference,division' : 'team_id,pos_team,conference', limit: '400' }, TEAMS_TTL, true, TIMEOUT_MS),
        ]), DEADLINE_MS, 'the league charts reads'),
        withDeadline(retrieveTeamColors(league), COLORS_DEADLINE_MS, 'the team colors read').catch((): TeamColors => ({})),
    ]);
    // the API cuts a read at `limit` without saying so (`next` stays null)
    if (splits.length >= MULTIPLES_LIMIT) throw new Error(`team_opponent_splits reached the ${MULTIPLES_LIMIT}-row limit: the read is truncated`);
    // every season the site serves has teams, so none is an outage, whatever the games answered
    if (teams.length === 0) throw new Error(`no ${league} teams for ${season}`);
    return {
        splits: splits.map((r) => ({ ...r, game_id: String(r.game_id), team_id: String(r.team_id), opponent_id: String(r.opponent_id) })),
        teams: teams.map((t) => ({ ...t, team_id: String(t.team_id) })),
        colors,
    };
}
