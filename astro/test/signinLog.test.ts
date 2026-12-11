import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// The customer sign-in log (resources/signinLog.ts, python/sql/2026-12-11_signin_log.sql): what each sign-in
// handler records, and that no row carries an address or an IP. The ingest POST is a stubbed fetch.
const secrets: Record<string, string> = { PRO_COOKIE_SECRET: 'pro-secret', ADMIN_PASS: 'test-secret', GOP_INGEST_KEY: 'ingest-key', PYTHON_HTTP_URL: 'https://api.test' };
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { PRO_BUCKET, SESSION } from './helpers/memKV';
import { coarseIp, createCollector, gopStorage, type GopEvent } from '../src/utils/telemetry';
import { customerKey, PRO_AUTH_NONCE_COOKIE } from '../src/utils/pro';
import { grantEntitlement } from '../src/utils/entitlements';
import { logSignIn, signInEvents } from '../src/resources/signinLog';
import { createLoginToken, updateEntitlement } from '../src/resources/pro';

const DAY = 86_400_000;
const live = { tier: 'pro', expires: new Date(Date.now() + 30 * DAY).toISOString() };
const VISITOR = { 'cf-connecting-ip': '203.0.113.77' };
const locals = { preview: true, pro: null } as any;

/** The ingest POSTs made outside a request's batch: each one's events. */
let posted: GopEvent[][];
beforeEach(async () => {
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    await SESSION.put('pro:ent:coach@example.edu', JSON.stringify(live));
    posted = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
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
        expect(coarseIp('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
        for (const bad of [null, undefined, '', 'unknown', '2001:db8::zz']) expect(coarseIp(bad)).toBeNull();
    });

    test('customerKey is 32 hex of the canonical address, the same for every spelling of it', async () => {
        const key = await customerKey('coach@example.edu');
        expect(key).toMatch(/^[0-9a-f]{32}$/);
        expect(await customerKey(' Coach+gop@Example.edu ')).toBe(key);
        expect(await customerKey('other@example.edu')).not.toBe(key);
    });

    test('a row names the customer by key and the visitor by network; a sign-in also sends first-seen', async () => {
        const who = await customerKey('coach@example.edu');
        const ok = await signInEvents(new Headers(VISITOR), { email: 'coach@example.edu', step: 'signin', method: 'google', ok: true, reason: 'ignored when ok' });
        expect(ok).toEqual([
            { table: 'signin_log', row: { who, step: 'signin', method: 'google', ok: true, reason: null, ip_net: '203.0.113.0/24' } },
            { table: 'customer_seen', row: { who, source: 'signin' } },
        ]);
        expect(JSON.stringify(ok)).not.toMatch(/coach|203\.0\.113\.77/);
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
        const who = await customerKey('coach@example.edu');
        const good = await post(await createLoginToken('coach@example.edu'));
        expect(rows(good)).toEqual([{ who, step: 'signin', method: 'email', ok: true, reason: null, ip_net: '203.0.113.0/24' }]);
        expect(rows(good, 'customer_seen')).toEqual([{ who, source: 'signin' }]);
        const dead = await post('f'.repeat(64));
        expect(rows(dead)).toEqual([{ who: null, step: 'signin', method: 'email', ok: false, reason: 'bad-link', ip_net: '203.0.113.0/24' }]);
        expect(rows(dead, 'customer_seen')).toEqual([]);
    }, 30_000);

    test('/pro/login: the request is logged as sent, refused for a stranger, cooling down, or a bad address', async () => {
        const { default: Login } = await import('../src/pages/pro/login.astro');
        // ten seconds into a minute: the two requests for one address land inside its one-a-minute cooldown
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - (Date.now() % 60_000) + 10_000 });
        const post = (email: string) => batch(() => c.renderToString(Login, {
            request: new Request('https://gameonpaper.com/pro/login', { method: 'POST', body: new URLSearchParams({ email }), headers: VISITOR }), locals,
        }));
        const who = await customerKey('coach@example.edu');
        // the lookup and the send run after the response, so their row is posted on its own
        expect(await post('Coach@Example.edu')).toEqual([]);
        expect(await post('coach@example.edu')).toEqual([]);  // inside the address's minute
        expect(await post('stranger@example.edu')).toEqual([]);
        expect(posted.map((events) => rows(events)[0])).toEqual([
            { who, step: 'request', method: 'email', ok: true, reason: null, ip_net: '203.0.113.0/24' },
            { who, step: 'request', method: 'email', ok: false, reason: 'cooldown', ip_net: '203.0.113.0/24' },
            { who: await customerKey('stranger@example.edu'), step: 'request', method: 'email', ok: false, reason: 'no-entitlement', ip_net: '203.0.113.0/24' },
        ]);
        expect(JSON.stringify(posted)).not.toMatch(/example\.edu|203\.0\.113\.77/);
        // refused before anything is looked up: on the request's own batch, with no address kept
        expect(rows(await post('not an address'))).toEqual([{ who: null, step: 'request', method: 'email', ok: false, reason: 'bad-address', ip_net: '203.0.113.0/24' }]);
        expect(posted).toHaveLength(3);
    }, 30_000);
});

describe('first seen', () => {
    test('a new entitlement row sends it once; a change to the row does not', async () => {
        const grant = (email: string) => updateEntitlement(email, (cur) => grantEntitlement(cur, { tier: 'plus', expires: live.expires }));
        const created = await batch(() => grant('new@example.edu'));
        expect(created).toEqual([{ table: 'customer_seen', row: { who: await customerKey('new@example.edu'), source: 'entitlement' } }]);
        expect(await batch(() => grant('new@example.edu'))).toEqual([]);
        expect(await batch(() => grant('coach@example.edu'))).toEqual([]);
        // outside a request there is no batch: the grant still lands
        await grant('cron@example.edu');
        expect(await SESSION.get('pro:ent:cron@example.edu', 'json')).toMatchObject({ tier: 'plus' });
    });
});
