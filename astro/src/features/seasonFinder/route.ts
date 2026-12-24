/**
 * Page-side step of the season finders (ACC-2026-0373): Season Finder (`/search/seasons`, players, 'season-finder-v2') and Team
 * Season Finder (`/search/team-seasons`, 'team-season-finder'), each with an /nfl twin. The search comes from the URL
 * (filters.ts), the rows from sdv-db's GraphQL API (data.ts). No search, no read: the page shows the form. While 'gop-plus' is
 * on both are Plus pages (utils/plus.ts): the middleware sends a viewer without Plus to the Plus card before this runs.
 * The same options and limiter serve the CSV routes (pages/plus/export/[league]/*-seasons.csv.ts through csv.ts).
 */
import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';
import type { AstroGlobal } from 'astro';
import { isFeatureEnabled } from '../../utils/features';
import { carryAdminParams } from '../../utils/adminView';
import { LEAGUES, leaguePath } from '../../utils/league';
import { keepPreviewSurface } from '../../utils/preview';
import { setNoindex } from '../../utils/seo';
import { clientIp, rateKey } from '../../utils/telemetry';
import { playerCache, setCache, uncacheable } from '../../routes/basketball/cache';
import { finderTeams, type FinderTeam } from '../gameFinder/route';
import { runSeasonFinder, type FinderResult } from './data';
import { ASK_MAX, ASK_PARAM, askSeasonFinder, type SeasonAsk } from './ask';
import { LEFT_OUT } from './read';
import { isSearch, parseSeasonFinder, seasonFinderSearch, type FinderKind, type FinderLeague, type FinderOptions, type SeasonFinderFilter } from './filters';

export const FINDER_FLAG = { player: 'season-finder-v2', team: 'team-season-finder' } as const;
/** The question box above both forms (ask.ts). */
export const ASK_FLAG = 'season-finder-ask';
/** The sentence above the table that answers it (answer.ts). */
export const ANSWER_FLAG = 'season-finder-answers';
/** Reading a question with a Claude model when the rules fall short, for admins while it is tested (read.ts, pages/api/season-read.ts). */
export const AI_READ_FLAG = 'season-finder-ai-read';
/** `by=ai`: the link's own search is what a model read in `ask`; `unused` is the question's words it said the form can't express. */
export const BY_PARAM = 'by', UNUSED_PARAM = 'unused';
/** `all=1`: a search over every season, which the form alone never runs. A table's own links carry it when the question had no value or season. */
export const ALL_PARAM = 'all';
export const FINDER_PATH = { player: '/search/seasons', team: '/search/team-seasons' } as const;
/** The first season the API's season tables hold. */
const FIRST_SEASON: Record<FinderLeague, number> = { cfb: 2004, nfl: 2002 };

export interface FinderSetup { options: FinderOptions; teams: FinderTeam[]; current: number }

export function finderSetup(kind: FinderKind, league: FinderLeague): FinderSetup {
    const seasons = LEAGUES[league].seasons.filter((s) => s >= FIRST_SEASON[league]);
    const teams = finderTeams(league);
    return { options: { kind, league, seasons, teamIds: teams.map((t) => t.id) }, teams, current: seasons[seasons.length - 1] };
}

let warnedNoLimiter = false;
/**
 * Whether this visitor is over 30 searches a minute (FINDER_RATE, wrangler.jsonc), pages and CSVs together: per subscriber, or
 * per address while the finder has no sign-in in front of it. A missing binding or a limiter error lets the search through.
 */
export async function finderLimited(headers: Headers, email: string | undefined): Promise<boolean> {
    const rate = (env as unknown as { FINDER_RATE?: RateLimit }).FINDER_RATE;
    if (!rate) {
        if (!warnedNoLimiter) { warnedNoLimiter = true; console.warn('FINDER_RATE binding missing: finder searches are not rate limited'); }
        return false;
    }
    const ip = clientIp(headers);
    const who = email ?? (ip ? rateKey(ip) : null);
    if (!who) return false;
    try { return !(await rate.limit({ key: `finder:${who}` })).success; }
    catch (e) { console.warn(`finder limiter failed open: ${e}`); return false; }
}

/** The redirect a page returns has headers of its own: what uncacheable() set on the page's is not on it. */
export function askRedirect(to: Response): Response {
    to.headers.set('Cache-Control', 'no-store');
    return to;
}

export interface SeasonFinderPrep extends FinderSetup {
    filter: SeasonFinderFilter;
    /** the search's own shortest query, '' for the bare form */
    search: string;
    /** null: nothing was searched (or the read failed, see problem) */
    result: FinderResult | null;
    /** why a search has no answer: over the rate limit, or the API did not answer */
    problem: 'limited' | 'unavailable' | null;
    /** null without the question box; `text` is '' until something is asked */
    ask: { text: string; read: Pick<SeasonAsk, 'understood' | 'ignored'> | null; ai: boolean; canTryAi: boolean } | null;
}

export async function prepareSeasonFinder(Astro: AstroGlobal, kind: FinderKind, league: FinderLeague): Promise<{ notFound: true } | { redirect: string } | SeasonFinderPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled(FINDER_FLAG[kind], Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const setup = finderSetup(kind, league);
    const params = Astro.url.searchParams;
    const asking = isFeatureEnabled(ASK_FLAG, Astro.locals);
    const text = asking ? (params.get(ASK_PARAM) ?? '').trim().slice(0, ASK_MAX) : '';
    // a model's reading is the link's own search (pages/api/season-read.ts); the question is only shown with it
    // admins only, like the reader: anyone can write such a link, and it says a model read the question
    const ai = text !== '' && params.get(BY_PARAM) === 'ai' && Astro.locals.adminAuthed === true && isFeatureEnabled(AI_READ_FLAG, Astro.locals);
    // only the question's own words, or the reader's note that it left something out, can be shown as unused
    const unused = (params.get(UNUSED_PARAM) ?? '').split('|').filter((w) => w && (w === LEFT_OUT || text.toLowerCase().includes(w.toLowerCase())));
    const read = !text ? null : ai ? { kind, league, filter: parseSeasonFinder(params, setup.options), understood: true, ignored: unused }
        : askSeasonFinder(text, { kind, league }, finderSetup);
    // "NFL teams with ..." asked on the college player page: the page that answers it, which reads the question again
    if (read?.understood && (read.kind !== kind || read.league !== league)) {
        const open = isFeatureEnabled(FINDER_FLAG[read.kind], Astro.locals) && (read.kind === 'team' || isFeatureEnabled('stat-search', Astro.locals)) && (read.league === 'cfb' || isFeatureEnabled(read.league, Astro.locals));
        if (open) {
            uncacheable(Astro);
            const to = keepPreviewSurface(leaguePath(read.league, FINDER_PATH[read.kind]), Astro.originPathname ?? Astro.url.pathname);
            return { redirect: carryAdminParams(`${to}?${new URLSearchParams({ [ASK_PARAM]: text })}`, Astro.locals.adminAuthed === true ? Astro.url.search : '') };
        }
        read.understood = false;
    }
    const filter = read?.understood ? read.filter : parseSeasonFinder(params, setup.options);
    const search = seasonFinderSearch(filter, setup.options);
    const everySeason = asking && params.get(ALL_PARAM) === '1';
    // the bare form is a page; the searches are endless near-duplicates of each other
    if (search || text || everySeason) setNoindex(Astro);
    const page = { ...setup, filter, search, result: null, problem: null, ask: asking ? { text, read, ai, canTryAi: !ai && !!read && (!read.understood || read.ignored.length > 0) && Astro.locals.adminAuthed === true && isFeatureEnabled(AI_READ_FLAG, Astro.locals) && !!getSecret('ANTHROPIC_API_KEY') } : null };
    if (!isSearch(filter, setup.options.seasons) && !read?.understood && !everySeason) {
        setCache(Astro, playerCache(league));
        return page;
    }
    const failed = (problem: 'limited' | 'unavailable', status: number): SeasonFinderPrep => {
        uncacheable(Astro);
        Astro.response.status = status;
        Astro.response.headers.set('Retry-After', '60');
        return { ...page, problem };
    };
    if (await finderLimited(Astro.request.headers, Astro.locals.plus?.email)) return failed('limited', 429);
    let result: FinderResult;
    try {
        result = await runSeasonFinder(filter, { kind, league, current: setup.current });
    } catch (e) {
        console.error(`season finder ${league} ${kind}: ${e}`);
        return failed('unavailable', 503);
    }
    // an earlier answer stands in while the API is down: the next request should ask again
    if (result.stale) uncacheable(Astro);
    else setCache(Astro, playerCache(league));
    return { ...page, result };
}
