// The pure half of scripts/visitor-check.mjs: what a pull request that turns flags on opens, and what a visitor must not meet there.

/** The flags the pull request turns on: 'preview' (or 'off') on the base, 'on' on the head. */
export const opened = (base, head) => Object.keys(head).filter((f) => head[f] === 'on' && base[f] !== 'on');

/**
 * The pages to visit: every route the base's evidence manifest names for an opened flag (a promotion takes the entry out, so
 * the head has none), with the flags whose root each one must show. `add` (path -> []) are pages no single flag stands for.
 */
export function visits(manifest, flags, add = []) {
    const pages = new Map(add.map((r) => [r, []]));
    for (const flag of flags) for (const route of manifest[flag]?.routes ?? []) {
        if (!pages.has(route)) pages.set(route, []);
        // null: the entry says the flag has no root of its own, so the page only has to be clean
        const selector = manifest[flag].selectors?.[route] ?? (manifest[flag].selector === undefined ? `[data-flag="${flag}"]` : manifest[flag].selector);
        if (selector) pages.get(route).push({ flag, selector });
    }
    return pages;
}

/** Flags whose root is on the page though a visitor should not have them: anything not 'on'. */
export const leaked = (roots, states) => [...new Set(roots)].filter((f) => f in states && states[f] !== 'on');

/** Words about Plus or Pro in a visitor's page while they are not on sale. */
export const soldEarly = (text, states) => (states['gop-plus'] === 'on' ? [] : [...new Set(text.match(/GoP Plus|\(Plus\)/g) ?? [])]);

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
