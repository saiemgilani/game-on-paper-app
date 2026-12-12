import type { APIRoute } from 'astro';
import { capRequest, tooLarge } from '../../../utils/feedback';
import { getSecret } from 'astro:env/server';
import {
    ADMIN_COOKIE, ADMIN_SESSION_TTL_S, checkAccountPassword, mintAdminCookie, mintAdminSession, timingSafeEqual,
} from '../../../utils/adminSession';
import { adminAuthConfig, signInCandidates, failBuckets, firstThrottleInWindow, loginIp, loginLocked, readSessVer, recordLoginFailure } from '../../../utils/adminAuth';
import { sessionCookie } from '../../../utils/preview';
import { auditAdmin } from '../../../utils/telemetry';
import { inviteExpired } from '../../../utils/adminAccounts';

export const prerender = false;

const back = (err: string) => new Response(null, {
    status: 303, headers: { Location: `/admin/login?err=${err}`, 'Cache-Control': 'no-store' },
});

// Form target for /admin/login. On success: signed session cookie + 303 to /admin. On failure:
// back to the form with ?err=1 (no oracle about which field was wrong). SameSite=Lax keeps the
// cookie off cross-site POSTs; Astro's checkOrigin refuses a cross-site form post outright.
// Named accounts when they are configured (utils/adminAuth.ts), else the shared pair.
export const POST: APIRoute = async ({ request, locals }) => {
    // a username and a password: 8 KB is plenty; past it, refused unread (no failure is recorded: nothing was tried)
    const capped = await capRequest(request, 8 * 1024).catch(() => undefined);
    if (capped === null) return tooLarge();
    let raw = '', p = '';
    try {
        const form = await capped!.formData();
        raw = String(form.get('username') ?? '');
        p = String(form.get('password') ?? '');
    } catch { /* fall through to failure */ }
    // account names are lower case; the shared pair is compared exactly as before
    const u = raw.trim().toLowerCase();
    const cfg = adminAuthConfig();
    const ip = loginIp(request.headers);
    const buckets = await failBuckets(ip, u);
    // The audit actor is a known username or nothing: a password typed into the username
    // field must never reach the log.
    const audit = (actor: string, detail: string, ok: boolean) =>
        auditAdmin({ ...locals, adminActor: actor }, 'admin-login', detail, ok);

    const lock = await loginLocked(ip, buckets);
    if (lock) {
        // one row per IP, account and window: a locked-out client hammering the form can't flood the log
        const known = cfg.mode === 'accounts' && cfg.accounts.some((a) => a.u === u);  // a UI account's throttle row reads 'unknown': no KV read before the lock
        if (await firstThrottleInWindow(ip, 'form', known ? u : 'unknown')) audit(known ? u : '(unknown user)', 'throttled', false);
        return back(lock === 'burst' ? 'busy' : 'locked');
    }

    let cookie: string | null = null;
    let actor = '(unknown user)';
    let location = '/admin';
    if (cfg.mode === 'accounts') {
        // the secret's accounts, plus a UI account by this name (utils/adminAccounts.ts) when the flag allows
        const cand = await signInCandidates(cfg, u);
        const acct = await checkAccountPassword(cand.accounts, u, p);
        if (cand.accounts.some((a) => a.u === u)) actor = u;
        // a UI account that must choose its own password first goes there, and its session reaches nothing else
        if (acct && cand.ui && acct.u === cand.ui.u && cand.ui.mustChange) location = '/admin/password';
        // the UI store could not be read: say so, and don't count it as a wrong password
        if (cand.unavailable) { audit(actor, 'account store unavailable', false); return back('unavailable'); }
        // the right temporary password, past its INVITE_TTL_DAYS: not a failed guess (nothing counted), but no session;
        // the owner resets the account for a new invite
        if (acct && cand.ui && acct.u === cand.ui.u && inviteExpired(cand.ui)) { audit(actor, 'invite expired', false); return back('expired'); }
        if (acct) {
            const ver = await readSessVer(acct.u, cand.ui && acct.u === cand.ui.u ? 'ui' : 'secret');
            if (ver === null) { audit(actor, 'session store unavailable', false); return back('unavailable'); }
            cookie = await mintAdminSession(cfg.sessionSecret, acct.u, ver);
        }
    } else {
        const user = getSecret('ADMIN_USER');
        const pass = getSecret('ADMIN_PASS');
        const [uOk, pOk] = await Promise.all([timingSafeEqual(raw, user ?? ''), timingSafeEqual(p, pass ?? '')]);
        if (Boolean(user && pass) && uOk && pOk) cookie = await mintAdminCookie(pass!);
        if (uOk) actor = 'admin-cookie';
    }

    if (!cookie) {
        await recordLoginFailure(buckets);
        audit(actor, 'bad credentials', false);
        return back('1');
    }
    audit(actor, cfg.mode === 'accounts' ? 'signed in' : 'signed in (shared login)', true);
    return new Response(null, {
        status: 303,
        headers: {
            Location: location,
            'Set-Cookie': sessionCookie(ADMIN_COOKIE, cookie, ADMIN_SESSION_TTL_S, request.url),
            'Cache-Control': 'no-store',
        },
    });
};
