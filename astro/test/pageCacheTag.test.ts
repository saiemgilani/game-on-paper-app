// astro/test/pageCacheTag.test.ts
// Every cached HTML page carries the 'html' tag (middleware.ts withPageCacheTag), so purge-game's `league-flip`
// preset reaches every cached Header after a league flip. Run against Astro's own cache class: its tags accumulate
// across set() calls and set(false) clears them, which is what the middleware relies on. The class is not exported,
// so it is imported by path: an Astro upgrade that moves it fails this file loudly instead of testing a stand-in.
import { describe, expect, test, vi } from 'vitest';
// @ts-expect-error -- Astro's runtime cache class has no public export or types
import { AstroCache } from '../node_modules/astro/dist/core/cache/runtime/cache.js';

const secrets = vi.hoisted(() => ({}) as Record<string, string | undefined>); // vi.mock factories run before module code
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', () => ({ env: {} }));
import { onRequest, withPageCacheTag, withPreviewCacheGuard } from '../src/middleware';
import { PAGE_CACHE_TAG } from '../src/utils/pageCacheTag';

const html = () => new Response('<html></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
const ctx = (cache: unknown, extra: Record<string, unknown> = {}) => ({ cache, request: new Request('https://gameonpaper.com/'), locals: {}, ...extra });

describe('withPageCacheTag', () => {
    test('a cacheable page gets the tag next to its own', () => {
        const cache = new AstroCache(undefined);
        cache.set({ maxAge: 3600, tags: ['game-completed'] });
        withPageCacheTag(ctx(cache), html());
        expect(cache.options.tags).toEqual(['game-completed', PAGE_CACHE_TAG]);
        expect(cache.options.maxAge).toBe(3600);
    });

    test('a page seeded only by a route rule (a maxAge and no tag of its own) is tagged too', () => {
        const cache = new AstroCache(undefined);
        cache.set({ maxAge: 60 * 60 * 24 * 3 });
        withPageCacheTag(ctx(cache), html());
        expect(cache.options.tags).toEqual([PAGE_CACHE_TAG]);
    });

    test('a page that set no maxAge stays uncached: the tag alone would make Astro emit cache headers', () => {
        const cache = new AstroCache(undefined);
        withPageCacheTag(ctx(cache), html());
        expect(cache.options).toEqual({ tags: [] });
    });

    test('a page that opted out with set(false) stays out', () => {
        const cache = new AstroCache(undefined);
        cache.set({ maxAge: 3600, tags: ['season'] });
        cache.set(false);
        withPageCacheTag(ctx(cache), html());
        expect(cache.options).toEqual({ tags: [] });
    });

    test('an admin render, opted out by withPreviewCacheGuard first, is not tagged', () => {
        const cache = new AstroCache(undefined);
        cache.set({ maxAge: 3600, tags: ['season'] });
        const c = ctx(cache, { locals: { adminAuthed: true } });
        withPageCacheTag(c, withPreviewCacheGuard(c, html()));
        expect(cache.options).toEqual({ tags: [] });
    });

    test('a JSON or image response is left alone', () => {
        const cache = new AstroCache(undefined);
        cache.set({ maxAge: 3600, tags: ['share-card'] });
        withPageCacheTag(ctx(cache), new Response('png', { headers: { 'content-type': 'image/png' } }));
        withPageCacheTag(ctx(cache), Response.json({}));
        expect(cache.options.tags).toEqual(['share-card']);
    });

    // the middleware has two exits, one per telemetry state: the tag has to be applied on both
    test.each([['off', undefined], ['on', 'test-ingest-key']])('the middleware tags a cached page (Worker telemetry %s)', async (_label, key) => {
        secrets.GOP_INGEST_KEY = key;
        vi.stubGlobal('fetch', async () => new Response('{}')); // the telemetry path posts its rows; nothing leaves the test
        try {
            const cache = new AstroCache(undefined);
            const context: any = {
                request: new Request('https://gameonpaper.com/year/2026/players/passing'), locals: {}, cache,
                redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
            };
            // the page's own cache.set runs inside next(), as it does when Astro renders it
            await (onRequest as any)(context, async () => { cache.set({ maxAge: 600, tags: ['season'] }); return html(); });
            expect(cache.options.tags).toEqual(['season', PAGE_CACHE_TAG]);
        } finally {
            secrets.GOP_INGEST_KEY = undefined;
            vi.unstubAllGlobals();
        }
    });

    test('no cache provider (dev, tests) is not an error', () => {
        expect(() => withPageCacheTag(ctx(undefined), html())).not.toThrow();
        expect(() => withPageCacheTag(ctx({ get options() { throw new Error('disabled'); } }), html())).not.toThrow();
    });
});
