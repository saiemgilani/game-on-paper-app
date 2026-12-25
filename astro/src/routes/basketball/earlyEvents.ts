/**
 * Page-side steps of /<mbb|wbb>/tournaments/early (a season's early-season tournaments) and /tournaments/early/<season>-<event>
 * (one event's brackets), behind 'bball-early-events' (ACC-2026-0526). The games are the schedule's noted ones up to January 9,
 * grouped by utils/earlyEvents.ts; the projections (rated_priors) and team ratings (team_strength) are the producer's, read the way
 * the team page reads them. The schedule is the page: its failed read is the 503. The other two only leave their columns blank.
 */
import type { AstroGlobal } from 'astro';
import { BASKETBALL } from '../../basketball/config';
import { NBA_READ_TIMEOUT_MS } from '../../resources/nbaGames';
import { retrieveRows, retrieveRowsFrom } from '../../resources/sdv';
import { earlyEvents, type EarlyEvent, type EventScheduleRow } from '../../utils/earlyEvents';
import { isFeatureEnabled } from '../../utils/features';
import { LEAGUES, leaguePath } from '../../utils/league';
import { playerCache, seasonCache, setCache, uncacheable } from './cache';
import type { CollegeLeague } from './runs';

const TTL = 6 * 60 * 60;
/** Before 2021-22 the notes give a campus game and a bracket game the same name, so a bracket can't be told from the schedule. */
export const EARLY_EVENTS_FIRST_SEASON = 2022;
const COLUMNS = 'id,game_date,date,status_type_name,status_type_completed,neutral_site,venue_full_name,notes_headline,home_id,home_abbreviation,home_display_name,home_score,away_id,away_abbreviation,away_display_name,away_score';

export interface EventRating { net: number; rank: number | null }
export interface EarlyEventsParams {
    league: CollegeLeague;
    season: number;
    seasons: number[];
    current: number;
    events: EarlyEvent[];
    /** by ESPN team id; empty when the read failed */
    ratings: Map<number, EventRating>;
}
export type EarlyEventsPrep = { notFound: true } | { unavailable: true } | EarlyEventsParams;
export type EarlyEventPrep = { notFound: true } | { unavailable: true } | (EarlyEventsParams & { event: EarlyEvent });

export const earlyEventsHref = (league: CollegeLeague, season: number, current: number) => leaguePath(league, '/tournaments/early') + (season === current ? '' : `?season=${season}`);
export const earlyEventHref = (league: CollegeLeague, season: number, slug: string) => leaguePath(league, `/tournaments/early/${season}-${slug}`);

const EVENT_ID = /^(\d{4})-([a-z0-9][a-z0-9-]{0,99})$/;
export function parseEventId(raw: string | undefined): { season: number; slug: string } | null {
    const m = EVENT_ID.exec(raw ?? '');
    return m ? { season: Number(m[1]), slug: m[2] } : null;
}

async function load(league: CollegeLeague, season: number): Promise<{ events: EarlyEvent[]; ratings: Map<number, EventRating>; whole: boolean }> {
    const s = String(season);
    const games = BASKETBALL[league].gamesSource;
    const [schedule, priors, strength] = await Promise.allSettled([
        retrieveRowsFrom<EventScheduleRow>(games, 'schedule', { season: s, season_type: '2', notes_headline__isnull: 'false', game_date__lt: `${season}-01-10`, select: COLUMNS, limit: '3000' }, TTL, true, NBA_READ_TIMEOUT_MS),
        retrieveRowsFrom<{ game_id: number | string; exp_home_margin: number | null }>(games, 'rated_priors', { season: s, select: 'game_id,home_team_id,exp_home_margin,result_vs_proj', limit: '8000' }, TTL, true),
        retrieveRows<{ team_id: number | string; adj_net_rtg: number | null; adj_net_rtg_rank: number | null }>(league, 'team_strength', { season: s, select: 'team_id,adj_net_rtg,adj_net_rtg_rank', limit: '1000' }, TTL, true),
    ]);
    if (schedule.status === 'rejected') throw schedule.reason;
    for (const [what, r] of [['projections', priors], ['team ratings', strength]] as const) if (r.status === 'rejected') console.error(`ERROR while loading the ${league} ${season} ${what} for the early-season tournaments: ${r.reason}`);
    const projected = new Map(priors.status === 'fulfilled' ? priors.value.flatMap((r) => (r.exp_home_margin == null ? [] : [[String(r.game_id), Number(r.exp_home_margin)] as const])) : []);
    const ratings = new Map(strength.status === 'fulfilled' ? strength.value.flatMap((r) => (r.adj_net_rtg == null ? [] : [[Number(r.team_id), { net: Number(r.adj_net_rtg), rank: r.adj_net_rtg_rank }] as const])) : []);
    return { events: earlyEvents(schedule.value, projected), ratings, whole: priors.status === 'fulfilled' && strength.status === 'fulfilled' };
}

function gate(Astro: AstroGlobal, league: CollegeLeague): boolean {
    Astro.locals.league = league;
    return isFeatureEnabled('bball-early-events', Astro.locals);
}
const listed = (league: CollegeLeague) => LEAGUES[league].seasons.filter((s) => s >= EARLY_EVENTS_FIRST_SEASON);

export async function prepareEarlyEvents(Astro: AstroGlobal, league: CollegeLeague): Promise<EarlyEventsPrep> {
    if (!gate(Astro, league)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const seasons = listed(league);
    const current = seasons[seasons.length - 1];
    const asked = Number(Astro.url.searchParams.get('season'));
    let season = seasons.includes(asked) ? asked : current;
    try {
        let read = await load(league, season);
        // before a new season's schedule is in, the bare page shows the last one
        const fellBack = read.events.length === 0 && !seasons.includes(asked) && seasons.length > 1;
        if (fellBack) read = await load(league, --season);
        if (read.whole && read.events.length) setCache(Astro, fellBack ? playerCache(league) : seasonCache(league));
        else uncacheable(Astro);
        return { league, season, seasons, current, events: read.events, ratings: read.ratings };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} early-season tournaments: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}

export async function prepareEarlyEvent(Astro: AstroGlobal, league: CollegeLeague): Promise<EarlyEventPrep> {
    const key = gate(Astro, league) ? parseEventId(Astro.params.id) : null;
    const seasons = listed(league);
    if (!key || !seasons.includes(key.season)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    try {
        const { events, ratings, whole } = await load(league, key.season);
        const event = events.find((e) => e.slug === key.slug);
        if (event && whole) setCache(Astro, seasonCache(league));
        else uncacheable(Astro);
        return event ? { league, season: key.season, seasons, current: seasons[seasons.length - 1], events, ratings, event } : { notFound: true };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} event ${Astro.params.id}: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
