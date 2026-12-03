// Admin identity: which login is live, who a `gop_admin` cookie belongs to, sign-out
// revocation and the login throttle. The pure crypto is in adminSession.ts; this file
// reads the secrets and the GOP_ADMIN KV namespace (keys under `admin:`, shared with
// the feedback tracker's `feedback:` keys).
//
// Migration (spec ACC-2026-0134 §1.3): named accounts are live only when ADMIN_ACCOUNTS
// parses AND ADMIN_SESSION_SECRET is set. Until then the shared ADMIN_USER/ADMIN_PASS
// form and its v1 cookies keep working, so no deploy order and no typo in a secret can
// lock the owner out. Once accounts are live, v1 cookies stop verifying and the form
// refuses the shared pair. Basic auth with that pair stays as the service account.
import { env } from 'cloudflare:workers';
import { getSecret } from 'astro:env/server';
import {
    ADMIN_USERNAME_RE, parseAdminAccounts, verifyAdminCookie, verifyAdminSession,
    type AdminAccount, type AdminUser,
} from './adminSession';

export type AdminAuthConfig =
    | { mode: 'accounts'; accounts: AdminAccount[]; sessionSecret: string }
    | { mode: 'shared'; configError?: string };

let memo: { raw: string | undefined; secret: string | undefined; cfg: AdminAuthConfig } | null = null;

/** Which login is live. Memoised per isolate on the raw secret values; a bad value is logged once. */
export function adminAuthConfig(): AdminAuthConfig {
    const raw = getSecret('ADMIN_ACCOUNTS');
    const secret = getSecret('ADMIN_SESSION_SECRET');
    if (memo && memo.raw === raw && memo.secret === secret) return memo.cfg;
    const parsed = parseAdminAccounts(raw);
    let cfg: AdminAuthConfig;
    if (!parsed) cfg = { mode: 'shared' };
    else if ('error' in parsed) cfg = { mode: 'shared', configError: `ADMIN_ACCOUNTS: ${parsed.error}` };
    else if (!secret || secret.length < 32) cfg = { mode: 'shared', configError: 'ADMIN_SESSION_SECRET is unset or shorter than 32 characters' };
    else cfg = { mode: 'accounts', accounts: parsed.accounts, sessionSecret: secret };
    // the message names an entry and a field, never a value
    if (cfg.mode === 'shared' && cfg.configError) console.error(`admin auth: ${cfg.configError}; the shared login stays live`);
    memo = { raw, secret, cfg };
    return cfg;
}

function kv(): KVNamespace | undefined {
    return (env as unknown as { GOP_ADMIN?: KVNamespace }).GOP_ADMIN;
}

const sessverKey = (user: string) => `admin:sessver:${user}`;

/** The user's current session version (0 if never signed out); null when KV can't answer. */
export async function readSessVer(user: string): Promise<number | null> {
    try {
        const store = kv();
        if (!store) return null;
        const v = await store.get(sessverKey(user));
        return v === null ? 0 : (/^\d{1,9}$/.test(v) ? Number(v) : null);
    } catch (e: any) {
        console.error(`admin auth: session store unavailable (${e?.name ?? 'error'})`);
        return null;
    }
}

/**
 * Sign-out: bump the user's version so every cookie they hold, on every device, stops
 * verifying. KV is eventually consistent, so another colo can accept an old cookie for up
 * to about a minute. Returns false if KV refused the write.
 */
export async function bumpSessVer(user: string): Promise<boolean> {
    const cur = await readSessVer(user);
    if (cur === null) return false;
    try { await kv()!.put(sessverKey(user), String(cur + 1)); return true; } catch { return false; }
}

/**
 * Who a `gop_admin` cookie belongs to. `authed` is what locals.adminAuthed has always
 * meant; `user` is set for a named account only (a v1 shared-login cookie has no name).
 * Revocation fails closed: if KV can't confirm the version, the cookie is not trusted.
 */
export async function resolveAdminCookie(value: string, cfg = adminAuthConfig()):
    Promise<{ authed: boolean; user?: AdminUser }> {
    if (cfg.mode === 'shared') return { authed: await verifyAdminCookie(value, getSecret('ADMIN_PASS')) };
    const s = await verifyAdminSession(value, cfg.sessionSecret);
    const acct = s && cfg.accounts.find((a) => a.u === s.user);
    if (!s || !acct) return { authed: false };
    if ((await readSessVer(acct.u)) !== s.ver) return { authed: false };
    return { authed: true, user: { user: acct.u, name: acct.name, role: acct.role } };
}

/** The scripted caller behind ADMIN_USER/ADMIN_PASS basic auth (the purge workflow). */
export function serviceUser(): AdminUser {
    return { user: `svc:${getSecret('ADMIN_USER') ?? 'basic'}`, name: 'Service account', role: 'service' };
}

// ---- Login throttle ------------------------------------------------------
// Failed sign-ins per IP and per username, in fixed 15-minute windows; 10 failures
// close the form for that IP or username until the window ends. A locked request is
// refused before the password is checked, so a correct guess inside the lock gains nothing.
export const LOGIN_LIMIT = { failures: 10, windowS: 15 * 60 };

/** Throttle keys for a sign-in attempt. A username that can't be an account shares one bucket. */
export function failKeys(ip: string, username: string, nowS = Math.floor(Date.now() / 1000)): string[] {
    const w = Math.floor(nowS / LOGIN_LIMIT.windowS);
    const u = ADMIN_USERNAME_RE.test(username) ? username : '_other';
    return [`admin:fail:ip:${ip}:${w}`, `admin:fail:u:${u}:${w}`];
}

// ponytail: fixed-window counters, read then written and eventually consistent across colos,
// so a burst or a spread across colos gets a few extra tries (each still pays a 100k-iteration
// PBKDF2). Durable Objects if that ever matters. Fail-open on a KV error, like the feedback
// route: the password check still runs.
export async function loginLocked(keys: string[]): Promise<boolean> {
    try {
        const store = kv();
        if (!store) return false;
        const counts = await Promise.all(keys.map((k) => store.get(k)));
        return counts.some((c) => (Number(c) || 0) >= LOGIN_LIMIT.failures);
    } catch { return false; }
}

export async function recordLoginFailure(keys: string[]): Promise<void> {
    try {
        const store = kv();
        if (!store) return;
        await Promise.all(keys.map(async (k) => {
            const n = (Number(await store.get(k)) || 0) + 1;
            await store.put(k, String(n), { expirationTtl: LOGIN_LIMIT.windowS * 2 });
        }));
    } catch (e: any) {
        console.error(`admin login: throttle counter unavailable (${e?.name ?? 'error'})`);
    }
}
