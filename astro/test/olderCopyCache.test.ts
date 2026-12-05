/**
 * A settled final whose processor call fails renders from an older generation's copy (resources/python.ts
 * retrieveProcessedGame). The game route caches that render for 5 minutes, not the final-game year, and warms no share
 * card from it: after CACHE_GENERATION 3 a busy processor otherwise pinned a final's old (grey target tree) page for a year.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';

const net = vi.hoisted(() => ({ process: null as any, status: 200 }));
const espn = vi.hoisted(() => ({ page: null as any }));
const bucket = vi.hoisted(() => new Map<string, ArrayBuffer>());
vi.mock('cloudflare:workers', async (orig) => {
    const real = await orig<typeof import('cloudflare:workers')>();
    const PRO_BUCKET = {
        get: async (k: string) => (bucket.has(k) ? { body: new Blob([bucket.get(k)!]).stream() } : null),
        put: async (k: string, body: ArrayBuffer) => { bucket.set(k, body); },
    };
    return { ...real, env: new Proxy(real.env, { get: (t, k) => (k === 'PRO_BUCKET' ? PRO_BUCKET : (t as any)[k]) }) };
});
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async () => ({ page: espn.page, regressed: false, reason: null }),
}));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const u = new URL(String(url));
        if (u.pathname.endsWith('/process')) {
            // 500, not the busy 503: the same fallback, without the Worker's 7.5 s of busy retries
            return net.status === 200
                ? new Response(JSON.stringify(net.process), { status: 200, headers: { 'content-type': 'application/json' } })
                : new Response('{"message":"Processor error","status":"bad"}', { status: net.status });
        }
        return new Response(JSON.stringify(u.pathname.endsWith('/meta') ? { datasets: {} } : { data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));

// a real, offline /process payload of a settled final: CMU 30 at OKST 27 (2016)
const FIXTURE = 'usage-cfb-400869270.json.gz';
const gz = async (o: unknown) => new Response(new Blob([JSON.stringify(o)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
const YEAR = 60 * 60 * 24 * 7 * 52;

beforeEach(() => { bucket.clear(); net.status = 200; });

async function run() {
    const game = loadGzJson(FIXTURE);
    espn.page = { gameId: Number(game.header.id), gamepackageJSON: { header: game.header } };
    net.process = game;
    const headers = new Headers();
    const cacheCalls: unknown[] = [];
    const waited: unknown[] = [];
    const locals: any = { league: 'cfb', flagOverrides: { 'final-score-first': false, 'share-card': true }, cfContext: { waitUntil: (p: unknown) => waited.push(p) } };
    const astro: any = { params: { id: String(game.header.id) }, locals, url: new URL('https://gameonpaper.com/'), response: { headers },
        cache: { set: (v: unknown) => cacheCalls.push(v) }, redirect: (l: string) => l };
    const { loadGameRoute } = await import('../src/routes/game');
    const { createCollector, gopStorage } = await import('../src/utils/telemetry');
    const gop = createCollector();
    const r: any = await gopStorage.run(gop, () => loadGameRoute(astro, 'cfb'));
    await Promise.allSettled(waited);
    return { r, id: String(game.header.id), game, gop, cache: cacheCalls.at(-1) as any, noStore: headers.get('Cache-Control') === 'no-store', warmed: waited.length };
}

describe('a settled final rendered from an older generation', () => {
    test('processed today: the final-game policy, and its share card is warmed', async () => {
        const { r, gop, cache, noStore, warmed } = await run();
        expect(r.game).toBeTruthy();
        expect(gop.render_outcome).not.toBe('degraded');
        expect(gop.events.filter((e: any) => e.table === 'error_log')).toEqual([]);
        expect(cache.maxAge).toBe(YEAR);
        expect(noStore).toBe(false);
        expect(warmed).toBe(1);
    });

    test('the processor fails and the previous generation serves it: cached 5 minutes, tagged as before, no share card', async () => {
        const { CACHE_GENERATION } = await import('../src/resources/python');
        const game = loadGzJson(FIXTURE);
        bucket.set(`processed/g${Number(CACHE_GENERATION) - 1}/cfb/${game.header.id}.json.gz`, await gz(game));
        net.status = 500;
        const { r, id, gop, cache, noStore, warmed } = await run();
        expect(r.game?.plays?.length, 'the older copy rendered').toBeGreaterThan(0);
        // recorded, so these renders can be found in the Data API's error_log
        expect(gop.render_outcome).toBe('degraded');
        expect(gop.events.filter((e: any) => e.table === 'error_log').map((e: any) => [e.row.game_id, e.row.path, e.row.level]))
            .toEqual([[id, `/game/${id}`, 'warn']]);
        expect(r.gameRenderable).toBe(true);
        expect(cache.maxAge).toBe(5 * 60);
        // still a final's tags, so a game-completed purge reaches it
        expect(cache.tags).toEqual(expect.arrayContaining(['game-completed']));
        expect(noStore).toBe(false);
        expect(warmed).toBe(0);
    });

    test('with no older copy the failure stands: the error render is not cached', async () => {
        net.status = 500;
        const { r, cache, noStore } = await run();
        expect(r.game).toBeNull();
        expect(cache).toBe(false);
        expect(noStore).toBe(true);
    });
});
