import type { APIRoute } from 'astro';
import { ADMIN_COOKIE } from '../../../utils/adminSession';
import { bumpSessVer } from '../../../utils/adminAuth';
import { sessionCookie } from '../../../utils/preview';
import { auditAdmin } from '../../../utils/telemetry';

export const prerender = false;

// Sign-out. For a named account this ends every session of that user on every device
// (bumps admin:sessver:<user>), not just this browser's copy. A shared-login (v1) cookie
// can only be cleared, as before. This browser is always signed out, even when the version
// can't be written (someone signing out of a shared machine must not stay signed in there);
// the login page then says the other devices may still be signed in.
export const POST: APIRoute = async ({ request, locals }) => {
    const user = locals.adminUser;
    let location = '/admin/login';
    if (user && user.role !== 'service') {
        const ok = await bumpSessVer(user.user);
        auditAdmin(locals, 'admin-logout', ok ? 'all sessions ended' : 'this browser only; session store unavailable', ok);
        if (!ok) location = '/admin/login?err=signout-partial';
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
