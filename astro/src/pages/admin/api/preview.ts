import type { APIRoute } from 'astro';
import { capRequest, tooLarge } from '../../../utils/feedback';
import { getSecret } from 'astro:env/server';
import { PREVIEW_COOKIE, previewSetCookie, readCookie, sessionCookie, verifyPreviewCookie } from '../../../utils/preview';
import { auditAdmin } from '../../../utils/telemetry';

export const prerender = false;

// Toggle admin preview mode (see utils/features.ts). Behind /admin basic auth
// via the middleware. GET reports state; POST {"on": true|false} sets or
// clears the signed cookie for the whole site (Path=/).
export const GET: APIRoute = async ({ request }) => {
    const enabled = await verifyPreviewCookie(
        readCookie(request.headers.get('cookie'), PREVIEW_COOKIE), getSecret('ADMIN_PASS'));
    return Response.json({ enabled }, { headers: { 'Cache-Control': 'no-store' } });
};

export const POST: APIRoute = async ({ request, locals }) => {
    const secret = getSecret('ADMIN_PASS');
    if (!secret) return Response.json({ ok: false, error: 'ADMIN_PASS not set' }, { status: 500 });
    const capped = await capRequest(request, 1024).catch(() => undefined); // {"on": true|false}
    if (capped === null) return tooLarge();
    let on: unknown;
    try { on = ((await capped!.json()) as { on?: unknown })?.on; } catch { on = undefined; }
    if (typeof on !== 'boolean') {
        return Response.json({ ok: false, error: 'body must be {"on": true|false}' }, { status: 400 });
    }
    const cookie = on
        ? await previewSetCookie(secret, request.url)
        : sessionCookie(PREVIEW_COOKIE, '', 0, request.url);
    auditAdmin(locals, 'preview-toggle', on ? 'on' : 'off', true);
    return Response.json({ ok: true, enabled: on }, {
        headers: { 'Set-Cookie': cookie, 'Cache-Control': 'no-store' },
    });
};
