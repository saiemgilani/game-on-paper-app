/**
 * The teams of one season as they were then: folded WNBA franchises in their years, the Division I programs outside ESPN's core list in theirs, and a
 * former name with its own abbreviation (Seattle is SEA, not OKC). `TeamModule.all` alone is today's list.
 */
import { BASKETBALL } from './config';
import { MBB_OTHER_DI } from '../nba/data/mbbTeams';
import { formerTricode, type Team } from '../nba/data/teams';
import { WNBA_DEFUNCT } from '../nba/data/wnbaTeams';
import { WBB_OTHER_DI } from '../nba/data/wbbTeams';
import { bballTeamAbbr } from '../utils/bballTeamCell';
import type { BasketballLeague } from '../utils/league';

const OTHERS: Record<BasketballLeague, readonly number[]> = {
    nba: [], wnba: WNBA_DEFUNCT.map((t) => t.team_id), mbb: MBB_OTHER_DI.map((o) => o.team.team_id), wbb: WBB_OTHER_DI.map((o) => o.team.team_id),
};

/** One team as it was in a season; undefined for an id that is no team of the league's then. */
export function teamThen(league: BasketballLeague, id: number, season: number): Team | undefined {
    const module = BASKETBALL[league].teams, team = module.inSeason(id, season);
    if (!team || (league === 'wnba' && !module.seasonsOf(id, season)?.includes(season))) return undefined;
    const tricode = league === 'nba' ? formerTricode(id, season) : league === 'wnba' ? bballTeamAbbr(league, team.espn_id, season) : null;
    return tricode ? { ...team, tricode } : team;
}

/** Every team of a season, by name. */
export const teamsThen = (league: BasketballLeague, season: number): Team[] =>
    [...new Set([...BASKETBALL[league].teams.all.map((t) => t.team_id), ...OTHERS[league]])].map((id) => teamThen(league, id, season)).filter((t): t is Team => t !== undefined).sort((a, b) => a.name.localeCompare(b.name));
