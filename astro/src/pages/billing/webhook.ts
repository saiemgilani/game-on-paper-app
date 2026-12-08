import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { getSecret } from 'astro:env/server';
import { readCapped } from '../../utils/feedback';
import { entitlementParts } from '../../utils/entitlements';
import {
    addHold, applySubscriptions, closeDispute, DISPUTE_RESTORES, type Hold, holdReason, invoiceSubscription, liftRefunds, type SubscriptionState,
    MAX_WEBHOOK_BYTES, money, paymentFailedEmail, periodOver, subscriptionState, verifyStripeSignature,
} from '../../utils/billing';
import { sendEmail, updateEntitlement } from '../../resources/pro';
import { writeSubscriptionViews } from '../../resources/account';
import {
    alertDiscord, billingConfigured, eventSeen, getSubscription, invoiceForPayment, markEvent, readHold, readOpenCheckouts, siteUrl, StripeError,
    subscriptionIdsFor, withHolds, writeCustomer, writeHold, writeOpenCheckouts,
} from '../../resources/billing';

export const prerender = false;

// POST /billing/webhook  (lane G5). Stripe calls this; nothing else can: the signature is checked over the
// raw bytes, under a size cap, before anything is parsed. Each event id is applied once (KV, 30 days).
// Any subscription event re-reads every subscription of that address and applies their current states in one
// merge (utils/billing.ts applySubscriptions), so deliveries may arrive late, twice or out of order, and ending
// one subscription never ends access another live one pays for. A full refund of the current period, or a dispute,
// holds its subscription (bill:hold, utils/billing.ts addHold): access ends at once and its later events can't give
// it back; a won dispute or a later paid invoice lifts the hold. A cancel runs to the period end, as before.
// Answers: 2xx = done (Stripe stops), 4xx = never ours, 5xx = try again later (Stripe retries ~3 days).
// ponytail: deliveries for one subscription can run at once (invoice.paid beside subscription.updated); a
// handler that read `active` just before a cancel can write its grant after the cancel's revoke. The grant
// runs only to the paid period's end plus grace; a per-email Durable Object if that ever matters.

/** Not done yet: answer 503 so Stripe sends it again. */
class RetryLater extends Error {}

const reply = (status: number, body: string) => new Response(body, { status, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
const mask = (email: string | null | undefined) => (email ? email.replace(/^(.).*(@.*)$/, '$1***$2') : '(no email)');
const dashboard = (live: boolean, path: string) => `https://dashboard.stripe.com/${live ? '' : 'test/'}${path}`;

/** Apply the current state of every subscription of `id`'s address, held ones ended (`fresh`: holds just written);
 * returns them too (read fresh, never from search). */
async function syncSubscription(id: string, fresh: Record<string, Hold | null> = {}): Promise<{ detail: string; subs: SubscriptionState[] }> {
    const readAt = Date.now();  // before any read: a sync that read later wins in bill:subs
    const raw = await getSubscription(id);
    const s = subscriptionState(raw);
    // ponytail: only subscriptions this Worker's Checkout made carry gop_email; Payment Links stay on /admin
    if (!s.email) return { detail: `${id}: no gop_email; left to /admin`, subs: [s] };
    const others = (await Promise.all((await subscriptionIdsFor(s.email)).filter((x) => x !== id).map(getSubscription)))
        .filter((o) => subscriptionState(o).email === s.email);
    const subs = await withHolds([s, ...others.map(subscriptionState)], fresh);
    let detail = '';
    await updateEntitlement(s.email, (cur) => {
        const r = applySubscriptions(cur, subs);
        detail = r.detail;
        return r.changed ? r.row : undefined;  // unchanged: no write
    });
    // what /account shows (status, renews or ends on); after the grant, so a failed write retries an idempotent sync
    try {
        await writeSubscriptionViews(s.email, [raw, ...others], readAt);
    } catch (err) {
        throw new RetryLater(`status not stored: ${(err as Error).message}`);
    }
    return { detail, subs };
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

/** The subscription whose invoice PaymentIntent `pi` paid, and that invoice; null: not a subscription payment. */
async function paidSubscription(pi: unknown): Promise<{ id: string; invoice: any } | null> {
    const inv = typeof pi === 'string' && pi ? await invoiceForPayment(pi) : null;
    const id = inv ? invoiceSubscription(inv) : null;
    return id ? { id, invoice: inv } : null;
}

/** Hold the subscription payment `pi` paid for (a refund's charge id or a dispute id as `ref`) and end its access.
 * Holds are written before the sync: a retried delivery (a failed alert, a Stripe outage) repeats both, idempotently. */
async function endAccess(kind: 'refund' | 'dispute', ref: string, pi: unknown, at: number): Promise<string> {
    const paid = await paidSubscription(pi);
    if (!paid) return 'not a subscription payment: access unchanged; end any by hand (/admin)';
    // a full refund of a period already over (last month's charge) leaves the current, paid period alone
    if (kind === 'refund' && periodOver(paid.invoice, at)) return `${paid.id}: refunded a period already over; access unchanged`;
    const h = addHold(await readHold(paid.id), kind, ref, at);
    await writeHold(paid.id, h);
    const { detail } = await syncSubscription(paid.id, { [paid.id]: h });
    return `${paid.id} held (${holdReason(h)}): ${detail}. Stripe still bills it: cancel it in the dashboard if it should end`;
}

/** A dispute closed: won (or an inquiry closed) drops it from the hold, and access comes back if nothing else holds
 * the subscription; lost holds it for good; any other outcome keeps it held for a human. */
async function disputeClosed(d: any): Promise<string> {
    const outcome = String(d.status ?? '');
    const paid = await paidSubscription(d.payment_intent);
    if (!paid) return 'not a subscription payment: access unchanged';
    const cur = await readHold(paid.id);
    if (!cur) return `${paid.id}: no hold; access unchanged`;
    const h = closeDispute(cur, String(d.id), outcome);
    await writeHold(paid.id, h);
    const { detail } = await syncSubscription(paid.id, { [paid.id]: h });
    const still = holdReason(h);
    return `${paid.id} ${still ? `still held (${still})` : 'hold lifted'}${DISPUTE_RESTORES.has(outcome) || outcome === 'lost' ? '' : ` (outcome ${outcome || '?'}: decide by hand)`}: ${detail}`;
}

async function handle(event: any): Promise<string> {
    const obj = event.data?.object ?? {};
    const live = event.livemode === true;
    switch (event.type) {
        case 'checkout.session.completed': {
            const email = typeof obj.metadata?.gop_email === 'string' ? obj.metadata.gop_email.trim().toLowerCase() : '';
            if (!email) return 'checkout without gop_email (not ours)';
            await writeOpenCheckouts(email, (await readOpenCheckouts(email)).filter((id) => id !== obj.id));
            if (typeof obj.subscription !== 'string') {
                if (typeof obj.customer === 'string') await writeCustomer(email, obj.customer);
                return 'checkout without a subscription';
            }
            const { detail, subs } = await syncSubscription(obj.subscription);
            // the customer is stored under the address the subscription, read fresh, names now: a retried event after
            // the account moved goes to the new address, and after a deletion (no address) nowhere
            if (typeof obj.customer === 'string' && subs[0]?.email) await writeCustomer(subs[0].email, obj.customer);
            // a typed address isn't checked for a plan before Checkout (that would tell anyone whether it subscribes):
            // a buyer who already had one has now paid twice, so the owner hears of it to refund one. Read from
            // Stripe, not the row, so the order events arrive in doesn't matter. Synced first: a failed alert
            // retries this event, and the sync is idempotent.
            const other = subs.filter((x) => x.id !== obj.subscription && ['active', 'trialing', 'past_due'].includes(x.status));
            if (other.length) {
                await alert('Possible double subscription', [
                    `${mask(email)} bought ${obj.metadata?.gop_plan ?? '?'} (${obj.subscription}) while ${other.map((x) => `${x.id} (${x.plan?.key ?? '?'}, ${x.status})`).join(', ')} is live`,
                    dashboard(live, `customers/${obj.customer ?? ''}`),
                ]);
            }
            return detail;
        }
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
            return (await syncSubscription(String(obj.id))).detail;
        case 'invoice.paid': {
            const id = invoiceSubscription(obj);
            if (!id) return 'not a subscription invoice';
            // a period paid after a refund gives access back (a dispute's hold stays until it closes)
            const cur = await readHold(id);
            const h = cur ? liftRefunds(cur, obj) : null;
            if (cur && h !== cur) await writeHold(id, h);
            return (await syncSubscription(id, h !== cur ? { [id]: h } : {})).detail;
        }
        case 'invoice.payment_failed':
            return paymentFailed(event);
        case 'charge.refunded': {
            // a partial refund changes nothing; a full one (amount_refunded reached amount, over one refund or several)
            // of the current period's payment ends that subscription's access at once
            const at = typeof event.created === 'number' ? event.created : Math.floor(Date.now() / 1000);
            const access = obj.refunded === true ? await endAccess('refund', String(obj.id), obj.payment_intent, at) : 'partial refund: access unchanged';
            return `${access}; ${await alert(`Refund ${money(obj.amount_refunded, obj.currency)} (${obj.refunded ? 'full' : 'partial'})`, [
                `Charge ${money(obj.amount, obj.currency)} by ${mask(obj.billing_details?.email ?? obj.receipt_email)}, customer ${obj.customer ?? '?'}`,
                `Access: ${access}`,
                dashboard(live, `payments/${obj.payment_intent ?? obj.id}`),
            ])}`;
        }
        case 'charge.dispute.created': {
            // treated like a refund (owner decision 3), on any of the subscription's payments; restored if it's won
            const at = typeof event.created === 'number' ? event.created : Math.floor(Date.now() / 1000);
            const access = await endAccess('dispute', String(obj.id), obj.payment_intent, at);
            return `${access}; ${await alert(`Dispute ${money(obj.amount, obj.currency)}: ${obj.reason ?? 'no reason'}`, [
                `Respond by ${obj.evidence_details?.due_by ? new Date(obj.evidence_details.due_by * 1000).toISOString().slice(0, 10) : '?'}`,
                `Access: ${access}`,
                dashboard(live, `disputes/${obj.id}`),
            ])}`;
        }
        case 'charge.dispute.closed': {
            const access = await disputeClosed(obj);
            return `${access}; ${await alert(`Dispute ${obj.status ?? '?'} ${money(obj.amount, obj.currency)}`, [
                `Access: ${access}`,
                dashboard(live, `disputes/${obj.id}`),
            ])}`;
        }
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
        // no such object (another account's, or deleted): retrying can't change it
        if (err instanceof StripeError && err.status === 404) {
            await markEvent(event.id, `${event.type}: ${msg}`);
            return reply(200, 'not applied');
        }
        // anything else Stripe answered (an outage, a rate limit, a revoked key or one missing a permission) and an
        // email or alert not sent: Stripe sends it again, so fixing the key in time loses no purchase
        if (err instanceof RetryLater || err instanceof StripeError) {
            if (err instanceof StripeError && (err.status === 401 || err.status === 403)) console.error('[billing] STRIPE_SECRET_KEY refused: fix the key; Stripe retries for ~3 days');
            return reply(503, 'try again');
        }
        return reply(500, 'failed');  // a bug here: Stripe retries for ~3 days, time to deploy a fix
    }
    await markEvent(event.id, `${event.type}: ${detail}`);
    console.log(`[billing] ${event.type} ${event.id}: ${detail}`);
    return reply(200, 'ok');
};
