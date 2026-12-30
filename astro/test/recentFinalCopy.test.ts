/**
 * 'recent-final-copy' (ACC-2026-0458; resources/liveCopy.ts, python.ts requestProcessLive). A football final in its first
 * two days, between the live copy and the one kept for good. Off: each colo's own processor call, as before. On: every viewer
 * reads one shared copy, it is computed again so ESPN's late corrections arrive, and the page is held only until the game settles.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';

interface Obj { gz: ArrayBuffer; etag: string; uploaded: Date; customMetadata: Record<string, string> }
const md5 = (b: ArrayBuffer) => createHash('md5').update(new Uint8Array(b)).digest('hex');
const r2 = vi.hoisted(() => ({ objs: new Map<string, any>(), down: false }));
const net = vi.hoisted(() => ({ body: '', status: 200, calls: [] as { url: string; init: any }[], during: () => {} }));
vi.mock('cloudflare:workers', async (orig) => {
    const real = await orig<typeof import('cloudflare:workers')>();
    const PRO_BUCKET = {
        get: async (k: string) => {
            if (r2.down) throw new Error('R2 down');
            const o: Obj | undefined = r2.objs.get(k);
            return o ? { ...o, body: new Blob([o.gz]).stream() } : null;
        },
        head: async (k: string) => r2.objs.get(k) ?? null,
        put: async (k: string, gz: ArrayBuffer, opts?: any) => {
            const want = opts?.onlyIf?.etagMatches;
            if (want !== undefined && r2.objs.get(k)?.etag !== want) return null;
            r2.objs.set(k, { gz, etag: md5(gz), uploaded: new Date(), customMetadata: opts?.customMetadata ?? {} });
            return { key: k, etag: md5(gz) };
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
        net.calls.push({ url: String(url), init });
        net.during();
        await new Promise((r) => setTimeout(r, 20)); // concurrent viewers overlap a compute
        return new Response(net.status === 200 ? net.body : '{"status":"busy"}', { status: net.status, headers: { 'X-GOP-No-Retry': '1' } });
    },
}));

const HOUR = 60 * 60_000;
const ID = '400869270';
// a real, offline /process payload (CMU at OKST, 2016), its first 20 plays, moved to a kickoff `hoursAgo`
const payload = (mark: string, hoursAgo: number, completed = true) => {
    const g = loadGzJson('usage-cfb-400869270.json.gz');
    g.plays = g.plays.slice(0, 20).map((p: any) => ({ ...p, text: mark }));
    const comp = g.header.competitions[0];
    comp.date = new Date(Date.now() - hoursAgo * HOUR).toISOString();
    comp.status = { ...comp.status, type: { ...comp.status.type, completed, state: completed ? 'post' : 'in', name: completed ? 'STATUS_FINAL' : 'STATUS_IN_PROGRESS' } };
    return g;
};
async function keep(mark: string, ageMs: number, hoursAgo = 24, by?: string) {
    const { processorVersion } = await import('../src/resources/python');
    const { recentFinalKey } = await import('../src/resources/liveCopy');
    const gz = await new Response(new Blob([JSON.stringify(payload(mark, hoursAgo))]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    const at = Date.now() - ageMs;
    r2.objs.set(recentFinalKey('cfb', ID), { gz, etag: md5(gz), uploaded: new Date(at), customMetadata: { processor: by ?? processorVersion('cfb'), computed: String(at) } });
}
async function setFlag(state: 'on' | 'off') {
    const { FLAGS } = await import('../src/utils/features');
    (FLAGS as Record<string, string>)['recent-final-copy'] = state;
}
/** the football game page (routes/game.ts loadGameRoute), ESPN calling the game final */
async function route(hoursAgo = 24, cfContext?: { waitUntil: (p: Promise<unknown>) => void }) {
    espn.page = { gameId: Number(ID), gamepackageJSON: { header: payload('espn', hoursAgo).header } };
    const cacheCalls: any[] = [];
    const locals: any = { league: 'cfb', flagOverrides: { 'final-score-first': false, 'football-best-games': false, 'share-card': false }, ...(cfContext ? { cfContext } : {}) };
    const astro: any = { params: { id: ID }, locals, url: new URL('https://gameonpaper.com/'), response: { headers: new Headers() },
        cache: { set: (v: unknown) => cacheCalls.push(v) }, redirect: (l: string) => l };
    const { loadGameRoute } = await import('../src/routes/game');
    const { createCollector, gopStorage } = await import('../src/utils/telemetry');
    const gop = createCollector();
    const r: any = await gopStorage.run(gop, () => loadGameRoute(astro, 'cfb'));
    return { text: r.game?.plays[0].text, maxAge: cacheCalls.at(-1)?.maxAge, gop };
}
const YEAR = 60 * 60 * 24 * 7 * 52;

beforeEach(async () => {
    r2.objs.clear(); r2.down = false;
    net.calls.length = 0; net.status = 200; net.body = JSON.stringify(payload('fresh', 24));
    await setFlag('off');
});
afterEach(async () => { await setFlag('off'); });

describe('which finals, and for how long', () => {
    test('ten minutes while the game is just over, six hours after that, nothing once settled or while live', async () => {
        const { recentFinalTtl, secondsToSettle, isSettledFinal } = await import('../src/utils/settledGame');
        const comp = (h: number, completed = true) => payload('x', h, completed).header.competitions[0];
        expect([3, 7.9, 8.1, 47].map((h) => recentFinalTtl(comp(h)))).toEqual([600, 600, 21_600, 21_600]);
        expect([recentFinalTtl(comp(49)), recentFinalTtl(comp(3, false)), recentFinalTtl({ status: comp(3).status })]).toEqual([0, 0, 0]);
        expect(secondsToSettle(comp(24))).toBeCloseTo(24 * 3600, -2);
        // the two rules meet: a final is either still counting down or settled
        for (const h of [1, 47.9, 48.1, 500]) expect(isSettledFinal(comp(h))).toBe(secondsToSettle(comp(h)) === 0);
    });
});

describe("'recent-final-copy' off", () => {
    test("today's processor call and a year at the edge: a copy that is there is never read, and none is written", async () => {
        await keep('kept', 1000);
        const before = JSON.stringify([...r2.objs.keys()]);
        const { text, maxAge } = await route();
        expect([text, maxAge]).toEqual(['fresh', YEAR]);
        const { processorVersion } = await import('../src/resources/python');
        expect(net.calls[0].init.cf.cacheKey).toBe(`${new URL(net.calls[0].url).origin}/cfb/${ID}/process?v=${processorVersion('cfb')}`);
        expect(net.calls[0].init.cf.cacheTtlByStatus['200-299']).toBe(YEAR);
        expect(net.calls[0].init.signal).toBeUndefined();
        expect(JSON.stringify([...r2.objs.keys()])).toBe(before);
        // the read at settlement too, by the page and by the pack builder
        const { buildSettledPack } = await import('../src/resources/python');
        net.body = JSON.stringify(payload('fresh', 72));
        await route(72);
        expect((await buildSettledPack('cfb', ID, true)).state).toBe('built');
        expect(net.calls.slice(1).map((c) => c.init.cf.cacheKey)).toEqual([net.calls[0].init.cf.cacheKey, net.calls[0].init.cf.cacheKey]);
    });
});

describe("'queue-repacks' (resources/jobs.ts)", () => {
    const visit = async (hoursAgo: number) => { const work: Promise<unknown>[] = []; await route(hoursAgo, { waitUntil: (p) => { work.push(p); } }); await Promise.all(work); };
    test("on, a final's page asks for the copy kept for good just after the game settles, and that job builds it", async () => {
        const { queues } = await import('./helpers/queues');
        const { env } = await import('cloudflare:workers');
        const sent = queues.on('repack', env as any);
        try {
            await visit(45);
            await visit(72); // settled: this visit keeps the copy itself
            expect(sent).toHaveLength(1);
            const { body, delay } = sent[0];
            expect(body).toEqual({ league: 'cfb', id: ID, at: expect.any(Number) });
            expect(delay).toBeGreaterThan(3 * 3600 - 60); expect(delay).toBeLessThanOrEqual(3 * 3600);
            expect(body.at - Date.now()).toBeLessThanOrEqual(3 * HOUR);

            const { jobHandlers } = await import('../src/resources/jobHandlers');
            const { settledKey } = await import('../src/resources/python');
            const { repack } = jobHandlers(async () => ({ success: true }));
            r2.objs.clear(); net.calls.length = 0;
            expect(await repack([body])).toEqual([{ wait: expect.any(Number), why: `cfb game ${ID}: not settled yet` }]);
            expect(net.calls).toHaveLength(0);
            net.body = JSON.stringify(payload('fresh', 48.1));
            expect(await repack([{ ...body, at: Date.now() - 1 }, { ...body, at: Date.now() - 1 }])).toEqual(['done', 'done']);
            expect(net.calls).toHaveLength(1);
            expect([...r2.objs.keys()]).toEqual([settledKey('cfb', ID)]);
        } finally { queues.off(); }
    });
    test('off, nothing is asked for', async () => {
        const { queues } = await import('./helpers/queues');
        const { env } = await import('cloudflare:workers');
        const sent = queues.on('repack', env as any); queues.flag('repack', 'off');
        try { await visit(45); expect(sent).toEqual([]); } finally { queues.off(); }
    });
});

describe("'recent-final-copy' on", () => {
    beforeEach(async () => { await setFlag('on'); });

    test('the first view computes past the edge cache and shares it; the next ones ask nothing. No live header', async () => {
        const first = await route();
        expect(first.text).toBe('fresh');
        expect(net.calls[0].init.cf.cacheTtlByStatus['200-299']).toBe(0);
        expect(net.calls[0].init.cf.cacheKey).toMatch(/&recent=1$/);
        expect('X-GOP-Live' in net.calls[0].init.headers).toBe(false);
        const { recentFinalKey } = await import('../src/resources/liveCopy');
        expect([...r2.objs.keys()]).toEqual([recentFinalKey('cfb', ID)]);
        const views = await Promise.all([route(), route(), route()]);
        expect(views.map((v) => v.text)).toEqual(['fresh', 'fresh', 'fresh']);
        expect(net.calls).toHaveLength(1);
        // held until the game settles, not for a year: the copy kept for good carries what ESPN corrected since
        for (const v of [first, ...views]) expect(v.maxAge).toBeGreaterThan(24 * 3600 - 60);
        for (const v of [first, ...views]) expect(v.maxAge).toBeLessThanOrEqual(24 * 3600);
        expect(first.gop.render_outcome).not.toBe('degraded');
    });

    test("ESPN's correction arrives: a copy past its time is computed again by one viewer while the rest read it", async () => {
        await keep('before the correction', 6 * HOUR + 1000);
        net.body = JSON.stringify(payload('corrected', 24));
        const views = await Promise.all(Array.from({ length: 5 }, () => route()));
        const texts = views.map((v) => v.text);
        expect(net.calls).toHaveLength(1);
        expect(texts.filter((t) => t === 'corrected')).toHaveLength(1);
        expect(texts.filter((t) => t === 'before the correction')).toHaveLength(4);
        // a page drawn from the old copy meanwhile comes back in ten minutes, not when the game settles
        for (const v of views) expect(v.maxAge! > 3600).toBe(v.text === 'corrected');
        expect((await route()).text).toBe('corrected');
        expect(net.calls).toHaveLength(1);
    });

    test('just after the whistle the copy lasts ten minutes, later six hours', async () => {
        await keep('kept', 11 * 60_000, 4);
        expect((await route(4)).text).toBe('fresh');
        await keep('kept', 11 * 60_000, 24);
        expect((await route(24)).text).toBe('kept');
    });

    test('after a deploy the copy of the version before stands in for one compute, and no page of it is held', async () => {
        await keep('older version', 60_000, 24, 'v0');
        const views = await Promise.all([route(), route(), route()]);
        expect(net.calls).toHaveLength(1);
        for (const v of views) expect(v.maxAge! > 3600).toBe(v.text === 'fresh');
        expect(views.filter((v) => v.text === 'older version')).toHaveLength(2);
    });

    test('an old copy still serves when the processor refuses, held ten minutes for every viewer and logged, and is tried again after that', async () => {
        await keep('last', 20 * HOUR);
        net.status = 503;
        const { text, maxAge, gop } = await route();
        expect([text, maxAge]).toEqual(['last', 600]);
        expect(gop.render_outcome).toBe('degraded');
        expect(gop.events.map((e: any) => e.row.message)).toContain('recent final served from its last shared copy');
        const next = await route();
        expect([next.text, next.maxAge, net.calls.length]).toEqual(['last', 600, 1]);
        const { recentFinalKey } = await import('../src/resources/liveCopy');
        r2.objs.get(recentFinalKey('cfb', ID)).uploaded = new Date(Date.now() - 11 * 60_000);
        net.status = 200;
        expect((await route()).text).toBe('fresh');
    });

    test('a game about to settle holds its page an hour, and one that settles during the render is not kept for a year', async () => {
        await keep('kept', 1000, 47.9);
        expect((await route(47.9)).maxAge).toBe(3600);
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
        try {
            net.body = JSON.stringify(payload('fresh', 47.9999));
            r2.objs.clear();
            net.during = () => vi.setSystemTime(Date.now() + 60_000);
            expect((await route(47.9999)).maxAge).toBe(3600);
        } finally { net.during = () => {}; vi.useRealTimers(); }
    });

    test('a payload the processor read before the game was final is not shared, and its page lasts a minute', async () => {
        net.body = JSON.stringify(payload('still live', 24, false));
        expect((await route()).maxAge).toBe(60);
        expect(r2.objs.size).toBe(0);
    });

    test('settled, live and pinned games do not read it', async () => {
        const { retrieveProcessedGame, settledKey } = await import('../src/resources/python');
        await keep('kept', 1000);
        net.body = JSON.stringify(payload('fresh', 72));
        expect((await route(72)).text).toBe('fresh');
        expect(r2.objs.has(settledKey('cfb', ID))).toBe(true);
        // kept for good, so never from an edge entry stored before the game settled (or before the flag went on)
        expect(net.calls[0].init.cf.cacheKey).toMatch(/&settled=1$/);
        const { buildSettledPack } = await import('../src/resources/python');
        expect((await buildSettledPack('cfb', ID, true)).state).toBe('built');
        expect(net.calls[1].init.cf.cacheKey).toBe(net.calls[0].init.cf.cacheKey);
        // the builder learns whether the game has settled from the answer, so it leaves none at the edge for that read to find
        expect([0, 1].map((i) => net.calls[i].init.cf.cacheTtlByStatus['200-299'])).toEqual([YEAR, 0]);
        const pinned = await retrieveProcessedGame(ID, 60, 'cfb', 'shield', true, 1, false, false, 600);
        expect(pinned.plays[0].text).toBe('fresh');
        const live = await retrieveProcessedGame(ID, 60, 'cfb', undefined, true, 1, false, true, 0);
        expect(live.plays[0].text).toBe('fresh');
    });

    test("R2 down: a plain call kept at the edge for the copy's time, not a year, and the page still held until the game settles", async () => {
        r2.down = true;
        const { text, maxAge } = await route();
        expect(text).toBe('fresh');
        expect(maxAge).toBeLessThanOrEqual(24 * 3600);
        // under a key of its own: the read at settlement, whose payload is kept for good, asks another
        expect(net.calls[0].init.cf.cacheKey).toMatch(/&recent=edge$/);
        expect(net.calls[0].init.cf.cacheTtlByStatus['200-299']).toBe(6 * 3600);
    });

    test('the share card reads the same copy', async () => {
        await keep('kept', 1000);
        const { retrieveCardPage } = await import('../src/resources/python');
        const page = await retrieveCardPage(ID, 'cfb', YEAR, undefined, true, false, 600);
        expect(page?.plays).toHaveLength(20);
        expect(page?.oldCopy).toBeUndefined();
        expect(net.calls).toHaveLength(0);
    });

    test('the card of a settled final with no kept copy reads the settled entry too', async () => {
        const { shareCardRoute } = await import('../src/routes/shareCard');
        net.body = JSON.stringify(payload('fresh', 72));
        espn.page = { gameId: Number(ID), gamepackageJSON: { header: payload('espn', 72).header } };
        const url = new URL(`https://gameonpaper.com/game/${ID}/card.png`);
        await shareCardRoute('cfb')({ params: { id: ID }, url, locals: {}, cache: { set: () => {} } } as any);
        expect(net.calls.filter((c) => /\/process/.test(c.url)).map((c) => c.init.cf.cacheKey)).toEqual([expect.stringMatching(/&settled=1$/)]);
    });

    test("a share card drawn from an old copy is held ten minutes and not kept; one from a good copy is kept", async () => {
        const { shareCardRoute } = await import('../src/routes/shareCard');
        const { env } = await import('cloudflare:workers');
        const put = vi.spyOn(env.ESPN_API_CACHE, 'put');
        const card = async () => {
            espn.page = { gameId: Number(ID), gamepackageJSON: { header: payload('espn', 24).header } };
            const held: any[] = [];
            const url = new URL(`https://gameonpaper.com/game/${ID}/card.png`);
            put.mockClear();
            const res = await shareCardRoute('cfb')({ params: { id: ID }, url, locals: {}, cache: { set: (v: unknown) => held.push(v) } } as any);
            return { status: res.status, control: res.headers.get('Cache-Control'), held: held.at(-1)?.maxAge, cards: put.mock.calls.filter(([k]) => /card/.test(String(k))).length };
        };
        await keep('kept', 20 * HOUR);
        net.status = 503;
        expect(await card()).toEqual({ status: 200, control: 'public, max-age=600', held: 600, cards: 0 });
        net.status = 200;
        await keep('kept', 1000);
        const good = await card();
        expect([good.status, good.cards]).toEqual([200, 1]);
        expect(good.held).toBeGreaterThan(24 * 3600);
        put.mockRestore();
    });
});
