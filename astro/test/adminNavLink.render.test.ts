import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// The Header's Admin link shows only in a render the middleware authenticated with the gop_admin cookie,
// and the middleware forces exactly those renders out of Workers Caching. So: the anonymous Header is
// byte-for-byte unchanged (and has no /admin link) on every league, and the one response that carries the
// link is no-store with cache.set(false).
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'ADMIN_PASS' ? 'test-secret' : undefined) }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));

import Header from '../src/components/Header.astro';
import { onRequest } from '../src/middleware';
import { ADMIN_COOKIE, mintAdminCookie } from '../src/utils/adminSession';

const LEAGUES = ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'] as const;
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
// the NBA Cup entry depends on the month: off, so the render does not depend on the day
const header = (locals: Record<string, unknown>) =>
    container.renderToString(Header, { locals: { flagOverrides: { 'bball-nba-cup': false }, ...locals } as any });

describe('the Admin link in the Header', () => {
    test.each(LEAGUES)('%s: absent for a visitor, a preview viewer and a failed cookie; present for an admin', async (league) => {
        for (const locals of [{ league }, { league, preview: true }, { league, adminAuthed: false }]) {
            const html = await header(locals);
            expect(html, JSON.stringify(locals)).not.toContain('nav-admin');
            expect(html, JSON.stringify(locals)).not.toMatch(/href="\/admin/);
        }
        // a failed cookie (false) renders the visitor's Header byte for byte
        expect(await header({ league, adminAuthed: false })).toBe(await header({ league }));
        const admin = await header({ league, adminAuthed: true });
        expect(admin).toContain('<a href="/admin" class="nav-link px-2 link-danger" id="nav-admin">Admin</a>');
        // inside the collapsible nav, so the phone menu has it too
        expect(admin.indexOf('id="nav-admin"')).toBeGreaterThan(admin.indexOf('id="navOptions"'));
    });

    test('the only response that carries it is uncacheable; a visitor response is not touched', async () => {
        const run = async (cookie?: string) => {
            const locals: Record<string, unknown> = {};
            const cacheSet = vi.fn();
            const ctx: any = {
                request: new Request('https://gameonpaper.com/year/2026/players', { headers: cookie ? { cookie } : {} }),
                locals, cache: { set: cacheSet },
                redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
            };
            const res: Response = await (onRequest as any)(ctx, async () => new Response(await header({ ...locals, league: 'cfb' }), { headers: { 'content-type': 'text/html' } }));
            return { html: await res.text(), cc: res.headers.get('Cache-Control'), cacheSet };
        };
        const admin = await run(`${ADMIN_COOKIE}=${await mintAdminCookie('test-secret')}`);
        expect(admin.html).toContain('id="nav-admin"');
        expect(admin.cc).toBe('no-store');
        expect(admin.cacheSet).toHaveBeenCalledWith(false);

        for (const cookie of [undefined, `${ADMIN_COOKIE}=v1.9999999999.deadbeef`]) {
            const visitor = await run(cookie);
            expect(visitor.html).not.toContain('nav-admin');
            expect(visitor.cacheSet).not.toHaveBeenCalledWith(false);
            expect(visitor.cc).not.toBe('no-store');
        }
    });
});
