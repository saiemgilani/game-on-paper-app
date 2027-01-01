import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { accessHandoff } from '../src/admin/accessHandoff';
import { memKV } from './helpers/memKV';

// Named admin accounts (ACC-2026-0134, P1): PBKDF2 sign-in, the v2 cookie, sign-out
// revocation through KV, the login throttle, the migration fallback to the shared login,
// and the service account that the purge workflow signs in as.
const h = vi.hoisted(() => ({ secrets: {} as Record<string, string | undefined>, kv: null as any, kvDown: false, rate: undefined as any, basicRate: undefined as any }));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => h.secrets[k] }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', () => {
    const miss = { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} };
    const down = { get: async () => { throw new Error('kv down'); }, put: async () => { throw new Error('kv down'); }, list: async () => { throw new Error('kv down'); } };
    return {
        env: new Proxy({}, { get: (_, k) => (k === 'GOP_ADMIN' ? (h.kvDown ? down : h.kv) : k === 'ADMIN_LOGIN_RATE' ? h.rate : k === 'ADMIN_BASIC_RATE' ? h.basicRate : (typeof k === 'string' && k.endsWith('_CACHE') ? miss : undefined)) }),
        cache: {},
    };
});

import { onRequest } from '../src/middleware';
import { POST as login } from '../src/pages/admin/api/login';
import { POST as logout } from '../src/pages/admin/api/logout';
import { GET as purgeGame } from '../src/pages/admin/api/purge-game';
import {
    ADMIN_COOKIE, mintAdminCookie, mintAdminSession, parseAdminAccounts, pbkdf2, verifyAdminSession,
} from '../src/utils/adminSession';
import { mintPreviewCookie, mintPreviewLink, verifyPreviewCookie, verifyPreviewLink } from '../src/utils/preview';
import { LOGIN_LIMIT } from '../src/utils/adminAuth';
import { createCollector, gopStorage } from '../src/utils/telemetry';

const SESSION_SECRET = 'x'.repeat(40);
const OWNER_PW = 'correct horse battery';
const REVIEWER_PW = 'another long password';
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
    h.rate = undefined;
    h.basicRate = undefined;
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
    const request = new Request('https://gameonpaper.com/admin/api/login', { method: 'POST', body: form, headers: { 'cf-connecting-ip': ip } });
    const { out, audit } = await audited(() => (login as any)({ request, locals: {} }) as Promise<Response>);
    const setCookie = out.headers.get('Set-Cookie') ?? '';
    return { res: out, location: out.headers.get('Location'), setCookie, cookie: setCookie.match(/^gop_admin=([^;]*)/)?.[1] ?? null, audit };
}

async function mw(path: string, headers: Record<string, string> = {}, next?: (ctx: any) => Promise<Response>) {
    const locals: Record<string, any> = {};
    const cacheSet = vi.fn();
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { headers }),
        url: new URL(`https://gameonpaper.com${path}`),
        locals,
        cache: { set: cacheSet, invalidate: vi.fn(async () => {}) },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    const res: Response = await (onRequest as any)(ctx, async () => (next ? next(ctx) : new Response('ok')));
    return { locals, res, cacheSet, ctx };
}

describe('scripts/admin-account.mjs', () => {
    test('its entry signs in, and it refuses a short password', async () => {
        const { execFileSync, spawnSync } = await import('node:child_process');
        const { fileURLToPath } = await import('node:url');
        const script = fileURLToPath(new URL('../scripts/admin-account.mjs', import.meta.url));
        const out = execFileSync(process.execPath, [script, 'saiem', 'Saiem', 'owner'], { input: 'a fresh long password\n', encoding: 'utf8' });
        const made = JSON.parse(out);
        expect(made).toMatchObject({ u: 'saiem', name: 'Saiem', role: 'owner', iter: 100_000 });
        expect(out).not.toContain('a fresh long password');
        h.secrets.ADMIN_ACCOUNTS = JSON.stringify([made]);
        expect((await signIn('saiem', 'a fresh long password')).location).toBe('/admin');
        expect((await signIn('saiem', OWNER_PW)).location).toBe('/admin/login?err=1');
        const short = spawnSync(process.execPath, [script, 'saiem', 'Saiem', 'owner'], { input: 'too short\n', encoding: 'utf8' });
        expect(short.status).toBe(2);
        expect(short.stdout).toBe('');
        // a name the Worker reserves would make it reject the whole secret
        const reserved = spawnSync(process.execPath, [script, 'admin-cookie', 'X', 'reviewer'], { input: 'a fresh long password\n', encoding: 'utf8' });
        expect(reserved.status).toBe(2);
        expect(reserved.stdout).toBe('');
    });

    test.skipIf(process.platform === 'win32')('--file writes an owner-only file, whatever the umask', async () => {
        const { execFileSync } = await import('node:child_process');
        const { fileURLToPath } = await import('node:url');
        const { mkdtempSync, statSync, writeFileSync, rmSync } = await import('node:fs');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const script = fileURLToPath(new URL('../scripts/admin-account.mjs', import.meta.url));
        const dir = mkdtempSync(join(tmpdir(), 'admin-acct-'));
        try {
            const fresh = join(dir, 'new.json');
            const loose = join(dir, 'old.json');
            writeFileSync(loose, '[]\n', { mode: 0o644 });
            const old = process.umask(0o022);
            try {
                for (const f of [fresh, loose]) {
                    execFileSync(process.execPath, [script, 'saiem', 'Saiem', 'owner', '--file', f], { input: 'a fresh long password\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] });
                    expect(statSync(f).mode & 0o777, f).toBe(0o600);
                }
            } finally { process.umask(old); }
        } finally { rmSync(dir, { recursive: true, force: true }); }
    });
});

describe('ADMIN_ACCOUNTS parsing', () => {
    test('a valid list parses; a bad one names the entry and field, never a value', async () => {
        expect(parseAdminAccounts(ACCOUNTS)).toMatchObject({ accounts: [{ u: 'saiem', role: 'owner' }, { u: 'rev', role: 'reviewer' }] });
        expect(parseAdminAccounts(undefined)).toBeNull();
        expect(parseAdminAccounts('{nope')).toEqual({ error: 'not valid JSON' });
        const [o, r] = JSON.parse(ACCOUNTS);
        expect(parseAdminAccounts(JSON.stringify([o, { ...r, role: 'owner' }]))).toEqual({ error: 'exactly one owner is required (found 2)' });
        expect(parseAdminAccounts(JSON.stringify([o, { ...r, role: 'admin' }]))).toEqual({ error: 'entry 2: role must be owner or reviewer' });
        expect(parseAdminAccounts(JSON.stringify([o, { ...r, u: 'Rev!' }]))).toEqual({ error: 'entry 2: u must match [a-z0-9-]{2,24}' });
        expect(parseAdminAccounts(JSON.stringify([o, { ...r, salt: 'c2hvcnQ=' }]))).toEqual({ error: 'entry 2: salt must be 16 bytes of base64' });
        expect(parseAdminAccounts(JSON.stringify([o, { ...r, iter: 200_000 }]))).toMatchObject({ error: expect.stringContaining('iter') });
        expect(parseAdminAccounts(JSON.stringify([o, { ...o }]))).toEqual({ error: 'entry 2: duplicate user saiem' });
        // the pre-accounts audit actor is reserved, so the Audit tab never mistakes a named account for the shared login
        expect(parseAdminAccounts(JSON.stringify([o, { ...r, u: 'admin-cookie' }]))).toEqual({ error: 'entry 2: u admin-cookie is reserved' });
    });

    test('an unpadded or spaced salt and hash are accepted in canonical form, so the right password still signs in', async () => {
        const [o, r] = JSON.parse(ACCOUNTS);
        const odd = (s: string) => s.replace(/=+$/, '').replace(/(.{8})/g, '$1 ').trim();
        expect(odd(o.hash)).not.toBe(o.hash);
        h.secrets.ADMIN_ACCOUNTS = JSON.stringify([{ ...o, salt: odd(o.salt), hash: odd(o.hash) }, r]);
        expect(parseAdminAccounts(h.secrets.ADMIN_ACCOUNTS)).toMatchObject({ accounts: [{ salt: o.salt, hash: o.hash }, {}] });
        expect((await signIn('saiem', OWNER_PW)).location).toBe('/admin');
    });
});

describe('sign-in with a named account', () => {
    test('success sets a v2 cookie for that user (HttpOnly, Secure, SameSite=Lax, 12 h) and audits the name', async () => {
        const r = await signIn('Saiem ', OWNER_PW);  // case and spaces are forgiven
        expect(r.res.status).toBe(303);
        expect(r.location).toBe('/admin');
        expect(r.setCookie).toMatch(/; Path=\/; Max-Age=43200; HttpOnly; Secure; SameSite=Lax$/);
        expect(r.cookie).toMatch(/^v2\.saiem\.0\.\d+\.[0-9a-f]{64}$/);
        expect(await verifyAdminSession(r.cookie, SESSION_SECRET)).toEqual({ user: 'saiem', ver: 0 });
        expect(r.audit).toEqual([{ actor: 'saiem', action: 'admin-login', detail: 'signed in', ok: true }]);
    });

    test('a wrong password, an unknown user and the old shared pair all fail the same way', async () => {
        for (const [u, p] of [['saiem', 'wrong password!!'], ['nobody', OWNER_PW], ['gop', 'shared-pass'], ['saiem', '']]) {
            const r = await signIn(u, p);
            expect(r.location, u).toBe('/admin/login?err=1');
            expect(r.setCookie, u).toBe('');
        }
    });

    test('a failed attempt is audited without echoing what was typed as the username', async () => {
        const typo = await signIn('correct horse battery', 'x');  // a password typed into the username field
        expect(typo.audit).toEqual([{ actor: '(unknown user)', action: 'admin-login', detail: 'bad credentials', ok: false }]);
        expect((await signIn('rev', 'nope nope nope')).audit[0]).toMatchObject({ actor: 'rev', ok: false });
    });

    test('an over-long password is refused without being hashed into a match', async () => {
        expect((await signIn('saiem', OWNER_PW + 'x'.repeat(300))).location).toBe('/admin/login?err=1');
    });

    test('when KV cannot say the session version, sign-in stops instead of minting a cookie it would refuse', async () => {
        h.kvDown = true;
        const r = await signIn('saiem', OWNER_PW);
        expect(r.location).toBe('/admin/login?err=unavailable');
        expect(r.setCookie).toBe('');
    });
});

// A real quarter-hour boundary can split a single test's attempts across two windows.
// Only Date is fixed. The expiry tests advance it, and afterEach restores it.
function startThrottleWindow() {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-03T12:00:00Z'));
}

describe('login throttle', () => {
    beforeEach(startThrottleWindow);
    test('10 failures from one IP lock that IP for the window, even for the right password', async () => {
        for (let i = 0; i < LOGIN_LIMIT.ipFailures; i++) await signIn(`guess-${i}`, 'wrong password!!', '198.51.100.1');
        const locked = await signIn('saiem', OWNER_PW, '198.51.100.1');
        expect(locked.location).toBe('/admin/login?err=locked');
        expect(locked.setCookie).toBe('');
        expect(locked.audit[0]).toMatchObject({ actor: 'saiem', detail: 'throttled', ok: false });
        // another IP is unaffected
        expect((await signIn('saiem', OWNER_PW, '198.51.100.2')).location).toBe('/admin');
    });

    test('50 failures against one username lock it across IPs (rotating addresses does not help)', async () => {
        for (let i = 0; i < LOGIN_LIMIT.userFailures; i++) await signIn('saiem', 'wrong password!!', `192.0.2.${i}`);
        expect((await signIn('saiem', OWNER_PW, '192.0.2.200')).location).toBe('/admin/login?err=locked');
        expect((await signIn('rev', REVIEWER_PW, '192.0.2.200')).location).toBe('/admin');
    });

    test('the lock ends with its 15-minute window', async () => {
        for (let i = 0; i < LOGIN_LIMIT.ipFailures; i++) await signIn('saiem', 'wrong password!!');
        expect((await signIn('saiem', OWNER_PW)).location).toBe('/admin/login?err=locked');
        vi.setSystemTime(new Date('2026-12-03T12:15:00Z'));
        expect((await signIn('saiem', OWNER_PW)).location).toBe('/admin');
    });

    test('the throttle fails open on a KV error: the password check still decides', async () => {
        h.kv = { ...memKV(), list: async () => { throw new Error('kv down'); }, put: async () => { throw new Error('kv down'); } };
        h.rate = { limit: async () => { throw new Error('rate limiter down'); } };
        expect((await signIn('saiem', OWNER_PW)).location).toBe('/admin');
        expect((await signIn('saiem', 'wrong password!!')).location).toBe('/admin/login?err=1');
    });
});

describe('login throttle: bursts, key names and basic auth', () => {
    beforeEach(startThrottleWindow);
    test('the per-minute rate limiter refuses an attempt before the password is checked', async () => {
        const seen: string[] = [];
        h.rate = { limit: async ({ key }: { key: string }) => { seen.push(key); return { success: false }; } };
        const r = await signIn('saiem', OWNER_PW, '198.51.100.9');
        // a burst clears in a minute, so it says so instead of "15 minutes"
        expect(r.location).toBe('/admin/login?err=busy');
        expect(seen).toEqual(['admin-login:198.51.100.9']);
    });

    test('parallel failures are each counted (one key per failure, nothing to overwrite)', async () => {
        await Promise.all(Array.from({ length: LOGIN_LIMIT.ipFailures }, () => signIn('saiem', 'wrong password!!', '198.51.100.3')));
        expect((await signIn('saiem', OWNER_PW, '198.51.100.3')).location).toBe('/admin/login?err=locked');
    });

    test('text typed into the username field never becomes a KV key name', async () => {
        await signIn('correct-horse-battery', 'x');
        const keys = [...h.kv.m.keys()].join(' ');
        expect(keys).toMatch(/admin:fail:u:[0-9a-f]{16}:/);
        expect(keys).not.toContain('correct-horse-battery');
    });

    test('basic-auth guesses share the per-IP lock, then even the right pair gets 429', async () => {
        const ip = { 'cf-connecting-ip': '198.51.100.4' };
        for (let i = 0; i < LOGIN_LIMIT.ipFailures; i++) {
            expect((await mw('/admin/api/purge-game', { ...ip, authorization: 'Basic ' + btoa(`gop:guess-${i}`) })).res.status).toBe(401);
        }
        const locked = await mw('/admin/api/purge-game', { ...ip, authorization: 'Basic ' + btoa('gop:shared-pass') });
        expect(locked.res.status).toBe(429);
        expect(locked.res.headers.get('Retry-After')).toBe('900');
        expect(locked.locals.adminAuthed).toBeUndefined();
        // the purge workflow's own address is untouched
        expect((await mw('/admin', { 'cf-connecting-ip': '203.0.113.50', authorization: 'Basic ' + btoa('gop:shared-pass') })).locals.adminAuthed).toBe(true);
    });

    test("the service account's own requests never spend the form's per-minute budget", async () => {
        let calls = 0;
        const keys: string[] = [];
        h.rate = { limit: async () => { calls++; return { success: false }; } };  // the form's budget, already spent
        h.basicRate = { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: true }; } };
        const basic = { 'cf-connecting-ip': '203.0.113.52', authorization: 'Basic ' + btoa('gop:shared-pass') };
        for (let i = 0; i < 15; i++) expect((await mw('/admin/api/purge-game', basic)).locals.adminAuthed).toBe(true);
        expect(calls).toBe(0);
        expect(keys).toEqual(Array(15).fill('admin-basic:203.0.113.52'));
    });

    test('a signed-in browser that also sends basic credentials is never limited or audited for them', async () => {
        const { cookie } = await signIn('saiem', OWNER_PW);
        let calls = 0;
        h.basicRate = { limit: async () => { calls++; return { success: false }; } };
        const sent: any[] = [];
        Object.assign(h.secrets, { GOP_INGEST_KEY: 'ingest-key', PYTHON_HTTP_URL: 'http://127.0.0.1:9' });
        const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u: any, init: any) => {
            sent.push(...JSON.parse(init.body).events);
            return new Response('ok');
        });
        try {
            for (const pair of ['gop:shared-pass', 'gop:wrong']) {
                const r = await mw('/admin/api/purge-game', { 'cf-connecting-ip': '198.51.100.23', cookie: `${ADMIN_COOKIE}=${cookie}`, authorization: 'Basic ' + btoa(pair) });
                expect(r.res.status).toBe(200);
                expect(r.locals.adminUser).toMatchObject({ user: 'saiem' });
            }
            expect(calls).toBe(0);
            expect(sent.filter((e) => e.table === 'admin_audit')).toEqual([]);
            expect([...h.kv.m.keys()].some((k: string) => k.startsWith('admin:fail:'))).toBe(false);
        } finally {
            spy.mockRestore();
        }
    });

    test('a parallel burst of basic-auth guesses is capped by its own limiter, not raced past it', async () => {
        // a limiter counted atomically, as the Workers binding is: 10 per period per key (wrangler.jsonc)
        let n = 0;
        h.basicRate = { limit: async () => ({ success: ++n <= 10 }) };
        const ip = { 'cf-connecting-ip': '198.51.100.20' };
        const out = await Promise.all(Array.from({ length: 100 }, (_, i) =>
            mw('/admin/api/purge-game', { ...ip, authorization: 'Basic ' + btoa(`gop:burst-${i}`) })));
        const statuses = out.map((r) => r.res.status);
        expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(10);
        expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(90);
        expect(statuses.every((s) => s === 401 || s === 429)).toBe(true);
        // a burst refusal clears with the limiter's period, not the 15-minute window
        expect(out.find((r) => r.res.status === 429)!.res.headers.get('Retry-After')).toBe('60');
    });

    test('an IP over both the burst limit and a full window is told the window, not the shorter wait', async () => {
        h.rate = { limit: async () => ({ success: false }) };
        h.basicRate = { limit: async () => ({ success: false }) };
        const ip = '198.51.100.24';
        const [b] = await (await import('../src/utils/adminAuth')).failBuckets(ip);
        for (let i = 0; i < LOGIN_LIMIT.ipFailures; i++) await h.kv.put(`${b.prefix}${i}`, '1');
        expect((await signIn('saiem', OWNER_PW, ip)).location).toBe('/admin/login?err=locked');
        const r = await mw('/admin/api/purge-game', { 'cf-connecting-ip': ip, authorization: 'Basic ' + btoa('gop:shared-pass') });
        expect(r.res.status).toBe(429);
        expect(r.res.headers.get('Retry-After')).toBe('900');
    });

    test('a locked-out IP writes one throttled audit row per window and surface, however often it retries', async () => {
        h.basicRate = { limit: async () => ({ success: false }) };
        h.rate = { limit: async () => ({ success: false }) };
        Object.assign(h.secrets, { GOP_INGEST_KEY: 'ingest-key', PYTHON_HTTP_URL: 'http://127.0.0.1:9' });
        const sent: any[] = [];
        const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u: any, init: any) => {
            sent.push(...JSON.parse(init.body).events);
            return new Response('ok');
        });
        try {
            const ip = '198.51.100.21';
            for (let i = 0; i < 5; i++) {
                expect((await mw('/admin/api/purge-game', { 'cf-connecting-ip': ip, authorization: 'Basic ' + btoa(`gop:x-${i}`) })).res.status).toBe(429);
            }
            const basicRows = sent.filter((e) => e.table === 'admin_audit').map((e) => e.row);
            expect(basicRows).toEqual([{ actor: '(unknown user)', action: 'admin-login', detail: 'basic auth: throttled', ok: false }]);
            // the form, from the same address, still gets its own row, and a made-up name first
            // doesn't hide the attempts on a real account
            let formRows: any[] = [];
            for (const name of ['nobody', 'someone-else', 'saiem', 'saiem', 'saiem']) {
                const r = await signIn(name, 'wrong password!!', ip);
                expect(r.location).toBe('/admin/login?err=busy');
                formRows = formRows.concat(r.audit);
            }
            expect(formRows).toEqual([
                { actor: '(unknown user)', action: 'admin-login', detail: 'throttled', ok: false },
                { actor: 'saiem', action: 'admin-login', detail: 'throttled', ok: false },
            ]);
            // the next window audits again
            vi.setSystemTime(Date.now() + LOGIN_LIMIT.windowS * 1000);
            expect((await signIn('saiem', 'wrong password!!', ip)).audit).toHaveLength(1);
        } finally {
            spy.mockRestore();
        }
    });

    test('every basic-auth outcome is audited and ships, even when the gate answers 401 or 429 itself', async () => {
        // telemetry on, so the middleware posts its batch to the ingest endpoint; capture what it sends
        Object.assign(h.secrets, { GOP_INGEST_KEY: 'ingest-key', PYTHON_HTTP_URL: 'http://127.0.0.1:9' });
        const sent: any[] = [];
        const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_u: any, init: any) => {
            sent.push(...JSON.parse(init.body).events);
            return new Response('ok');
        });
        try {
            const ip = { 'cf-connecting-ip': '198.51.100.5' };
            const rows = () => sent.filter((e) => e.table === 'admin_audit').map((e) => e.row);
            for (let i = 0; i < LOGIN_LIMIT.ipFailures; i++) {
                expect((await mw('/admin/api/purge-game', { ...ip, authorization: 'Basic ' + btoa(`gop:guess-${i}`) })).res.status).toBe(401);
            }
            expect(rows()).toHaveLength(LOGIN_LIMIT.ipFailures);
            expect(rows()[0]).toEqual({ actor: '(unknown user)', action: 'admin-login', detail: 'basic auth: bad credentials', ok: false });
            expect((await mw('/admin/api/purge-game', { ...ip, authorization: 'Basic ' + btoa('gop:shared-pass') })).res.status).toBe(429);
            expect(rows().at(-1)).toEqual({ actor: '(unknown user)', action: 'admin-login', detail: 'basic auth: throttled', ok: false });
            expect((await mw('/admin', { 'cf-connecting-ip': '203.0.113.51', authorization: 'Basic ' + btoa('gop:shared-pass') })).locals.adminAuthed).toBe(true);
            expect(rows().at(-1)).toEqual({ actor: 'svc:gop', action: 'admin-login', detail: 'basic auth (service account)', ok: true });
            // the early answers also ship their request rows
            expect(sent.filter((e) => e.table === 'request_log').map((e) => e.row.status)).toEqual(expect.arrayContaining([401, 429]));
            // nothing from the header itself reaches the audit
            expect(JSON.stringify(rows())).not.toContain('guess-');
        } finally {
            spy.mockRestore();
        }
    });
});

describe('the v2 session in the middleware', () => {
    test('authenticates on any path, names the user, and keeps that render out of Workers Caching', async () => {
        const { cookie } = await signIn('saiem', OWNER_PW);
        const pub = await mw('/players/4433971', { cookie: `${ADMIN_COOKIE}=${cookie}` });
        expect(pub.locals.adminAuthed).toBe(true);
        expect(pub.locals.adminUser).toEqual({ user: 'saiem', name: 'Saiem', role: 'owner', source: 'secret' });
        expect(pub.res.headers.get('Cache-Control')).toBe('no-store');
        expect(pub.cacheSet).toHaveBeenCalledWith(false);
        const adm = await mw('/admin', { cookie: `${ADMIN_COOKIE}=${cookie}` });
        expect(adm.locals.adminActor).toBe('saiem');
    });

    test('sign-out ends every session of that user, on every device; other users keep theirs', async () => {
        const a = (await signIn('saiem', OWNER_PW)).cookie;
        const b = (await signIn('saiem', OWNER_PW)).cookie;  // a second device
        const other = (await signIn('rev', REVIEWER_PW)).cookie;
        const { locals } = await mw('/admin/api/logout', { cookie: `${ADMIN_COOKIE}=${a}` });
        const { out: res, audit } = await audited(() => (logout as any)({ request: new Request('https://gameonpaper.com/admin/api/logout', { method: 'POST' }), locals }) as Promise<Response>);
        expect(res.headers.get('Set-Cookie')).toMatch(/^gop_admin=; Path=\/; Max-Age=0;/);
        expect(audit).toEqual([{ actor: 'saiem', action: 'admin-logout', detail: 'all sessions ended', ok: true }]);
        for (const c of [a, b]) expect((await mw('/admin', { cookie: `${ADMIN_COOKIE}=${c}` })).res.headers.get('Location')).toBe('/admin/login');
        expect((await mw('/admin', { cookie: `${ADMIN_COOKIE}=${other}` })).locals.adminAuthed).toBe(true);
        // signing in again works, on the new version
        expect((await signIn('saiem', OWNER_PW)).cookie).toMatch(/^v2\.saiem\.[1-9]\d*\./);
    });

    test('a sign-out that cannot write the new version still signs this browser out, and says the others may not be', async () => {
        const a = (await signIn('saiem', OWNER_PW)).cookie;
        const b = (await signIn('saiem', OWNER_PW)).cookie;  // a second device
        const put = h.kv.put;
        h.kv.put = async () => { throw new Error('kv write failed'); };
        const req = () => new Request('https://gameonpaper.com/admin/api/logout', { method: 'POST' });
        const { locals } = await mw('/admin/api/logout', { cookie: `${ADMIN_COOKIE}=${a}` });
        const { out: res, audit } = await audited(() => (logout as any)({ request: req(), locals }) as Promise<Response>);
        expect(res.status).toBe(303);
        expect(res.headers.get('Location')).toBe('/admin/login?err=signout-partial');
        expect(res.headers.get('Set-Cookie')).toMatch(/^gop_admin=; Path=\/; Max-Age=0;/);
        expect(audit).toEqual([{ actor: 'saiem', action: 'admin-logout', detail: 'this browser only; session store unavailable', ok: false }]);
        // the other device is still signed in; signing in and out again once KV is back ends it
        expect((await mw('/admin', { cookie: `${ADMIN_COOKIE}=${b}` })).locals.adminAuthed).toBe(true);
        h.kv.put = put;
        const c = (await signIn('saiem', OWNER_PW)).cookie;
        const { locals: l2 } = await mw('/admin/api/logout', { cookie: `${ADMIN_COOKIE}=${c}` });
        expect(((await (logout as any)({ request: req(), locals: l2 })) as Response).headers.get('Location')).toBe('/admin/login');
        for (const x of [a, b, c]) expect((await mw('/admin', { cookie: `${ADMIN_COOKIE}=${x}` })).locals.adminAuthed).toBe(false);
    });

    test('with KV unreadable, sign-out still clears this browser and says the others may not be', async () => {
        const { cookie } = await signIn('saiem', OWNER_PW);
        h.kvDown = true;
        const headers = { cookie: `${ADMIN_COOKIE}=${cookie}`, origin: 'https://gameonpaper.com' };
        // the gate lets it through to the handler even though no session verifies
        const m = await mw('/admin/api/logout', headers, (ctx) => (logout as any)({ request: new Request(ctx.request, { method: 'POST' }), locals: ctx.locals }));
        expect(m.locals.adminAuthed).not.toBe(true);
        expect(m.res.status).toBe(303);
        expect(m.res.headers.get('Location')).toBe('/admin/login?err=signout-partial');
        expect(m.res.headers.get('Set-Cookie')).toMatch(/^gop_admin=; Path=\/; Max-Age=0;/);
        const req = new Request('https://gameonpaper.com/admin/api/logout', { method: 'POST', headers });
        const { audit } = await audited(() => (logout as any)({ request: req, locals: m.locals }) as Promise<Response>);
        expect(audit).toEqual([{ actor: 'saiem', action: 'admin-logout', detail: 'this browser only; session store unavailable', ok: false }]);
        // a forged cookie (no Origin header either, as a non-browser client sends) is cleared with
        // no claim about other devices and no audit row in anyone's name
        const forged = await mintAdminSession('shared-pass', 'saiem', 0);
        const freq = new Request('https://gameonpaper.com/admin/api/logout', { method: 'POST', headers: { cookie: `${ADMIN_COOKIE}=${forged}` } });
        const { out: f, audit: fa } = await audited(() => (logout as any)({ request: freq, locals: {} }) as Promise<Response>);
        expect(f.headers.get('Location')).toBe('/admin/login');
        expect(f.headers.get('Set-Cookie')).toMatch(/^gop_admin=; Path=\/; Max-Age=0;/);
        expect(fa).toEqual([]);
    });

    test('a session the middleware could not read but the handler can is still ended everywhere', async () => {
        const a = (await signIn('saiem', OWNER_PW)).cookie;
        const b = (await signIn('saiem', OWNER_PW)).cookie;  // a second device
        h.kvDown = true;  // the middleware's read fails...
        const { locals } = await mw('/admin/api/logout', { cookie: `${ADMIN_COOKIE}=${a}` });
        expect(locals.adminAuthed).not.toBe(true);
        h.kvDown = false;  // ...and the handler's succeeds
        const req = new Request('https://gameonpaper.com/admin/api/logout', { method: 'POST', headers: { cookie: `${ADMIN_COOKIE}=${a}` } });
        const { out: res, audit } = await audited(() => (logout as any)({ request: req, locals }) as Promise<Response>);
        expect(res.headers.get('Location')).toBe('/admin/login');
        expect(audit).toEqual([{ actor: 'saiem', action: 'admin-logout', detail: 'all sessions ended', ok: true }]);
        for (const c of [a, b]) expect((await mw('/admin', { cookie: `${ADMIN_COOKIE}=${c}` })).locals.adminAuthed).toBe(false);
        // an already-revoked cookie is just cleared: no second bump, no row
        const { audit: again } = await audited(() => (logout as any)({ request: req, locals: {} }) as Promise<Response>);
        expect(again).toEqual([]);
        // so is a cookie of an account removed from ADMIN_ACCOUNTS: nothing written in its name
        const rev = (await signIn('rev', REVIEWER_PW)).cookie;
        h.secrets.ADMIN_ACCOUNTS = JSON.stringify(JSON.parse(ACCOUNTS).filter((e: any) => e.u !== 'rev'));
        const before = [...h.kv.m.entries()].filter(([k]: [string]) => k.startsWith('admin:sessver:')).map(String);
        const rreq = new Request('https://gameonpaper.com/admin/api/logout', { method: 'POST', headers: { cookie: `${ADMIN_COOKIE}=${rev}` } });
        const { out: rres, audit: ra } = await audited(() => (logout as any)({ request: rreq, locals: {} }) as Promise<Response>);
        expect(rres.headers.get('Location')).toBe('/admin/login');
        expect(ra).toEqual([]);
        expect([...h.kv.m.entries()].filter(([k]: [string]) => k.startsWith('admin:sessver:')).map(String)).toEqual(before);
    });

    test('a cross-site post to sign-out is refused and clears nothing', async () => {
        const { cookie } = await signIn('saiem', OWNER_PW);
        const m = await mw('/admin/api/logout', { cookie: `${ADMIN_COOKIE}=${cookie}`, origin: 'https://evil.example' },
            (ctx) => (logout as any)({ request: new Request(ctx.request, { method: 'POST' }), locals: ctx.locals }));
        expect(m.res.status).toBe(403);
        expect(m.res.headers.get('Set-Cookie')).toBeNull();
        expect((await mw('/admin', { cookie: `${ADMIN_COOKIE}=${cookie}` })).locals.adminAuthed).toBe(true);
    });

    test('a user removed from ADMIN_ACCOUNTS is refused, and so is a forged or re-signed cookie', async () => {
        const { cookie } = await signIn('rev', REVIEWER_PW);
        h.secrets.ADMIN_ACCOUNTS = JSON.stringify(JSON.parse(ACCOUNTS).filter((e: any) => e.u !== 'rev'));
        expect((await mw('/players/1', { cookie: `${ADMIN_COOKIE}=${cookie}` })).locals.adminAuthed).toBe(false);
        h.secrets.ADMIN_ACCOUNTS = ACCOUNTS;
        const forged = await mintAdminSession('shared-pass', 'saiem', 0);  // signed with the wrong secret
        const tampered = cookie!.replace('v2.rev.', 'v2.saiem.');
        for (const c of [forged, tampered]) expect((await mw('/players/1', { cookie: `${ADMIN_COOKIE}=${c}` })).locals.adminAuthed).toBe(false);
    });

    test('revocation fails closed: with KV unreachable a v2 cookie is not trusted', async () => {
        const { cookie } = await signIn('saiem', OWNER_PW);
        h.kvDown = true;
        expect((await mw('/players/1', { cookie: `${ADMIN_COOKIE}=${cookie}` })).locals.adminAuthed).toBe(false);
    });

    test('scripts/mint-admin-cookie.mjs --user mints a v2 cookie the middleware accepts', async () => {
        const { execFileSync } = await import('node:child_process');
        const { fileURLToPath } = await import('node:url');
        const script = fileURLToPath(new URL('../scripts/mint-admin-cookie.mjs', import.meta.url));
        const value = execFileSync(process.execPath, [script, '--user', 'saiem'], { encoding: 'utf8', env: { ...process.env, ADMIN_SESSION_SECRET: SESSION_SECRET } });
        expect((await mw('/players/1', { cookie: `${ADMIN_COOKIE}=${value}` })).locals.adminUser).toMatchObject({ user: 'saiem' });
        // a TTL past the session lifetime would mint a cookie the site refuses: the script refuses it instead
        const { spawnSync } = await import('node:child_process');
        const long = spawnSync(process.execPath, [script, '--user', 'saiem', '86400'], { encoding: 'utf8', env: { ...process.env, ADMIN_SESSION_SECRET: SESSION_SECRET } });
        expect(long.status).toBe(2);
        expect(long.stdout).toBe('');
        // so would a TTL of zero or a fraction, or a version KV can never hold
        for (const extra of [['0'], ['1.5'], ['--ver', '1000000000']]) {
            const bad = spawnSync(process.execPath, [script, '--user', 'saiem', ...extra], { encoding: 'utf8', env: { ...process.env, ADMIN_SESSION_SECRET: SESSION_SECRET } });
            expect(bad.status, extra.join(' ')).toBe(2);
            expect(bad.stdout).toBe('');
        }
    });
});

describe('wrangler.jsonc rate limiters', () => {
    // a missing or misnamed binding makes loginLocked fail open, and no other test would notice
    test('both limiters loginLocked reads are declared, on distinct namespaces, with a valid period', async () => {
        const { readFileSync } = await import('node:fs');
        const cfg = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
        const re = /"name":\s*"(ADMIN_[A-Z_]+_RATE)",\s*"namespace_id":\s*"(\d+)",\s*"simple":\s*\{\s*"limit":\s*(\d+),\s*"period":\s*(\d+)\s*\}/g;
        const found = new Map([...cfg.matchAll(re)].map((m) => [m[1], { ns: m[2], limit: Number(m[3]), period: Number(m[4]) }]));
        expect([...found.keys()].sort()).toEqual(['ADMIN_BASIC_RATE', 'ADMIN_LOGIN_RATE']);
        expect(new Set([...found.values()].map((v) => v.ns)).size).toBe(2);
        for (const v of found.values()) expect([10, 60]).toContain(v.period);
        // the middleware's Retry-After for a basic-auth burst is this period
        expect(found.get('ADMIN_BASIC_RATE')!.period).toBe(60);
        const d = readFileSync(new URL('../worker-configuration.d.ts', import.meta.url), 'utf8');
        for (const k of found.keys()) expect(d).toContain(`${k}: RateLimit;`);
    });
});

describe('owner sign-in handoff', () => {
    test('returns only service binding status and direct signing key reuse', () => {
        expect(accessHandoff()).toEqual({ basic: 'configured', sameSigningKey: false });
        h.secrets.ADMIN_PASS = SESSION_SECRET;
        expect(accessHandoff()).toEqual({ basic: 'configured', sameSigningKey: true });
        delete h.secrets.ADMIN_USER;
        expect(accessHandoff()).toEqual({ basic: 'incomplete', sameSigningKey: true });
        delete h.secrets.ADMIN_PASS;
        expect(accessHandoff()).toEqual({ basic: 'absent', sameSigningKey: false });
        h.secrets.ADMIN_USER = 'gop';
        expect(accessHandoff()).toEqual({ basic: 'incomplete', sameSigningKey: false });
    });
    test('returns no handoff details in shared mode', () => {
        delete h.secrets.ADMIN_ACCOUNTS;
        expect(accessHandoff()).toBeNull();
    });
});

describe('migration from the shared login', () => {
    test('once accounts exist, a v1 shared-login cookie stops verifying', async () => {
        const v1 = await mintAdminCookie('shared-pass');
        const { locals, res } = await mw('/admin', { cookie: `${ADMIN_COOKIE}=${v1}` });
        expect(locals.adminAuthed).toBe(false);
        expect(res.headers.get('Location')).toBe('/admin/login');
    });

    test.each([
        ['ADMIN_ACCOUNTS unset', { ADMIN_ACCOUNTS: undefined }],
        ['ADMIN_ACCOUNTS malformed', { ADMIN_ACCOUNTS: '[{"u":"saiem"' }],
        ['ADMIN_SESSION_SECRET unset', { ADMIN_SESSION_SECRET: undefined }],
        ['ADMIN_SESSION_SECRET too short', { ADMIN_SESSION_SECRET: 'short' }],
    ])('%s: the shared login and its v1 cookies keep working, so nobody is locked out', async (_, patch) => {
        Object.assign(h.secrets, patch);
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        const r = await signIn('gop', 'shared-pass');
        expect(r.location).toBe('/admin');
        expect(r.cookie).toMatch(/^v1\./);
        expect((await mw('/admin', { cookie: `${ADMIN_COOKIE}=${r.cookie}` })).locals).toMatchObject({ adminAuthed: true, adminActor: 'admin-cookie' });
        // a named account can't sign in until both secrets are good
        expect((await signIn('saiem', OWNER_PW)).location).toBe('/admin/login?err=1');
        // a misconfiguration is logged, by entry and field, with no secret value in it
        for (const [msg] of errors.mock.calls) expect(String(msg)).not.toContain(SESSION_SECRET);
        errors.mockRestore();
    });
});

describe('the service account (ADMIN_USER/ADMIN_PASS basic auth)', () => {
    const basic = { authorization: 'Basic ' + btoa('gop:shared-pass') };

    test('still drives the purge workflow once accounts exist, audited as svc:<user>', async () => {
        // the middleware runs the route inside its own request collector; read the audit from there
        let audit: unknown[] = [];
        const { res, locals } = await mw('/admin/api/purge-game?tags=game-completed', { ...basic, 'user-agent': 'gop-purge-workflow' },
            async (ctx) => {
                const r = await (purgeGame as any)(ctx);
                audit = gopStorage.getStore()!.events.filter((e) => e.table === 'admin_audit').map((e) => e.row);
                return r;
            });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ ok: true, results: { 'tag:game-completed': 'purged' } });
        expect(locals.adminUser).toEqual({ user: 'svc:gop', name: 'Service account', role: 'service' });
        expect(audit).toContainEqual({ actor: 'svc:gop', action: 'purge-game', detail: 'ids=[] tags=[game-completed]', ok: true });
    });

    test('basic auth stays scoped to /admin and never sets a session on a public page', async () => {
        expect((await mw('/players/1', basic)).locals.adminAuthed).toBeUndefined();
        expect((await mw('/admin/api/purge-game', { authorization: 'Basic ' + btoa('saiem:' + OWNER_PW) })).res.status).toBe(401);
    });
});

test('rotating the service secret preserves named sessions but retires old preview grants', async () => {
    const before = h.secrets.ADMIN_PASS!;
    const basic = (pw: string) => mw('/admin/api/purge-game', {
        authorization: 'Basic ' + btoa('gop:' + pw),
        'cf-connecting-ip': '203.0.113.60',
    });
    const { cookie } = await signIn('saiem', OWNER_PW);
    const link = await mintPreviewLink(before);
    const preview = await mintPreviewCookie(before);
    expect((await basic(before)).locals.adminAuthed).toBe(true);
    expect(await verifyPreviewCookie(preview, before)).toBe(true);
    expect(await verifyPreviewLink(link, before)).toBe(true);

    const linkResult = () => mw('/?preview_key=' + link);
    const previewResult = () => mw('/', { cookie: 'gop_preview=' + preview });
    expect((await linkResult()).res.headers.get('Set-Cookie')).toContain('gop_preview=');
    expect((await previewResult()).locals.preview).toBe(true);
    const after = crypto.randomUUID();
    h.secrets.ADMIN_PASS = after;
    expect((await basic(before)).res.status).toBe(401);
    expect((await basic(after)).locals.adminAuthed).toBe(true);
    expect((await mw('/admin', { cookie: ADMIN_COOKIE + '=' + cookie })).locals.adminAuthed).toBe(true);
    expect((await linkResult()).res.headers.get('Set-Cookie')).toBeNull();
    expect((await previewResult()).locals.preview).not.toBe(true);
    expect(await verifyPreviewCookie(preview, after)).toBe(false);
    expect(await verifyPreviewLink(link, after)).toBe(false);
    expect(await verifyPreviewLink(await mintPreviewLink(after), after)).toBe(true);
    expect(await verifyPreviewCookie(await mintPreviewCookie(after), after)).toBe(true);
});
