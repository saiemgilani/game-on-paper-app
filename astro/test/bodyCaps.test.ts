import { z } from 'astro/zod';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// Lane G12 (ACC-2026-0183): every write route caps its body (413 past the cap, chunked or declared), and the
// /pricing request form is limited per IP (429). No network: KV and R2 are in memory, the limiter a counter.
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret' } as Record<string, string>)[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv, cache: { purge: async () => ({ success: true }) } }));

import { memEnv } from './helpers/memKV';
import { capRequest, ipRateKey } from '../src/utils/feedback';
import { POST as boardPost } from '../src/pages/pro/board';
import { POST as entitlementPost } from '../src/pages/admin/api/pro-entitlement';
import { POST as previewLinkPost } from '../src/pages/admin/api/preview-link';
import { POST as purgePost } from '../src/pages/admin/api/purge-game';
import { POST as clientLogPost } from '../src/pages/api/client-log';
import { POST as loginPost } from '../src/pages/admin/api/login';
import { POST as previewPost } from '../src/pages/admin/api/preview';
import { POST as overridePost } from '../src/pages/admin/api/source-override';

const big = (n: number) => 'a='.concat('x'.repeat(n));
/** a body sent the way a chunked upload arrives: a stream with no Content-Length */
const chunked = (s: string) => new ReadableStream<Uint8Array>({
    start(c) { const b = new TextEncoder().encode(s); for (let i = 0; i < b.length; i += 1024) c.enqueue(b.slice(i, i + 1024)); c.close(); },
});
const post = (path: string, body: BodyInit, headers: Record<string, string> = {}) =>
    new Request(`https://gameonpaper.com${path}`, { method: 'POST', body, headers, duplex: 'half' } as RequestInit);
const form = { 'content-type': 'application/x-www-form-urlencoded' };
const jsonType = { 'content-type': 'application/json' };
/** a stream that sends a little, then fails, as an upload cut off mid-way */
const broken = () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('{"pa')); c.error(new Error('reset')); } });

describe('capRequest', () => {
    test('a body under the cap reads as before', async () => {
        const r = await capRequest(post('/x', 'a=1&b=2', form), 100);
        expect(Object.fromEntries(await r!.formData())).toEqual({ a: '1', b: '2' });
    });
    test('a declared Content-Length over the cap is refused unread', async () => {
        const req = post('/x', 'a=1', { ...form, 'content-length': '5000' });
        expect(await capRequest(req, 100)).toBeNull();
        expect(req.bodyUsed).toBe(false);
    });
    test('a chunked body stops being read at the cap', async () => {
        let pulled = 0;
        const endless = new ReadableStream<Uint8Array>({ pull(c) { pulled++; c.enqueue(new Uint8Array(512)); } }, { highWaterMark: 0 });
        expect(await capRequest(post('/x', endless, form), 1024)).toBeNull();
        expect(pulled).toBeLessThanOrEqual(4); // 1 KB is 2-3 chunks of 512 bytes; an unbounded read would never return
    });
    test('no body is no body', async () => {
        const r = await capRequest(new Request('https://gameonpaper.com/x', { method: 'POST' }), 100);
        expect(r).not.toBeNull();
    });
});

describe('ipRateKey', () => {
    test('IPv6 keys on its /64, whatever the spelling; IPv4 and junk as is', () => {
        for (const ip of ['2001:db8:aa:bb::1', '2001:0db8:00aa:00bb:1:2:3:4', '2001:DB8:AA:BB:ffff::'])
            expect(ipRateKey(ip), ip).toBe('2001:db8:aa:bb::/64');
        expect(ipRateKey('::1')).toBe('0:0:0:0::/64');
        for (const ip of ['203.0.113.9', '::ffff:203.0.113.9', 'unknown', '1:2:3:4:5:6:7:8:9', 'zz::1', '1::2::3']) expect(ipRateKey(ip), ip).toBe(ip);
    });
});

describe('the write routes answer 413 past their cap', () => {
    const ctx = (request: Request, locals: Record<string, unknown> = {}) =>
        ({ request, locals, url: new URL(request.url), params: {} }) as any;
    test.each([
        ['/pro/board', boardPost, 4 * 1024, { pro: { email: 'coach@example.edu', addons: ['portal'] } }, form],
        ['/admin/api/pro-entitlement', entitlementPost, 4 * 1024, {}, form],
        ['/admin/api/preview-link', previewLinkPost, 4 * 1024, {}, form],
        ['/admin/api/purge-game', purgePost, 64 * 1024, {}, form],
        ['/api/client-log', clientLogPost, 16 * 1024, {}, form],
        ['/admin/api/login', loginPost, 8 * 1024, {}, form],
        ['/admin/api/preview', previewPost, 1024, {}, jsonType],
        ['/admin/api/source-override', overridePost, 4 * 1024, {}, jsonType],
    ] as const)('%s', async (path, handler, cap, locals, type) => {
        expect((await handler(ctx(post(path, chunked(big(cap + 1)), type), locals))).status, 'chunked').toBe(413);
        expect((await handler(ctx(post(path, 'a=1', { ...type, 'content-length': String(cap + 1) }), locals))).status, 'declared').toBe(413);
    });
    test('a body under the cap still reaches the handler', async () => {
        const res = await boardPost(ctx(post('/pro/board', 'action=clear-filters', form), { pro: { email: 'coach@example.edu', addons: ['portal'] } }));
        expect(res.status).toBe(303);
        const link = await previewLinkPost(ctx(post('/admin/api/preview-link', JSON.stringify({ path: '/nba' }), jsonType)));
        expect(link.status).toBe(200);
        expect(new URL(z.object({ url: z.string() }).parse(await link.json()).url).pathname).toBe('/nba'); // the body was read, not defaulted to /
        const cache = { invalidate: async () => {}, set: () => {} };
        const purged = await purgePost({ ...ctx(post('/admin/api/purge-game', JSON.stringify({ ids: ['401628374'] }), jsonType)), cache });
        expect(Object.keys(z.object({ results: z.record(z.string(), z.string()) }).parse(await purged.json()).results)).toEqual(['401628374']); // the id came from the body
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
        const logged = await clientLogPost(ctx(post('/api/client-log', JSON.stringify({ type: 'web_vital', name: 'LCP', value: 1200, path: '/' }), jsonType)));
        expect(logged.status).toBe(200);
        fetchSpy.mockRestore();
    });
    test('an upload that breaks off is a 400, never a partial action', async () => {
        expect((await previewLinkPost(ctx(post('/admin/api/preview-link', broken(), jsonType)))).status).toBe(400);
        const cache = { invalidate: vi.fn(async () => {}), set: () => {} };
        const res = await purgePost({ ...ctx(post('/admin/api/purge-game?ids=401628374', broken(), jsonType)), cache });
        expect(res.status).toBe(400);
        expect(cache.invalidate).not.toHaveBeenCalled(); // not even the query-string ids
    });
});

describe('/pricing request form', () => {
    afterEach(() => { delete memEnv.PRICING_FORM_RATE; });
    const render = async (request: Request) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import('../src/pages/pricing.astro');
        return container.renderToResponse(Page, { request, locals: { preview: true } as any });
    };
    const send = (body: BodyInit = 'website=bot', ip = '203.0.113.9') => post('/pricing', body, { ...form, 'cf-connecting-ip': ip });

    test('past 5 posts a minute from one IP: 429 before the body is read; another IP still gets in', async () => {
        const seen = new Map<string, number>();
        const limit = vi.fn(async ({ key }: { key: string }) => {
            seen.set(key, (seen.get(key) ?? 0) + 1);
            return { success: seen.get(key)! <= 5 };
        });
        memEnv.PRICING_FORM_RATE = { limit };
        for (let i = 0; i < 5; i++) {
            const ok = await render(send());
            expect(ok.status, `post ${i + 1}`).toBe(200);
            if (i === 0) expect(await ok.text()).toContain('id="pricing-sent"'); // the capped body was parsed (else: 'invalid')
        }
        const refused = send();
        const res = await render(refused);
        expect(res.status).toBe(429);
        expect(res.headers.get('Retry-After')).toBe('60');
        expect(refused.bodyUsed).toBe(false);
        expect(limit).toHaveBeenLastCalledWith({ key: 'pricing-form:203.0.113.9' });
        expect((await render(send('website=bot', '198.51.100.7'))).status).toBe(200);
        // another address in the same IPv6 /64 shares a budget
        for (let i = 0; i < 5; i++) await render(send('website=bot', `2001:db8:1:2::${i + 1}`));
        expect((await render(send('website=bot', '2001:db8:1:2:ffff::9'))).status).toBe(429);
    }, 60_000);

    test('a body over 32 KB is a 413', async () => {
        expect((await render(send(chunked(big(32 * 1024 + 1))))).status).toBe(413);
    }, 60_000);

    test('a limiter error fails open', async () => {
        memEnv.PRICING_FORM_RATE = { limit: async () => { throw new Error('down'); } };
        expect((await render(send())).status).toBe(200);
    }, 60_000);
});
