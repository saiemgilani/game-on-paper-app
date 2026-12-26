/**
 * Page-side step of /<nba|wnba>/players/ratings ('bball-past-ratings', ACC-2026-0426): ?season= (END year), ?date= (a day; the rating date in
 * force on it) and ?sort=. The ratings follow 'bball-current-impact' / 'wnba-current-impact', which Plus sells once 'gop-plus' launches: a
 * viewer they are locked for gets the Plus card and no read.
 */
import type { AstroGlobal } from 'astro';
import { listedSeasons } from '../../basketball/config';
import type { ProLeague } from '../../features/playoffPicture/basketball/standings';
import { currentImpactFlag, hasCurrentImpact, retrieveImpactDates, retrieveImpactOn, retrieveLatestImpact, retrieveRatedPlayers } from '../../resources/currentImpact';
import { IMPACT_FLOOR } from '../../resources/leaderboards';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import { dateInForce, defaultDate, floorOn, PAST_SORTS, pastRatings, type PastLine, type PastSort } from '../../utils/pastRatings';
import { seasonCache, setCache, uncacheable } from './cache';

/** Rows the page prints. */
export const PAST_ROWS = 100;
export interface PastRatingsParams {
    league: ProLeague; season: number; /** newest first */ seasons: number[]; /** the newest season with ratings */ current: number;
    /** the season's rating dates, oldest first */ dates: string[]; date: string; /** the date the season's bare link opens on */ opens: string;
    /** offensive possessions a ranked player had by the date */ floor: number;
    sort: PastSort; rows: PastLine[]; ranked: number;
    /** the latest rating date of all; null when it is the one shown */ latest: string | null;
}
export type PastRatingsPrep = { notFound: true } | { locked: true } | { unavailable: true } | PastRatingsParams;

export async function preparePastRatings(Astro: AstroGlobal, league: ProLeague): Promise<PastRatingsPrep> {
    Astro.locals.league = league;
    const flag = currentImpactFlag(league);
    if (!isFeatureEnabled('bball-past-ratings', Astro.locals) || !isFlagLive(flag, Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (!isFeatureEnabled(flag, Astro.locals)) return { locked: true };
    try {
        let seasons = listedSeasons(league).filter((s) => hasCurrentImpact(league, s)).reverse();
        let newest = await retrieveLatestImpact(league, seasons[0]);
        // before opening night the newest season has no ratings yet
        if (!newest) { seasons = seasons.slice(1); newest = await retrieveLatestImpact(league, seasons[0]); }
        if (!newest?.rows.length) throw new Error('no ratings in the last two seasons');
        const current = seasons[0], asked = Number(Astro.url.searchParams.get('season'));
        const season = seasons.includes(asked) ? asked : current;
        const last = season === current ? newest : await retrieveLatestImpact(league, season);
        if (!last?.rows.length) throw new Error(`no ratings for ${season}`);
        // a day published between the two reads waits for the next render, so no date is newer than "now"
        const dates = (await retrieveImpactDates(league, season, last.rows)).filter((d) => d <= last.asOf);
        const day = Astro.url.searchParams.get('date') ?? '', opens = defaultDate(dates);
        const date = /^\d{4}-\d\d-\d\d$/.test(day) ? dateInForce(dates, day) : opens;
        const sorted = Astro.url.searchParams.get('sort') ?? '', sort: PastSort = Object.hasOwn(PAST_SORTS, sorted) ? sorted as PastSort : 'net';
        const [then, named, opening] = await Promise.all([
            date === last.asOf ? last.rows : retrieveImpactOn(league, season, date), retrieveRatedPlayers(league, season),
            season === current ? dates[0] : retrieveImpactDates(league, current, newest.rows).then((d) => d[0]),
        ]);
        if (!then.length || !named.length) throw new Error(`no players on ${date}`);
        const floor = floorOn(IMPACT_FLOOR[league], dates[0], date), isLatest = date === newest.asOf;
        const all = pastRatings({ rows: then, floor }, named, isLatest ? null : { rows: newest.rows, floor: floorOn(IMPACT_FLOOR[league], opening, newest.asOf) }, sort);
        setCache(Astro, seasonCache(league));
        return { league, season, seasons, current, dates, date, opens, floor, sort, rows: all.slice(0, PAST_ROWS), ranked: all.length, latest: isLatest ? null : newest.asOf };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ratings by date: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
