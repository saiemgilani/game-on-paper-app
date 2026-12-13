/**
 * 'web-push' (NM-0385 Phase 1): the payload encryption against RFC 8291's own example, the VAPID signature, the
 * subscription checks, the alert text and the cron pass (utils/webPush.ts).
 */
import { describe, expect, test, vi } from 'vitest';
import {
    b64urlToBytes, bytesToB64url, encryptPayload, followable, gameOutcome, importP256Private, keysMatch, parseSubscription,
    pushKeys, pushRunLog, pushSendingOn, runPushAlerts, subscriptionId, uaKeyUsable, vapidAuthorization, vapidSubject, watchKey,
    watchMeta, watchTtlS, kickoffOf, lastPlayAt, noonEastern, type PushGame, type PushKv, type PushStatusHeader,
} from '../src/utils/webPush';

// RFC 8291 Appendix A
const RFC = {
    plaintext: 'When I grow up, I want to be a watermelon',
    asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
    asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
    uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
    uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    salt: 'DGv6ra1nlYgDCS1FRnbzlw',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

describe('encryptPayload (RFC 8291)', () => {
    test("reproduces the RFC's example message byte for byte", async () => {
        const asPublic = b64urlToBytes(RFC.asPublic);
        const privateKey = await importP256Private(b64urlToBytes(RFC.asPrivate), asPublic, 'ECDH');
        const out = await encryptPayload(new TextEncoder().encode(RFC.plaintext), b64urlToBytes(RFC.uaPublic), b64urlToBytes(RFC.auth),
            { salt: b64urlToBytes(RFC.salt), asKeys: { privateKey, publicKey: asPublic } });
        expect(bytesToB64url(out)).toBe(RFC.body);
    });

    test('fresh keys and salt each time, and refuses an oversized payload', async () => {
        const ua = b64urlToBytes(RFC.uaPublic), auth = b64urlToBytes(RFC.auth);
        const a = await encryptPayload(new TextEncoder().encode('x'), ua, auth);
        const b = await encryptPayload(new TextEncoder().encode('x'), ua, auth);
        expect(bytesToB64url(a)).not.toBe(bytesToB64url(b));
        expect(a.length).toBe(21 + 65 + 1 + 1 + 16);  // header, key, plaintext, delimiter, tag
        await expect(encryptPayload(new Uint8Array(3001), ua, auth)).rejects.toThrow('too large');
    });
});

async function newKeys() {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer);
    return { pub: bytesToB64url(pub), priv: jwk.d!, verifyKey: pair.publicKey };
}

describe('VAPID (RFC 8292)', () => {
    test('a 12-hour ES256 token for the endpoint origin, verifiable with the public key', async () => {
        const k = await newKeys();
        const keys = pushKeys(k.pub, k.priv)!;
        const header = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', keys, 'https://gameonpaper.com', 1_000_000);
        const m = header.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/)!;
        expect(m[4]).toBe(k.pub);
        expect(JSON.parse(new TextDecoder().decode(b64urlToBytes(m[1])))).toEqual({ typ: 'JWT', alg: 'ES256' });
        expect(JSON.parse(new TextDecoder().decode(b64urlToBytes(m[2])))).toEqual({ aud: 'https://fcm.googleapis.com', exp: 1_000_000 + 43_200, sub: 'https://gameonpaper.com' });
        const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k.verifyKey, b64urlToBytes(m[3]), new TextEncoder().encode(`${m[1]}.${m[2]}`));
        expect(ok).toBe(true);
    });

    test('a missing or malformed key pair is off', async () => {
        const k = await newKeys();
        expect(pushKeys(k.pub, k.priv)).not.toBeNull();
        expect(pushKeys(undefined, k.priv)).toBeNull();
        expect(pushKeys(k.pub, '')).toBeNull();
        expect(pushKeys(k.pub.slice(2), k.priv)).toBeNull();
        expect(pushKeys(k.pub, `${k.priv}AA`)).toBeNull();
        expect(pushKeys('not base64!', k.priv)).toBeNull();
    });

    test('sending needs both flags, the key pair and the go-live switch', async () => {
        const k = await newKeys();
        const env = { VAPID_PUBLIC_KEY: k.pub, VAPID_PRIVATE_KEY: k.priv, WEB_PUSH_SEND: '1' };
        const flags = { 'web-push': 'preview', pwa: 'preview' };
        expect(pushSendingOn(flags, env)).toBe(true);
        expect(pushSendingOn(flags, { ...env, WEB_PUSH_SEND: undefined })).toBe(false);
        expect(pushSendingOn(flags, { ...env, WEB_PUSH_SEND: 'true' })).toBe(false);
        expect(pushSendingOn(flags, { ...env, VAPID_PRIVATE_KEY: undefined })).toBe(false);
        expect(pushSendingOn({ ...flags, 'web-push': 'off' }, env)).toBe(false);
        expect(pushSendingOn({ ...flags, pwa: 'off' }, env)).toBe(false);
    });

    test('the subject is a mailto or https contact, else the site', () => {
        expect(vapidSubject('mailto:ops@example.com')).toBe('mailto:ops@example.com');
        expect(vapidSubject('https://gameonpaper.com/contact')).toBe('https://gameonpaper.com/contact');
        expect(vapidSubject(undefined)).toBe('https://gameonpaper.com');
        expect(vapidSubject('ops@example.com')).toBe('https://gameonpaper.com');
    });
});

const SUB = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc:def', keys: { p256dh: RFC.uaPublic, auth: RFC.auth } };

describe('subscriptions', () => {
    test('only https endpoints on the known push services, with keys of the right size', () => {
        expect(parseSubscription(SUB)).toEqual({ endpoint: SUB.endpoint, p256dh: RFC.uaPublic, auth: RFC.auth });
        for (const endpoint of ['https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/QAbc',
            'https://wns2-par02p.notify.windows.com/w/?token=x'])
            expect(parseSubscription({ ...SUB, endpoint }), endpoint).not.toBeNull();
        for (const endpoint of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x',
            'https://user:pw@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://169.254.169.254/x', `https://fcm.googleapis.com/${'a'.repeat(600)}`])
            expect(parseSubscription({ ...SUB, endpoint }), endpoint).toBeNull();
        expect(parseSubscription({ ...SUB, keys: { p256dh: RFC.uaPublic.slice(4), auth: RFC.auth } })).toBeNull();
        expect(parseSubscription({ ...SUB, keys: { p256dh: RFC.uaPublic, auth: `${RFC.auth}AA` } })).toBeNull();
        expect(parseSubscription({ endpoint: SUB.endpoint })).toBeNull();
        expect(parseSubscription(null)).toBeNull();
    });

    test('a stable 32-hex id per endpoint, and a follow key per subscription and game', async () => {
        const id = await subscriptionId(SUB.endpoint);
        expect(id).toMatch(/^[0-9a-f]{32}$/);
        expect(await subscriptionId(SUB.endpoint)).toBe(id);
        expect(await subscriptionId(`${SUB.endpoint}x`)).not.toBe(id);
        expect(watchKey(id, 'nfl', '401772900')).toBe(`push:watch:${id}:nfl:401772900`);
    });

    test('the metadata fits KV, and a follow lasts from a day to two weeks', () => {
        const sub = parseSubscription(SUB)!;
        expect(watchMeta(sub, 123)).toEqual({ e: sub.endpoint, p: sub.p256dh, a: sub.auth, k: 123 });
        expect(watchMeta(sub, null)).toEqual({ e: sub.endpoint, p: sub.p256dh, a: sub.auth });
        expect(watchMeta({ ...sub, endpoint: `${sub.endpoint}${'a'.repeat(800)}` }, null)).toBeNull();
        const now = Date.UTC(2026, 11, 13);
        expect(watchTtlS(null, now)).toBe(2 * 86400);
        expect(watchTtlS(now + 3600_000, now)).toBe(2 * 86400 + 3600);
        expect(watchTtlS(now - 5 * 86400_000, now)).toBe(2 * 86400);
        expect(watchTtlS(now + 30 * 86400_000, now)).toBe(14 * 86400);
    });

    test("a game is followable while ESPN has it scheduled or in play, with ESPN's kickoff", () => {
        const h = (state: string, date = '2026-12-13T18:00Z') => ({ competitions: [{ date, status: { type: { state } } }] });
        expect(followable(h('pre'))).toEqual({ kickoff: Date.parse('2026-12-13T18:00Z') });
        expect(followable(h('in'))).toEqual({ kickoff: Date.parse('2026-12-13T18:00Z') });
        expect(followable(h('post'))).toBeNull();
        expect(followable(h('pre', 'soon'))).toBeNull();
        expect(followable(null)).toBeNull();
        expect(followable({})).toBeNull();
    });

    test('an off-curve browser key and a mismatched VAPID pair are caught', async () => {
        expect(await uaKeyUsable(RFC.uaPublic)).toBe(true);
        const bent = b64urlToBytes(RFC.uaPublic);
        bent[64] ^= 1;  // the size check passes, the point is off the curve
        expect(await uaKeyUsable(bytesToB64url(bent))).toBe(false);
        const [a, b] = [await newKeys(), await newKeys()];
        expect(await keysMatch(pushKeys(a.pub, a.priv)!)).toBe(true);
        expect(await keysMatch(pushKeys(a.pub, b.priv)!)).toBe(false);
    });
});

const header = (state: string, completed: boolean, home: string, away: string, name = 'STATUS_FINAL', date?: number): PushStatusHeader => ({
    competitions: [{
        ...(date === undefined ? {} : { date: new Date(date).toISOString() }),
        status: { type: { state, completed, name } },
        competitors: [
            { homeAway: 'home', score: home, team: { shortDisplayName: 'Ohio State' } },
            { homeAway: 'away', score: away, team: { shortDisplayName: 'Michigan' } },
        ],
    }],
});

describe('gameOutcome', () => {
    test('a final names the winner first and links the league page', () => {
        expect(gameOutcome(header('post', true, '31', '24'), 'cfb', '401752900')).toEqual({ kind: 'final', alert: {
            title: 'Final: Ohio State 31, Michigan 24', body: 'Tap for the box score, win probability and every play.',
            url: '/game/401752900', tag: 'final-cfb-401752900' } });
        const nfl = gameOutcome(header('post', true, '17', '20'), 'nfl', '401772900');
        expect(nfl).toMatchObject({ kind: 'final', alert: { title: 'Final: Michigan 20, Ohio State 17', url: '/nfl/game/401772900' } });
        expect(gameOutcome(header('post', true, '20', '20'), 'nfl', '401772900')).toMatchObject({ alert: { title: 'Final: Michigan 20, Ohio State 20' } });
    });

    test('in play, scheduled, half-read or unreadable is pending; canceled is gone', () => {
        expect(gameOutcome(header('in', false, '7', '3', 'STATUS_IN_PROGRESS'), 'cfb', '1')).toEqual({ kind: 'pending' });
        expect(gameOutcome(header('pre', false, '0', '0', 'STATUS_SCHEDULED'), 'cfb', '1')).toEqual({ kind: 'pending' });
        expect(gameOutcome(header('post', false, '0', '0', 'STATUS_POSTPONED'), 'cfb', '1')).toEqual({ kind: 'pending' });
        expect(gameOutcome(header('post', true, '', '24'), 'cfb', '1')).toEqual({ kind: 'pending' });
        expect(gameOutcome(null, 'cfb', '1')).toEqual({ kind: 'pending' });
        expect(gameOutcome(header('post', false, '0', '0', 'STATUS_CANCELED'), 'cfb', '1')).toEqual({ kind: 'gone' });
    });
});

// ---- the cron pass ----

function fakeKv() {
    const store = new Map<string, { value: string; metadata?: unknown }>();
    const kv: PushKv & { store: typeof store } = {
        store,
        list: vi.fn(async ({ prefix, cursor }: { prefix: string; cursor?: string }) => {
            const names = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
            const start = cursor ? Number(cursor) : 0;
            const keys = names.slice(start, start + 2).map((name) => ({ name, metadata: store.get(name)!.metadata }));
            const next = start + 2;
            return next < names.length ? { keys, list_complete: false, cursor: String(next) } : { keys, list_complete: true };
        }),
        get: vi.fn(async (key: string) => (store.has(key) ? JSON.parse(store.get(key)!.value) : null)),
        put: vi.fn(async (key: string, value: string, opts?: { metadata?: unknown }) => { store.set(key, { value, metadata: opts?.metadata }); }),
        delete: vi.fn(async (key: string) => { store.delete(key); }),
    };
    return kv;
}

const NOW = Date.UTC(2026, 11, 13, 20);

async function follow(kv: ReturnType<typeof fakeKv>, endpoint: string, league: 'cfb' | 'nfl', game: string, kickoff?: number) {
    const sub = parseSubscription({ ...SUB, endpoint })!;
    const id = await subscriptionId(endpoint);
    await kv.put(watchKey(id, league, game), '1', { metadata: watchMeta(sub, kickoff ?? null) });
    return id;
}

async function run(kv: ReturnType<typeof fakeKv>, status: (l: string, g: string) => PushStatusHeader | PushGame | null, post: (e: string) => number, extra = {}) {
    const k = await newKeys();
    const posts: { endpoint: string; init: RequestInit }[] = [];
    const statusCalls: string[] = [];
    const result = await runPushAlerts({
        kv, keys: pushKeys(k.pub, k.priv)!, subject: 'https://gameonpaper.com', now: NOW,
        status: async (l, g) => {
            statusCalls.push(`${l}:${g}`);
            const v = status(l, g);
            return v && 'header' in v ? v : v ? { header: v, lastPlayAt: null } : null;
        },
        post: async (endpoint, init) => { posts.push({ endpoint, init }); return new Response(null, { status: post(endpoint) }); },
        ...extra,
    });
    return { result, posts, statusCalls, keys: k };
}

/** RFC 8291 decryption with the RFC's user-agent keys (SUB's p256dh and auth), as a browser would */
async function decrypt(body: Uint8Array): Promise<string> {
    const hmac = async (key: Uint8Array, data: Uint8Array) => new Uint8Array(await crypto.subtle.sign('HMAC',
        await crypto.subtle.importKey('raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), data as BufferSource));
    const cat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out; };
    const te = new TextEncoder();
    const salt = body.slice(0, 16), idlen = body[20], asPublic = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
    expect(new DataView(body.buffer, body.byteOffset).getUint32(16)).toBe(4096);
    const uaPublic = b64urlToBytes(RFC.uaPublic);
    const ua = await importP256Private(b64urlToBytes(RFC.uaPrivate), uaPublic, 'ECDH');
    const as = await crypto.subtle.importKey('raw', asPublic as BufferSource, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: as }, ua, 256));
    const prkKey = await hmac(b64urlToBytes(RFC.auth), ecdh);
    const ikm = await hmac(prkKey, cat(te.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
    const prk = await hmac(salt, ikm);
    const cek = (await hmac(prk, cat(te.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
    const nonce = (await hmac(prk, cat(te.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
    const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ct));
    let end = plain.length - 1;
    while (end > 0 && plain[end] === 0) end--;
    expect(plain[end]).toBe(2);  // the last record's delimiter
    return new TextDecoder().decode(plain.slice(0, end));
}

describe('runPushAlerts', () => {
    const KICKED = NOW - 3 * 3600_000;  // over 2.5 hours ago: ESPN is asked

    test('a final is pushed to each follower once, encrypted and signed, and the follows go', async () => {
        const kv = fakeKv();
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'cfb', '401752900', KICKED);
        await follow(kv, 'https://web.push.apple.com/b', 'cfb', '401752900', KICKED);
        const { result, posts, keys } = await run(kv, () => header('post', true, '31', '24'), () => 201);
        const runKeys = Promise.resolve(keys);
        expect(result).toMatchObject({ follows: 2, games: 1, checked: 1, sent: 2, dropped: 0, failed: 0, kvErrors: 0 });
        expect(posts.map((p) => p.endpoint).sort()).toEqual(['https://fcm.googleapis.com/fcm/send/a', 'https://web.push.apple.com/b']);
        const h = posts[0].init.headers as Record<string, string>;
        expect(h).toMatchObject({ 'Content-Encoding': 'aes128gcm', TTL: '21600', Topic: 'cfbfinal401752900' });
        // the token verifies with the pair's public key, for the push service's origin
        const m = h.Authorization.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/)!;
        const k = (await runKeys)!;
        expect(m[4]).toBe(k.pub);
        expect(JSON.parse(new TextDecoder().decode(b64urlToBytes(m[2])))).toMatchObject({ aud: new URL(posts[0].endpoint).origin });
        expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k.verifyKey, b64urlToBytes(m[3]), new TextEncoder().encode(`${m[1]}.${m[2]}`))).toBe(true);
        // and the body is aes128gcm that the subscription's keys decrypt to the alert
        expect(JSON.parse(await decrypt(posts[0].init.body as Uint8Array))).toEqual({
            title: 'Final: Ohio State 31, Michigan 24', body: 'Tap for the box score, win probability and every play.',
            url: '/game/401752900', tag: 'final-cfb-401752900' });
        expect([...kv.store.keys()].filter((k) => k.startsWith('push:watch:'))).toEqual([]);
        expect(JSON.parse(kv.store.get('push:done:cfb:401752900')!.value)).toHaveLength(2);
        // the record is written once for the game, not once a send (KV takes one write a second to a key)
        expect((kv.put as any).mock.calls.filter(([k]: [string]) => k === 'push:done:cfb:401752900')).toHaveLength(1);
        expect(pushRunLog(result)).toBe('push alerts: 2 follows on 1 games, 1 checked, 2 sent, 0 dropped, 0 stale, 0 moved, 0 failed');
        // a stale listing that still shows a sent follow: deleted, never pushed again
        const id = await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'cfb', '401752900', KICKED);
        const again = await run(kv, () => header('post', true, '31', '24'), () => 201);
        expect(again.posts).toEqual([]);
        expect(kv.store.has(watchKey(id, 'cfb', '401752900'))).toBe(false);
    });

    test('a game still in play, or one ESPN did not answer for, keeps its follows and sends nothing', async () => {
        const kv = fakeKv();
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772900', KICKED);
        for (const status of [() => header('in', false, '7', '3', 'STATUS_IN_PROGRESS'), () => null]) {
            const { result, posts } = await run(kv, status, () => 201);
            expect(posts).toEqual([]);
            expect(result.sent).toBe(0);
            expect([...kv.store.keys()]).toHaveLength(1);
        }
    });

    test('ESPN is not asked about a game until 2.5 hours after kickoff', async () => {
        const kv = fakeKv();
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772901', NOW + 3600_000);
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772902', NOW - 2 * 3600_000);
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772903', NOW - 151 * 60_000);
        const { statusCalls } = await run(kv, () => null, () => 201);
        expect(statusCalls).toEqual(['nfl:401772903']);
    });

    test('a final found 6 hours or more after kickoff, with no play times, is old news: its follows go unsent', async () => {
        const kv = fakeKv();
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772900', NOW - 10 * 3600_000);
        const { result, posts } = await run(kv, () => header('post', true, '20', '17'), () => 201);
        expect(posts).toEqual([]);
        expect(result).toMatchObject({ sent: 0, stale: 1 });
        expect(kv.store.size).toBe(0);
        // the boundary: 5.9 hours after kickoff is still news, 6.1 hours is not
        for (const [hours, sent] of [[5.9, 1], [6.1, 0]] as const) {
            const kv2 = fakeKv();
            const at = NOW - hours * 3600_000;
            await follow(kv2, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772900', at);
            const r = await run(kv2, () => header('post', true, '20', '17', 'STATUS_FINAL', at), () => 201);
            expect(r.result.sent).toBe(sent);
        }
    });

    test('a gone subscription (410) loses all its follows; a refused one (403) loses that follow; a busy service keeps it', async () => {
        const kv = fakeKv();
        const gone = await follow(kv, 'https://fcm.googleapis.com/fcm/send/gone', 'cfb', '401752900', KICKED);
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/gone', 'nfl', '401772900', NOW + 86400_000);
        await follow(kv, 'https://web.push.apple.com/refused', 'cfb', '401752900', KICKED);
        const busy = await follow(kv, 'https://updates.push.services.mozilla.com/busy', 'cfb', '401752900', KICKED);
        const { result } = await run(kv, () => header('post', true, '31', '24'),
            (e) => (e.endsWith('/gone') ? 410 : e.endsWith('/refused') ? 403 : 429));
        expect(result).toMatchObject({ sent: 0, dropped: 3, failed: 1 });
        expect([...kv.store.keys()].filter((k) => k.startsWith('push:watch:'))).toEqual([watchKey(busy, 'cfb', '401752900')]);
        expect([...kv.store.keys()].some((k) => k.includes(gone))).toBe(false);
    });

    test('keys that do not encrypt drop the follow; a failing KV write is counted, never fatal', async () => {
        const kv = fakeKv();
        const bad = await follow(kv, 'https://fcm.googleapis.com/fcm/send/bad', 'cfb', '401752900', KICKED);
        const bent = b64urlToBytes(RFC.uaPublic);
        bent[64] ^= 1;
        const row = kv.store.get(watchKey(bad, 'cfb', '401752900'))!;
        row.metadata = { ...(row.metadata as object), p: bytesToB64url(bent) };
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/ok', 'cfb', '401752900', KICKED);
        (kv.put as any).mockImplementationOnce(async () => { throw new Error('429 Too Many Requests'); });
        const { result, posts } = await run(kv, () => header('post', true, '31', '24'), () => 201);
        expect(posts.map((p) => p.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/ok']);
        expect(result).toMatchObject({ sent: 1, dropped: 1, kvErrors: 1 });
    });

    test('a canceled game drops its follows; malformed keys are cleared; the pass is bounded by sends, pages and time', async () => {
        const kv = fakeKv();
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'cfb', '401752900', KICKED);
        await kv.put('push:watch:zz:cfb:1', '1', { metadata: { e: 'https://evil.example/' } });
        const canceled = await run(kv, () => header('post', false, '0', '0', 'STATUS_CANCELED'), () => 201);
        expect(canceled.result).toMatchObject({ sent: 0, dropped: 2 });
        expect([...kv.store.keys()]).toEqual([]);

        for (let i = 0; i < 5; i++) await follow(kv, `https://fcm.googleapis.com/fcm/send/${i}`, 'cfb', '401752900', KICKED);
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/x', 'nfl', '401772900', KICKED);
        const bounded = await run(kv, () => header('post', true, '31', '24'), () => 201, { maxSends: 3 });
        expect(bounded.result).toMatchObject({ sent: 3, truncated: true });
        expect([...kv.store.keys()].filter((k) => k.startsWith('push:watch:'))).toHaveLength(3);

        // the fake lists two keys a page: three follows need two pages
        const pages = await run(kv, () => null, () => 201, { maxListPages: 1 });
        expect(pages.result).toMatchObject({ truncated: true, follows: 2 });

        // past the time budget nothing new starts: no ESPN read, no send
        let t = 0;
        const late = await run(kv, () => header('post', true, '31', '24'), () => 201, { clock: () => (t += 70_000) });
        expect(late.statusCalls).toEqual([]);
        expect(late.result).toMatchObject({ sent: 0, truncated: true });
    });
});

describe('kickoffs that move, and old news', () => {
    const KICKED = NOW - 3 * 3600_000;
    const metaK = (kv: ReturnType<typeof fakeKv>) => [...kv.store.entries()].filter(([k]) => k.startsWith('push:watch:')).map(([, v]) => (v.metadata as { k?: number }).k);

    test('a TBD kickoff counts as noon Eastern of its day; the last play is the newest wall clock in the drives', () => {
        const day = Date.UTC(2026, 11, 13, 5);  // ESPN's placeholder: midnight Eastern
        expect(kickoffOf({ competitions: [{ date: new Date(day).toISOString(), timeValid: false }] })).toBe(day + 12 * 3600_000);
        expect(kickoffOf({ competitions: [{ date: new Date(day).toISOString(), timeValid: true }] })).toBe(day);
        expect(kickoffOf({ competitions: [{}] })).toBeNull();
        // ESPN's game header carries timeValid at the top
        expect(kickoffOf({ timeValid: false, competitions: [{ date: new Date(day).toISOString() }] })).toBe(day + 12 * 3600_000);
        // noon Eastern on the day, across the change from daylight time: Nov 1 2026 is the day it ends
        expect(noonEastern(Date.UTC(2026, 10, 1, 4))).toBe(Date.UTC(2026, 10, 1, 17));
        expect(noonEastern(Date.UTC(2026, 8, 13, 4))).toBe(Date.UTC(2026, 8, 13, 16));
        expect(noonEastern(Date.UTC(2026, 2, 8, 5))).toBe(Date.UTC(2026, 2, 8, 16));  // the day daylight time starts
        expect(lastPlayAt({ drives: { previous: [{ plays: [{ wallclock: '2026-12-13T21:00:00Z' }, { wallclock: '2026-12-13T21:40:00Z' }] }],
            current: { plays: [{ wallclock: '2026-12-13T21:20:00Z' }, { wallclock: 'n/a' }] } } })).toBe(Date.parse('2026-12-13T21:40:00Z'));
        expect(lastPlayAt({})).toBeNull();
        expect(lastPlayAt(null)).toBeNull();
    });

    test("a game ESPN moved is judged by its new kickoff, kept in the game's record; the follows are never rewritten", async () => {
        const kv = fakeKv();
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772900', KICKED);
        // flexed to tonight: still scheduled, the follow now carries the new kickoff (and is not asked about until then)
        const flexed = NOW + 4 * 3600_000;
        const first = await run(kv, () => header('pre', false, '0', '0', 'STATUS_SCHEDULED', flexed), () => 201);
        expect(first.result).toMatchObject({ moved: 1, sent: 0 });
        expect(metaK(kv)).toEqual([KICKED]);
        expect(kv.store.get('push:kick:nfl:401772900')!.metadata).toEqual({ k: flexed });
        expect((await run(kv, () => null, () => 201)).statusCalls).toEqual([]);

        // a follow made before a flex, read once the late game is over: its stored kickoff is 10 hours old, ESPN's is 3
        const late = fakeKv();
        await follow(late, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772900', NOW - 10 * 3600_000);
        const { result } = await run(late, () => header('post', true, '20', '17', 'STATUS_FINAL', KICKED), () => 201);
        expect(result).toMatchObject({ sent: 1, stale: 0 });
    });

    test('a final is old news 90 minutes after its last play, or 6 hours after kickoff without one', async () => {
        for (const [game, expected] of [
            [{ header: header('post', true, '20', '17', 'STATUS_FINAL', NOW - 5 * 3600_000), lastPlayAt: NOW - 2 * 3600_000 }, { sent: 0, stale: 1 }],
            [{ header: header('post', true, '20', '17', 'STATUS_FINAL', KICKED), lastPlayAt: NOW - 10 * 60_000 }, { sent: 1, stale: 0 }],
            [{ header: header('post', true, '20', '17', 'STATUS_FINAL', NOW - 7 * 3600_000), lastPlayAt: null }, { sent: 0, stale: 1 }],
        ] as const) {
            const kv = fakeKv();
            await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772900', KICKED);
            expect((await run(kv, () => game, () => 201)).result).toMatchObject(expected);
        }
    });

    test('a game still not final 10 hours after kickoff (postponed with no new date) is given up', async () => {
        const kv = fakeKv();
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772900', NOW - 11 * 3600_000);
        const { result, posts } = await run(kv, () => header('post', false, '0', '0', 'STATUS_POSTPONED', NOW - 11 * 3600_000), () => 201);
        expect(posts).toEqual([]);
        expect(result).toMatchObject({ stale: 1 });
        expect(kv.store.size).toBe(0);
    });

    test('a game moved earlier is caught by the hourly look ahead, before its old kickoff', async () => {
        const kv = fakeKv();
        // followed for 8:20 pm, flexed to 1:00 pm: over half an hour ago, by ESPN's clock
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772900', NOW + 4 * 3600_000);
        const ended = { header: header('post', true, '20', '17', 'STATUS_FINAL', NOW - 3.5 * 3600_000), lastPlayAt: NOW - 30 * 60_000 };
        expect((await run(kv, () => ended, () => 201)).statusCalls).toEqual([]);  // not due by the stored kickoff
        const { result } = await run(kv, () => ended, () => 201, { refreshAhead: true });
        expect(result).toMatchObject({ sent: 1, stale: 0 });
        // and a game four days out is left alone
        const far = fakeKv();
        await follow(far, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772901', NOW + 96 * 3600_000);
        expect((await run(far, () => null, () => 201, { refreshAhead: true })).statusCalls).toEqual([]);
    });

    test('more due games than a pass reads: each pass starts further along', async () => {
        const kv = fakeKv();
        for (let i = 0; i < 3; i++) await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', `40177290${i}`, KICKED + i * 60_000);
        const seen = new Set<string>();
        for (let pass = 0; pass < 3; pass++) {
            const { statusCalls, result } = await run(kv, () => header('in', false, '7', '3', 'STATUS_IN_PROGRESS', KICKED), () => 201,
                { maxGames: 1, now: NOW + pass * 120_000 });
            expect(result.truncated).toBe(true);
            statusCalls.forEach((c) => seen.add(c));
        }
        expect(seen.size).toBe(3);
    });

    test("followers a push service keeps refusing can't take every send: each pass starts further along", async () => {
        const kv = fakeKv();
        for (const e of ['a', 'b', 'c']) await follow(kv, `https://fcm.googleapis.com/fcm/send/${e}`, 'cfb', '401752900', KICKED);
        const tried = new Set<string>();
        for (let pass = 0; pass < 3; pass++) {
            const { posts } = await run(kv, () => header('post', true, '31', '24'), () => 500, { maxSends: 1, now: NOW + pass * 120_000 });
            posts.forEach((p) => tried.add(p.endpoint));
        }
        expect(tried.size).toBe(3);
    });

    test('the look ahead keeps slots when due games would fill the pass', async () => {
        const kv = fakeKv();
        for (let i = 0; i < 3; i++) await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', `40177290${i}`, KICKED + i * 60_000);
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772909', NOW + 24 * 3600_000);
        const { statusCalls } = await run(kv, () => header('in', false, '7', '3', 'STATUS_IN_PROGRESS', KICKED), () => 201,
            { maxGames: 3, refreshAhead: true });
        expect(statusCalls).toHaveLength(3);
        expect(statusCalls).toContain('nfl:401772909');
    });

    test('a failed list ends the pass with what it read, counted, not thrown', async () => {
        const kv = fakeKv();
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'cfb', '401752900', KICKED);
        (kv.list as any).mockImplementationOnce(async () => { throw new Error('KV list failed'); });
        const { result, posts } = await run(kv, () => header('post', true, '31', '24'), () => 201);
        expect(result).toMatchObject({ follows: 0, kvErrors: 1, truncated: true });
        expect(posts).toEqual([]);
    });

    test('a kickoff that did not move is not rewritten', async () => {
        const kv = fakeKv();
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772900', NOW + 3600_000);
        const puts = (kv.put as any).mock.calls.length;
        const { result } = await run(kv, () => header('pre', false, '0', '0', 'STATUS_SCHEDULED', NOW + 3600_000 + 60_000), () => 201, { refreshAhead: true });
        expect(result).toMatchObject({ checked: 1, moved: 0 });
        expect((kv.put as any).mock.calls.length).toBe(puts);
    });

    test('a last play too soon after kickoff is not trusted: the kickoff rule decides', async () => {
        const kv = fakeKv();
        await follow(kv, 'https://fcm.googleapis.com/fcm/send/a', 'nfl', '401772900', KICKED);
        // wall clocks only on the first quarter: 2.5 hours old, but 30 minutes after kickoff
        const game = { header: header('post', true, '20', '17', 'STATUS_FINAL', KICKED), lastPlayAt: KICKED + 30 * 60_000 };
        expect((await run(kv, () => game, () => 201)).result).toMatchObject({ sent: 1, stale: 0 });
    });

    test('a pass spends at most maxKvOps KV operations, deletes included', async () => {
        const kv = fakeKv();
        for (let i = 0; i < 8; i++) await follow(kv, `https://fcm.googleapis.com/fcm/send/${i}`, 'cfb', '401752900', KICKED);
        const ops = () => ['list', 'get', 'put', 'delete'].reduce((n, m) => n + (kv as any)[m].mock.calls.length, 0);
        const before = ops();
        const { result } = await run(kv, () => header('post', false, '0', '0', 'STATUS_CANCELED'), () => 201, { maxKvOps: 6 });
        expect(ops() - before).toBe(6);
        expect(result.truncated).toBe(true);
        // and a send keeps room for its delete and the game's done record
        const sends = fakeKv();
        for (let i = 0; i < 4; i++) await follow(sends, `https://fcm.googleapis.com/fcm/send/${i}`, 'cfb', '401752900', KICKED);
        const b2 = ['list', 'get', 'put', 'delete'].reduce((n, m) => n + (sends as any)[m].mock.calls.length, 0);
        const r2 = await run(sends, () => header('post', true, '31', '24'), () => 201, { maxKvOps: 8 });
        const used = ['list', 'get', 'put', 'delete'].reduce((n, m) => n + (sends as any)[m].mock.calls.length, 0) - b2;
        expect(used).toBeLessThanOrEqual(8);
        expect(r2.result.sent).toBeGreaterThan(0);
        expect(JSON.parse(sends.store.get('push:done:cfb:401752900')!.value)).toHaveLength(r2.result.sent);
    });
});
