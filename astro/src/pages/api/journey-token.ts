import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { timingSafeEqual } from '../../utils/adminSession';
import { isEmail, normalizeEmail } from '../../utils/pro';
import { createLoginToken, proLoginLimited, signInEntitlement } from '../../resources/pro';

export const prerender = false;

// POST /api/journey-token: how the nightly signed-in journey (.github/workflows/journey.yml,
// scripts/journey-check.mjs) and the flag-evidence job get a sign-in link without an inbox.
//
// Off by default: with the JOURNEY_KEY or JOURNEY_EMAIL secret unset the route is the site's 404. With both set, a
// POST carrying the key as a Bearer token is answered with a magic-link token for JOURNEY_EMAIL alone, the one
// /pro/login would have mailed that address. The job then signs in through /pro/auth as a reader does (one use,
// 15 minutes, the nonce cookie), so the check exercises the real sign-in.
//
// What the key can and cannot do: it mints a link for the one test address the secret names, and only while that
// address holds a live entitlement (granted in /admin like any customer's). It names no other address, grants
// nothing and reads nothing. A leaked key is a session as the test customer: remove that customer's entitlement in
// /admin first (a session already minted lasts 30 days, and the entitlement is what it opens), then rotate both
// secrets and grant it again. A wrong key is the same plain 404 as an unset one. Once set up, the sign-in form's
// per-IP limit (PRO_LOGIN_RATE) comes before the key check, so a burst of guesses is answered 429 whatever it
// sends (which does tell a prober the route is set up; it tells them nothing else).
// JOURNEY_EMAIL is a role address made for this, never a person's: the evidence job screenshots pages signed in
// as it, and /plus shows the signed-in address.
const noStore = { 'Cache-Control': 'no-store' };
const notFound = () => new Response('Not found', { status: 404, headers: noStore });

export const POST: APIRoute = async ({ request, locals }) => {
    const key = (getSecret('JOURNEY_KEY') ?? '').trim();
    const email = normalizeEmail(getSecret('JOURNEY_EMAIL'));
    // a short key is a misconfiguration, never a way in
    if (key.length < 32 || !isEmail(email)) return notFound();
    if (await proLoginLimited(request.headers)) {
        return new Response('Too many sign-in attempts; wait a minute.', { status: 429, headers: { ...noStore, 'Retry-After': '60' } });
    }
    const sent = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
    if (!(await timingSafeEqual(sent, key))) return notFound();
    // the key holder (the job) is told why there is no link; nobody else gets this far
    if (!(await signInEntitlement(email, locals))) {
        return Response.json({ ok: false, error: 'the test customer has no live entitlement' }, { status: 409, headers: noStore });
    }
    return Response.json({ ok: true, token: await createLoginToken(email) }, { headers: noStore });
};
