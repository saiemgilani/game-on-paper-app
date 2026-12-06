import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { isFeatureEnabled } from '../../utils/features';
import { isEmail, mintProCookie, normalizeEmail, PRO_COOKIE, PRO_COOKIE_TTL_S, proCookieIssuedS } from '../../utils/pro';
import { readCookie, sessionCookie } from '../../utils/preview';
import { cleanName } from '../../utils/account';
import { proLoginLimited, proSessionEmail, readSignInForm, sendEmail, signOutEverywhere } from '../../resources/pro';
import { claimChangeSend, startEmailChange, writeAccount } from '../../resources/account';
import { siteUrl } from '../../resources/billing';

export const prerender = false;

// POST /account/profile (lane G7): the profile forms on /account. action=name saves the display name;
// action=signout-all refuses every cookie minted before now (this browser gets a new one if it signed in within the hour);
// action=email mails a confirm link to the new address (the old one stays until that link is opened, signed in
// as the old one: /account/email). Answers 303 back to /account with a note. Astro's origin check refuses a
// cross-site POST before this runs; the body is capped like the sign-in form's.
/** How recent a sign-in an email change needs. */
const REAUTH_S = 60 * 60;
const back = (note: string) => new Response(null, { status: 303, headers: { Location: `/account?profile=${note}#account-profile`, 'Cache-Control': 'no-store' } });

export const POST: APIRoute = async ({ request, locals }) => {
    if (!isFeatureEnabled('gop-plus', locals) && !isFeatureEnabled('pro', locals)) return new Response('Not found', { status: 404 });
    const raw = readCookie(request.headers.get('cookie'), PRO_COOKIE);
    const email = await proSessionEmail(request.headers.get('cookie'), getSecret('PRO_COOKIE_SECRET'));
    if (!email) return new Response(null, { status: 303, headers: { Location: '/pro/login', 'Cache-Control': 'no-store' } });
    const form = await readSignInForm(request);
    if (form === 'too-large') return new Response('Payload too large', { status: 413, headers: { 'Cache-Control': 'no-store' } });
    const action = String(form?.get('action') ?? '');
    if (action === 'name') {
        // a refused write (two saves within a second) says so rather than failing the request
        try { await writeAccount(email, { name: cleanName(form?.get('name')) }); } catch { return back('invalid'); }
        return back('name-saved');
    }
    if (action === 'signout-all') {
        const nowS = Math.floor(Date.now() / 1000);
        try { await signOutEverywhere(email, nowS); } catch { return back('signout-failed'); }
        // this browser stays signed in (a cookie minted now is not older than `since`) only after a sign-in from the
        // last hour: a stolen older cookie pressing this gets signed out too, not a fresh cookie that passes the
        // email change's recent-sign-in check
        const secret = getSecret('PRO_COOKIE_SECRET');
        if (!secret || nowS - proCookieIssuedS(raw!) > REAUTH_S) {
            return new Response(null, { status: 303, headers: { Location: '/pro/login', 'Set-Cookie': sessionCookie(PRO_COOKIE, '', 0, request.url), 'Cache-Control': 'no-store' } });
        }
        const headers = new Headers({ Location: '/account?profile=signed-out-all#account-profile', 'Cache-Control': 'no-store' });
        headers.append('Set-Cookie', sessionCookie(PRO_COOKIE, await mintProCookie(email, secret, nowS), PRO_COOKIE_TTL_S, request.url));
        return new Response(null, { status: 303, headers });
    }
    if (action !== 'email') return back('invalid');
    const to = normalizeEmail(form?.get('email'));
    if (!isEmail(to) || to === email) return back('email-invalid');
    // a recent sign-in, proved by the old inbox: a stolen month-old cookie can't send the account to a new one
    if (!(Date.now() / 1000 - proCookieIssuedS(raw!) <= REAUTH_S)) return back('email-reauth');
    // per IP, and a few a day per account; kept apart from the sign-in links' cooldown, so a change request can't hold back the new address's own sign-in mail
    if (await proLoginLimited(request.headers) || !(await claimChangeSend(email))) return back('email-wait');
    let link: string;
    try { link = `${siteUrl()}/account/email?t=${await startEmailChange(email, to)}`; } catch { return back('email-failed'); }
    const sent = await sendEmail({
        to,
        subject: 'Confirm your new Game on Paper address',
        text: `Someone signed in to Game on Paper asked to move their account to this address. To confirm, open this link in the browser where you're signed in:\n\n${link}\n\nIt works for 15 minutes. Until then the account stays on its current address. If you didn't ask for this, ignore this email.`,
    });
    return back(sent ? 'email-sent' : 'email-failed');
};
