/**
 * "Sign out everywhere" (lane G7): pro:acct:<email>.since refuses every gop_pro cookie minted before it, on every
 * reader of the cookie (middleware's /pro and /plus gates, /account, /billing/*), while the browser that asked keeps
 * a fresh one. Cookies from before the feature (no record) keep working.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret' } as Record<string, string>)[k],
}));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memEnv } from './helpers/memKV';
import { onRequest } from '../src/middleware';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { mintProCookie, PRO_COOKIE } from '../src/utils/pro';
import { parseAccount } from '../src/utils/account';
import { proSessionEmail } from '../src/resources/pro';
import { POST as profile } from '../src/pages/account/profile';

const kv = memEnv.SESSION;
const nowS = () => Math.floor(Date.now() / 1000);
const header = async (email: string, mintedS: number) => `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret', mintedS)}`;
const soon = () => new Date(Date.now() + 30 * 86_400_000).toISOString();

beforeEach(async () => {
    kv.m.clear();
    await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: soon() }));
});
afterEach(() => vi.restoreAllMocks());

/** The middleware's answer for `path` with this gop_pro cookie header (and the preview cookie the flags need). */
async function gate(path: string, cookie: string) {
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { headers: { cookie: `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}; ${cookie}` } }),
        locals: {},
        cache: { set: () => {} },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    return (onRequest as any)(ctx, async () => new Response('ok')) as Promise<Response>;
}

describe('proSessionEmail', () => {
    test('no record, or one without `since`: any valid cookie passes (sessions from before the feature survive)', async () => {
        const c = await header('a@example.com', nowS() - 86_400);
        expect(await proSessionEmail(c, 'pro-secret')).toBe('a@example.com');
        await kv.put('pro:acct:a@example.com', JSON.stringify({ name: 'Ada' }));
        expect(await proSessionEmail(c, 'pro-secret')).toBe('a@example.com');
    });

    test('a cookie minted before `since` is refused; one minted at or after it passes', async () => {
        const t = nowS();
        await kv.put('pro:acct:a@example.com', JSON.stringify({ since: t }));
        expect(await proSessionEmail(await header('a@example.com', t - 1), 'pro-secret')).toBeNull();
        expect(await proSessionEmail(await header('a@example.com', t), 'pro-secret')).toBe('a@example.com');
        // another address's record changes nothing for this one
        await kv.put('pro:acct:b@example.com', JSON.stringify({ since: t + 10 }));
        expect(await proSessionEmail(await header('a@example.com', t), 'pro-secret')).toBe('a@example.com');
    });

    test('KV not answering fails closed; a bad signature never reaches KV', async () => {
        const get = vi.spyOn(kv, 'get');
        expect(await proSessionEmail(`${PRO_COOKIE}=v1.9999999999.YUBleGFtcGxlLmNvbQ.bad`, 'pro-secret')).toBeNull();
        expect(get).not.toHaveBeenCalled();
        get.mockRejectedValueOnce(new Error('KV down'));
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await proSessionEmail(await header('a@example.com', nowS()), 'pro-secret')).toBeNull();
    });

    test('the record keeps `since` through a parse; junk is dropped', () => {
        expect(parseAccount({ since: 1_800_000_000, name: 'Ada' })).toEqual({ name: 'Ada', since: 1_800_000_000 });
        for (const since of ['1800000000', -5, 1.5, null]) expect(parseAccount({ since })).toEqual({});
    });
});

describe('sign out everywhere', () => {
    test("the button refuses every other device's cookie at every gate, and re-signs this browser in", async () => {
        const old = nowS() - 3_600;
        const mine = await header('a@example.com', old);
        const phone = await header('a@example.com', old);
        expect((await gate('/pro', phone)).status).toBe(200);

        const r = await profile({
            request: new Request('https://gameonpaper.com/account/profile', {
                method: 'POST', body: new URLSearchParams({ action: 'signout-all' }),
                headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: mine },
            }),
            locals: { preview: true },
        } as any);
        expect(r.status).toBe(303);
        expect(r.headers.get('location')).toContain('profile=signed-out-all');
        const fresh = r.headers.get('set-cookie')!.split(';')[0];
        expect(fresh.startsWith(`${PRO_COOKIE}=`)).toBe(true);

        // the other device, and this browser's old cookie: out at the /pro and /plus gates and on the account pages
        for (const c of [phone, mine]) {
            expect(await proSessionEmail(c, 'pro-secret')).toBeNull();
            expect((await gate('/pro', c)).headers.get('location')).toContain('/pricing');
            expect((await gate('/plus', c)).headers.get('location')).toContain('/pricing');
        }
        // this browser's new cookie
        expect(await proSessionEmail(fresh, 'pro-secret')).toBe('a@example.com');
        expect((await gate('/pro', fresh)).status).toBe(200);
    });

    test('signed out: nothing is written', async () => {
        const r = await profile({
            request: new Request('https://gameonpaper.com/account/profile', { method: 'POST', body: new URLSearchParams({ action: 'signout-all' }), headers: { 'content-type': 'application/x-www-form-urlencoded' } }),
            locals: { preview: true },
        } as any);
        expect(r.headers.get('location')).toBe('/pro/login');
        expect(await kv.get('pro:acct:a@example.com')).toBeNull();
    });

    test('every reader of the gop_pro cookie goes through proSessionEmail', () => {
        const src = new URL('../src', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
        const files: string[] = [];
        const walk = (d: string) => readdirSync(d).forEach((f) => { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : /\.(ts|astro|svelte)$/.test(f) && files.push(p); });
        walk(src);
        const direct = files.filter((f) => !/[\\/](utils|resources)[\\/]pro\.ts$/.test(f) && /verifyProCookie\(/.test(readFileSync(f, 'utf8')));
        expect(direct).toEqual([]);
    });
});
