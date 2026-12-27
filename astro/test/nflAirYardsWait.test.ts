/**
 * An NFL final whose air yards the NFL's file does not have yet (python/nfl_air_yards.py: `airYardsSource: 'waiting'`, HTTP 203).
 * It is a complete page, but nothing may hold it for long: not the edge's copy of the processor's answer, not the page, and not
 * the copy kept in R2 for good, which no later read would ever replace.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';

const r2 = vi.hoisted(() => ({ objs: new Map<string, any>() }));
const net = vi.hoisted(() => ({ body: '', status: 200, inits: [] as { path: string; cf: any }[] }));
vi.mock('cloudflare:workers', async (orig) => {
    const real = await orig<typeof import('cloudflare:workers')>();
    const PRO_BUCKET = {
        get: async (k: string) => { const o = r2.objs.get(k); return o ? { ...o, body: new Blob([o.gz]).stream() } : null; },
        head: async (k: string) => r2.objs.get(k) ?? null,
        put: async (k: string, gz: ArrayBuffer, opts?: any) => {
            r2.objs.set(k, { gz, etag: k, uploaded: new Date(), customMetadata: opts?.customMetadata ?? {} });
            return { key: k, etag: k };
        },
    };
    return { ...real, env: new Proxy(real.env, { get: (t, k) => (k === 'PRO_BUCKET' ? PRO_BUCKET : (t as any)[k]) }) };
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
        if (!u.pathname.endsWith('/process')) return new Response(JSON.stringify(u.pathname.endsWith('/meta') ? { datasets: {} } : { data: [] }), { status: 200 });
        net.inits.push({ path: u.pathname, cf: init.cf });
        return new Response(net.body, { status: net.status, headers: { 'X-GOP-No-Retry': '1' } });
    },
}));

const HOUR = 3600;
const YEAR = HOUR * 24 * 7 * 52;
const ID = '401671789';
// a real /process payload (BAL at KC, week 1 of 2024): a final settled long ago
const payload = (airYardsSource?: string) => ({ ...loadGzJson(`game-${ID}-nfl.json.gz`), ...(airYardsSource && { airYardsSource }) });
const answer = (airYardsSource?: string) => {
    net.body = JSON.stringify(payload(airYardsSource));
    net.status = airYardsSource === 'waiting' ? 203 : 200; // as python/app.py
};
const keptKeys = () => [...r2.objs.keys()].filter((k) => !k.includes('/live/'));

/** the NFL game page (routes/game.ts loadGameRoute): what it drew, and how long it may be cached */
async function route() {
    espn.page = { gameId: Number(ID), gamepackageJSON: { header: payload().header } };
    const cacheCalls: any[] = [];
    const locals: any = { league: 'nfl', flagOverrides: { 'final-score-first': false, 'football-best-games': false, 'share-card': false } };
    const astro: any = { params: { id: ID }, locals, url: new URL('https://gameonpaper.com/'), response: { headers: new Headers() },
        cache: { set: (v: unknown) => cacheCalls.push(v) }, redirect: (l: string) => l };
    const { loadGameRoute } = await import('../src/routes/game');
    const { createCollector, gopStorage } = await import('../src/utils/telemetry');
    const r: any = await gopStorage.run(createCollector(), () => loadGameRoute(astro, 'nfl'));
    return { plays: r.game?.plays.length, maxAge: cacheCalls.at(-1)?.maxAge };
}

beforeEach(() => { r2.objs.clear(); net.inits.length = 0; answer(); });

describe('the game page', () => {
    test('a waiting final is drawn, held an hour and not kept', async () => {
        answer('waiting');
        const { plays, maxAge } = await route();
        expect(plays).toBeGreaterThan(100);
        expect(maxAge).toBe(HOUR);
        expect(keptKeys()).toEqual([]);
    });
    test.each(['nfl', 'espn', undefined])('one that is not waiting (%s) is held a year and kept for good, as before', async (source) => {
        answer(source);
        expect((await route()).maxAge).toBe(YEAR);
        expect(keptKeys()).toHaveLength(1);
    });
    test('a waiting copy an older Worker kept is replaced, not served', async () => {
        answer('nfl');
        await route();
        const key = keptKeys()[0];
        const gz = await new Response(new Blob([JSON.stringify(payload('waiting'))]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
        r2.objs.set(key, { ...r2.objs.get(key), gz });
        net.inits.length = 0;
        const { retrieveSettledGame } = await import('../src/resources/python');
        expect(await retrieveSettledGame('nfl', ID)).toBeNull();
        await route();
        expect(net.inits).toHaveLength(1);
        expect((await retrieveSettledGame('nfl', ID))?.airYardsSource).toBe('nfl');
    });
    test.each([['waiting', 50, 0], ['waiting', 70, 1], ['nfl', 70, 0]] as const)('the shared copy of its first two days, %s and %i minutes old, costs %i processor calls', async (source, minutes, calls) => {
        const { recentFinalKey } = await import('../src/resources/liveCopy');
        const { processorVersion, retrieveProcessedGame } = await import('../src/resources/python');
        const at = Date.now() - minutes * 60_000;
        const gz = await new Response(new Blob([JSON.stringify(payload(source))]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
        r2.objs.set(recentFinalKey('nfl', ID), { gz, etag: 'e', uploaded: new Date(at), customMetadata: { processor: processorVersion('nfl'), computed: String(at) } });
        answer('nfl');
        const game = await retrieveProcessedGame(ID, YEAR, 'nfl', undefined, false, 1, false, false, 6 * HOUR);
        expect(net.inits).toHaveLength(calls);
        expect(game.airYardsSource).toBe(calls ? 'nfl' : source);
    });
    test('the view after the air yards arrive keeps them', async () => {
        answer('waiting');
        await route();
        answer('nfl');
        expect((await route()).maxAge).toBe(YEAR);
        const gz = r2.objs.get(keptKeys()[0]).gz;
        const kept = await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).json() as any;
        expect(kept.airYardsSource).toBe('nfl');
    });
});

describe("the edge's copy of the processor's answer", () => {
    test('an NFL 203 is held an hour at most, every other success for as long as asked', async () => {
        const { requestProcessor } = await import('../src/resources/python');
        await requestProcessor(`nfl/${ID}/process`, YEAR);
        await requestProcessor(`nfl/${ID}/process`, 60);
        expect(net.inits.map((i) => i.cf.cacheTtlByStatus)).toEqual([
            { '200-202': YEAR, 203: HOUR, '204-299': YEAR, 404: 1, '500-599': 0 },
            { '200-202': 60, 203: 60, '204-299': 60, 404: 1, '500-599': 0 },
        ]);
    });
    test('no other league has a waiting answer, so theirs is what it was', async () => {
        const { requestProcessor } = await import('../src/resources/python');
        for (const league of ['cfb', 'nba']) await requestProcessor(`${league}/${ID}/process`, YEAR);
        for (const i of net.inits) expect(i.cf.cacheTtlByStatus).toEqual({ '200-299': YEAR, 404: 1, '500-599': 0 });
    });
});

describe('the rebuild of saved games (packs-backfill)', () => {
    test('a waiting final fails with the reason and leaves the copy that is there', async () => {
        const { buildSettledPack } = await import('../src/resources/python');
        expect((await buildSettledPack('nfl', ID, true)).state).toBe('built');
        const before = r2.objs.get(keptKeys()[0]);
        answer('waiting');
        const r: any = await buildSettledPack('nfl', ID, true);
        expect([r.state, r.error]).toEqual(['failed', "waiting for the NFL's air yards"]);
        expect(r2.objs.get(keptKeys()[0])).toBe(before);
        answer('nfl');
        expect((await buildSettledPack('nfl', ID, true)).state).toBe('built');
        expect(r2.objs.get(keptKeys()[0])).not.toBe(before);
    });
});
