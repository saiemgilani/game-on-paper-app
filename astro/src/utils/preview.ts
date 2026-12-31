// Preview mode: an HMAC-signed, expiring cookie that lets an admin see
// in-development features on the PUBLIC site. The middleware treats a valid
// cookie as "this response must never be cached" (Workers Caching would
// otherwise serve the preview variant to everyone), sets locals.preview, and
// components gate on it via utils/features.ts.
//
// The cookie grants view-only access to unreleased UI, nothing more; it is
// signed with ADMIN_PASS so it cannot be minted client-side, and it expires.

export const PREVIEW_COOKIE = 'gop_preview';
// Thirty days: the cookie expires SILENTLY -- pages just revert to the public
// variant with no signal (the on-page PREVIEW badge disappearing is the only
// tell) -- and it grants view-only access to unreleased UI, so a long life
// costs nothing. The /admin button always shows the live state.
export const PREVIEW_TTL_S = 30 * 24 * 60 * 60;

// Magic link: ?preview_key=<token> on ANY site URL. The middleware verifies
// it, sets the preview cookie, and redirects onto the uncacheable /preview
// surface -- one click for a colleague on any browser, no admin login. The
// token is purpose-separated from the cookie (different HMAC message) so one
// can never be replayed as the other.
export const PREVIEW_LINK_PARAM = 'preview_key';
// The uncacheable preview surface: /preview/<path> renders <path> with
// preview features on. Needed because a Workers Caching HIT on a public URL
// never runs the middleware, so a preview cookie is invisible there.
export const PREVIEW_PATH_PREFIX = '/preview';
// The preview switcher's choices (utils/viewAs.ts), read on this surface only: utils/cacheKey.ts drops them from any other URL.
export const VIEW_AS_PARAM = 'view_as';
export const VIEW_MENU_PARAM = 'view_menu';
export const VIEW_PARAMS: ReadonlySet<string> = new Set([VIEW_AS_PARAM, VIEW_MENU_PARAM]);
export const PREVIEW_LINK_TTL_S = 14 * 24 * 60 * 60;

// The pages that prerender (`export const prerender = true`), as paths without a trailing slash.
// They are static files with no server component, so the /preview surface cannot rewrite into them
// (that answers 500), and a build-time page holds no preview state to show; the surface sends
// them to their public URL. test/previewPrerendered.test.ts keeps the list in step with src/pages.
export const PRERENDERED_PATHS: readonly string[] = ['/changelog', '/changelog/latest', '/sitemap.xml'];

/** Whether a path (no query) is a prerendered page; a trailing slash doesn't matter. */
export function isPrerenderedPath(pathname: string): boolean {
    return PRERENDERED_PATHS.includes(pathname.replace(/\/+$/, '') || '/');
}

/**
 * A same-site path, kept on the /preview surface when the page is on it. Footer.astro
 * rewrites links at click time; this is for script navigations (window.location) that
 * the rewrite never sees. `/previewer` is not the surface.
 */
export function keepPreviewSurface(target: string, pathname: string): string {
    const onPreview = pathname === PREVIEW_PATH_PREFIX || pathname.startsWith(`${PREVIEW_PATH_PREFIX}/`);
    return onPreview ? `${PREVIEW_PATH_PREFIX}${target}` : target;
}

export async function hmacHex(secret: string, msg: string): Promise<string> {
    const key = await crypto.subtle.importKey(
        'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
    return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function mintToken(secret: string, purpose: string, ttlS: number, nowS: number): Promise<string> {
    const expiry = nowS + ttlS;
    return `v1.${expiry}.${await hmacHex(secret, `${purpose}:${expiry}`)}`;
}

async function verifyToken(value: string | undefined | null, secret: string | undefined,
                           purpose: string, nowS: number): Promise<boolean> {
    if (!value || !secret) return false;
    const [v, expiryRaw, sig] = value.split('.');
    const expiry = Number(expiryRaw);
    if (v !== 'v1' || !Number.isFinite(expiry) || expiry <= nowS || !sig) return false;
    const expected = await hmacHex(secret, `${purpose}:${expiry}`);
    if (sig.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
}

export async function mintPreviewCookie(secret: string, nowS = Math.floor(Date.now() / 1000)): Promise<string> {
    return mintToken(secret, 'gop-preview', PREVIEW_TTL_S, nowS);
}

export async function verifyPreviewCookie(value: string | undefined | null, secret: string | undefined,
                                          nowS = Math.floor(Date.now() / 1000)): Promise<boolean> {
    return verifyToken(value, secret, 'gop-preview', nowS);
}

export async function mintPreviewLink(secret: string, nowS = Math.floor(Date.now() / 1000)): Promise<string> {
    return mintToken(secret, 'gop-preview-link', PREVIEW_LINK_TTL_S, nowS);
}

export async function verifyPreviewLink(value: string | undefined | null, secret: string | undefined,
                                        nowS = Math.floor(Date.now() / 1000)): Promise<boolean> {
    return verifyToken(value, secret, 'gop-preview-link', nowS);
}

// The one Set-Cookie shape for every signed session cookie the site mints --
// preview and admin alike -- so the attributes can never drift apart.
//
// Path=/ because both cookies are read on EVERY path: the preview flags gate
// public pages, and the middleware resolves the admin session site-wide for
// the game page's admin tools (utils/adminView.ts). A narrower path silently
// withholds the cookie from exactly the pages that need it.
//
// `Secure` is dropped when the request itself is not https. Production is
// https so nothing changes there, but a local `astro dev` serves plain http,
// where a Secure cookie is DISCARDED on arrival -- which is why the admin
// session never stuck on localhost.
export function sessionCookie(name: string, value: string, maxAgeS: number, requestUrl: string | URL): string {
    const secure = new URL(requestUrl).protocol === 'https:' ? ' Secure;' : '';
    return `${name}=${value}; Path=/; Max-Age=${maxAgeS}; HttpOnly;${secure} SameSite=Lax`;
}

export async function previewSetCookie(secret: string, requestUrl: string | URL): Promise<string> {
    return sessionCookie(PREVIEW_COOKIE, await mintPreviewCookie(secret), PREVIEW_TTL_S, requestUrl);
}

export function readCookie(header: string | null, name: string): string | null {
    for (const part of (header ?? '').split(';')) {
        const [k, ...rest] = part.trim().split('=');
        if (k === name) return rest.join('=');
    }
    return null;
}
