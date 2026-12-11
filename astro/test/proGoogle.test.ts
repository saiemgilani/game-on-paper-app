import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// Sign in with Google for Pro/Plus (lane G3) and the /pro/login hardening (413, 429). Google is
// played by a local RSA key and a stubbed fetch; nothing reaches the network.
const secrets: Record<string, string> = { PRO_COOKIE_SECRET: 'pro-secret', ADMIN_PASS: 'test-secret', GOOGLE_CLIENT_ID: 'gop-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'gop-secret' };
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memEnv, PRO_BUCKET, SESSION } from './helpers/memKV';
import { flowCookieName, GOOGLE_CERTS_URL, GOOGLE_TOKEN_URL, parseGoogleFlow, verifyGoogleIdToken, type GoogleKeys } from '../src/utils/googleAuth';
import { customerKey, PRO_COOKIE, verifyProCookie } from '../src/utils/pro';
import { createCollector, gopStorage, type GopEvent } from '../src/utils/telemetry';
import { claimLoginSend, PRO_FORM_MAX_BYTES, readSignInForm, sweepLoginMarkers } from '../src/resources/pro';

const CLIENT = secrets.GOOGLE_CLIENT_ID;
const NONCE = 'n'.repeat(43);
const DAY = 86_400_000;
const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));

let priv: CryptoKey;
let pubJwk: JsonWebKey & { kid: string };
const keys: GoogleKeys = async (kid) => (kid === pubJwk.kid ? pubJwk : null);

beforeAll(async () => {
    const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    priv = pair.privateKey;
    pubJwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid: 'k1' };
});

/** A Google-style ID token signed by the test key; `claims` override the good defaults. */
async function idToken(claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const body = { iss: 'https://accounts.google.com', aud: CLIENT, sub: '1', email: 'coach@gmail.com', email_verified: true, iat: now, exp: now + 3600, nonce: NONCE, ...claims };
    const input = `${enc({ alg: 'RS256', kid: 'k1', typ: 'JWT', ...header })}.${enc(body)}`;
    const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', priv, new TextEncoder().encode(input)));
    return `${input}.${b64url(sig)}`;
}

describe('verifyGoogleIdToken', () => {
    const check = async (t: string) => verifyGoogleIdToken(t, CLIENT, NONCE, { keys });

    test('a good token proves its address', async () => {
        expect(await check(await idToken({ email: 'Coach@Gmail.com' }))).toEqual({ email: 'coach@gmail.com' });
        // a Workspace account proves an address on its own hosted domain
        expect(await check(await idToken({ email: 'coach@state.edu', hd: 'state.edu' }))).toEqual({ email: 'coach@state.edu' });
    });

    test('rejects a wrong aud, iss, an expired or future token, a wrong nonce, a bad signature, alg none', async () => {
        const nowS = Math.floor(Date.now() / 1000);
        for (const [why, t] of [
            ['aud', await idToken({ aud: 'someone-else.apps.googleusercontent.com' })],
            ['aud list', await idToken({ aud: [CLIENT, 'other'] })],
            ['iss', await idToken({ iss: 'https://evil.example.com' })],
            ['expired', await idToken({ exp: nowS - 120, iat: nowS - 3720 })],
            ['no exp', await idToken({ exp: undefined })],
            ['future iat', await idToken({ iat: nowS + 600 })],
            ['nonce', await idToken({ nonce: 'x'.repeat(43) })],
            ['unknown kid', await idToken({}, { kid: 'k2' })],
            ['alg none', `${enc({ alg: 'none', kid: 'k1' })}.${enc({ aud: CLIENT })}.`],
            ['garbage', 'not.a.jwt'],
        ] as const) expect(await check(t), why).toEqual({ error: 'invalid' });
        // a token whose claims were edited after signing
        const [h, , s] = (await idToken()).split('.');
        expect(await check(`${h}.${enc({ iss: 'https://accounts.google.com', aud: CLIENT, email: 'boss@gmail.com', email_verified: true, exp: nowS + 60, iat: nowS, nonce: NONCE })}.${s}`)).toEqual({ error: 'invalid' });
        // and a token for the right client checked against another
        expect(await verifyGoogleIdToken(await idToken(), 'other-client', NONCE, { keys })).toEqual({ error: 'invalid' });
    });

    test('rejects an address Google has not verified, or that the account does not prove', async () => {
        expect(await check(await idToken({ email_verified: false }))).toEqual({ error: 'unverified' });
        expect(await check(await idToken({ email_verified: 'true' }))).toEqual({ error: 'unverified' });
        expect(await check(await idToken({ email: undefined }))).toEqual({ error: 'unverified' });
        // a consumer Google account on a school address: Google checked it once, it proves nothing today
        expect(await check(await idToken({ email: 'coach@state.edu' }))).toEqual({ error: 'unverified' });
        expect(await check(await idToken({ email: 'coach@state.edu', hd: 'other.edu' }))).toEqual({ error: 'unverified' });
    });

    test('refuses a +tag address: it would prove the untagged account, another mailbox where "+" is literal', async () => {
        expect(await check(await idToken({ email: 'ann+other@x.org', hd: 'x.org' }))).toEqual({ error: 'unverified' });
        expect(await check(await idToken({ email: 'Ann@X.org', hd: 'x.org' }))).toEqual({ email: 'ann@x.org' });
    });
});

describe('/pro/google and its callback', () => {
    const live = { tier: 'pro', expires: new Date(Date.now() + 30 * DAY).toISOString() };
    const locals = { preview: true, pro: null } as any;
    let tokenFor: string | null;  // what the stubbed token endpoint returns
    let unbounded: string[];  // Google fetches sent without a timeout signal
    let logged: GopEvent[];  // what the last callback left on its request's telemetry batch

    beforeEach(async () => {
        SESSION.m.clear();
        await SESSION.put('pro:ent:coach@gmail.com', JSON.stringify(live));
        tokenFor = null;
        unbounded = [];
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
            const href = String(input instanceof Request ? input.url : input);
            if (!(init?.signal instanceof AbortSignal)) unbounded.push(href);
            if (href === GOOGLE_CERTS_URL) return Response.json({ keys: [pubJwk] });
            if (href === GOOGLE_TOKEN_URL) {
                const body = new URLSearchParams(String(init?.body));
                // Google refuses a code without the verifier its challenge was made from
                if (body.get('code') !== 'good-code' || !body.get('code_verifier') || body.get('redirect_uri') !== 'https://gameonpaper.com/pro/google/callback') {
                    return Response.json({ error: 'invalid_grant' }, { status: 400 });
                }
                return Response.json({ id_token: tokenFor });
            }
            throw new Error(`unexpected fetch ${href}`);
        });
    });
    afterEach(() => vi.unstubAllGlobals());

    async function start() {
        const { GET } = await import('../src/pages/pro/google/index');
        const res: Response = await (GET as any)({ request: new Request('https://gameonpaper.com/pro/google') });
        const flowCookie = (res.headers.get('Set-Cookie') ?? '').split(';')[0];  // name=value, as the browser sends it back
        return { res, flowCookie, flow: parseGoogleFlow(flowCookie.split('=').slice(1).join('='))! };
    }
    async function callback(query: string, flowCookie: string | null) {
        const { GET } = await import('../src/pages/pro/google/callback');
        const url = new URL(`https://gameonpaper.com/pro/google/callback?${query}`);
        const c = createCollector();
        logged = c.events;
        return gopStorage.run(c, () => (GET as any)({ request: new Request(url, { headers: flowCookie ? { cookie: flowCookie } : {} }), url, locals }) as Promise<Response>);
    }
    const session = (res: Response) => (res.headers.getSetCookie?.() ?? [res.headers.get('Set-Cookie') ?? ''])
        .find((c) => c.startsWith(`${PRO_COOKIE}=`))?.split(';')[0].split('=').slice(1).join('=');

    test('start sends the browser to Google with PKCE, a nonce and this site\'s callback', async () => {
        const { res, flow } = await start();
        expect(res.status).toBe(302);
        const to = new URL(res.headers.get('Location')!);
        expect(to.origin + to.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
        expect(to.searchParams.get('client_id')).toBe(CLIENT);
        expect(to.searchParams.get('redirect_uri')).toBe('https://gameonpaper.com/pro/google/callback');
        expect(to.searchParams.get('code_challenge_method')).toBe('S256');
        expect(to.searchParams.get('state')).toBe(flow.state);
        expect(to.searchParams.get('nonce')).toBe(flow.nonce);
        expect(to.searchParams.get('code_challenge')).not.toContain(flow.verifier);
        expect(to.href).not.toContain('gop-secret');
        expect(res.headers.get('Set-Cookie')).toBe(`${flowCookieName(flow.state)}=${flow.state}.${flow.verifier}.${flow.nonce}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);
        expect(flowCookieName(flow.state)).toMatch(/^__Host-gop_pro_g_[\w-]{12}$/);
    });

    test('a verified Google address with an entitlement gets the same session as the magic link', async () => {
        const { flow, flowCookie } = await start();
        tokenFor = await idToken({ nonce: flow.nonce });
        const res = await callback(`code=good-code&state=${flow.state}`, flowCookie);
        expect(res.status).toBe(303);
        expect(res.headers.get('Location')).toBe('/pro');
        expect(await verifyProCookie(session(res), 'pro-secret')).toBe('coach@gmail.com');
        expect((await SESSION.get('pro:acct:coach@gmail.com', 'json'))?.providers?.google).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(res.headers.get('Set-Cookie')).toContain(`${flowCookieName(flow.state)}=; Path=/; Max-Age=0`);
        expect(unbounded).toEqual([]);  // both calls to Google carry a timeout
    });

    test('two tabs signing in at once both finish, in either order', async () => {
        const a = await start();
        const b = await start();
        const jar = `${a.flowCookie}; ${b.flowCookie}`;  // two cookies: neither replaced the other
        for (const tab of [b, a]) {
            tokenFor = await idToken({ nonce: tab.flow.nonce });
            const res = await callback(`code=good-code&state=${tab.flow.state}`, jar);
            expect(await verifyProCookie(session(res), 'pro-secret')).toBe('coach@gmail.com');
            // each clears only its own cookie
            expect(res.headers.get('Set-Cookie')).toContain(`${flowCookieName(tab.flow.state)}=; Path=/; Max-Age=0`);
            expect(res.headers.get('Set-Cookie')).not.toContain(flowCookieName((tab === a ? b : a).flow.state));
        }
        // a's verifier and nonce can't finish b's attempt
        tokenFor = await idToken({ nonce: a.flow.nonce });
        expect((await callback(`code=good-code&state=${b.flow.state}`, `${flowCookieName(b.flow.state)}=${a.flowCookie.split('=').slice(1).join('=')}`)).headers.get('Location')).toBe('/pro/login?err=google');
    });

    test('each ending leaves one sign-in log row: the customer by key, the reason when it failed', async () => {
        const who = await customerKey('coach@gmail.com');
        const row = (ok: boolean, reason: string | null, w: string | null) => ({ table: 'signin_log', row: { who: w, step: 'signin', method: 'google', ok, reason, ip_net: null } });
        const { flow, flowCookie } = await start();
        tokenFor = await idToken({ nonce: flow.nonce });
        await callback(`code=good-code&state=${flow.state}`, flowCookie);
        // with the funnel's 'Sign In' count, which carries the plan and nobody's key (utils/telemetry.ts featureEvent)
        expect(logged).toEqual([{ table: 'client_event', row: expect.objectContaining({ type: 'feature:pro', name: 'Sign In', ua: null, ip: null }) },
            row(true, null, who), { table: 'customer_seen', row: { who, source: 'signin' } }]);
        // a state with no flow cookie of its own (a crawler, a cross-site <img>): refused, and not logged
        await callback(`code=good-code&state=${'s'.repeat(43)}`, flowCookie);
        expect(logged).toEqual([]);
        await callback(`error=access_denied&state=${flow.state}`, flowCookie);
        expect(logged).toEqual([row(false, 'denied', null)]);
        // a cookie under this flow's name that is not this flow's
        await callback(`code=good-code&state=${flow.state}`, `${flowCookieName(flow.state)}=${'x'.repeat(43)}.v.n`);
        expect(logged).toEqual([row(false, 'state', null)]);
        const secret = secrets.GOOGLE_CLIENT_SECRET;
        delete secrets.GOOGLE_CLIENT_SECRET;
        await callback(`code=good-code&state=${flow.state}`, flowCookie);
        expect(logged).toEqual([row(false, 'not-configured', null)]);
        await callback(`code=good-code&state=${flow.state}`, null).finally(() => { secrets.GOOGLE_CLIENT_SECRET = secret; });
        expect(logged).toEqual([]);  // no flow cookie, no row, configured or not
        await callback(`code=other&state=${flow.state}`, flowCookie);
        expect(logged).toEqual([row(false, 'exchange', null)]);
        tokenFor = await idToken({ nonce: flow.nonce, email_verified: false });
        await callback(`code=good-code&state=${flow.state}`, flowCookie);
        expect(logged).toEqual([row(false, 'unverified', null)]);
        tokenFor = await idToken({ nonce: 'z'.repeat(43) });
        await callback(`code=good-code&state=${flow.state}`, flowCookie);
        expect(logged).toEqual([row(false, 'token', null)]);
        await SESSION.delete('pro:ent:coach@gmail.com');
        tokenFor = await idToken({ nonce: flow.nonce });
        await callback(`code=good-code&state=${flow.state}`, flowCookie);
        expect(logged).toEqual([row(false, 'no-entitlement', who)]);
        expect(JSON.stringify(logged)).not.toContain('coach');
    });

    test('no entitlement, no session', async () => {
        await SESSION.delete('pro:ent:coach@gmail.com');
        const { flow, flowCookie } = await start();
        tokenFor = await idToken({ nonce: flow.nonce });
        const res = await callback(`code=good-code&state=${flow.state}`, flowCookie);
        expect(res.headers.get('Location')).toBe('/pro/login?err=google-none');
        expect(session(res)).toBeUndefined();
        expect([...SESSION.m.keys()]).toEqual([]);  // nothing created
    });

    test('a forged state, a missing flow cookie, a refused or bad token: no session', async () => {
        const { flow, flowCookie } = await start();
        tokenFor = await idToken({ nonce: flow.nonce });
        for (const [why, q, c, want] of [
            ['state', `code=good-code&state=${'s'.repeat(43)}`, flowCookie, 'google'],
            ['no cookie', `code=good-code&state=${flow.state}`, null, 'google'],
            ['denied at Google', `error=access_denied&state=${flow.state}`, flowCookie, 'google'],
            ['bad code', `code=other&state=${flow.state}`, flowCookie, 'google'],
        ] as const) {
            const res = await callback(q, c);
            expect(res.headers.get('Location'), why).toBe(`/pro/login?err=${want}`);
            expect(session(res), why).toBeUndefined();
        }
        // a token minted for another attempt (its nonce), or another client
        for (const t of [await idToken({ nonce: 'z'.repeat(43) }), await idToken({ nonce: flow.nonce, aud: 'other' })]) {
            tokenFor = t;
            const res = await callback(`code=good-code&state=${flow.state}`, flowCookie);
            expect(res.headers.get('Location')).toBe('/pro/login?err=google');
            expect(session(res)).toBeUndefined();
        }
        tokenFor = await idToken({ nonce: flow.nonce, email_verified: false });
        expect((await callback(`code=good-code&state=${flow.state}`, flowCookie)).headers.get('Location')).toBe('/pro/login?err=google-address');
    });

    test('429 past the per-IP limit, before any call to Google', async () => {
        memEnv.PRO_LOGIN_RATE = { limit: async () => ({ success: false }) };
        const calls: string[] = [];
        vi.stubGlobal('fetch', async (input: RequestInfo | URL) => { calls.push(String(input)); return new Response('{}'); });
        try {
            const { flow, flowCookie } = await start();
            const res = await callback(`code=good-code&state=${flow.state}`, flowCookie);
            expect(res.status).toBe(429);
            expect(res.headers.get('Retry-After')).toBe('60');
            expect(calls).toEqual([]);
        } finally { delete memEnv.PRO_LOGIN_RATE; }
    });

    test('Google sign-in stays off until both secrets are set', async () => {
        const saved = secrets.GOOGLE_CLIENT_SECRET;
        delete secrets.GOOGLE_CLIENT_SECRET;
        try {
            const { res } = await start();
            expect(res.status).toBe(303);
            expect(res.headers.get('Location')).toBe('/pro/login');
            const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
            const { default: Login } = await import('../src/pages/pro/login.astro');
            expect(await container.renderToString(Login, { request: new Request('https://gameonpaper.com/pro/login'), locals })).not.toContain('pro-login-google');
        } finally { secrets.GOOGLE_CLIENT_SECRET = saved; }
        // and on any host whose callback is not registered at Google
        const { GET } = await import('../src/pages/pro/google/index');
        const dev: Response = await (GET as any)({ request: new Request('https://gop.example.workers.dev/pro/google') });
        expect(dev.headers.get('Location')).toBe('/pro/login');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Login } = await import('../src/pages/pro/login.astro');
        expect(await container.renderToString(Login, { request: new Request('http://localhost:4321/pro/login'), locals })).not.toContain('pro-login-google');
    }, 30_000);

    test('a callback without its flow cookie (a cross-site <img>) is refused before the IP limit is spent', async () => {
        let spent = 0;
        memEnv.PRO_LOGIN_RATE = { limit: async () => { spent++; return { success: true }; } };
        try {
            const res = await callback(`code=x&state=${'s'.repeat(43)}`, null);
            expect(res.headers.get('Location')).toBe('/pro/login?err=google');
            expect(spent).toBe(0);
        } finally { delete memEnv.PRO_LOGIN_RATE; }
    });
});

describe('sign-in email cooldown', () => {
    test('parallel claims for one address send one email, even when every read lands before any write', async () => {
        PRO_BUCKET.m.clear();
        PRO_BUCKET.lag = 20;
        try {
            const wins = await Promise.all(Array.from({ length: 5 }, () => claimLoginSend('coach@gmail.com')));
            expect(wins.filter(Boolean)).toHaveLength(1);
        } finally { PRO_BUCKET.lag = 0; }
        expect(await claimLoginSend('coach@gmail.com', Date.now() + 61_000)).toBe(true);  // the next minute
        // the markers are swept with the spent links
        const old = new Date(Date.now() - 2 * DAY);
        for (const [k, e] of PRO_BUCKET.m) PRO_BUCKET.m.set(k, { ...e, uploaded: old });
        expect(await sweepLoginMarkers()).toBe(4);  // and the day counter and the sign-in budget with them
    });
});

describe('/pro/login hardening', () => {
    const locals = { preview: true, pro: null } as any;
    afterEach(() => { delete memEnv.PRO_LOGIN_RATE; });

    async function login(init: RequestInit & { headers?: Record<string, string> }) {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Login } = await import('../src/pages/pro/login.astro');
        return container.renderToResponse(Login, { request: new Request('https://gameonpaper.com/pro/login', { method: 'POST', ...init }), locals });
    }

    test('shows Continue with Google next to the email form', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Login } = await import('../src/pages/pro/login.astro');
        const html = await container.renderToString(Login, { request: new Request('https://gameonpaper.com/pro/login'), locals });
        expect(html).toContain('id="pro-login-form"');
        expect(html).toContain('href="/pro/google"');
        expect(await container.renderToString(Login, { request: new Request('https://gameonpaper.com/pro/login?err=google-none'), locals }))
            .toContain('has no Game on Paper');
        // an inherited key is no message of ours
        expect(await container.renderToString(Login, { request: new Request('https://gameonpaper.com/pro/login?err=__proto__'), locals }))
            .toContain('That link or address did not work');
    }, 30_000);

    test('413 past the cap, by header or by the bytes themselves', async () => {
        const big = `email=${'a'.repeat(PRO_FORM_MAX_BYTES)}@example.edu`;
        expect((await login({ body: new URLSearchParams({ email: 'a'.repeat(PRO_FORM_MAX_BYTES) }) })).status).toBe(413);
        // a declared length past the cap is refused before a byte is read (undici won't set the header itself)
        const unread = { headers: new Headers({ 'content-length': String(PRO_FORM_MAX_BYTES + 1) }), get body(): never { throw new Error('read the body'); } };
        expect(await readSignInForm(unread as unknown as Request)).toBe('too-large');
        // a body that opens and stalls is given up on at the deadline, not awaited forever
        const stalled = new Request('https://gameonpaper.com/pro/login', {
            method: 'POST', body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('email=a')); } }),
            headers: { 'content-type': 'application/x-www-form-urlencoded' }, duplex: 'half',
        } as any);
        expect(await readSignInForm(stalled, 50)).toBeNull();
        // a streamed body with no Content-Length is read only up to the cap
        const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } });
        const res = await login({ body: stream, headers: { 'content-type': 'application/x-www-form-urlencoded' }, duplex: 'half' } as any);
        expect(res.status).toBe(413);
        expect([...SESSION.m.keys()].some((k) => k.startsWith('pro:tok:'))).toBe(false);
        // /pro/auth's POST is capped the same way
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Auth } = await import('../src/pages/pro/auth.astro');
        const auth = await container.renderToResponse(Auth, { request: new Request('https://gameonpaper.com/pro/auth', { method: 'POST', body: new URLSearchParams({ t: 'f'.repeat(PRO_FORM_MAX_BYTES) }) }), locals });
        expect(auth.status).toBe(413);
    }, 30_000);

    test('429 past the per-IP limit, keyed by the client IP', async () => {
        const seen: string[] = [];
        let left = 2;
        memEnv.PRO_LOGIN_RATE = { limit: async ({ key }: { key: string }) => { seen.push(key); return { success: left-- > 0 }; } };
        const send = () => login({ body: new URLSearchParams({ email: 'someone@example.edu' }), headers: { 'cf-connecting-ip': '203.0.113.9' } });
        expect((await send()).status).toBe(200);
        expect((await send()).status).toBe(200);
        const third = await send();
        expect(third.status).toBe(429);
        expect(third.headers.get('Retry-After')).toBe('60');
        expect(seen).toEqual(Array(3).fill('pro-login:203.0.113.9'));
        // a limiter outage fails open
        memEnv.PRO_LOGIN_RATE = { limit: async () => { throw new Error('down'); } };
        expect((await send()).status).toBe(200);
    }, 30_000);
});
