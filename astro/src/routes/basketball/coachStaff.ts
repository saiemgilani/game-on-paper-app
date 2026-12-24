/** Page-side step of /<league>/coaches/staff ('bball-coach-staff', ACC-2026-0540): ?season= lists every team's coaches, ?coach= one coach's jobs over the years. One read. */
import type { AstroGlobal } from 'astro';
import { listedSeasons } from '../../basketball/config';
import { teamThen } from '../../basketball/seasonTeams';
import type { Team } from '../../nba/data/teams';
import { NBA_READ_TIMEOUT_MS } from '../../resources/nbaGames';
import { retrieveRowsFrom } from '../../resources/sdv';
import { isFeatureEnabled } from '../../utils/features';
import { leagueSource } from '../../utils/league';
import { jobsOf, staffs, type CoachRow, type Job, type Staff } from '../../utils/coachStaff';
import { seasonCache, setCache, uncacheable } from './cache';

const TTL = 6 * 60 * 60;
/** About 300 people a season; a career is a few dozen rows. */
const LIMIT = '1000';
/** The lists' first season: the NBA's is one before the site's. */
const FIRST_SEASON = 1997;
const SELECT = 'team_id,season,coach_id,coach_name,coach_type,sub_sort_sequence';
type ProLeague = 'nba' | 'wnba';

export interface CoachStaffParams {
    league: ProLeague; seasons: number[]; season: number;
    teams: { team: Team; staff: Staff }[];
    /** ?coach=: the person's jobs, each with its team that season (null: a team we do not list) */
    coach: { name: string; jobs: (Job & { team: Team | null })[] } | null;
}
export type CoachStaffPrep = { notFound: true } | { unavailable: true } | CoachStaffParams;

export async function prepareCoachStaff(Astro: AstroGlobal, league: ProLeague): Promise<CoachStaffPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-coach-staff', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (Astro.url.search) Astro.response.headers.set('X-Robots-Tag', 'noindex');
    const q = Astro.url.searchParams, seasons = [...new Set([FIRST_SEASON, ...listedSeasons(league)])], asked = Number(q.get('season'));
    const season = seasons.includes(asked) ? asked : seasons.at(-1)!, coachId = q.get('coach') ?? '';
    // a mistyped id is no coach, and makes no read
    if (q.has('coach') && !/^\d{1,10}$/.test(coachId)) { uncacheable(Astro); return { notFound: true }; }
    try {
        const rows = await retrieveRowsFrom<CoachRow>(leagueSource(league), 'coaches', { ...(coachId ? { coach_id: coachId } : { season: String(season) }), select: SELECT, limit: LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS);
        const jobs = coachId ? jobsOf(rows) : [];
        if (coachId && !jobs.length) { uncacheable(Astro); return { notFound: true }; }
        const teams = coachId ? [] : staffs(rows).flatMap((staff) => { const team = teamThen(league, staff.teamId, season); return team ? [{ team, staff }] : []; }).sort((a, b) => a.team.name.localeCompare(b.team.name));
        if (coachId || teams.length) setCache(Astro, seasonCache(league));
        else uncacheable(Astro);
        return { league, seasons, season, teams, coach: coachId ? { name: rows[0].coach_name?.trim() || 'Coach', jobs: jobs.map((j) => ({ ...j, team: teamThen(league, j.teamId, j.season) ?? null })) } : null };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} coaching staffs: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
