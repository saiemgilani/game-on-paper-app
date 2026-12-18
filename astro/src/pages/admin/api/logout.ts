import type { APIRoute } from 'astro';
import { ADMIN_COOKIE, verifyAdminSession } from '../../../utils/adminSession';
import { adminAuthConfig, bumpSessVer, readSessVer, type AccountSource } from '../../../utils/adminAuth';
import { kvAccountsLive, readUiAccount } from '../../../utils/adminAccounts';
import { sessionCookie } from '../../../utils/preview';
import { auditAdmin } from '../../../utils/telemetry';

export const prerender = false;

// Sign-out. For a named account this ends every session of that user on every device
// (bumps its session version: admin:sessver:<user>, or admin:sessver-ui:<user> for a UI account), not just this browser's copy. A shared-login (v1) cookie
// can only be cleared, as before. This browser is always signed out, even when the version
// can't be written (someone signing out of a shared machine must not stay signed in there);
// the login page then says the other devices may still be signed in. The middleware lets this
// route through unauthenticated for that reason (with KV unreadable no session verifies), so it
// refuses a cross-site post here: only the sign-out button on /admin may clear the cookie.
export const POST: APIRoute = async ({ request, locals }) => {
    const origin = request.headers.get('origin');
    if (origin !== null && origin !== new URL(request.url).origin) {
        return new Response('cross-site sign-out refused', { status: 403, headers: { 'Cache-Control': 'no-store' } });
    }
    let location = '/admin/login';
    const unavailable = 'this browser only; session store unavailable';
    const endAll = async (user: string, source: AccountSource) => {
        const ok = await bumpSessVer(user, source);
        auditAdmin({ ...locals, adminActor: user }, 'admin-logout', ok ? 'all sessions ended' : unavailable, ok);
        if (!ok) location = '/admin/login?err=signout-partial';
    };
    // A UI account that hasn't chosen its password yet is signed in as "pending": its sign-out
    // ends its sessions too, or the temporary-password session would outlive the button.
    const user = locals.adminUser ?? locals.adminPending;
    if (user && user.role !== 'service') {
        await endAll(user.user, user.source === 'ui' ? 'ui' : 'secret');
    } else if (!locals.adminAuthed) {
        // No verified session, which with a genuine cookie means the middleware couldn't read its
        // version. Check again here: if the version now reads and matches, it was a live session
        // after all, so end it everywhere; if it still can't be read, nothing can be revoked, so
        // clear this browser and say so. A revoked cookie, or one for a removed account, is just cleared.
        const value = request.headers.get('cookie')?.match(new RegExp(`(?:^|;\\s*)${ADMIN_COOKIE}=([^;]*)`))?.[1];
        const cfg = adminAuthConfig();
        const s = value && cfg.mode === 'accounts' ? await verifyAdminSession(value, cfg.sessionSecret) : null;
        let source: AccountSource | null = null;
        let storeDown = false;
        if (s && cfg.mode === 'accounts' && cfg.accounts.some((a) => a.u === s.user)) source = 'secret';
        else if (s && kvAccountsLive()) {
            const row = await readUiAccount(s.user);
            if (row === 'unavailable') storeDown = true;
            else if (row) source = 'ui';
        }
        if (s && storeDown) {
            auditAdmin({ ...locals, adminActor: s.user }, 'admin-logout', unavailable, false);
            location = '/admin/login?err=signout-partial';
        } else if (s && source) {
            const ver = await readSessVer(s.user, source);
            if (ver === s.ver) await endAll(s.user, source);
            else if (ver === null) {
                auditAdmin({ ...locals, adminActor: s.user }, 'admin-logout', unavailable, false);
                location = '/admin/login?err=signout-partial';
            }
        }
    }
    return new Response(null, {
        status: 303,
        headers: {
            Location: location,
            'Set-Cookie': sessionCookie(ADMIN_COOKIE, '', 0, request.url),
            'Cache-Control': 'no-store',
        },
    });
};
