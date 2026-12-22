import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, test, vi } from 'vitest';

// /preview/<prerendered page> answered 500 ("unable to find a component instance"): a static page
// has no server route to rewrite into. The surface now sends it to its public URL.
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'ADMIN_PASS' ? 'test-secret' : undefined) }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));

import { onRequest } from '../src/middleware';
import { PRERENDERED_PATHS, PREVIEW_COOKIE, isPrerenderedPath, mintPreviewCookie } from '../src/utils/preview';

const PAGES = join(__dirname, '..', 'src', 'pages');

function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
}

// the route a page file serves: src/pages/changelog/index.astro -> /changelog, sitemap.xml.ts -> /sitemap.xml
function routeOf(file: string): string {
    const rel = relative(PAGES, file).replace(/\\/g, '/').replace(/\.(astro|ts|js|md|mdx)$/, '');
    return ('/' + rel).replace(/\/index$/, '') || '/';
}

describe('PRERENDERED_PATHS', () => {
    test('lists exactly the pages that prerender', () => {
        const prerendered = walk(PAGES)
            .filter((f) => /^\s*export\s+const\s+prerender\s*=\s*true\b/m.test(readFileSync(f, 'utf8')))
            .map(routeOf);
        // a dynamic prerendered route ([param]) would need a pattern, not a path
        expect(prerendered.filter((r) => r.includes('['))).toEqual([]);
        expect([...PRERENDERED_PATHS].sort()).toEqual(prerendered.sort());
    });

    test('a trailing slash does not matter; other paths are not prerendered', () => {
        expect(isPrerenderedPath('/glossary/')).toBe(false);
        expect(isPrerenderedPath('/glossary')).toBe(false);
        expect(isPrerenderedPath('/changelog/')).toBe(true);
        expect(isPrerenderedPath('/glossaryx')).toBe(false);
        expect(isPrerenderedPath('/game/401752746')).toBe(false);
        expect(isPrerenderedPath('/')).toBe(false);
    });
});

describe('the /preview surface and prerendered pages', () => {
    async function visit(path: string) {
        let rewrittenTo: unknown = 'not called';
        const ctx: any = {
            request: new Request(`https://gameonpaper.com${path}`, {
                headers: { cookie: `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}` },
            }),
            locals: {},
            cache: { set: () => {} },
            redirect: (l: string, code = 302) => new Response(null, { status: code, headers: { Location: l } }),
        };
        const res: Response = await (onRequest as any)(ctx, async (rw: unknown) => { rewrittenTo = rw; return new Response('page'); });
        return { res, rewrittenTo };
    }

    test('the authenticated glossary cannot seed the public cache', async () => {
        const { withPreviewCacheGuard } = await import('../src/middleware');
        const request = new Request('https://gameonpaper.com/glossary/');
        const cache = { set: vi.fn() };
        const response = withPreviewCacheGuard({ request, locals: { adminAuthed: true }, cache }, new Response('page'));
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(cache.set).toHaveBeenCalledWith(false);
    });

    test('the glossary keeps its preview session and query', async () => {
        const { res, rewrittenTo } = await visit('/preview/glossary/?sport=basketball');
        expect(res.status).toBe(200);
        expect(rewrittenTo).toBe('/glossary/?sport=basketball');
    });

    test('a prerendered page goes to its public URL, query kept, never rewritten', async () => {
        const { res, rewrittenTo } = await visit('/preview/changelog/?page=2');
        expect(res.status).toBe(302);
        expect(res.headers.get('Location')).toBe('/changelog/?page=2');
        expect(rewrittenTo).toBe('not called');
    });

    test('the changelog too', async () => {
        const { res } = await visit('/preview/changelog/latest');
        expect(res.headers.get('Location')).toBe('/changelog/latest');
    });

    test('a doubled slash reaches the prerendered redirect through the canonical 308, never a rewrite', async () => {
        // /preview/changelog//latest rewrote to a path the router collapsed onto a prerendered page: the same 500
        // (the other // shapes are in doubleSlash.test.ts)
        const first = await visit('/preview///changelog/');
        expect(first.res.status).toBe(308);
        expect(first.rewrittenTo).toBe('not called');
        const second = await visit(first.res.headers.get('Location')!);
        expect(second.res.headers.get('Location')).toBe('/changelog/');
        expect(second.rewrittenTo).toBe('not called');
    });

    test('a server-rendered page still rewrites onto the surface', async () => {
        const { res, rewrittenTo } = await visit('/preview/about');
        expect(res.status).toBe(200);
        expect(rewrittenTo).toBe('/about');
    });
});
