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
import { capRequest, tooLarge } from './feedback';
import {
    ADMIN_USERNAME_RE, parseAdminAccounts, verifyAdminCookie, verifyAdminSession,
    type AdminAccount, type AdminUser,
} from './adminSession';
import { inviteExpired, kvAccountsLive, readUiAccount, type UiAccount } from './adminAccounts';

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

/** where a named account lives; a UI account (utils/adminAccounts.ts) keeps its session version under its own key,
 * so a cookie minted for one store can never verify as the other's same-named account (secret/UI collisions) */
export type AccountSource = 'secret' | 'ui';
const sessverKey = (user: string, source: AccountSource = 'secret') =>
    source === 'ui' ? `admin:sessver-ui:${user}` : `admin:sessver:${user}`;

/** The user's current session version (0 if never signed out); null when KV can't answer. */
export async function readSessVer(user: string, source: AccountSource = 'secret'): Promise<number | null> {
    try {
        const store = kv();
        if (!store) return null;
        const v = await store.get(sessverKey(user, source));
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
export async function bumpSessVer(user: string, source: AccountSource = 'secret'): Promise<boolean> {
    return (await newSessVer(user, source)) !== null;
}

/** bumpSessVer, answering the new version (for a caller that signs this browser straight back in), or null. */
export async function newSessVer(user: string, source: AccountSource = 'secret'): Promise<number | null> {
    const store = kv();
    if (!store) return null;
    const next = 1 + (crypto.getRandomValues(new Uint32Array(1))[0] % 999_999_999);
    try { await store.put(sessverKey(user, source), String(next)); return next; } catch { return null; }
}

/**
 * Who a `gop_admin` cookie belongs to. `authed` is what locals.adminAuthed has always
 * meant; `user` is set for a named account only (a v1 shared-login cookie has no name).
 * Revocation fails closed: if KV can't confirm the version, the cookie is not trusted.
 *
 * A UI account (utils/adminAccounts.ts, flag 'admin-accounts' not 'off') is a name the secret doesn't
 * have: its KV row is read beside the version, so a removed account stops verifying. One that still has
 * to choose its own password is `pending`, never `authed`: the middleware lets it reach /admin/password,
 * its API and sign-out, and nothing else. A pending session whose invite has expired (inviteExpired) is neither.
 */
export async function resolveAdminCookie(value: string, cfg = adminAuthConfig()):
    Promise<{ authed: boolean; user?: AdminUser; pending?: AdminUser }> {
    if (cfg.mode === 'shared') return { authed: await verifyAdminCookie(value, getSecret('ADMIN_PASS')) };
    const s = await verifyAdminSession(value, cfg.sessionSecret);
    if (!s) return { authed: false };
    const acct = cfg.accounts.find((a) => a.u === s.user);
    if (acct) {
        if ((await readSessVer(acct.u)) !== s.ver) return { authed: false };
        return { authed: true, user: { user: acct.u, name: acct.name, role: acct.role, source: 'secret' } };
    }
    if (!kvAccountsLive()) return { authed: false };
    const [ui, ver] = await Promise.all([readUiAccount(s.user), readSessVer(s.user, 'ui')]);
    if (!ui || ui === 'unavailable' || ver !== s.ver) return { authed: false };
    const user: AdminUser = { user: ui.u, name: ui.name, role: ui.role, source: 'ui' };
    if (!ui.mustChange) return { authed: true, user };
    return inviteExpired(ui) ? { authed: false } : { authed: false, pending: user };
}

/**
 * The account a sign-in names, with the secret first. A UI account is read only when the secret doesn't
 * have the name and the flag allows it; a KV that can't answer is `unavailable` (the sign-in fails closed
 * and says so, without counting a wrong password).
 * Every sign-in with named accounts makes the same KV read whether the name exists or not, so response
 * time doesn't say which store a name lives in.
 */
export async function signInCandidates(cfg: Extract<AdminAuthConfig, { mode: 'accounts' }>, u: string):
    Promise<{ accounts: AdminAccount[]; ui: UiAccount | null; unavailable: boolean }> {
    if (!kvAccountsLive()) return { accounts: cfg.accounts, ui: null, unavailable: false };
    const inSecret = cfg.accounts.some((a) => a.u === u);
    const read = ADMIN_USERNAME_RE.test(u) ? await readUiAccount(u) : null;
    if (inSecret || read === null) return { accounts: cfg.accounts, ui: null, unavailable: false };
    if (read === 'unavailable') return { accounts: cfg.accounts, ui: null, unavailable: true };
    return { accounts: [...cfg.accounts, read], ui: read, unavailable: false };
}

/** The scripted caller behind ADMIN_USER/ADMIN_PASS basic auth (the purge workflow). */
export function serviceUser(): AdminUser {
    return { user: `svc:${getSecret('ADMIN_USER') ?? 'basic'}`, name: 'Service account', role: 'service' };
}

// ---- Login throttle ------------------------------------------------------
// Two layers, both checked before the password, so a correct guess inside a lock gains nothing:
//  1. A Workers Rate Limiting binding, counted atomically in the colo, so a burst of parallel
//     guesses can't race a counter: ADMIN_LOGIN_RATE (10 a minute per IP) for the form,
//     ADMIN_BASIC_RATE (also 10 a minute per IP) for basic auth, whose service-account requests
//     must not spend the form's budget. Every call counts, successes included. Cloudflare counts
//     per location and errs permissive, so this caps a burst; the buckets below are the lock.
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

type Limiter = 'ADMIN_LOGIN_RATE' | 'ADMIN_BASIC_RATE';

/** Why this attempt must be refused, or false: 'burst' for the rate limiter (it clears within its
 * period), 'window' for a full 15-minute failure window. The failure buckets alone can't stop a
 * parallel burst (list() runs before any put lands, and is eventually consistent), so both callers
 * keep an atomic limiter in front: basic auth its own. */
export async function loginLocked(ip: string, buckets: FailBucket[], { limiter = 'ADMIN_LOGIN_RATE' }: { limiter?: Limiter } = {}): Promise<false | 'burst' | 'window'> {
    let burst = false;
    try {
        const rate = (env as unknown as Record<Limiter, RateLimit | undefined>)[limiter];
        const key = `${limiter === 'ADMIN_BASIC_RATE' ? 'admin-basic' : 'admin-login'}:${ip}`;
        if (rate && !(await rate.limit({ key })).success) burst = true;
    } catch { /* fail open */ }
    // the buckets are read even after a limiter refusal, so a full window is never reported as the
    // shorter burst wait
    try {
        const store = kv();
        if (store) {
            const lists = await Promise.all(buckets.map((b) => store.list({ prefix: b.prefix, limit: b.limit })));
            if (lists.some((l, i) => l.keys.length >= buckets[i].limit)) return 'window';
        }
    } catch { /* fail open */ }
    return burst ? 'burst' : false;
}

/** True for the first refused attempt from this IP on this surface (the form or basic auth),
 * against this account, in the current window, so a locked-out client hammering the 429 writes one
 * audit row, not one per request, and an attempt on a real account is never hidden behind an
 * earlier row for a made-up name. `who` is a known username or 'unknown' (never raw input), so
 * rows stay bounded at accounts + 1 per IP per window. A get-then-put, so a parallel burst may
 * write a few rows, never one per request. False on a KV error: the failures that caused the lock
 * are already audited, and a flood must not reach the log. */
export async function firstThrottleInWindow(ip: string, surface: 'form' | 'basic', who: string, nowS = Math.floor(Date.now() / 1000)): Promise<boolean> {
    try {
        const store = kv();
        if (!store) return false;
        const k = `admin:throttled:${surface}:${who}:${ip}:${Math.floor(nowS / LOGIN_LIMIT.windowS)}`;
        if (await store.get(k)) return false;
        await store.put(k, '1', { expirationTtl: LOGIN_LIMIT.windowS * 2 });
        return true;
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

/**
 * The owner: a named account with that role, and nothing else. The shared login does not count even while named
 * accounts are not active: it takes the service account's password, and a broken ADMIN_ACCOUNTS falls back to it.
 */
export function isAdminOwner(locals: Pick<App.Locals, 'adminAuthed' | 'adminUser'>): boolean {
    return locals.adminAuthed === true && locals.adminUser?.role === 'owner';
}

/**
 * The JSON object the owner POSTed (same origin, `max` bytes at most), or the refusal to answer with. For the
 * owner-only read APIs (pages/admin/api/customers.ts, queries.ts): what they are asked travels in a body, never a
 * URL, so it reaches no request log.
 */
export async function ownerPostBody(request: Request, locals: Pick<App.Locals, 'adminAuthed' | 'adminUser'>, max = 1024): Promise<Record<string, any> | Response> {
    const refuse = (error: string, status: number) => Response.json({ ok: false, error }, { status, headers: { 'Cache-Control': 'no-store' } });
    if (!isAdminOwner(locals)) return refuse('the owner only', 403);
    const origin = request.headers.get('origin');
    if (origin !== null && origin !== new URL(request.url).origin) return refuse('cross-site request refused', 403);
    const capped = await capRequest(request, max).catch(() => undefined);
    if (capped === null) return tooLarge();
    const ask = await capped?.json().catch(() => null);
    return ask && typeof ask === 'object' && !Array.isArray(ask) ? ask as Record<string, any> : refuse('a JSON body is required', 400);
}
