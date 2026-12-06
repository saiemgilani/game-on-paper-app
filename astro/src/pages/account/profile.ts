import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { isFeatureEnabled } from '../../utils/features';
import { isEmail, mintProCookie, normalizeEmail, PRO_COOKIE, PRO_COOKIE_TTL_S } from '../../utils/pro';
import { sessionCookie } from '../../utils/preview';
import { cleanName } from '../../utils/account';
import { proLoginLimited, proSession, readSignInForm, sendEmail, signOutEverywhere } from '../../resources/pro';
import { claimChangeSend, startDeletion, startEmailChange, writeAccount } from '../../resources/account';
import { siteUrl } from '../../resources/billing';

export const prerender = false;

// POST /account/profile (lane G7): the profile forms on /account. action=name saves the display name;
// action=signout-all refuses every cookie minted before now (this browser gets a new one if it signed in within the hour);
// action=delete mails a link to the address itself that deletes the account (/account/delete);
// action=email mails a confirm link to the new address (the old one stays until that link is opened, signed in
// as the old one: /account/email). Answers 303 back to /account with a note. Astro's origin check refuses a
// cross-site POST before this runs; the body is capped like the sign-in form's.
/** How recent a sign-in an email change needs. */
const REAUTH_S = 60 * 60;
const back = (note: string) => new Response(null, { status: 303, headers: { Location: `/account?profile=${note}#account-profile`, 'Cache-Control': 'no-store' } });

export const POST: APIRoute = async ({ request, locals }) => {
    if (!isFeatureEnabled('gop-plus', locals) && !isFeatureEnabled('pro', locals)) return new Response('Not found', { status: 404 });
    const secret = getSecret('PRO_COOKIE_SECRET');
    const session = await proSession(request.headers.get('cookie'), secret);
    const email = session?.email;
    // a sign-in from the last hour (the inbox or Google proved it); a cookie the button minted is not one, so a
    // stolen cookie can't press it to renew itself, or to pass the email change's check
    const recent = !!session && Date.now() / 1000 - session.issuedS <= REAUTH_S && session.issuedS !== session.since;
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
        // this browser stays signed in (a cookie minted now is not older than `since`) only after a recent sign-in;
        // otherwise it is signed out too
        if (!secret || !recent) {
            return new Response(null, { status: 303, headers: { Location: '/pro/login?err=signed-out-all', 'Set-Cookie': sessionCookie(PRO_COOKIE, '', 0, request.url), 'Cache-Control': 'no-store' } });
        }
        const headers = new Headers({ Location: '/account?profile=signed-out-all#account-profile', 'Cache-Control': 'no-store' });
        headers.append('Set-Cookie', sessionCookie(PRO_COOKIE, await mintProCookie(email, secret, nowS), PRO_COOKIE_TTL_S, request.url));
        return new Response(null, { status: 303, headers });
    }
    if (action === 'delete') {
        if (await proLoginLimited(request.headers) || !(await claimChangeSend(email))) return back('email-wait');
        const link = `${siteUrl()}/account/delete?t=${await startDeletion(email)}`;
        const sent = await sendEmail({
            to: email,
            subject: 'Confirm deleting your Game on Paper account',
            text: `Someone signed in to Game on Paper asked to delete this account. To confirm, open this link in the browser where you're signed in:

${link}

Deleting cancels any subscription at once, without a refund, and removes your saved data. Stripe keeps your receipts. The link works for 15 minutes. If you didn't ask for this, ignore this email.`,
        });
        return back(sent ? 'delete-sent' : 'email-failed');
    }
    if (action !== 'email') return back('invalid');
    const to = normalizeEmail(form?.get('email'));
    if (!isEmail(to) || to === email) return back('email-invalid');
    // a stolen older cookie can't send the account to a new inbox
    if (!recent) return back('email-reauth');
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
