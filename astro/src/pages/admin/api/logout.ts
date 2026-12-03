import type { APIRoute } from 'astro';
import { ADMIN_COOKIE } from '../../../utils/adminSession';
import { bumpSessVer } from '../../../utils/adminAuth';
import { sessionCookie } from '../../../utils/preview';
import { auditAdmin } from '../../../utils/telemetry';

export const prerender = false;

// Sign-out. For a named account this ends every session of that user on every device
// (bumps admin:sessver:<user>), not just this browser's copy. A shared-login (v1) cookie
// can only be cleared, as before.
export const POST: APIRoute = async ({ request, locals }) => {
    const user = locals.adminUser;
    if (user && user.role !== 'service') {
        const ok = await bumpSessVer(user.user);
        if (!ok) {
            // The other devices are still signed in. Say so and keep this cookie, so the admin
            // can retry from /admin instead of believing every session ended.
            auditAdmin(locals, 'admin-logout', 'session store unavailable; still signed in', false);
            return new Response(null, {
                status: 303,
                headers: { Location: '/admin?signout=failed', 'Cache-Control': 'no-store' },
            });
        }
        auditAdmin(locals, 'admin-logout', 'all sessions ended', true);
    }
    return new Response(null, {
        status: 303,
        headers: {
            Location: '/admin/login',
            'Set-Cookie': sessionCookie(ADMIN_COOKIE, '', 0, request.url),
            'Cache-Control': 'no-store',
        },
    });
};
