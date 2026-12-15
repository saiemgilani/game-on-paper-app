import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { isFeatureEnabled } from '../../utils/features';
import { webhookUrl } from '../../utils/feedback';
import { plusViewer } from '../../resources/pro';
import { postFeedback } from '../../resources/feedbackPost';

export const prerender = false;

// POST /account/feedback ('feedback-inbox', ACC-2026-0182): a paying subscriber's report from the floating Feedback
// button, filed in the #gop-inbox Discord forum like the team's (resources/feedbackPost.ts) with the subscriber's
// own signed-in address as the sender, so the team can reply. Needs the sign-in cookie and a live entitlement of
// any tier (Pro includes Plus): a lapsed or signed-out reader gets 401 and nothing is sent. The tracker files it
// as "Customer" (the address stays in Discord). Rate: the same 10 per sender per 10 minutes as the team's.
//
// CSRF: multipart/form-data is a form type, which Astro's checkOrigin refuses cross-origin, and the sign-in cookie
// is SameSite=Lax; the Origin check below holds on its own too.
export const POST: APIRoute = async ({ locals, request }) => {
    const reply = (status: number, error: string) => Response.json({ ok: false, error }, { status, headers: { 'Cache-Control': 'no-store' } });
    const sentOrigin = request.headers.get('origin');
    if (sentOrigin !== null && sentOrigin !== new URL(request.url).origin) return reply(403, 'cross-origin request');
    if (!isFeatureEnabled('feedback-inbox', locals) || (!isFeatureEnabled('gop-plus', locals) && !isFeatureEnabled('pro', locals))) {
        return reply(404, 'not found');
    }
    // a KV failure reads as no entitlement: the reader is told to sign in again rather than shown a 500
    const viewer = await plusViewer(request.headers.get('cookie'), getSecret('PRO_COOKIE_SECRET')).catch(() => null);
    if (!viewer) return reply(401, 'Sign in with your Game on Paper plan to send feedback.');
    const hook = webhookUrl(getSecret('DISCORD_INBOX_WEBHOOK_URL'));
    if (!hook) return reply(503, "Feedback isn't available right now. Try again later.");
    return postFeedback(request, locals, hook, {
        sender: viewer.email,
        actor: `customer, ${viewer.tier}`,
        trackerSender: 'Customer',
        // ponytail: no audit trail for a subscriber's post (the admin log is the team's); Discord holds the report
        audit: () => {},
    });
};
