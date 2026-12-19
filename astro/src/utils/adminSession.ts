// Admin login session: a signed, expiring cookie minted by /admin/api/login so
// the admin panel gets a real login page instead of the browser's basic-auth
// popup. Same HMAC construction as the preview cookie, different purpose
// string. Basic auth still works everywhere (the purge workflow curls with
// -u); the cookie is just the browser-friendly path. v1 below is the shared
// login's cookie; v2 (named accounts) is further down, and utils/adminAuth.ts
// decides which one is live.

export const ADMIN_COOKIE = 'gop_admin';
export const ADMIN_SESSION_TTL_S = 12 * 60 * 60;

async function hmacHex(secret: string, msg: string): Promise<string> {
    const key = await crypto.subtle.importKey(
        'raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
    return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function mintAdminCookie(secret: string, nowS = Math.floor(Date.now() / 1000)): Promise<string> {
    const expiry = nowS + ADMIN_SESSION_TTL_S;
    return `v1.${expiry}.${await hmacHex(secret, `gop-admin:${expiry}`)}`;
}

export async function verifyAdminCookie(value: string | undefined | null, secret: string | undefined,
                                        nowS = Math.floor(Date.now() / 1000)): Promise<boolean> {
    if (!value || !secret) return false;
    const [v, expiryRaw, sig] = value.split('.');
    const expiry = Number(expiryRaw);
    if (v !== 'v1' || !Number.isFinite(expiry) || expiry <= nowS || !sig) return false;
    const expected = await hmacHex(secret, `gop-admin:${expiry}`);
    if (sig.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
}

// ---- Named accounts (v2) -------------------------------------------------
// ADMIN_ACCOUNTS (a Worker secret) is a JSON array of
//   {"u":"saiem","name":"Saiem","role":"owner","salt":"<b64 16 bytes>","hash":"<b64 32 bytes>","iter":100000}
// written by scripts/admin-account.mjs. The v2 session cookie names its user and
// a revocation counter and is signed with ADMIN_SESSION_SECRET, never ADMIN_PASS:
//   v2.<user>.<ver>.<expiry>.<hmac(secret, "gop-admin:v2:<user>:<ver>:<expiry>")>

export type AdminRole = 'owner' | 'reviewer';
export type AdminAccount = { u: string; name: string; role: AdminRole; salt: string; hash: string; iter: number };
/** who an admin request is: a named account, or the scripted service account (basic auth) */
export type AdminUser = {
    user: string; name: string; role: AdminRole | 'service';
    /** where a named account is kept: the ADMIN_ACCOUNTS secret, or a KV row the Accounts tab manages (utils/adminAccounts.ts) */
    source?: 'secret' | 'ui';
};

export const ADMIN_USERNAME_RE = /^[a-z0-9-]{2,24}$/;
/** the Workers runtime refuses PBKDF2 above 100,000 iterations; every account uses exactly that */
export const PBKDF2_ITER = 100_000;
/** longer input is refused before hashing, so a huge form field costs nothing */
export const MAX_PASSWORD_LEN = 256;

function b64Bytes(s: unknown, len: number): Uint8Array<ArrayBuffer> | null {
    if (typeof s !== 'string') return null;
    try {
        const bin = atob(s);
        return bin.length === len ? Uint8Array.from(bin, (c) => c.charCodeAt(0)) : null;
    } catch { return null; }
}

const canonB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

/**
 * Validate one account entry: the ADMIN_ACCOUNTS secret's, or a UI account's KV row (utils/adminAccounts.ts), which
 * must pass the same checks. `at` names the entry in the error; an error never quotes a value. The account comes
 * back in canonical form.
 */
export function validateAccountEntry(e: unknown, at: string): { account: AdminAccount } | { error: string } {
    if (!e || typeof e !== 'object') return { error: `${at}: not an object` };
    const { u, name, role, salt, hash, iter } = e as Record<string, unknown>;
    if (typeof u !== 'string' || !ADMIN_USERNAME_RE.test(u)) return { error: `${at}: u must match [a-z0-9-]{2,24}` };
    // the audit actor of a pre-accounts shared-login session; a named account can't take it
    if (u === 'admin-cookie') return { error: `${at}: u admin-cookie is reserved` };
    if (typeof name !== 'string' || !name.trim() || name.length > 60) return { error: `${at}: name must be 1-60 characters` };
    if (role !== 'owner' && role !== 'reviewer') return { error: `${at}: role must be owner or reviewer` };
    const saltBytes = b64Bytes(salt, 16);
    if (!saltBytes) return { error: `${at}: salt must be 16 bytes of base64` };
    const hashBytes = b64Bytes(hash, 32);
    if (!hashBytes) return { error: `${at}: hash must be 32 bytes of base64` };
    // one cost for everyone, so an unknown user's dummy hash takes exactly as long as a real one
    if (iter !== PBKDF2_ITER) return { error: `${at}: iter must be ${PBKDF2_ITER}` };
    // kept in canonical base64 (atob also takes unpadded or spaced spellings): the login
    // compares against pbkdf2()'s btoa output, which a non-canonical spelling would never match
    return { account: { u, name: name.trim(), role, salt: canonB64(saltBytes), hash: canonB64(hashBytes), iter: PBKDF2_ITER } };
}

/**
 * Parse and validate the ADMIN_ACCOUNTS secret. Never throws: a bad value is an
 * `error` naming the entry and field (never a value), and the caller falls back to
 * the shared login rather than locking everyone out.
 */
export function parseAdminAccounts(raw: string | undefined | null):
    { accounts: AdminAccount[] } | { error: string } | null {
    if (!raw || !raw.trim()) return null;
    let list: unknown;
    try { list = JSON.parse(raw); } catch { return { error: 'not valid JSON' }; }
    if (!Array.isArray(list) || list.length === 0) return { error: 'must be a non-empty JSON array' };
    const seen = new Set<string>();
    const accounts: AdminAccount[] = [];
    for (const [i, e] of list.entries()) {
        const at = `entry ${i + 1}`;
        const v = validateAccountEntry(e, at);
        if ('error' in v) return v;
        if (seen.has(v.account.u)) return { error: `${at}: duplicate user ${v.account.u}` };
        seen.add(v.account.u);
        accounts.push(v.account);
    }
    const owners = accounts.filter((a) => a.role === 'owner').length;
    if (owners !== 1) return { error: `exactly one owner is required (found ${owners})` };
    return { accounts };
}

/** PBKDF2-SHA256, 32 bytes, base64. scripts/admin-account.mjs repeats this construction. */
export async function pbkdf2(password: string, saltB64: string, iter: number): Promise<string> {
    const key = await crypto.subtle.importKey(
        'raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
    const salt = b64Bytes(saltB64, 16) ?? new Uint8Array(16);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
    return btoa(String.fromCharCode(...new Uint8Array(bits)));
}

/**
 * The account whose password this is, or null. Always runs one PBKDF2, known user or not:
 * an unknown user is hashed against a dummy at the same cost, so response time
 * does not say which usernames exist.
 */
export async function checkAccountPassword(accounts: AdminAccount[], username: string, password: string):
    Promise<AdminAccount | null> {
    const acct = accounts.find((a) => a.u === username) ?? null;
    const ref = acct ?? { salt: 'AAAAAAAAAAAAAAAAAAAAAA==', hash: '', iter: PBKDF2_ITER };
    const pwOk = password.length > 0 && password.length <= MAX_PASSWORD_LEN;
    const derived = await pbkdf2(pwOk ? password : 'x', ref.salt, ref.iter);
    const same = await timingSafeEqual(derived, ref.hash);
    return acct && pwOk && same ? acct : null;
}

const SESSVER_RE = /^\d{1,9}$/;

export async function mintAdminSession(secret: string, user: string, ver: number,
                                       nowS = Math.floor(Date.now() / 1000)): Promise<string> {
    const expiry = nowS + ADMIN_SESSION_TTL_S;
    return `v2.${user}.${ver}.${expiry}.${await hmacHex(secret, `gop-admin:v2:${user}:${ver}:${expiry}`)}`;
}

/** Signature and expiry of a v2 cookie only; the caller checks the user still exists and `ver` is current. */
export async function verifyAdminSession(value: string | undefined | null, secret: string | undefined,
                                         nowS = Math.floor(Date.now() / 1000)): Promise<{ user: string; ver: number } | null> {
    if (!value || !secret) return null;
    const parts = value.split('.');
    if (parts.length !== 5) return null;
    const [v, user, verRaw, expiryRaw, sig] = parts;
    const expiry = Number(expiryRaw);
    if (v !== 'v2' || !ADMIN_USERNAME_RE.test(user) || !SESSVER_RE.test(verRaw) || !/^\d{1,12}$/.test(expiryRaw)
        || expiry <= nowS || expiry > nowS + ADMIN_SESSION_TTL_S + 60) return null;
    const expected = await hmacHex(secret, `gop-admin:v2:${user}:${verRaw}:${expiryRaw}`);
    return (await timingSafeEqual(sig, expected)) ? { user, ver: Number(verRaw) } : null;
}

// Length-independent constant-time comparison: both sides are hashed to a
// fixed width first, so neither the content nor the LENGTH of the secret
// leaks through response timing (an early length check would reveal it).
export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
    const [da, db] = await Promise.all([
        crypto.subtle.digest('SHA-256', new TextEncoder().encode(a)),
        crypto.subtle.digest('SHA-256', new TextEncoder().encode(b)),
    ]);
    const ua = new Uint8Array(da), ub = new Uint8Array(db);
    let diff = 0;
    for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i];
    return diff === 0;
}
