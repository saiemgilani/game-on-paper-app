/**
 * A settled final whose processing fails renders from an older generation's copy (resources/python.ts
 * retrieveProcessedGame). The game route caches that render only as long as the failure's hold (5 minutes for a busy
 * processor; olderCopyHold), never the final-game year, and warms no share card from it: after CACHE_GENERATION 3 a
 * busy processor otherwise pinned a final's old (grey target tree) page for a year.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';

const net = vi.hoisted(() => ({ process: null as any, status: 200, calls: 0 }));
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
            net.calls++;
            return net.status === 200
                ? new Response(JSON.stringify(net.process), { status: 200, headers: { 'content-type': 'application/json' } })
                : new Response('{"message":"Processor busy, retry shortly.","status":"busy"}', { status: net.status });
        }
        return new Response(JSON.stringify(u.pathname.endsWith('/meta') ? { datasets: {} } : { data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));

// a real, offline /process payload of a settled final: CMU 30 at OKST 27 (2016)
const FIXTURE = 'usage-cfb-400869270.json.gz';
const gz = async (o: unknown) => new Response(new Blob([JSON.stringify(o)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
const YEAR = 60 * 60 * 24 * 7 * 52;
const MARK = 'g2-copy';

beforeEach(() => { bucket.clear(); net.status = 200; net.calls = 0; });

/**
 * The previous generation's copy of the fixture, its plays told apart from a fresh payload's. Its first 20 plays only: the
 * R2 read has a real 2 s budget (resources/python.ts R2_WAIT_MS), and gunzipping all 3.5 MB on a loaded runner can miss it.
 */
async function keepOlderCopy() {
    const { CACHE_GENERATION } = await import('../src/resources/python');
    const old = loadGzJson(FIXTURE);
    old.plays = old.plays.slice(0, 20).map((p: any) => ({ ...p, text: MARK }));
    bucket.set(`processed/g${Number(CACHE_GENERATION) - 1}/cfb/${old.header.id}.json.gz`, await gz(old));
}

async function run(process?: (game: any) => void) {
    const game = loadGzJson(FIXTURE);
    espn.page = { gameId: Number(game.header.id), gamepackageJSON: { header: game.header } };
    net.process = structuredClone(game);
    process?.(net.process);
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
    const fromOlderCopy = !!r.game?.plays?.length && r.game.plays.every((p: any) => p.text === MARK);
    return { r, id: String(game.header.id), gop, fromOlderCopy, cache: cacheCalls.at(-1) as any, noStore: headers.get('Cache-Control') === 'no-store', warmed: waited.length };
}

const errorRows = (gop: any) => gop.events.filter((e: any) => e.table === 'error_log');

describe('a settled final rendered from an older generation', () => {
    test('processed today: the final-game policy, its share card warmed, nothing recorded', async () => {
        await keepOlderCopy();
        const { r, gop, fromOlderCopy, cache, noStore, warmed } = await run();
        expect(r.game?.plays?.length).toBeGreaterThan(0);
        expect(fromOlderCopy).toBe(false);
        expect(net.calls).toBe(1);
        expect(gop.render_outcome).not.toBe('degraded');
        expect(errorRows(gop)).toEqual([]);
        expect(cache.maxAge).toBe(YEAR);
        expect(noStore).toBe(false);
        expect(warmed).toBe(1);
    });

    test('a busy processor (503, after its retries): the older copy, cached 5 minutes, tagged as before, no share card', async () => {
        await keepOlderCopy();
        net.status = 503;
        // the real busy backoff (0.5 + 1 + 2 + 4 s): faked timers would also fire the R2 read's own 2 s timeout
        const pending = run();
        const { r, id, gop, fromOlderCopy, cache, noStore, warmed } = await pending;
        // asked, then retried through the busy backoff, before the older copy was read
        expect(net.calls).toBe(5);
        expect(fromOlderCopy, 'the older copy rendered').toBe(true);
        expect(r.gameRenderable).toBe(true);
        expect(cache.maxAge).toBe(5 * 60);
        // still a final's tags, so a game-completed purge reaches it
        expect(cache.tags).toEqual(expect.arrayContaining(['game-completed']));
        expect(noStore).toBe(false);
        expect(warmed).toBe(0);
        // recorded, so these renders can be found in the Data API's error_log
        expect(gop.render_outcome).toBe('degraded');
        expect(JSON.parse(errorRows(gop)[0].row.context)).toMatchObject({
            source: 'settled', reason: 'processor-error', status: 503, retrySeconds: 300,
            policyTags: expect.arrayContaining(['game-completed']),
        });
        expect(errorRows(gop).map((e: any) => [e.row.game_id, e.row.path, e.row.level])).toEqual([[id, `/game/${id}`, 'warn']]);
    }, 30_000);

    test('the page render keeps the degraded mark: a complete older copy does not lower it to ok', async () => {
        await keepOlderCopy();
        net.status = 500;
        const { r, gop } = await run();
        expect(gop.render_outcome).toBe('degraded');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: GamePage } = await import('../src/components/game/GamePage.astro');
        const { gopStorage } = await import('../src/utils/telemetry');
        const html = await gopStorage.run(gop, () => container.renderToString(GamePage, { props: { id: r.id, game: r.game }, locals: { league: 'cfb' } as any }));
        expect(html.length).toBeGreaterThan(10_000);
        expect(gop.render_outcome).toBe('degraded');
        // a fresh render of the same game reads ok
        const fresh = { ...gop, render_outcome: null, events: [] };
        await gopStorage.run(fresh as any, () => container.renderToString(GamePage, { props: { id: r.id, game: r.game }, locals: { league: 'cfb' } as any }));
        expect(fresh.render_outcome).toBe('ok');
    }, 60_000);

    test('another 5xx may fail every time: an hour', async () => {
        await keepOlderCopy();
        net.status = 500;
        const { fromOlderCopy, cache, warmed } = await run();
        expect(net.calls).toBe(1);
        expect(fromOlderCopy).toBe(true);
        expect(cache.maxAge).toBe(60 * 60);
        expect(warmed).toBe(0);
    });

    test('a game that no longer processes (an answer without plays): a day', async () => {
        await keepOlderCopy();
        const { fromOlderCopy, cache } = await run((g) => { g.plays = []; });
        expect(net.calls).toBe(1);
        expect(fromOlderCopy).toBe(true);
        expect(cache.maxAge).toBe(24 * 60 * 60);
    });

    test('with no older copy the failure stands: the error render is not cached', async () => {
        net.status = 500;
        const { r, cache, noStore } = await run();
        expect(r.game).toBeNull();
        expect(cache).toBe(false);
        expect(noStore).toBe(true);
    });
});

describe('olderCopyHold', () => {
    test('by why today\'s processing failed', async () => {
        const { olderCopyHold, ProcessorError } = await import('../src/resources/python');
        expect(olderCopyHold(false, new ProcessorError(503, 'busy'))).toBe(5 * 60);
        expect(olderCopyHold(false, new ProcessorError(504, 'timed out'))).toBe(5 * 60);
        expect(olderCopyHold(false, new TypeError('fetch failed'))).toBe(5 * 60);
        expect(olderCopyHold(false, new ProcessorError(500, 'boom'))).toBe(60 * 60);
        expect(olderCopyHold(false, new ProcessorError(400, 'bad source'))).toBe(24 * 60 * 60);
        expect(olderCopyHold(false, new ProcessorError(404, 'gone'))).toBe(24 * 60 * 60);
        // answered, but the page cannot shape it (no plays, a missing teamInfo)
        expect(olderCopyHold(true, new Error('no PBP'))).toBe(24 * 60 * 60);
    });
});
