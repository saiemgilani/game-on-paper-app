/**
 * 'live-shared-copy' (F5; resources/liveCopy.ts, python/app.py live_games_capped). Off: a live game's processor read is
 * today's, byte for byte (no R2, no X-GOP-Live). On: the viewers of one live game share one computed copy in R2, one viewer
 * refreshes a stale copy while the rest serve it, and a refresh the processor refuses (its live cap) renders the last copy.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';

interface Obj { gz: ArrayBuffer; etag: string; uploaded: Date; customMetadata: Record<string, string> }
const r2 = vi.hoisted(() => ({ objs: new Map<string, Obj>(), gets: 0, puts: 0, md5: null as unknown as (b: ArrayBuffer) => string }));
const net = vi.hoisted(() => ({ body: '' as string, status: 200, calls: [] as { url: string; init: any }[] }));
vi.mock('cloudflare:workers', async (orig) => {
    const real = await orig<typeof import('cloudflare:workers')>();
    // R2's etag for a single put is the content's MD5: rewriting the same bytes keeps it
    r2.md5 = (b: ArrayBuffer) => createHash('md5').update(new Uint8Array(b)).digest('hex');
    const PRO_BUCKET = {
        get: async (k: string) => {
            r2.gets++;
            const o = r2.objs.get(k);
            return o ? { etag: o.etag, uploaded: o.uploaded, customMetadata: o.customMetadata, arrayBuffer: async () => o.gz, body: new Blob([o.gz]).stream() } : null;
        },
        // R2's conditional put: with onlyIf.etagMatches, null (nothing written) unless the object still has that etag
        put: async (k: string, gz: ArrayBuffer, opts?: any) => {
            r2.puts++;
            const want = opts?.onlyIf?.etagMatches;
            if (want !== undefined && r2.objs.get(k)?.etag !== want) return null;
            r2.objs.set(k, { gz, etag: r2.md5(gz), uploaded: new Date(), customMetadata: opts?.customMetadata ?? {} });
            return { key: k };
        },
    };
    // SEASON_MODE normal: a live game's TTL is the in-season minute (utils/config.ts), not the off-season day
    return { ...real, env: new Proxy(real.env, { get: (t, k) => (k === 'PRO_BUCKET' ? PRO_BUCKET : k === 'SEASON_MODE' ? 'normal' : (t as any)[k]) }) };
});
const espn = vi.hoisted(() => ({ page: null as any }));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async () => ({ page: espn.page, regressed: false, reason: null }),
}));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init: any) => {
        const u = new URL(String(url));
        if (u.pathname.endsWith('/process')) {
            net.calls.push({ url: String(url), init });
            await new Promise((r) => setTimeout(r, 20)); // a compute takes a while: concurrent viewers overlap it
            return net.status === 200
                ? new Response(net.body, { status: 200, headers: { 'content-type': 'application/json' } })
                : new Response('{"message":"Too many live games on this server right now.","status":"live-cap"}', { status: net.status, headers: { 'X-GOP-No-Retry': '1' } });
        }
        return new Response(JSON.stringify(u.pathname.endsWith('/meta') ? { datasets: {} } : { data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));

// a real, offline /process payload (CMU at OKST, 2016), its first 20 plays: the R2 reads have a real 2 s budget
const FIXTURE = 'usage-cfb-400869270.json.gz';
const payload = (mark: string) => {
    const g = loadGzJson(FIXTURE);
    g.plays = g.plays.slice(0, 20).map((p: any) => ({ ...p, text: mark }));
    return g;
};
const ID = '400869270';
const gz = async (s: string) => new Response(new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();

/** a shared copy of the game, computed and last written `ageMs` ago */
async function keep(league: string, id: string, body: string, ageMs: number) {
    const { PROCESSOR_VERSION } = await import('../src/resources/python');
    const { liveKey } = await import('../src/resources/liveCopy');
    const at = Date.now() - ageMs;
    const bytes = await gz(body);
    r2.objs.set(liveKey(league, id), { gz: bytes, etag: r2.md5(bytes), uploaded: new Date(at), customMetadata: { processor: PROCESSOR_VERSION, computed: String(at) } });
}

async function setFlag(state: 'on' | 'off') {
    const { FLAGS } = await import('../src/utils/features');
    FLAGS['live-shared-copy'] = state;
}

const live = async (n = 1) => {
    const { retrieveProcessedGame } = await import('../src/resources/python');
    return Promise.all(Array.from({ length: n }, () => retrieveProcessedGame(ID, 60, 'cfb', undefined, true, 1, false, true)));
};
const marks = (games: any[]) => games.map((g) => g.plays[0].text);

beforeEach(async () => {
    r2.objs.clear(); r2.gets = 0; r2.puts = 0;
    net.calls.length = 0; net.status = 200; net.body = JSON.stringify(payload('fresh'));
    await setFlag('off');
});
afterEach(async () => { await setFlag('off'); });

describe("'live-shared-copy' off", () => {
    test('a live read is the non-live read, byte for byte: no R2, no X-GOP-Live, one processor call per viewer', async () => {
        await keep('cfb', ID, JSON.stringify(payload('kept')), 1000); // a copy is there, and still never read
        const { retrieveProcessedGame } = await import('../src/resources/python');
        const plain = await retrieveProcessedGame(ID, 60, 'cfb', undefined, true, 1, false, false);
        const asLive = await retrieveProcessedGame(ID, 60, 'cfb', undefined, true, 1, false, true);
        expect(net.calls).toHaveLength(2);
        expect(JSON.stringify(net.calls[1])).toBe(JSON.stringify(net.calls[0]));
        // the request the code made before the flag: its headers and its edge cache key, literally
        const { apiHeaders } = await import('../src/utils/telemetry');
        const { PROCESSOR_VERSION } = await import('../src/resources/python');
        expect(Object.keys(net.calls[1].init.headers)).toEqual(['Authorization', 'Referer', ...Object.keys(apiHeaders(undefined))]);
        expect(net.calls[1].init.cf.cacheKey).toBe(`${new URL(net.calls[1].url).origin}/cfb/${ID}/process?v=${PROCESSOR_VERSION}`);
        expect(asLive).toEqual(plain);
        expect(marks(await live(3))).toEqual(['fresh', 'fresh', 'fresh']);
        expect(net.calls).toHaveLength(5);
        expect([r2.gets, r2.puts]).toEqual([0, 0]);
    });

    test('basketball: the same', async () => {
        net.body = JSON.stringify({ plays: [{}] });
        await keep('nba', '401766458', net.body, 1000);
        const { retrieveNbaProcessedGame } = await import('../src/resources/nbaGames');
        await retrieveNbaProcessedGame('401766458', 60, 'nba');
        await retrieveNbaProcessedGame('401766458', 60, 'nba', undefined, true);
        expect(JSON.stringify(net.calls[1])).toBe(JSON.stringify(net.calls[0]));
        expect([r2.gets, r2.puts]).toEqual([0, 0]);
    });
});

describe("'live-shared-copy' on", () => {
    beforeEach(async () => { await setFlag('on'); });

    test('viewers share one computed copy: fresh is served, stale is refreshed by one viewer while the rest serve it', async () => {
        expect(marks(await live(1))).toEqual(['fresh']);
        expect(net.calls).toHaveLength(1);
        expect(net.calls[0].init.headers['X-GOP-Live']).toBe('1');
        // inside the TTL: five viewers, no processor call
        expect(marks(await live(5))).toEqual(Array(5).fill('fresh'));
        expect(net.calls).toHaveLength(1);
        // past the TTL: five concurrent viewers, ONE processor call
        await keep('cfb', ID, JSON.stringify(payload('old')), 61_000);
        net.body = JSON.stringify(payload('new'));
        const games = await live(5);
        const five = marks(games);
        expect(net.calls).toHaveLength(2);
        expect(five.filter((m) => m === 'new')).toHaveLength(1);
        expect(five.filter((m) => m === 'old')).toHaveLength(4);
        // a refresh in flight is normal: the viewers who served the copy meanwhile are not marked
        const { isStaleLiveCopy } = await import('../src/resources/python');
        expect(games.map((g) => isStaleLiveCopy(g))).toEqual(Array(5).fill(false));
        // the refreshed copy is what the next viewer gets
        expect(marks(await live(1))).toEqual(['new']);
        expect(net.calls).toHaveLength(2);
    });

    test('the processor refuses (live cap): the last copy renders, held one TTL and marked; no retries', async () => {
        const { olderCopyMaxAge, isStaleLiveCopy } = await import('../src/resources/python');
        await keep('cfb', ID, JSON.stringify(payload('last')), 5 * 60_000);
        net.status = 503;
        const [game] = await live(1);
        expect(game.plays[0].text).toBe('last');
        expect(net.calls).toHaveLength(1); // X-GOP-No-Retry: not the busy backoff
        expect(olderCopyMaxAge(game)).toBe(60);
        expect(isStaleLiveCopy(game)).toBe(true);
        // the claim holds the next try off: the next viewer inside the TTL serves the copy without asking, marked too
        const [next] = await live(1);
        expect(next.plays[0].text).toBe('last');
        expect(isStaleLiveCopy(next)).toBe(true);
        expect(net.calls).toHaveLength(1);
    });

    test.each([502, 504, 522])('an unreachable or hung processor (%i) falls back to the last copy too', async (status) => {
        await keep('cfb', ID, JSON.stringify(payload('last')), 5 * 60_000);
        net.status = status;
        expect(marks(await live(1))).toEqual(['last']);
    }, 30_000);

    test('a copy nobody refreshed for long is still refreshed once by a burst of viewers, the rest marked stale', async () => {
        const { isStaleLiveCopy } = await import('../src/resources/python');
        await keep('cfb', ID, JSON.stringify(payload('ancient')), 30 * 60_000);
        const games = await live(5);
        expect(net.calls).toHaveLength(1);
        expect(games.filter((g) => g.plays[0].text === 'ancient').every((g) => isStaleLiveCopy(g))).toBe(true);
        expect(marks(games).filter((m) => m === 'fresh')).toHaveLength(1);
    });

    test('refused with no copy, or one past ten minutes: the processor error stands (the page answers 503)', async () => {
        const { ProcessorError } = await import('../src/resources/python');
        net.status = 503;
        await expect(live(1)).rejects.toBeInstanceOf(ProcessorError);
        await keep('cfb', ID, JSON.stringify(payload('ancient')), 11 * 60_000);
        await expect(live(1)).rejects.toMatchObject({ status: 503 });
    });

    test('a copy from before a deploy is recomputed once, not served fresh and not by every viewer', async () => {
        await keep('cfb', ID, JSON.stringify(payload('other-version')), 1000);
        const { liveKey } = await import('../src/resources/liveCopy');
        r2.objs.get(liveKey('cfb', ID))!.customMetadata.processor = 'some-older-deploy';
        const five = live(5);
        await new Promise((r) => setTimeout(r, 10)); // a viewer arriving after the claim, while the claimer computes
        const late = live(1);
        const all = marks([...(await five), ...(await late)]);
        expect(net.calls).toHaveLength(1);
        expect(all.filter((m) => m === 'fresh')).toHaveLength(1);
        expect(marks(await live(1))).toEqual(['fresh']);
        expect(net.calls).toHaveLength(1);
    });

    test("the game's own failure (a 500) stands even with a copy: only a busy, refused or unreachable processor falls back", async () => {
        await keep('cfb', ID, JSON.stringify(payload('last')), 5 * 60_000);
        net.status = 500;
        await expect(live(1)).rejects.toMatchObject({ status: 500 });
    });

    test('a payload that does not render (no plays) is never kept as the shared copy', async () => {
        const g = payload('x');
        g.plays = [];
        net.body = JSON.stringify(g);
        await expect(live(1)).rejects.toThrow();
        expect(r2.objs.size).toBe(0);
        net.body = JSON.stringify({ status: 'bad', message: 'no plays' });
        const { retrieveNbaProcessedGame } = await import('../src/resources/nbaGames');
        await expect(retrieveNbaProcessedGame('401766458', 60, 'nba', undefined, true)).rejects.toMatchObject({ status: 502 });
        expect(r2.objs.size).toBe(0);
    });

    test('a non-live read, or one with a source, never touches the shared copy', async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        await retrieveProcessedGame(ID, 60, 'cfb', undefined, true, 1, false, false);
        await retrieveProcessedGame(ID, 60, 'cfb', 'shield', true, 1, false, true);
        expect([r2.gets, r2.puts]).toEqual([0, 0]);
        expect(net.calls.map((c) => 'X-GOP-Live' in c.init.headers)).toEqual([false, false]);
    });

    test('basketball shares the copy too', async () => {
        net.body = JSON.stringify({ plays: [{}] });
        const { retrieveNbaProcessedGame } = await import('../src/resources/nbaGames');
        await retrieveNbaProcessedGame('401766458', 60, 'nba', undefined, true);
        await retrieveNbaProcessedGame('401766458', 60, 'nba', undefined, true);
        expect(net.calls).toHaveLength(1);
        expect(net.calls[0].init.headers['X-GOP-Live']).toBe('1');
    });
});

/** The football game page (routes/game.ts loadGameRoute) for the fixture's game, ESPN calling it in progress. */
async function route() {
    const game = loadGzJson(FIXTURE);
    const comp = game.header.competitions[0];
    comp.status = { ...comp.status, type: { ...comp.status.type, state: 'in', completed: false, name: 'STATUS_IN_PROGRESS' } };
    espn.page = { gameId: Number(ID), gamepackageJSON: { header: game.header } };
    const headers = new Headers();
    const cacheCalls: unknown[] = [];
    const waited: unknown[] = [];
    const locals: any = { league: 'cfb', flagOverrides: { 'final-score-first': false, 'share-card': true }, cfContext: { waitUntil: (p: unknown) => waited.push(p) } };
    const astro: any = { params: { id: ID }, locals, url: new URL('https://gameonpaper.com/'), response: { headers },
        cache: { set: (v: unknown) => cacheCalls.push(v) }, redirect: (l: string) => l };
    const { loadGameRoute } = await import('../src/routes/game');
    const { createCollector, gopStorage } = await import('../src/utils/telemetry');
    const gop = createCollector();
    const r: any = await gopStorage.run(gop, () => loadGameRoute(astro, 'cfb'));
    await Promise.allSettled(waited);
    return { r, gop, cache: cacheCalls.at(-1) as any, warmed: waited.length };
}

describe('the game page, a live game', () => {
    test("off: today's processor read, no R2", async () => {
        await keep('cfb', ID, JSON.stringify(payload('kept')), 5 * 60_000);
        const { r } = await route();
        expect(r.game.plays[0].text).toBe('fresh');
        expect(net.calls.map((c) => 'X-GOP-Live' in c.init.headers)).toEqual([false]);
        expect([r2.gets, r2.puts]).toEqual([0, 0]);
    });

    test('on, the refresh refused: the last copy renders, degraded and tagged as a live copy, held a minute, no share card', async () => {
        await setFlag('on');
        await keep('cfb', ID, JSON.stringify(payload('last')), 5 * 60_000);
        net.status = 503;
        const { r, gop, cache, warmed } = await route();
        expect(r.game.plays[0].text).toBe('last');
        expect(net.calls.map((c) => c.init.headers['X-GOP-Live'])).toEqual(['1']);
        expect(gop.render_outcome).toBe('degraded');
        expect(gop.events.filter((e: any) => e.table === 'error_log').map((e: any) => e.row.message)).toEqual(['live game served from its last shared copy']);
        expect(cache.maxAge).toBe(60);
        expect(warmed).toBe(0);
    });
});
