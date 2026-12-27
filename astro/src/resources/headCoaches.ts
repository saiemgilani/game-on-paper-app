/**
 * The Data API reads behind the head coach pages (/head-coaches, 'cfb-coach-wins' and its neighbors): every season's coaches, games, roster talent
 * and team results. Every page asks for the same URLs, so they share the cached copies.
 */
import {
    COACH_FIRST_SEASON, COACH_SCHEDULE_COLUMNS, STINT_COLUMNS, coachGames, type CoachGame, type CoachScheduleRow, type CoachTeamNetRow, type CoachTeamTalentRow, type StintRow,
} from '../utils/headCoaches';
import { NFL_COACHES, NFL_COACH_FIRST_SEASON, NFL_STINT_COLUMNS, nflCareer, type NflStintRow, type NflTeam } from '../utils/coachNfl';
import { leagueSource } from '../utils/league';
import { withDeadline } from './footballBestGames';
import { readSeason } from './playerScores';
import { retrieveRowsFrom } from './sdv';
import { retrieveCoachCareers, type SDVCoachCareer } from './sdv/tendencies';

/** One read of every season's schedule would come near the API's row limit: about 7,000 rows each. */
export const COACH_SPANS: readonly (readonly [from: number, to: number])[] = [[COACH_FIRST_SEASON, 2011], [2012, 2019], [2020, 9999]];
export const retrieveScheduleSpan = ([from, to]: (typeof COACH_SPANS)[number]): Promise<CoachScheduleRow[]> =>
    readSeason<CoachScheduleRow>('schedule', null, COACH_SCHEDULE_COLUMNS, { season__gte: String(from), season__lte: String(to), fbs_participant: 'true', completed: 'true' });

export async function retrieveCoachGames(): Promise<CoachGame[]> {
    const [stints, talent, net, ...spans] = await Promise.all([
        readSeason<StintRow>('head_coach_stints', null, STINT_COLUMNS),
        readSeason<CoachTeamTalentRow>('team_talent', null, 'season,team_id,talent_composite'),
        readSeason<CoachTeamNetRow>('team_summaries', null, 'season,team_id,net_adj_epa'),
        ...COACH_SPANS.map(retrieveScheduleSpan),
    ]);
    for (const [what, rows] of Object.entries({ stints, talent, net, ...Object.fromEntries(spans.map((s, i) => [`schedule from ${COACH_SPANS[i][0]}`, s])) })) if (!rows.length) throw new Error(`the ${what} read answered without rows`);
    const games = coachGames({ stints, talent, net, games: spans.flat() });
    if (!games.length) throw new Error('no game has a head coach');
    return games;
}

/** More than every stint since NFL_COACH_FIRST_SEASON (about 1,800 by 2026). */
const NFL_STINT_LIMIT = 5000;
/** A college coach's NFL seasons, or none without a read for a coach who had no NFL team. One URL for every coach, so they share the cached copy. */
export async function retrieveNflCareer(coach: string): Promise<NflTeam[]> {
    if (!NFL_COACHES.has(coach)) return [];
    const rows = await withDeadline(retrieveRowsFrom<NflStintRow>(leagueSource('nfl'), 'head_coach_stints',
        { season__gte: String(NFL_COACH_FIRST_SEASON), select: NFL_STINT_COLUMNS, limit: String(NFL_STINT_LIMIT) }, 24 * 60 * 60, true, 8000), 10_000, 'the NFL head coach read');
    if (rows.length >= NFL_STINT_LIMIT) throw new Error(`the NFL head coaches reached the ${NFL_STINT_LIMIT}-row limit: the read is truncated`);
    const teams = nflCareer(rows, coach);
    if (!teams.length) throw new Error(`no NFL season for ${coach}`);
    return teams;
}

/** Career pace and fourth-down habits, for the side-by-side page. */
export const STYLE_COLUMNS = ['plays_per_game', 'sec_per_play_neutral', 'pass_rate_neutral', 'fourth_decisions', 'fourth_went', 'fourth_agreement_rate', 'fourth_conversion_rate', 'fourth_wp_left_per_decision'] as const;
export async function retrieveCoachStyles(): Promise<Map<string, SDVCoachCareer>> {
    const rows = await retrieveCoachCareers({ columns: [...STYLE_COLUMNS] });
    if (!rows.length) throw new Error('the coach careers answered without rows');
    return new Map(rows.map((r) => [r.coach, r]));
}
