/**
 * 'web-push': /api/push (src/pages/api/push.ts) and the game header's bell (components/game/PushFollow.astro).
 * Off or keyless, neither does anything; on, a follow is one KV key with the subscription in its metadata.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { bytesToB64url, MAX_FOLLOWS, subscriptionId } from '../src/utils/webPush';

const secrets: Record<string, string | undefined> = {};
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
const store = new Map<string, { value: string; metadata?: unknown; ttl?: number }>();
// the PUSH_FOLLOW_RATE binding: 10 a key; `rateDown` makes it throw
const rateCounts = new Map<string, number>();
let rateDown = false;
let putDown = false;
let shortPages = false;  // KV answering one key a page, with more to come
vi.mock('cloudflare:workers', () => ({
    env: {
    PUSH_FOLLOW_RATE: {
        limit: async ({ key }: { key: string }) => {
            if (rateDown) throw new Error('limiter unavailable');
            rateCounts.set(key, (rateCounts.get(key) ?? 0) + 1);
            return { success: rateCounts.get(key)! <= 10 };
        },
    },
    ESPN_API_CACHE: {
        get: async (k: string) => store.get(k)?.value ?? null,
        list: async ({ prefix, limit, cursor }: { prefix: string; limit?: number; cursor?: string }) => {
            const names = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
            const start = Number(cursor ?? 0), size = shortPages ? 1 : limit ?? 1000;
            const keys = names.slice(start, start + size).map((name) => ({ name }));
            return start + size < names.length ? { keys, list_complete: false, cursor: String(start + size) } : { keys, list_complete: true };
        },
        put: async (k: string, value: string, o?: { metadata?: unknown; expirationTtl?: number }) => {
            if (putDown) throw new Error('429 Too Many Requests');
            store.set(k, { value, metadata: o?.metadata, ttl: o?.expirationTtl });
        },
        delete: async (k: string) => { store.delete(k); },
    } },
}));
// what ESPN says about the followed game; a test sets it
let espn: unknown = null;
const summaries: string[] = [];
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGameSummary: async (id: string, league: string) => { summaries.push(`${league}:${id}`); return espn; },
}));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => { throw new Error(`unexpected fetch in test: ${url}`); },
}));

const ON = { flagOverrides: { 'web-push': true, pwa: true } };
const P256DH = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const SUB = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: P256DH, auth: 'BTBZMqHH6r4Tts7J_aSIgg' } };

beforeAll(async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    secrets.VAPID_PUBLIC_KEY = bytesToB64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer));
    secrets.VAPID_PRIVATE_KEY = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d;
});
const KICKOFF = '2026-12-13T18:00Z';
const espnGame = (state: string, date = KICKOFF) => ({ header: { competitions: [{ date, status: { type: { state } } }] } });
beforeEach(() => { store.clear(); rateCounts.clear(); rateDown = false; putDown = false; shortPages = false; summaries.length = 0; espn = espnGame('pre'); });
const watches = () => [...store.keys()].filter((k) => k.startsWith('push:watch:'));

async function call(body: unknown, locals: Record<string, unknown> = ON, origin: string | null = 'https://gameonpaper.com', ip = '203.0.113.1') {
    const { POST } = await import('../src/pages/api/push');
    const headers: Record<string, string> = { 'content-type': 'application/json', 'cf-connecting-ip': ip };
    if (origin) headers.origin = origin;
    const request = new Request('https://gameonpaper.com/api/push', { method: 'POST', headers, body: JSON.stringify(body) });
    return POST({ request, locals } as any) as Promise<Response>;
}
const follow = (game = '401772900', extra = {}) => ({ action: 'follow', league: 'nfl', game, subscription: SUB, ...extra });

describe('/api/push', () => {
    test('off for the viewer: 404; keys unset or not one pair: 503; another site: 403', async () => {
        expect((await call(follow(), {})).status).toBe(404);
        expect((await call(follow(), { flagOverrides: { 'web-push': true, pwa: false } })).status).toBe(404);
        const saved = secrets.VAPID_PRIVATE_KEY;
        secrets.VAPID_PRIVATE_KEY = undefined;
        try { expect((await call(follow())).status).toBe(503); } finally { secrets.VAPID_PRIVATE_KEY = saved; }
        const other = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
        secrets.VAPID_PRIVATE_KEY = (await crypto.subtle.exportKey('jwk', other.privateKey)).d;
        try { expect((await call(follow())).status).toBe(503); } finally { secrets.VAPID_PRIVATE_KEY = saved; }
        expect((await call(follow(), ON, 'https://evil.example')).status).toBe(403);
        expect((await call(follow(), ON, null)).status).toBe(403);
        expect(store.size).toBe(0);
        expect(summaries).toEqual([]);
    });

    test("a follow checks the game with ESPN and stores the subscription and ESPN's kickoff in the key metadata", async () => {
        const res = await call(follow('401772900', { kickoff: 1 }));  // a kickoff the page sends is ignored
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(summaries).toEqual(['nfl:401772900']);
        const id = await subscriptionId(SUB.endpoint);
        const row = store.get(`push:watch:${id}:nfl:401772900`)!;
        expect(row.metadata).toEqual({ e: SUB.endpoint, p: P256DH, a: SUB.keys.auth, k: Date.parse(KICKOFF) });
        expect(row.ttl).toBeGreaterThanOrEqual(86400);
        expect(row.ttl).toBeLessThanOrEqual(14 * 86400);
    });

    test('a finished game, or one ESPN does not know in that league, cannot be followed', async () => {
        espn = espnGame('post');
        expect((await call(follow())).status).toBe(404);
        espn = null;
        expect((await call(follow())).status).toBe(404);
        expect(watches()).toEqual([]);
    });

    test('bad input is refused and stores nothing', async () => {
        for (const body of [follow('12'), { ...follow(), league: 'nba' }, { ...follow(), action: 'subscribe' },
            follow('401772900', { subscription: { ...SUB, endpoint: 'https://evil.example/x' } }),
            follow('401772900', { subscription: { ...SUB, keys: { p256dh: 'x', auth: 'y' } } }),
            // the right size, but not a point on the curve
            follow('401772900', { subscription: { ...SUB, keys: { p256dh: `${P256DH.slice(0, -2)}AA`, auth: SUB.keys.auth } } })])
            expect((await call(body)).status, JSON.stringify(body)).toBe(400);
        expect(watches()).toEqual([]);
    });

    test('an unfollow deletes that game only', async () => {
        await call(follow('401772900'));
        await call(follow('401772901'));
        const res = await call({ action: 'unfollow', league: 'nfl', game: '401772900', subscription: { endpoint: SUB.endpoint } });
        expect(res.status).toBe(200);
        expect(watches().map((k) => k.split(':').pop())).toEqual(['401772901']);
    });

    test(`one subscription follows at most ${MAX_FOLLOWS} games; a repeat of one it holds still goes through`, async () => {
        for (let i = 0; i < MAX_FOLLOWS; i++) expect((await call(follow(String(401700000 + i)), ON, 'https://gameonpaper.com', `198.51.100.${i}`)).status).toBe(200);
        expect((await call(follow('401799999'), ON, 'https://gameonpaper.com', '198.51.100.200')).status).toBe(429);
        expect((await call(follow('401700000'), ON, 'https://gameonpaper.com', '198.51.100.201')).status).toBe(200);
        expect(watches()).toHaveLength(MAX_FOLLOWS);
        // a list that answers one key a page still counts all 25, and still finds a held follow on its last page
        shortPages = true;
        expect((await call(follow('401799999'), ON, 'https://gameonpaper.com', '198.51.100.210')).status).toBe(429);
        expect((await call(follow(String(401700000 + MAX_FOLLOWS - 1)), ON, 'https://gameonpaper.com', '198.51.100.211')).status).toBe(200);
        expect(watches()).toHaveLength(MAX_FOLLOWS);
    }, 30_000);

    test('10 calls per address a minute through the rate-limit binding, which fails closed', async () => {
        for (let i = 0; i < 10; i++) expect((await call(follow(), ON, 'https://gameonpaper.com', '192.0.2.9')).status).toBe(200);
        expect((await call(follow(), ON, 'https://gameonpaper.com', '192.0.2.9')).status).toBe(429);
        expect((await call(follow(), ON, 'https://gameonpaper.com', '192.0.2.10')).status).toBe(200);
        // one IPv6 subscriber holds a /64: its addresses share a count
        for (let i = 0; i < 10; i++) await call(follow(), ON, 'https://gameonpaper.com', `2001:db8::${i + 1}`);
        expect((await call(follow(), ON, 'https://gameonpaper.com', '2001:db8::ff')).status).toBe(429);
        rateDown = true;
        const before = summaries.length;
        expect((await call(follow(), ON, 'https://gameonpaper.com', '192.0.2.11')).status).toBe(429);
        expect(summaries.length).toBe(before);  // refused before ESPN is read
    }, 30_000);

    test('the ESPN check is cached a minute per game; a failed read is not', async () => {
        const cached = new Map<string, Response>();
        const fake = { match: async (r: Request) => cached.get(r.url)?.clone(), put: async (r: Request, res: Response) => { cached.set(r.url, res); } };
        (globalThis as any).caches = { default: fake };
        try {
            espn = null;
            expect((await call(follow())).status).toBe(404);
            espn = espnGame('pre');
            expect((await call(follow())).status).toBe(200);
            expect((await call(follow('401772900', { subscription: { ...SUB, endpoint: 'https://fcm.googleapis.com/fcm/send/other' } }))).status).toBe(200);
            expect(summaries).toEqual(['nfl:401772900', 'nfl:401772900']);
            expect(cached.get('https://push-check.gameonpaper.com/nfl/401772900')!.headers.get('cache-control')).toBe('max-age=60');
        } finally { delete (globalThis as any).caches; }
    });

    test('a game more than 12 days away is too early to follow; a KV write refused is a 503 to try again', async () => {
        espn = espnGame('pre', new Date(Date.now() + 20 * 86400_000).toISOString());
        expect((await call(follow())).status).toBe(409);
        espn = espnGame('pre', new Date(Date.now() + 86400_000).toISOString());
        putDown = true;
        expect((await call(follow())).status).toBe(503);
        expect(watches()).toEqual([]);
    });
});

// ---- the bell on the game header ----

const scheduled = (state: string, completed = false) => ({
    header: {
        id: '401772900',
        competitions: [{
            date: '2026-12-13T18:00Z',
            status: { type: { name: state === 'post' ? 'STATUS_FINAL' : 'STATUS_SCHEDULED', completed, state, detail: 'Sun, December 13th at 1:00 PM EST', description: state === 'post' ? 'Final' : 'Scheduled' } },
            competitors: [
                { homeAway: 'home', score: '0', team: { id: '7', abbreviation: 'HOME', location: 'Home', displayName: 'Home Team' } },
                { homeAway: 'away', score: '0', team: { id: '13', abbreviation: 'AWAY', location: 'Away', displayName: 'Away Team' } },
            ],
            broadcasts: [],
        }],
    },
    teamInfo: { home: { id: '7', abbreviation: 'HOME' }, away: { id: '13', abbreviation: 'AWAY' } },
    plays: [], advBoxScore: {},
}) as any;

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
async function header(game: any, locals: Record<string, unknown>) {
    const { default: GameHeader } = await import('../src/components/game/GameHeader.astro');
    const html = await container.renderToString(GameHeader, {
        props: { game }, request: new Request('https://gameonpaper.com/nfl/game/401772900'), locals: { league: 'nfl', ...locals } as any,
    });
    return html.replace(/ uid="[^"]*"/g, '');
}
const BELL = /<button type="button" class="btn btn-sm btn-outline-primary align-middle text-nowrap p-2 d-none" data-flag="web-push"[^>]*>[\s\S]*?<\/button>/g;

describe('the bell', () => {
    test('off, keyless, mismatched or on a final: the header is byte-for-byte the one without the flag', async () => {
        const off = await header(scheduled('pre'), {});
        expect(off).not.toContain('web-push');
        const saved = secrets.VAPID_PUBLIC_KEY;
        secrets.VAPID_PUBLIC_KEY = undefined;
        try { expect(await header(scheduled('pre'), ON)).toBe(off); } finally { secrets.VAPID_PUBLIC_KEY = saved; }
        expect(await header(scheduled('pre'), { flagOverrides: { 'web-push': true, pwa: false } })).toBe(off);
        // a pair that is not one pair: no bell either
        const savedPriv = secrets.VAPID_PRIVATE_KEY;
        const other = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
        secrets.VAPID_PRIVATE_KEY = (await crypto.subtle.exportKey('jwk', other.privateKey)).d;
        try { expect(await header(scheduled('pre'), ON)).toBe(off); } finally { secrets.VAPID_PRIVATE_KEY = savedPriv; }
        // more than 12 days before kickoff: no bell yet
        const later = scheduled('pre');
        later.header.competitions[0].date = new Date(Date.now() + 20 * 86400_000).toISOString();
        const laterOff = await header(later, {});
        expect(await header(later, ON)).toBe(laterOff);
        expect(await header(scheduled('post', true), ON)).toBe(await header(scheduled('post', true), {}));
    });

    test('on a game not yet final: a hidden bell in each header row with the public key, and nothing else differs', async () => {
        const [off, on] = await Promise.all([header(scheduled('pre'), {}), header(scheduled('pre'), ON)]);
        const bells = on.match(BELL)!;
        expect(bells).toHaveLength(2);
        expect(bells[0]).toContain(`data-key="${secrets.VAPID_PUBLIC_KEY}"`);
        expect(bells[0]).toContain('data-league="nfl" data-game="401772900"');
        expect(on).not.toContain(secrets.VAPID_PRIVATE_KEY);
        // its one script (the container renders it as a module reference; the build bundles it)
        const SCRIPT = /<script type="module" src="[^"]*PushFollow\.astro\?astro&type=script[^"]*"><\/script>/g;
        expect(on.match(SCRIPT)).toHaveLength(1);
        // each bell's status line (where a failed follow is told to a screen reader)
        const STATUS = /<span class="visually-hidden" role="status" data-push-status><\/span>/g;
        expect(on.match(STATUS)).toHaveLength(2);
        const stripped = on.replace(BELL, '').replace(SCRIPT, '').replace(STATUS, '');
        expect(stripped).toBe(off);
    });
});
