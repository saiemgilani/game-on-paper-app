import { describe, expect, test, vi } from 'vitest';

// Astro's router collapses runs of slashes; the middleware's gates and redirects read url.pathname.
// Before the canonical redirect covered //, the two disagreed: /cfb//evil.com 301'd to //evil.com
// (a protocol-relative Location, i.e. off-site), and /preview/cfb//admin remapped to //admin, which
// passed the /admin check and rendered /admin for a preview-cookie holder.
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret' } as Record<string, string>)[k] }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', () => ({ env: {} }));

import { canonicalPath, onRequest } from '../src/middleware';
import { PREVIEW_COOKIE, mintPreviewCookie } from '../src/utils/preview';

async function run(path: string, { cookie = false, method = 'GET' } = {}) {
    let nextCalled = false;
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, {
            method,
            headers: cookie ? { cookie: `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}` } : {},
        }),
        locals: {},
        cache: { set: () => {} },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    const res: Response = await (onRequest as any)(ctx, async () => { nextCalled = true; return new Response('ok'); });
    return { res, nextCalled, loc: res.headers.get('Location') };
}

const offSite = (loc: string | null) => loc !== null && /^[/\\]{2}|^[a-z][a-z0-9+.-]*:/i.test(loc);

describe('runs of slashes are canonicalized before any gate or redirect', () => {
    test.each([
        ['/cfb//evil.com', '/cfb/evil.com'],
        ['//evil.com?preview_key=x', '/evil.com?preview_key=x'],
        ['//evil.com/index.html', '/evil.com/index.html'],
        ['/preview//evil.com', '/preview/evil.com'],
        ['/preview/cfb//evil.com', '/preview/cfb/evil.com'],
        ['/preview/cfb//admin', '/preview/cfb/admin'],
        ['/preview/cfb//pro/board', '/preview/cfb/pro/board'],
        ['/preview/changelog//latest', '/preview/changelog/latest'],
        ['/a///b?x=1', '/a/b?x=1'],
    ])('%s -> 308 %s without rendering', async (raw, canon) => {
        for (const cookie of [false, true]) {
            const { res, nextCalled, loc } = await run(raw, { cookie });
            expect(nextCalled).toBe(false);
            expect(res.status).toBe(308);
            expect(loc).toBe(canon);
        }
    });

    test('a backslash, raw or encoded, never becomes a protocol-relative Location', async () => {
        for (const raw of ['/cfb/\\evil.com', '/preview/cfb/%5C%5Cevil.com', '/%5C%5Cevil.com', '/cfb/%2F%2Fevil.com', '/preview/cfb//evil.com/index.html']) {
            let path = raw;
            for (let hop = 0; hop < 4; hop++) { // follow the redirects, as a browser would
                const { loc } = await run(path, { cookie: true });
                expect(offSite(loc), `${raw} hop ${hop}: ${loc}`).toBe(false);
                if (!loc) break;
                path = loc;
            }
        }
        expect(canonicalPath('/a/%5C%5Cb')).toBe('/a/b');
    });

    test('a preview cookie never reaches /admin through the legacy remap, GET or POST', async () => {
        for (const method of ['GET', 'POST']) {
            const first = await run('/preview/cfb//admin/api/pro-entitlement', { cookie: true, method });
            expect(first.nextCalled).toBe(false);
            const second = await run(first.loc!, { cookie: true, method });
            expect(second.nextCalled).toBe(false);
            expect(second.loc).toBe('/admin/api/pro-entitlement');
        }
    });

    test('a clean path is untouched', async () => {
        for (const p of ['/game/401752746', '/players/1?season=2025']) {
            expect(canonicalPath(p.split('?')[0])).toBe(p.split('?')[0]);
            expect((await run(p)).loc).toBeNull();
        }
    });
});
