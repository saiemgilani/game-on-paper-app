import { recordOrNull } from '../../utils/record';
import type { APIRoute } from 'astro';
import { captureException } from '@sentry/cloudflare';
import { env } from 'cloudflare:workers';
import { getSecret } from 'astro:env/server';
import { readCapped } from '../../utils/feedback';
import { entitlementParts } from '../../utils/entitlements';
import { normalizeEmail } from '../../utils/pro';
import {
    addHold, closeDispute, DISPUTE_RESTORES, holdReason, invoiceSubscription,
    MAX_WEBHOOK_BYTES, money, paymentFailedEmail, periodOver, subscriptionState, verifyStripeSignature,
} from '../../utils/billing';
import { sendEmail } from '../../resources/pro';
import {
    alertDiscord, billingConfigured, eventSeen, getSubscription, invoiceForPayment, markEvent, readHold, readOpenCheckouts, siteUrl, StripeError,
    writeCustomer, writeOpenCheckouts,
} from '../../resources/billing';
import { RetryLater, syncSubscription } from '../../resources/billingSync';
import { enqueue } from '../../resources/jobs';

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
// With 'queue-webhooks' on and its queue declared (resources/jobs.ts) the route only checks the event and queues it, and the
// queue applies events one at a time, so that takes a failed send, whose event is applied here, at the same moment. It tries a
// failed event for about three days, as Stripe does.

const reply = (status: number, body: string) => new Response(body, { status, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
const mask = (email: unknown) => (typeof email === 'string' && email ? email.replace(/^(.).*(@.*)$/, '$1***$2') : '(no email)');
const dashboard = (live: boolean, path: string) => `https://dashboard.stripe.com/${live ? '' : 'test/'}${path}`;

// The signature authenticates the bytes. Only rely on fields checked for the event being handled.
type StripeObject = Record<string, unknown>;
export interface StripeEvent {
    id: string;
    type: string;
    created: unknown;
    livemode: boolean;
    object: StripeObject | null;
    subscriptionToSync: string | null;
}

/**
 * The fields the handlers below read, and no other: a queued event waits in Cloudflare's queue, up to 14 days in the dead-letter
 * one, where deleting an account doesn't reach it, so a buyer's name, postal address, phone and card details never go in. The
 * route applies the same cut object, so the tests catch a handler that reads a field missing here.
 */
const FIELDS = [
    'id', 'object', 'customer', 'subscription', 'payment_intent', 'status', 'reason', 'currency', 'amount', 'amount_refunded',
    'refunded', 'billing_reason', 'hosted_invoice_url', 'attempt_count',
] as const;
function pick(from: unknown, keys: readonly string[]): StripeObject | undefined {
    const o = recordOrNull(from);
    return o ? Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]])) : undefined;
}
/** a reference is an id, or the object itself where Stripe expanded it: only its id is kept */
const refOnly = (v: unknown) => pick(v, ['id']) ?? v;
function cut(o: StripeObject): StripeObject {
    const kept = pick(o, FIELDS)!;
    for (const k of ['customer', 'subscription'] as const) if (k in kept) kept[k] = refOnly(kept[k]);
    const billed = recordOrNull(o.billing_details)?.email ?? o.receipt_email;
    return {
        ...kept,
        metadata: pick(o.metadata, ['gop_email', 'gop_plan']),
        parent: { subscription_details: { subscription: refOnly(recordOrNull(recordOrNull(o.parent)?.subscription_details)?.subscription) } },
        evidence_details: pick(o.evidence_details, ['due_by']),
        // only ever shown masked, in an alert
        receipt_email: typeof billed === 'string' ? mask(billed) : undefined,
    };
}

function parseEvent(value: unknown): StripeEvent | null {
    const event = recordOrNull(value);
    if (typeof event?.id !== 'string' || !event.id.trim() || typeof event.type !== 'string' || !event.type.trim()) return null;
    const object = recordOrNull(recordOrNull(event.data)?.object);
    // A missing ID must never turn into a Stripe 404 that marks the event as handled.
    let subscriptionToSync: string | null = null;
    switch (event.type) {
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
            if (typeof object?.id !== 'string' || !object.id.trim()) return null;
            subscriptionToSync = object.id;
    }
    return {
        id: event.id, type: event.type, created: event.created, livemode: event.livemode === true,
        object: object && cut(object), subscriptionToSync,
    };
}

async function paymentFailed(event: StripeEvent): Promise<string> {
    const inv = event.object;
    if (!inv) throw new Error('Missing invoice');
    // the first payment fails inside Checkout, where the buyer sees it
    if (inv.billing_reason === 'subscription_create') return 'first payment: shown in Checkout';
    const id = invoiceSubscription(inv);
    if (!id) return 'not a subscription invoice';
    const s = subscriptionState(await getSubscription(id));
    if (!s.email) return `${id}: no gop_email`;
    // paid since, or already ended: nothing to ask for
    if (s.status !== 'past_due') return `${id} ${s.status}: no email`;
    // access runs to the stored date (past_due never extends it), not the new unpaid period
    const parts = entitlementParts(await env.SESSION.get(`pro:ent:${s.email}`, 'json'));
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
async function paidSubscription(pi: unknown): Promise<{ id: string; invoice: StripeObject } | null> {
    const inv = typeof pi === 'string' && pi ? await invoiceForPayment(pi) : null;
    if (!inv) return null;
    const id = invoiceSubscription(inv);
    return id ? { id, invoice: inv } : null;
}

/** Hold the subscription payment `pi` paid for (a refund's charge id or a dispute id as `ref`) and end its access.
 * The sync stores the hold, before the alert: a retried delivery (a failed alert, a Stripe outage) repeats both,
 * idempotently. `refunded`: the refund's total, for a refund (only a refund of the whole invoice ends access). */
async function endAccess(kind: 'refund' | 'dispute', ref: string, pi: unknown, at: number, refunded = 0): Promise<string> {
    const paid = await paidSubscription(pi);
    if (!paid) return 'not a subscription payment: access unchanged; end any by hand (/admin)';
    if (kind === 'refund') {
        // a full refund of a period already over (last month's charge) leaves the current, paid period alone
        if (periodOver(paid.invoice, at)) return `${paid.id}: refunded a period already over; access unchanged`;
        // one of several payments of the invoice, refunded: the period is still partly paid
        const due = paid.invoice?.amount_paid;
        if (typeof due === 'number' && refunded < due) return `${paid.id}: refunded ${refunded} of the ${due} paid for the period; access unchanged`;
    }
    const { detail, subs, hold } = await syncSubscription(paid.id, { [paid.id]: addHold(await readHold(paid.id), kind, ref, at) });
    if (!subs[0]?.email) return `${paid.id}: not a Checkout subscription (no gop_email): access unchanged; end it by hand (/admin)`;
    const still = holdReason(hold);  // after the sync: a renewal paid since lifts a late refund at once
    return still ? `${paid.id} held (${still}): ${detail}. Stripe still bills it: cancel it in the dashboard if it should end`
        : `${paid.id}: ${detail}`;  // a dispute already closed in our favor, delivered late
}

/** A dispute closed (or its funds came back): won, or an inquiry closed, drops it from the hold (a lost one too: an
 * appeal won), and access comes back if nothing else holds the subscription; lost holds it; any other outcome keeps
 * it as it was, for a human. A close is remembered even with no hold, so a `created` delivered after it can't hold.
 * `reinstated` (funds reinstated): the dispute is won whatever order the events came in (`appeal`: it was recorded
 * lost). Stripe sends it beside `closed` for an ordinary win; whichever comes second finds nothing to change. */
async function disputeClosed(d: StripeObject, reinstated = false): Promise<{ access: string; changed: boolean; appeal: boolean }> {
    const outcome = reinstated ? 'won' : String(d.status ?? '');
    const paid = await paidSubscription(d.payment_intent);
    if (!paid) return { access: 'not a subscription payment: access unchanged', changed: false, appeal: false };
    const cur = await readHold(paid.id);
    const appeal = reinstated && !!cur?.lost.includes(String(d.id));
    const h = closeDispute(cur, String(d.id), outcome);
    const changed = JSON.stringify(h) !== JSON.stringify(cur ?? closeDispute(null, '', ''));
    const { detail, hold } = await syncSubscription(paid.id, changed ? { [paid.id]: h } : {});
    const still = holdReason(hold);
    const odd = DISPUTE_RESTORES.has(outcome) || outcome === 'lost' ? '' : ` (outcome ${outcome || '?'}: decide by hand)`;
    return { access: `${paid.id} ${still ? `held (${still})` : 'not held'}${odd}: ${detail}`, changed, appeal };
}

const disputeTitle = (d: StripeObject) => `Dispute ${d.status ?? '?'} ${money(d.amount, d.currency)}`;
const disputeLines = (d: StripeObject, live: boolean, access: string) => [`Access: ${access}`, dashboard(live, `disputes/${d.id}`)];

/** The access step, then the alert saying what it did. If the step fails (Stripe down, a key missing a permission)
 * the alert still goes out, once per event, saying access is not decided yet; the error then answers 503 and
 * Stripe's retry alerts again with the outcome. A refund is never silent. A Stripe 404 is final (POST marks it
 * done), so that alert says to decide by hand.
 * A step that returns `{ access, quiet: true }` alerts only if this event alerted (or marked `bill:pend`) before.
 * ponytail: `bill:pend` is a cached KV read; a retry within a minute, or a failed put, can send the "not decided"
 * alert twice. Harmless; the outcome alert is never suppressed. */
async function withAlert(event: StripeEvent, title: string, lines: (access: string) => string[],
    step: () => Promise<string | { access: string; quiet: true }>): Promise<string> {
    const key = `bill:pend:${event.id}`;
    let access: string;
    try {
        const r = await step();
        if (typeof r !== 'string') {
            if (!await env.SESSION.get(key)) return r.access;
            access = r.access;
        } else access = r;
    } catch (err) {
        if (!await env.SESSION.get(key)) {
            const gone = err instanceof StripeError && err.status === 404;
            const why = err instanceof StripeError ? `Stripe ${err.status}` : (err as Error)?.name ?? 'error';
            await alert(title, lines(gone ? 'not applied: Stripe has no such object (Stripe 404); decide by hand (/admin)'
                : `not decided yet (${why}); it is tried again for ~3 days`));
            await env.SESSION.put(key, '1', { expirationTtl: 4 * 86_400 });
        }
        throw err;
    }
    return `${access}; ${await alert(title, lines(access))}`;
}

async function handle(event: StripeEvent): Promise<string> {
    if (event.subscriptionToSync !== null) return (await syncSubscription(event.subscriptionToSync)).detail;
    const obj = event.object ?? {};
    const live = event.livemode === true;
    switch (event.type) {
        case 'checkout.session.completed': {
            const metadata = recordOrNull(obj.metadata);
            const email = typeof metadata?.gop_email === 'string' ? normalizeEmail(metadata.gop_email) : '';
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
                    `${mask(email)} bought ${metadata?.gop_plan ?? '?'} (${obj.subscription}) while ${other.map((x) => `${x.id} (${x.plan?.key ?? '?'}, ${x.status})`).join(', ')} is live`,
                    dashboard(live, `customers/${obj.customer ?? ''}`),
                ]);
            }
            return detail;
        }
        case 'invoice.paid': {
            // a renewal paid after a refund lifts its hold inside the sync (from the subscription's latest invoice)
            const id = invoiceSubscription(obj);
            return id ? (await syncSubscription(id)).detail : 'not a subscription invoice';
        }
        case 'invoice.payment_failed':
            return paymentFailed(event);
        case 'charge.refunded': {
            // a partial refund changes nothing; a full one (amount_refunded reached amount, over one refund or several)
            // of the current period's payment ends that subscription's access at once
            const at = typeof event.created === 'number' ? event.created : Math.floor(Date.now() / 1000);
            return withAlert(event, `Refund ${money(obj.amount_refunded, obj.currency)} (${obj.refunded ? 'full' : 'partial'})`, (access) => [
                `Charge ${money(obj.amount, obj.currency)} by ${obj.receipt_email ?? mask(null)}, customer ${obj.customer ?? '?'}`,
                `Access: ${access}`,
                dashboard(live, `payments/${obj.payment_intent ?? obj.id}`),
            ], async () => (obj.refunded === true
                ? endAccess('refund', String(obj.id), obj.payment_intent, at, typeof obj.amount_refunded === 'number' ? obj.amount_refunded : 0)
                : 'partial refund: access unchanged'));
        }
        case 'charge.dispute.created': {
            // treated like a refund (owner decision 3), on any of the subscription's payments; restored if it's won
            const at = typeof event.created === 'number' ? event.created : Math.floor(Date.now() / 1000);
            const due = recordOrNull(obj.evidence_details)?.due_by;
            return withAlert(event, `Dispute ${money(obj.amount, obj.currency)}: ${obj.reason ?? 'no reason'}`, (access) => [
                `Respond by ${typeof due === 'number' && due ? new Date(due * 1000).toISOString().slice(0, 10) : '?'}`,
                `Access: ${access}`,
                dashboard(live, `disputes/${obj.id}`),
            ], () => endAccess('dispute', String(obj.id), obj.payment_intent, at));
        }
        case 'charge.dispute.closed':
            return withAlert(event, disputeTitle(obj), (access) => disputeLines(obj, live, access), async () => (await disputeClosed(obj)).access);
        case 'charge.dispute.funds_reinstated': {
            // the funds back: won. It alerts only for an appeal won after a loss (an ordinary win is `closed`'s to
            // announce); marked before the alert, so a retry (the alert failed, or the sync failed part-way) still alerts
            return withAlert(event, disputeTitle(obj), (access) => disputeLines(obj, live, access), async () => {
                const r = await disputeClosed(obj, true);
                if (r.appeal && r.changed) await env.SESSION.put(`bill:pend:${event.id}`, '1', { expirationTtl: 4 * 86_400 });
                return { access: r.access, quiet: true };
            });
        }
        default:
            return `${event.type}: ignored`;
    }
}

/** Applies a checked event once, for the route and for the queue. Throws when it is worth another try. */
export async function applyEvent(event: StripeEvent): Promise<'ok' | 'already applied' | 'not applied'> {
    if (await eventSeen(event.id)) return 'already applied';
    let detail: string;
    try {
        detail = await handle(event);
    } catch (err) {
        const msg = (err as Error).message;
        console.error(`[billing] ${event.type} ${event.id}: ${msg}`);
        // no such object (another account's, or deleted): retrying can't change it
        if (err instanceof StripeError && err.status === 404) {
            await markEvent(event.id, `${event.type}: ${msg}`, event.object);
            return 'not applied';
        }
        if (err instanceof StripeError && (err.status === 401 || err.status === 403)) console.error('[billing] STRIPE_SECRET_KEY refused: fix the key; the event is tried again for ~3 days');
        throw err;
    }
    await markEvent(event.id, `${event.type}: ${detail}`, event.object);
    console.log(`[billing] ${event.type} ${event.id}: ${detail}`);
    return 'ok';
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

    let event: StripeEvent | null;
    try { event = parseEvent(JSON.parse(new TextDecoder().decode(raw))); } catch { return reply(400, 'not JSON'); }
    if (!event) return reply(400, 'not an event');
    if (await enqueue('webhook', event)) return reply(200, 'queued');

    try {
        return reply(200, await applyEvent(event));
    } catch (err) {
        // anything else Stripe answered (an outage, a rate limit, a revoked key or one missing a permission) and an
        // email or alert not sent: Stripe sends it again, so fixing the key in time loses no purchase
        if (err instanceof RetryLater || err instanceof StripeError) return reply(503, 'try again');
        captureException(err);  // KV down, or a bug: neither says so anywhere else
        console.error(`[billing] ${event.type} ${event.id} not applied: ${err}`);
        return reply(500, 'failed');  // a bug here: Stripe retries for ~3 days, time to deploy a fix
    }
};
