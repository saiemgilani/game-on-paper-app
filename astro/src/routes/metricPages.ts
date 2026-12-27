/** Page-side step of the metric pages ('metric-pages', utils/metricPages.ts): what the address asks for, the read and the cache policy. */
import type { AstroGlobal } from 'astro';
import { retrieveAllTimePlayerSeasons, sdvIngestStamp, sdvPin, type SummaryType } from '../resources/sdv';
import { retrieveTeamLeaders } from '../resources/teamLeaders';
import { carryAdminParams } from '../utils/adminView';
import { freshnessStamp } from '../utils/freshness';
import { hasAllTime, metricBoardPath, metricPage, metricPagePath, metricRows, metricSeasons, type MetricPage, type MetricRow } from '../utils/metricPages';
import { LEAGUES } from '../utils/league';
import { PLUS_TEASER_ROWS } from '../utils/plus';
import type { FootballLeague } from '../utils/teamLeaders';
import { ALL_TIME_CACHE } from './allTime';
import { setCache, uncacheable } from './basketball/cache';

export type MetricPageLoad =
    | { view: 'index'; league: FootballLeague }
    | { view: 'hub'; league: FootballLeague; page: MetricPage; seasons: number[]; stamp: ReturnType<typeof freshnessStamp> | null; /** null when the read failed; empty for a stat with no all-time board */ best: MetricRow[] | null };

/** `null`: no such page. A Response: the address moved. */
export async function prepareMetricPage(Astro: AstroGlobal, league: FootballLeague): Promise<MetricPageLoad | Response | null> {
    Astro.locals.league = league;
    const [slug, year, ...rest] = (Astro.params.path ?? '').split('/').filter(Boolean);
    if (slug === undefined) {
        setCache(Astro, ALL_TIME_CACHE);
        return { view: 'index', league };
    }
    const page = metricPage(slug);
    if (!page) return null;
    const seasons = metricSeasons(page, league);
    if (year !== undefined) {
        // the season and conference pages of the first preview: the leaderboard is that table, and a season the stat lacks has none
        const season = Number(year);
        if (rest.length > 1 || !/^\d{4}$/.test(year) || season > seasons[0] || !LEAGUES[league].seasons.includes(season)) return null;
        return Astro.redirect(carryAdminParams(seasons.includes(season) ? metricBoardPath(page, league, season) : metricPagePath(league, slug), Astro.url.search), 302);
    }
    if (!hasAllTime(page, league)) {
        setCache(Astro, ALL_TIME_CACHE);
        return { view: 'hub', league, page, seasons, stamp: null, best: [] };
    }
    const pin = sdvPin(await sdvIngestStamp(league, page.kind === 'team' ? 'team_summaries' : page.category));
    const best = await (page.kind === 'team' ? retrieveTeamLeaders(league, page.metric, { kind: 'all-time' }, pin)
        : retrieveAllTimePlayerSeasons({ category: page.category as SummaryType, metric: page.metric, league, pin })) as MetricRow[] | null;
    if (!best) {
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
    } else if (pin?.held === false) uncacheable(Astro);
    else setCache(Astro, ALL_TIME_CACHE);
    return { view: 'hub', league, page, seasons, stamp: pin?.held ? freshnessStamp(pin.version) : null, best: best && metricRows(page, best).slice(0, PLUS_TEASER_ROWS) };
}
