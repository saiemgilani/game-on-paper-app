import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { memKV } from './helpers/memKV';

// UI-managed admin accounts (ACC-2026-0141, flag 'admin-accounts'): the owner adds, resets and removes reviewers from
// the Accounts tab; a new reviewer signs in with the invite's password and must choose their own before anything
// else; the ADMIN_ACCOUNTS secret keeps the owner and always wins on a name; KV down fails closed for UI accounts;
// 'off' ignores every KV row. Same harness as test/adminAccounts.test.ts.
const h = vi.hoisted(() => ({ secrets: {} as Record<string, string | undefined>, kv: null as any, kvDown: false, flag: 'preview' as string }));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => h.secrets[k] }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', () => {
    const miss = { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} };
    const down = { get: async () => { throw new Error('kv down'); }, put: async () => { throw new Error('kv down'); }, list: async () => { throw new Error('kv down'); }, delete: async () => { throw new Error('kv down'); } };
    return {
        env: new Proxy({}, { get: (_, k) => (k === 'GOP_ADMIN' ? (h.kvDown ? down : h.kv) : (typeof k === 'string' && k.endsWith('_CACHE') ? miss : undefined)) }),
        cache: {},
    };
});
vi.mock('../src/utils/features', async (orig) => {
    const real: any = await orig();
    // the module's own functions read its own FLAGS, so isFeatureEnabled follows h.flag for this flag explicitly
    const isFeatureEnabled = (name: string, locals: any) => (name === 'admin-accounts'
        ? h.flag === 'on' || (h.flag === 'preview' && locals?.preview === true)
        : real.isFeatureEnabled(name, locals));
    return { ...real, isFeatureEnabled, FLAGS: new Proxy(real.FLAGS, { get: (t, k) => (k === 'admin-accounts' ? h.flag : t[k as string]) }) };
});

import { onRequest } from '../src/middleware';
import { POST as login } from '../src/pages/admin/api/login';
import { GET as listAccounts, POST as accountsApi } from '../src/pages/admin/api/accounts';
import { POST as passwordApi } from '../src/pages/admin/api/password';
import { POST as logoutApi } from '../src/pages/admin/api/logout';
import { ADMIN_COOKIE, pbkdf2 } from '../src/utils/adminSession';
import {
    ACCOUNT_LOG_PREFIX, ACCOUNT_LOG_TTL_S, accountKey, accountLogKey, emailKey, generatePassword, GENERATED_LEN, INVITE_TTL_DAYS, inviteExpired,
    newPasswordProblem, parseUiAccount,
} from '../src/utils/adminAccounts';
import { accountRows, logRows } from '../src/utils/adminAccountsTab';
import { createCollector, gopStorage } from '../src/utils/telemetry';

const SESSION_SECRET = 'x'.repeat(40);
const OWNER_PW = 'correct horse battery';
const REVIEWER_PW = 'another long password';
const ORIGIN = 'https://gameonpaper.com';
let ACCOUNTS = '';

async function entry(u: string, name: string, role: string, pw: string) {
    const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
    return { u, name, role, salt, hash: await pbkdf2(pw, salt, 100_000), iter: 100_000 };
}

beforeAll(async () => {
    ACCOUNTS = JSON.stringify([await entry('saiem', 'Saiem', 'owner', OWNER_PW), await entry('rev', 'A Reviewer', 'reviewer', REVIEWER_PW)]);
});
beforeEach(() => {
    h.kv = memKV();
    h.kvDown = false;
    h.flag = 'preview';
    h.secrets = { ADMIN_USER: 'gop', ADMIN_PASS: 'shared-pass', ADMIN_ACCOUNTS: ACCOUNTS, ADMIN_SESSION_SECRET: SESSION_SECRET };
});
afterEach(() => { vi.useRealTimers(); });

async function audited<T>(fn: () => Promise<T>) {
    const c = createCollector();
    const out = await gopStorage.run(c, fn);
    return { out, audit: c.events.filter((e) => e.table === 'admin_audit').map((e) => e.row) };
}

async function signIn(username: string, password: string, ip = '203.0.113.7') {
    const form = new FormData();
    form.set('username', username);
    form.set('password', password);
    const request = new Request(`${ORIGIN}/admin/api/login`, { method: 'POST', body: form, headers: { 'cf-connecting-ip': ip } });
    const out = await gopStorage.run(createCollector(), () => (login as any)({ request, locals: {} }) as Promise<Response>);
    return { location: out.headers.get('Location'), cookie: out.headers.get('Set-Cookie')?.match(/^gop_admin=([^;]*)/)?.[1] || null };
}

async function mw(path: string, cookie?: string | null) {
    const locals: Record<string, any> = {};
    const ctx: any = {
        request: new Request(`${ORIGIN}${path}`, { headers: cookie ? { cookie: `${ADMIN_COOKIE}=${cookie}` } : {} }),
        url: new URL(`${ORIGIN}${path}`), locals,
        cache: { set: vi.fn(), invalidate: vi.fn(async () => {}) },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    const res: Response = await (onRequest as any)(ctx, async () => new Response('ok'));
    return { locals, res };
}

/** the owner's locals after the middleware, with the preview cookie the 'preview' flag state needs for the tab */
async function ownerLocals() {
    const { cookie } = await signIn('saiem', OWNER_PW);
    const { locals } = await mw('/admin/api/accounts', cookie);
    return { ...locals, preview: true };
}

async function act(locals: any, body: Record<string, string>, origin: string | null = ORIGIN) {
    const form = new FormData();
    for (const [k, v] of Object.entries(body)) form.set(k, v);
    const request = new Request(`${ORIGIN}/admin/api/accounts`, { method: 'POST', body: form, headers: origin ? { origin } : {} });
    const { out, audit } = await audited(() => (accountsApi as any)({ request, locals, url: new URL(request.url) }) as Promise<Response>);
    return { res: out, body: (await out.json()) as any, audit };
}

async function list(locals: any) {
    const request = new Request(`${ORIGIN}/admin/api/accounts`);
    const res: Response = await (listAccounts as any)({ request, locals, url: new URL(request.url) });
    return { res, body: (await res.json()) as any };
}

const invitePassword = (invite: string) => invite.match(/Temporary password: (\S+)/)![1];

async function changePassword(cookie: string, current: string, next: string, confirm = next) {
    const { locals } = await mw('/admin/api/password', cookie);
    const form = new FormData();
    form.set('current', current); form.set('next', next); form.set('confirm', confirm);
    const request = new Request(`${ORIGIN}/admin/api/password`, { method: 'POST', body: form, headers: { origin: ORIGIN, 'cf-connecting-ip': '198.51.100.4' } });
    const { out, audit } = await audited(() => (passwordApi as any)({ request, locals }) as Promise<Response>);
    return { res: out, location: out.headers.get('Location'), cookie: out.headers.get('Set-Cookie')?.match(/^gop_admin=([^;]*)/)?.[1] || null, audit };
}

/** add jack through the API and walk him through his first sign-in; his session cookie after */
async function onboardJack(owner: any) {
    const add = await act(owner, { action: 'add', user: 'jack', name: 'Jack' });
    const temp = invitePassword(add.body.invite);
    const first = await signIn('jack', temp);
    const changed = await changePassword(first.cookie!, temp, 'jacks own password');
    return { temp, cookie: changed.cookie! };
}

describe('helpers', () => {
    test('generated passwords: 20 characters from the unambiguous alphabet, never the same twice', () => {
        const a = generatePassword(), b = generatePassword();
        expect(a).not.toBe(b);
        expect(a).toHaveLength(GENERATED_LEN);
        expect(a).toMatch(/^[A-HJ-NP-Za-km-z2-9]+$/);
    });
    test('new password rules', () => {
        expect(newPasswordProblem('short', 'short', 'x')).toBe('short');
        expect(newPasswordProblem('a'.repeat(257), 'a'.repeat(257), 'x')).toBe('long');
        expect(newPasswordProblem('long enough one', 'long enough two', 'x')).toBe('mismatch');
        expect(newPasswordProblem('long enough one', 'long enough one', 'long enough one')).toBe('same');
        expect(newPasswordProblem('long enough one', 'long enough one', 'x')).toBeNull();
    });
    test('a KV row is only ever a reviewer, for its own key, with valid credentials', async () => {
        const row = { ...await entry('jack', 'Jack', 'reviewer', 'whatever password'), mustChange: false };
        expect(parseUiAccount(row, 'jack')).toMatchObject({ u: 'jack', role: 'reviewer', mustChange: false });
        expect(parseUiAccount({ ...row, role: 'owner' }, 'jack')).toBeNull();
        expect(parseUiAccount(row, 'other')).toBeNull();
        expect(parseUiAccount({ ...row, hash: 'nope' }, 'jack')).toBeNull();
        // anything but an explicit false makes them choose a password
        expect(parseUiAccount({ ...row, mustChange: undefined }, 'jack')!.mustChange).toBe(true);
    });
    test('the tab rows: each account gets its own actions, and text stays text', () => {
        const rows = accountRows([
            { u: 'saiem', name: 'Saiem', role: 'owner', source: 'secret' },
            { u: 'rev', name: '<b>Rev</b>', role: 'reviewer', source: 'secret' },
            { u: 'jack', name: 'Jack', role: 'reviewer', source: 'ui', mustChange: true, updated: '2026-12-11T05:00:00Z', updatedBy: 'saiem' },
        ], 'saiem');
        const by = Object.fromEntries(rows.map((r) => [r.user, r]));
        // the DOM builder sets textContent, so markup in a name is shown, never parsed
        expect(by.rev.cells[1]).toBe('<b>Rev</b>');
        expect(by.saiem.cells[0]).toBe('saiem (you)');
        expect(by.jack.state).toEqual({ cls: 'warn', label: 'first sign-in pending' });
        expect(by.jack.change).toBe('2026-12-11 05:00 by saiem');
        // the owner can't end their own sessions here; secret accounts can't be reset or removed here
        expect(by.saiem.actions).toEqual([]);
        expect(by.rev.actions.map((a) => a.action)).toEqual(['end-sessions']);
        expect(by.jack.actions.map((a) => a.action)).toEqual(['reset', 'set-email', 'end-sessions', 'remove']);
    });
});

describe('the owner adds a reviewer, who chooses a password at first sign-in', () => {
    test('add returns a one-time invite; the KV row holds only a hash; the audit names the change, never the password', async () => {
        const owner = await ownerLocals();
        const { res, body, audit } = await act(owner, { action: 'add', user: 'Jack', name: 'Jack' });
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(body.invite).toContain(`Sign in: ${ORIGIN}/admin/login`);
        expect(body.invite).toContain('Username: jack');
        const pw = invitePassword(body.invite);
        expect(pw).toHaveLength(GENERATED_LEN);
        const stored = h.kv.m.get(accountKey('jack')).v;
        expect(stored).not.toContain(pw);
        expect(JSON.parse(stored)).toMatchObject({ u: 'jack', role: 'reviewer', mustChange: true, createdBy: 'saiem' });
        expect(audit).toEqual([{ actor: 'saiem', action: 'admin-account', detail: 'added jack (reviewer)', ok: true }]);
        expect(JSON.stringify(audit)).not.toContain(pw);
        // the list never carries a salt or a hash
        const listed = (await list(owner)).body;
        expect(listed.accounts.map((a: any) => `${a.u}:${a.source}`)).toEqual(['saiem:secret', 'rev:secret', 'jack:ui']);
        expect(JSON.stringify(listed)).not.toMatch(/salt|hash/);
    });

    test('the invite password signs in to the password page only; everything else in /admin waits on it', async () => {
        const owner = await ownerLocals();
        const add = await act(owner, { action: 'add', user: 'jack', name: 'Jack' });
        const temp = invitePassword(add.body.invite);
        const first = await signIn('jack', temp);
        expect(first.location).toBe('/admin/password');
        expect(first.cookie).toMatch(/^v2\.jack\./);
        const page = await mw('/admin/password', first.cookie);
        expect(page.res.status).toBe(200);
        expect(page.locals.adminAuthed).toBe(false);
        expect(page.locals.adminPending).toMatchObject({ user: 'jack', source: 'ui' });
        expect((await mw('/admin', first.cookie)).res.headers.get('Location')).toBe('/admin/password');
        expect((await mw('/admin/api/purge-game', first.cookie)).res.status).toBe(403);
        // and no admin tools on a public page
        expect((await mw('/game/401856682', first.cookie)).locals.adminAuthed).toBe(false);
    });

    test('choosing a password: wrong current, mismatch and reuse are refused; success opens /admin on a fresh session', async () => {
        const owner = await ownerLocals();
        const temp = invitePassword((await act(owner, { action: 'add', user: 'jack', name: 'Jack' })).body.invite);
        const first = (await signIn('jack', temp)).cookie!;
        expect((await changePassword(first, 'not it at all', 'jacks own password')).location).toBe('/admin/password?s=wrong');
        expect((await changePassword(first, temp, 'jacks own password', 'something else!')).location).toBe('/admin/password?s=mismatch');
        expect((await changePassword(first, temp, 'too short')).location).toBe('/admin/password?s=short');
        expect((await changePassword(first, temp, temp)).location).toBe('/admin/password?s=same');
        const ok = await changePassword(first, temp, 'jacks own password');
        expect(ok.location).toBe('/admin');
        expect(ok.audit).toEqual([{ actor: 'jack', action: 'admin-account', detail: 'password changed', ok: true }]);
        const now = await mw('/admin', ok.cookie);
        expect(now.locals.adminAuthed).toBe(true);
        expect(now.locals.adminUser).toEqual({ user: 'jack', name: 'Jack', role: 'reviewer', source: 'ui' });
        // the pending cookie is gone, the temporary password no longer works, the new one does
        expect((await mw('/admin', first)).res.headers.get('Location')).toBe('/admin/login');
        expect((await signIn('jack', temp)).cookie).toBeNull();
        expect((await signIn('jack', 'jacks own password')).location).toBe('/admin');
    });

    test('a signed-in reviewer can change their own password later; the other devices are signed out', async () => {
        const owner = await ownerLocals();
        const { cookie } = await onboardJack(owner);
        const other = (await signIn('jack', 'jacks own password')).cookie!;
        const r = await changePassword(cookie, 'jacks own password', 'a newer password');
        expect(r.location).toBe('/admin/password?s=done');
        expect((await mw('/admin', r.cookie)).locals.adminAuthed).toBe(true);
        expect((await mw('/admin', other)).locals.adminAuthed).toBe(false);
    });

    test('the secret\'s accounts cannot use the password API', async () => {
        const { cookie } = await signIn('rev', REVIEWER_PW);
        const r = await changePassword(cookie!, REVIEWER_PW, 'some new password');
        expect(r.res.status).toBe(403);
    });

    test('wrong current passwords count against the sign-in throttle', async () => {
        const owner = await ownerLocals();
        const { cookie } = await onboardJack(owner);
        for (let i = 0; i < 10; i++) await changePassword(cookie, `wrong ${i} password`, 'a newer password');
        expect((await changePassword(cookie, 'jacks own password', 'a newer password')).location).toBe('/admin/password?s=locked');
    });
});

describe('reset, remove and end sessions', () => {
    test('reset: a new invite, the old password and every session stop working, first sign-in again', async () => {
        const owner = await ownerLocals();
        const { cookie } = await onboardJack(owner);
        const { body, audit } = await act(owner, { action: 'reset', user: 'jack' });
        expect(audit[0]).toMatchObject({ detail: 'reset password for jack', ok: true });
        expect(body.invite).toContain('was reset');
        expect((await mw('/admin', cookie)).locals.adminAuthed).toBe(false);
        expect((await signIn('jack', 'jacks own password')).cookie).toBeNull();
        expect((await signIn('jack', invitePassword(body.invite))).location).toBe('/admin/password');
    });

    test('remove: the row is gone, sessions end, sign-in fails', async () => {
        const owner = await ownerLocals();
        const { cookie } = await onboardJack(owner);
        const { audit } = await act(owner, { action: 'remove', user: 'jack' });
        expect(audit[0]).toMatchObject({ detail: 'removed jack', ok: true });
        expect(h.kv.m.has(accountKey('jack'))).toBe(false);
        expect((await mw('/admin', cookie)).locals.adminAuthed).toBe(false);
        expect((await signIn('jack', 'jacks own password')).cookie).toBeNull();
    });

    test('end sessions works on a secret reviewer, but not on yourself; reset/remove refuse secret accounts', async () => {
        const owner = await ownerLocals();
        const rev = (await signIn('rev', REVIEWER_PW)).cookie;
        expect((await act(owner, { action: 'end-sessions', user: 'rev' })).body.ok).toBe(true);
        expect((await mw('/admin', rev)).locals.adminAuthed).toBe(false);
        expect((await act(owner, { action: 'end-sessions', user: 'saiem' })).res.status).toBe(400);
        for (const action of ['reset', 'remove']) {
            const r = await act(owner, { action, user: 'rev' });
            expect(r.res.status).toBe(409);
            expect(r.audit[0]).toMatchObject({ actor: 'saiem', ok: false });
        }
    });
});

describe('who may manage accounts', () => {
    test('a reviewer (secret or UI), the service account and a cross-site post are refused', async () => {
        const owner = await ownerLocals();
        const { cookie: jack } = await onboardJack(owner);
        const rev = (await mw('/admin/api/accounts', (await signIn('rev', REVIEWER_PW)).cookie)).locals;
        const ui = (await mw('/admin/api/accounts', jack)).locals;
        const svc = { adminAuthed: true, adminActor: 'svc:gop', adminUser: { user: 'svc:gop', name: 'Service account', role: 'service' }, preview: true };
        for (const locals of [{ ...rev, preview: true }, { ...ui, preview: true }, svc]) {
            expect((await act(locals, { action: 'add', user: 'eve', name: 'Eve' })).res.status).toBe(403);
            expect((await list(locals)).res.status).toBe(403);
        }
        expect((await act(owner, { action: 'add', user: 'eve', name: 'Eve' }, 'https://evil.example')).res.status).toBe(403);
        expect(h.kv.m.has(accountKey('eve'))).toBe(false);
    });

    test('the tab and API are 404 while the flag is not enabled for the viewer', async () => {
        const owner = await ownerLocals();
        expect((await act({ ...owner, preview: false }, { action: 'add', user: 'eve', name: 'Eve' })).res.status).toBe(404);
        h.flag = 'off';
        expect((await list(owner)).res.status).toBe(404);
    });

    test('a name in the secret, a reserved name or a bad name cannot be added', async () => {
        const owner = await ownerLocals();
        expect((await act(owner, { action: 'add', user: 'rev', name: 'Shadow' })).res.status).toBe(409);
        expect((await act(owner, { action: 'add', user: 'saiem', name: 'Shadow' })).res.status).toBe(409);
        expect((await act(owner, { action: 'add', user: 'admin-cookie', name: 'X' })).res.status).toBe(400);
        expect((await act(owner, { action: 'add', user: 'no spaces', name: 'X' })).res.status).toBe(400);
        await act(owner, { action: 'add', user: 'jack', name: 'Jack' });
        expect((await act(owner, { action: 'add', user: 'jack', name: 'Jack again' })).res.status).toBe(409);
    });
});

describe('the secret stays in charge', () => {
    test('a KV row that shadows a secret name, or claims owner, never signs in', async () => {
        await h.kv.put(accountKey('rev'), JSON.stringify({ ...await entry('rev', 'Shadow', 'reviewer', 'shadow password!'), mustChange: false }));
        await h.kv.put(accountKey('mallory'), JSON.stringify({ ...await entry('mallory', 'Mallory', 'owner', 'mallory password'), mustChange: false }));
        expect((await signIn('rev', 'shadow password!')).cookie).toBeNull();
        expect((await signIn('rev', REVIEWER_PW)).cookie).not.toBeNull();
        expect((await signIn('mallory', 'mallory password')).cookie).toBeNull();
    });

    test("'off' ignores every KV row: sign-in and existing sessions", async () => {
        const owner = await ownerLocals();
        const { cookie } = await onboardJack(owner);
        h.flag = 'off';
        expect((await mw('/admin', cookie)).locals.adminAuthed).toBe(false);
        expect((await signIn('jack', 'jacks own password')).cookie).toBeNull();
        h.flag = 'preview';
        expect((await mw('/admin', cookie)).locals.adminAuthed).toBe(true);
    });

    test('KV down: UI accounts fail closed, and the owner gets "unavailable" until KV is back', async () => {
        const owner = await ownerLocals();
        await onboardJack(owner);
        h.kvDown = true;
        expect((await signIn('jack', 'jacks own password')).cookie).toBeNull();
        // the owner's password is still checked (the sign-in reaches its session version, which is down: unavailable)
        expect((await signIn('saiem', OWNER_PW)).location).toBe('/admin/login?err=unavailable');
        h.kvDown = false;
        expect((await signIn('saiem', OWNER_PW)).location).toBe('/admin');
    });

    test('an add while KV is down is refused and audited as a failure', async () => {
        const owner = await ownerLocals();
        h.kvDown = true;
        const r = await act(owner, { action: 'add', user: 'jack', name: 'Jack' });
        expect(r.res.status).toBe(503);
        expect(r.audit[0]).toMatchObject({ actor: 'saiem', action: 'admin-account', ok: false });
        expect(r.body.invite).toBeUndefined();
    });

    test('a sign-in that cannot read the account store says unavailable and counts no failure', async () => {
        const owner = await ownerLocals();
        await onboardJack(owner);
        const realGet = h.kv.get.bind(h.kv);
        h.kv.get = async (k: string, ...rest: unknown[]) => {
            if (k.startsWith('admin:account:')) throw new Error('kv down');
            return realGet(k, ...rest);
        };
        expect((await signIn('jack', 'a wrong password')).location).toBe('/admin/login?err=unavailable');
        expect([...h.kv.m.keys()].filter((k: string) => k.startsWith('admin:fail:'))).toEqual([]);
    });
});

describe('session versions and sign-out', () => {
    test('UI accounts keep their session version under their own key, apart from the secret\'s', async () => {
        const owner = await ownerLocals();
        await onboardJack(owner);
        expect(h.kv.m.has('admin:sessver-ui:jack')).toBe(true);
        expect(h.kv.m.has('admin:sessver:jack')).toBe(false);
        // ending a secret account's sessions never touches a same-named UI key, and vice versa
        await act(owner, { action: 'end-sessions', user: 'rev' });
        expect(h.kv.m.has('admin:sessver:rev')).toBe(true);
        expect(h.kv.m.has('admin:sessver-ui:rev')).toBe(false);
    });

    test('a KV row the secret shadows is listed as shadowed and can be removed, not reset', async () => {
        await h.kv.put(accountKey('rev'), JSON.stringify({ ...await entry('rev', 'Shadow', 'reviewer', 'shadow password!'), mustChange: false }));
        const owner = await ownerLocals();
        const listed = (await list(owner)).body.accounts.filter((a: any) => a.u === 'rev');
        expect(listed.map((a: any) => [a.source, a.shadowed ?? false])).toEqual([['secret', false], ['ui', true]]);
        expect((await act(owner, { action: 'reset', user: 'rev' })).res.status).toBe(409);
        const r = await act(owner, { action: 'remove', user: 'rev' });
        expect(r.res.status).toBe(200);
        expect(h.kv.m.has(accountKey('rev'))).toBe(false);
        // the secret's rev is untouched
        expect((await signIn('rev', REVIEWER_PW)).location).toBe('/admin');
    });

    test('signing out of a pending session ends the other temporary-password sessions too', async () => {
        const owner = await ownerLocals();
        const temp = invitePassword((await act(owner, { action: 'add', user: 'jack', name: 'Jack' })).body.invite);
        const a = (await signIn('jack', temp)).cookie!;
        const b = (await signIn('jack', temp)).cookie!;
        expect((await mw('/admin/password', b)).locals.adminPending).toMatchObject({ user: 'jack' });
        const { locals } = await mw('/admin/api/logout', a);
        const request = new Request(`${ORIGIN}/admin/api/logout`, { method: 'POST', headers: { origin: ORIGIN, cookie: `${ADMIN_COOKIE}=${a}` } });
        const { out, audit } = await audited(() => (logoutApi as any)({ request, locals }) as Promise<Response>);
        expect(out.headers.get('Location')).toBe('/admin/login');
        expect(audit).toEqual([{ actor: 'jack', action: 'admin-logout', detail: 'all sessions ended', ok: true }]);
        expect((await mw('/admin/password', b)).locals.adminPending).toBeUndefined();
    });
});

// M2 (ACC-2026-0141, owner 2026-12-12): a reviewer address on each UI account, invites that expire after 14 days, and a
// KV copy of every account change for the tab's "Account changes" list.
const DAY = 86_400_000;
const logKeys = () => [...h.kv.m.keys()].filter((k: string) => k.startsWith(ACCOUNT_LOG_PREFIX));
const logMeta = () => logKeys().map((k: string) => h.kv.m.get(k).meta);

describe('reviewer email on a UI account', () => {
    test('add takes an optional address, lowercased; a bad one is refused; the audit never carries it', async () => {
        const owner = await ownerLocals();
        expect((await act(owner, { action: 'add', user: 'eve', name: 'Eve', email: 'not an address' })).res.status).toBe(400);
        expect(h.kv.m.has(accountKey('eve'))).toBe(false);
        const { body, audit } = await act(owner, { action: 'add', user: 'jack', name: 'Jack', email: ' Jack@Example.com ' });
        expect(body.ok).toBe(true);
        // its own key, never the row
        expect(h.kv.m.get(emailKey('jack')).v).toBe('jack@example.com');
        expect(h.kv.m.get(accountKey('jack')).v).not.toContain('example.com');
        expect(audit[0].detail).toBe('added jack (reviewer), with an email');
        expect(JSON.stringify(audit)).not.toContain('example.com');
        expect(JSON.stringify(logMeta())).not.toContain('example.com');
        const listed = (await list(owner)).body.accounts.find((a: any) => a.u === 'jack');
        expect(listed.email).toBe('jack@example.com');
        // no address: none kept, and one an earlier account by that name left is cleared
        await h.kv.put(emailKey('akshay'), 'stale@example.com');
        await act(owner, { action: 'add', user: 'akshay', name: 'Akshay' });
        expect(h.kv.m.has(emailKey('akshay'))).toBe(false);
        // remove takes the address with the account
        await act(owner, { action: 'remove', user: 'jack' });
        expect(h.kv.m.has(emailKey('jack'))).toBe(false);
    });

    test('set-email sets and clears it without touching the row, so it can never undo a password or extend an invite', async () => {
        const owner = await ownerLocals();
        await onboardJack(owner);
        const row = h.kv.m.get(accountKey('jack')).v;
        const set = await act(owner, { action: 'set-email', user: 'jack', email: 'Jack@Example.com' });
        expect(set.body.ok).toBe(true);
        expect(set.audit[0].detail).toBe('set email for jack');
        expect(h.kv.m.get(emailKey('jack')).v).toBe('jack@example.com');
        expect(h.kv.m.get(accountKey('jack')).v).toBe(row);
        expect((await list(owner)).body.accounts.find((a: any) => a.u === 'jack').email).toBe('jack@example.com');
        expect((await signIn('jack', 'jacks own password')).location).toBe('/admin');
        expect((await act(owner, { action: 'set-email', user: 'jack', email: 'nope' })).res.status).toBe(400);
        const cleared = await act(owner, { action: 'set-email', user: 'jack', email: '' });
        expect(cleared.audit[0].detail).toBe('cleared email for jack');
        expect(h.kv.m.has(emailKey('jack'))).toBe(false);
        expect(h.kv.m.get(accountKey('jack')).v).toBe(row);
        expect((await act(owner, { action: 'set-email', user: 'rev', email: 'rev@example.com' })).res.status).toBe(409);
        expect((await act(owner, { action: 'set-email', user: 'ghost', email: 'g@example.com' })).res.status).toBe(404);
    });

    test('a reviewer cannot set an address, theirs or anyone\'s', async () => {
        const owner = await ownerLocals();
        const { cookie } = await onboardJack(owner);
        const jack = { ...(await mw('/admin/api/accounts', cookie)).locals, preview: true };
        expect((await act(jack, { action: 'set-email', user: 'jack', email: 'jack@example.com' })).res.status).toBe(403);
    });
});

describe('invites expire after 14 days', () => {
    test(`a temporary password past ${INVITE_TTL_DAYS} days is refused as expired, counts no failure; a reset opens it again`, async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const t0 = Date.parse('2026-12-01T00:00:00Z');
        vi.setSystemTime(t0);
        const owner = await ownerLocals();
        const temp = invitePassword((await act(owner, { action: 'add', user: 'jack', name: 'Jack' })).body.invite);
        // the last day still works
        vi.setSystemTime(t0 + INVITE_TTL_DAYS * DAY - 60_000);
        expect((await signIn('jack', temp)).location).toBe('/admin/password');
        vi.setSystemTime(t0 + INVITE_TTL_DAYS * DAY + 60_000);
        const { out: res, audit } = await audited(async () => {
            const form = new FormData(); form.set('username', 'jack'); form.set('password', temp);
            const request = new Request(`${ORIGIN}/admin/api/login`, { method: 'POST', body: form, headers: { 'cf-connecting-ip': '203.0.113.9' } });
            return (login as any)({ request, locals: {} }) as Promise<Response>;
        });
        expect(res.headers.get('Location')).toBe('/admin/login?err=expired');
        expect(res.headers.get('Set-Cookie')).toBeNull();
        expect(audit).toEqual([{ actor: 'jack', action: 'admin-login', detail: 'invite expired', ok: false }]);
        expect([...h.kv.m.keys()].filter((k: string) => k.startsWith('admin:fail:'))).toEqual([]);
        // a wrong password is still just a failure, so an expired account says nothing to a guesser
        expect((await signIn('jack', 'a wrong password')).location).toBe('/admin/login?err=1');
        const owner2 = await ownerLocals();
        expect((await list(owner2)).body.accounts.find((a: any) => a.u === 'jack').expired).toBe(true);
        const fresh = invitePassword((await act(owner2, { action: 'reset', user: 'jack' })).body.invite);
        expect((await signIn('jack', fresh)).location).toBe('/admin/password');
        expect((await list(owner2)).body.accounts.find((a: any) => a.u === 'jack').expired).toBeUndefined();
    });

    test('a pending session from before the expiry stops working after it; a chosen password never expires', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const t0 = Date.parse('2026-12-01T00:00:00Z');
        vi.setSystemTime(t0);
        const owner = await ownerLocals();
        const temp = invitePassword((await act(owner, { action: 'add', user: 'jack', name: 'Jack' })).body.invite);
        vi.setSystemTime(t0 + INVITE_TTL_DAYS * DAY - 3_600_000);
        const pending = (await signIn('jack', temp)).cookie!;
        expect((await mw('/admin/password', pending)).locals.adminPending).toMatchObject({ user: 'jack' });
        vi.setSystemTime(t0 + INVITE_TTL_DAYS * DAY + 3_600_000);
        const after = await mw('/admin/password', pending);
        expect(after.locals.adminPending).toBeUndefined();
        expect(after.res.headers.get('Location')).toBe('/admin/login');
        // akshay chose his password on day 1: a year later he still signs in
        vi.setSystemTime(t0);
        const owner2 = await ownerLocals();
        const t2 = invitePassword((await act(owner2, { action: 'add', user: 'akshay', name: 'Akshay' })).body.invite);
        await changePassword((await signIn('akshay', t2)).cookie!, t2, 'akshays own password');
        vi.setSystemTime(t0 + 365 * DAY);
        expect((await signIn('akshay', 'akshays own password')).location).toBe('/admin');
    });

    test('inviteExpired: only pending rows; `updated` stands in on an older row; an unreadable stamp is expired', () => {
        const now = Date.parse('2026-12-20T00:00:00Z');
        expect(inviteExpired({ mustChange: false, invited: '', updated: '' }, now)).toBe(false);
        expect(inviteExpired({ mustChange: true, invited: '2026-12-10T00:00:00Z', updated: '2026-11-01T00:00:00Z' }, now)).toBe(false);
        expect(inviteExpired({ mustChange: true, invited: '', updated: '2026-12-10T00:00:00Z' }, now)).toBe(false);
        expect(inviteExpired({ mustChange: true, invited: '', updated: '2026-12-01T00:00:00Z' }, now)).toBe(true);
        expect(inviteExpired({ mustChange: true, invited: '', updated: '' }, now)).toBe(true);
        // a row written before this field parses with invited ''
        expect(parseUiAccount({ u: 'x1', name: 'X', role: 'reviewer', salt: btoa('a'.repeat(16)), hash: btoa('b'.repeat(32)), iter: 100_000 }, 'x1')?.invited).toBe('');
    });
});

describe('the account-change log in KV', () => {
    test('each change that lands is kept, newest first, with no secret in it; refusals are not', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        let t = Date.parse('2026-12-01T00:00:00Z');
        const tick = () => vi.setSystemTime((t += 60_000));
        tick();
        const owner = await ownerLocals();
        tick(); const add = await act(owner, { action: 'add', user: 'jack', name: 'Jack', email: 'jack@example.com' });
        const temp = invitePassword(add.body.invite);
        tick(); await act(owner, { action: 'add', user: 'rev', name: 'Refused' });  // 409: not logged
        tick(); await changePassword((await signIn('jack', temp)).cookie!, temp, 'jacks own password');
        tick(); await act(owner, { action: 'set-email', user: 'jack', email: 'j2@example.com' });
        tick(); const reset = await act(owner, { action: 'reset', user: 'jack' });
        tick(); await act(owner, { action: 'end-sessions', user: 'rev' });
        tick(); await act(owner, { action: 'remove', user: 'jack' });
        const { log } = (await list(owner)).body;
        expect(log.map((e: any) => `${e.actor}: ${e.detail}`)).toEqual([
            'saiem: removed jack', 'saiem: ended sessions for rev', 'saiem: reset password for jack', 'saiem: set email for jack',
            'jack: password changed', 'saiem: added jack (reviewer), with an email',
        ]);
        expect(log[0].ts).toBe(new Date(t).toISOString());
        const all = JSON.stringify(logMeta());
        for (const secret of [temp, invitePassword(reset.body.invite), 'jacks own password', 'example.com']) expect(all).not.toContain(secret);
        // kept 400 days, then gone
        vi.setSystemTime(t + ACCOUNT_LOG_TTL_S * 1000 + 1);
        expect((await list(owner)).body.log).toEqual([]);
    });

    test('keys sort newest first; the list shows the latest 50', async () => {
        expect(accountLogKey(2_000, 'a') < accountLogKey(1_000, 'a')).toBe(true);
        expect(accountLogKey(Date.parse('2100-01-01'), 'a')).toMatch(/^admin:account-log:\d{16}:a$/);
        const owner = await ownerLocals();
        for (let i = 0; i < 55; i++) await h.kv.put(accountLogKey(1_000 + i, `r${i}`), '', { metadata: { ts: `t${i}`, actor: 'saiem', detail: `change ${i}` } });
        const { log } = (await list(owner)).body;
        expect(log).toHaveLength(50);
        expect(log[0].detail).toBe('change 54');
    });

    test('a log write that fails: the change still lands and its audit row says so', async () => {
        const owner = await ownerLocals();
        const realPut = h.kv.put.bind(h.kv);
        h.kv.put = async (k: string, ...rest: unknown[]) => {
            if (k.startsWith(ACCOUNT_LOG_PREFIX)) throw new Error('kv write failed');
            return (realPut as any)(k, ...rest);
        };
        const { body, audit } = await act(owner, { action: 'add', user: 'jack', name: 'Jack' });
        expect(body.ok).toBe(true);
        expect(h.kv.m.has(accountKey('jack'))).toBe(true);
        expect(audit[0]).toMatchObject({ detail: 'added jack (reviewer); account log not written', ok: true });
    });

    test('a remove whose address delete fails still removes the account, and the audit says the address stayed', async () => {
        const owner = await ownerLocals();
        await act(owner, { action: 'add', user: 'jack', name: 'Jack', email: 'jack@example.com' });
        const realDelete = h.kv.delete.bind(h.kv);
        h.kv.delete = async (k: string) => { if (k === emailKey('jack')) throw new Error('kv write failed'); return realDelete(k); };
        const { body, audit } = await act(owner, { action: 'remove', user: 'jack' });
        expect(body.ok).toBe(true);
        expect(h.kv.m.has(accountKey('jack'))).toBe(false);
        expect(audit[0]).toMatchObject({ detail: 'removed jack; address not cleared', ok: true });
        // the address left behind lists nothing: the account row is gone
        expect((await list(owner)).body.accounts.map((a: any) => a.u)).toEqual(['saiem', 'rev']);
    });

    test('the tab rows: an address or the secret\'s source, expiry, the set-email action; log rows are plain text', () => {
        const rows = accountRows([
            { u: 'saiem', name: 'Saiem', role: 'owner', source: 'secret' },
            { u: 'jack', name: 'Jack', role: 'reviewer', source: 'ui', email: 'jack@example.com', mustChange: false },
            { u: 'eve', name: 'Eve', role: 'reviewer', source: 'ui', mustChange: true, expired: true },
        ], 'saiem');
        expect(rows.map((r) => r.cells[4])).toEqual(['FLAG_REVIEW_EMAILS', 'jack@example.com', 'none: no flag-ready emails']);
        expect(rows[2].state).toEqual({ cls: 'crit', label: 'invite expired: reset it' });
        expect(rows[1].actions.map((a) => a.action)).toEqual(['reset', 'set-email', 'end-sessions', 'remove']);
        expect(rows[0].actions.map((a) => a.action)).toEqual([]);
        expect(logRows([{ ts: '2026-12-12T09:30:00.000Z', actor: 'saiem', detail: 'added jack (reviewer)' }]))
            .toEqual([['2026-12-12 09:30', 'saiem', 'added jack (reviewer)']]);
    });
});
