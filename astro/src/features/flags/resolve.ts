import { FLAGS, type FlagName } from './registry';

/**
 * The basketball depth layer Plus sells (owner 2026-12-06, Option B; gap G-B on ACC-2026-0181): lineups and on/off, the
 * impact and WAR family, play types and styles, situational splits, shot filters, the league shot map, careers and the
 * college bracketology's tournament odds (owner 2026-12-12: a reader without Plus gets the first rows and the Plus card). The
 * game finder, every league's, is a Plus page of its own ('game-finder', utils/plus.ts isGameFinderPage), not a section.
 * Free keeps scoreboards, game pages, traditional stats, standings, the basic boards and BPM, the one headline impact
 * number (owner 2026-12-07: the player page's and compare's Impact show BPM alone without Plus).
 *
 * While 'gop-plus' is on for the viewer, each of these flags is on only for a Plus viewer (`locals.plus`) or a signed-in
 * admin outside ?admin_view=live (`locals.adminPlus`, hasPlusView), so every
 * section that checks its flag drops out of the free page by itself. The middleware reads a signed-in visitor's
 * entitlement on basketball paths (utils/plus.ts isBasketballPath), the page a Plus viewer gets is no-store, and
 * cacheKey.ts rendersForPlus keeps a Plus viewer off the shared copy; everyone else gets the cached free page.
 * The league shot map, a depth page of its own, the value/POE and lineup leaderboards, the NBA's Season vs Current impact
 * view and the college impact board go to the Plus card instead of a 404 (utils/plus.ts isPlusGatedPage); the pros'
 * impact board shows a viewer without Plus BPM alone (owner 2026-12-11, NM-0374). With 'gop-plus' off, nothing changes.
 */
export const BBALL_PLUS_FLAGS: ReadonlySet<string> = new Set<FlagName>([
    'bball-lineups', 'bball-lineup-finder', 'bball-player-table', 'bball-on-off', 'bball-player-on-off', 'bball-ingame-lineups', 'bball-lineup-shotchart',
    'bball-impact', 'bball-current-impact', 'wnba-current-impact', 'bball-war', 'bball-war-boards', 'bball-epv', 'bball-poe',
    'bball-impact-scatter', 'bball-college-impact-scatter', 'bball-impact-box', 'bball-play-types', 'bball-play-styles', 'bball-situational',
    'bball-projected-box', 'wnba-play-styles', 'bball-shot-filters', 'bball-league-shots', 'bball-career', 'bball-bracketology-odds',
    'bball-career-chart', 'bball-win-profile', 'bball-multi-year-impact', 'bball-league-minutes', 'bball-garbage-free', 'bball-wall-group',
]);

/**
 * The basketball market panels Pro sells beside its odds board (owner 2026-12-11 22:00 ET, "Move them to pro odds"): the
 * game page's Lines and markets (BB-G43) and player props (BB-G44). Each is on only for a viewer whose entitlement opens
 * /pro/odds (`locals.pro`, resources/pro.ts proOddsViewer: every Pro tier, never Plus alone) or a signed-in admin (below), so without one the panel and
 * its Data API reads drop out of the page, and our own pregame win probability (BB-G18's card) stays free. Unlike the Plus
 * layer this does not wait on a launch: both flags were preview-only, so no free viewer loses anything, and a preview
 * viewer without Pro gets the page without them too. The middleware reads the entitlement on a basketball game page,
 * a Pro render is no-store, and cacheKey.ts rendersForPro keeps a Pro viewer off the shared copy once either flag is 'on'.
 * A signed-in admin counts as Pro for these two (owner 2026-12-11 23:05 ET), and for nothing else Pro opens: an admin's
 * render is no-store and skips Workers Caching already.
 */
export const BBALL_PRO_FLAGS: ReadonlySet<string> = new Set<FlagName>(['bball-lines', 'bball-props']);
/** The NFL game page's Pro panel (ACC-2026-0367): gated exactly like BBALL_PRO_FLAGS, on an NFL game page. */
export const NFL_PRO_FLAGS: ReadonlySet<string> = new Set<FlagName>(['nfl-props']);

/** Whether a flag's own state (and an admin override) turns it on for this viewer, before any Plus gate. */
export function isFlagLive(
    name: string,
    locals: { preview?: boolean; flagOverrides?: Record<string, boolean> } | undefined,
): boolean {
    // An admin's per-request override wins over both the flag state and the
    // preview cookie; it is only ever populated for an authenticated admin.
    const override = locals?.flagOverrides?.[name];
    if (override !== undefined) return override;
    const state = FLAGS[name] ?? 'off';
    if (state === 'on') return true;
    if (state === 'preview') return locals?.preview === true;
    return false;
}

/**
 * Whether 'gop-plus' has launched for this request: its state is 'on', or an admin's override says so. The basketball
 * depth layer (BBALL_PLUS_FLAGS) turns Plus-only only then; while 'gop-plus' is in preview, a preview viewer keeps
 * today's basketball pages (cacheKey.ts rendersForPlus keys on the same 'on' state).
 */
export function isPlusLaunched(locals: { flagOverrides?: Record<string, boolean> } | undefined): boolean {
    return locals?.flagOverrides?.['gop-plus'] ?? FLAGS['gop-plus'] === 'on';
}

/**
 * Before 'gop-plus' launches, an ordinary visitor: the basketball sections can open first (owner 2026-12-29), and then what
 * Plus will sell is left out of their pages, with no Plus card and no link to it. A preview viewer, an admin and a Plus
 * viewer keep it. Once Plus launches this is false for everyone and the gates in utils/plus.ts take over.
 * WITHHOLD_PLUS is false only in the PR evidence build (scripts/lighthouse-compare.mjs rewrites it in its own worktrees),
 * so a pull request that changes a Plus section is still photographed with it.
 */
const WITHHOLD_PLUS: boolean = true;
export function isPlusWithheld(
    locals: { preview?: boolean; flagOverrides?: Record<string, boolean>; plus?: unknown; adminPlus?: boolean } | undefined,
): boolean {
    return WITHHOLD_PLUS && !isPlusLaunched(locals) && locals?.preview !== true && !hasPlusView(locals);
}

/** Whether the basketball Plus layer is closed to this viewer: withheld before the launch, or launched and not theirs. */
export function isPlusClosed(locals: Parameters<typeof isPlusWithheld>[0]): boolean {
    return isPlusLaunched(locals) ? !hasPlusView(locals) : isPlusWithheld(locals);
}

/**
 * Whether a feature renders for this viewer: its flag is live, a Pro-only flag (BBALL_PRO_FLAGS) has a Pro viewer or a
 * signed-in admin, and a Plus-only flag (BBALL_PLUS_FLAGS) has a Plus viewer once Plus launched. Before that an 'on'
 * Plus-only flag is withheld from an ordinary visitor (isPlusWithheld); an admin's ?flags= override still shows it.
 */
export function isFeatureEnabled(
    name: string,
    locals: { preview?: boolean; flagOverrides?: Record<string, boolean>; plus?: unknown; pro?: unknown; adminAuthed?: boolean; adminPlus?: boolean } | undefined,
): boolean {
    if (!isFlagLive(name, locals)) return false;
    // A signed-in admin counts as Pro for these flags alone (owner 2026-12-11 23:05 ET), so the admin flag toggle shows them;
    // an admin's render is no-store and skips Workers Caching already (middleware.ts withPreviewCacheGuard, cacheKey.ts skipsCache).
    if (BBALL_PRO_FLAGS.has(name) || NFL_PRO_FLAGS.has(name)) return !!locals?.pro || locals?.adminAuthed === true;
    if (!BBALL_PLUS_FLAGS.has(name)) return true;
    return isPlusLaunched(locals) ? hasPlusView(locals) : locals?.flagOverrides?.[name] === true || !isPlusWithheld(locals);
}

/** A Plus viewer, or a signed-in admin outside ?admin_view=live (middleware.ts sets locals.adminPlus). */
export function hasPlusView(locals: { plus?: unknown; adminPlus?: boolean } | undefined): boolean {
    return !!locals?.plus || locals?.adminPlus === true;
}

/**
 * Is the flag public for this request: 'on', or an admin's per-request override. Unlike
 * isFeatureEnabled it is NOT true for a preview-cookie holder, so a 'preview' flag adds nothing to a
 * public-facing surface (the Header's Tools menu) for them. The football Header's league switch asks
 * Astro.locals.preview itself, so a preview viewer sees the preview leagues there (BB-G31).
 */
export function isFeaturePublic(name: string, locals: { flagOverrides?: Record<string, boolean> } | undefined): boolean {
    const override = locals?.flagOverrides?.[name];
    return override !== undefined ? override : FLAGS[name] === 'on';
}
