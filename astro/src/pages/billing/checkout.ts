import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { getSecret } from 'astro:env/server';
import { isFeatureEnabled } from '../../utils/features';
import { isEmail, normalizeEmail } from '../../utils/pro';
import { ipRateKey, readCapped } from '../../utils/feedback';
import { turnstileOn, verifyTurnstile, TURNSTILE_FIELD } from '../../utils/turnstile';
import { planByKey } from '../../utils/billing';
import { TERMS_VERSION } from '../../utils/legalPages';
import { proSessionEmail, readEntitlement } from '../../resources/pro';
import {
    billingConfigured, expireOpenCheckouts, hasLiveSubscription, priceFor, readCustomer, readOpenCheckouts, siteUrl,
    stripe, StripeError, writeOpenCheckouts,
} from '../../resources/billing';

export const prerender = false;

// POST /billing/checkout  form {plan: <lookup key>, terms: <TERMS_VERSION>, email?}  -> 303 to Stripe Checkout (lane G5).
// Who buys: the signed-in address (gop_pro cookie), else the email typed on /pricing. Each plan sells
// only while its flag is on for this request ('gop-plus' for Plus, 'pro' for Analyst and Pro), so the
// whole surface stays behind the preview flags. The session names the buyer three ways Stripe keeps:
// customer_email (or the stored customer), metadata.gop_email on the session and on its subscription
// (what the webhook grants to), and a random client_reference_id. Stripe Tax is on unless
// BILLING_AUTOMATIC_TAX=0. Only a signed-in buyer's own records are touched: their plan checked (sent to manage
// it instead), their stored Stripe customer reused, their earlier open checkouts expired so two tabs can't both
// be paid. A typed address gets none of that: the answer would tell anyone whether it subscribes, and a stranger
// must not reach its customer or its open checkouts. A typed address that already has a plan buys a second
// one; the webhook flags that to Discord for a refund. A typed address must also pass Turnstile (action `checkout`)
// once both TURNSTILE_* keys are set: each post creates a Stripe session, the card-testing shape. Every post that
// gets as far as Stripe is limited per IP first (CHECKOUT_RATE, wrangler.jsonc: 10 a minute, an IPv6 visitor by /64).
// The buyer ticks the terms box on the card, which posts the version of /terms the card was drawn with. No box, or a
// version that isn't today's (an old copy of the page), sells nothing. The version and the time go to Stripe on the
// session and its subscription (gop_terms, gop_terms_at): that is the record of the agreement, and it outlives the account.
const MAX_BODY = 4 * 1024;

const back = (to: string) => new Response(null, { status: 303, headers: { Location: to, 'Cache-Control': 'no-store' } });

export const POST: APIRoute = async ({ request, locals }) => {
    const origin = new URL(request.url).origin;
    const sent = request.headers.get('origin');
    if (sent !== null && sent !== origin) return new Response('cross-origin request', { status: 403 });
    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) return new Response('too large', { status: 413 });
    let raw: Uint8Array | null;
    try { raw = request.body ? await readCapped(request.body, MAX_BODY) : new Uint8Array(0); } catch { raw = null; }
    if (raw === null) return new Response('too large', { status: 413 });
    const form = new URLSearchParams(new TextDecoder().decode(raw));

    const plan = planByKey(form.get('plan'));
    // an unknown plan, or one whose flag is off here, is a page that doesn't exist
    if (!plan || !isFeatureEnabled(plan.flag, locals)) return new Response('Not found', { status: 404 });
    const card = plan.product === 'plus' ? '/pricing#plus' : '/pricing#pricing-card';
    const with_ = (q: string) => card.replace('#', `?billing=${q}#`);
    if (!billingConfigured()) return back(with_('unavailable'));
    if (form.get('terms') !== TERMS_VERSION) return back(with_('terms'));

    const signedIn = await proSessionEmail(request.headers.get('cookie'), getSecret('PRO_COOKIE_SECRET'));
    const email = signedIn ?? normalizeEmail(form.get('email'));
    if (!isEmail(email)) return back(with_('email'));

    const ip = request.headers.get('cf-connecting-ip');
    // counted by the binding in each Cloudflare location, with no read-then-put race (the KV counter it replaces lost
    // counts to one). A limiter error fails open for a signed-in buyer and, while Turnstile is on, for a typed
    // address too (Turnstile still guards it). A typed address with Turnstile off would have no guard left, so that
    // post goes back to the card to try again.
    const siteKey = getSecret('TURNSTILE_SITE_KEY'), secret = getSecret('TURNSTILE_SECRET_KEY');
    const rate = (env as unknown as { CHECKOUT_RATE?: RateLimit }).CHECKOUT_RATE;
    let limited = false;
    try { limited = !!rate && !(await rate.limit({ key: `checkout:${ipRateKey(ip ?? 'unknown')}` })).success; }
    catch (e) {
        const closed = !signedIn && !turnstileOn(siteKey, secret);
        console.warn(`checkout limiter failed ${closed ? 'closed (typed address, Turnstile off)' : 'open'}: ${e}`);
        if (closed) return back(with_('retry'));
    }
    if (limited) return new Response('too many checkouts; try again in a minute', { status: 429, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } });

    if (!signedIn && !await verifyTurnstile({
        siteKey, secret, token: form.get(TURNSTILE_FIELD),
        ip, action: 'checkout', hostname: new URL(request.url).hostname,
    })) return back(with_('human'));

    // every Pro tier includes Plus: no second bill for what the buyer already has
    if (signedIn && plan.product === 'plus' && await readEntitlement(email)) return back(with_('included'));

    try {
        const customer = signedIn ? await readCustomer(email) : null;
        if (customer && await hasLiveSubscription(customer)) return back(with_('subscribed'));
        const price = await priceFor(plan.key);
        if (!price) return back(with_('unavailable'));
        if (signedIn) {
            const open = await expireOpenCheckouts(email);
            // paid in another tab, its webhook not in yet; or one Stripe couldn't confirm is still unpaid
            if (open === 'paid') return back(with_('subscribed'));
            if (open === 'unconfirmed') return back(with_('retry'));
        }

        const site = siteUrl();
        const agreedAt = new Date().toISOString();
        const params: Record<string, string> = {
            mode: 'subscription',
            'line_items[0][price]': price.id,
            'line_items[0][quantity]': '1',
            client_reference_id: [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join(''),
            'metadata[gop_email]': email,
            'metadata[gop_plan]': plan.key,
            'metadata[gop_terms]': TERMS_VERSION,
            'metadata[gop_terms_at]': agreedAt,
            'subscription_data[metadata][gop_email]': email,
            'subscription_data[metadata][gop_plan]': plan.key,
            // the price sold: utils/billing.ts planOf keeps gop_plan only while the subscription is on this price
            'subscription_data[metadata][gop_price]': price.id,
            'subscription_data[metadata][gop_terms]': TERMS_VERSION,
            'subscription_data[metadata][gop_terms_at]': agreedAt,
            // {CHECKOUT_SESSION_ID} is filled in by Stripe; the page reads that session to show what was bought
            success_url: `${site}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${site}${with_('cancel')}`,
        };
        if (customer) params.customer = customer;
        else params.customer_email = email;
        if (getSecret('BILLING_AUTOMATIC_TAX') !== '0') {
            params['automatic_tax[enabled]'] = 'true';
            // tax from the address typed in, saved on a returning customer
            if (customer) params['customer_update[address]'] = 'auto';
        }
        const session = await stripe('checkout/sessions', params);
        // a failed tracking write still sends the buyer on: Stripe expires the session in 24 h, and a second
        // subscription from it is flagged by the webhook
        if (signedIn) {
            try { await writeOpenCheckouts(email, [...await readOpenCheckouts(email), String(session.id)]); }
            catch (err) { console.error(`[billing] checkout ${session.id} not tracked: ${(err as Error).message}`); }
        }
        return back(String(session.url));
    } catch (err) {
        console.error(`[billing] checkout ${plan.key}: ${(err as Error).message}`);
        return back(with_(err instanceof StripeError && err.status === 0 ? 'retry' : 'unavailable'));
    }
};
