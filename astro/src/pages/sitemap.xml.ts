import type { APIRoute } from 'astro';
import { retrieveAllTeams } from '../utils/teams';
import { winPathSeasons } from '../utils/winPath';
import { AVAILABLE_SEASONS, CFB_FLAGGED_TEAM_CATEGORIES, CURRENT_YEAR, METRIC_YEAR, NFL_FLAGGED_TEAM_CATEGORIES, teamCategoryFirstSeason } from '../utils/constants';
import { BASKETBALL_LEAGUES, LEAGUES, leaguePath, nflPostseasonWeeks, teamCategoriesFor } from '../utils/league';
import { LEADERBOARD_CATEGORIES, PLAYER_LEADERBOARD_CATEGORIES } from '../utils/seo';
import { TERM_PAGES_FLAG, glossaryTerms, termIndexed, termPath } from '../utils/glossaryTerms';
import { GUIDES, guidePath } from '../utils/guides';
import { METRIC_PAGES, metricPagePath } from '../utils/metricPages';
import { USAGE, USAGE_FIRST_SEASON } from '../utils/usageBoard';
import { FLAGS } from '../utils/features';
import { NGS_BOARDS, NGS_FIRST_SEASON } from '../utils/ngs';
import { BASKETBALL, basketballPages, hasTeamPages } from '../basketball/config';
import { COACH_BOARD_SLUGS } from '../utils/coaches';
import { seasonLastmod, urlsetXml, type SitemapEntry } from '../utils/sitemap';
import { CONFERENCE_LINES } from '../utils/conferenceLadder';
import { hubPath } from '../utils/conferenceHub';
import { PLAYER_LISTS } from '../utils/playerLists';
import { isPlusGatedPage, isPlusPageWithheld, PLUS_NFL_TEAM_BOARDS, PLUS_ON_SALE_SINCE, PLUS_TEAM_BOARDS, plusTeaserPage } from '../utils/plus';
import { BBALL_ALL_TIME_CATEGORIES, BBALL_ALL_TIME_FLAG } from '../utils/bballAllTime';

// Once 'gop-plus' is on, a crawler on a Plus board (the Usage boards and the Form page too) gets the redirect to the Plus card, so the board leaves the sitemap;
// with 'plus-teasers' on too it gets the teaser, a 200 that can rank (utils/plus.ts plusTeaserPage), so the board stays
const plusRedirects = (): boolean => FLAGS['gop-plus'] === 'on' && FLAGS['plus-teasers'] !== 'on';
const plusGatesTeamBoard = (c: string): boolean => plusRedirects() && (PLUS_TEAM_BOARDS as readonly string[]).includes(c);
// A finished season's page is pinned to a date long past (seasonLastmod), which tells a crawler to keep its copy. A Plus board's
// became a teaser the day Plus went on sale, so it carries that day: the copy to replace is the whole board
const boardLastmod = (year: number, gated: boolean): string => {
    const frozen = seasonLastmod(year);
    return gated && FLAGS['gop-plus'] === 'on' && PLUS_ON_SALE_SINCE && PLUS_ON_SALE_SINCE > frozen ? PLUS_ON_SALE_SINCE : frozen;
};
// a Usage board while free; once 'gop-plus' is on, a crawler gets only this season's (the teaser is the default view, owner
// 2026-12-12: another season redirects there, utils/plus.ts plusTeaserDefault)
/** A page Plus holds with nothing for a crawler to read: it answers with the way to the Plus card, not a teaser of its own. */
const plusOnly = (): ((loc: string) => boolean) => {
    if (FLAGS['gop-plus'] !== 'on') return () => false;
    const states = { flagOverrides: Object.fromEntries(Object.entries(FLAGS).map(([f, state]) => [f, state === 'on'])) };
    return (loc) => {
        const [path, search] = loc.split('?'), query = new URLSearchParams(search);
        return isPlusGatedPage(path, states, query) && !plusTeaserPage(path, states, query);
    };
};
const usageInSitemap = (year: number): boolean => FLAGS['usage-leaderboard'] === 'on' && !plusRedirects() && year >= USAGE_FIRST_SEASON
    && (FLAGS['gop-plus'] !== 'on' || year === METRIC_YEAR);

// Prerendered: this is built once at deploy time from local data (teams.json +
// the season list) and costs nothing to serve. Deliberately makes no network
// calls -- a sitemap that fetched schedules would itself become a load source
// every time a crawler asked for it. The pages that need the Data API's ids
// (players) get their own files, listed beside this one in /sitemap-index.xml.
// `lastmod` is the whole point of this file: see `seasonLastmod` in utils/sitemap.
export const prerender = true;

function buildEntries(): SitemapEntry[] {
    const today = new Date().toISOString().slice(0, 10);
    // This file is prerendered -- there is no viewer to hold a preview cookie --
    // so the NFL is advertised only once the 'nfl' flag is public; until then
    // every /nfl URL is a 404 and a sitemap must never list one.
    const nflPublic = FLAGS['nfl'] === 'on';
    // Same rule for each basketball league (the loop below) and the head-coach boards: a gated
    // route answers 404, so no URL is listed until its flag is public.
    // Player pages (`/players/<espn id>` and the /nfl twin, per season) are NOT
    // here: their ids are only in the Data API, which this prerendered file never
    // calls. They are the paginated `/sitemap-players-*.xml` files that
    // /sitemap-index.xml lists, under the same flag rule.
    const out: SitemapEntry[] = [
        { loc: '/', lastmod: today, changefreq: 'hourly', priority: '1.0' },
        ...(nflPublic ? [
            { loc: '/nfl', lastmod: today, changefreq: 'hourly', priority: '0.8' },
            { loc: '/nfl/charts/trends', lastmod: today, changefreq: 'weekly', priority: '0.5' },
            { loc: '/nfl/charts/builder', lastmod: today, changefreq: 'weekly', priority: '0.5' },
            { loc: '/nfl/data-sources', lastmod: today, changefreq: 'monthly', priority: '0.4' }, // server-rendered: no trailing slash
        ] : []),
        // Trailing slashes are load-bearing: prerendered routes 307 to the
        // slashed form, and advertising a redirect wastes the crawl budget this
        // file exists to protect. Verified per-URL against production.
        { loc: '/teams/', lastmod: today, changefreq: 'weekly', priority: '0.7' },
        { loc: '/rankings/', lastmod: today, changefreq: 'weekly', priority: '0.6' },
        ...(FLAGS['playoff-projection'] === 'on' ? [{ loc: '/playoff', lastmod: today, changefreq: 'daily', priority: '0.6' }] : []),
        { loc: '/standings/', lastmod: today, changefreq: 'weekly', priority: '0.6' },
        { loc: '/glossary/', lastmod: today, changefreq: 'monthly', priority: '0.5' },
        // a page per term (server-rendered: no trailing slash), once public; a short definition's page is noindex
        ...(FLAGS[TERM_PAGES_FLAG] === 'on' ? glossaryTerms().filter(termIndexed).map((t) => ({ loc: termPath(t), lastmod: today, changefreq: 'monthly', priority: '0.4' })) : []),
        { loc: '/data-sources/', lastmod: today, changefreq: 'monthly', priority: '0.4' },
        // server-rendered, so no trailing slash; listed once the page is public
        ...(FLAGS['about-page'] === 'on' ? [{ loc: '/about', lastmod: today, changefreq: 'monthly', priority: '0.4' }] : []),
        // the plans, once Plus or Pro is on sale; each league's copy names this one as its canonical (utils/sitePages.ts)
        ...(FLAGS['gop-plus'] === 'on' || FLAGS['pro'] === 'on' ? [{ loc: '/pricing', lastmod: today, changefreq: 'monthly', priority: '0.5' }] : []),
        ...(FLAGS['legal-pages'] === 'on' ? ['/terms', '/privacy'].map((loc) => ({ loc, lastmod: today, changefreq: 'monthly', priority: '0.3' })) : []),
        ...(FLAGS['cfb-conference-ladder'] === 'on' ? [{ loc: '/conferences', lastmod: today, changefreq: 'weekly', priority: '0.5' }] : []),
        // server-rendered hubs, one per conference the ladder draws (defunct ones included), once the flag is public
        ...(FLAGS['cfb-conference-hub'] === 'on' ? CONFERENCE_LINES.map((c) => ({ loc: hubPath(c), lastmod: today, changefreq: 'weekly', priority: '0.5' })) : []),
        { loc: '/charts/trends', lastmod: today, changefreq: 'weekly', priority: '0.5' },
        { loc: '/charts/builder', lastmod: today, changefreq: 'weekly', priority: '0.5' },
        { loc: '/changelog/', lastmod: today, changefreq: 'weekly', priority: '0.3' },
    ];

    // the NFL mirrors the cfb season/leaderboard/team blocks below, prefixed;
    // its week schedules are listed too (the cfb ones are reached from /year/N)
    const nfl = LEAGUES.nfl;
    for (const year of nflPublic ? nfl.seasons : []) {
        const lastmod = seasonLastmod(year);
        const freq = year < CURRENT_YEAR ? 'yearly' : 'daily';
        if (year != CURRENT_YEAR || (year == CURRENT_YEAR && CURRENT_YEAR == METRIC_YEAR)) {
            out.push({ loc: `/nfl/year/${year}`, lastmod, changefreq: freq, priority: '0.6' });
            out.push({ loc: `/nfl/year/${year}/teams`, lastmod, changefreq: freq, priority: '0.5' });
            out.push({ loc: `/nfl/year/${year}/players`, lastmod, changefreq: freq, priority: '0.5' });
            for (const c of teamCategoriesFor('nfl')) out.push({ loc: `/nfl/year/${year}/teams/${c}`, lastmod, changefreq: freq, priority: '0.6' });
            // the NFL Plus boards once public, and only while free: once 'gop-plus' is on a crawler would get a redirect
            for (const [c, flag] of NFL_FLAGGED_TEAM_CATEGORIES) {
                const first = teamCategoryFirstSeason(c, 'nfl');
                if (FLAGS[flag] === 'on' && !plusRedirects() && (first === undefined || year >= first)) out.push({ loc: `/nfl/year/${year}/teams/${c}`, lastmod: boardLastmod(year, (PLUS_NFL_TEAM_BOARDS as readonly string[]).includes(c)), changefreq: freq, priority: '0.6' });
            }
            for (const c of PLAYER_LEADERBOARD_CATEGORIES) out.push({ loc: `/nfl/year/${year}/players/${c}`, lastmod, changefreq: freq, priority: '0.6' });
            if (usageInSitemap(year)) out.push({ loc: `/nfl/year/${year}/players/${USAGE}`, lastmod, changefreq: freq, priority: '0.6' });
            // the NFL Next Gen Stats season boards once public (free; only a week's board is a Plus page)
            if (FLAGS['nfl-ngs'] === 'on' && year >= NGS_FIRST_SEASON) for (const b of NGS_BOARDS) out.push({ loc: `/nfl/year/${year}/ngs/${b.slug}`, lastmod, changefreq: freq, priority: '0.5' });
            out.push({ loc: `/nfl/year/${year}/coaches`, lastmod, changefreq: freq, priority: '0.5' });
            for (const b of COACH_BOARD_SLUGS) {
                out.push({ loc: `/nfl/year/${year}/coaches/${b}`, lastmod, changefreq: freq, priority: '0.6' });
            }
        }
        // week 18 arrived with the 17-game schedule in 2021
        const regWeeks = year <= 2020 ? 17 : nfl.regularSeasonWeeks;
        for (let w = 1; w <= regWeeks; w++) out.push({ loc: `/nfl/year/${year}/type/2/week/${w}`, lastmod, changefreq: freq, priority: '0.4' });
        for (let w = 1; w <= nflPostseasonWeeks(year).length; w++) out.push({ loc: `/nfl/year/${year}/type/3/week/${w}`, lastmod, changefreq: freq, priority: '0.4' });
    }

    // Each basketball league's fixed pages (its landing plus the Header's public pages, config.ts basketballPages) and team pages, once its flag is
    // public: a gated route answers 404 and a sitemap must never list one. Player pages are not listed here: this file
    // makes no network calls, and the player ids are only in the API. /sitemap-index.xml lists them in per-season
    // player sitemaps under the same flag (utils/sitemap.ts basketballPlayerSitemapFiles).
    for (const lg of BASKETBALL_LEAGUES) {
        if (FLAGS[lg] !== 'on') continue;
        const cfg = BASKETBALL[lg];
        // every Header page that is public and free: never one Plus gates or will sell, nor a board's ?query view of a page
        const states = { flagOverrides: Object.fromEntries(Object.entries(FLAGS).map(([f, state]) => [f, state === 'on'])) };
        const free = (p: string) => !p.includes('?') && !p.startsWith('/all-time/') && !isPlusPageWithheld(leaguePath(lg, p), states) && !isPlusGatedPage(leaguePath(lg, p), states);
        const pages = basketballPages(lg, (f) => FLAGS[f] === 'on').map((m) => m.path).filter(free);
        for (const p of new Set(['/', ...pages, ...(FLAGS['bball-leaderboards-v2'] === 'on' ? ['/leaderboards'] : [])])) {
            out.push({ loc: leaguePath(lg, p), lastmod: today, changefreq: p === '/scoreboard' ? 'hourly' : 'daily', priority: p === '/' ? '0.8' : '0.6' });
        }
        // D43/D47: a league with a membership table lists its current-season members (every URL a 200); others every team
        if (FLAGS['site-menu'] === 'on') out.push({ loc: leaguePath(lg, '/pages'), lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (hasTeamPages(lg)) for (const id of cfg.currentMembers?.ids ?? cfg.teams.all.map((t) => t.team_id)) out.push({ loc: leaguePath(lg, `/team/${id}`), lastmod: today, changefreq: 'weekly', priority: '0.5' });
        // the all-time career boards ('bball-all-time', ACC-2026-0360), as football's: public flag only, and out while Plus redirects
        if (FLAGS[BBALL_ALL_TIME_FLAG] === 'on' && !plusRedirects()) {
            for (const c of Object.keys(BBALL_ALL_TIME_CATEGORIES)) out.push({ loc: leaguePath(lg, `/all-time/players/${c}`), lastmod: today, changefreq: 'weekly', priority: '0.6' });
        }
    }

    for (const year of AVAILABLE_SEASONS) {
        const lastmod = seasonLastmod(year);
        const freq = year < CURRENT_YEAR ? 'yearly' : 'daily';
        if (year != CURRENT_YEAR || (year == CURRENT_YEAR && CURRENT_YEAR == METRIC_YEAR)) {
            out.push({ loc: `/year/${year}`, lastmod, changefreq: freq, priority: '0.6' });
            out.push({ loc: `/year/${year}/teams`, lastmod, changefreq: freq, priority: '0.5' });
            out.push({ loc: `/year/${year}/players`, lastmod, changefreq: freq, priority: '0.5' });
            // The per-category leaderboards are the pages meant to rank for "epa per
            // play"; until now only the bare /teams and /players hubs were listed.
            // SSR routes, so no trailing slash (the slash rule above is for prerendered ones).
            for (const c of LEADERBOARD_CATEGORIES) out.push({ loc: `/year/${year}/teams/${c}`, lastmod, changefreq: freq, priority: '0.6' });
            // the flagged college team boards once public (the route's own table and first-season floor); a board Plus
            // gates (utils/plus.ts PLUS_TEAM_BOARDS) leaves once 'gop-plus' is on, since a crawler would get a redirect
            for (const [c, flag] of CFB_FLAGGED_TEAM_CATEGORIES) {
                const first = teamCategoryFirstSeason(c);
                if (plusGatesTeamBoard(c)) continue;
                if (FLAGS[flag] === 'on' && (first === undefined || year >= first)) out.push({ loc: `/year/${year}/teams/${c}`, lastmod: boardLastmod(year, (PLUS_TEAM_BOARDS as readonly string[]).includes(c)), changefreq: freq, priority: '0.6' });
            }
            for (const c of PLAYER_LEADERBOARD_CATEGORIES) out.push({ loc: `/year/${year}/players/${c}`, lastmod, changefreq: freq, priority: '0.6' });
            if (usageInSitemap(year)) out.push({ loc: `/year/${year}/players/${USAGE}`, lastmod, changefreq: freq, priority: '0.6' });
            // Head-coach boards (pace, run/pass, ...): one per season, like the team
            // categories.
            out.push({ loc: `/year/${year}/coaches`, lastmod, changefreq: freq, priority: '0.5' });
            for (const b of COACH_BOARD_SLUGS) {
                out.push({ loc: `/year/${year}/coaches/${b}`, lastmod, changefreq: freq, priority: '0.6' });
            }
        }
    }

    for (const league of (nflPublic ? ['cfb', 'nfl'] : ['cfb']) as readonly ('cfb' | 'nfl')[]) {
        const lp = (p: string) => (league === 'cfb' ? p : `/nfl${p}`);
        if (league === 'nfl') out.push({ loc: '/nfl/teams', lastmod: today, changefreq: 'weekly', priority: '0.7' });
        // Coach careers pool every season, so they move whenever a season does.
        // /coaches itself redirects to the default board and is not listed.
        for (const b of COACH_BOARD_SLUGS) {
            out.push({ loc: lp(`/coaches/${b}`), lastmod: today, changefreq: 'weekly', priority: '0.6' });
        }
        // the all-time player boards pool every season, like the careers boards; a gated route 404s
        if (FLAGS['all-time-leaderboards'] === 'on' && !plusRedirects()) {
            for (const c of PLAYER_LEADERBOARD_CATEGORIES) out.push({ loc: lp(`/all-time/players/${c}`), lastmod: today, changefreq: 'weekly', priority: '0.6' });
        }
        // the champions page (S13) once its flag is public; a gated route 404s
        if (FLAGS['champions'] === 'on') out.push({ loc: lp('/history/champions'), lastmod: today, changefreq: 'monthly', priority: '0.5' });
        // the Form page (S1) once its flag is public: the season being played, the one that moves every week
        // (and the only one a teaser shows)
        if (FLAGS['form'] === 'on' && !plusRedirects()) out.push({ loc: lp(`/year/${METRIC_YEAR}/form`), lastmod: today, changefreq: 'daily', priority: '0.6' });
        // the Team Leaders and Special Teams boards (ACC-2026-0450) once their flags are public; each opens on its all-time view, so out while Plus redirects
        if (FLAGS['special-teams-leaders'] === 'on' && !plusRedirects()) out.push({ loc: lp('/leaders/special-teams'), lastmod: today, changefreq: 'weekly', priority: '0.6' });
        if (FLAGS['team-leaders'] === 'on' && !plusRedirects()) out.push({ loc: lp('/leaders/teams'), lastmod: today, changefreq: 'weekly', priority: '0.6' });
        // the metric pages (ACC-2026-0610) once their flag is public: the list and each metric
        if (FLAGS['metric-pages'] === 'on') for (const slug of [undefined, ...METRIC_PAGES.map((p) => p.slug)]) out.push({ loc: metricPagePath(league, slug), lastmod: today, changefreq: 'weekly', priority: '0.6' });
        // the guides (ACC-2026-0613) once their flag is public
        if (FLAGS['guides'] === 'on') for (const g of [null, ...GUIDES]) out.push({ loc: guidePath(league, g?.slug), lastmod: today, changefreq: 'monthly', priority: '0.5' });
        // the transfer portal totals (ACC-2026-0483) once their flag is public; college only
        if (league === 'cfb' && FLAGS['cfb-portal-totals'] === 'on') out.push({ loc: '/portal', lastmod: today, changefreq: 'daily', priority: '0.6' });
        // the team tools (ACC-2026-0545 to 0547) once their flags are public; the roster board is college only
        if (league === 'cfb' && FLAGS['cfb-roster-board'] === 'on') out.push({ loc: '/rosters', lastmod: today, changefreq: 'weekly', priority: '0.6' });
        if (league === 'cfb' && FLAGS['cfb-position-rooms'] === 'on') out.push({ loc: '/rooms', lastmod: today, changefreq: 'weekly', priority: '0.6' });
        if (league === 'cfb' && FLAGS['cfb-movers'] === 'on') out.push({ loc: '/movers', lastmod: today, changefreq: 'weekly', priority: '0.6' });
        if (league === 'cfb' && FLAGS['cfb-talent-results'] === 'on') out.push({ loc: '/talent', lastmod: today, changefreq: 'weekly', priority: '0.6' });
        if (league === 'cfb' && FLAGS['cfb-hometowns'] === 'on') out.push({ loc: '/hometowns', lastmod: today, changefreq: 'weekly', priority: '0.6' });
        if (league === 'cfb' && FLAGS['cfb-role-changes'] === 'on') out.push({ loc: '/roles', lastmod: today, changefreq: 'weekly', priority: '0.6' });
        if (league === 'cfb' && FLAGS['cfb-team-styles'] === 'on') out.push({ loc: '/styles', lastmod: today, changefreq: 'weekly', priority: '0.6' });
        if (league === 'cfb' && FLAGS['cfb-unit-battles'] === 'on') out.push({ loc: '/battles', lastmod: today, changefreq: 'weekly', priority: '0.6' });
        if (league === 'cfb' && FLAGS['cfb-playoff-history'] === 'on') out.push({ loc: '/playoff/history', lastmod: today, changefreq: 'weekly', priority: '0.6' });
        if (league === 'cfb' && FLAGS['cfb-bracket-picker'] === 'on') out.push({ loc: '/playoff/pick', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-playoff-formats'] === 'on') out.push({ loc: '/playoff/formats', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-schedule-swap'] === 'on') out.push({ loc: '/schedule-swap', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-availability'] === 'on') out.push({ loc: '/availability', lastmod: today, changefreq: 'daily', priority: '0.6' });
        if (league === 'cfb' && FLAGS['cfb-line-board'] === 'on') out.push({ loc: '/lines', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-betting-record'] === 'on') out.push({ loc: '/against-the-spread', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-win-totals'] === 'on') out.push({ loc: '/win-totals', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'nfl' && FLAGS['nfl-coordinators'] === 'on') out.push({ loc: '/nfl/coordinators', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-yards-projections'] === 'on') out.push({ loc: '/yards', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-schedule-strength'] === 'on') out.push({ loc: '/schedule-strength', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-roster-continuity'] === 'on') out.push({ loc: '/continuity', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-field-matchup'] === 'on') out.push({ loc: '/field-matchup', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-bowl-eligibility'] === 'on') out.push({ loc: '/bowl-eligibility', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-rank-builder'] === 'on') out.push({ loc: '/rankings/build', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-award-ballot'] === 'on') out.push({ loc: '/ballot', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-all-time-roster'] === 'on') out.push({ loc: '/all-time-roster', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-daily-games'] === 'on') out.push({ loc: '/play', lastmod: today, changefreq: 'daily', priority: '0.5' });
        if (league === 'cfb' && FLAGS['football-kneel-out'] === 'on') out.push({ loc: '/kneel', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-stay-or-go'] === 'on') out.push({ loc: '/stay-or-go', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-conference-history'] === 'on') out.push({ loc: '/conferences/history', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-title-paths'] === 'on') out.push({ loc: '/conferences/paths', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-realignment'] === 'on') out.push({ loc: '/realignment', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-territory'] === 'on') out.push({ loc: '/territory', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-stadiums'] === 'on') out.push({ loc: '/stadiums', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-game-records'] === 'on') out.push({ loc: '/records', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-rivalries'] === 'on') out.push({ loc: '/rivalries', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-milestones'] === 'on') out.push({ loc: '/milestones', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (FLAGS['site-menu'] === 'on') out.push({ loc: leaguePath(league, '/pages'), lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (FLAGS['football-weekly-tendencies'] === 'on') out.push({ loc: leaguePath(league, '/tendencies'), lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (FLAGS['football-tv-grid'] === 'on') out.push({ loc: leaguePath(league, '/tv'), lastmod: today, changefreq: 'daily', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-draft-pipeline'] === 'on') out.push({ loc: '/draft', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-freshman-classes'] === 'on') out.push({ loc: '/recruiting', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-high-schools'] === 'on') out.push({ loc: '/high-schools', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-honors'] === 'on') out.push({ loc: '/honors', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-coach-wins'] === 'on') out.push({ loc: '/head-coaches', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-coach-records'] === 'on') out.push({ loc: '/head-coaches/records', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-coach-recent'] === 'on') out.push({ loc: '/head-coaches/recent', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-coach-hot-seat'] === 'on') out.push({ loc: '/head-coaches/hot-seat', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-travel'] === 'on') out.push({ loc: '/travel', lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (league === 'cfb' && FLAGS['cfb-player-lists'] === 'on') out.push(...PLAYER_LISTS.map((l) => ({ loc: `/players/positions/${l.key}`, lastmod: today, changefreq: 'weekly', priority: '0.5' })));
        if (FLAGS['team-compare'] === 'on') out.push({ loc: lp('/teams/compare'), lastmod: today, changefreq: 'weekly', priority: '0.5' });
        if (FLAGS['team-series'] === 'on') out.push({ loc: lp('/series'), lastmod: today, changefreq: 'weekly', priority: '0.5' });
        // the league small multiples (S11) once their flag is public
        if (FLAGS['league-multiples'] === 'on') out.push({ loc: lp('/charts/league'), lastmod: today, changefreq: 'weekly', priority: '0.5' });
        // the NFL's GoP Power Rankings (S10) once their flag is public, and while a crawler gets the page (college's /rankings is above)
        if (league === 'nfl' && FLAGS['rankings-analytics'] === 'on' && !plusRedirects()) out.push({ loc: lp('/rankings'), lastmod: today, changefreq: 'weekly', priority: '0.6' });
        for (const team of retrieveAllTeams(league)) {
            out.push({
                loc: lp(`/team/${team.team_id}`),
                lastmod: today, changefreq: 'weekly', priority: '0.6',
            });
            // its history (ACC-2026-0550) once the flag is public
            if (FLAGS['team-history'] === 'on') out.push({ loc: lp(`/team/${team.team_id}/history`), lastmod: today, changefreq: 'weekly', priority: '0.5' });
            if (league === 'cfb' && FLAGS['cfb-season-review'] === 'on') out.push({ loc: `/team/${team.team_id}/review`, lastmod: today, changefreq: 'weekly', priority: '0.5' });
            if (league === 'cfb' && FLAGS['cfb-win-path'] === 'on' && winPathSeasons(team).length > 0) out.push({ loc: `/team/${team.team_id}/wins`, lastmod: today, changefreq: 'weekly', priority: '0.5' });
            // one entry per season the team actually played, so we never advertise a
            // team-season page that would render empty
            for (const year of team.seasons ?? []) {
                if (year != CURRENT_YEAR || (year == CURRENT_YEAR && CURRENT_YEAR == METRIC_YEAR)) {
                    out.push({
                        loc: lp(`/year/${year}/team/${team.team_id}`),
                        lastmod: seasonLastmod(year),
                        changefreq: year < CURRENT_YEAR ? 'yearly' : 'daily',
                        priority: '0.5',
                    });
                }
            }
        }
    }
    const closed = plusOnly();
    return out.filter((e) => !closed(e.loc));
}

// Game pages are intentionally absent: their ids only exist upstream at ESPN, so
// enumerating them would mean fetching every week of every season at build time.
// Crawlers still reach them from the week pages, which are listed here.
export const GET: APIRoute = () => {
    return new Response(urlsetXml(buildEntries()), {
        headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
        },
    });
};
