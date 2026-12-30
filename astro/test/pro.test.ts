import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// Game on Paper Pro (plan 2.1-3.6). Everything here runs on the synthetic fixtures
// in fixtures/pro/ (no real PFF value anywhere) and an in-memory KV; nothing touches
// R2, Resend or a real Worker.
vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret' } as Record<string, string>)[k],
}));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memEnv, PRO_BUCKET, SESSION } from './helpers/memKV';
import { onRequest } from '../src/middleware';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import {
    describeFilters, digestEntrants, digestText, filterBoard, formatOdds, formatProDelta, formatProMetric,
    formatUsd, mintProCookie, parseBoardFilters, PRO_COOKIE, PRO_TOKEN_TTL_S, proAllows, sortBoard, verifyProCookie, type BoardEntrant,
} from '../src/utils/pro';
import { claimDownload, claimLoginSend, createLoginToken, isProKey, latestBoard, matchTeams, proObject, readDownloadUsage, redeemLoginSession, redeemLoginToken, runProDigest, sweepLoginMarkers } from '../src/resources/pro';
import { PRO_AUTH_RETRY_S, ROLE_KINDS } from '../src/utils/pro';

const board: { entrants: BoardEntrant[] } = JSON.parse(readFileSync(new URL('./fixtures/pro/2026/portal/board.json', import.meta.url)).toString());
const DAY = 86_400_000;
const live = { tier: 'pro' as const, expires: new Date(Date.now() + 30 * DAY).toISOString(), addons: ['portal', 'dossier'] };
const analyst = { tier: 'analyst' as const, expires: new Date(Date.now() + 30 * DAY).toISOString() };
const lapsed = { tier: 'analyst', expires: new Date(Date.now() - DAY).toISOString() };
/** Spend `n` of a viewer's daily downloads (on JSON keys, so Analyst's PDF meter stays put). */
async function spend(viewer: any, n: number) {
    for (let i = 0; i < n; i++) if (!(await claimDownload(viewer, `pro/2026/players/${i}.json`))) throw new Error(`claim ${i} refused`);
}

beforeEach(async () => {
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    PRO_BUCKET.lag = 0;
    PRO_BUCKET.pageSize = Infinity;
    await SESSION.put('pro:ent:coach@example.edu', JSON.stringify(live));
    await SESSION.put('pro:ent:old@example.edu', JSON.stringify(lapsed));
    await SESSION.put('pro:ent:fan@example.com', JSON.stringify(analyst));
});
afterEach(() => vi.useRealTimers());

test('private report errors never log the key, parser excerpt or provider details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
        const key = 'pro/2026/portal/match/teams.json';
        await PRO_BUCKET.put(key, 'private report contents');
        expect(await proObject(key)).toBeNull();
        await PRO_BUCKET.put(key, '{}');
        expect(await matchTeams(2026)).toBeNull();
        expect(log.mock.calls).toEqual([['[pro] report read failed'], ['[pro] invalid report format']]);
    } finally {
        log.mockRestore();
    }
});

/** The middleware on one request: preview cookie and/or a gop_pro cookie for `email`. */
async function run(path: string, opts: { preview?: boolean; email?: string } = {}) {
    const cookies = [
        opts.preview ? `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}` : null,
        opts.email ? `${PRO_COOKIE}=${await mintProCookie(opts.email, 'pro-secret')}` : null,
    ].filter(Boolean).join('; ');
    const locals: Record<string, any> = {};
    let rewrittenTo: string | undefined = 'never-called';
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { headers: cookies ? { cookie: cookies } : {} }),
        locals,
        cache: { set: () => {} },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    const res: Response = await (onRequest as any)(ctx, async (to?: string) => { rewrittenTo = to; return new Response('ok'); });
    return { res, locals, rewrittenTo };
}

describe('the middleware gate', () => {
    test("flag off: every Pro path and /pricing is the site's 404, even with an entitlement", async () => {
        for (const p of ['/pro', '/pro/players/1', '/pro/portal', '/pro/methodology', '/pro/login', '/pro/file/pro/2026/players/1.pdf', '/pro/compare', '/pro/export', '/pricing']) {
            expect((await run(p, { email: 'coach@example.edu' })).rewrittenTo, p).toBe('/404');
        }
        // and nothing near it moves
        for (const p of ['/', '/players/4433971', '/production', '/pricingx']) {
            expect((await run(p)).rewrittenTo, p).toBeUndefined();
        }
    });

    test('no cookie: pages go to /pricing, files get a bare 403', async () => {
        for (const p of ['/pro', '/pro/players/1', '/pro/portal']) {
            const { res } = await run(p, { preview: true });
            expect(res.status, p).toBe(302);
            expect(res.headers.get('Location'), p).toBe('/pricing');
            expect(res.headers.get('Cache-Control'), p).toBe('no-store');
        }
        for (const p of ['/pro/file/pro/2026/players/1.pdf', '/pro/export']) {
            const file = await run(p, { preview: true });
            expect(file.res.status, p).toBe(403);
            expect(file.res.headers.get('Location'), p).toBeNull();
        }
        expect((await run('/pro/compare', { preview: true })).res.status).toBe(302);
        // the open ones render for anyone the flag lets in
        for (const p of ['/pro/login', '/pro/methodology', '/pricing']) {
            expect((await run(p, { preview: true })).rewrittenTo, p).toBeUndefined();
        }
    });

    test('an expired entitlement, an unknown address or a forged cookie is no entitlement', async () => {
        for (const email of ['old@example.edu', 'nobody@example.edu']) {
            const { res, locals } = await run('/pro/players/1', { preview: true, email });
            expect(res.status, email).toBe(302);
            expect(locals.pro, email).toBeNull();
        }
        const forged = await mintProCookie('coach@example.edu', 'wrong-secret');
        expect(await verifyProCookie(forged, 'pro-secret')).toBeNull();
        const expired = await mintProCookie('coach@example.edu', 'pro-secret', Math.floor(Date.now() / 1000) - 31 * 86400);
        expect(await verifyProCookie(expired, 'pro-secret')).toBeNull();
        // the address is signed: swapping it in a good cookie breaks the signature
        const good = await mintProCookie('old@example.edu', 'pro-secret');
        const [v, exp, , sig] = good.split('.');
        expect(await verifyProCookie([v, exp, btoa('coach@example.edu').replace(/=+$/, ''), sig].join('.'), 'pro-secret')).toBeNull();
    });

    test('a live entitlement renders, uncacheable, with locals.pro resolved', async () => {
        const { res, locals, rewrittenTo } = await run('/pro/players/1', { preview: true, email: 'coach@example.edu' });
        expect(rewrittenTo).toBeUndefined();
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(locals.pro).toMatchObject({ email: 'coach@example.edu', tier: 'pro' });
        // a public page pays no KV read and gets no locals.pro
        expect((await run('/players/4433971', { email: 'coach@example.edu' })).locals.pro).toBeUndefined();
    });
});

describe('the magic link', () => {
    // two browsers' gop_pro_auth nonces
    const A = 'a'.repeat(64);
    const B = 'b'.repeat(64);

    test('a token works once', async () => {
        const t = await createLoginToken('coach@example.edu');
        expect(await redeemLoginToken(t, A)).toBe('coach@example.edu');
        expect(await redeemLoginToken(t, B)).toBeNull();  // another browser: spent
        expect(await redeemLoginToken('not-a-token', A)).toBeNull();
        const u = await createLoginToken('coach@example.edu');
        expect(await redeemLoginToken(u, null)).toBeNull();  // no nonce, no spend
        expect(await redeemLoginToken(u, A)).toBe('coach@example.edu');
        // the marker is keyed by a hash: no token and no address in the bucket
        for (const [k, e] of PRO_BUCKET.m) {
            expect(k).toMatch(/^auth\/tok\/[0-9a-f]{64}\.json$/);
            expect(k + e.v).not.toContain(t);
            expect(e.v).not.toContain('coach@');
        }
    });

    test('a token carries the page to return to; one past what KV metadata holds is left out, never a failed link', async () => {
        const kept = await redeemLoginSession(await createLoginToken('coach@example.edu', '/search/seasons?a=1'), A);
        expect(kept).toMatchObject({ email: 'coach@example.edu', next: '/search/seasons?a=1' });
        const long = await redeemLoginSession(await createLoginToken('coach@example.edu', '/x?' + 'a'.repeat(1020)), A);
        expect(long!.email).toBe('coach@example.edu');
        expect(long!.next).toBeUndefined();
        expect((await redeemLoginSession(await createLoginToken('coach@example.edu'), A))!.next).toBeUndefined();
    });

    test('a token dies after 15 minutes', async () => {
        vi.useFakeTimers({ now: Date.now() });
        const t = await createLoginToken('coach@example.edu');
        vi.setSystemTime(Date.now() + PRO_TOKEN_TTL_S * 1000 + 1);
        expect(await redeemLoginToken(t, A)).toBeNull();
    });

    test('one spend across locations: two browsers at once, exactly one signs in', async () => {
        const t = await createLoginToken('coach@example.edu');
        PRO_BUCKET.lag = 20;  // both read before either writes, as two PoPs can
        const got = await Promise.all([A, B, 'c'.repeat(64)].map((n) => redeemLoginToken(t, n)));
        expect(got.filter(Boolean)).toEqual(['coach@example.edu']);
    });

    test('retry window: the same browser may finish again for PRO_AUTH_RETRY_S, nobody else', async () => {
        const t = await createLoginToken('coach@example.edu');
        const at = Date.now();
        expect(await redeemLoginToken(t, A, at)).toBe('coach@example.edu');
        expect(await redeemLoginToken(t, B, at + 1000)).toBeNull();
        expect(await redeemLoginToken(t, A, at + 60_000)).toBe('coach@example.edu');  // the lost response, retried
        expect(await redeemLoginToken(t, A, at + PRO_AUTH_RETRY_S * 1000)).toBe('coach@example.edu');
        expect(await redeemLoginToken(t, A, at + PRO_AUTH_RETRY_S * 1000 + 1)).toBeNull();
    });

    test('the daily sweep drops markers older than a day and keeps fresh ones', async () => {
        await redeemLoginToken(await createLoginToken('coach@example.edu'), A);
        await redeemLoginToken(await createLoginToken('coach@example.edu'), A);
        await PRO_BUCKET.put('quota/dl/x.json', '{}');
        const [old] = [...PRO_BUCKET.m.keys()];
        PRO_BUCKET.m.get(old)!.uploaded = new Date(Date.now() - 86_400_000 - 1);
        expect(await sweepLoginMarkers()).toBe(1);
        expect(PRO_BUCKET.m.has(old)).toBe(false);
        expect(PRO_BUCKET.m.size).toBe(2);  // the fresh marker and the quota counter stay
    });

    test('the sweep follows the cursor past a truncated listing', async () => {
        const stale = new Date(Date.now() - 86_400_000 - 1);
        for (let i = 0; i < 7; i++) PRO_BUCKET.m.set(`auth/tok/${i}.json`, { v: '{}', etag: `s${i}`, uploaded: i === 3 ? new Date() : stale });
        PRO_BUCKET.pageSize = 2;
        expect(await sweepLoginMarkers()).toBe(6);
        expect([...PRO_BUCKET.m.keys()]).toEqual(['auth/tok/3.json']);
    });

    test('/pro/auth: a GET (an email scanner) spends nothing; the POST sets a cookie once', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Auth } = await import('../src/pages/pro/auth.astro');
        const t = await createLoginToken('coach@example.edu');
        const locals = { preview: true, pro: null } as any;
        for (let i = 0; i < 2; i++) {
            const html = await container.renderToString(Auth, { request: new Request(`https://gameonpaper.com/pro/auth?t=${t}`), locals });
            expect(html).toContain('id="pro-auth-form"');
            expect(html).toContain(`value="${t}"`);
        }
        expect(SESSION.m.has(`pro:tok:${t}`)).toBe(true);
        expect(PRO_BUCKET.m.size).toBe(0);  // a GET writes nothing anywhere
        // the token is in this page's URL: its POST must not carry it as a Referer into request_log
        const page = await container.renderToResponse(Auth, { request: new Request(`https://gameonpaper.com/pro/auth?t=${t}`), locals });
        expect(page.headers.get('Referrer-Policy')).toBe('no-referrer');
        // nor may analytics send that URL to a third party
        expect(await page.text()).not.toContain('plausible.io');
        // the GET hands this browser a nonce, and keeps one it already has
        const set = page.headers.get('Set-Cookie') ?? '';
        expect(set).toMatch(/^__Host-gop_pro_auth=[0-9a-f]{64}; Path=\/; Max-Age=900; HttpOnly; Secure; SameSite=Lax$/);
        const nonce = set.split(';')[0].split('=')[1];
        const kept = await container.renderToResponse(Auth, { request: new Request(`https://gameonpaper.com/pro/auth?t=${t}`, { headers: { cookie: `__Host-gop_pro_auth=${nonce}` } }), locals });
        expect(kept.headers.get('Set-Cookie')).toBeNull();
        const post = (n: string | null) => container.renderToResponse(Auth, {
            request: new Request('https://gameonpaper.com/pro/auth', { method: 'POST', body: new URLSearchParams({ t }), headers: n ? { cookie: `__Host-gop_pro_auth=${n}` } : {} }), locals,
        });
        expect((await post(null)).headers.get('Location')).toBe('/pro/login?err=1');  // no nonce: nothing spent
        expect(PRO_BUCKET.m.size).toBe(0);
        const first = await post(nonce);
        expect(first.status).toBe(303);
        expect(first.headers.get('Location')).toBe('/pro');
        const cookie = (first.headers.get('Set-Cookie') ?? '').split(';')[0].split('=').slice(1).join('=');
        expect(await verifyProCookie(cookie, 'pro-secret')).toBe('coach@example.edu');
        // the sign-in method is recorded for /account
        expect((await SESSION.get('pro:acct:coach@example.edu', 'json'))?.providers?.email).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        // its response lost, the same browser presses Sign in again and finishes
        expect((await post(nonce)).headers.get('Location')).toBe('/pro');
        // another browser with the same link does not
        const other = await post('d'.repeat(64));
        expect(other.headers.get('Location')).toBe('/pro/login?err=1');
        expect(other.headers.get('Set-Cookie')).toBeNull();
        // a link with no token says so and offers a new one
        expect(await container.renderToString(Auth, { request: new Request('https://gameonpaper.com/pro/auth'), locals }))
            .toContain('href="/pro/login"');
    }, 30_000);

    test('/pro/login mails only an entitled address and answers the same either way', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Login } = await import('../src/pages/pro/login.astro');
        const post = (email: string) => container.renderToString(Login, {
            request: new Request('https://gameonpaper.com/pro/login', { method: 'POST', body: new URLSearchParams({ email }) }),
            locals: { preview: true, pro: null } as any,
        });
        const tokens = () => [...SESSION.m.keys()].filter((k) => k.startsWith('pro:tok:')).length;
        const yes = await post('Coach@Example.edu ');
        expect(tokens()).toBe(1);
        const no = await post('stranger@example.edu');
        expect(tokens()).toBe(1);
        for (const html of [yes, no]) expect(html).toContain('id="pro-login-sent"');
    }, 30_000);
});

describe('/pro/file', () => {
    test('403 without an entitlement, the bytes with one, 404 for a key outside pro/', async () => {
        const { GET } = await import('../src/pages/pro/file/[...key]');
        const key = 'pro/2026/portal/board.csv';
        expect((await (GET as any)({ params: { key }, locals: { pro: null } })).status).toBe(403);
        const ok: Response = await (GET as any)({ params: { key }, locals: { pro: { email: 'coach@example.edu', ...live } } });
        expect(ok.status).toBe(200);
        expect(ok.headers.get('Content-Type')).toContain('text/csv');
        expect(ok.headers.get('Cache-Control')).toBe('no-store');
        expect((await ok.text()).split('\n')[0]).toContain('pass_EPAplay_band_mid');
        for (const bad of ['pro/../secrets.json', 'other/x.json', 'pro/2026/players/1.exe', 'pro//x.pdf', 'pro/2026/players/1.json', 'pro/2026/players/1.pff.json', 'pro/2026/players/1.pff.csv', 'pro/2026/players/1.x.pdf']) expect(isProKey(bad), bad).toBe(false);
        // the PFF report is a servable key (its tier gate is proRequirement's)
        expect(isProKey('pro/2026/players/1.pff.pdf')).toBe(true);
        // the route checks the tier itself: a Pro viewer is refused the report even past the middleware
        const pff = { key: 'pro/2026/players/1.pff.pdf' };
        expect((await (GET as any)({ params: pff, locals: { pro: { email: 'coach@example.edu', ...live, tier: 'pro' } } })).status).toBe(403);
        expect((await (GET as any)({ params: pff, locals: { pro: { email: 'coach@example.edu', ...live, tier: 'program' } } })).status).not.toBe(403);
        const missing: Response = await (GET as any)({ params: { key: 'pro/2026/players/999.pdf' }, locals: { pro: { email: 'a@b.co', ...live } } });
        expect(missing.status).toBe(404);
        // a profile's JSON exists (and holds PFF arrays) but is never a download
        const json: Response = await (GET as any)({ params: { key: 'pro/2026/players/1.json' }, locals: { pro: { email: 'a@b.co', ...live } } });
        expect(json.status).toBe(404);
        // at the cap: a 429, after closing the opened object's body
        const full = { email: 'full@example.edu', ...live };
        await spend(full, 150);
        expect((await (GET as any)({ params: { key }, locals: { pro: full } })).status).toBe(429);
    }, 30_000);
});

describe('licensed downloads', () => {
    const key = 'pro/2026/portal/board.csv';
    const download = async (name: string) => {
        const { GET } = await import('../src/pages/pro/file/[...key]');
        return (GET as any)({ params: { key: name }, locals: { pro: { email: 'coach@example.edu', ...live } } });
    };
    test('a misplaced PFF report cannot inherit the portal or dossier add-on', async () => {
        for (const name of ['pro/2026/portal/list.pff.pdf', 'pro/coaches/report.pff.pdf', 'pro/2026/players/missing.pff.pdf']) {
            expect(isProKey(name)).toBe(false);
            expect((await download(name)).status).toBe(403);
        }
        expect(PRO_BUCKET.m.size).toBe(0);
    });
    test('HEAD checks metadata without opening the report or consuming quota', async ({ onTestFinished }) => {
        const { GET } = await import('../src/pages/pro/file/[...key]');
        const request = new Request('https://gameonpaper.com/pro/file/' + key, { method: 'HEAD' });
        const get = vi.spyOn(PRO_BUCKET, 'get');
        const head = vi.spyOn(PRO_BUCKET, 'head');
        onTestFinished(() => { get.mockRestore(); head.mockRestore(); });
        const pro = { email: 'coach@example.edu', ...live };
        const probe = (viewer: unknown, name = key) => (GET as any)({ params: { key: name }, request, locals: { pro: viewer } });
        expect((await probe(analyst)).status).toBe(403);
        expect(head).not.toHaveBeenCalled();
        const bytes = readFileSync(new URL('./fixtures/pro/2026/portal/board.csv', import.meta.url));
        await PRO_BUCKET.put(key, bytes.toString());
        const response = await probe(pro);
        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Disposition')).toContain('2026-portal-board.csv');
        expect(response.headers.get('Content-Type')).toContain('text/csv');
        expect(response.headers.get('Content-Length')).toBe(String(bytes.byteLength));
        expect(response.body).toBeNull();
        expect(head).toHaveBeenCalledExactlyOnceWith(key);
        expect((await probe(pro, 'pro/2026/portal/absent.csv')).status).toBe(404);
        await PRO_BUCKET.put(key, '');
        expect((await probe(pro)).status).toBe(503);
        head.mockResolvedValueOnce({ key: 'wrong', size: 10, etag: 'v', uploaded: new Date() });
        expect((await probe(pro)).status).toBe(503);
        expect(get).not.toHaveBeenCalled();
        expect([...PRO_BUCKET.m.keys()]).toEqual([key]);
    });
    test('ambiguous quota acknowledgments do not retry the debit or return the report', async () => {
        const put = vi.spyOn(PRO_BUCKET, 'put').mockResolvedValueOnce({ key: 'another counter', etag: 'v', size: 1 });
        try {
            const response = await download(key);
            expect(response.status).toBe(503);
            expect(await response.text()).toBe('Report unavailable');
            expect(put).toHaveBeenCalledTimes(1);
        } finally { put.mockRestore(); }
    });
    test('a correct key and new version cannot confirm a short download counter write', async ({ onTestFinished }) => {
        const put = vi.spyOn(PRO_BUCKET, 'put').mockImplementationOnce(async (path) => ({ key: path, etag: 'fresh', size: 1 }));
        onTestFinished(() => { put.mockRestore(); });
        expect((await download(key)).status).toBe(503);
        expect(put).toHaveBeenCalledTimes(1);
    });
    test('a download debit committed before a transport error stays single and releases no file', async ({ onTestFinished }) => {
        const write = PRO_BUCKET.put.bind(PRO_BUCKET);
        const put = vi.spyOn(PRO_BUCKET, 'put').mockImplementationOnce(async (...args) => {
            await write(...args);
            throw Object.assign(new Error('transport error after 429 ms'), { status: 500 });
        });
        onTestFinished(() => { put.mockRestore(); });
        const response = await download(key);
        expect(response.status).toBe(503);
        expect(response.headers.has('Content-Disposition')).toBe(false);
        expect(put).toHaveBeenCalledTimes(1);
        expect(await readDownloadUsage('coach@example.edu')).toEqual({ today: 1, pdfs: 0 });
    });
    test('an echoed counter version is not a second download receipt', async ({ onTestFinished }) => {
        const viewer = { email: 'coach@example.edu', ...live } as any;
        await spend(viewer, 1);
        const [path, { etag }] = [...PRO_BUCKET.m.entries()][0];
        const put = vi.spyOn(PRO_BUCKET, 'put').mockResolvedValueOnce({ key: path, etag, size: 1 });
        onTestFinished(() => { put.mockRestore(); });
        expect((await download(key)).status).toBe(503);
        expect(put).toHaveBeenCalledTimes(1);
    });
    test('a previously opened report cannot consume a second download', async () => {
        const body = new ReadableStream();
        const reader = body.getReader();
        const get = vi.spyOn(PRO_BUCKET, 'get').mockResolvedValueOnce({ key, size: 75, body } as any);
        try {
            expect((await download(key)).status).toBe(503);
            expect(PRO_BUCKET.m.size).toBe(0);
        } finally {
            reader.releaseLock();
            await body.cancel();
            get.mockRestore();
        }
    });
    test.each([false, true])('the full report streams with one quota claim (explicit range %s)', async (explicitRange) => {
        const bytes = readFileSync(new URL('./fixtures/pro/2026/portal/board.csv', import.meta.url));
        const body = new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } });
        const range = explicitRange ? { offset: 0, length: bytes.byteLength } : undefined;
        const get = vi.spyOn(PRO_BUCKET, 'get').mockResolvedValueOnce({ key, size: bytes.length, body, range } as any);
        try {
            const response: Response = await download(key);
            expect(response.status).toBe(200);
            expect(response.headers.get('Content-Disposition')).toContain('2026-portal-board.csv');
            expect(response.headers.get('Content-Length')).toBe(String(bytes.byteLength));
            expect(await response.text()).toBe(bytes.toString());
            const [claim] = [...PRO_BUCKET.m.values()];
            expect(JSON.parse(claim.v).n).toBe(1);
        } finally {
            get.mockRestore();
        }
    });
    test('a disconnect while opening the file closes it before claiming quota', async ({ onTestFinished }) => {
        const { GET } = await import('../src/pages/pro/file/[...key]');
        const bytes = readFileSync(new URL('./fixtures/pro/2026/portal/board.csv', import.meta.url));
        const controller = new AbortController();
        const request = new Request('https://gameonpaper.com/pro/file/' + key, { signal: controller.signal });
        const cancel = vi.fn();
        const get = vi.spyOn(PRO_BUCKET, 'get');
        onTestFinished(() => get.mockRestore());
        get.mockImplementationOnce(async () => {
            controller.abort();
            return { key, size: bytes.length, body: new ReadableStream({ cancel }) } as any;
        });
        const pro = { email: 'coach@example.edu', ...live };
        const response = await (GET as any)({ params: { key }, request, locals: { pro } });
        expect(response.status).toBe(499);
        expect(cancel).toHaveBeenCalledOnce();
        expect(PRO_BUCKET.m.size).toBe(0);
    });
    test('a partial report cannot consume quota or be presented as a full download', async ({ onTestFinished }) => {
        const bytes = readFileSync(new URL('./fixtures/pro/2026/portal/board.csv', import.meta.url));
        const get = vi.spyOn(PRO_BUCKET, 'get');
        onTestFinished(() => get.mockRestore());
        for (const range of [{ offset: 1, length: bytes.length }, { offset: 0, length: bytes.length - 1 }, { suffix: 3 }]) {
            const cancel = vi.fn();
            const body = new ReadableStream({ cancel });
            get.mockResolvedValueOnce({ key, size: bytes.byteLength, range, body } as any);
            expect((await download(key)).status).toBe(503);
            expect(cancel).toHaveBeenCalledOnce();
        }
        expect(PRO_BUCKET.m.size).toBe(0);
    });
    test('bad metadata and storage failures close the stream without returning private details', async () => {
        const get = vi.spyOn(PRO_BUCKET, 'get');
        try {
            for (const meta of [{ key, size: 0 }, { key: 'private', size: 75 }, { key, size: 75 }]) {
                const cancel = vi.fn();
                get.mockResolvedValueOnce({ ...meta, body: new ReadableStream({ cancel }) } as any);
                if (meta.key === key && meta.size) get.mockRejectedValueOnce(new Error('private quota details'));
                const response = await download(key);
                expect(response.status).toBe(503);
                expect(response.headers.get('Cache-Control')).toBe('no-store');
                expect(await response.text()).toBe('Report unavailable');
                expect(cancel).toHaveBeenCalledOnce();
            }
            expect(get).toHaveBeenCalledTimes(4);
            expect(PRO_BUCKET.m.size).toBe(0);
        } finally {
            get.mockRestore();
        }
    });
});

describe('formatting follows the contract', () => {
    test('EPA signed 2 dp, rates as 1-dp percents, deltas in points, PFF rates already percents', () => {
        expect(formatProMetric('pass_EPAplay', 0.2593)).toBe('+0.26');
        expect(formatProMetric('rush_EPAplay', -0.0495)).toBe('-0.05');
        expect(formatProMetric('pass_comppct', 0.6634)).toBe('66.3%');
        expect(formatProMetric('pass_success', null)).toBe('—');
        expect(formatProDelta('rec_catchpct', 0.063)).toBe('+6.3 pts');
        expect(formatProDelta('rec_EPAplay', 0.12)).toBe('+0.12');
        expect(formatProDelta('rec_EPAplay', null)).toBe('—');
    });
});

describe('the portal board', () => {
    test('filters by position and by a band floor on one metric, and sorts', () => {
        const qbs = filterBoard(board.entrants, parseBoardFilters(new URLSearchParams('pos=qb')));
        expect(qbs.length).toBeGreaterThan(0);
        expect(qbs.every((e) => e.position === 'QB')).toBe(true);
        const f = parseBoardFilters(new URLSearchParams('metric=rec_EPAplay&min=50'));
        const strong = filterBoard(board.entrants, f);
        expect(strong.length).toBeGreaterThan(0);
        expect(strong.every((e) => e.band_mid.rec_EPAplay >= 50)).toBe(true);
        const sorted = sortBoard(strong, 'band', 'rec_EPAplay').map((e) => e.band_mid.rec_EPAplay);
        expect(sorted).toEqual(sorted.toSorted((a, b) => b - a));
        const names = sortBoard(board.entrants, 'name').map((e) => e.name);
        expect(names).toEqual(names.toSorted());
        // nulls last whichever way a column runs
        const stars = sortBoard(board.entrants, 'stars').map((e) => e.stars);
        expect(stars.slice(stars.indexOf(null))).toEqual(stars.filter((s) => s === null));
        // junk never becomes a filter
        expect(parseBoardFilters(new URLSearchParams('pos=<script>&metric=evil&min=500'))).toEqual({});
        expect(parseBoardFilters(new URLSearchParams('min=50'))).toEqual({});
    });

    test("between windows the last cycle's board shows, and its season says which", async () => {
        expect((await latestBoard(2026))?.season).toBe(2026);   // this cycle's board exists: it wins
        const prior = await latestBoard(2027);                   // no 2027 board yet: last cycle's
        expect(prior?.season).toBe(2026);
        expect(prior?.board.entrants.length).toBe(board.entrants.length);
        expect(await latestBoard(2030)).toBeNull();
    });

    test('saved filters cannot be changed with a different live add-on', async () => {
        const { POST } = await import('../src/pages/pro/board');
        const key = 'pro:filters:coach@example.edu';
        await SESSION.put(key, JSON.stringify({ pos: 'WR' }));
        const res = await (POST as any)({
            request: new Request('https://gameonpaper.com/pro/board', { method: 'POST', body: new URLSearchParams({ action: 'filters', pos: 'QB' }) }),
            locals: { pro: { email: 'coach@example.edu', ...live, addons: ['dossier'] } },
        });
        expect(res.status).toBe(403);
        expect(await SESSION.get(key, 'json')).toEqual({ pos: 'WR' });
    });

    test('between portal windows a stale form cannot subscribe, but stopping remains available', async () => {
        const { POST } = await import('../src/pages/pro/board');
        const pro = { email: 'coach@example.edu', ...live };
        const filters = 'pro:filters:' + pro.email;
        await SESSION.put(filters, JSON.stringify({ pos: 'WR' }));
        const post = (params: string) => (POST as any)({
            request: new Request('https://gameonpaper.com/pro/board', { method: 'POST', body: new URLSearchParams(params) }), locals: { pro },
        });
        expect((await post('action=filters&pos=QB')).status).toBe(409);
        for (const query of ['league=nfl', 'league=cfb&league=mbb', 'action=filters']) {
            expect((await post('action=clear-filters&' + query)).status).toBe(400);
        }
        expect(await SESSION.get(filters, 'json')).toEqual({ pos: 'WR' });
        expect((await post('action=clear-filters')).status).toBe(303);
        expect(await SESSION.get(filters)).toBeNull();
    });

    test('an ambiguous or stale opt-in cannot silently widen a saved digest', async ({ onTestFinished }) => {
        memEnv.PRO_DIGEST_ENABLED = '1';
        onTestFinished(() => { delete memEnv.PRO_DIGEST_ENABLED; });
        const { POST } = await import('../src/pages/pro/board');
        const pro = { email: 'coach@example.edu', ...live };
        const filters = 'pro:filters:' + pro.email;
        await SESSION.put(filters, JSON.stringify({ pos: 'WR' }));
        const post = (body: string) => (POST as any)({
            request: new Request('https://gameonpaper.com/pro/board', { method: 'POST', body: new URLSearchParams(body) }), locals: { pro },
        }) as Promise<Response>;
        for (const query of ['pos=WR&pos=QB', 'pos=1', 'position=QB', 'metric=retired', 'metric=constructor', 'min=35',
            'metric=rec_EPAplay&min=101', 'metric=rec_EPAplay&min=50&min=0', 'metric=rec_EPAplay&min=+']) {
            const response = await post('action=filters&' + query);
            expect(response.status, query).toBe(400);
            expect(response.headers.get('Cache-Control')).toBe('no-store');
            expect(await SESSION.get(filters, 'json')).toEqual({ pos: 'WR' });
        }
        expect((await post('action=clear-filters&metric=retired')).status).toBe(303);
        expect(await SESSION.get(filters)).toBeNull();
        expect((await post('action=filters')).status).toBe(303);
        expect(await SESSION.get(filters, 'json')).toEqual({});
    });

    test('Save and the digest filters land in KV and come back to the board view', async ({ onTestFinished }) => {
        memEnv.PRO_DIGEST_ENABLED = '1';
        onTestFinished(() => { delete memEnv.PRO_DIGEST_ENABLED; });
        const { POST } = await import('../src/pages/pro/board');
        const pro = { email: 'coach@example.edu', ...live };
        const post = (body: Record<string, string>) => (POST as any)({
            request: new Request('https://gameonpaper.com/pro/board', { method: 'POST', body: new URLSearchParams(body) }), locals: { pro },
        }) as Promise<Response>;
        const r = await post({ action: 'add', key: '2', back: '/pro/portal?pos=WR' });
        expect(r.status).toBe(303);
        expect(r.headers.get('Location')).toBe('/pro/portal?pos=WR');
        await post({ action: 'add', key: '2', back: 'https://evil.example/' }).then((x) => expect(x.headers.get('Location')).toBe('/pro/portal'));
        expect(await SESSION.get('pro:board:coach@example.edu', 'json')).toEqual(['2']);
        await post({ action: 'filters', pos: 'WR', metric: 'rec_EPAplay', min: '50', back: '/pro/portal' });
        expect(await SESSION.get('pro:filters:coach@example.edu', 'json')).toEqual({ pos: 'WR', metric: 'rec_EPAplay', min: 50 });
        await post({ action: 'remove', key: '2' });
        expect(await SESSION.get('pro:board:coach@example.edu', 'json')).toEqual([]);
        expect((await (POST as any)({ request: new Request('https://x/'), locals: { pro: null } })).status).toBe(403);
    });
});

describe('the portal digest', () => {
    test("yesterday's entrants that match, in words, and nothing when nothing matches", () => {
        const f = { pos: 'WR', metric: 'rec_EPAplay', min: 50 };
        const rows = digestEntrants(board.entrants, '2026-12-02', '2026-12-03', f);
        // best band first; Entrant 20 has no profile, so no link line
        expect(rows.map((e) => e.name)).toEqual(['Fixture Entrant 20', 'Fixture Receiver']);
        const text = digestText(rows, f, 'https://gameonpaper.com')!;
        expect(text.split('\n')[0]).toBe('2 new portal entrants match your filters (WR, EPA per target band 50+).');
        expect(text).toContain('- Fixture Entrant 20: WR, Northern Fixture, entered 2026-12-02, band 97\n- Fixture Receiver');
        expect(text).toContain('- Fixture Receiver: WR, Fixture Tech, entered 2026-12-02, band 78\n  https://gameonpaper.com/pro/players/2');
        expect(text).toContain('Not a valuation.');
        expect(digestText(digestEntrants(board.entrants, '2027-01-01', '2027-01-02', f), f, 'https://gameonpaper.com')).toBeNull();
        expect(describeFilters({})).toBe('All positions');
    });

    test('a stale stored filter cannot become a broader email, but an explicit empty selection is valid', async () => {
        const send = vi.fn(async () => true);
        const run = () => runProDigest('2026-12-01', '2026-12-10', 'https://gameonpaper.com', send);
        for (const f of [{ position: 'WR' }, { metric: 'retired', min: 90 }, { min: 30 }, { pos: ['WR'] }, true, []]) {
            await SESSION.put('pro:filters:coach@example.edu', JSON.stringify(f));
            expect(await run()).toBe(0);
        }
        await SESSION.put('pro:filters:coach@example.edu', '{');
        expect(await run()).toBe(0);
        expect(send).not.toHaveBeenCalled();
        await SESSION.put('pro:filters:coach@example.edu', '{}');
        expect(await run()).toBe(1);
    });

    test('runs over saved filters for live entitlements only, and the dry run sends nothing real', async () => {
        await SESSION.put('pro:filters:coach@example.edu', JSON.stringify({ pos: 'WR' }));
        await SESSION.put('pro:filters:old@example.edu', JSON.stringify({ pos: 'WR' }));
        await SESSION.put('pro:filters:fan@example.com', JSON.stringify({ pos: 'WR' }));
        await SESSION.put('pro:filters:dossier@example.edu', JSON.stringify({ pos: 'WR' }));
        await SESSION.put('pro:ent:dossier@example.edu', JSON.stringify({ ...live, addons: ['dossier'] }));
        const sent: { to: string; text: string }[] = [];
        const n = await runProDigest('2026-12-01', '2026-12-10', 'https://gameonpaper.com', async (m) => (sent.push(m), true));
        expect(n).toBe(1);
        expect(sent.map((m) => m.to)).toEqual(['coach@example.edu']);
        expect(sent[0].text).toContain('Fixture Receiver');
    });
});

describe('the pages', () => {
    const pro = { email: 'coach@example.edu', ...live };
    const render = async (file: string, url: string, params: Record<string, string> = {}, viewer: unknown = pro) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import(/* @vite-ignore */ file);
        return container.renderToString(Page, { params, request: new Request(`https://gameonpaper.com${url}`), locals: { preview: true, pro: viewer } as any });
    };

    test('the profile: bands, sample, change, PFF, volume, every note and the PDF link', async () => {
        const html = await render('../src/pages/pro/players/[id].astro', '/pro/players/1', { id: '1' });
        expect(html).toContain('Fixture Player');
        expect(html).toContain('href="/pro/file/pro/2026/players/1.pdf"');
        const row = html.split('data-metric="pass_EPAplay"')[1].split('</tr>')[0];
        expect(row).toContain('+0.26');
        expect(row).toContain('301 pass plays');
        expect(row).toContain('64 to 97');
        expect(html).toContain('id="pro-pff-table"');
        expect(html).toContain('Passing grade');
        // owner NQ1: percentiles only on screen, even from an artifact that still carries raw values
        const pff = html.split('id="pro-pff-table"')[1].split('</table>')[0];
        expect(pff).not.toMatch(/>\s*70(\.0)?\s*</);
        expect(html).not.toContain('id="pro-pff-pdf"'); // a Pro-tier viewer gets no PFF report
        const program = await render('../src/pages/pro/players/[id].astro', '/pro/players/1', { id: '1' }, { ...pro, tier: 'program' });
        expect(program).toContain('href="/pro/file/pro/2026/players/1.pff.pdf"');
        expect(html).toContain('Below the qualifying sample for at least one metric');
        // the second fixture: a no-band metric, a rate change in points, no PFF panel, both notes
        const wr = await render('../src/pages/pro/players/[id].astro', '/pro/players/2', { id: '2' });
        expect(wr.split('data-metric="rush_EPAplay"')[1].split('</tr>')[0]).toContain('no band');
        expect(wr.split('data-metric="rec_catchpct"')[1].split('</tr>')[0]).toContain('+6.3 pts');
        expect(wr).not.toContain('id="pro-pff-table"');
        expect(wr).toContain('data-note="no_pff"');
        expect(wr).toContain('data-note="below_qualifier"');
    }, 60_000);

    test('an unknown or malformed id is a 404 rewrite, not a shell', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import('../src/pages/pro/players/[id].astro');
        for (const id of ['999', '1.json', '../x']) {
            const res = await container.renderToResponse(Page, { params: { id }, request: new Request(`https://gameonpaper.com/pro/players/${id}`), locals: { preview: true, pro } as any }).catch(() => null);
            const body = res ? await res.text() : '';
            expect(body, id).not.toContain('Download PDF');
        }
    }, 60_000);

    test('a board outage keeps Stop available without offering a new digest', async ({ onTestFinished }) => {
        memEnv.PRO_DIGEST_ENABLED = '1';
        onTestFinished(() => { delete memEnv.PRO_DIGEST_ENABLED; });
        for (const season of [2025, 2026]) await PRO_BUCKET.put('pro/' + season + '/portal/board.json', 'null');
        const key = 'pro:filters:' + pro.email;
        await SESSION.put(key, JSON.stringify({ pos: 'WR' }));
        const page = () => render('../src/pages/pro/portal.astro', '/pro/portal');
        const html = await page();
        expect(html).toContain('pro-board-unavailable');
        expect(html).toContain('Stop emails');
        expect(html).not.toContain('Email me new entrants');
        const { POST } = await import('../src/pages/pro/board');
        const request = new Request('https://gameonpaper.com/pro/board', { method: 'POST', body: new URLSearchParams({ action: 'clear-filters' }) });
        expect((await (POST as any)({ request, locals: { pro } })).status).toBe(303);
        expect(await SESSION.get(key)).toBeNull();
        expect(await page()).not.toContain('pro-digest-filters');
    }, 60_000);

    test('a saved digest can be stopped between windows, and only a live portal viewer sees the form', async ({ onTestFinished }) => {
        await SESSION.put('pro:filters:' + pro.email, JSON.stringify({ pos: 'WR' }));
        const page = () => render('../src/pages/pro/portal.astro', '/pro/portal');
        const paused = await page();
        expect(paused).toContain('Stop emails');
        expect(paused).not.toContain('Email me new entrants');
        await SESSION.put('pro:filters:' + pro.email, JSON.stringify({ metric: 'retired' }));
        const invalid = await page();
        expect(invalid).toContain('paused because your saved filters are no longer valid');
        expect(invalid).toContain('Stop emails');
        memEnv.PRO_DIGEST_ENABLED = '1';
        onTestFinished(() => { delete memEnv.PRO_DIGEST_ENABLED; });
        expect(await page()).toContain('Email me new entrants');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import('../src/pages/pro/portal.astro');
        const response = await container.renderToResponse(Page, {
            request: new Request('https://gameonpaper.com/pro/portal'),
            locals: { preview: true, pro: { ...pro, addons: ['dossier'] } } as any,
        });
        expect(response.status).toBe(302);
        expect(response.headers.get('Location')).toBe('/pricing');
    }, 60_000);

    test('the board: filters from the query, profile links, the CSV link, Save buttons', async () => {
        const html = await render('../src/pages/pro/portal.astro', '/pro/portal?pos=WR&metric=rec_EPAplay&min=50');
        expect(html).toContain('href="/pro/players/2"');
        expect(html).toContain('href="/pro/file/pro/2026/portal/board.csv"');
        const rows = html.split('id="pro-board-table"')[1].split('</table>')[0].split('data-key=').slice(1);
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every((r) => r.includes('>WR<'))).toBe(true);
        expect(html).toContain('Fixture A&amp;M');
    }, 60_000);

    test('the board: valuation columns, sort by projected value, live scarcity, its own backtest', async () => {
        const html = await render('../src/pages/pro/portal.astro', '/pro/portal?sort=projusd');
        const rows = html.split('id="pro-board-table"')[1].split('</table>')[0].split('data-key=').slice(1);
        expect(rows[0]).toContain('$1.90M');  // highest projected value first
        expect(rows[0]).toContain('66 <span');
        expect(rows[0]).toContain('71 / $2.10M');  // next season, actual
        expect(rows[1]).toContain('$420K');
        expect(html.split('id="pro-board-scarcity"')[1].split('</div>')[0]).toContain('QB 1.25');
        expect(html).toContain('id="pro-board-check-table"');
        expect(html).toContain('82%');
        expect(html).toContain('not deals');
    }, 60_000);

    test('pricing: the tiers, "Contact us" with no payment link set, and the plain statements', async () => {
        const html = await render('../src/pages/pricing.astro', '/pricing');
        for (const s of ['$29/mo', '$249/yr', '$179/mo', '$1,499/yr', 'P4 $7,500', '$1,995/yr', '$2,500 / $7,500', 'start at $3,500']) expect(html, s).toContain(s);
        expect(html).not.toContain('$350');  // the single profile cost more than a year of Analyst; dropped
        expect(html).toContain('never reported NIL deals');
        expect(html).toContain('href="/pro/methodology"');
        expect(html).toContain('Contact us');
        expect(html).not.toContain('Subscribe</a>');
        // each role report is named on the row of the cheapest plan that opens it (proRequirement), and
        // Agency, the player side's organisation plan, names none of the program-side ones
        const row = (t: string) => html.split(`<strong>${t}</strong>`)[1].split('</tr>')[0];
        for (const [k, v] of Object.entries(ROLE_KINDS)) {
            const path = `/pro/roles/${k}/1`;
            expect(proAllows(analyst, path) ? row('Analyst') : row('Pro'), v.title).toContain(v.title);
            if (!proAllows({ ...analyst, tier: 'agency' }, path)) expect(row('Agency'), v.title).not.toContain(v.title);
        }
        expect(row('Pro')).toContain('roster, position and market valuation');
        // the copy promises only what the gates deliver (ACC-2026-0345): Agency opens /pro/market, Pro has no monthly PDF cap
        expect(proAllows({ ...analyst, tier: 'agency' }, '/pro/market')).toBe(true);
        expect(row('Agency')).toContain('market valuation');
        // the client count is an honour-system bound nothing tracks (owner 2026-12-07, ACC-2026-0345 O3), and the row says so
        expect(row('Agency')).toContain('Give your client count in the invoice request below; we take your word for it');
        expect(html).toContain('placeholder="Agencies: your client count"');
        // (apostrophe-free strings: Astro escapes ' in rendered text, so a quoted one would never match)
        // no portal digest at launch (owner 2026-12-15, ACC-2026-0177 O1): the Portal Board row promises no morning email
        for (const s of ['unlimited PDFs', 'weekly Scout Pack', 'profiles refreshed at each portal window', 'morning email', 'new entrants']) expect(html, s).not.toContain(s);
        for (const t of ['Agency', 'Program', 'Portal Board', 'Coach Dossier', 'Consulting']) expect(html, t).toContain(`<option value="${t}">`);
    }, 60_000);

    test('no interpunct separators on the Pro pages (design-conventions: "replace dot")', () => {
        const dir = new URL('../src/pages/pro/', import.meta.url);
        const pages = (readdirSync(dir, { recursive: true }) as string[]).map((f) => f.replaceAll('\\', '/')).filter((f) => f.endsWith('.astro'));
        expect(pages).toContain('players/[id].astro');  // the scan found the tree
        for (const f of pages) expect(readFileSync(new URL(f, dir), 'utf8'), f).not.toContain('·');
    });

    test('the profile valuation panel: tiles, routes, rushing over expected, labelled as a model', async () => {
        const html = await render('../src/pages/pro/players/[id].astro', '/pro/players/1', { id: '1' });
        const panel = html.split('id="pro-value"')[1].split('id="pro-efficiency"')[0];
        for (const s of ['$2.50M', '$1.40M', '42.5 EPA over a backup', '31%', '12 equal entrants', 'class-year proxy']) {
            expect(panel, s).toContain(s);
        }
        expect(html).toContain('Model estimates at revenue-share rates, not reported deals.');
        expect(panel).toContain('HS 4★ by year 3: 12% hit, ~8 signees');
        expect(panel).toContain('61 carries');
        expect(panel).toContain('QB rushing: 12.3 EPA over expected');
        // a profile without a value block has no panel
        const wr = await render('../src/pages/pro/players/[id].astro', '/pro/players/2', { id: '2' });
        expect(wr).not.toContain('id="pro-value"');
    }, 60_000);

    test('the roster report: headlines first, units with strengths, departing, PDF and limits', async () => {
        const html = await render('../src/pages/pro/rosters/[id].astro', '/pro/rosters/1', { id: '1' });
        expect(html.indexOf('id="pro-headlines"')).toBeLessThan(html.indexOf('id="pro-units-table"'));
        expect(html).toContain('Fixture State: $4.24M');
        expect(html).toContain('href="/pro/file/pro/2026/rosters/1.pdf"');
        expect(html.split('data-unit="QB"')[1].split('</tr>')[0]).toContain('text-success');
        expect(html.split('data-unit="WR"')[1].split('</tr>')[0]).toContain('45%');
        expect(html).toContain('id="pro-departing-table"');
        expect(html.split('data-unit="QB"')[1].split('</tr>')[0]).toContain('55 <span');
        expect(html).toContain('Fixture limit two.');
        const index = await render('../src/pages/pro/rosters/index.astro', '/pro/rosters');
        expect(index).toContain('href="/pro/rosters/1"');
    }, 60_000);

    test('the Scout Pack: the matchup both ways, tendencies, self-scout, a bye week, the index', async () => {
        const html = await render('../src/pages/pro/teams/[id].astro', '/pro/teams/1', { id: '1' });
        expect(html).toContain('at <a href="/pro/teams/2">Fixture Tech</a>, week 10 (2026-11-07)');
        expect(html).toContain('href="/pro/file/pro/2026/teams/1.pdf"');
        expect(html).toContain("Fixture State <span class=\"text-muted fs-5\" id=\"pro-scout-game\">");  // a space before the game line
        const order = ['pro-scout-their-ball', 'pro-scout-our-ball', 'pro-scout-opp-tendencies', 'pro-scout-self'].map((k) => html.indexOf(`id="${k}"`));
        expect(order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), String(order)).toBe(true);
        const their = html.split('id="pro-scout-their-ball"')[1].split('id="pro-scout-our-ball"')[0];
        expect(their).toContain('Fixture Tech offense');
        expect(their).toContain('Fixture State defense');
        const epa = their.split('data-key="EPAplay_off"')[1].split('</tr>')[0];
        expect(epa).toContain('+0.32');  // EPA signed to 2
        expect(epa).toContain('60th percentile');
        expect(their.split('data-key="passrate_off"')[1].split('</tr>')[0]).toContain('tendency');
        expect(their.split('data-key="success_off"')[1].split('</tr>')[0]).toContain('64.0%');
        const self = html.split('id="pro-scout-self"')[1];
        for (const s of ['2nd', '+4.2', '—', '-0.05', '87%']) expect(self, s).toContain(s);
        expect(html).toContain('Fixture note two.');
        const bye = await render('../src/pages/pro/teams/[id].astro', '/pro/teams/2', { id: '2' });
        expect(bye).toContain('bye week');
        expect(bye).toContain('id="pro-scout-units"');
        expect(bye).not.toContain('id="pro-scout-opp-tendencies"');
        const index = await render('../src/pages/pro/teams/index.astro', '/pro/teams');
        expect(index).toContain('href="/pro/teams/1"');
        expect(index).toContain('next: Fixture Tech');
        expect(index).not.toContain('Refreshed every week');  // no weekly refresh runs yet (ACC-2026-0345)
        expect(index).toContain('through week 10');
        const missing = await render('../src/pages/pro/teams/[id].astro', '/pro/teams/x', { id: 'x' }).catch((e) => String(e));
        expect(missing).not.toContain('Fixture State');
    }, 60_000);

    test('the position and market reports render; an unknown unit is a 404', async () => {
        const qb = await render('../src/pages/pro/positions/[unit].astro', '/pro/positions/QB', { unit: 'QB' });
        for (const s of ['Quarterbacks: fixture headline one.', '$5.09M', '+3.6 pts', 'href="/pro/file/pro/2026/positions/QB.pdf"']) expect(qb, s).toContain(s);
        const bt = qb.split('id="pro-backtest-table"')[1].split('</table>')[0];
        expect(bt.split('data-variant="base"')[1].split('</tr>')[0]).toContain('fw-bold');
        expect(qb).toContain('×1.39 for players who change teams');
        const market = await render('../src/pages/pro/market.astro', '/pro/market');
        for (const s of ['Tightest markets', 'Fixture Mover', '4.8%', 'href="/pro/file/pro/2026/market/market.pdf"']) expect(market, s).toContain(s);
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import('../src/pages/pro/positions/[unit].astro');
        const res = await container.renderToResponse(Page, { params: { unit: 'K' }, request: new Request('https://gameonpaper.com/pro/positions/K'), locals: { preview: true, pro } as any }).catch(() => null);
        expect(res ? await res.text() : '').not.toContain('Download PDF');
    }, 60_000);

    test('the role reports: the index links every kind; each kind renders its tables, PDF and limits', async () => {
        // an Analyst's index: agent and player reports, no program links that would bounce
        const fanIndex = await render('../src/pages/pro/roles/index.astro', '/pro/roles', {}, { email: 'fan@example.com', ...analyst });
        for (const href of ['/pro/roles/agent/market', '/pro/roles/player/1']) expect(fanIndex, href).toContain(`href="${href}"`);
        for (const href of ['/pro/roles/team/1', '/pro/roles/collective/1', '/pro/roles/ad/1']) expect(fanIndex, href).not.toContain(`href="${href}"`);
        expect(fanIndex).toContain('id="pro-roles-programs-locked"');
        expect(fanIndex).toContain('priced in constant 2026-27 revenue-share dollars');  // no space lost at a line break
        const index = await render('../src/pages/pro/roles/index.astro', '/pro/roles');
        expect(index).not.toContain('id="pro-roles-programs-locked"');
        for (const href of ['/pro/roles/team/1', '/pro/roles/collective/1', '/pro/roles/ad/1', '/pro/roles/agent/market', '/pro/roles/player/1']) {
            expect(index, href).toContain(`href="${href}"`);
        }
        const page = (kind: string, key: string) => render('../src/pages/pro/roles/[kind]/[key].astro', `/pro/roles/${kind}/${key}`, { kind, key });
        const team = await page('team', '1');
        expect(team).toContain('id="pro-headlines"');
        expect(team.indexOf('id="pro-headlines"')).toBeLessThan(team.indexOf('id="pro-role-unit-grid-table"'));
        expect(team).toContain('href="/pro/file/pro/roles/team/1.pdf"');
        expect(team).toContain('Fixture role limit two.');
        const targets = team.split('id="pro-role-targets-table"')[1].split('</table>')[0];
        expect(targets).toContain('href="/pro/players/2"');
        expect(targets).toContain('<td class="text-left text-nowrap">georgia</td>');  // team column: left, through cleanTextForTeam
        // a season with no rank prints a gap, not "null"
        expect(team.split('id="pro-role-unit-grid-table"')[1].split('</table>')[0]).toContain('—');
        const coll = await page('collective', '1');
        for (const s of ['$12.50M', '$4.10M', '14/68', 'id="pro-role-retention-table"']) expect(coll, s).toContain(s);
        const ad = await page('ad', '1');
        // its own program's name is bold (per column, not the whole row)
        const peers = ad.split('id="pro-role-peers-table"')[1].split('</table>')[0];
        expect(peers.split('</tr>')[1]).toContain('<strong>');
        expect(peers).not.toContain('fw-bold');
        const agent = await page('agent', 'market');
        for (const s of ['$2.65M', '0.23', 'Fixture State (0.85)']) expect(agent, s).toContain(s);
        const player = await page('player', '1');
        for (const s of ['Fixture Player', '$1.10M', '80% range 61 to 98', 'id="pro-role-career-table"']) expect(player, s).toContain(s);
        // an unknown kind, a missing key or a traversal is a 404, never a shell
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import('../src/pages/pro/roles/[kind]/[key].astro');
        for (const [kind, key] of [['coach', '1'], ['team', '999'], ['team', '..'], ['toString', '1']]) {
            const out = await container.renderToResponse(Page, { params: { kind, key }, request: new Request(`https://gameonpaper.com/pro/roles/${kind}/${key}`), locals: { preview: true, pro } as any })
                .then(async (r) => `${r.status}:${await r.text()}`, (e) => `throw:${String(e)}`);
            // the page rewrites to /404; the test container has no such route, so that rewrite is what throws
            expect(out, `${kind}/${key}`).toMatch(/^throw:.*route \/404$/);
        }
    }, 60_000);

    test('compare: players side by side from ?ids, add through search, remove, the CSV link', async () => {
        const html = await render('../src/pages/pro/compare.astro', '/pro/compare?ids=1,2,1,x');
        expect(html).toContain('data-player="1"');
        expect(html).toContain('data-player="2"');
        expect(html.match(/data-player="1"/g)).toHaveLength(1);  // a repeated id shows once
        // a metric only one player has: the value for him, a gap for the other
        const row = (attr: string, key: string) => html.split(`${attr}="${key}"`)[1].split('</tr>')[0];
        expect(row('data-metric-band', 'rush_EPAplay')).toContain('—');
        const pass = row('data-metric', 'pass_EPAplay');
        expect(pass).toContain('+0.26');
        expect(pass).toContain('—');
        expect(pass).not.toContain('64 to 97');  // one number per cell: the band is its own row
        expect(row('data-metric-band', 'pass_EPAplay')).toContain('64 to 97');
        expect(html).toContain('href="/pro/export?ids=1,2"');
        expect(html).toContain('href="/pro/compare?ids=2"');  // remove player 1
        const add = await render('../src/pages/pro/compare.astro', '/pro/compare?ids=1&q=fixture');
        expect(add).toContain('href="/pro/compare?ids=1,2"');
        expect(add.split('id="pro-compare-hits"')[1].split('</table>')[0]).not.toContain('ids=1,1');
        // the search filters: "receiver" finds player 2 and not player 1
        const hits = (await render('../src/pages/pro/compare.astro', '/pro/compare?q=receiver')).split('id="pro-compare-hits"')[1].split('</table>')[0];
        expect(hits).toContain('href="/pro/compare?ids=2"');
        expect(hits).not.toContain('href="/pro/compare?ids=1"');
        const { parseCompareIds } = await import('../src/utils/pro');
        expect(parseCompareIds('1,x,2,1, 3,4,5,-6')).toEqual(['1', '2', '3', '4']);
        expect(await render('../src/pages/pro/compare.astro', '/pro/compare')).toContain('id="pro-compare-empty"');
        expect(await render('../src/pages/pro/players/[id].astro', '/pro/players/1', { id: '1' })).toContain('href="/pro/compare?ids=1"');
    }, 60_000);

    test('export: one CSV row per player, derived figures only, counted against the daily cap', async () => {
        const { GET } = await import('../src/pages/pro/export');
        const call = (ids: string, viewer: unknown = pro) => (GET as any)({ url: new URL(`https://gameonpaper.com/pro/export?ids=${ids}`), locals: { pro: viewer } });
        expect((await call('1', null)).status).toBe(403);
        expect((await call('999')).status).toBe(404);
        const res: Response = await call('1,2');
        expect(res.headers.get('Content-Disposition')).toContain('gop-pro-2026-compare.csv');
        const lines = (await res.text()).trim().split('\r\n');
        expect(lines).toHaveLength(3);
        const head = lines[0].split(',');
        expect(head.slice(0, 4)).toEqual(['espn_id', 'name', 'team', 'position']);
        expect(head).toContain('pass_EPAplay_band_mid');
        expect(head.some((h) => /pff|grade/i.test(h))).toBe(false);
        expect(lines[1].split(',')[head.indexOf('pass_EPAplay')]).toBe('0.2593');
        // a text cell that would run as a spreadsheet formula is quoted; a negative number is not
        const { compareCsv } = await import('../src/utils/pro');
        const evil = compareCsv([{ season: 2026, player: { espn_id: 9, name: '=HYPERLINK("x")', team: ' @t', team_id: null, position: 'QB' },
            metrics: [{ key: 'm', label: 'M', value: -0.5, n: 1, n_label: 'plays', band_lo: null, band_mid: null, band_hi: null, delta_eb: null }] }]).split('\r\n')[1];
        expect(evil.startsWith(`9,"'=HYPERLINK(""x"")",' @t,QB,2026,-0.5,`)).toBe(true);
        const lead = (team: string) => compareCsv([{ season: 2026, player: { espn_id: 9, name: 'n', team, team_id: null, position: null }, metrics: [] }]).split('\r\n')[1].split(',')[2];
        expect(lead('\tx')).toBe("'\tx");
        expect(lead('\rx')).toBe(`"'\rx"`);
        expect(lead('A&M')).toBe('A&M');
        await spend(pro, 148);  // with the export above, one download left today
        expect((await call('1')).status).toBe(200);
        expect((await call('1')).status).toBe(429);
    }, 30_000);

    test('the Pro nav shows a viewer only what their tier opens', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Nav } = await import('../src/components/pro/ProNav.astro');
        const nav = (viewer: unknown) => container.renderToString(Nav, { locals: { pro: viewer } as any });
        const fan = await nav({ email: 'fan@example.com', ...analyst });
        for (const href of ['/pro/portal', '/pro/rosters', '/pro/positions', '/pro/market']) expect(fan, href).not.toContain(`href="${href}"`);
        expect(fan).toContain('href="/pro/methodology"');
        expect(fan).toContain('href="/pro/roles"');  // the agent and player reports are every tier's
        const coach = await nav(pro);
        for (const href of ['/pro/portal', '/pro/rosters', '/pro/roles']) expect(coach, href).toContain(`href="${href}"`);
        expect(await nav(null)).toContain('href="/pro/roles"');  // signed out: the whole menu
    }, 30_000);
});

describe('valuation formatting', () => {
    test('model dollars and odds print like the PDFs', () => {
        expect(formatUsd(2_500_000)).toBe('$2.50M');
        expect(formatUsd(456_400)).toBe('$456K');
        expect(formatUsd(null)).toBe('—');
        expect(formatOdds(0.312)).toBe('31%');
        expect(formatOdds(undefined)).toBe('—');
    });
});

describe('Pro pages refuse to render without an entitlement on their own', () => {
    test.each(['index', 'players/[id]', 'portal', 'teams/index', 'teams/[id]', 'rosters/index', 'rosters/[id]', 'positions/[unit]', 'market'])('/pro/%s redirects to /pricing when locals.pro is null', async (page) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const pages: Record<string, () => Promise<any>> = {
            index: () => import('../src/pages/pro/index.astro'),
            'players/[id]': () => import('../src/pages/pro/players/[id].astro'),
            portal: () => import('../src/pages/pro/portal.astro'),
            'teams/index': () => import('../src/pages/pro/teams/index.astro'),
            'teams/[id]': () => import('../src/pages/pro/teams/[id].astro'),
            'rosters/index': () => import('../src/pages/pro/rosters/index.astro'),
            'rosters/[id]': () => import('../src/pages/pro/rosters/[id].astro'),
            'positions/[unit]': () => import('../src/pages/pro/positions/[unit].astro'),
            market: () => import('../src/pages/pro/market.astro'),
        };
        const Page = (await pages[page]()).default;
        const res = await container.renderToResponse(Page, {
            params: { id: '1', unit: 'QB' }, request: new Request('https://gameonpaper.com/pro/x'), locals: { preview: true, pro: null } as any,
        });
        expect(res.status).toBe(302);
        expect(res.headers.get('Location')).toBe('/pricing');
    });
});

test('sign-in emails are limited to one per address per minute', async () => {
    expect(await claimLoginSend('coach@example.edu')).toBe(true);
    expect(await claimLoginSend('coach@example.edu')).toBe(false);
    expect(await claimLoginSend('other@example.edu')).toBe(true);
});

describe('tiers and add-ons (spec v2 section 3)', () => {
    test('what each entitlement unlocks', () => {
        const base = { expires: '2099-01-01T00:00:00Z' };
        const a = { ...base, tier: 'analyst' as const };
        const pro = { ...base, tier: 'pro' as const };
        expect(proAllows(a, '/pro/players/1')).toBe(true);
        expect(proAllows(a, '/pro/file/pro/2026/players/1.pdf')).toBe(true);
        // owner NQ1: the raw-PFF report opens to Program and Agency only
        expect(proAllows(a, '/pro/file/pro/2026/players/1.pff.pdf')).toBe(false);
        expect(proAllows(pro, '/pro/file/pro/2026/players/1.pff.pdf')).toBe(false);
        expect(proAllows({ ...base, tier: 'program' }, '/pro/file/pro/2026/players/1.pff.pdf')).toBe(true);
        expect(proAllows({ ...base, tier: 'agency' }, '/pro/file/pro/2026/players/1.pff.pdf')).toBe(true);
        expect(proAllows(a, '/pro/portal')).toBe(false);
        expect(proAllows(a, '/pro/board')).toBe(false);
        expect(proAllows(a, '/pro/file/pro/2025/portal/board.csv')).toBe(false);
        expect(proAllows({ ...a, addons: ['portal'] }, '/pro/portal')).toBe(true);
        expect(proAllows(a, '/pro/file/pro/2026/teams/52.pdf')).toBe(false);
        // the Scout Pack (pages and files) is program side: Pro and Program
        for (const path of ['/pro/teams', '/pro/teams/52', '/pro/file/pro/2026/teams/52.pdf']) {
            expect(proAllows(a, path), path).toBe(false);
            expect(proAllows({ ...a, tier: 'agency' }, path), path).toBe(false);
            expect(proAllows(pro, path), path).toBe(true);
            expect(proAllows({ ...a, tier: 'program' }, path), path).toBe(true);
        }
        expect(proAllows(pro, '/pro/file/pro/2026/teams/52.pdf')).toBe(true);
        expect(proAllows(pro, '/pro/file/pro/coaches/kirk-ferentz.pdf')).toBe(false);
        expect(proAllows({ ...pro, addons: ['dossier'] }, '/pro/file/pro/coaches/kirk-ferentz.pdf')).toBe(true);
        // plans split by side: roster and position valuation and the program-side role reports (an
        // unknown kind too) are Pro and Program only; the talent market is above Analyst on both sides
        const agency = { ...base, tier: 'agency' as const };
        const program = { ...base, tier: 'program' as const };
        for (const path of ['/pro/rosters', '/pro/rosters/194', '/pro/positions/QB', '/pro/file/pro/2026/rosters/194.pdf',
            '/pro/roles/team/194', '/pro/roles/collective/194', '/pro/roles/ad/194', '/pro/file/pro/roles/collective/194.pdf',
            '/pro/file/pro/roles/team/194.pdf', '/pro/roles/coach/1', '/pro/file/pro/roles/x/1.pdf']) {
            expect(proAllows(a, path), path).toBe(false);
            expect(proAllows(agency, path), path).toBe(false);
            expect(proAllows(pro, path), path).toBe(true);
            expect(proAllows(program, path), path).toBe(true);
        }
        for (const path of ['/pro/market', '/pro/file/pro/2026/market/market.pdf']) {
            expect(proAllows(a, path), path).toBe(false);
            expect(proAllows(agency, path), path).toBe(true);
            expect(proAllows(pro, path), path).toBe(true);
        }
        // agent and player role reports for every tier
        for (const path of ['/pro/roles', '/pro/roles/agent/market', '/pro/roles/player/4433971', '/pro/file/pro/roles/agent/market.pdf', '/pro/file/pro/roles/player/4433971.pdf']) {
            expect(proAllows(a, path), path).toBe(true);
            expect(proAllows(agency, path), path).toBe(true);
            expect(proAllows(pro, path), path).toBe(true);
        }
        expect(proAllows(a, '/pro/file/pro/2026/valuation/valuation.pdf')).toBe(true);
        expect(proAllows(a, '/pro/rostersx')).toBe(true);
    });

    test('the role gate holds through the middleware for any spelling of a program-side path', async () => {
        await SESSION.put('pro:ent:fan@example.com', JSON.stringify(analyst));
        const fan = (p: string) => run(p, { preview: true, email: 'fan@example.com' });
        expect((await fan('/pro/roles/team/1')).res.headers.get('location')).toBe('/pricing');
        expect((await fan('/pro/file/pro/roles/team/1.pdf')).res.status).toBe(403);
        // encoded spellings never reach a route: they redirect to the canonical path, gated above
        for (const [p, to] of [['/pro/file/pro/roles%2Fteam%2F1.pdf', '/pro/file/pro/roles/team/1.pdf'], ['/pro/%72oles/team/1', '/pro/roles/team/1']]) {
            const r = await fan(p);
            expect([r.res.status, r.res.headers.get('location'), r.rewrittenTo], p).toEqual([308, to, 'never-called']);
        }
        // odd shapes under roles/ fail closed; the index and the every-tier kinds pass
        for (const p of ['/pro/roles/team', '/pro/roles//team/1', '/pro/file/pro/roles/team.pdf', '/pro/roles/x/1']) {
            expect((await fan(p)).rewrittenTo, p).toBe('never-called');
        }
        for (const p of ['/pro/roles', '/pro/roles/', '/pro/roles/player/1', '/pro/roles/agent/market', '/pro/file/pro/roles/player/1.pdf']) {
            expect((await fan(p)).rewrittenTo, p).toBe(undefined);  // next() was called: the request went through
        }
    });

    test('the middleware enforces them: pages to /pricing, files and board posts 403', async () => {
        const page = await run('/pro/portal', { preview: true, email: 'fan@example.com' });
        expect(page.res.status).toBe(302);
        expect(page.res.headers.get('Location')).toContain('/pricing');
        expect((await run('/pro/file/pro/2025/portal/board.csv', { preview: true, email: 'fan@example.com' })).res.status).toBe(403);
        expect((await run('/pro/players/1', { preview: true, email: 'fan@example.com' })).rewrittenTo).not.toBe('never-called');
        expect((await run('/pro/portal', { preview: true, email: 'coach@example.edu' })).rewrittenTo).not.toBe('never-called');
    });

    test('unknown add-on names in KV are ignored', async () => {
        await SESSION.put('pro:ent:x@example.com', JSON.stringify({ ...analyst, addons: ['portal-free', 'everything'] }));
        expect((await run('/pro/portal', { preview: true, email: 'x@example.com' })).res.status).toBe(302);
    });

    test('Analyst gets 10 PDFs a month; CSVs are not metered; everyone has a daily cap', async () => {
        const fan = { ...analyst, email: 'fan@example.com' };
        for (let i = 0; i < 10; i++) expect(await claimDownload(fan, `pro/2026/players/${i}.pdf`)).toBe(true);
        expect(await claimDownload(fan, 'pro/2026/players/11.pdf')).toBe(false);
        expect(await claimDownload(fan, 'pro/2026/players/11.json')).toBe(true);
        const coach = { ...live, email: 'coach@example.edu' } as any;
        await spend(coach, 150);
        expect(await claimDownload(coach, 'pro/2026/players/1.pdf')).toBe(false);
        // a new day starts a new count; the month's PDFs carry over
        expect(await claimDownload(coach, 'pro/2026/players/1.pdf', new Date(Date.now() + DAY))).toBe(true);
    }, 30_000);

    test('an unreadable counter refuses the download instead of resetting the count, then clears at rollover', async () => {
        const coach = { ...live, email: 'coach@example.edu' } as any;
        await spend(coach, 150);
        const [key] = [...PRO_BUCKET.m.keys()];
        PRO_BUCKET.m.get(key)!.v = 'not json';
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const today = new Date();
        expect(await claimDownload(coach, 'pro/2026/players/1.pdf', today)).toBe(false);
        expect(await claimDownload(coach, 'pro/2026/players/1.pdf', today)).toBe(false);  // still full today
        const tomorrow = new Date(today.getTime() + 86_400_000);
        expect(await claimDownload(coach, 'pro/2026/players/1.pdf', tomorrow)).toBe(true);  // not stuck for good
        err.mockRestore();
    }, 30_000);

    test('a delayed claim across a UTC month boundary cannot roll back the newer receipt', async () => {
        const viewer = { ...analyst, email: 'fan@example.com' };
        const file = 'pro/2026/players/1.pdf';
        const prior = new Date('2026-12-31T23:59:59Z');
        const next = new Date('2027-01-01T00:00:00Z');
        expect(await claimDownload(viewer, file, next)).toBe(true);
        await expect(claimDownload(viewer, file, prior)).rejects.toThrow('Newer download counter');
        await expect(readDownloadUsage(viewer.email, prior)).rejects.toThrow('Newer download counter');
        expect(await readDownloadUsage(viewer.email, next)).toEqual({ today: 1, pdfs: 1 });
    });

    test('malformed JSON counters are unknown to the account and consume no renewed allowance', async () => {
        const viewer = { ...analyst, email: 'fan@example.com' } as any;
        const file = 'pro/2026/players/1.pdf';
        const today = new Date();
        expect(await claimDownload(viewer, file, today)).toBe(true);
        const [key] = [...PRO_BUCKET.m.keys()];
        const stored = await PRO_BUCKET.get(key);
        expect(stored?.key).toBe(key);
        expect(stored?.size).toBeGreaterThan(0);
        const receipt = await stored!.json();
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            for (const patch of [{ n: -1 }, { n: '2' }, { n: undefined }, { pdf: null }, { pdf: 0.5 }, { pdf: undefined },
                { day: '2026-02-31' }, { month: 'invalid' }]) {
                await PRO_BUCKET.put(key, JSON.stringify({ ...receipt, ...patch }));
                await expect(readDownloadUsage(viewer.email, today)).rejects.toThrow('invalid download counter');
                expect(await claimDownload(viewer, file, today)).toBe(false);
                expect(await readDownloadUsage(viewer.email, today)).toEqual({ today: 150, pdfs: 10 });
            }
        } finally { err.mockRestore(); }
    });

    test('parallel downloads cannot overshoot the daily cap', async () => {
        const coach = { ...live, email: 'coach@example.edu' } as any;
        await spend(coach, 148);
        PRO_BUCKET.lag = 20;
        // five at once with two slots left: exactly two get through (a read-then-write counter lets all five)
        const got = await Promise.all([0, 1, 2, 3, 4].map((i) => claimDownload(coach, `pro/2026/players/p${i}.pdf`)));
        expect(got.filter(Boolean)).toHaveLength(2);
        expect(await claimDownload(coach, 'pro/2026/players/1.json')).toBe(false);
        expect([...PRO_BUCKET.m.keys()]).toEqual([expect.stringMatching(/^quota\/dl\/[0-9a-f]{64}\.json$/)]);  // no address in the key
    }, 30_000);
});

describe('a PFF-free build (gop-pro GOP_PRO_PFF=0)', () => {
    // gop-pro's PFF-free artifacts leave the PFF fields out (contract.md "PFF-sourced fields"):
    // the same fixtures with those fields deleted, served from the in-memory bucket.
    const fixture = (rel: string) => JSON.parse(readFileSync(new URL(`./fixtures/pro/2026/${rel}`, import.meta.url)).toString());
    const notes = [{ key: 'no_grades', text: 'Grades are not included in this edition: every figure here is from play-by-play.' },
        { key: 'no_value', text: 'Valuation is not included in this edition.' }];
    const profile = (id: string) => {
        const d = fixture(`players/${id}.json`);
        delete d.pff;
        delete d.player.pff_position;
        return { ...d, value: null, notes: [...d.notes.filter((n: { key: string }) => n.key !== 'no_pff'), ...notes] };
    };
    const b = fixture('portal/board.json');
    const objects: Record<string, unknown> = {
        'pro/2026/players/1.json': profile('1'),
        'pro/2026/players/2.json': profile('2'),
        'pro/2026/players/index.json': { ...fixture('players/index.json'), grades: false },
        'pro/2026/portal/board.json': {
            ...b, scarcity: [], check: [],
            entrants: b.entrants.map(({ pff_grade_key, pff_grade_pct, ...e }: Record<string, unknown>) => ({ ...e, value: null })),
        },
    };
    const pro = { email: 'coach@example.edu', ...live };
    const render = async (file: string, url: string, params: Record<string, string> = {}) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import(/* @vite-ignore */ file);
        return container.renderToString(Page, { params, request: new Request(`https://gameonpaper.com${url}`), locals: { preview: true, pro } as any });
    };

    test('every Pro page renders without a PFF field and says what is not included', async () => {
        for (const [k, v] of Object.entries(objects)) await PRO_BUCKET.put(k, JSON.stringify(v));
        try {
            const qb = await render('../src/pages/pro/players/[id].astro', '/pro/players/1', { id: '1' });
            expect(qb).toContain('Fixture Player');
            expect(qb).toContain('data-note="no_grades"');
            expect(qb).toContain('data-note="no_value"');
            expect(qb).not.toMatch(/PFF/);
            const board = await render('../src/pages/pro/portal.astro', '/pro/portal?sort=pff');
            expect(board).toContain('id="pro-board-edition"');
            expect(board).toContain('Grades and valuation are not included in this edition.');
            expect(board).not.toMatch(/PFF|Proj\. \$/);
            // every row still has one cell per header
            const table = board.split('id="pro-board-table"')[1].split('</table>')[0];
            const heads = table.split('</thead>')[0].match(/<th[\s>]/g)?.length ?? 0;
            const rows = table.split('data-key=').slice(1);
            expect(heads).toBe(8);  // Player Pos From Entered Stars Status Band, Save
            expect(rows.length).toBeGreaterThan(0);
            for (const row of rows) expect(row.split('</tr>')[0].match(/<td[\s>]/g)?.length).toBe(heads);
            const compare = await render('../src/pages/pro/compare.astro', '/pro/compare?ids=1,2');
            expect(compare).toContain('Fixture Player');  // not the empty state
            expect(compare).toContain('Fixture Receiver');
            expect(compare).not.toContain('id="pro-compare-value"');
            expect(compare).not.toMatch(/PFF|[Vv]aluation/);
            const { compareCsv } = await import('../src/utils/pro');
            expect(compareCsv([profile('1'), profile('2')]).split('\r\n')[0]).not.toMatch(/unit|usd/);
            const method = await render('../src/pages/pro/methodology.astro', '/pro/methodology');
            expect(method).toContain('id="pro-no-grades"');
            expect(method).not.toMatch(/PFF|id="valuation"|valuation\.pdf|Valuation \(below\)|Dollar values|pro-no-band-value/);
        } finally {
            await PRO_BUCKET.delete(Object.keys(objects));
        }
        // the licensed build still shows its PFF copy, and its valuation even when no row is valued
        const method = await render('../src/pages/pro/methodology.astro', '/pro/methodology');
        expect(method).toContain('PFF figures');
        expect(method).toContain('valuation methodology PDF');
        expect(method).toContain('id="pro-no-band-value"');  // gop-pro#5: board and reports rank where the profile shows no band
        const unvalued = ['1', '2'].map((id) => ({ ...fixture(`players/${id}.json`), value: null }));
        await PRO_BUCKET.put('pro/2026/players/1.json', JSON.stringify(unvalued[0]));
        await PRO_BUCKET.put('pro/2026/players/2.json', JSON.stringify(unvalued[1]));
        await PRO_BUCKET.put('pro/2026/portal/board.json', JSON.stringify({
            ...b, entrants: b.entrants.map((e: Record<string, unknown>) => ({ ...e, pff_grade_key: null, pff_grade_pct: null })),
        }));
        try {
            expect(await render('../src/pages/pro/compare.astro', '/pro/compare?ids=1,2')).toContain('id="pro-compare-value"');
            const { compareCsv } = await import('../src/utils/pro');
            expect(compareCsv(unvalued).split('\r\n')[0]).toContain('projected_usd');
            const board = await render('../src/pages/pro/portal.astro', '/pro/portal');
            expect(board).toContain('PFF pct');
            expect(board).not.toContain('id="pro-board-edition"');
        } finally {
            await PRO_BUCKET.delete(['pro/2026/players/1.json', 'pro/2026/players/2.json', 'pro/2026/portal/board.json']);
        }
    }, 60_000);
});
