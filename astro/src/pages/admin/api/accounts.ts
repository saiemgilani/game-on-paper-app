import type { APIRoute } from 'astro';
import { capRequest, tooLarge } from '../../../utils/feedback';
import { isFeatureEnabled } from '../../../utils/features';
import { ADMIN_USERNAME_RE } from '../../../utils/adminSession';
import { adminAuthConfig, bumpSessVer } from '../../../utils/adminAuth';
import {
    credentialFor, deleteUiAccount, generatePassword, inviteText, listUiAccounts, readUiAccount, writeUiAccount,
    MAX_UI_ACCOUNTS, type AccountView, type UiAccount,
} from '../../../utils/adminAccounts';
import { auditAdmin } from '../../../utils/telemetry';

export const prerender = false;

// The Accounts tab's API ('admin-accounts', ACC-2026-0141; utils/adminAccounts.ts). The owner only: a named
// account with role owner. Reviewers, the service account (basic auth) and a shared-login session are refused.
//   GET                                                  -> {ok, accounts: AccountView[], storeError?}
//   POST form {action: add, user, name}                  -> {ok, invite}   a reviewer with a generated password
//   POST form {action: reset, user}                      -> {ok, invite}   a new generated password, sessions ended
//   POST form {action: remove, user}                     -> {ok}           the KV row deleted, sessions ended
//   POST form {action: end-sessions, user}               -> {ok}           any account but your own
// Add, reset and remove apply to UI accounts only: the secret's accounts stay with scripts/admin-accounts.ps1.
// The generated password is in that one no-store response (the invite) and nowhere else: not KV, not a log.
const NO_STORE = { 'Cache-Control': 'no-store' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

type Gate = { ok: true; owner: string; secret: { u: string; name: string; role: 'owner' | 'reviewer' }[] } | { ok: false; res: Response };

function gate(locals: App.Locals, request: Request): Gate {
    if (!isFeatureEnabled('admin-accounts', locals)) return { ok: false, res: json({ ok: false, error: 'not found' }, 404) };
    const origin = request.headers.get('origin');
    if (request.method !== 'GET' && origin !== null && origin !== new URL(request.url).origin) {
        return { ok: false, res: json({ ok: false, error: 'cross-site request refused' }, 403) };
    }
    const me = locals.adminUser;
    if (!me || me.role !== 'owner') return { ok: false, res: json({ ok: false, error: 'the owner only' }, 403) };
    const cfg = adminAuthConfig();
    if (cfg.mode !== 'accounts') return { ok: false, res: json({ ok: false, error: 'named accounts are not active' }, 409) };
    return { ok: true, owner: me.user, secret: cfg.accounts.map(({ u, name, role }) => ({ u, name, role })) };
}

export const GET: APIRoute = async ({ request, locals }) => {
    const g = gate(locals, request);
    if (!g.ok) return g.res;
    const ui = await listUiAccounts();
    const secretNames = new Set(g.secret.map((a) => a.u));
    const accounts: AccountView[] = [
        ...g.secret.map((a) => ({ ...a, source: 'secret' as const })),
        // a KV row the secret shadows never signs in; it is listed (marked) so the owner can remove it before the
        // secret entry ever goes away and the row would come back to life
        ...(ui ?? []).map(({ u, name, role, mustChange, created, createdBy, updated, updatedBy }) =>
            ({ u, name, role, source: 'ui' as const, mustChange, created, createdBy, updated, updatedBy, ...(secretNames.has(u) ? { shadowed: true } : {}) })),
    ];
    return json({ ok: true, me: g.owner, accounts, ...(ui === null ? { storeError: 'the account store is unavailable: UI accounts are not listed' } : {}) });
};

export const POST: APIRoute = async ({ request, locals, url }) => {
    const g = gate(locals, request);
    if (!g.ok) return g.res;
    let form: FormData | null = null;
    try {
        const capped = await capRequest(request, 2 * 1024);  // an action, a username, a display name
        if (!capped) return tooLarge();
        form = await capped.formData();
    } catch { /* falls to the 400 */ }
    const field = (k: string) => String(form?.get(k) ?? '').trim();
    const action = field('action').slice(0, 24);  // only audited when unknown: keep a junk value short
    const user = field('user').toLowerCase();
    const audit = (detail: string, ok: boolean) => auditAdmin(locals, 'admin-account', detail, ok);
    const refuse = (error: string, status = 400) => { audit(`${action || 'unknown action'} refused: ${error}`, false); return json({ ok: false, error }, status); };
    if (!ADMIN_USERNAME_RE.test(user)) return refuse('a username of 2-24 characters of a-z, 0-9 and - is required');
    const inSecret = g.secret.find((a) => a.u === user);
    const now = new Date().toISOString();

    if (action === 'add') {
        const name = field('name');
        if (!name || name.length > 60) return refuse('a display name of 1-60 characters is required');
        if (user === 'admin-cookie') return refuse('that username is reserved');
        if (inSecret) return refuse(`${user} is already an account (kept in the site's configuration)`, 409);
        const existing = await readUiAccount(user);
        if (existing === 'unavailable') return refuse('the account store is unavailable', 503);
        if (existing) return refuse(`${user} is already an account`, 409);
        const all = await listUiAccounts();
        if (all === null) return refuse('the account store is unavailable', 503);
        if (all.length >= MAX_UI_ACCOUNTS) return refuse(`at most ${MAX_UI_ACCOUNTS} UI accounts`, 409);
        // a new session version first, and nothing is written unless it lands: an earlier account by this name may
        // have left cookies on an old version, and a re-add must never make them valid again
        if (!(await bumpSessVer(user, 'ui'))) return refuse('the session store is unavailable', 503);
        const password = generatePassword();
        const row: UiAccount = { u: user, name, role: 'reviewer', ...await credentialFor(password), mustChange: true,
            created: now, createdBy: g.owner, updated: now, updatedBy: g.owner };
        if (!(await writeUiAccount(row))) return refuse('the account store is unavailable', 503);
        audit(`added ${user} (reviewer)`, true);
        return json({ ok: true, invite: inviteText(url.origin, row, password) });
    }

    if (action === 'reset' || action === 'remove') {
        // a KV row the secret shadows can be removed (it never signs in while shadowed), not reset
        if (inSecret && action === 'reset') return refuse(`${user} is kept in the site's configuration: use the account script`, 409);
        const acct = await readUiAccount(user);
        if (acct === 'unavailable') return refuse('the account store is unavailable', 503);
        if (!acct) return refuse(inSecret ? `${user} is kept in the site's configuration: use the account script` : `${user} is not a UI account`, inSecret ? 409 : 404);
        if (action === 'remove') {
            // the row going is what stops its cookies (they verify only while it exists); the bump is belt and braces
            if (!(await deleteUiAccount(user))) return refuse('the account store is unavailable', 503);
            const ended = await bumpSessVer(user, 'ui');
            audit(ended ? `removed ${user}` : `removed ${user}; session version not bumped (the account no longer verifies)`, true);
            return json({ ok: true });
        }
        // sessions end first; the new password is written only once they have
        if (!(await bumpSessVer(user, 'ui'))) return refuse('the session store is unavailable', 503);
        const password = generatePassword();
        const row: UiAccount = { ...acct, ...await credentialFor(password), mustChange: true, updated: now, updatedBy: g.owner };
        if (!(await writeUiAccount(row))) return refuse('the account store is unavailable (their sessions were ended; the password is unchanged)', 503);
        audit(`reset password for ${user}`, true);
        return json({ ok: true, invite: inviteText(url.origin, row, password, true) });
    }

    if (action === 'end-sessions') {
        if (user === g.owner) return refuse('use Sign out to end your own sessions');
        if (!inSecret) {
            const acct = await readUiAccount(user);
            if (acct === 'unavailable') return refuse('the account store is unavailable', 503);
            if (!acct) return refuse(`${user} is not an account`, 404);
        }
        if (!(await bumpSessVer(user, inSecret ? 'secret' : 'ui'))) return refuse('the session store is unavailable', 503);
        audit(`ended sessions for ${user}`, true);
        return json({ ok: true });
    }

    return refuse('action must be add, reset, remove or end-sessions');
};
