import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { isFeatureEnabled } from '../../../utils/features';
import { webhookUrl } from '../../../utils/feedback';
import { postFeedback } from '../../../resources/feedbackPost';
import { auditAdmin } from '../../../utils/telemetry';

export const prerender = false;

// POST /admin/api/feedback ('feedback-inbox'): the floating button's report, as a new post in
// the #gop-inbox Discord forum (utils/feedback.ts). Behind /admin via the middleware like every
// /admin/api route (admin cookie or basic auth), and checked again here.
//
// The webhook URL lives only in the DISCORD_INBOX_WEBHOOK_URL secret: it is never logged, never
// echoed, never sent to the browser, and nothing in the request picks a host: the only other URL
// fetched is the fixed Data API mirror (utils/feedbackTracker.ts). The post itself, the rate limit and
// the tracker entry are resources/feedbackPost.ts, shared with a subscriber's POST /account/feedback.
//
// CSRF: multipart/form-data is a form type, which Astro's checkOrigin (on by default) refuses
// cross-origin, and the admin cookie is SameSite=Lax. The Origin check below holds on its own
// too: a browser resends cached basic-auth credentials cross-site whatever SameSite says.
const NO_STORE = { 'Cache-Control': 'no-store' };

export const POST: APIRoute = async (context) => {
    const { locals, request } = context;
    const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status, headers: NO_STORE });
    if (locals.adminAuthed !== true) return reply(401, { ok: false, error: 'auth required' });
    // every refusal past the session check is audited: a refused attempt is still an admin action
    const bad = (error: string, detail: string, status = 400) => {
        auditAdmin(locals, 'feedback', `${detail} (rejected: ${error})`, false);
        return reply(status, { ok: false, error });
    };
    // a browser always sends Origin on a cross-origin POST; a scripted caller (curl -u) sends none
    const origin = new URL(request.url).origin;
    const sentOrigin = request.headers.get('origin');
    if (sentOrigin !== null && sentOrigin !== origin) return bad('cross-origin request', 'cross-origin', 403);
    if (!isFeatureEnabled('feedback-inbox', locals)) return bad('not found', 'flag off', 404);
    const hook = webhookUrl(getSecret('DISCORD_INBOX_WEBHOOK_URL'));
    if (!hook) return bad("Feedback isn't configured: DISCORD_INBOX_WEBHOOK_URL is not set.", 'webhook unset', 503);

    return postFeedback(request, locals, hook, {
        actor: locals.adminActor ?? 'admin-cookie',
        audit: (detail, ok) => auditAdmin(locals, 'feedback', detail, ok),
    });
};
