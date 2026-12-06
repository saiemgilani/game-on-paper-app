import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { getSecret } from 'astro:env/server';
import { readCapped } from '../../utils/feedback';
import { entitlementParts } from '../../utils/entitlements';
import {
    applySubscription, invoiceSubscription, MAX_WEBHOOK_BYTES, money, paymentFailedEmail, subscriptionState, verifyStripeSignature,
} from '../../utils/billing';
import { sendEmail, updateEntitlement } from '../../resources/pro';
import {
    alertDiscord, billingConfigured, eventSeen, getSubscription, markEvent, readOpenCheckouts, siteUrl, StripeError, writeCustomer,
    writeOpenCheckouts,
} from '../../resources/billing';

export const prerender = false;

// POST /billing/webhook  (lane G5). Stripe calls this; nothing else can: the signature is checked over the
// raw bytes, under a size cap, before anything is parsed. Each event id is applied once (KV, 30 days).
// Any subscription event re-reads the subscription and applies its current state through the shared
// entitlement merge (utils/entitlements.ts), so deliveries may arrive late, twice or out of order.
// Answers: 2xx = done (Stripe stops), 4xx = never ours, 5xx = try again later (Stripe retries ~3 days).
// ponytail: deliveries for one subscription can run at once (invoice.paid beside subscription.updated); a
// handler that read `active` just before a cancel can write its grant after the cancel's revoke. The grant
// runs only to the paid period's end plus grace; a per-email Durable Object if that ever matters.

/** Not done yet: answer 503 so Stripe sends it again. */
class RetryLater extends Error {}

const reply = (status: number, body: string) => new Response(body, { status, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
const mask = (email: string | null | undefined) => (email ? email.replace(/^(.).*(@.*)$/, '$1***$2') : '(no email)');
const dashboard = (live: boolean, path: string) => `https://dashboard.stripe.com/${live ? '' : 'test/'}${path}`;

async function syncSubscription(id: string): Promise<string> {
    const s = subscriptionState(await getSubscription(id));
    // ponytail: only subscriptions this Worker's Checkout made carry gop_email; Payment Links stay on /admin
    if (!s.email) return `${id}: no gop_email; left to /admin`;
    let detail = '';
    await updateEntitlement(s.email, (cur) => {
        const r = applySubscription(cur, s);
        detail = r.detail;
        return r.changed ? r.row : undefined;  // unchanged: no write
    });
    if (s.customer) await writeCustomer(s.email, s.customer);
    return detail;
}

async function paymentFailed(event: any): Promise<string> {
    const inv = event.data.object;
    // the first payment fails inside Checkout, where the buyer sees it
    if (inv.billing_reason === 'subscription_create') return 'first payment: shown in Checkout';
    const id = invoiceSubscription(inv);
    if (!id) return 'not a subscription invoice';
    const s = subscriptionState(await getSubscription(id));
    if (!s.email) return `${id}: no gop_email`;
    // paid since, or already ended: nothing to ask for
    if (s.status !== 'past_due') return `${id} ${s.status}: no email`;
    // access runs to the stored date (past_due never extends it), not the new unpaid period
    const parts = entitlementParts(await (env as any).SESSION.get(`pro:ent:${s.email}`, 'json'));
    const through = parts[s.plan?.product ?? 'pro']?.expires?.slice(0, 10) ?? null;
    const mail = paymentFailedEmail({
        plan: s.plan?.label ?? 'Game on Paper', through, site: siteUrl(),
        payUrl: typeof inv.hosted_invoice_url === 'string' ? inv.hosted_invoice_url : null,
        attempt: typeof inv.attempt_count === 'number' ? inv.attempt_count : null,
    });
    // the event id keys the send, so a retried delivery never mails twice
    if (!await sendEmail({ to: s.email, ...mail, idempotencyKey: `stripe-${event.id}` })) throw new RetryLater('payment-failed email not sent');
    return `${id}: payment-failed email sent to ${mask(s.email)}`;
}

async function alert(title: string, lines: string[]): Promise<string> {
    const r = await alertDiscord(title, lines.join('\n'));
    if (r === 'failed') throw new RetryLater('Discord alert not delivered');
    return `${title}: ${r}`;
}

async function handle(event: any): Promise<string> {
    const obj = event.data?.object ?? {};
    const live = event.livemode === true;
    switch (event.type) {
        case 'checkout.session.completed': {
            const email = typeof obj.metadata?.gop_email === 'string' ? obj.metadata.gop_email.trim().toLowerCase() : '';
            if (!email) return 'checkout without gop_email (not ours)';
            if (typeof obj.customer === 'string') await writeCustomer(email, obj.customer);
            await writeOpenCheckouts(email, (await readOpenCheckouts(email)).filter((id) => id !== obj.id));
            if (typeof obj.subscription !== 'string') return 'checkout without a subscription';
            // a typed address isn't checked for a plan before Checkout (that would tell anyone whether it subscribes):
            // a buyer who already had one has now paid twice, so the owner hears of it to refund one
            const before = entitlementParts(await (env as any).SESSION.get(`pro:ent:${email}`, 'json'));
            const other = [before.pro, before.plus].find((p) => p && p.sub !== obj.subscription);
            if (other) {
                await alert('Possible double subscription', [
                    `${mask(email)} bought ${obj.metadata?.gop_plan ?? '?'} (${obj.subscription}) while holding a plan to ${other.expires.slice(0, 10)} (${other.sub ?? 'hand-made'})`,
                    dashboard(live, `customers/${obj.customer ?? ''}`),
                ]);
            }
            return syncSubscription(obj.subscription);
        }
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
            return syncSubscription(String(obj.id));
        case 'invoice.paid': {
            const id = invoiceSubscription(obj);
            return id ? syncSubscription(id) : 'not a subscription invoice';
        }
        case 'invoice.payment_failed':
            return paymentFailed(event);
        case 'charge.refunded':
            // ponytail: alert only; the owner decides whether a refund also ends access (/admin, Portal)
            return alert(`Refund ${money(obj.amount_refunded, obj.currency)} (${obj.refunded ? 'full' : 'partial'})`, [
                `Charge ${money(obj.amount, obj.currency)} by ${mask(obj.billing_details?.email ?? obj.receipt_email)}, customer ${obj.customer ?? '?'}`,
                dashboard(live, `payments/${obj.payment_intent ?? obj.id}`),
            ]);
        case 'charge.dispute.created':
            return alert(`Dispute ${money(obj.amount, obj.currency)}: ${obj.reason ?? 'no reason'}`, [
                `Respond by ${obj.evidence_details?.due_by ? new Date(obj.evidence_details.due_by * 1000).toISOString().slice(0, 10) : '?'}`,
                dashboard(live, `disputes/${obj.id}`),
            ]);
        default:
            return `${event.type}: ignored`;
    }
}

export const POST: APIRoute = async ({ request }) => {
    const secret = getSecret('STRIPE_WEBHOOK_SECRET');
    if (!secret || !billingConfigured()) return reply(503, 'billing not configured');
    if (Number(request.headers.get('content-length') ?? 0) > MAX_WEBHOOK_BYTES) return reply(413, 'too large');
    if (!request.body) return reply(400, 'empty');
    let raw: Uint8Array | null;
    try { raw = await readCapped(request.body, MAX_WEBHOOK_BYTES); } catch { raw = null; }
    if (raw === null) return reply(413, 'too large');
    if (!await verifyStripeSignature(raw, request.headers.get('stripe-signature'), secret)) return reply(400, 'bad signature');

    let event: any;
    try { event = JSON.parse(new TextDecoder().decode(raw)); } catch { return reply(400, 'not JSON'); }
    if (typeof event?.id !== 'string' || typeof event?.type !== 'string') return reply(400, 'not an event');
    if (await eventSeen(event.id)) return reply(200, 'already applied');

    let detail: string;
    try {
        detail = await handle(event);
    } catch (err) {
        const msg = (err as Error).message;
        console.error(`[billing] ${event.type} ${event.id}: ${msg}`);
        // a Stripe outage, a rate limit, an email or alert not sent: Stripe sends it again
        if (err instanceof RetryLater || (err instanceof StripeError && (err.status === 0 || err.status === 429 || err.status >= 500))) {
            return reply(503, 'try again');
        }
        // Stripe's own final answer (no such subscription, another account's object): retrying can't change it
        if (err instanceof StripeError) {
            await markEvent(event.id, `${event.type}: ${msg}`);
            return reply(200, 'not applied');
        }
        return reply(500, 'failed');  // a bug here: Stripe retries for ~3 days, time to deploy a fix
    }
    await markEvent(event.id, `${event.type}: ${detail}`);
    console.log(`[billing] ${event.type} ${event.id}: ${detail}`);
    return reply(200, 'ok');
};
