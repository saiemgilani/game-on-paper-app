// Every /nhl page is the site's 404 to a visitor while the 'nhl' flag is in preview, and itself to a preview viewer.
import { expect, test, vi } from 'vitest';

vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', () => ({ env: {} }));

import { onRequest } from '../../src/middleware';

const rewriteOf = async (path: string, flagOverrides: Record<string, boolean>) => {
    let to: unknown = 'next was not called';
    const url = new URL(`https://gameonpaper.com${path}`);
    const ctx: any = { url, request: new Request(url), locals: { flagOverrides }, cookies: { get: () => undefined }, cache: { set: () => {} },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }) };
    await (onRequest as any)(ctx, async (r?: unknown) => { to = r; return new Response('ok'); });
    return to;
};

test.each(['/nhl', '/nhl/', '/nhl/skaters', '/nhl/goalies', '/nhl/teams', '/nhl/games?date=2026-12-26'])('%s: 404 with the flag off, the page with it on', async (path) => {
    expect(await rewriteOf(path, { nhl: false })).toBe('/404');
    expect(await rewriteOf(path, { nhl: true })).toBeUndefined();
});
