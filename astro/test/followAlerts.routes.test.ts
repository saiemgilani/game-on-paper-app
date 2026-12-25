// 'follow-alerts' (ACC-2026-0612) on the server: /plus/api/alerts, the control's markup, and the hourly pass end to end on
// memory KV, its push decrypted as the browser would.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { memEnv, memKV } from './helpers/memKV';
import { b64urlToBytes, bytesToB64url, subscriptionId } from '../src/utils/webPush';
import { withoutRoot } from './helpers/astroRoot';

const secrets = vi.hoisted((): Record<string, string | undefined> => ({}));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
const injuries = vi.hoisted(() => ({ rows: [] as any[] }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...await orig<object>(), retrieveRowsFrom: async (_s: string, table: string) => (table === 'espn_injuries' ? injuries.rows : []) }));

const EMAIL = 'fan@example.com';
const ON = { 'follow-alerts': true, 'gop-plus': true, 'web-push': true, pwa: true };
const locals = (flags: Record<string, boolean> = ON, email: string | null = EMAIL) => ({ plus: email && { email }, flagOverrides: flags }) as any;
const kv = () => (memEnv as any).SESSION as KVNamespace;
let browser: { sub: { endpoint: string; keys: { p256dh: string; auth: string } }; pair: CryptoKeyPair };

beforeAll(async () => {
    secrets.PRO_COOKIE_SECRET = crypto.randomUUID();
    const vapid = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    secrets.VAPID_PUBLIC_KEY = bytesToB64url(new Uint8Array(await crypto.subtle.exportKey('raw', vapid.publicKey) as ArrayBuffer));
    secrets.VAPID_PRIVATE_KEY = (await crypto.subtle.exportKey('jwk', vapid.privateKey)).d;
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
    browser = { pair, sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/me', keys: {
        p256dh: bytesToB64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer)), auth: bytesToB64url(crypto.getRandomValues(new Uint8Array(16))) } } };
});
beforeEach(async () => { await kv().delete(`plus:alerts:${EMAIL}`); });

const route = () => import('../src/pages/plus/api/alerts');
const get = async (l = locals()) => ((await route()).GET as any)({ locals: l }) as Promise<Response>;
const origin = 'https://gameonpaper.com';
let revision: string;
const postPayload = async (body: unknown, l = locals(), from = origin, token: string | null = revision) => ((await route()).POST as any)({
    locals: l, request: new Request('https://gameonpaper.com/plus/api/alerts', { method: 'POST',
        headers: { 'content-type': 'application/json', origin: from, ...(token ? { 'X-Alerts-Revision': token } : {}) }, body: JSON.stringify(body) }),
}) as Promise<Response>;
const post = (edit: unknown, l = locals(), from = origin, token: string | null = revision) =>
    postPayload({ edit }, l, from, token);
const porter = { action: 'follow', league: 'nba', kind: 'player', id: '1629008', name: 'Michael Porter Jr.', on: ['status'] };

describe('/plus/api/alerts', () => {
    beforeEach(async () => {
        revision = (await (await get()).json() as { revision: string }).revision;
    });
    test('edits belong to the account that opened the control, even when the next account also has Plus', async () => {
        const other = 'second@example.com';
        expect(revision).toMatch(/^[0-9a-f-]{36}\.[0-9a-f]{64}$/);
        expect((await postPayload(porter, locals(), origin, null)).status).toBe(412);
        expect((await postPayload(porter)).status).toBe(400);
        expect((await post(porter, locals(), origin, null)).status).toBe(412);
        const modified = revision.slice(0, -1) + (revision.endsWith('0') ? '1' : '0');
        expect((await post(porter, locals(), origin, modified)).status).toBe(412);
        for (const body of [porter, { action: 'device', subscription: browser.sub }, { action: 'remove-device', endpoint: browser.sub.endpoint }]) {
            const response = await post(body, locals(ON, other));
            expect(response.status).toBe(412);
            expect(await response.json()).toEqual({ ok: false, error: 'reload alerts' });
        }
        expect(await kv().get(`plus:alerts:${EMAIL}`)).toBeNull();
        expect(await kv().get(`plus:alerts:${other}`)).toBeNull();
    });
    test('needs Plus and every flag it stands on', async () => {
        expect((await get(locals(ON, null))).status).toBe(401);
        expect((await post(porter, locals(ON, null))).status).toBe(401);
        for (const off of Object.keys(ON)) expect((await post(porter, locals({ ...ON, [off]: false }))).status, off).toBe(404);
        expect((await post(porter, locals(), 'https://evil.example')).status).toBe(403);
        expect(await kv().get(`plus:alerts:${EMAIL}`)).toBeNull();
    });
    test('follows and browsers are kept, changed and removed, and an endpoint never comes back', async () => {
        const read = await (await get()).json() as { revision: string };
        expect(read).toEqual({ ok: true, revision: expect.any(String), follows: [], devices: [], key: secrets.VAPID_PUBLIC_KEY, sending: false });
        expect(read.revision).not.toBe(revision);
        const res = await post(porter);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(await res.json()).toMatchObject({ revision, follows: [{ league: 'nba', kind: 'player', id: '1629008', name: 'Michael Porter Jr.', on: ['status'] }] });
        const text = await (await post({ action: 'device', subscription: browser.sub })).text();
        expect(JSON.parse(text).devices).toEqual([await subscriptionId(browser.sub.endpoint)]);
        expect(text).not.toContain('fcm.googleapis.com');
        expect((await (await post({ action: 'remove-device', endpoint: browser.sub.endpoint })).json() as any).devices).toEqual([]);
        expect((await (await post({ ...porter, on: [] })).json() as any).follows).toEqual([]);
        expect(await kv().get(`plus:alerts:${EMAIL}`)).toBeNull();
    });
    test('anything else is refused and nothing is kept', async () => {
        for (const bad of [null, {}, { action: 'follow' }, { ...porter, id: 'x' }, { ...porter, league: 'nhl' }, { action: 'device', subscription: { ...browser.sub, endpoint: 'https://evil.example/x' } },
            { action: 'device', subscription: { ...browser.sub, keys: { ...browser.sub.keys, p256dh: 'x' } } }, { action: 'remove-device' }])
            expect((await post(bad)).status, JSON.stringify(bad)).toBe(400);
        expect(await kv().get(`plus:alerts:${EMAIL}`)).toBeNull();
    });
});

describe('the control', () => {
    const render = async (props: Record<string, unknown>, flags = ON) => {
        const { default: FollowAlerts } = await import('../src/components/FollowAlerts.astro');
        return withoutRoot(await (await AstroContainer.create()).renderToString(FollowAlerts, { props, locals: { ...locals(flags, null), league: 'nba' } }));
    };
    test('is one box an alert the data can answer, locked until the account is read', async () => {
        const html = await render({ follow: { league: 'nfl', kind: 'team', id: 21, name: 'Eagles' } });
        expect(html.match(/type="checkbox"/g)).toHaveLength(2);
        expect(html).toContain('Injury report changes');
        expect(html).toContain('Big move in our ratings');
        expect(html).toMatch(/<fieldset[^>]* disabled/);
        expect(html).toContain('data-id="21"');
        expect(html).not.toMatch(/undefined|NaN/);
    });
    test('is nothing with a flag off, or where the league has no alerts', async () => {
        for (const off of Object.keys(ON)) expect((await render({ follow: { league: 'nfl', kind: 'team', id: 21, name: 'Eagles' } }, { ...ON, [off]: false })).replace(/<!DOCTYPE html>/i, '').trim(), off).toBe('');
        expect((await render({ follow: { league: 'mbb', kind: 'team', id: 1, name: 'Duke' } })).replace(/<!DOCTYPE html>/i, '').trim()).toBe('');
    });
    test('the Plus page lists each follow with its link and its ticks, or says how to start', async () => {
        const html = await render({ list: [{ ...porter, href: '/nba/players/1629008', leagueName: 'NBA' }] });
        expect(html).toContain('href="/nba/players/1629008"');
        expect(html).toMatch(/value="status" checked/);
        expect(html).not.toMatch(/value="high" checked/);
        expect(await render({ list: [] })).toContain('You follow no one yet');
    });
});

describe('the hourly pass', () => {
    test('a real change reaches the follower\'s browser once, and an account whose Plus ended gets nothing', async () => {
        const { gunzipSync } = await import('node:zlib'); const { readFileSync } = await import('node:fs');
        const real = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/follow-alerts.json.gz', import.meta.url))).toString());
        const ent = (expires: string) => JSON.stringify({ tier: 'plus', expires, source: 'comp' });
        const { hasPlus, activeStoredEntitlement } = await import('../src/utils/pro');
        const live = JSON.parse(ent('2099-01-01T00:00:00Z'));
        expect(hasPlus(activeStoredEntitlement(live))).toBe(true);
        const doc = JSON.stringify({ follows: [{ league: 'nba', kind: 'team', id: '13', name: 'Los Angeles Lakers', on: ['status'] }],
            devices: [{ endpoint: browser.sub.endpoint, ...browser.sub.keys }] });
        for (const [email, until] of [[EMAIL, '2099-01-01T00:00:00Z'], ['ended@example.com', '2020-01-01T00:00:00Z']]) {
            await kv().put(`plus:alerts:${email}`, doc); await kv().put(`pro:ent:${email}`, ent(until));
        }
        const { runFollowCron } = await import('../src/resources/followAlerts');
        const env = { SESSION: kv(), ESPN_API_CACHE: memKV(), ...secrets } as any, now = Date.parse('2026-12-25T18:37:00Z');
        const posts: [string, RequestInit][] = [];
        vi.stubGlobal('fetch', async (u: string, i: RequestInit) => { posts.push([u, i]); return new Response(null, { status: 201 }); });
        try {
            injuries.rows = real.nba.filter((r: any) => r.as_of_date === '2026-12-24');
            expect(await runFollowCron(env, now)).toMatchObject({ accounts: 1, sent: 0 });
            injuries.rows = real.nba;
            expect(await runFollowCron(env, now)).toMatchObject({ accounts: 1, sent: 1, left: false });
            expect(await runFollowCron(env, now)).toMatchObject({ sent: 0 });
        } finally { vi.unstubAllGlobals(); await kv().delete('plus:alerts:ended@example.com'); }
        expect(posts).toHaveLength(1);
        const said = JSON.parse(await opened(new Uint8Array(posts[0][1].body as ArrayBuffer)));
        expect(said).toMatchObject({ title: 'Los Angeles Lakers', tag: 'nba:team:13' });
        expect(said.body).toMatch(/^Injury report: .+ out/);
        expect(said.url).toMatch(/^\/nba\/team/);
    });
});

/** RFC 8291, the browser's side: node's own ECDH and HKDF, nothing of webPush.ts */
async function opened(body: Uint8Array): Promise<string> {
    const bytes = (b: ArrayBuffer) => new Uint8Array(b), text = (s: string) => new TextEncoder().encode(s);
    const salt = body.slice(0, 16), sender = body.slice(21, 21 + body[20]), sealed = body.slice(21 + body[20]);
    const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', sender, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, browser.pair.privateKey, 256);
    const hkdf = async (ikm: ArrayBuffer | Uint8Array, s: Uint8Array, info: Uint8Array, n: number) => bytes(await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: s as BufferSource, info: info as BufferSource }, await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveBits']), n * 8));
    const ikm = await hkdf(shared, b64urlToBytes(browser.sub.keys.auth), new Uint8Array([...text('WebPush: info\0'), ...b64urlToBytes(browser.sub.keys.p256dh), ...sender]), 32);
    const cek = await hkdf(ikm, salt, text('Content-Encoding: aes128gcm\0'), 16), nonce = await hkdf(ikm, salt, text('Content-Encoding: nonce\0'), 12);
    const plain = bytes(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), sealed));
    return new TextDecoder().decode(plain.slice(0, plain.lastIndexOf(2)));
}
