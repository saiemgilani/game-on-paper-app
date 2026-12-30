import { expect, test, vi } from 'vitest';
import { PRO_BUCKET } from './helpers/memKV';
import { GET } from '../src/pages/pro/file/[...key]';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

test('an already abandoned request never opens the licensed object or its quota', async ({ onTestFinished }) => {
    const get = vi.spyOn(PRO_BUCKET, 'get');
    const head = vi.spyOn(PRO_BUCKET, 'head');
    onTestFinished(() => { vi.restoreAllMocks(); });
    const key = 'pro/2026/players/1.pdf';
    const pro = { tier: 'analyst', email: 'local@example.org' };
    for (const method of ['HEAD', 'GET']) {
        const request = new Request('https://gameonpaper.com/pro/file/' + key, { method, signal: AbortSignal.abort() });
        const run = (viewer: unknown) => GET({ params: { key }, request, locals: { pro: viewer } } as any);
        expect((await run(null)).status).toBe(403);
        const response = await run(pro);
        expect(response.status).toBe(499);
        expect(response.body).toBeNull();
        expect(response.headers.get('Cache-Control')).toBe('no-store');
    }
    expect(head).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
    expect(PRO_BUCKET.m.size).toBe(0);
});

test('a HEAD disconnected during metadata lookup returns no file details', async ({ onTestFinished }) => {
    const controller = new AbortController();
    const key = 'pro/2026/players/1.pdf';
    const head = vi.spyOn(PRO_BUCKET, 'head').mockImplementationOnce(async path => {
        controller.abort();
        return { key: path, size: 20, etag: 'version', uploaded: new Date() };
    });
    const get = vi.spyOn(PRO_BUCKET, 'get');
    onTestFinished(() => { vi.restoreAllMocks(); });
    const request = new Request('https://example.org/pro/file/' + key, { method: 'HEAD', signal: controller.signal });
    const res = await GET({ params: { key }, request, locals: { pro: { tier: 'analyst', email: 'local@example.org' } } } as any);
    expect(head).toHaveBeenCalledOnce();
    expect(get).not.toHaveBeenCalled();
    expect(res.status).toBe(499);
    expect(res.headers.has('Content-Disposition')).toBe(false);
    expect(res.headers.has('Content-Length')).toBe(false);
    expect(PRO_BUCKET.m.size).toBe(0);
});
