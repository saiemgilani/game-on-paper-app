import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { isFeatureEnabled } from '../../utils/features';
import { PRO_COOKIE, verifyProCookie } from '../../utils/pro';
import { readCookie } from '../../utils/preview';
import { billingConfigured, readCustomer, siteUrl, stripe } from '../../resources/billing';

export const prerender = false;

// GET /billing/portal -> 303 to the Stripe Customer Portal for the signed-in buyer (cancel, change plan, card,
// invoices), returning to /account. Behind the Plus or Pro flag. Only a Checkout buyer has a Stripe customer
// stored (pro:cust:<email>); anyone else goes back to /account, which says how to reach us.
const go = (to: string) => new Response(null, { status: 303, headers: { Location: to, 'Cache-Control': 'no-store' } });

export const GET: APIRoute = async ({ request, locals }) => {
    if (!isFeatureEnabled('gop-plus', locals) && !isFeatureEnabled('pro', locals)) return new Response('Not found', { status: 404 });
    const email = await verifyProCookie(readCookie(request.headers.get('cookie'), PRO_COOKIE), getSecret('PRO_COOKIE_SECRET'));
    if (!email) return go('/pro/login');
    if (!billingConfigured()) return go('/account?billing=unavailable');
    const customer = await readCustomer(email);
    if (!customer) return go('/account?billing=none');
    try {
        const session = await stripe('billing_portal/sessions', { customer, return_url: `${siteUrl()}/account` });
        return go(String(session.url));
    } catch (err) {
        console.error(`[billing] portal: ${(err as Error).message}`);
        return go('/account?billing=retry');
    }
};
