import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { flowCookieHeader, GOOGLE_FLOW_TTL_S, GOOGLE_ORIGIN, startGoogleFlow } from '../../../utils/googleAuth';

export const prerender = false;

// "Continue with Google" (utils/googleAuth.ts): a new attempt's state, PKCE verifier and nonce go in
// a 10-minute __Host- cookie named for this attempt, and the browser goes to Google. A GET that writes no server state, so
// a prefetch or a cross-site link only starts a flow the viewer must finish at Google themself.
// Google sign-in is off (back to the form) until GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set, and
// on any origin but GOOGLE_ORIGIN.
export const GET: APIRoute = async ({ request }) => {
    const clientId = getSecret('GOOGLE_CLIENT_ID');
    if (!clientId || !getSecret('GOOGLE_CLIENT_SECRET') || new URL(request.url).origin !== GOOGLE_ORIGIN) {
        return new Response(null, { status: 303, headers: { Location: '/pro/login', 'Cache-Control': 'no-store' } });
    }
    const { flow, cookie, url } = await startGoogleFlow(clientId, GOOGLE_ORIGIN);
    return new Response(null, {
        status: 302,
        headers: { Location: url, 'Set-Cookie': flowCookieHeader(flow.state, cookie, GOOGLE_FLOW_TTL_S), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    });
};
