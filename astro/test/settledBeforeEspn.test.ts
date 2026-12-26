/**
 * A settled football final we keep in R2 is rendered from that copy without asking ESPN or the processor
 * (resources/python.ts retrieveSettledGame): the game page, its share card, the Plus CSV reader. Everything else asks
 * ESPN as before: no copy, a slow or broken one, a game whose own header is not a settled final, a pinned source.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
// Resolve the route tree before starting any test's cache or outage deadline.
import { loadGameRoute } from '../src/routes/game';
import { CACHE_GENERATION } from '../src/resources/python';
import { currentPaperIndex } from '../src/utils/paperIndex';
import { loadGzJson } from './helpers/tables';

const net = vi.hoisted(() => ({ espn: 0, process: 0, page: null as any, body: '', cards: [] as any[] }));
const kv = vi.hoisted(() => ({ rows: new Map<string, unknown>(), down: false }));
const r2 = vi.hoisted(() => ({ objs: new Map<string, ArrayBuffer>(), keys: [] as string[], mode: 'ok' as 'ok' | 'down' | 'hang' }));
vi.mock('cloudflare:workers', async (orig) => {
    const real = await orig<typeof import('cloudflare:workers')>();
    const PRO_BUCKET = {
        get: async (k: string) => {
            r2.keys.push(k);
            if (r2.mode === 'down') throw new Error('R2 down');
            if (r2.mode === 'hang') return new Promise(() => {});
            return r2.objs.has(k) ? { body: new Blob([r2.objs.get(k)!]).stream() } : null;
        },
        put: async () => ({}),
    };
    const ESPN_API_CACHE = {
        get: async (k: string) => { if (kv.down && k.startsWith('source-override:')) throw new Error('kv down'); return kv.rows.get(k) ?? null; },
        put: async () => {},
    };
    return { ...real, env: new Proxy(real.env, { get: (t, k) => (k === 'PRO_BUCKET' ? PRO_BUCKET : k === 'ESPN_API_CACHE' ? ESPN_API_CACHE : (t as any)[k]) }) };
});
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async () => { net.espn++; return { page: net.page, regressed: false, reason: null, fetchFailed: net.page === null }; },
}));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init?: any) => {
        const path = new URL(String(url)).pathname;
        if (path.endsWith('/process')) { net.process++; return new Response(net.body, { status: 200 }); }
        if (path.endsWith('/card.png')) { net.cards.push(JSON.parse(init.body)); return new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 }); }
        return new Response(JSON.stringify(path.endsWith('/meta') ? { datasets: {} } : { data: [] }), { status: 200 });
    },
}));

// a real, offline /process payload of a settled final, CMU 30 at OKST 27 (2016); its first 20 plays, since the read before
// ESPN has a real 750 ms budget and gunzipping all 3.5 MB on a loaded runner can miss it
const FULL = loadGzJson('usage-cfb-400869270.json.gz');
const ID = String(FULL.header.id);
const YEAR = 60 * 60 * 24 * 7 * 52;
const sample = (text?: string) => {
    const g = structuredClone({ ...FULL, plays: FULL.plays.slice(0, 20) });
    if (text) g.plays = g.plays.map((p: any) => ({ ...p, text }));
    return g;
};
const gz = async (s: string) => new Response(new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
const keep = async (game: any, back = 0) => {
    r2.objs.set(`processed/g${Number(CACHE_GENERATION) - back}/cfb/${ID}.json.gz`, await gz(typeof game === 'string' ? game : JSON.stringify(game)));
};

beforeEach(() => {
    r2.objs.clear(); r2.keys.length = 0; r2.mode = 'ok';
    Object.assign(net, { espn: 0, process: 0, cards: [], page: { gameId: Number(ID), gamepackageJSON: { header: sample().header } }, body: JSON.stringify(sample('processor')) });
    kv.rows.clear(); kv.down = false;
});

async function route({ locals = {}, query = '' }: { locals?: any; query?: string } = {}) {
    const sets: any[] = [];
    const headers = new Headers();
    const astro: any = { params: { id: ID }, url: new URL(`https://gameonpaper.com/game/${ID}${query}`), response: { headers, status: 200 }, redirect: (l: string) => l,
        locals: { league: 'cfb', flagOverrides: { 'final-score-first': false, 'share-card': false }, ...locals }, cache: { set: (v: unknown) => sets.push(v) } };
    const r: any = await loadGameRoute(astro, 'cfb');
    return { r, text: r.game?.plays?.[0]?.text, cache: sets.at(-1), noStore: headers.get('Cache-Control') === 'no-store', noindex: astro.locals.noindex };
}

describe('the game page', () => {
    // The first R2 lookup races a 750ms timer. Keep Blob, streams, gzip and
    // the captured game real, but separate binding latency from host load.
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
    afterEach(() => { vi.useRealTimers(); });

    test('a kept final: neither ESPN nor the processor is asked, and the page is held the final-game year', async () => {
        await keep(sample('kept'));
        const { r, text, cache, noStore } = await route();
        expect(text).toBe('kept');
        expect([net.espn, net.process]).toEqual([0, 0]);
        expect(r.gameRenderable).toBe(true);
        expect(cache.maxAge).toBe(YEAR);
        expect(noStore).toBe(false);
    });

    test('the same route data and cache policy as when ESPN is asked first', async () => {
        await keep(sample());
        const before = await route();
        r2.objs.clear();
        net.body = JSON.stringify(sample());
        const asked = await route();
        expect([net.espn, net.process]).toEqual([1, 1]);
        expect(before.r).toEqual(asked.r);
        expect(before.cache).toEqual(asked.cache);
    });

    test('an ESPN outage does not reach it', async () => {
        await keep(sample('kept'));
        net.page = null;
        const { text, cache } = await route();
        expect(text).toBe('kept');
        expect(cache.maxAge).toBe(YEAR);
    });

    test.each([
        ['no copy', async () => {}],
        ['only an older generation has one', async () => { await keep(sample('kept'), 1); }],
        ['a copy that is not JSON', async () => { await keep('not json'); }],
        ['a copy without plays', async () => { await keep({ ...sample(), plays: [] }); }],
        ['a copy whose header is not completed', async () => { const g = sample('kept'); g.header.competitions[0].status.type.completed = false; await keep(g); }],
        ['a copy whose game kicked off yesterday', async () => { const g = sample('kept'); g.header.competitions[0].date = new Date(Date.now() - 86_400_000).toISOString(); await keep(g); }],
        ['a copy of a postponed game', async () => { const g = sample('kept'); g.header.competitions[0].status.type.name = 'STATUS_POSTPONED'; await keep(g); }],
        ['R2 down', async () => { await keep(sample('kept')); r2.mode = 'down'; }],
    ])('%s: ESPN is asked, as before', async (_, arrange) => {
        await arrange();
        // the processor read for a settled final looks in R2 too; the plays there must not decide this test
        net.page.gamepackageJSON.header.competitions[0].date = new Date(Date.now() - 86_400_000).toISOString();
        const { text } = await route();
        expect(net.espn).toBe(1);
        expect(text).toBe('processor');
    });

    test('a stalled R2 costs under a second before ESPN is asked', async () => {
        r2.mode = 'hang';
        net.page.gamepackageJSON.header.competitions[0].date = new Date(Date.now() - 86_400_000).toISOString();
        const pending = route();
        await vi.advanceTimersByTimeAsync(0);
        expect(r2.keys).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(749);
        expect(net.espn).toBe(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(net.espn).toBe(1);
        // yesterday's final then looks for its shared copy ('recent-final-copy'), which waits two seconds and no more
        await vi.advanceTimersByTimeAsync(1999);
        expect(net.process).toBe(0);
        await vi.advanceTimersByTimeAsync(1);
        expect((await pending).text).toBe('processor');
    });

    test('a stalled R2 costs a pinned game nothing: its copy is not waited for', async () => {
        r2.mode = 'hang';
        const { overrideKey } = await import('../src/utils/sourceOverride');
        kv.rows.set(overrideKey('cfb', ID), { source: 'cbs' });
        // Do not advance the clock. Waiting for the speculative lookup would stall.
        const first = await route({ locals: { preview: true } });
        expect(first.text).toBe('processor');
    });

    test("a pinned source, or an admin's ?source=, is never answered with ESPN's copy", async () => {
        await keep(sample('kept'));
        const { overrideKey } = await import('../src/utils/sourceOverride');
        kv.rows.set(overrideKey('cfb', ID), { source: 'cbs' });
        expect((await route({ locals: { preview: true } })).text).toBe('processor');
        expect(net.espn).toBe(1);
        kv.rows.clear();
        r2.keys.length = 0;
        expect((await route({ locals: { preview: true, adminAuthed: true }, query: '?source=cbs' })).text).toBe('processor');
        expect(net.espn).toBe(2);
        expect(r2.keys).toEqual([]);
    });

    test('a pin KV could not read: as before, asked of ESPN and not cached', async () => {
        await keep(sample('kept'));
        kv.down = true;
        const { cache, noStore } = await route({ locals: { preview: true } });
        expect(net.espn).toBe(1);
        expect([cache, noStore]).toEqual([false, true]);
    });
});

describe('the other readers', () => {
    test('the CSV export and the span picks', async () => {
        await keep(sample('kept'));
        const { retrieveProcessedGameAsPage } = await import('../src/routes/game');
        expect((await retrieveProcessedGameAsPage(ID, 'cfb', undefined, true))?.plays[0].text).toBe('kept');
        expect([net.espn, net.process]).toEqual([0, 0]);
        expect((await retrieveProcessedGameAsPage(ID, 'cfb', 'cbs', true))?.plays[0].text).toBe('processor');
        expect([net.espn, net.process]).toEqual([1, 1]);
        // a pin KV could not read: ESPN is asked first, as the page does
        await retrieveProcessedGameAsPage(ID, 'cfb', undefined, true, true);
        expect(net.espn).toBe(2);
    });

    const card = async (locals: any = {}) => {
        const { shareCardRoute } = await import('../src/routes/shareCard');
        const sets: any[] = [];
        const res = await shareCardRoute('cfb')({ params: { id: ID }, url: new URL(`https://gameonpaper.com/game/${ID}/card.png`), locals, cache: { set: (v: unknown) => sets.push(v) } } as any);
        return { res, cache: sets.at(-1) };
    };
    test('the share card: drawn from the copy, the same picture the processor read gives', async () => {
        await keep(sample());
        const kept = await card();
        expect([kept.res.status, kept.cache]).toEqual([200, { maxAge: 31536000, tags: ['share-card'] }]);
        expect([net.espn, net.process]).toEqual([0, 0]);
        r2.objs.clear();
        // this payload predates the December 2026 Paper Index refit: today's processor answers with today's weights
        net.body = JSON.stringify({ ...sample(), paperIndex: currentPaperIndex(FULL.paperIndex, 'cfb') });
        const asked = await card();
        expect([net.espn, net.process]).toEqual([1, 1]);
        expect(asked.cache).toEqual(kept.cache);
        // `after` aside: the page's shaping sets the last play's to the result (as in the cards the page itself warms), and a
        // completed game's card draws the result, never `after` (python/share_card.py wp)
        const drawn = (c: any) => ({ ...c, plays: c.plays.map((p: any) => ({ ...p, winProbability: p.winProbability.before })) });
        expect(net.cards[0].plays).toHaveLength(20);
        expect(drawn(net.cards[0])).toEqual(drawn(net.cards[1]));
    });

    test('a pinned game’s share card is not drawn from it', async () => {
        await keep(sample());
        const { overrideKey } = await import('../src/utils/sourceOverride');
        kv.rows.set(overrideKey('cfb', ID), { source: 'cbs' });
        await card({ preview: true });
        expect([net.espn, net.process]).toEqual([1, 1]);
    });

    test('leagues that keep no finals, and ids that are not numbers, never reach R2', async () => {
        const { retrieveSettledGame } = await import('../src/resources/python');
        expect(await retrieveSettledGame('nba' as any, ID)).toBeNull();
        expect(await retrieveSettledGame('cfb', '../g1/cfb/1')).toBeNull();
        expect(r2.keys).toEqual([]);
    });
});
