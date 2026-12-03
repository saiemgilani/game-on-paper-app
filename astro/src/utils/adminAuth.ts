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
    parseAdminAccounts, verifyAdminCookie, verifyAdminSession,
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
 * Sign-out: give the user a new random session version, so every cookie they hold, on
 * every device, stops verifying. Random rather than +1: a stale read in another colo would
 * make +1 rewrite the current value and revoke nothing. KV is eventually consistent, so
 * another colo can accept an old cookie for up to about a minute. False if KV refused.
 */
export async function bumpSessVer(user: string): Promise<boolean> {
    const store = kv();
    if (!store) return false;
    const next = 1 + (crypto.getRandomValues(new Uint32Array(1))[0] % 999_999_999);
    try { await store.put(sessverKey(user), String(next)); return true; } catch { return false; }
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
// Two layers, both checked before the password, so a correct guess inside a lock gains nothing:
//  1. ADMIN_LOGIN_RATE, a Workers Rate Limiting binding: 10 attempts a minute per IP, counted
//     atomically in the colo, so a burst of parallel guesses can't race a counter.
//  2. Failed sign-ins in GOP_ADMIN over a fixed 15-minute window: 10 per IP, and 50 per
//     username (across IPs; higher, so one person spamming a known name can't cheaply keep
//     its owner out). Each failure is its own key, counted with list(), so parallel failures
//     never overwrite one count and no key takes more than one write.
// Both fail open on an error, like the feedback route: the password check still runs.
export const LOGIN_LIMIT = { ipFailures: 10, userFailures: 50, windowS: 15 * 60 };

export type FailBucket = { prefix: string; limit: number };

/** the visitor's address as Cloudflare saw it (a client can't set this header through the edge) */
export const loginIp = (headers: Headers) => headers.get('cf-connecting-ip') ?? 'unknown';

/** Throttle buckets for an attempt. The username is hashed, so text typed into that field
 * (a password, say) never becomes a key name; omit it for a basic-auth attempt. */
export async function failBuckets(ip: string, username?: string, nowS = Math.floor(Date.now() / 1000)): Promise<FailBucket[]> {
    const w = Math.floor(nowS / LOGIN_LIMIT.windowS);
    const out = [{ prefix: `admin:fail:ip:${ip}:${w}:`, limit: LOGIN_LIMIT.ipFailures }];
    if (username !== undefined) {
        const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(username)));
        const h = [...d.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
        out.push({ prefix: `admin:fail:u:${h}:${w}:`, limit: LOGIN_LIMIT.userFailures });
    }
    return out;
}

/** True when this attempt must be refused: the per-minute burst limit, or a full window. */
// `burst: false` skips the per-minute rate limiter, which counts every call, successes included.
// Basic auth passes it: the service account's own requests must not spend a sign-in budget, so
// header guesses are gated by the failure buckets alone (10 per IP per window, before the password).
export async function loginLocked(ip: string, buckets: FailBucket[], { burst = true }: { burst?: boolean } = {}): Promise<boolean> {
    try {
        const rate = (env as unknown as { ADMIN_LOGIN_RATE?: RateLimit }).ADMIN_LOGIN_RATE;
        if (burst && rate && !(await rate.limit({ key: `admin-login:${ip}` })).success) return true;
    } catch { /* fail open */ }
    try {
        const store = kv();
        if (!store) return false;
        const lists = await Promise.all(buckets.map((b) => store.list({ prefix: b.prefix, limit: b.limit })));
        return lists.some((l, i) => l.keys.length >= buckets[i].limit);
    } catch { return false; }
}

export async function recordLoginFailure(buckets: FailBucket[]): Promise<void> {
    try {
        const store = kv();
        if (!store) return;
        const id = crypto.randomUUID();
        await Promise.all(buckets.map((b) => store.put(b.prefix + id, '1', { expirationTtl: LOGIN_LIMIT.windowS * 2 })));
    } catch (e: any) {
        console.error(`admin login: throttle counter unavailable (${e?.name ?? 'error'})`);
    }
}
