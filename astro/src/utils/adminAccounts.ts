// UI-managed admin accounts (ACC-2026-0141, flag 'admin-accounts'): reviewer accounts the owner adds, resets and
// removes from the Accounts tab in /admin, kept in the GOP_ADMIN KV namespace beside the ADMIN_ACCOUNTS secret.
//
//   admin:account:<user>  ->  {u, name, role: 'reviewer', salt, hash, iter, mustChange, invited, created, createdBy,
//                              updated, updatedBy}
//   admin:account-email:<user>  ->  the address flag-ready emails go to (optional, set by the owner)
//   admin:account-log:<9e15 - ms>:<rand>  ->  '' with metadata {ts, actor, detail}: each account change, newest first
//
// `invited` is when the current temporary password was made (add or reset): a first sign-in more than INVITE_TTL_DAYS
// later is refused, and the owner resets the account for a new invite. The address has its own key, so setting it
// never rewrites the row: a stale read of the row (KV is eventually consistent) can't undo a password the reviewer
// just chose, and a password change can't drop an address. resources/flagReadyNotify.ts mails it, beside
// FLAG_REVIEW_EMAILS for the secret's accounts.
//
// The secret stays the source of the owner (and of any reviewer the script made) and always wins on a name, so a KV
// write can never shadow or mint an owner: a row must pass the secret's own entry checks (adminSession.ts
// validateAccountEntry) and say role 'reviewer', or it is ignored. Reads fail closed: when KV can't answer, a UI
// account can't sign in and its cookie doesn't verify, while the secret's accounts still sign in as before.
// 'off' turns all of this off (kvAccountsLive): sign-in and the middleware never read these keys.
import { env } from 'cloudflare:workers';
import { FLAGS } from './features';
import { isEmail } from './pro';
import { pbkdf2, validateAccountEntry, PBKDF2_ITER, type AdminAccount } from './adminSession';

export type UiAccount = AdminAccount & {
    role: 'reviewer';
    /** true until the person chooses their own password at /admin/password (a new or reset account) */
    mustChange: boolean;
    /** when the current temporary password was made; '' on a row older than this field (its `updated` stands in) */
    invited: string;
    /** where flag-ready emails go (lowercased), from its own key; set by listUiAccountsIn only */
    email?: string;
    created: string; createdBy: string;
    updated: string; updatedBy: string;
};

/** what the Accounts tab lists: never a salt or a hash */
export type AccountView = {
    u: string; name: string; role: 'owner' | 'reviewer'; source: 'secret' | 'ui';
    /** a UI row whose name the secret also has: it never signs in, and can only be removed */
    shadowed?: boolean;
    /** a first sign-in still pending whose invite is past INVITE_TTL_DAYS: it can't sign in until reset */
    expired?: boolean;
    email?: string;
    mustChange?: boolean; created?: string; createdBy?: string; updated?: string; updatedBy?: string;
};

export const ACCOUNT_PREFIX = 'admin:account:';
export const accountKey = (u: string) => `${ACCOUNT_PREFIX}${u}`;
/** not under ACCOUNT_PREFIX ('-' after 'account', not ':'), so listing accounts never picks it up */
export const emailKey = (u: string) => `admin:account-email:${u}`;
/** the Accounts tab shows a handful of rows; a hard cap keeps a list bounded whatever is in KV */
export const MAX_UI_ACCOUNTS = 50;
export const MIN_PASSWORD_LEN = 12;
/** a temporary password (add or reset) signs in for this long; after it, only a reset helps (owner 2026-12-12: 14 days) */
export const INVITE_TTL_DAYS = 14;

/**
 * Whether sign-in and the middleware read UI accounts at all: the flag is not 'off'. Deliberately not
 * isFeatureEnabled: a reviewer signing in has no preview cookie, so 'preview' must already let them in. The
 * Accounts tab itself (owner only) does follow isFeatureEnabled.
 */
export const kvAccountsLive = () => (FLAGS['admin-accounts'] ?? 'off') !== 'off';

function kv(): KVNamespace | undefined {
    return (env as unknown as { GOP_ADMIN?: KVNamespace }).GOP_ADMIN;
}

const isStamp = (v: unknown): v is string => typeof v === 'string' && v.length <= 40;
const isActor = (v: unknown): v is string => typeof v === 'string' && v.length <= 64;

/** A stored row as an account, or null when it is not a valid reviewer row for this key. */
export function parseUiAccount(raw: unknown, u: string): UiAccount | null {
    if (!raw || typeof raw !== 'object') return null;
    const v = validateAccountEntry(raw, 'row');
    if ('error' in v || v.account.u !== u || v.account.role !== 'reviewer') return null;
    const r = raw as Record<string, unknown>;
    return {
        ...v.account, role: 'reviewer',
        mustChange: r.mustChange !== false,  // anything but an explicit false makes them choose a password
        invited: isStamp(r.invited) ? r.invited : '',
        created: isStamp(r.created) ? r.created : '', createdBy: isActor(r.createdBy) ? r.createdBy : '',
        updated: isStamp(r.updated) ? r.updated : '', updatedBy: isActor(r.updatedBy) ? r.updatedBy : '',
    };
}

/** The UI account `u`: the row, null when there is none (or it is invalid), 'unavailable' when KV can't answer. */
export async function readUiAccount(u: string): Promise<UiAccount | null | 'unavailable'> {
    try {
        const store = kv();
        if (!store) return 'unavailable';
        const raw = await store.get(accountKey(u), 'json');
        return raw === null ? null : parseUiAccount(raw, u);
    } catch (e: any) {
        console.error(`admin accounts: store unavailable (${e?.name ?? 'error'})`);
        return 'unavailable';
    }
}

/**
 * Whether a pending first sign-in has outlived its invite: more than INVITE_TTL_DAYS since the temporary password was
 * made (`invited`, or `updated` on a row older than that field). A stamp that can't be read counts as expired: the
 * owner resets the account rather than an invite of unknown age signing in.
 */
export function inviteExpired(a: Pick<UiAccount, 'mustChange' | 'invited' | 'updated'>, nowMs = Date.now()): boolean {
    if (!a.mustChange) return false;
    const at = Date.parse(a.invited || a.updated);
    return !Number.isFinite(at) || nowMs - at > INVITE_TTL_DAYS * 86_400_000;
}

/** Every UI account, by username; null when KV can't answer. */
export async function listUiAccounts(): Promise<UiAccount[] | null> {
    return listUiAccountsIn(kv());
}

/** listUiAccounts against a given namespace (the Worker's cron passes its own binding), each with its address. */
export async function listUiAccountsIn(store: KVNamespace | undefined): Promise<UiAccount[] | null> {
    try {
        if (!store) return null;
        const page = await store.list({ prefix: ACCOUNT_PREFIX, limit: MAX_UI_ACCOUNTS });
        const rows = await Promise.all(page.keys.map(async (k) => {
            const u = k.name.slice(ACCOUNT_PREFIX.length);
            const [raw, email] = await Promise.all([store.get(k.name, 'json'), store.get(emailKey(u))]);
            const a = parseUiAccount(raw, u);
            return a && typeof email === 'string' && isEmail(email) ? { ...a, email } : a;
        }));
        return rows.filter((r): r is UiAccount => r !== null).sort((a, b) => a.u.localeCompare(b.u));
    } catch (e: any) {
        console.error(`admin accounts: store unavailable (${e?.name ?? 'error'})`);
        return null;
    }
}

export async function writeUiAccount(a: UiAccount): Promise<boolean> {
    try {
        const store = kv();
        if (!store) return false;
        await store.put(accountKey(a.u), JSON.stringify(a));
        return true;
    } catch { return false; }
}

/** Set (or with '', clear) a UI account's address. False when KV refused. */
export async function writeUiEmail(u: string, email: string): Promise<boolean> {
    try {
        const store = kv();
        if (!store) return false;
        if (email) await store.put(emailKey(u), email); else await store.delete(emailKey(u));
        return true;
    } catch { return false; }
}

export async function deleteUiAccount(u: string): Promise<boolean> {
    try {
        const store = kv();
        if (!store) return false;
        await store.delete(accountKey(u));
        return true;
    } catch { return false; }
}

export const ACCOUNT_LOG_PREFIX = 'admin:account-log:';
/** how long a change stays on the Accounts tab's list (Postgres gop.admin_audit keeps everything) */
export const ACCOUNT_LOG_TTL_S = 400 * 86_400;
export const ACCOUNT_LOG_SHOWN = 50;
export type AccountLogEntry = { ts: string; actor: string; detail: string };
/** newest first under KV's ascending list order: the key counts down from 9e15 ms */
export const accountLogKey = (nowMs: number, rand: string) =>
    `${ACCOUNT_LOG_PREFIX}${String(9e15 - nowMs).padStart(16, '0')}:${rand}`;

/**
 * Keep one account change (a detail that names no password and no address) where the Accounts tab can list it. The
 * entry rides in the key's metadata, so the list is one call. False when KV refused: the caller still made the change
 * and says so in its audit row.
 */
export async function logAccountChange(actor: string, detail: string, nowMs = Date.now()): Promise<boolean> {
    try {
        const store = kv();
        if (!store) return false;
        const entry: AccountLogEntry = { ts: new Date(nowMs).toISOString(), actor: actor.slice(0, 64), detail: detail.slice(0, 300) };
        await store.put(accountLogKey(nowMs, crypto.randomUUID().slice(0, 8)), '', { metadata: entry, expirationTtl: ACCOUNT_LOG_TTL_S });
        return true;
    } catch { return false; }
}

/** The latest account changes, newest first; null when KV can't answer. */
export async function listAccountLog(limit = ACCOUNT_LOG_SHOWN): Promise<AccountLogEntry[] | null> {
    try {
        const store = kv();
        if (!store) return null;
        const page = await store.list<AccountLogEntry>({ prefix: ACCOUNT_LOG_PREFIX, limit });
        return page.keys.slice(0, limit).flatMap((k) => {
            const m = k.metadata as Partial<AccountLogEntry> | undefined;
            return m && typeof m.ts === 'string' && typeof m.actor === 'string' && typeof m.detail === 'string'
                ? [{ ts: m.ts, actor: m.actor, detail: m.detail }] : [];
        });
    } catch { return null; }
}

/** An owner-typed reviewer address, lowercased; '' clears it; null when it isn't an address. */
export function normalizeReviewerEmail(raw: string): string | null {
    const e = raw.trim().toLowerCase();
    return e === '' || isEmail(e) ? e : null;
}

// no 0/O, 1/l/I: the invite is read off a screen and typed
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
export const GENERATED_LEN = 20;

/** A random password from ALPHABET (rejection sampling, so every character is equally likely): about 117 bits. */
export function generatePassword(len = GENERATED_LEN): string {
    const out: string[] = [];
    const limit = 256 - (256 % ALPHABET.length);
    while (out.length < len) {
        for (const b of crypto.getRandomValues(new Uint8Array(len * 2))) {
            if (b < limit && out.length < len) out.push(ALPHABET[b % ALPHABET.length]);
        }
    }
    return out.join('');
}

/** A fresh salt and the password's PBKDF2 hash, the same construction as the secret's entries. */
export async function credentialFor(password: string): Promise<{ salt: string; hash: string; iter: number }> {
    const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
    return { salt, hash: await pbkdf2(password, salt, PBKDF2_ITER), iter: PBKDF2_ITER };
}

/** The ready-to-send invite for a new or reset account. Shown once, in the response that made it; never stored or logged. */
export function inviteText(origin: string, a: { u: string; name: string }, password: string, reset = false): string {
    return [
        reset ? `Hi ${a.name}, your Game on Paper admin password was reset.` : `Hi ${a.name}, here is your Game on Paper admin account.`,
        '',
        `Sign in: ${origin}/admin/login`,
        `Username: ${a.u}`,
        `Temporary password: ${password}`,
        '',
        "You'll be asked to choose your own password (12 characters or more) when you sign in.",
    ].join('\n');
}

/** A new password's problem, or null: 12 to 256 characters, typed the same twice, different from the current one. */
export function newPasswordProblem(next: string, confirm: string, current: string): string | null {
    if (next.length < MIN_PASSWORD_LEN) return 'short';
    if (next.length > 256) return 'long';
    if (next !== confirm) return 'mismatch';
    if (next === current) return 'same';
    return null;
}
