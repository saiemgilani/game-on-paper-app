/**
 * Admin-only per-request view controls, read off the query string.
 *
 * These are ADMIN TOOLS, not a preview feature: they render only for a request
 * the middleware authenticated with the `gop_admin` session cookie (see
 * utils/adminSession.ts), and they are never promoted to the public. For any
 * other viewer the parameters below are inert -- the middleware never reads
 * them, so the page, the API request and the Workers cache key are exactly
 * what they are today.
 *
 *   ?admin_view=live|preview
 *                         the base flag state for THIS request: `live` renders
 *                         the page an anonymous visitor gets (every 'preview'
 *                         entry in FLAGS off) even though the admin holds a
 *                         preview cookie (an admin still counts as Pro for the
 *                         game pages' Pro panels once their flags are 'on':
 *                         add &flags=bball-lines:off,bball-props:off (or
 *                         nfl-props:off) for the anonymous page; `live` also drops the
 *                         admin's Plus view, so &flags=gop-plus:on,plus-teasers:on shows
 *                         a Plus board's teaser, unless the admin also holds a real Plus
 *                         sign-in); `preview` renders them all on. It was
 *                         ?view= until 2026-12-11, which the page tabs also use
 *                         (?view=odds on bracketology, ?view=seeds on the playoff
 *                         picture), so a tab switch dropped the override. The old
 *                         ?view=live|preview is still read when ?admin_view= is
 *                         absent: no tab on the site is named `live` or `preview`
 *                         (test/adminGameTools.test.ts pins that), so the two never
 *                         mean different things in one URL.
 *   ?flags=a:on,b:off     per-flag overrides applied on top of that base.
 *   ?source=<name>        which processing source the API should use
 *                         (routes/game.ts; the 'source-switch' flag path).
 *
 * The override lands on `locals.preview` / `locals.flagOverrides`, so every
 * existing `isFeatureEnabled` call follows it -- the twin choice in
 * GameRoute.astro and the middleware's own namespace gates included.
 */

import { isFlagName } from '../features/flags/registry';

export const VIEW_PARAM = 'admin_view';
/** The override's name before 2026-12-11; read only as `live` or `preview`, which no page tab uses. */
const LEGACY_VIEW_PARAM = 'view';
export const FLAGS_PARAM = 'flags';
export const SOURCE_PARAM = 'source';

export type AdminView = 'live' | 'preview';

const isAdminView = (v: string | null): v is AdminView => v === 'live' || v === 'preview';

/** The URL's base-state override, if it carries one: ?admin_view=, else the legacy ?view=live|preview. */
export function readAdminView(params: URLSearchParams): AdminView | null {
    const view = params.get(VIEW_PARAM);
    if (isAdminView(view)) return view;
    const legacy = params.get(LEGACY_VIEW_PARAM);
    return isAdminView(legacy) ? legacy : null;
}

/** The override parameters a page's query carries, in their current names (a legacy ?view= comes back as admin_view). */
export function adminParams(search: string): [string, string][] {
    const page = new URLSearchParams(search);
    const out: [string, string][] = [];
    const view = readAdminView(page);
    if (view) out.push([VIEW_PARAM, view]);
    const flags = page.get(FLAGS_PARAM);
    if (flags) out.push([FLAGS_PARAM, flags]);
    return out;
}

/** Hydrated board selectors start a fresh query with ?sort=. Only an admin's overrides go into their props. */
export function boardOverrides(search: string, authenticated: boolean | undefined): { keepSearch?: string } {
    const overrides = authenticated === true ? new URLSearchParams(adminParams(search)).toString() : '';
    return overrides ? { keepSearch: '&' + overrides } : {};
}

/**
 * The `onchange` of a navigating <select> (each option's value is a same-site URL, absolute or relative to the
 * page, as `?games=close`): it goes to the option,
 * on the /preview surface when the page is on it (utils/preview.ts keepPreviewSurface; the public URL may
 * answer a cached anonymous 404 before the preview cookie is read), with the page's admin override carried
 * along as `adminParams` does, so a tab or season switch keeps an admin's ?admin_view= / ?flags=. A URL
 * without them (every ordinary visit) follows the option as is. The parameters are inert for anyone but an
 * admin (middleware.ts), so a shared link carrying them only costs its own cache key, as ?flags= always did.
 * Every global is named through `window`: an inline on* handler looks names up on the element and on
 * `document` first, where a bare `URL` is document.URL, a string (test/adminGameTools.test.ts runs the
 * handler as a real attribute in jsdom).
 */
export const SELECT_NAV = "var w=window,u=new w.URL(this.value,w.location.href),q=new w.URLSearchParams(w.location.search)"
    + `,v=q.get('${VIEW_PARAM}');if(v!=='live'&&v!=='preview')v=q.get('${LEGACY_VIEW_PARAM}');`
    + `if(v==='live'||v==='preview')u.searchParams.set('${VIEW_PARAM}',v);var f=q.get('${FLAGS_PARAM}');if(f)u.searchParams.set('${FLAGS_PARAM}',f);`
    + "var p=u.pathname,h=w.location.pathname;if((h==='/preview'||h.startsWith('/preview/'))&&p!=='/preview'&&!p.startsWith('/preview/'))p='/preview'+p;"
    + "w.location.href=p+u.search+u.hash";

/** `game-colours:on,coaches:off` -> `{ 'game-colours': true, coaches: false }`. */
export function parseFlagOverrides(raw: string | null | undefined): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const entry of (raw ?? '').split(',')) {
        const [name, state] = entry.trim().split(':');
        // Anything that is not exactly `name:on` or `name:off` is dropped: a
        // half-typed parameter must not silently flip a flag.
        if (name && (state === 'on' || state === 'off')) out[name] = state === 'on';
    }
    return out;
}

export function serializeFlagOverrides(overrides: Record<string, boolean>): string {
    return Object.entries(overrides).map(([n, on]) => `${n}:${on ? 'on' : 'off'}`).join(',');
}

/**
 * Apply the overrides to `locals`. The CALLER decides who is an admin -- this
 * is only ever reached from the middleware's authenticated branch.
 */
export function applyAdminView(url: URL, locals: { preview?: boolean; flagOverrides?: Record<string, boolean> }): void {
    const view = readAdminView(url.searchParams);
    if (view) locals.preview = view === 'preview';
    const overrides = parseFlagOverrides(url.searchParams.get(FLAGS_PARAM));
    for (const name of Object.keys(overrides)) {
        if (!isFlagName(name)) delete overrides[name];
    }
    if (Object.keys(overrides).length) locals.flagOverrides = overrides;
}

/**
 * A same-site `href` carrying the page's own ?admin_view= / ?flags= along, so what it leads to
 * renders in the flag state the page did (the site search: an override that surfaced a gated
 * hit must not lead to that page's 404). Absent or empty parameters add nothing, so for any
 * page without them `href` comes back unchanged; for a non-admin they are inert anyway. A page
 * tab's ?view=odds is not an override and is never carried to another page.
 */
export function carryAdminParams(href: string, search: string): string {
    const carried = adminParams(search);
    if (!carried.length) return href;
    const next = new URL(href, 'https://gameonpaper.com');
    for (const [k, v] of carried) next.searchParams.set(k, v);
    return next.pathname + next.search + next.hash;
}

/** Which base state the pills should show as selected. */
export function currentView(url: URL, locals: { preview?: boolean } | undefined): AdminView {
    return readAdminView(url.searchParams) ?? (locals?.preview === true ? 'preview' : 'live');
}

/**
 * This URL with one control changed -- the href behind a pill or a dropdown
 * option. `null` clears a parameter. Every other parameter is preserved so the
 * controls compose (Preview x Shield, Live x ESPN, ...).
 */
export function adminToolsHref(url: URL, patch: {
    view?: AdminView | null;
    flags?: Record<string, boolean | null>;
    source?: string | null;
}): string {
    const next = new URL(url.toString());
    if ('view' in patch) {
        if (patch.view) next.searchParams.set(VIEW_PARAM, patch.view);
        else next.searchParams.delete(VIEW_PARAM);
        // a legacy ?view=live|preview would win back over a cleared ?admin_view=; a tab's ?view= stays
        if (isAdminView(next.searchParams.get(LEGACY_VIEW_PARAM))) next.searchParams.delete(LEGACY_VIEW_PARAM);
    }
    if (patch.flags) {
        const merged = parseFlagOverrides(next.searchParams.get(FLAGS_PARAM));
        for (const [name, state] of Object.entries(patch.flags)) {
            if (state === null) delete merged[name];
            else merged[name] = state;
        }
        const serialized = serializeFlagOverrides(merged);
        if (serialized) next.searchParams.set(FLAGS_PARAM, serialized);
        else next.searchParams.delete(FLAGS_PARAM);
    }
    if ('source' in patch) {
        if (patch.source) next.searchParams.set(SOURCE_PARAM, patch.source);
        else next.searchParams.delete(SOURCE_PARAM);
    }
    return next.pathname + next.search;
}
