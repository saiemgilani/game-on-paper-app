// The pages the whole site shares (ACC-2026-0390). Each prefixed league has a copy at its prefix (/nfl/glossary,
// /nba/about), so a reader who follows one of these links keeps their league's header. The copies render the same
// page, and its canonical stays the unprefixed URL, except /data-sources: each league's copy describes that league's
// own feeds (as /nfl/data-sources did before), so it is its own canonical. The NFL's are explicit pages under pages/nfl/; the basketball
// leagues' come from pages/[league]/, behind 'bball-site-pages' until that flag is promoted. The NFL's /pricing copy
// waits on 'nfl-site-pricing' (the owner, 2026-12-14: the pricing pages are not live yet); its glossary and about are.
import { isFeatureEnabled } from './features';
import { LEAGUES, leaguePath, PREFIXED_LEAGUES, type League } from './league';

export const SITE_PAGES = ['/glossary', '/about', '/pricing', '/data-sources', '/changelog'] as const;
export const BBALL_SITE_PAGES_FLAG = 'bball-site-pages';
export const NFL_SITE_PRICING_FLAG = 'nfl-site-pricing';

const isBasketball = (league: League) => LEAGUES[league].sport === 'basketball';

/** Whether a prefixed league's copy of a shared page is open to this viewer: a basketball league's while
 * 'bball-site-pages' is on, the NFL's /pricing while 'nfl-site-pricing' is on, the NFL's others always. */
export function sitePageEnabled(league: League, page: string, locals: App.Locals): boolean {
    if (isBasketball(league)) return isFeatureEnabled(BBALL_SITE_PAGES_FLAG, locals);
    return page !== '/pricing' || isFeatureEnabled(NFL_SITE_PRICING_FLAG, locals);
}

/** A shared page's link for the reader's league: its copy at the league's prefix, or the page itself (college
 * football, or a copy the viewer cannot open, sitePageEnabled). `path` may carry a hash. */
export function sitePagePath(league: League | undefined, path: string, locals: App.Locals): string {
    if (!league || league === 'cfb' || !sitePageEnabled(league, path.split(/[?#]/)[0].replace(/\/$/, ''), locals)) return path;
    return leaguePath(league, path);
}

/** The league and shared page a prefixed path is a copy of ('/nfl/pricing' -> nfl, '/pricing'), or null. */
export function sitePageCopy(path: string): { league: League; page: string } | null {
    for (const league of PREFIXED_LEAGUES) {
        const prefix = LEAGUES[league].urlPrefix;
        if (!path.startsWith(prefix + '/')) continue;
        const rest = path.slice(prefix.length).replace(/\/$/, '');
        const page = SITE_PAGES.find((p) => rest === p || (p === '/changelog' && rest.startsWith('/changelog/')));
        return page ? { league, page } : null;
    }
    return null;
}

/** The basketball league a pages/[league]/ copy serves, or null (the site's 404): the NFL's copies are its own pages,
 * and a basketball copy is the 404 while 'bball-site-pages' is off for the viewer (middleware.ts gates it too). */
export function basketballSitePageLeague(param: string | undefined, locals: App.Locals): League | null {
    const league = PREFIXED_LEAGUES.find((l) => l === param);
    return league && isBasketball(league) && isFeatureEnabled(BBALL_SITE_PAGES_FLAG, locals) ? league : null;
}
