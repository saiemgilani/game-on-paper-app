import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { getSecret } from 'astro:env/server';
import { isFeatureEnabled } from '../../utils/features';
import { proSessionEmail } from '../../resources/pro';
import { plusNextCookie, plusNextValue } from '../../utils/plus';
import { entitlementParts } from '../../utils/entitlements';
import { billingConfigured, readCustomer, siteUrl, stripe, StripeError } from '../../resources/billing';

export const prerender = false;

// GET /billing/portal -> 303 to the Stripe Customer Portal for the signed-in buyer (cancel, change plan, card,
// invoices), returning to /account. Behind the Plus or Pro flag. Only a Checkout buyer has a Stripe customer
// stored (pro:cust:<email>); anyone else goes back to /account, which says how to reach us.
// ?change=pro|plus opens the Portal's plan-change page for that part's subscription (lane G7): Plus <-> Pro tiers,
// monthly <-> annual, with Stripe's proration preview before the customer confirms. The subscription id comes from
// the address's own entitlement row, never the request; Stripe refuses one that isn't this customer's.
const go = (to: string) => new Response(null, { status: 303, headers: { Location: to, 'Cache-Control': 'no-store' } });

export const GET: APIRoute = async ({ request, locals, url }) => {
    if (!isFeatureEnabled('gop-plus', locals) && !isFeatureEnabled('pro', locals)) return new Response('Not found', { status: 404 });
    const email = await proSessionEmail(request.headers.get('cookie'), getSecret('PRO_COOKIE_SECRET'));
    if (!email) {
        // this route returns to /account, so the sign-in does too (utils/plus.ts PLUS_NEXT_COOKIE), which it follows only with Plus on
        const res = go('/pro/login');
        if (isFeatureEnabled('gop-plus', locals)) res.headers.append('Set-Cookie', plusNextCookie(plusNextValue('/account')!, request.url));
        return res;
    }
    if (!billingConfigured()) return go('/account?billing=unavailable');
    const customer = await readCustomer(email);
    if (!customer) return go('/account?billing=none');
    const plain = { customer, return_url: `${siteUrl()}/account` };
    const change = (url ?? new URL(request.url)).searchParams.get('change');
    // a KV error opens the whole Portal rather than failing
    const parts = change === 'pro' || change === 'plus'
        ? entitlementParts(await (env as any).SESSION.get(`pro:ent:${email}`, 'json').catch(() => null)) : null;
    // the page's rule, held here too for a typed URL: no switch with Plus and Pro on two subscriptions, nor of Plus
    // beside a live Pro (either would pay for one tier twice)
    const twoSubs = !!parts?.pro?.sub && !!parts?.plus?.sub && parts.pro.sub !== parts.plus.sub;
    const sub = parts && !twoSubs && !(change === 'plus' && parts.pro) ? parts[change as 'pro' | 'plus']?.sub : undefined;
    const flow = sub && /^sub_\w+$/.test(sub) ? {
        ...plain,
        'flow_data[type]': 'subscription_update',
        'flow_data[subscription_update][subscription]': sub,
        'flow_data[after_completion][type]': 'redirect',
        'flow_data[after_completion][redirect][return_url]': `${siteUrl()}/account?billing=changed`,
    } : null;
    try {
        let session: any;
        try {
            session = await stripe('billing_portal/sessions', flow ?? plain);
        } catch (err) {
            // the flow refused (a subscription set to end, or one no longer this customer's): the whole Portal instead
            if (!flow || !(err instanceof StripeError) || err.status !== 400) throw err;
            // Stripe's message (redacted in stripe()) says why: a portal configuration without plan changes shows here
            console.warn(`[billing] portal: plan-change flow refused; opening the whole Portal: ${err.message}`);
            session = await stripe('billing_portal/sessions', plain);
        }
        if (typeof session?.url !== 'string' || !session.url.startsWith('https://')) throw new Error('portal session has no url');
        return go(session.url);
    } catch (err) {
        console.error(`[billing] portal: ${err instanceof StripeError ? err.status : (err as Error).message}`);
        return go('/account?billing=retry');
    }
};
