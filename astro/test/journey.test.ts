/**
 * The nightly signed-in journey: POST /api/journey-token (off until its two secrets are set, one test address only)
 * and scripts/lib/journey.mjs, the sign-in the journey and the flag-evidence job share.
 */
import { JSDOM } from 'jsdom';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const secrets: Record<string, string | undefined> = {};
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memEnv } from './helpers/memKV';
import { POST } from '../src/pages/api/journey-token';
import { redeemLoginSession } from '../src/resources/pro';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { verifyPreviewCookie } from '../src/utils/preview';
import { shardPlan } from '../scripts/lib/evidence-shards.mjs';
import { entitlementRedirect, panelTier, previewLoad } from '../scripts/lib/flag-evidence-checks.mjs';
import { gradeJourneyPage, JOURNEY_PAGES, journeyAlert, journeySignIn, keepCookies, mintPreviewCookie, plusViewerRoutes, privateShotRoutes, sessionHolds, sessionPaths } from '../scripts/lib/journey.mjs';

const KEY = 'k'.repeat(40);
const EMAIL = 'journey@example.com';
const kv = memEnv.SESSION;
const soon = () => new Date(Date.now() + 30 * 86_400_000).toISOString();
const ask = (key?: string) => POST({
    request: new Request('https://gameonpaper.com/api/journey-token', { method: 'POST', headers: key ? { authorization: `Bearer ${key}` } : {} }),
    locals: { preview: true },
} as any) as Promise<Response>;

beforeEach(() => {
    kv.m.clear();
    memEnv.PRO_BUCKET.m.clear();
    Object.assign(secrets, { ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret', JOURNEY_KEY: KEY, JOURNEY_EMAIL: EMAIL });
});

describe('POST /api/journey-token', () => {
    test('not set up (either secret missing, or a short key): the 404, whatever is sent', async () => {
        await kv.put(`pro:ent:${EMAIL}`, JSON.stringify({ tier: 'plus', expires: soon() }));
        for (const unset of [{ JOURNEY_KEY: undefined }, { JOURNEY_EMAIL: undefined }, { JOURNEY_EMAIL: 'not an address' }, { JOURNEY_KEY: 'short' }]) {
            Object.assign(secrets, { JOURNEY_KEY: KEY, JOURNEY_EMAIL: EMAIL }, unset);
            expect((await ask(secrets.JOURNEY_KEY ?? KEY)).status).toBe(404);
        }
        expect([...kv.m.keys()].filter((k) => k.startsWith('pro:tok:'))).toEqual([]);
    });

    test('a wrong or missing key is the same 404 and mints nothing', async () => {
        await kv.put(`pro:ent:${EMAIL}`, JSON.stringify({ tier: 'plus', expires: soon() }));
        for (const key of [undefined, 'x'.repeat(40), `${KEY}x`, KEY.slice(1)]) {
            const res = await ask(key);
            expect(res.status).toBe(404);
            expect(res.headers.get('cache-control')).toBe('no-store');
        }
        expect([...kv.m.keys()].filter((k) => k.startsWith('pro:tok:'))).toEqual([]);
    });

    test('the sign-in limit comes first: a burst is answered 429 whatever key it sends', async () => {
        memEnv.PRO_LOGIN_RATE = { limit: async () => ({ success: false }) };
        try {
            expect((await ask(KEY)).status).toBe(429);
            expect((await ask('x'.repeat(40))).status).toBe(429);
        } finally { delete memEnv.PRO_LOGIN_RATE; }
    });

    test('the right key, no entitlement on the test address: 409 with the reason, no token', async () => {
        const res = await ask(KEY);
        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({ ok: false, error: 'the test customer has no live entitlement' });
        expect([...kv.m.keys()].filter((k) => k.startsWith('pro:tok:'))).toEqual([]);
    });

    test('the right key and a live entitlement: a magic-link token for the test address alone', async () => {
        await kv.put(`pro:ent:${EMAIL}`, JSON.stringify({ tier: 'plus', expires: soon() }));
        const res = await ask(KEY);
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        const { ok, token } = await res.json() as { ok: boolean; token: string };
        expect(ok).toBe(true);
        expect((await redeemLoginSession(token, 'a'.repeat(64)))?.email).toBe(EMAIL);
    });
});

describe('scripts/lib/journey.mjs', () => {
    test('mintPreviewCookie mints a cookie the site accepts, until it expires', async () => {
        const nowS = Math.floor(Date.now() / 1000);
        const c = mintPreviewCookie('test-secret', nowS, 3600);
        expect(await verifyPreviewCookie(c, 'test-secret', nowS)).toBe(true);
        expect(await verifyPreviewCookie(c, 'other-secret', nowS)).toBe(false);
        expect(await verifyPreviewCookie(c, 'test-secret', nowS + 3601)).toBe(false);
    });

    test('keepCookies keeps what a response sets and drops what it clears', () => {
        const res = new Response(null, { headers: [['set-cookie', 'a=1; Path=/; HttpOnly'], ['set-cookie', 'b=; Max-Age=0'], ['set-cookie', '__Host-x=y%3D; Secure']] });
        expect(keepCookies({ b: 'old', c: 'kept' }, res)).toEqual({ a: '1', c: 'kept', '__Host-x': 'y%3D' });
    });

    /** A site that answers the three sign-in requests; `over` replaces one step's answer. */
    const site = (over: Record<string, () => Response> = {}) => {
        const calls: { url: string; method: string; cookie: string; auth: string | null; origin: string | null; body: string }[] = [];
        const token = 'ab'.repeat(32);
        const fetchFn: typeof fetch = async (input, init = {}) => {
            const url = input instanceof Request ? input.url : String(input);
            const h = new Headers(init.headers);
            calls.push({ url, method: init.method ?? 'GET', cookie: h.get('cookie') ?? '', auth: h.get('authorization'), origin: h.get('origin'), body: String(init.body ?? '') });
            const step = url.endsWith('/api/journey-token') ? 'token' : init.method === 'POST' ? 'post' : 'get';
            if (over[step]) return over[step]();
            if (step === 'token') return Response.json({ ok: true, token });
            if (step === 'get') return new Response('<form>', { headers: { 'set-cookie': '__Host-gop_pro_auth=nonce; Path=/; Secure; HttpOnly' } });
            return new Response(null, { status: 303, headers: { location: '/plus', 'set-cookie': 'gop_pro=session; Path=/; HttpOnly' } });
        };
        return { calls, fetchFn, token };
    };

    test('journeySignIn: the token, the link, the post; the session cookie and the landing come back', async () => {
        const s = site();
        const jar = { gop_evidence: 'skip' };
        expect(await journeySignIn({ base: 'https://x.test', key: KEY, jar, fetchFn: s.fetchFn })).toEqual({ ok: true, proCookie: 'session', landing: '/plus' });
        expect(s.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
            'POST https://x.test/api/journey-token', `GET https://x.test/pro/auth?t=${s.token}`, 'POST https://x.test/pro/auth',
        ]);
        expect(s.calls[0].auth).toBe(`Bearer ${KEY}`);
        expect(s.calls[1].auth).toBeNull();                       // the key goes to the token route only
        expect(s.calls[2]).toMatchObject({ origin: 'https://x.test', body: `t=${s.token}`, cookie: 'gop_evidence=skip; __Host-gop_pro_auth=nonce' });
    });

    test('journeySignIn names the step that failed, and never throws', async () => {
        const run = (over: Record<string, () => Response>) => journeySignIn({ base: 'https://x.test', key: KEY, fetchFn: site(over).fetchFn });
        expect(await run({ token: () => new Response('Not found', { status: 404 }) })).toMatchObject({ ok: false, step: 'token', problem: expect.stringContaining('404') });
        expect(await run({ token: () => Response.json({ ok: false, error: 'the test customer has no live entitlement' }, { status: 409 }) }))
            .toEqual({ ok: false, step: 'token', problem: 'HTTP 409: the test customer has no live entitlement' });
        expect(await run({ token: () => new Response('<html>Just a moment...', { status: 403 }) })).toEqual({ ok: false, step: 'token', problem: 'HTTP 403' });
        expect(await run({ get: () => new Response('<form>') })).toEqual({ ok: false, step: 'open the link', problem: 'HTTP 200, no nonce cookie' });
        expect(await run({ post: () => new Response(null, { status: 303, headers: { location: '/pro/login?e=expired' } }) }))
            .toEqual({ ok: false, step: 'sign in', problem: 'HTTP 303 to /pro/login?e=expired, no session cookie' });
        // a thrown message that quotes the URL loses its query string: that is where the token rides
        expect(await run({ get: () => { throw new TypeError('fetch failed https://x.test/pro/auth?t=abc123'); } }))
            .toEqual({ ok: false, step: 'open the link', problem: 'no answer: TypeError fetch failed https://x.test/pro/auth' });
    });

    test('the evidence job\'s session reaches /plus (and /pro on a Pro tier) by whole segments, and no public board', () => {
        expect(sessionPaths(null)).toEqual([]);
        expect(sessionPaths('plus')).toEqual(['/plus']);
        expect(sessionPaths('pro')).toEqual(['/plus', '/pro']);
        for (const route of ['/plus', '/plus/fourth-downs', '/plus?league=nfl']) expect(sessionHolds('plus', route), route).toBe(true);
        for (const route of ['/plusx', '/pro/odds', '/pricing', '/year/2025/teams/turnover-luck', '/all-time/players/passing']) expect(sessionHolds('plus', route), route).toBe(false);
        expect(sessionHolds('pro', '/pro/odds')).toBe(true);
        expect(sessionHolds('pro', '/profile')).toBe(false);
        expect(sessionHolds(null, '/plus')).toBe(false);
    });

    test("a manifest route marked viewer: 'plus' is loaded as the test customer, unless another flag reads it as a guest", () => {
        const builder = '/charts/builder?entity=player';
        const routes = plusViewerRoutes({
            players: { viewer: 'plus', routes: [builder, '/shared?a=1#x'] },
            guest: { routes: ['/shared?a=1', '/charts/builder?x=wins'] },
        });
        expect([...routes]).toEqual([builder]);
        expect(sessionPaths('plus', `${builder}#chart`, routes)).toEqual(['/plus', '/charts/builder']);
        expect(sessionHolds('plus', builder, routes)).toBe(true);
        expect(sessionHolds('plus', `${builder}#chart`, routes)).toBe(true);
        // the free builder beside it, a shared page, and any page without a session stay a guest's
        for (const route of ['/charts/builder?x=wins', '/shared?a=1']) expect(sessionHolds('plus', route, routes), route).toBe(false);
        expect(sessionHolds(null, builder, routes)).toBe(false);
    });

    test('a shared guest route cannot publish a Plus screenshot under another fragment', () => {
        const entries = {
            guest: { routes: ['/shared?a=1#other', '/shared?a=2'] },
            paid: { viewer: 'plus', routes: ['/shared?a=1#results'] },
        };
        expect(plusViewerRoutes(entries).size).toBe(0);
        expect([...privateShotRoutes(entries)]).toEqual(['/shared?a=1']);
        // a guest page the owner reviews privately: still loaded as a guest, never shot
        const guest = { ...entries, held: { privateShots: true, routes: ['/held?b=2'] } };
        expect([...privateShotRoutes(guest)]).toEqual(['/shared?a=1', '/held?b=2']);
        expect(plusViewerRoutes(guest).size).toBe(0);
    });

    test.each(['game-finder', 'season-finder-v2', 'bball-season-search'] as const)(
        '%s checks populated tables with Plus and never shares results', flag => {
            const entry = FLAG_EVIDENCE[flag];
            const signedIn = plusViewerRoutes(FLAG_EVIDENCE);
            const withheld = privateShotRoutes(FLAG_EVIDENCE);
            const shards = shardPlan({ [flag]: entry }).flat();
            expect(entry.viewer).toBe('plus');
            // Structure from the rendered finder pages, with all paid values removed.
            const markup = {
                'game-finder': '<table id="game-finder-table"><tbody><tr data-game-id><td></td></tr></tbody></table>',
                'season-finder-v2': '<table id="season-finder-table"><tbody><tr><td></td></tr></tbody></table>',
                'bball-season-search': '<p id="season-search-count"></p><div class="row"><table><tbody><tr><td></td></tr></tbody></table></div>',
            };
            const document = new JSDOM(markup[flag]).window.document;
            const selector = entry.selector!;
            const route = entry.routes[0]!;
            expect(panelTier(flag, route)).toBeNull();
            const grade = () => {
                const root = document.querySelector(selector);
                const tables = root?.tagName === 'TABLE' ? 1 : 0;
                const rows = root?.querySelectorAll('tbody tr').length ?? 0;
                const roots = { [flag]: root ? { present: true, tables, rows } : { present: false } };
                const load = { status: 200, final: '/preview' + route.split('?')[0], roots };
                return previewLoad(flag, route, 'mobile', load, { selector, privateRoute: true, entitled: true, seeded: false });
            };
            expect(grade().ok).toBe(true);
            document.querySelector('tbody')!.replaceChildren();
            expect(document.querySelector(selector)).toBeNull();
            expect(grade().ok).toBe(false);
            document.querySelector('table')!.remove();
            expect(grade().ok).toBe(false);
            for (const route of entry.routes) {
                const league = route.match(/^\/(nfl|nba|wnba|mbb|wbb)\//)?.[1];
                expect(route).toContain('?');
                expect(shards).not.toContain(route);
                expect(withheld.has(route)).toBe(true);
                expect(sessionHolds('plus', route, signedIn)).toBe(true);
                expect(sessionHolds(null, route, signedIn)).toBe(false);
                expect(sessionHolds('plus', route + '&extra=1', signedIn)).toBe(false);
                expect(entitlementRedirect(route, '/preview/' + (league ? league + '/' : '') + 'pricing')).toBe(true);
            }
        },
    );

    test('team season evidence measures the Plus result and keeps the guest pricing redirects league-specific', () => {
        const finder = FLAG_EVIDENCE['team-season-finder'];
        const signedIn = plusViewerRoutes(FLAG_EVIDENCE);
        const withheld = privateShotRoutes(FLAG_EVIDENCE);
        expect(finder.viewer).toBe('plus');
        expect(finder.selector).toBe('#season-finder-table:has(tbody tr td)');
        expect(finder.routes.map(route => route.split('?')[0])).toEqual(['/search/team-seasons', '/nfl/search/team-seasons']);
        for (const route of finder.routes) {
            expect(withheld.has(route)).toBe(true);
            expect(shardPlan({ 'team-season-finder': finder }).flat()).not.toContain(route);
            const nfl = route.startsWith('/nfl/');
            expect(sessionHolds('plus', route, signedIn)).toBe(true);
            expect(sessionHolds(null, route, signedIn)).toBe(false);
            expect(sessionHolds('plus', route + '&sort=season', signedIn)).toBe(false);
            expect(entitlementRedirect(route, nfl ? '/preview/nfl/pricing' : '/preview/pricing')).toBe(true);
            expect(entitlementRedirect(route, '/preview/nba/pricing')).toBe(false);
        }
        expect(entitlementRedirect('/nba/search/team-seasons', '/nba/pricing')).toBe(false);
    });

    test("every viewer: 'plus' route in the manifest is one the middleware gates, so no shard measures it signed out", () => {
        const marked = Object.values(FLAG_EVIDENCE).filter((e) => e.viewer === 'plus');
        expect(marked.length).toBeGreaterThan(0);
        for (const e of marked) for (const r of e.routes) expect(entitlementRedirect(r, '/pricing'), r).toBe(true);
        // and no other flag turns one back into a guest's load
        expect([...plusViewerRoutes(FLAG_EVIDENCE)].sort()).toEqual(marked.flatMap((e) => e.routes).sort());
    });

    test('gradeJourneyPage: a redirect, a wrong status and a page without its signed-in string each fail', () => {
        const [account] = JOURNEY_PAGES;
        expect(gradeJourneyPage(account, { status: 200, body: `<table ${account.expect}>` })).toBeNull();
        expect(gradeJourneyPage(account, { status: 302, location: '/pro/login' })).toMatch(/redirected to \/pro\/login/);
        expect(gradeJourneyPage(account, { status: 500 })).toBe('HTTP 500, expected 200');
        expect(gradeJourneyPage(account, { status: 200, body: '<p id="account-none">' })).toBe(`the page lacks ${account.expect}`);
    });

    test('journeyAlert names the failures and the run, within Discord\'s limit', () => {
        const { content } = journeyAlert('https://gameonpaper.com', [{ step: 'sign in', problem: 'HTTP 500' }, { step: 'account', problem: 'x'.repeat(5000) }], 'https://github.com/o/r/actions/runs/1');
        expect(content).toContain('**Signed-in journey failed on https://gameonpaper.com**\n- sign in: HTTP 500\n- account: xxx');
        expect(content).toContain('Run: https://github.com/o/r/actions/runs/1');
        expect(content.length).toBeLessThanOrEqual(1900);
    });
});
