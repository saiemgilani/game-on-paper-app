import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// The customer sign-in log (resources/signinLog.ts, python/sql/2026-12-11_signin_log.sql): what each sign-in
// handler records (the address, never an IP), and its erasure. The ingest POST is a stubbed fetch.
const secrets: Record<string, string> = { PRO_COOKIE_SECRET: 'pro-secret', ADMIN_PASS: 'test-secret', GOP_INGEST_KEY: 'ingest-key', PYTHON_HTTP_URL: 'https://api.test' };
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));

import { memEnv, memKV, PRO_BUCKET, SESSION } from './helpers/memKV';
import { coarseIp, createCollector, gopStorage, type GopEvent } from '../src/utils/telemetry';
import { customerKey, mintProCookie, PRO_AUTH_NONCE_COOKIE, PRO_COOKIE } from '../src/utils/pro';
import { grantEntitlement } from '../src/utils/entitlements';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { forgetSignIns, logSignIn, runForgets, signInEvents } from '../src/resources/signinLog';
import { createLoginToken, updateEntitlement } from '../src/resources/pro';

const DAY = 86_400_000;
const live = { tier: 'pro', expires: new Date(Date.now() + 30 * DAY).toISOString() };
const VISITOR = { 'cf-connecting-ip': '203.0.113.77' };
const locals = { preview: true, pro: null } as any;

/** The ingest POSTs made outside a request's batch: each one's events. */
let posted: GopEvent[][];
/** Every fetch tried, counted before anything about it is checked. */
let fetches: number;
beforeEach(async () => {
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    await SESSION.put('pro:ent:coach@example.edu', JSON.stringify(live));
    posted = [];
    fetches = 0;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        fetches++;
        expect(String(input)).toBe('https://api.test/gop/ingest');
        expect(new Headers(init?.headers).get('X-GOP-Key')).toBe('ingest-key');
        posted.push(JSON.parse(String(init?.body)).events);
        return new Response('{}', { status: 202 });
    });
});
afterEach(() => vi.unstubAllGlobals());

/** Run `fn` as a request: what it left on the request's telemetry batch. */
async function batch(fn: () => Promise<unknown>): Promise<GopEvent[]> {
    const c = createCollector();
    await gopStorage.run(c, fn);
    return c.events;
}
const rows = (events: GopEvent[], table = 'signin_log') => events.filter((e) => e.table === table).map((e) => e.row);

describe('what a row may carry', () => {
    test('coarseIp keeps the network, never the address', () => {
        expect(coarseIp('203.0.113.77')).toBe('203.0.113.0/24');
        expect(coarseIp('::ffff:203.0.113.77')).toBe('203.0.113.0/24');
        expect(coarseIp('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1::/48');  // a /64 is one household
        expect(coarseIp('2001:db8::1')).toBe('2001:db8:0::/48');
        for (const bad of [null, undefined, '', 'unknown', '2001:db8::zz']) expect(coarseIp(bad)).toBeNull();
    });

    test('customerKey is 32 hex of the canonical address, the same for every spelling of it', async () => {
        const key = await customerKey('coach@example.edu');
        expect(key).toMatch(/^[0-9a-f]{32}$/);
        expect(await customerKey(' Coach+gop@Example.edu ')).toBe(key);
        expect(await customerKey('other@example.edu')).not.toBe(key);
    });

    test('a row names the customer by address and the visitor by network; a sign-in also sends first-seen', async () => {
        const who = 'coach@example.edu';
        const ok = await signInEvents(new Headers(VISITOR), { email: ' Coach+gop@Example.edu ', step: 'signin', method: 'google', ok: true, reason: 'ignored when ok' });
        expect(ok).toEqual([
            { table: 'signin_log', row: { who, step: 'signin', method: 'google', ok: true, reason: null, ip_net: '203.0.113.0/24' } },
            { table: 'customer_seen', row: { who, source: 'signin' } },
        ]);
        expect(JSON.stringify(ok)).not.toMatch(/203\.0\.113\.77/);
        // a failure, a link request and an attempt without a valid address send no first-seen row
        for (const a of [
            { email: 'coach@example.edu', step: 'signin', method: 'email', ok: false, reason: 'bad-link' },
            { email: 'coach@example.edu', step: 'request', method: 'email', ok: true },
            { email: 'not an address', step: 'signin', method: 'email', ok: true },
        ] as const) expect((await signInEvents(new Headers(), a)).map((e) => e.table)).toEqual(['signin_log']);
        expect((await signInEvents(new Headers(), { email: 'not an address', step: 'request', method: 'email', ok: false, reason: 'bad-address' }))[0].row)
            .toMatchObject({ who: null, reason: 'bad-address', ip_net: null });
    });
});

describe('logSignIn', () => {
    const attempt = { email: 'coach@example.edu', step: 'signin', method: 'email', ok: true } as const;

    test('rides the request\'s batch; after the response it posts on its own', async () => {
        expect(rows(await batch(() => logSignIn(new Headers(VISITOR), attempt)))).toHaveLength(1);
        expect(posted).toEqual([]);
        // after: the batch has gone (middleware emit), so nothing is left on it
        expect(await batch(() => logSignIn(new Headers(VISITOR), attempt, true))).toEqual([]);
        expect(posted).toHaveLength(1);
        expect(rows(posted[0])[0]).toMatchObject({ step: 'signin', ok: true, ip_net: '203.0.113.0/24' });
    });

    test('never fails a sign-in: no request, or an ingest that is down', async () => {
        await expect(logSignIn(new Headers(), attempt)).resolves.toBeUndefined();
        vi.stubGlobal('fetch', async () => { throw new Error('down'); });
        await expect(logSignIn(new Headers(), attempt, true)).resolves.toBeUndefined();
    });

    test('the post after the response obeys the telemetry switch, and needs the ingest key', async () => {
        for (const [k, v] of [['TELEMETRY_ENABLED', '0'], ['GOP_INGEST_KEY', '']] as const) {
            const was = secrets[k];
            secrets[k] = v;
            await logSignIn(new Headers(VISITOR), attempt, true);
            if (was === undefined) delete secrets[k]; else secrets[k] = was;
        }
        expect(posted).toEqual([]);
        expect(fetches).toBe(0);  // not "tried and refused": no request at all
    });
});

describe('the handlers', () => {
    let c: AstroContainer;
    beforeAll(async () => { c = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    afterEach(() => vi.useRealTimers());

    test('/pro/auth: a spent link signs in and is logged; a dead one is logged without an address', async () => {
        const { default: Auth } = await import('../src/pages/pro/auth.astro');
        const post = (t: string) => batch(() => c.renderToResponse(Auth, {
            request: new Request('https://gameonpaper.com/pro/auth', {
                method: 'POST', body: new URLSearchParams({ t }), headers: { ...VISITOR, cookie: `${PRO_AUTH_NONCE_COOKIE}=${'a'.repeat(64)}` },
            }), locals,
        }));
        const who = 'coach@example.edu';
        const good = await post(await createLoginToken('coach@example.edu'));
        expect(rows(good)).toEqual([{ who, step: 'signin', method: 'email', ok: true, reason: null, ip_net: '203.0.113.0/24' }]);
        expect(rows(good, 'customer_seen')).toEqual([{ who, source: 'signin' }]);
        // the link carries the page its reader was sent away from, so it returns them in a browser without the cookie
        const carried = await createLoginToken('coach@example.edu', '/search/seasons?pass_yards=3000');
        let res: Response | undefined;
        await batch(async () => { res = await c.renderToResponse(Auth, {
            request: new Request('https://gameonpaper.com/pro/auth', { method: 'POST', body: new URLSearchParams({ t: carried }), headers: { ...VISITOR, cookie: `${PRO_AUTH_NONCE_COOKIE}=${'a'.repeat(64)}` } }), locals,
        }); });
        expect(res!.headers.get('Location')).toBe('/search/seasons?pass_yards=3000');
        const dead = await post('f'.repeat(64));
        expect(rows(dead)).toEqual([{ who: null, step: 'signin', method: 'email', ok: false, reason: 'bad-link', ip_net: '203.0.113.0/24' }]);
        expect(rows(dead, 'customer_seen')).toEqual([]);
        // the cookie secret missing: nobody can be signed in, and the log says it is ours to fix
        const secret = secrets.PRO_COOKIE_SECRET;
        delete secrets.PRO_COOKIE_SECRET;
        const unset = await post(await createLoginToken('coach@example.edu')).finally(() => { secrets.PRO_COOKIE_SECRET = secret; });
        expect(rows(unset)).toEqual([{ who: null, step: 'signin', method: 'email', ok: false, reason: 'not-configured', ip_net: '203.0.113.0/24' }]);
        // the session cannot be built (its entitlement read fails): the request fails, and no row says they signed in
        const token = await createLoginToken('coach@example.edu');
        const real = SESSION.get.bind(SESSION);
        const get = vi.spyOn(SESSION, 'get').mockImplementation(async (k, t) => { if (typeof k === 'string' && k.startsWith('pro:ent:')) throw new Error('kv down'); return real(k, t); });
        const failed = await batch(() => c.renderToResponse(Auth, {
            request: new Request('https://gameonpaper.com/pro/auth', { method: 'POST', body: new URLSearchParams({ t: token }), headers: { ...VISITOR, cookie: `${PRO_AUTH_NONCE_COOKIE}=${'a'.repeat(64)}` } }),
            locals: { ...locals, featureOverrides: undefined },
        }).then((r) => expect(r.status).toBe(500), () => {})).finally(() => get.mockRestore());
        expect(rows(failed).filter((r) => r.ok)).toEqual([]);
    }, 30_000);

    test('/pro/login: the request is logged as sent, refused for a stranger, cooling down, or a bad address', async () => {
        const { default: Login } = await import('../src/pages/pro/login.astro');
        // ten seconds into a minute: the two requests for one address land inside its one-a-minute cooldown
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - (Date.now() % 60_000) + 10_000 });
        const post = (email: string) => batch(() => c.renderToString(Login, {
            request: new Request('https://gameonpaper.com/pro/login', { method: 'POST', body: new URLSearchParams({ email }), headers: VISITOR }), locals,
        }));
        const who = 'coach@example.edu';
        // the lookup and the send run after the response, so their row is posted on its own
        expect(await post('Coach@Example.edu')).toEqual([]);
        expect(await post('coach@example.edu')).toEqual([]);  // inside the address's minute
        expect(await post('stranger@example.edu')).toEqual([]);
        expect(posted.map((events) => rows(events)[0])).toEqual([
            { who, step: 'request', method: 'email', ok: true, reason: null, ip_net: '203.0.113.0/24' },
            { who, step: 'request', method: 'email', ok: false, reason: 'cooldown', ip_net: '203.0.113.0/24' },
            { who: 'stranger@example.edu', step: 'request', method: 'email', ok: false, reason: 'no-entitlement', ip_net: '203.0.113.0/24' },
        ]);
        expect(JSON.stringify(posted)).not.toMatch(/203\.0\.113\.77/);
        // refused before anything is looked up: on the request's own batch, with no address kept
        expect(rows(await post('not an address'))).toEqual([{ who: null, step: 'request', method: 'email', ok: false, reason: 'bad-address', ip_net: '203.0.113.0/24' }]);
        expect(posted).toHaveLength(3);
    }, 30_000);

    test('/pro/login: a failed human check keeps no address; a send that fails and a lookup that throws are ours', async () => {
        const { default: Login } = await import('../src/pages/pro/login.astro');
        const post = (email: string) => batch(() => c.renderToString(Login, {
            request: new Request('https://gameonpaper.com/pro/login', { method: 'POST', body: new URLSearchParams({ email }), headers: VISITOR }), locals,
        }));
        const who = 'coach@example.edu';
        const base = { step: 'request', method: 'email', ok: false, ip_net: '203.0.113.0/24' };
        // Turnstile on and no token: whoever failed the check typed the address, so the row carries no key
        Object.assign(secrets, { TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' });
        const bot = await post('coach@example.edu').finally(() => { delete secrets.TURNSTILE_SITE_KEY; delete secrets.TURNSTILE_SECRET_KEY; });
        expect(rows(bot)).toEqual([{ ...base, who: null, reason: 'human-check' }]);
        expect(posted).toEqual([]);
        // the mail provider refuses the send
        const ingest = globalThis.fetch;
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith('https://api.resend.com/') ? new Response('{}', { status: 500 }) : ingest(input, init)));
        memEnv.RESEND_API_KEY = 're_test';
        await post('coach@example.edu').finally(() => { delete memEnv.RESEND_API_KEY; });
        expect(rows(posted[0])).toEqual([{ ...base, who, reason: 'send-failed' }]);
        // the entitlement lookup throws: the page still answers, and the row says error
        const get = vi.spyOn(SESSION, 'get').mockRejectedValue(new Error('kv down'));
        const html = await c.renderToString(Login, {
            request: new Request('https://gameonpaper.com/pro/login', { method: 'POST', body: new URLSearchParams({ email: 'other@example.edu' }), headers: VISITOR }), locals,
        }).finally(() => get.mockRestore());
        expect(html).toContain('<form');
        expect(rows(posted[1])).toEqual([{ ...base, who: 'other@example.edu', reason: 'error' }]);
    }, 30_000);
});

describe('errors while signed in', () => {
    const who = () => customerKey('coach@example.edu');
    const cookie = async () => `${PRO_COOKIE}=${await mintProCookie('coach@example.edu', 'pro-secret')}`;
    const errors = () => posted.flat().filter((e) => e.table === 'error_log').map((e) => e.row.context);

    test('a script error from a signed-in customer carries their key; a visitor\'s carries nothing', async () => {
        const { POST } = await import('../src/pages/api/client-log');
        const send = (headers: Record<string, string>) => (POST as any)({
            request: new Request('https://gameonpaper.com/api/client-log', { method: 'POST', body: JSON.stringify({ type: 'js_error', name: 'TypeError: x', value: 'stack', path: '/pro' }), headers: { 'Content-Type': 'application/json', ...headers } }),
            locals: {}, clientAddress: '203.0.113.77',
        });
        await send({ cookie: await cookie() });
        await send({});
        await send({ cookie: `${PRO_COOKIE}=v1.1.forged.sig` });
        expect(errors()).toEqual([JSON.stringify({ who: await who() }), null, null]);
        expect(JSON.stringify(posted)).not.toContain('coach');
    });

    test('a render failure for a signed-in customer carries their key', async () => {
        const { onRequest } = await import('../src/middleware');
        // /pro is a 'preview' page: the preview cookie opens it, the Pro cookie says who is looking
        const fail = async (cookies: string[]) => {
            const ctx: any = {
                request: new Request('https://gameonpaper.com/pro', { headers: { ...VISITOR, cookie: [`${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`, ...cookies].join('; ') } }),
                locals: {}, cache: { set: () => {} }, redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
            };
            await expect((onRequest as any)(ctx, async () => { throw new Error('render broke'); })).rejects.toThrow('render broke');
            await new Promise((r) => setTimeout(r, 0));
        };
        await fail([await cookie()]);
        expect(errors()).toEqual([JSON.stringify({ who: await who() })]);
        expect(JSON.stringify(posted)).not.toContain('coach');
    });
});

describe('first seen', () => {
    test('a new entitlement row sends it once; a change to the row does not', async () => {
        const grant = (email: string) => updateEntitlement(email, (cur) => grantEntitlement(cur, { tier: 'plus', expires: live.expires }));
        const created = await batch(() => grant('new@example.edu'));
        expect(created).toEqual([{ table: 'customer_seen', row: { who: 'new@example.edu', source: 'entitlement' } }]);
        expect(await batch(() => grant('new@example.edu'))).toEqual([]);
        expect(await batch(() => grant('coach@example.edu'))).toEqual([]);
        // outside a request there is no batch: the grant still lands
        await grant('cron@example.edu');
        expect(await SESSION.get('pro:ent:cron@example.edu', 'json')).toMatchObject({ tier: 'plus' });
    });
});

describe('erasing and moving an address', () => {
    let forgets: { url: string; body: any }[];
    let status: number;
    let day = 0;
    const later = (min: number) => vi.setSystemTime(Date.now() + min * 60_000);
    const kept = async () => (await memEnv.GOP_ADMIN.list({ prefix: 'ops:forget:' })).keys;
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.UTC(2027, 0, 1) + 7 * 86_400_000 * day++);  // each test a later week: keys only move forward
        memEnv.GOP_ADMIN = memKV();
        forgets = [];
        status = 200;
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
            expect(new Headers(init?.headers).get('X-GOP-Key')).toBe('ingest-key');
            forgets.push({ url: String(input), body: JSON.parse(String(init?.body)) });
            return new Response('{}', { status });
        });
    });
    afterEach(() => { delete memEnv.GOP_ADMIN; vi.useRealTimers(); });

    test('a deletion is kept, never waits on the API host, and runs once after it settles', async () => {
        await forgetSignIns(' Coach+gop@Example.edu ');
        expect(forgets).toEqual([]);  // the deletion asked nothing of the API host
        expect((await kept()).map((k: any) => k.metadata?.who)).toEqual(['coach@example.edu']);  // one write, as metadata
        // minutes old: the host may still hold its rows in its buffer, so the run leaves it for the next one
        expect(await runForgets()).toBe(0);
        expect(forgets).toEqual([]);
        later(16);
        expect(await runForgets()).toBe(1);
        expect(forgets).toHaveLength(1);
        expect(forgets[0].url).toBe('https://api.test/gop/forget');
        expect(forgets[0].body).toMatchObject({ who: 'coach@example.edu', to: null });
        expect(Date.parse(forgets[0].body.until)).toBeLessThan(Date.now());
        // once: nothing runs again; a kept key with no request is dropped
        await memEnv.GOP_ADMIN.put('ops:forget:1:junk', '');
        expect(await runForgets()).toBe(0);
        expect(forgets).toHaveLength(1);
        expect(await kept()).toEqual([]);
    });

    test('requests run in the order made, a refusal holds the later ones, and a day of refusals fails the run', async () => {
        status = 503;
        await forgetSignIns('old@example.edu', 'New@Example.edu');  // A moves to B
        await forgetSignIns('c@example.edu', 'old@example.edu');    // then C takes the freed A, the same millisecond
        later(16);
        expect(await runForgets()).toBe(0);
        expect(forgets).toHaveLength(1);  // the first refusal stops the run: C's move never runs before A's
        later(25 * 60);
        const hour = (m: number) => new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + m * 60_000);
        expect(await runForgets(hour(30))).toBe(0);  // past :15: stopped, not failed (one failure an hour)
        const err = await runForgets(hour(0)).then(() => null, (e: Error) => e);
        expect(err?.message).toMatch(/has not taken a kept request for 1 d; 0 done/);
        expect(err?.message).not.toMatch(/example/);
        status = 200;
        forgets = [];
        expect(await runForgets()).toBe(2);
        expect(forgets.map((f) => [f.body.who, f.body.to])).toEqual([['old@example.edu', 'new@example.edu'], ['c@example.edu', 'old@example.edu']]);
        // the kept key names no address (the KV browser shows key names)
        await forgetSignIns('coach@example.edu');
        expect(JSON.stringify((await kept()).map((k: any) => k.name))).not.toContain('coach');
    });

    test('KV refusing the metadata keeps the request in the value; a key that is not one of ours is dropped', async () => {
        const put = memEnv.GOP_ADMIN.put.bind(memEnv.GOP_ADMIN);
        memEnv.GOP_ADMIN.put = async (k: string, v: string, o?: any) => { if (o?.metadata) throw new Error('metadata too large'); return put(k, v, o); };
        await forgetSignIns('long@example.edu');
        expect(forgets).toEqual([]);  // kept, not asked at once
        await put('ops:forget:not-a-time:x', '', { metadata: { who: 'x@example.edu', to: null, until: '' } });
        later(16);
        expect(await runForgets()).toBe(1);
        expect(forgets.map((f) => f.body.who)).toEqual(['long@example.edu']);
        expect(await kept()).toEqual([]);
    });

    test('requests made in the same millisecond still run in the order made', async () => {
        const who = ['f', 'e', 'd', 'c', 'b', 'a'].map((x) => `${x}@example.edu`);
        for (const w of who) await forgetSignIns(w);
        later(16);
        expect(await runForgets()).toBe(6);
        expect(forgets.map((f) => f.body.who)).toEqual(who);
    });

    test('one the API host answers 400 can never succeed: dropped, and the run goes on', async () => {
        await forgetSignIns('bad@example.edu');
        await forgetSignIns('good@example.edu');
        later(16);
        let n = 0;
        vi.stubGlobal('fetch', async (_: RequestInfo | URL, init?: RequestInit) => {
            forgets.push({ url: '', body: JSON.parse(String(init?.body)) });
            return new Response('{}', { status: n++ === 0 ? 400 : 200 });
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await runForgets()).toBe(1);
        expect(forgets.map((f) => f.body.who)).toEqual(['bad@example.edu', 'good@example.edu']);
        expect(warn.mock.calls.map((c) => String(c[0]))).toEqual(['sign-in log erasure refused as malformed (400); dropped']);
        warn.mockRestore();
        expect(await kept()).toEqual([]);
    });

    test('never throws: without GOP_ADMIN it asks at once, and an API host that is down costs nothing', async () => {
        delete memEnv.GOP_ADMIN;
        await forgetSignIns('Coach@Example.edu');
        expect(forgets.map((f) => f.body.who)).toEqual(['coach@example.edu']);
        vi.stubGlobal('fetch', async () => { throw new Error('down'); });
        await expect(forgetSignIns('coach@example.edu')).resolves.toBeUndefined();
        expect(await runForgets()).toBe(0);
    });
});
