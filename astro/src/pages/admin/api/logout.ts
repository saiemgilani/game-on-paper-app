import type { APIRoute } from 'astro';
import { ADMIN_COOKIE, verifyAdminSession } from '../../../utils/adminSession';
import { adminAuthConfig, bumpSessVer, readSessVer } from '../../../utils/adminAuth';
import { sessionCookie } from '../../../utils/preview';
import { auditAdmin } from '../../../utils/telemetry';

export const prerender = false;

// Sign-out. For a named account this ends every session of that user on every device
// (bumps admin:sessver:<user>), not just this browser's copy. A shared-login (v1) cookie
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
    const user = locals.adminUser;
    let location = '/admin/login';
    if (user && user.role !== 'service') {
        const ok = await bumpSessVer(user.user);
        auditAdmin(locals, 'admin-logout', ok ? 'all sessions ended' : 'this browser only; session store unavailable', ok);
        if (!ok) location = '/admin/login?err=signout-partial';
    } else if (!locals.adminAuthed) {
        // No verified session. If the cookie is a genuine one we couldn't check because the
        // session store can't be read, nothing can be revoked: clear this browser and say so.
        const value = request.headers.get('cookie')?.match(new RegExp(`(?:^|;\\s*)${ADMIN_COOKIE}=([^;]*)`))?.[1];
        const cfg = adminAuthConfig();
        const s = value && cfg.mode === 'accounts' ? await verifyAdminSession(value, cfg.sessionSecret) : null;
        if (s && (await readSessVer(s.user)) === null) {
            auditAdmin({ ...locals, adminActor: s.user }, 'admin-logout', 'this browser only; session store unavailable', false);
            location = '/admin/login?err=signout-partial';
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
