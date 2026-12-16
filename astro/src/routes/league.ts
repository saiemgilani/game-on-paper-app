/**
 * Page-side step of the league small multiples (S11, 'league-multiples'): `/charts/league` and the `/nfl` twin. The
 * season, conference and metric from the URL, the reads and the cache policy run in the page frontmatter while the
 * response headers are open; both leagues render components/routes/LeagueMultiplesRoute.astro. The middleware 404s both
 * paths while the flag is off (utils/multiples.ts isMultiplesPath).
 */
import type { AstroGlobal } from 'astro';
import { retrieveMultiples, type TeamColors } from '../resources/multiples';
import { carryAdminParams } from '../utils/adminView';
import { conferenceSlug, type ConferenceOption } from '../utils/conferenceFilter';
import { METRIC_YEAR } from '../utils/constants';
import { LEAGUES } from '../utils/league';
import { buildMultiples, multiplesHref, parseMetric, pickConference, seasonConferences, type Multiples, type MultiplesLeague, type MultiplesMetric } from '../utils/multiples';
import { keepPreviewSurface } from '../utils/preview';
import { setCache, uncacheable } from './basketball/cache';

export interface MultiplesParams {
    league: MultiplesLeague;
    season: number;
    metric: MultiplesMetric;
    conferences: ConferenceOption[];
    /** absent when the read failed */
    conference?: ConferenceOption;
    /** the URL's own conference, which the links keep when the read failed */
    asked: string;
    /** null: the read failed, and the page says so */
    charts: Multiples | null;
    colors: TeamColors;
}
export type MultiplesPrep = { redirect: string } | { notFound: true } | MultiplesParams;

/** 'season' is a tag the ingest purge clears (utils/pagePurge.ts). Set here, or the /charts route rule would hold the page three days. */
export const MULTIPLES_CACHE = { maxAge: 60 * 60, swr: 6 * 60 * 60, tags: ['season'] };

export async function prepareMultiples(Astro: AstroGlobal, league: MultiplesLeague): Promise<MultiplesPrep> {
    Astro.locals.league = league;
    const query = Astro.url.searchParams;
    const metric = parseMetric(query.get('metric'));
    const asked = conferenceSlug(query.get('conference') ?? '');
    const year = query.get('season') || String(METRIC_YEAR);
    const season = Number(year);
    if (!/^\d{4}$/.test(year) || !LEAGUES[league].seasons.includes(season)) return { notFound: true };
    // as the season boards: a season opens once its metrics are released
    if (season > METRIC_YEAR) {
        const href = carryAdminParams(multiplesHref(league, { season: METRIC_YEAR, conference: asked, metric }), Astro.url.search);
        return { redirect: keepPreviewSurface(href, Astro.originPathname ?? Astro.url.pathname) };
    }
    try {
        const { splits, teams, colors } = await retrieveMultiples(league, season);
        const conferences = seasonConferences(league, teams);
        const { conference, known } = pickConference(conferences, asked);
        if (!conference) throw new Error(`no ${league} conferences for ${season}`);
        const charts = buildMultiples(splits, teams, conference, metric, league);
        // not kept: an empty season, the stand-in for a made-up conference, and a page whose colors read failed, which
        // would hold every team in one blue for hours
        if (known && charts.weeks.length > 0 && Object.keys(colors).length > 0) setCache(Astro, MULTIPLES_CACHE);
        else uncacheable(Astro);
        return { league, season, metric, conferences, conference, asked, charts, colors };
    } catch (e) {
        console.error(`ERROR while reading the ${league} ${season} league charts: ${e}`);
        uncacheable(Astro);
        // an outage is a 503 monitoring can see; the page still renders its controls
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return { league, season, metric, conferences: [], asked, charts: null, colors: {} };
    }
}
