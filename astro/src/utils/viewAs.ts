/**
 * The preview switcher: a verified preview viewer browses the site as a free visitor, a Plus user, a Pro user or an admin,
 * with today's menu, with every preview feature's link in it, or with the regrouped menu ('site-menu') of them all (components/PreviewBar.astro draws the control).
 *
 *   /preview/<path>?view_as=free|plus|pro|admin&view_menu=today|open|new   keeps the choice in a cookie, then lands on the clean URL
 *   ?view_as=off                                                       ends it
 *
 * It simulates, it never grants. The middleware calls this only for a request whose preview or admin cookie it verified, and
 * the cookie here is a plain preference that means nothing without one of those. `allowedViews` says who may pick what: a
 * preview link alone opens the free view only, Plus needs an admin (who already reads Plus pages whole) and Pro the owner,
 * the same line /admin/access draws. A simulated subscriber has an address nobody can hold (SIM_EMAIL), no entitlement row
 * and no session; `blockedInView` refuses what would save, buy or download. Every render is no-store
 * (utils/responsePolicy.ts isPerViewerRender).
 *
 * What a view opens is decided in one place, Astro.locals: this fills the same fields a real viewer fills (plus, pro,
 * adminAuthed, adminPlus, flagOverrides), so every lock follows without knowing the switcher exists.
 */
import { FLAGS, PREVIEW_FLAG_NAMES } from '../features/flags/registry';
import { isSharedSignInPath, type PlusViewer } from './plus';
import { PREVIEW_PATH_PREFIX, VIEW_AS_PARAM, VIEW_MENU_PARAM, VIEW_PARAMS, readCookie, sessionCookie } from './preview';
import type { ProViewer } from './pro';
import { SITE_MENU_FLAG } from './siteMenu';

export const VIEW_AS_COOKIE = 'gop_view';
const VIEW_AS_TTL_S = 30 * 24 * 60 * 60; // as long as the preview cookie it depends on

export const VIEWS = ['free', 'plus', 'pro', 'admin'] as const;
export type View = typeof VIEWS[number];
export const MENUS = ['today', 'open', 'new'] as const;
export type Menu = typeof MENUS[number];
const isView = (v: unknown): v is View => (VIEWS as readonly unknown[]).includes(v);
const isMenu = (v: unknown): v is Menu => (MENUS as readonly unknown[]).includes(v);

/** What the middleware puts on `locals.viewAs` for a verified preview viewer. */
export interface ViewAs {
    /** null: nothing picked, the preview as it always was */
    view: View | null;
    menu: Menu;
    allowed: readonly View[];
    /** the page's own path and query, without the /preview prefix and the switcher's parameters */
    here: string;
    /** a subscriber's own page (account, billing, sign-in): the choice does not apply to it */
    own: boolean;
}

export const SIM_EMAIL = 'viewer@example.invalid';
const SIM = { email: SIM_EMAIL, expires: '2099-01-01' };

/** The flags a view reads as launched whatever the menu: Plus and Pro on sale. */
const ON_SALE = ['gop-plus', 'plus-teasers', 'pro'] as const;
/** Never opened by "everything open": the bottom task bar (owner, 2026-12-30: "drop the task bar"). */
const DROPPED = ['task-navigation'] as const;

/** `owner` is utils/adminAuth.ts isAdminOwner. */
export function allowedViews(admin: boolean, owner: boolean): readonly View[] {
    if (!admin) return ['free'];
    return owner ? VIEWS : ['free', 'plus', 'admin'];
}

/** `plus.open` -> { view, menu }; anything else is no choice. */
export function parseChoice(raw: string | null | undefined): { view: View; menu: Menu } | null {
    const [view, menu, ...rest] = (raw ?? '').split('.');
    return isView(view) && isMenu(menu) && !rest.length ? { view, menu } : null;
}

const clean = (path: string, params: URLSearchParams): string => {
    const kept = new URLSearchParams([...params].filter(([k]) => !VIEW_PARAMS.has(k))).toString();
    return path + (kept ? '?' + kept : '');
};

/** The Set-Cookie and the clean path a switcher link asks for, or null when the query carries no choice. `target` is the path without /preview. */
export function pickedView(url: URL, target: string, cookieHeader: string | null): { cookie: string; to: string } | null {
    const as = url.searchParams.get(VIEW_AS_PARAM);
    const menu = url.searchParams.get(VIEW_MENU_PARAM);
    if (as === null && menu === null) return null;
    const to = PREVIEW_PATH_PREFIX + clean(target, url.searchParams);
    if (as === 'off') return { cookie: sessionCookie(VIEW_AS_COOKIE, '', 0, url), to };
    const held = parseChoice(readCookie(cookieHeader, VIEW_AS_COOKIE));
    // an unknown value changes nothing: the link still lands on the clean page
    const next = `${isView(as) ? as : held?.view ?? 'free'}.${isMenu(menu) ? menu : held?.menu ?? 'today'}`;
    return { cookie: sessionCookie(VIEW_AS_COOKIE, next, VIEW_AS_TTL_S, url), to };
}

/** /account, /billing and the sign-in pages act on the signed-in address itself, so no view is simulated there. */
function isOwnPage(path: string): boolean {
    return isSharedSignInPath(path) || /^\/(account|billing)(\/|$)/.test(path);
}

const flagsFor = (menu: Menu): Record<string, boolean> => Object.fromEntries([
    ...(menu !== 'today' ? PREVIEW_FLAG_NAMES.filter((name) => FLAGS[name] === 'preview') : []).map((name) => [name, true]),
    ...ON_SALE.map((name) => [name, true]),
    ...DROPPED.map((name) => [name, false]),
    [SITE_MENU_FLAG, menu === 'new'],
]);

/**
 * Fill `locals` with the picked viewer. Called by the middleware after it resolved the preview and admin cookies and an
 * admin's ?admin_view= / ?flags=, which still win flag by flag. Never on /admin, whose gate reads the real session.
 */
export function applyViewAs(locals: App.Locals, path: string, search: URLSearchParams, cookieHeader: string | null, owner: boolean): void {
    if (locals.preview !== true || /^\/admin(\/|$)/.test(path)) return;
    const choice = parseChoice(readCookie(cookieHeader, VIEW_AS_COOKIE));
    const allowed = allowedViews(locals.adminAuthed === true, owner);
    // a choice this viewer may not make (an admin session that ended) reads as the free view, never as more
    const view = choice && (allowed.includes(choice.view) ? choice.view : 'free');
    const own = isOwnPage(path);
    locals.viewAs = { view, menu: choice?.menu ?? 'today', allowed, here: clean(path, search), own };
    if (!view || own) return;
    locals.flagOverrides = { ...flagsFor(choice.menu), ...locals.flagOverrides };
    if (view === 'admin') return;
    locals.adminAuthed = false;
    locals.adminPlus = false;
    delete locals.adminUser;
}

type Viewing = Pick<App.Locals, 'viewAs'>;
/** Whether a free, Plus or Pro view is picked. The admin view is the admin's own session. */
const picked = (locals: Viewing): boolean => !!locals.viewAs?.view && locals.viewAs.view !== 'admin';
/** Whether this render's entitlement is the picked one, not the browser's own (which a subscriber's own page keeps). */
export const isSimulated = (locals: Viewing): boolean => picked(locals) && !locals.viewAs?.own;

/** The entitlement a simulated view holds, in place of the browser's own. Pro includes Plus; it is the Professional tier with no add-on. */
export const simulatedPlus = (locals: Viewing): PlusViewer | null =>
    locals.viewAs?.view === 'plus' ? { ...SIM, tier: 'plus' } : simulatedPro(locals);
export const simulatedPro = (locals: Viewing): ProViewer | null =>
    locals.viewAs?.view === 'pro' ? { ...SIM, tier: 'pro', addons: [] } : null;

/** Error reports and page counts: no reader's data, and a view's own script error is worth having. */
const SINKS = ['/api/client-log', '/api/csp-report'];
/** GET requests that act on the browser's real account, or hand over the data itself. */
const REAL_GETS = [/^\/billing\/portal$/, /^\/account\/export$/, /^\/plus\/(api|export)\//, /^\/pro\/file\//, /^\/pro\/(export|board)$/];

/**
 * What a picked view may not do: save, send, buy or download. The site's forms act on a real address (Checkout would start
 * a real payment, /pricing emails a real request, a follow is a real alert). Signing in and out stays real.
 */
export function blockedInView(locals: Viewing, path: string, method: string): boolean {
    const at = path.replace(/\/$/, '');
    if (!picked(locals) || isSharedSignInPath(at) || SINKS.includes(at)) return false;
    return (method !== 'GET' && method !== 'HEAD') || REAL_GETS.some((re) => re.test(at));
}

/**
 * The viewer the Header lists links for. "Today's menu" is the one a visitor gets, so its preview entries (the basketball
 * leagues, the finders) go; the pages themselves stay open to the preview.
 */
export function menuLocals(locals: App.Locals): App.Locals {
    return locals.viewAs?.view && locals.viewAs.menu === 'today' ? { ...locals, preview: false } : locals;
}
