/**
 * Page-side step of 'rankings-analytics' (S10): the free poll table of any week, the Movement, Volatility and GoP vs Polls
 * views of /rankings and the NFL's GoP Power Rankings at /nfl/rankings. The view, poll, season and week from the URL,
 * the reads and the cache policy run in the page frontmatter while the response headers are open. The middleware 404s /nfl/rankings while the flag is off.
 */
import type { AstroGlobal } from 'astro';
import { withDeadline } from '../resources/footballBestGames';
import { retrieveCfbRatingsByWeek, retrieveClosingLines, retrieveFpiByWeek, retrieveNflRatingsByWeek, retrievePolls, retrievePollSummaries } from '../resources/rankings';
import { carryAdminParams } from '../utils/adminView';
import { METRIC_YEAR } from '../utils/constants';
import { isFeatureEnabled } from '../utils/features';
import { LEAGUES } from '../utils/league';
import { MARKET_FIRST_SEASON, marketRanks, type MarketLine } from '../utils/marketRating';
import { POLL_RATINGS_FLAG, pollRatings, type FpiRank, type PollRatings } from '../utils/pollRatings';
import { keepPreviewSurface } from '../utils/preview';
import {
    POLL_KEYS, RANKINGS_FLAG, bumpSeries, comparePoll, compareWeeks, isFinal, parseRankingsView, pickPoll, pickSeries, pickWeek, pollChanges, pollTable, pollWeeks,
    powerRankings, rankingsHref, ratingWeeks, weekSlug, weeksByPoll,
    type BumpSeries, type CompareWeek, type Comparison, type Poll, type PollChange, type PollRow, type PollSummary, type PollWeek, type PowerRow, type RankingsView, type WeeksByPoll,
} from '../utils/rankings';
import { setCache, uncacheable } from './basketball/cache';

/** 'season' is a tag the ingest purge clears (utils/pagePurge.ts). */
export const RANKINGS_CACHE = { maxAge: 60 * 60, swr: 6 * 60 * 60, tags: ['season', 'rankings'] };

/** What a view draws; `empty` is a season (or a poll) without the rows for it yet. */
type RankingsData =
    | { view: 'movement'; weeks: PollWeek[]; series: BumpSeries[]; show: string; lines: BumpSeries[]; changes: PollChange[] }
    | { view: 'volatility'; summaries: PollSummary[] }
    /** `final`: the season has a final poll, which is never compared (utils/rankings.ts compareWeeks) */
    | { view: 'gop'; weeks: CompareWeek[]; week: CompareWeek; comparison: Comparison; final: boolean; ratings?: PollRatings }
    | { view: 'empty' };
export interface RankingsParams {
    view: Exclude<RankingsView, 'poll'>;
    season: number;
    seasons: number[];
    poll: Poll;
    /** the season's polls; all three when the read failed, so the select still works */
    polls: Poll[];
    /** null: the read failed, and the page says so */
    data: RankingsData | null;
}

/** One week's poll table, free: the owner's rule is that nobody pays to see a poll rank (2026-12-16). */
export interface PollTableParams {
    view: 'poll';
    season: number;
    seasons: number[];
    poll: Poll;
    polls: Poll[];
    weeks: WeeksByPoll;
    /** undefined: the season has no poll yet, or the read failed */
    week?: PollWeek;
    /** null: the read failed, and the page says so */
    rows: PollRow[] | null;
}

const failed = (Astro: AstroGlobal, what: string, e: unknown) => {
    console.error(`ERROR while reading ${what}: ${e}`);
    uncacheable(Astro);
    // an outage is a 503 monitoring can see; the page still renders its controls
    Astro.response.status = 503;
    Astro.response.headers.set('Retry-After', '60');
};
const seasonsOf = (league: 'cfb' | 'nfl') => LEAGUES[league].seasons.filter((y) => y <= METRIC_YEAR).toSorted((a, b) => b - a);
/** A rankings URL on the surface the request is on, with an admin's overrides. */
export const here = (Astro: AstroGlobal, href: string) => keepPreviewSurface(carryAdminParams(href, Astro.url.search), Astro.originPathname ?? Astro.url.pathname);
/** The asked season; null when the site has no such season of rankings. */
function askedSeason(raw: string | null, seasons: readonly number[]): number | null {
    if (!raw) return METRIC_YEAR;
    return /^\d{4}$/.test(raw) && seasons.includes(Number(raw)) ? Number(raw) : null;
}

/** null: today's poll table, which the page renders as it always has. */
export async function prepareRankings(Astro: AstroGlobal): Promise<null | { notFound: true } | { redirect: string } | RankingsParams | PollTableParams> {
    if (!isFeatureEnabled(RANKINGS_FLAG, Astro.locals)) return null;
    const query = Astro.url.searchParams;
    const view = parseRankingsView(query);
    if (view === 'poll' && !query.get('season') && !query.get('week')) return null;
    const asked = query.get('poll');
    // the polls table starts where the site's seasons do, in 2004
    const season = askedSeason(query.get('season'), LEAGUES.cfb.seasons);
    if (season === null) return { notFound: true };
    const askedPoll = pickPoll(POLL_KEYS, asked).poll!;
    // as the season boards: a season opens once its metrics are released
    if (season > METRIC_YEAR) return { redirect: here(Astro, rankingsHref({ view, poll: askedPoll })) };
    const seasons = seasonsOf('cfb');
    if (view === 'poll') return preparePollTable(Astro, season, seasons, askedPoll);
    try {
        const beside = view === 'gop' && isFeatureEnabled(POLL_RATINGS_FLAG, Astro.locals);
        const [rows, ratings, summaries, fpi, lines] = await Promise.all([
            view === 'volatility' ? [] : retrievePolls(season),
            view === 'gop' ? retrieveCfbRatingsByWeek(season) : [],
            view === 'volatility' ? retrievePollSummaries(season) : [],
            // the page is whole without ESPN's column, so its failed read costs the column, not the page
            beside ? retrieveFpiByWeek(season).catch((e): null => { console.error(`ERROR while reading the ${season} weekly FPI: ${e}`); return null; }) : ([] as FpiRank[]),
            // the market's column likewise: this season's lines and last season's (either one empty is a table being loaded, not a season without lines)
            beside && season >= MARKET_FIRST_SEASON ? Promise.all([season, season - 1].map(retrieveClosingLines)).then((both) => (both.every((l) => l.length) ? both : null)).catch((e): null => { console.error(`ERROR while reading the ${season} closing lines: ${e}`); return null; }) : ([[], []] as MarketLine[][]),
        ]);
        const polls = POLL_KEYS.filter((p) => (view === 'volatility' ? summaries : rows).some((r) => r.poll === p));
        const { poll, known } = pickPoll(polls, asked);
        const own = rows.filter((r) => r.poll === poll);
        let data: RankingsData = { view: 'empty' }, exact = known;
        if (poll && view === 'movement') {
            const series = bumpSeries(own);
            const picked = pickSeries(series, query.get('show'));
            exact &&= picked.known;
            data = { view, weeks: pollWeeks(own), series, show: picked.show, lines: picked.lines, changes: pollChanges(own) };
        } else if (poll && view === 'volatility') {
            data = { view, summaries: summaries.filter((s) => s.poll === poll).sort((a, b) => b.season_type - a.season_type || b.week - a.week) };
        } else if (poll && view === 'gop') {
            const weeks = compareWeeks(rows, ratings, poll);
            const picked = pickWeek(weeks, query.get('week'), weekSlug);
            exact &&= picked.known;
            exact &&= fpi !== null && lines !== null;
            if (picked.week) {
                const comparison = comparePoll(rows, ratings, picked.week);
                data = { view, weeks, week: picked.week, comparison, final: own.some(isFinal), ...(beside && { ratings: pollRatings(rows, fpi ?? [], season, picked.week, comparison, marketRanks(lines?.[0] ?? [], lines?.[1] ?? [], picked.week.through)) }) };
            }
        }
        // neither an empty season nor the stand-in for a poll, week or team it does not have is kept
        if (exact && data.view !== 'empty') setCache(Astro, RANKINGS_CACHE);
        else uncacheable(Astro);
        return { view, season, seasons, poll: poll ?? askedPoll, polls: polls.length ? polls : POLL_KEYS, data };
    } catch (e) {
        failed(Astro, `the ${season} rankings ${view} view`, e);
        return { view, season, seasons, poll: askedPoll, polls: POLL_KEYS, data: null };
    }
}

async function preparePollTable(Astro: AstroGlobal, season: number, seasons: number[], askedPoll: Poll): Promise<PollTableParams> {
    const query = Astro.url.searchParams;
    try {
        const all = await retrievePolls(season);
        const weeks = weeksByPoll(all);
        const polls = POLL_KEYS.filter((p) => weeks[p]);
        const { poll, known } = pickPoll(polls, query.get('poll'));
        const { week, known: exact } = pickWeek(poll ? weeks[poll]! : [], query.get('week'), weekSlug);
        // as the other views: an empty season and the stand-in for a poll or week it does not have are never kept
        if (week && known && exact) setCache(Astro, RANKINGS_CACHE);
        else uncacheable(Astro);
        return { view: 'poll', season, seasons, poll: poll ?? askedPoll, polls: polls.length ? polls : POLL_KEYS, weeks, week, rows: week ? pollTable(all, week) : [] };
    } catch (e) {
        failed(Astro, `the ${season} poll table`, e);
        return { view: 'poll', season, seasons, poll: askedPoll, polls: POLL_KEYS, weeks: {}, rows: null };
    }
}

/**
 * The seasons and weeks today's poll table can go back to; null with the flag off, when nothing is read. The table is ESPN's
 * and never waits long for them: without them (`weeks` empty) it still renders, and the page keeps it a minute. A read past
 * the deadline finishes after the response, so the next render finds it in KV.
 */
export async function pollPicker(Astro: AstroGlobal): Promise<null | { seasons: number[]; weeks: WeeksByPoll }> {
    if (!isFeatureEnabled(RANKINGS_FLAG, Astro.locals)) return null;
    const seasons = seasonsOf('cfb');
    const read = retrievePolls(METRIC_YEAR);
    Astro.locals.cfContext?.waitUntil?.(read.catch(() => {}));
    try {
        return { seasons, weeks: weeksByPoll(await withDeadline(read, 3000, 'the poll weeks')) };
    } catch (e) {
        console.error(`ERROR while reading the ${METRIC_YEAR} poll weeks: ${e}`);
        return { seasons, weeks: {} };
    }
}

export interface PowerRankingsParams {
    season: number;
    seasons: number[];
    weeks: number[];
    /** undefined before the season's first ranking, or when the read failed */
    week?: number;
    /** null: the read failed, and the page says so */
    rows: PowerRow[] | null;
}

export async function preparePowerRankings(Astro: AstroGlobal): Promise<{ notFound: true } | { redirect: string } | PowerRankingsParams> {
    const query = Astro.url.searchParams;
    const season = askedSeason(query.get('season'), LEAGUES.nfl.seasons);
    if (season === null) return { notFound: true };
    if (season > METRIC_YEAR) return { redirect: here(Astro, '/nfl/rankings') };
    const seasons = seasonsOf('nfl');
    try {
        const ratings = await retrieveNflRatingsByWeek(season);
        const weeks = ratingWeeks(ratings);
        const { week, known } = pickWeek(weeks, query.get('week'));
        if (known && week !== undefined) setCache(Astro, RANKINGS_CACHE);
        else uncacheable(Astro);
        return { season, seasons, weeks, week, rows: week === undefined ? [] : powerRankings(ratings, week) };
    } catch (e) {
        failed(Astro, `the ${season} GoP Power Rankings`, e);
        return { season, seasons, weeks: [], rows: null };
    }
}
