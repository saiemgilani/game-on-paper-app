// UI-managed admin accounts (ACC-2026-0141, flag 'admin-accounts'): reviewer accounts the owner adds, resets and
// removes from the Accounts tab in /admin, kept in the GOP_ADMIN KV namespace beside the ADMIN_ACCOUNTS secret.
//
//   admin:account:<user>  ->  {u, name, role: 'reviewer', salt, hash, iter, mustChange, created, createdBy, updated, updatedBy}
//
// The secret stays the source of the owner (and of any reviewer the script made) and always wins on a name, so a KV
// write can never shadow or mint an owner: a row must pass the secret's own entry checks (adminSession.ts
// validateAccountEntry) and say role 'reviewer', or it is ignored. Reads fail closed: when KV can't answer, a UI
// account can't sign in and its cookie doesn't verify, while the secret's accounts still sign in as before.
// 'off' turns all of this off (kvAccountsLive): sign-in and the middleware never read these keys.
import { env } from 'cloudflare:workers';
import { FLAGS } from './features';
import { pbkdf2, validateAccountEntry, PBKDF2_ITER, type AdminAccount } from './adminSession';

export type UiAccount = AdminAccount & {
    role: 'reviewer';
    /** true until the person chooses their own password at /admin/password (a new or reset account) */
    mustChange: boolean;
    created: string; createdBy: string;
    updated: string; updatedBy: string;
};

/** what the Accounts tab lists: never a salt or a hash */
export type AccountView = {
    u: string; name: string; role: 'owner' | 'reviewer'; source: 'secret' | 'ui';
    /** a UI row whose name the secret also has: it never signs in, and can only be removed */
    shadowed?: boolean;
    mustChange?: boolean; created?: string; createdBy?: string; updated?: string; updatedBy?: string;
};

export const ACCOUNT_PREFIX = 'admin:account:';
export const accountKey = (u: string) => `${ACCOUNT_PREFIX}${u}`;
/** the Accounts tab shows a handful of rows; a hard cap keeps a list bounded whatever is in KV */
export const MAX_UI_ACCOUNTS = 50;
export const MIN_PASSWORD_LEN = 12;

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

/** Every UI account, by username; null when KV can't answer. */
export async function listUiAccounts(): Promise<UiAccount[] | null> {
    try {
        const store = kv();
        if (!store) return null;
        const page = await store.list({ prefix: ACCOUNT_PREFIX, limit: MAX_UI_ACCOUNTS });
        const rows = await Promise.all(page.keys.map(async (k) => {
            const u = k.name.slice(ACCOUNT_PREFIX.length);
            return parseUiAccount(await store.get(k.name, 'json'), u);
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

export async function deleteUiAccount(u: string): Promise<boolean> {
    try {
        const store = kv();
        if (!store) return false;
        await store.delete(accountKey(u));
        return true;
    } catch { return false; }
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
