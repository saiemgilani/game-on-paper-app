/** Page-side step of the metric pages ('metric-pages', utils/metricPages.ts): what the address asks for, the reads and the cache policy. */
import type { AstroGlobal } from 'astro';
import { retrieveAllTimePlayerSeasons, retrieveTeamSummaries, sdvIngestStamp, sdvPin, type SummaryType } from '../resources/sdv';
import { retrieveSeasonConferences } from '../resources/sdv/teamSeason';
import { retrieveTeamLeaders } from '../resources/teamLeaders';
import { rankedPlayerRows } from '../utils/boardRows';
import { keepRow, type ConferenceOption } from '../utils/conferenceFilter';
import { conferenceFromSlug } from '../utils/conferenceHub';
import { freshnessStamp } from '../utils/freshness';
import { LEAGUES } from '../utils/league';
import { hasAllTime, metricPage, metricPagePath, metricRows, metricSeasons, type MetricPage, type MetricRow } from '../utils/metricPages';
import { playerBoardSort } from '../utils/players';
import { PLUS_TEASER_ROWS } from '../utils/plus';
import type { FootballLeague } from '../utils/teamLeaders';
import { ALL_TIME_CACHE } from './allTime';
import { setCache, uncacheable } from './basketball/cache';
import { readPlayerRows } from './leaderboards';

/** The rows of the season's own board on the metric's front page. */
const HUB_ROWS = 10;

interface Common { league: FootballLeague; page: MetricPage; seasons: number[]; stamp: ReturnType<typeof freshnessStamp> | null }
export type MetricPageLoad =
    | { view: 'index'; league: FootballLeague }
    | Common & { view: 'hub'; season: number; rows: MetricRow[] | null; teams: number; best: MetricRow[] | null }
    | Common & { view: 'board'; season: number; rows: MetricRow[] | null; all: MetricRow[]; teams: number; conference: ConferenceOption | null; conferences: ConferenceOption[] };

const failed = (Astro: AstroGlobal): void => {
    uncacheable(Astro);
    Astro.response.status = 503;
    Astro.response.headers.set('Retry-After', '60');
};

/** A season's rows, best first; null when the read failed, which for these tables is also what an empty answer means. */
async function seasonRows(p: MetricPage, league: FootballLeague, season: number, conference: ConferenceOption | null, pin: ReturnType<typeof sdvPin>): Promise<MetricRow[] | null> {
    if (p.kind === 'team') {
        const rows = await retrieveTeamSummaries({ season, columns: [p.metric], league, pin }) as unknown as MetricRow[];
        return rows.length ? metricRows(p, rows) : null;
    }
    const filter = conference ? { conference } : {};
    const { ranked } = playerBoardSort(p.category, p.metric, false, false);
    const rows = await readPlayerRows(league, season, p.category, p.metric, filter, false, false, pin) as unknown as MetricRow[];
    return rows.length ? metricRows(p, rankedPlayerRows(rows, p.metric, ranked)) : null;
}

/** `null`: no such page. A Response: the address moved. */
export async function prepareMetricPage(Astro: AstroGlobal, league: FootballLeague): Promise<MetricPageLoad | Response | null> {
    Astro.locals.league = league;
    const [slug, year, where, ...rest] = (Astro.params.path ?? '').split('/').filter(Boolean);
    if (rest.length) return null;
    if (slug === undefined) {
        setCache(Astro, ALL_TIME_CACHE);
        return { view: 'index', league };
    }
    const page = metricPage(slug);
    if (!page) return null;
    const seasons = metricSeasons(page, league);
    if (year !== undefined && !(/^\d{4}$/.test(year) && seasons.includes(Number(year)))) {
        // a season this one stat lacks (the metric menu keeps the season): the stat's own page, which says which it lacks
        return /^\d{4}$/.test(year) && Number(year) <= seasons[0] && LEAGUES[league].seasons.includes(Number(year))
            ? Astro.redirect(metricPagePath(league, slug) + Astro.url.search, 302) : null;
    }

    const table = page.kind === 'team' ? 'team_summaries' : page.category;
    const pin = sdvPin(await sdvIngestStamp(league, table));
    const stampNow = () => (pin?.held ? freshnessStamp(pin.version) : null);

    if (year === undefined) {
        const season = seasons[0];
        const [rows, best] = await Promise.all([
            seasonRows(page, league, season, null, pin),
            !hasAllTime(page, league) ? [] : (page.kind === 'team' ? retrieveTeamLeaders(league, page.metric, { kind: 'all-time' }, pin)
                : retrieveAllTimePlayerSeasons({ category: page.category as SummaryType, metric: page.metric, league, pin })) as Promise<MetricRow[] | null>,
        ]);
        if (!rows || !best) failed(Astro);
        else if (pin?.held === false) uncacheable(Astro);
        else setCache(Astro, ALL_TIME_CACHE);
        return {
            view: 'hub', league, page, seasons, season, stamp: stampNow(), teams: rows?.length ?? 0,
            rows: rows?.slice(0, HUB_ROWS) ?? null, best: best ? metricRows(page, best).slice(0, PLUS_TEASER_ROWS) : null,
        };
    }

    const season = Number(year);
    const conferences = await retrieveSeasonConferences(season, league);
    const conference = conferences.find((c) => c.slug === where) ?? null;
    if (where !== undefined && !conference && conferences.length) {
        // a conference that did not play that season (the season menu keeps the conference): the season's whole board
        return conferenceFromSlug(where) ? Astro.redirect(metricPagePath(league, slug, season) + Astro.url.search, 302) : null;
    }
    // no options and a conference asked for: the whole board under a conference's address would be wrong, so nothing is read
    const all = where !== undefined && !conference ? null : await seasonRows(page, league, season, conference, pin);
    if (!all) failed(Astro);
    else if (!conferences.length || pin?.held === false) uncacheable(Astro);
    else setCache(Astro, ALL_TIME_CACHE);
    // the player reads are the conference's own; a season's teams are read whole, for the ranks' shade and the averages
    const rows = all && conference && page.kind === 'team' ? all.filter(keepRow({ conference }, season)) : all;
    return { view: 'board', league, page, seasons, season, stamp: stampNow(), all: all ?? [], teams: all?.length ?? 0, rows, conference, conferences };
}
