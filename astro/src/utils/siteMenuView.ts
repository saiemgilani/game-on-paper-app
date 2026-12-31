/** The regrouped menu ('site-menu') for one request: what this viewer's flags and Plus leave in it, and where its links go. */
import { carryAdminParams } from './adminView';
import { isFeaturePublic, isPlusLaunched, isPlusWithheld } from './features';
import { glossaryNavHref } from './glossaryNav';
import { leaguePath, type League } from './league';
import { isCupWindow } from './nbaCup';
import { boardLabel } from './leaderboards';
import { isPlusPageWithheld, PLUS_MARK, plusMark } from './plus';
import { freeFirst } from './freeFirst';
import { predictionTrackerPublic } from './predictions';
import { sitePagePath } from './sitePages';
import { isPlusTab, PREDICTIONS_PATH, siteMenu, type SiteHub, type SiteSection, type SiteTab } from './siteMenu';

/** The site's own pages: a league without its copy of one links the shared one (utils/sitePages.ts). */
const SHARED = ['/glossary', '/data-sources', '/changelog'];

export function siteMenuView(league: League, locals: App.Locals, search: string) {
    const at = (path: string): string => {
        if (path === '/glossary') return sitePagePath(league, glossaryNavHref(league), locals);
        return SHARED.includes(path) ? sitePagePath(league, path, locals) : leaguePath(league, path);
    };
    const href = (path: string): string => carryAdminParams(at(path), search);
    const mark = (t: SiteTab): string => plusMark(at(t.path), locals) || (isPlusTab(t) && isPlusLaunched(locals) ? PLUS_MARK : '');
    const withheld = isPlusWithheld(locals);
    // the pros' impact board is named for what it holds before Plus is on sale, BPM (as the Header's list does)
    const named = (t: SiteTab): SiteTab => (withheld && t.path === '/leaderboards?board=impact' ? { ...t, label: boardLabel('impact', true, true) } : t);
    // a page's flag says it is listed, never a preview cookie: the preview switcher's "new menu" lists them all (utils/viewAs.ts).
    // What Plus will sell stays out until Plus is on sale, then reads " (Plus)" (utils/plus.ts).
    const sections: SiteSection[] = siteMenu(league, { listed: (flag) => isFeaturePublic(flag, locals), cupWindow: isCupWindow(),
        opens: (path) => path !== PREDICTIONS_PATH || predictionTrackerPublic(league, locals) })
        .map((s) => ({ ...s, hubs: s.hubs.map((h) => ({ ...h, tabs: h.tabs.filter((t) => !isPlusPageWithheld(at(t.path), locals) && !(withheld && isPlusTab(t))).map(named) })).filter((h) => h.tabs.length) }))
        .filter((s) => s.hubs.length);
    /** A hub opens on its first free page; one Plus holds whole opens on its first and says so. */
    const front = (hub: SiteHub) => hub.tabs.find((t) => !mark(t)) ?? hub.tabs[0];
    // the Plus pages after the free ones, in a hub's tabs and in a section's list
    const ordered = sections.map((s) => ({ ...s, hubs: freeFirst(s.hubs.map((h) => ({ ...h, tabs: freeFirst(h.tabs, mark) })), (h) => mark(front(h))) }));
    return { sections: ordered, href, mark, front };
}
