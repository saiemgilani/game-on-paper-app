import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { readCookie } from '../../../utils/preview';
import { exchangeGoogleCode, flowCookieHeader, flowCookieName, isFlowState, parseGoogleFlow, verifyGoogleIdToken } from '../../../utils/googleAuth';
import { proLoginLimited, proSignInResponse, signInEntitlement } from '../../../resources/pro';
import { recordSignIn } from '../../../resources/account';

export const prerender = false;

// Google's redirect back (utils/googleAuth.ts). The state must match this browser's __Host- flow
// cookie (no login CSRF), the code is traded with its PKCE verifier, and the ID token is checked
// (signature, iss, aud, exp, nonce, a proved address). Then the viewer is signed in exactly as the
// magic link signs them in, and only if that address already has an entitlement: Google proves an
// address, it does not open an account. Each attempt has its own cookie (named for its state), so
// tabs signing in at once don't spoil each other; this callback clears only its own.
export const GET: APIRoute = async ({ request, url, locals }) => {
    const state = url.searchParams.get('state');
    const clear = (): Record<string, string> => (isFlowState(state) ? { 'Set-Cookie': flowCookieHeader(state, '', 0) } : {});
    const back = (err: string): Response => new Response(null, {
        status: 303,
        headers: { Location: `/pro/login?err=${err}`, 'Cache-Control': 'no-store', ...clear() },
    });
    const clientId = getSecret('GOOGLE_CLIENT_ID');
    const clientSecret = getSecret('GOOGLE_CLIENT_SECRET');
    const secret = getSecret('PRO_COOKIE_SECRET');
    if (!clientId || !clientSecret || !secret) return back('google');
    const flow = isFlowState(state) ? parseGoogleFlow(readCookie(request.headers.get('cookie'), flowCookieName(state))) : null;
    const code = url.searchParams.get('code');
    // a refusal at Google (error=access_denied) or a state that is not this browser's
    if (!flow || flow.state !== state || !code) return back('google');
    // The limit is spent only by a callback carrying this browser's flow cookie: a cross-site <img> of
    // this URL sends no Lax cookie, so it is refused above and can't burn a visitor's IP budget.
    if (await proLoginLimited(request.headers)) {
        return new Response('Too many sign-in attempts; wait a minute.', { status: 429, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } });
    }
    const idToken = await exchangeGoogleCode(code, flow.verifier, clientId, clientSecret, url.origin);
    if (!idToken) return back('google');
    const checked = await verifyGoogleIdToken(idToken, clientId, flow.nonce).catch(() => ({ error: 'invalid' as const }));
    if ('error' in checked) return back(checked.error === 'unverified' ? 'google-address' : 'google');
    if (!(await signInEntitlement(checked.email, locals))) return back('google-none');
    await recordSignIn(checked.email, 'google');
    const res = await proSignInResponse(checked.email, secret, request.url, locals, undefined, request.headers.get('cookie'));
    res.headers.append('Set-Cookie', clear()['Set-Cookie']);
    return res;
};
