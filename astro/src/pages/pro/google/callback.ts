import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { readCookie } from '../../../utils/preview';
import { exchangeGoogleCode, flowCookieHeader, GOOGLE_FLOW_COOKIE, parseGoogleFlow, verifyGoogleIdToken } from '../../../utils/googleAuth';
import { proLoginLimited, proSignInResponse, signInEntitlement } from '../../../resources/pro';

export const prerender = false;

// Google's redirect back (utils/googleAuth.ts). The state must match this browser's __Host- flow
// cookie (no login CSRF), the code is traded with its PKCE verifier, and the ID token is checked
// (signature, iss, aud, exp, nonce, a proved address). Then the viewer is signed in exactly as the
// magic link signs them in, and only if that address already has an entitlement: Google proves an
// address, it does not open an account. The flow cookie is cleared once its own callback arrives;
// a callback whose state is not the cookie's (an older tab's attempt) leaves it, so the newest tab
// can still finish.
export const GET: APIRoute = async ({ request, url, locals }) => {
    let ours = false;
    const back = (err: string): Response => new Response(null, {
        status: 303,
        headers: { Location: `/pro/login?err=${err}`, 'Cache-Control': 'no-store', ...(ours ? { 'Set-Cookie': flowCookieHeader('', 0) } : {}) },
    });
    if (await proLoginLimited(request.headers)) {
        return new Response('Too many sign-in attempts; wait a minute.', { status: 429, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } });
    }
    const clientId = getSecret('GOOGLE_CLIENT_ID');
    const clientSecret = getSecret('GOOGLE_CLIENT_SECRET');
    const secret = getSecret('PRO_COOKIE_SECRET');
    if (!clientId || !clientSecret || !secret) return back('google');
    const flow = parseGoogleFlow(readCookie(request.headers.get('cookie'), GOOGLE_FLOW_COOKIE));
    const code = url.searchParams.get('code');
    // a refusal at Google (error=access_denied) or a state that is not this browser's
    ours = !!flow && url.searchParams.get('state') === flow.state;
    if (!flow || !ours || !code) return back('google');
    const idToken = await exchangeGoogleCode(code, flow.verifier, clientId, clientSecret, url.origin);
    if (!idToken) return back('google');
    const checked = await verifyGoogleIdToken(idToken, clientId, flow.nonce).catch(() => ({ error: 'invalid' as const }));
    if ('error' in checked) return back(checked.error === 'unverified' ? 'google-address' : 'google');
    if (!(await signInEntitlement(checked.email, locals))) return back('google-none');
    const res = await proSignInResponse(checked.email, secret, request.url, locals);
    res.headers.append('Set-Cookie', flowCookieHeader('', 0));
    return res;
};
