// The pure half of scripts/visitor-check.mjs: what a pull request that turns flags on opens, and what a visitor must not meet there.

/** The flags the pull request turns on: 'preview' (or 'off') on the base, 'on' on the head. */
export const opened = (base, head) => Object.keys(head).filter((f) => head[f] === 'on' && base[f] !== 'on');

/**
 * Where an entry shows a part Plus sells, what a visitor gets there instead while Plus is not on sale: `skip` routes that are
 * then a deliberate 404 or fall back to another page, and `selectors` of the free part (null: none, the page only has to be clean).
 */
const BEFORE_PLUS = {
    wnba: { skip: ['/wnba/leaderboards?season=2026&board=impact&impact=current'], selector: null },
    'bball-impact': { selector: '#impact-table #impact-bpm td:not(:empty)' },
    'bball-draft-board': { skip: ['/mbb/draft?view=seasons&season=2025'] },
    'bball-starred-players': { skip: ['/mbb/leaderboards?season=2027&board=poe'] },
    // on a game page the views sit on the shot filters' bar, which is Plus's
    'bball-shot-views': { skip: ['/nba/game/401909088'] },
    // the log lists saved projections, and a local build's store has none for basketball: the tracker page is what can be checked
    'bball-prediction-log': { selector: '#prediction-tracker' },
};

/**
 * Switches that are only ever 'off' or 'on'. The evidence manifest holds preview flags alone, so it can't name a page for them: these
 * are the pages whose visits run the switched code. It has nothing of its own to show there, so the page only has to be clean.
 */
const SWITCH_PAGES = {
    'queue-repacks': { routes: ['/game/401856682', '/nfl/game/401873094'], selector: null },
};
/** The base's manifest with the switches' pages; an entry of the manifest's own wins. */
export const withSwitches = (manifest) => ({ ...SWITCH_PAGES, ...manifest });

/**
 * The pages to visit: every route the base's evidence manifest names for an opened flag (a promotion takes the entry out, so
 * the head has none), with the flags whose root each one must show. `add` (path -> []) are pages no single flag stands for.
 */
export function visits(manifest, flags, add = [], plusOnSale = true) {
    const pages = new Map(add.map((r) => [r, []]));
    for (const flag of flags) {
        const free = plusOnSale ? undefined : BEFORE_PLUS[flag];
        for (const route of manifest[flag]?.routes ?? []) {
            if (free?.skip?.includes(route)) continue;
            if (!pages.has(route)) pages.set(route, []);
            // null: the entry says the flag has no root of its own, so the page only has to be clean
            const selector = free && 'selector' in free ? free.selector
                : manifest[flag].selectors?.[route] ?? (manifest[flag].selector === undefined ? `[data-flag="${flag}"]` : manifest[flag].selector);
            if (selector) pages.get(route).push({ flag, selector });
        }
    }
    return pages;
}

/** Opened flags no visited page stands for: a promotion of a flag whose entry (or routes) is missing checks nothing. */
export const unvisited = (manifest, flags) => flags.filter((f) => !manifest[f]?.routes?.length);

// the Impact panel shows its free number, BPM, while the rest of it is Plus's
const FREE_PART = new Set(['bball-impact']);
/** Flags whose root is on the page though a visitor should not have them: not 'on', or Plus's while Plus is not on sale. */
export const leaked = (roots, states, plus = []) => [...new Set(roots)].filter((f) => f in states
    && (states[f] !== 'on' || (states['gop-plus'] !== 'on' && plus.includes(f) && !FREE_PART.has(f))));

// column headers of the numbers Plus sells, and the free pages built on one of them (approved with their flags)
const SOLD_COLUMNS = new Set(['WAR', 'RAPM', 'Adj. RAPM', 'SPM', 'BOBAN', 'POE', 'EPV', 'EPV+', 'xPTS', 'xPPP']);
const SOLD_ALLOWED = /^\/(?:[a-z]+\/)?(?:methods|glossary|changelog|data-sources|pros|players\/stretches)(?:[/?#]|$)/;
/** Plus's columns in a visitor's tables while Plus is not on sale. */
export const soldColumns = (route, headers, states) => (states['gop-plus'] === 'on' || SOLD_ALLOWED.test(route) ? [] : [...new Set(headers.map((h) => h.replace(/[▲▼↑↓]/g, '').trim()))].filter((h) => SOLD_COLUMNS.has(h)));

/** Words about Plus or Pro in a visitor's page while they are not on sale. */
export const soldEarly = (text, states) => (states['gop-plus'] === 'on' ? [] : [...new Set(text.match(/GoP Plus|\(Plus\)|with Plus|Plus subscribers?/g) ?? [])]);

// the same numbers under the names the Data API gives them, with a value: what an island's props or a page's JSON would carry
const SOLD_KEYS = /(?:"|&quot;)(adj_rapm|[od]?_?rapm|[od]?spm|boban|war(?:_lo|_hi)?|epv(?:_own)?|poe)(?:"|&quot;)\s*:\s*(?:\[0,\s*)?-?\d/g;
/** Plus's numbers in a visitor's HTML, printed or not. */
export const soldData = (route, html, states) => (states['gop-plus'] === 'on' || SOLD_ALLOWED.test(route) ? [] : [...new Set([...html.matchAll(SOLD_KEYS)].map((m) => m[1]))]);

/**
 * An answer that means the page is broken. Not a 429 from the browser reports' own address: it takes 60 a minute from one address
 * (pages/api/client-log.ts), and this check opens more pages a minute than a reader does. A script error is read from the report as it is sent.
 */
export const failedAnswer = (status, path) => status >= 400 && !(status === 429 && path === '/api/client-log');

/** One link of each shape (ids and years as N, the query's names and word values kept), so a site of 20,000 pages is a few hundred. */
export function linkSamples(hrefs, seen = new Set()) {
    const out = [];
    for (const href of hrefs) {
        const u = new URL(href, 'http://x');
        if (u.host !== 'x') continue;
        const shape = u.pathname.replace(/\/\d+(?=\/|$)/g, '/N') + '?' + [...u.searchParams].map(([k, v]) => `${k}=${/\d/.test(v) ? 'N' : v}`).sort().join('&');
        if (seen.has(shape)) continue;
        seen.add(shape);
        out.push(u.pathname + u.search);
    }
    return out;
}
