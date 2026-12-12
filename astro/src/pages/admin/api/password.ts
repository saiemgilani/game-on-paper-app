import type { APIRoute } from 'astro';
import { capRequest, tooLarge } from '../../../utils/feedback';
import { ADMIN_COOKIE, ADMIN_SESSION_TTL_S, checkAccountPassword, mintAdminSession } from '../../../utils/adminSession';
import { adminAuthConfig, failBuckets, loginIp, loginLocked, newSessVer, recordLoginFailure } from '../../../utils/adminAuth';
import { credentialFor, newPasswordProblem, readUiAccount, writeUiAccount, logAccountChange } from '../../../utils/adminAccounts';
import { sessionCookie } from '../../../utils/preview';
import { auditAdmin } from '../../../utils/telemetry';

export const prerender = false;

// A UI account (utils/adminAccounts.ts, ACC-2026-0141) sets its own password: the first time, from the temporary
// one in its invite (the middleware lets a pending session reach only this and /admin/password), or any time
// after. The current password is checked behind the sign-in throttle, so this is no way around it. On success the
// account gets a new salt and hash, its other sessions end (a new session version) and this browser is signed
// straight back in on the new version. 303 back to /admin/password?s=<status>, or to /admin when a pending account
// has just chosen its password.
const back = (s: string, extra: Record<string, string> = {}) => new Response(null, {
    status: 303, headers: { Location: `/admin/password?s=${s}`, 'Cache-Control': 'no-store', ...extra },
});

export const POST: APIRoute = async ({ request, locals }) => {
    const origin = request.headers.get('origin');
    if (origin !== null && origin !== new URL(request.url).origin) {
        return new Response('cross-site request refused', { status: 403, headers: { 'Cache-Control': 'no-store' } });
    }
    const who = locals.adminPending ?? locals.adminUser;
    const cfg = adminAuthConfig();
    if (!who || who.source !== 'ui' || cfg.mode !== 'accounts') {
        return Response.json({ ok: false, error: 'only a UI account changes its password here' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
    }
    const capped = await capRequest(request, 4 * 1024).catch(() => undefined);
    if (capped === null) return tooLarge();
    let current = '', next = '', confirm = '';
    try {
        const form = await capped!.formData();
        current = String(form.get('current') ?? '');
        next = String(form.get('next') ?? '');
        confirm = String(form.get('confirm') ?? '');
    } catch { /* empty fields fail below */ }
    const audit = (detail: string, ok: boolean) => auditAdmin({ ...locals, adminActor: who.user }, 'admin-account', detail, ok);

    const ip = loginIp(request.headers);
    const buckets = await failBuckets(ip, who.user);
    const lock = await loginLocked(ip, buckets);
    if (lock) { audit(`password change refused: ${lock === 'burst' ? 'too many attempts' : 'locked'}`, false); return back(lock === 'burst' ? 'busy' : 'locked'); }

    const acct = await readUiAccount(who.user);
    if (acct === 'unavailable' || acct === null) { audit('password change: account store unavailable', false); return back('unavailable'); }
    if (!(await checkAccountPassword([acct], who.user, current))) {
        await recordLoginFailure(buckets);
        audit('password change: wrong current password', false);
        return back('wrong');
    }
    const problem = newPasswordProblem(next, confirm, current);
    if (problem) { audit(`password change refused: new password ${problem}`, false); return back(problem); }

    // End every session first, and change the password only once that worked: a change that leaves another
    // device signed in on the old password would defeat its purpose. If the bump fails nothing has changed.
    const ver = await newSessVer(who.user, 'ui');
    if (ver === null) { audit('password change: session store unavailable', false); return back('unavailable'); }
    const now = new Date().toISOString();
    const saved = await writeUiAccount({ ...acct, ...await credentialFor(next), mustChange: false, updated: now, updatedBy: who.user });
    if (!saved) {
        // every session (this one included) has already ended: sign this browser out and say so
        audit('password change: account store unavailable (sessions ended, password unchanged)', false);
        return new Response(null, { status: 303, headers: {
            Location: '/admin/login?err=unavailable', 'Cache-Control': 'no-store',
            'Set-Cookie': sessionCookie(ADMIN_COOKIE, '', 0, request.url),
        } });
    }
    // kept for the Accounts tab's list too; the audit row says when that copy could not be written
    audit((await logAccountChange(who.user, 'password changed')) ? 'password changed' : 'password changed; account log not written', true);
    const cookie = await mintAdminSession(cfg.sessionSecret, who.user, ver);
    const setCookie = { 'Set-Cookie': sessionCookie(ADMIN_COOKIE, cookie, ADMIN_SESSION_TTL_S, request.url) };
    if (locals.adminPending) {
        return new Response(null, { status: 303, headers: { Location: '/admin', 'Cache-Control': 'no-store', ...setCookie } });
    }
    return back('done', setCookie);
};
