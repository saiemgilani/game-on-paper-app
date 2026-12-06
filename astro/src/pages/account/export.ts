import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { isFeatureEnabled } from '../../utils/features';
import { proSessionEmail } from '../../resources/pro';
import { exportAccount, stripeLookupLimited } from '../../resources/account';

export const prerender = false;

// GET /account/export (lane G7): the signed-in address's own data as a JSON download (resources/account.ts
// exportAccount). Only the cookie names the address; nothing in the request picks another. Never cached.
export const GET: APIRoute = async ({ request, locals }) => {
    if (!isFeatureEnabled('gop-plus', locals) && !isFeatureEnabled('pro', locals)) return new Response('Not found', { status: 404 });
    const email = await proSessionEmail(request.headers.get('cookie'), getSecret('PRO_COOKIE_SECRET'));
    if (!email) return new Response(null, { status: 303, headers: { Location: '/pro/login', 'Cache-Control': 'no-store' } });
    // each export reads up to 10 pages of invoices: a loop here would spend the key's Stripe budget the webhook needs,
    // so a limiter that can't answer refuses
    if (await stripeLookupLimited(request.headers, 'account-export', true)) return new Response('Too many requests', { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' } });
    return new Response(JSON.stringify(await exportAccount(email), null, 2), {
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="gameonpaper-account.json"',
            'Cache-Control': 'no-store',
        },
    });
};
