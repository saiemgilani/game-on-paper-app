import { afterEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// Lane G12 (ACC-2026-0183): every write route caps its body (413 past the cap, chunked or declared), and the
// /pricing request form is limited per IP (429). No network: KV and R2 are in memory, the limiter a counter.
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret' } as Record<string, string>)[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv, cache: { purge: async () => ({ success: true }) } }));

import { memEnv } from './helpers/memKV';
import { capRequest } from '../src/utils/feedback';
import { POST as boardPost } from '../src/pages/pro/board';
import { POST as entitlementPost } from '../src/pages/admin/api/pro-entitlement';
import { POST as previewLinkPost } from '../src/pages/admin/api/preview-link';
import { POST as purgePost } from '../src/pages/admin/api/purge-game';
import { POST as clientLogPost } from '../src/pages/api/client-log';

const big = (n: number) => 'a='.concat('x'.repeat(n));
/** a body sent the way a chunked upload arrives: a stream with no Content-Length */
const chunked = (s: string) => new ReadableStream<Uint8Array>({
    start(c) { const b = new TextEncoder().encode(s); for (let i = 0; i < b.length; i += 1024) c.enqueue(b.slice(i, i + 1024)); c.close(); },
});
const post = (path: string, body: BodyInit, headers: Record<string, string> = {}) =>
    new Request(`https://gameonpaper.com${path}`, { method: 'POST', body, headers, duplex: 'half' } as RequestInit);
const form = { 'content-type': 'application/x-www-form-urlencoded' };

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
        expect(await capRequest(post('/x', chunked(big(5000)), form), 1024)).toBeNull();
    });
    test('no body is no body', async () => {
        const r = await capRequest(new Request('https://gameonpaper.com/x', { method: 'POST' }), 100);
        expect(r).not.toBeNull();
    });
});

describe('the write routes answer 413 past their cap', () => {
    const ctx = (request: Request, locals: Record<string, unknown> = {}) =>
        ({ request, locals, url: new URL(request.url), params: {} }) as any;
    test.each([
        ['/pro/board', boardPost, 4 * 1024, { pro: { email: 'coach@example.edu' } }],
        ['/admin/api/pro-entitlement', entitlementPost, 4 * 1024, {}],
        ['/admin/api/preview-link', previewLinkPost, 4 * 1024, {}],
        ['/admin/api/purge-game', purgePost, 64 * 1024, {}],
        ['/api/client-log', clientLogPost, 16 * 1024, {}],
    ] as const)('%s', async (path, handler, cap, locals) => {
        expect((await handler(ctx(post(path, chunked(big(cap + 1)), form), locals))).status, 'chunked').toBe(413);
        expect((await handler(ctx(post(path, 'a=1', { ...form, 'content-length': String(cap + 1) }), locals))).status, 'declared').toBe(413);
    });
    test('a body under the cap still works', async () => {
        const res = await boardPost(ctx(post('/pro/board', 'action=clear-filters', form), { pro: { email: 'coach@example.edu' } }));
        expect(res.status).toBe(303);
        const link = await previewLinkPost(ctx(post('/admin/api/preview-link', JSON.stringify({ path: '/nba' }), { 'content-type': 'application/json' })));
        expect(link.status).toBe(200);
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
        for (let i = 0; i < 5; i++) expect((await render(send())).status, `post ${i + 1}`).toBe(200);
        const refused = send();
        const res = await render(refused);
        expect(res.status).toBe(429);
        expect(res.headers.get('Retry-After')).toBe('60');
        expect(refused.bodyUsed).toBe(false);
        expect(limit).toHaveBeenLastCalledWith({ key: 'pricing-form:203.0.113.9' });
        expect((await render(send('website=bot', '198.51.100.7'))).status).toBe(200);
    }, 60_000);

    test('a body over 32 KB is a 413', async () => {
        expect((await render(send(chunked(big(32 * 1024 + 1))))).status).toBe(413);
    }, 60_000);

    test('a limiter error fails open', async () => {
        memEnv.PRICING_FORM_RATE = { limit: async () => { throw new Error('down'); } };
        expect((await render(send())).status).toBe(200);
    }, 60_000);
});
