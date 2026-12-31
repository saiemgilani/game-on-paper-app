import type { AstroGlobal } from 'astro';
import { retrieveRows } from '../resources/sdv';
import { CURRENT_YEAR } from '../utils/constants';
import { isFeatureEnabled } from '../utils/features';
import { LEAGUES } from '../utils/league';
import { type Game, type TeamBox, seasonsForRange, teamTimeline } from '../utils/teamEpa';
import { playerSectionLocked } from '../utils/plus';
import { uncacheable } from './basketball/cache';

type Football = 'cfb' | 'nfl';
const limit = 10000;
async function seasonData(league: Football, year: number) {
    // Share the projected season reads across teams and date ranges. No per-game requests.
    const rows = <T>(table: string, select: string) => retrieveRows<T>(league, table, {
        season: String(year), select, limit: String(limit),
    }, 3600, true, undefined, 6000);
    const [schedule, boxes] = await Promise.all([
        rows<Game>(LEAGUES[league].scheduleTable, 'game_id,start_date,completed,season_type_id,home_id,home_team,away_id,away_team'),
        rows<TeamBox>('adv_team', 'game_id,pos_team_id,EPA_overall_offense,EPA_passing_overall,EPA_rushing_overall,EPA_special_teams'),
    ]);
    if (schedule.length >= limit || boxes.length >= limit || !schedule.length) throw new Error('Incomplete EPA schedule or boxes');
    return { schedule, boxes };
}

export async function prepareTeamEpa(Astro: AstroGlobal, league: Football) {
    Astro.locals.league = league;
    uncacheable(Astro);
    if (!isFeatureEnabled('team-epa-timeline', Astro.locals)) return null;
    // Plus is any team over any dates: a reader without it gets the default team's current season
    const locked = playerSectionLocked(Astro.locals), q = locked ? new URLSearchParams() : Astro.url.searchParams;
    const team = q.get('team') ?? (league === 'cfb' ? '333' : '12');
    const from = q.get('from') ?? CURRENT_YEAR + '-08-01';
    const to = q.get('to') ?? (CURRENT_YEAR + 1) + '-02-28';
    // Game boxes open with the schedule, before the season leaderboard release.
    const seasons = seasonsForRange(from, to, LEAGUES[league].seasons);
    const params = { league, from, to, team: Number(team), locked };
    if (!/^[1-9]\d{0,7}$/.test(team) || !seasons.length) {
        Astro.response.status = 400;
        return { ...params, result: null, error: 'Choose a team and a valid range of up to four football seasons.' };
    }
    try {
        const data = await Promise.all(seasons.map(year => seasonData(league, year)));
        const result = teamTimeline(data.flatMap(d => d.schedule), data.flatMap(d => d.boxes), params.team, from, to);
        return { ...params, result, error: '' };
    } catch (err) {
        console.error('Team EPA history unavailable', league, seasons, err);
        Astro.response.status = 503;
        return { ...params, result: null, error: 'Game data is unavailable. Try again later.' };
    }
}

export type TeamEpaProps = NonNullable<Awaited<ReturnType<typeof prepareTeamEpa>>>;
