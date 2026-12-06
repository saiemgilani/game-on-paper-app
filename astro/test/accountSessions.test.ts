/**
 * "Sign out everywhere" (lane G7): pro:since:<email> refuses every gop_pro cookie minted before it, on every reader
 * of the cookie (middleware's /pro and /plus gates, /account, /billing/*), while the browser that asked keeps a fresh
 * one if it signed in within the hour. Cookies from before the feature (no key) keep working.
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
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { mintProCookie, PRO_AUTH_NONCE_COOKIE, PRO_COOKIE, PRO_COOKIE_TTL_S, proCookieIssuedS } from '../src/utils/pro';
import { createLoginToken, proSessionEmail, redeemLoginSession, redeemLoginToken, signOutEverywhere } from '../src/resources/pro';
import { POST as profile } from '../src/pages/account/profile';

const kv = memEnv.SESSION;
const nowS = () => Math.floor(Date.now() / 1000);
const header = async (email: string, mintedS: number) => `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret', mintedS)}`;
const soon = () => new Date(Date.now() + 30 * 86_400_000).toISOString();

beforeEach(async () => {
    kv.m.clear();
    memEnv.PRO_BUCKET.m.clear();
    await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: soon() }));
});
afterEach(() => vi.restoreAllMocks());

/** Press "Sign out everywhere" with this cookie header. */
const press = (cookie: string) => profile({
    request: new Request('https://gameonpaper.com/account/profile', {
        method: 'POST', body: new URLSearchParams({ action: 'signout-all' }),
        headers: { 'content-type': 'application/x-www-form-urlencoded', cookie },
    }),
    locals: { preview: true },
} as any) as Promise<Response>;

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
    test('no key: any valid cookie passes (sessions from before the feature survive)', async () => {
        const c = await header('a@example.com', nowS() - 86_400);
        expect(await proSessionEmail(c, 'pro-secret')).toBe('a@example.com');
        await kv.put('pro:acct:a@example.com', JSON.stringify({ name: 'Ada' }));
        expect(await proSessionEmail(c, 'pro-secret')).toBe('a@example.com');
    });

    test('a cookie minted before `since` is refused; one minted at or after it passes', async () => {
        const t = nowS();
        await kv.put('pro:since:a@example.com', String(t));
        expect(await proSessionEmail(await header('a@example.com', t - 1), 'pro-secret')).toBeNull();
        expect(await proSessionEmail(await header('a@example.com', t), 'pro-secret')).toBe('a@example.com');
        // another address's record changes nothing for this one
        await kv.put('pro:since:b@example.com', String(t + 10));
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

    test("a profile write after the press can't bring old cookies back: the key is the button's own", async () => {
        const old = await header('a@example.com', nowS() - 600);
        await press(old);
        await kv.put('pro:acct:a@example.com', JSON.stringify({ name: 'Ada' }));   // as a stale read-modify-write would
        const r = await profile({
            request: new Request('https://gameonpaper.com/account/profile', { method: 'POST', body: new URLSearchParams({ action: 'name', name: 'Eve' }), headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: await header('a@example.com', nowS()) } }),
            locals: { preview: true },
        } as any);
        expect(r.headers.get('location')).toContain('name-saved');
        expect(await proSessionEmail(old, 'pro-secret')).toBeNull();
    });
});

describe('sign out everywhere', () => {
    test("the button refuses every other device's cookie at every gate, and re-signs this browser in", async () => {
        const mine = await header('a@example.com', nowS() - 600);
        const phone = await header('a@example.com', nowS() - 5 * 86_400);
        expect((await gate('/pro', phone)).status).toBe(200);
        expect((await gate('/plus', phone)).status).toBe(200);

        const r = await press(mine);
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
        expect((await gate('/plus', fresh)).status).toBe(200);
    });

    test('pressed from a sign-in older than an hour (a stolen cookie, say), this browser is signed out too', async () => {
        const stale = await header('a@example.com', nowS() - 2 * 3_600);
        const r = await press(stale);
        expect(r.headers.get('location')).toBe('/pro/login?err=signed-out-all');
        expect(r.headers.get('set-cookie')).toMatch(/^gop_pro=;/);
        expect(await proSessionEmail(stale, 'pro-secret')).toBeNull();
    });

    test('signed out: nothing is written', async () => {
        const r = await profile({
            request: new Request('https://gameonpaper.com/account/profile', { method: 'POST', body: new URLSearchParams({ action: 'signout-all' }), headers: { 'content-type': 'application/x-www-form-urlencoded' } }),
            locals: { preview: true },
        } as any);
        expect(r.headers.get('location')).toBe('/pro/login');
        expect([...kv.m.keys()].filter((k) => k.startsWith('pro:since:'))).toEqual([]);
    });

    test("the button's own cookie is no sign-in: it can't press again to renew itself, nor change the email", async () => {
        const r = await press(await header('a@example.com', nowS() - 600));
        const given = r.headers.get('set-cookie')!.split(';')[0];
        expect(await proSessionEmail(given, 'pro-secret')).toBe('a@example.com');
        const change = await profile({
            request: new Request('https://gameonpaper.com/account/profile', { method: 'POST', body: new URLSearchParams({ action: 'email', email: 'x@example.com' }), headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: given } }),
            locals: { preview: true },
        } as any);
        expect(change.headers.get('location')).toContain('email-reauth');
        expect((await press(given)).headers.get('location')).toBe('/pro/login?err=signed-out-all');
    });

    test('the key lives as long as the cookies it refuses; a failed write says so; junk in it refuses', async () => {
        const pressed = Date.now();
        await press(await header('a@example.com', nowS() - 600));
        // every cookie minted before the press expires before the key does
        expect(kv.m.get('pro:since:a@example.com')!.exp!).toBeGreaterThanOrEqual(Math.floor(pressed / 1000) * 1000 + PRO_COOKIE_TTL_S * 1000);
        const put = kv.put.bind(kv);
        vi.spyOn(kv, 'put').mockImplementation(async (k: string, ...rest: any[]) => { if (k.startsWith('pro:since:')) throw new Error('429'); return put(k, ...rest); });
        expect((await press(await header('a@example.com', nowS()))).headers.get('location')).toContain('signout-failed');
        vi.restoreAllMocks();
        for (const junk of ['junk', '', ' ', '0', '-5', '1e3']) {
            await kv.put('pro:since:a@example.com', junk);
            expect(await proSessionEmail(await header('a@example.com', nowS()), 'pro-secret'), JSON.stringify(junk)).toBeNull();
        }
        // and a spent link's retry
        const t = await createLoginToken('a@example.com');
        const nonce = 'e'.repeat(64);
        await kv.delete('pro:since:a@example.com');
        expect(await redeemLoginToken(t, nonce)).toBe('a@example.com');
        await kv.put('pro:since:a@example.com', '');
        expect(await redeemLoginToken(t, nonce)).toBeNull();
    });

    test("a spent magic link's retry window can't sign back in past a later sign-out", async () => {
        const t = await createLoginToken('a@example.com');
        const nonce = 'c'.repeat(64);
        const at = Date.now();
        expect(await redeemLoginToken(t, nonce, at)).toBe('a@example.com');
        expect(await redeemLoginToken(t, nonce, at + 1_000)).toBe('a@example.com');   // its response lost: the same browser again
        await signOutEverywhere('a@example.com', Math.floor(at / 1000) + 2);
        expect(await redeemLoginToken(t, nonce, at + 3_000)).toBeNull();
    });

    test("a retry's cookie counts from the first spend, so a sign-out after that refuses it even if the retry read KV stale", async () => {
        const t = await createLoginToken('a@example.com');
        const nonce = 'f'.repeat(64);
        const at = Date.now() - 20_000;
        expect(await redeemLoginSession(t, nonce, at)).toEqual({ email: 'a@example.com', issuedS: Math.floor(at / 1000) });
        const retry = await redeemLoginSession(t, nonce, at + 10_000);   // the sign-out below not seen yet
        expect(retry).toEqual({ email: 'a@example.com', issuedS: Math.floor(at / 1000) });
        await signOutEverywhere('a@example.com', Math.floor(at / 1000) + 5);
        expect(await proSessionEmail(await header('a@example.com', retry!.issuedS), 'pro-secret')).toBeNull();
    });

    test('/pro/auth mints the retry its cookie at the first spend', async () => {
        const { default: Page } = await import('../src/pages/pro/auth.astro');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const t = await createLoginToken('a@example.com');
        const spend = async () => (await container.renderToResponse(Page, {
            request: new Request('https://gameonpaper.com/pro/auth', {
                method: 'POST', body: new URLSearchParams({ t }),
                headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: `${PRO_AUTH_NONCE_COOKIE}=${'a'.repeat(64)}` },
            }),
            locals: { preview: true } as any,
        })).headers.get('set-cookie')!.split(';')[0].slice(PRO_COOKIE.length + 1);
        const first = proCookieIssuedS(await spend());
        vi.useFakeTimers({ now: Date.now() + 20_000, toFake: ['Date'] });
        try {
            expect(proCookieIssuedS(await spend())).toBe(first);
        } finally { vi.useRealTimers(); }
    });

    test('a cookie stolen within the hour can press the button, but the owner signing in again and pressing it revokes that', async () => {
        const stolen = await header('a@example.com', nowS() - 120);
        const theirs = (await press(stolen)).headers.get('set-cookie')!.split(';')[0];
        expect(await proSessionEmail(theirs, 'pro-secret')).toBe('a@example.com');
        // the owner, a fresh sign-in a few seconds later (the inbox proved it), presses it
        vi.useFakeTimers({ now: Date.now() + 3_000, toFake: ['Date'] });
        try {
            const r2 = await press(await header('a@example.com', nowS()));
            expect(r2.headers.get('location')).toContain('profile=signed-out-all');
            expect(await proSessionEmail(theirs, 'pro-secret')).toBeNull();
            expect(await proSessionEmail(r2.headers.get('set-cookie')!.split(';')[0], 'pro-secret')).toBe('a@example.com');
        } finally { vi.useRealTimers(); }
    });

    test('every reader of the gop_pro cookie goes through proSessionEmail', { timeout: 30_000 }, () => {
        const src = new URL('../src', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
        const files: string[] = [];
        const walk = (d: string) => readdirSync(d).forEach((f) => { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : /\.(ts|astro|svelte)$/.test(f) && files.push(p); });
        walk(src);
        expect(files.length).toBeGreaterThan(50);
        const direct = files.filter((f) => {
            if (/[\\/](utils|resources)[\\/]pro\.ts$/.test(f)) return false;
            const src = readFileSync(f, 'utf8');
            // verifying the cookie directly, or reading it raw at all (proSession reads it itself)
            return /verifyProCookie\b/.test(src) || /readCookie\([^)]*\bPRO_COOKIE\b/.test(src);
        });
        expect(direct).toEqual([]);
    });
});
