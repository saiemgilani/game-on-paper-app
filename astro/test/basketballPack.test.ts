/**
 * 'bball-packs' (ACC-2026-0458): a settled basketball final's copy in R2 (resources/basketballPack.ts), on real captures of
 * all four leagues: the page drawn from a copy is the page drawn from the reads, a copy is held and rebuilt by its age and
 * what it was read from, the builder never puts a worse copy over a good one, and with the flag off nothing here runs.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { BasketballLeague } from '../src/utils/league';

interface Kept { body: ArrayBuffer; customMetadata: Record<string, string>; uploaded: Date }
const r2 = vi.hoisted(() => ({ objects: new Map<string, any>(), gets: 0, puts: 0, bound: true, down: false }));
vi.mock('cloudflare:workers', async (orig) => {
    const real = await orig<typeof import('cloudflare:workers')>();
    const PRO_BUCKET = {
        head: async (k: string) => { if (r2.down) throw new Error('r2 down'); const o = r2.objects.get(k); return o ? { ...o, size: o.body.byteLength } : null; },
        get: async (k: string) => { r2.gets++; if (r2.down) throw new Error('r2 down'); const o = r2.objects.get(k); return o ? { ...o, body: new Blob([o.body]).stream() } : null; },
        put: async (k: string, body: ArrayBuffer, o: any) => {
            const there = r2.objects.get(k);
            if (o.onlyIf.etagMatches ? there?.etag !== o.onlyIf.etagMatches : there) return null;
            r2.objects.set(k, { body, customMetadata: o.customMetadata, uploaded: new Date(), etag: `e${++r2.puts}` });
            return {};
        },
    };
    return { ...real, env: new Proxy(real.env, { get: (t, k) => (k === 'PRO_BUCKET' ? (r2.bound ? PRO_BUCKET : undefined) : (t as any)[k]) }) };
});
const sched = vi.fn(), rows = vi.fn(), proc = vi.fn(), excitement = vi.fn(), espn = vi.fn();
let columns = 'as read today';
vi.mock('../src/resources/nbaGames', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaGames')>()),
    gameColumns: () => columns,
    retrieveNbaSchedule: (...a: unknown[]) => sched(...a), retrieveNbaGameRows: (...a: unknown[]) => rows(...a),
    retrieveNbaProcessedGame: (...a: unknown[]) => proc(...a), retrieveGameExcitement: (...a: unknown[]) => excitement(...a),
}));
vi.mock('../src/resources/espn', async (orig) => ({ ...(await orig<typeof import('../src/resources/espn')>()), retrieveGamePageGuarded: (...a: unknown[]) => espn(...a) }));
vi.mock('../src/resources/python', async (orig) => ({ ...(await orig<typeof import('../src/resources/python')>()), retrieveGameSources: async () => null }));
/** when every table last ingested; undefined = /v1/meta did not answer */
let stamp: string | undefined = 'monday';
const stamped = vi.fn(async (_schema: string, _table: string) => stamp);
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), ingestStamp: (s: string, t: string) => stamped(s, t) }));

const read = (lg: string, name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${lg}/${name}.json`, import.meta.url)).toString());
const ID = '401766458';
const api = () => read('nba', `game_${ID}_api`);
const processed = () => read('nba', `game_${ID}_processor`);
const EX = read('nba', 'game_excitement')[`nba/${ID}`];
const YEAR = 52 * 7 * 86400, WEEK = 7 * 86400;

const pack = () => import('../src/resources/basketballPack');
const key = async (id = ID, lg: BasketballLeague = 'nba') => (await pack()).basketballPackKey(lg, id);
const kept = async (id = ID, lg: BasketballLeague = 'nba') => r2.objects.get(await key(id, lg)) as Kept;
const content = (o: Kept) => JSON.parse(gunzipSync(Buffer.from(o.body)).toString());
const aged = async (days: number) => { (await kept()).uploaded = new Date(Date.now() - days * 86400_000); };
const open = async (withGei = false, id = ID, lg: BasketballLeague = 'nba') => { const m = await pack(); return m.retrieveKeptFinal(id, lg, m.basketballStamp(lg), withGei); };

beforeEach(() => {
    r2.objects.clear(); Object.assign(r2, { gets: 0, bound: true, down: false }); columns = 'as read today'; stamp = 'monday';
    [sched, rows, proc, excitement, espn].forEach((f) => f.mockReset()); stamped.mockClear();
    sched.mockImplementation(async () => api().schedule[0]); rows.mockImplementation(async () => api()); excitement.mockResolvedValue(EX);
    proc.mockRejectedValue(new Error('the processor was asked')); espn.mockRejectedValue(new Error('ESPN was asked'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a page drawn from a copy is the page drawn from the reads', () => {
    test.each<[BasketballLeague, string]>([['nba', ID], ['wnba', '401736289'], ['wnba', '250603003'], ['mbb', '401820775'], ['wbb', '401805076'], ['wbb', '273130043']])('%s %s', async (lg, id) => {
        const { buildBasketballPack } = await pack();
        const { fromDataApi, fromProcessor, sanityGate } = await import('../src/resources/nbaGame');
        const [tables, payload] = [read(lg, `game_${id}_api`), read(lg, `game_${id}_processor`)];
        expect(sanityGate(tables, lg)).toBeNull();
        rows.mockResolvedValue(tables); excitement.mockResolvedValue([]);
        expect(await buildBasketballPack(lg, id)).toMatchObject({ state: 'built' });
        expect((await kept(id, lg)).customMetadata.kind).toBe('data_api');
        expect((await open(false, id, lg))!.game).toEqual(fromDataApi(read(lg, `game_${id}_api`), lg));
        // and a final the Data API does not have, from the processor's payload
        r2.objects.clear();
        rows.mockResolvedValue({ ...tables, schedule: [] }); proc.mockResolvedValue(payload);
        expect(await buildBasketballPack(lg, id)).toMatchObject({ state: 'built' });
        expect((await kept(id, lg)).customMetadata.kind).toBe('processor');
        expect((await open(false, id, lg))!.game).toEqual(fromProcessor(read(lg, `game_${id}_processor`), lg));
    });
    test("the GEI is drawn only where 'bball-gei' is on, though every copy holds its row", async () => {
        await (await pack()).buildBasketballPack('nba', ID);
        expect((await open(false))!.game).not.toHaveProperty('excitement');
        expect((await open(true))!.game).toMatchObject({ excitement: { gei: EX[0].gei, completed: true } });
    });
});

describe('how long a page drawn from a copy is held, and when the copy is due again', () => {
    const [HOUR, DAY] = [3600, 86400];
    test('a Data API copy: a year while its tables stand, until it is a week old once they have ingested, then rebuilt', async () => {
        await (await pack()).buildBasketballPack('nba', ID);
        await aged(300); expect(await open()).toMatchObject({ hold: YEAR, due: false });
        stamp = 'tuesday';
        expect(await open()).toMatchObject({ hold: HOUR, due: true });
        await aged(2); const k = await open();
        expect(k!.due).toBe(false); expect(k!.hold).toBeGreaterThan(5 * DAY - 60); expect(k!.hold).toBeLessThanOrEqual(5 * DAY);
        await aged(6.99); expect(await open()).toMatchObject({ hold: HOUR, due: false }); // never held for minutes
        // /v1/meta not answering is not news of an ingest: an hour, and nothing is rebuilt with no stamp to mark it
        stamp = undefined; await aged(300); expect(await open()).toMatchObject({ hold: HOUR, due: false });
    });
    test('a /v1/meta that hangs does not hold the page', async () => {
        const m = await pack(); await m.buildBasketballPack('nba', ID);
        expect(await m.retrieveKeptFinal(ID, 'nba', new Promise(() => {}), false)).toMatchObject({ hold: HOUR, due: false });
    }, 4000);
    test('no row to draw the GEI from: an hour with the flag on, asked for again after a week', async () => {
        excitement.mockResolvedValue([]);
        await (await pack()).buildBasketballPack('nba', ID);
        expect(await open(true)).toMatchObject({ hold: HOUR, due: false });
        await aged(8); expect(await open(true)).toMatchObject({ hold: HOUR, due: true });
        expect(await open(false)).toMatchObject({ hold: YEAR, due: false });
    });
    test('a processor copy: a day; due once the tables have ingested since, a day on, or another processor runs', async () => {
        rows.mockResolvedValue({ ...api(), schedule: [] }); proc.mockResolvedValue(processed());
        await (await pack()).buildBasketballPack('nba', ID);
        await aged(300); expect(await open()).toMatchObject({ hold: DAY, due: false });
        stamp = 'tuesday'; expect(await open()).toMatchObject({ hold: HOUR, due: true });
        await aged(0.5); expect(await open()).toMatchObject({ hold: DAY, due: false });
        stamp = 'monday'; (await kept()).customMetadata.processor = 'older';
        expect(await open()).toMatchObject({ hold: HOUR, due: true });
    });
    test('a copy the page cannot draw from is as no copy: other columns, broken bytes, rows that fail the gate, R2 down, no bucket', async () => {
        const { buildBasketballPack, keepFinal } = await pack();
        expect(await open()).toBeNull();
        await buildBasketballPack('nba', ID);
        columns = 'one more column'; vi.resetModules();
        expect(await open()).toBeNull();
        columns = 'as read today'; vi.resetModules();
        expect(await open()).not.toBeNull();
        const good = await kept(), body = good.body;
        good.body = new Uint8Array([1, 2, 3]).buffer; expect(await open()).toBeNull();
        good.body = body; r2.down = true; expect(await open()).toBeNull();
        r2.down = false; r2.bound = false; expect(await open()).toBeNull();
        r2.bound = true;
        await keepFinal('nba', ID, { kind: 'data_api', rows: { ...api(), pbp: [] }, excitement: [] }, 'monday', Date.now());
        expect(await open()).toBeNull();
    });
});

describe('buildBasketballPack', () => {
    const build = async (...a: [boolean?, boolean?]) => (await pack()).buildBasketballPack('nba', ID, ...a);
    test('missing, built, fresh; an ingest makes it stale; force and other columns build it again', async () => {
        const { processorVersion } = await import('../src/resources/python');
        expect(await build(false, true)).toMatchObject({ state: 'missing' });
        expect(r2.objects.size).toBe(0); expect(rows).not.toHaveBeenCalled(); // a dry run reads the state alone
        expect(await build()).toMatchObject({ state: 'built', processor: processorVersion('nba') });
        expect(content(await kept())).toMatchObject({ kind: 'data_api', excitement: EX });
        // read past KV: the copy in R2 is the one that is kept
        expect(rows).toHaveBeenLastCalledWith(ID, 'nba', false); expect(excitement).toHaveBeenLastCalledWith(ID, 'nba', false);
        expect(await build()).toMatchObject({ state: 'fresh' }); expect(rows).toHaveBeenCalledTimes(1);
        expect(await build(true)).toMatchObject({ state: 'built' });
        stamp = 'tuesday';
        expect(await build(false, true)).toMatchObject({ state: 'stale' });
        expect(await build()).toMatchObject({ state: 'built' }); expect((await kept()).customMetadata.stamp).toContain('tuesday');
        columns = 'one more column'; vi.resetModules();
        expect(await build(false, true)).toMatchObject({ state: 'stale' });
    });
    test('every table the page reads is in the stamp', async () => {
        await build();
        expect(stamped.mock.calls.map(([s, t]) => `${s}.${t}`).sort()).toEqual(['game_excitement', 'game_player_rates', 'game_team_rates', 'pbp', 'play_wp', 'player_box', 'schedule', 'team_box'].map((t) => `nba.${t}`));
    });
    test('refused: no stamp, a failed read (never the processor in its place), a game under two days old or not over', async () => {
        stamp = undefined; expect(await build()).toMatchObject({ state: 'failed', error: expect.stringContaining('no ingest stamp') });
        stamp = 'monday';
        rows.mockRejectedValueOnce(new Error('503')); expect(await build()).toMatchObject({ state: 'failed', error: '503' });
        excitement.mockResolvedValueOnce(null); expect(await build()).toMatchObject({ state: 'failed', error: expect.stringContaining('game_excitement') });
        const today = api(); today.schedule[0].date = new Date(Date.now() - 86400_000).toISOString();
        rows.mockResolvedValueOnce(today); expect(await build()).toMatchObject({ state: 'failed', error: expect.stringContaining('not a settled final') });
        expect(proc).not.toHaveBeenCalled();
        const live = processed(); live.status.completed = false;
        rows.mockResolvedValueOnce({ ...api(), schedule: [] }); proc.mockResolvedValueOnce(live);
        expect(await build()).toMatchObject({ state: 'failed', error: expect.stringContaining('not a settled final') });
        expect(r2.objects.size).toBe(0);
        r2.bound = false; expect(await build()).toMatchObject({ state: 'failed', error: 'no PRO_BUCKET binding' });
    });
    test("rows that stop passing the gate never put the processor's copy over a good one", async () => {
        await build(); const before = content(await kept());
        rows.mockResolvedValue({ ...api(), pbp: [] }); proc.mockResolvedValue(processed());
        expect(await build(true)).toMatchObject({ state: 'failed', error: expect.stringContaining('the kept copy stays') });
        expect(content(await kept())).toEqual(before);
        r2.objects.clear(); // with nothing kept, the processor's payload is what the page would draw
        expect(await build()).toMatchObject({ state: 'built' }); expect((await kept()).customMetadata.kind).toBe('processor');
    });
    test('a copy written while this one was being read stays, whichever lands last', async () => {
        const { keepFinal } = await pack();
        const newer = { kind: 'data_api' as const, rows: api(), excitement: [] };
        rows.mockImplementationOnce(async () => { await new Promise((r) => setTimeout(r, 5)); await keepFinal('nba', ID, newer, 'newer', Date.now()); return api(); });
        expect(await build()).toMatchObject({ state: 'fresh' });
        expect((await kept()).customMetadata.stamp).toBe('newer');
        // and one that lands between the look and the write
        await aged(1); const real = r2.objects.get.bind(r2.objects); let looks = 0;
        vi.spyOn(r2.objects, 'get').mockImplementation((k) => { const o = real(k); if (++looks === 2) r2.objects.set(k, { ...o, etag: 'landed' }); return o; });
        expect(await build(true)).toMatchObject({ state: 'fresh' });
        vi.mocked(r2.objects.get).mockRestore(); expect((await kept()).customMetadata.stamp).toBe('newer');
    });
    test('a request that has run a minute starts no more builds and names what is left', async () => {
        const { POST } = await import('../src/pages/admin/api/packs');
        const t = Date.now(); let at = t; vi.spyOn(Date, 'now').mockImplementation(() => at);
        rows.mockImplementation(async () => { at += 61_000; return api(); });
        const r = await (await POST({ locals: {}, request: new Request('https://gameonpaper.com/admin/api/packs', { method: 'POST', body: JSON.stringify({ league: 'nba', ids: [ID, '401766459', '401766460'] }), headers: { 'content-type': 'application/json' } }) } as any)).json() as any;
        expect(r.results.map((x: any) => [x.id, x.state])).toEqual([[ID, 'built'], ['401766459', 'failed'], ['401766460', 'failed']]);
        expect(r.results[1].error).toContain('not started'); expect(rows).toHaveBeenCalledTimes(1);
    });
    test('POST /admin/api/packs builds the four leagues here, whatever football generation is running', async () => {
        const { POST } = await import('../src/pages/admin/api/packs');
        const { processorVersion } = await import('../src/resources/python');
        const post = async (body: unknown) => (await POST({ locals: {}, request: new Request('https://gameonpaper.com/admin/api/packs', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) } as any)).json() as any;
        const r = await post({ league: 'nba', ids: [ID] });
        expect(r).toMatchObject({ ok: true, processor: processorVersion('nba'), generation: 'bball', results: [{ id: ID, state: 'built' }] });
        expect(await post({ league: 'nba', ids: [ID], dryRun: true })).toMatchObject({ generation: 'bball', results: [{ state: 'fresh' }] });
        for (const league of ['wnba', 'mbb', 'wbb']) expect(await post({ league, ids: [ID], dryRun: true }), league).toMatchObject({ results: [{ state: 'missing' }] });
    });
});

describe('the game page', () => {
    const visit = async (flags: Record<string, boolean> = { 'bball-packs': true }, search = '', locals: object = {}) => {
        const { prepareNbaGame } = await import('../src/routes/nba/game');
        const work: Promise<unknown>[] = [], cache: any[] = [], headers = new Headers();
        const astro = {
            params: { id: ID }, url: new URL(`https://gameonpaper.com/nba/game/${ID}${search}`), cache: { set: (v: unknown) => cache.push(v) }, response: { headers },
            // the panels beside the game read tables of their own, off here
            locals: { flagOverrides: { 'game-story': false, 'bball-gei': false, 'bball-poe': false, 'bball-game-info': false, ...flags }, cfContext: { waitUntil: (p: Promise<unknown>) => work.push(p) }, ...locals },
        } as any;
        const prep = await prepareNbaGame(astro) as any;
        await Promise.all(work);
        return { prep, cache, headers };
    };
    const espnPage = (over: object = {}) => ({ page: { gameId: Number(ID), gamepackageJSON: { header: { competitions: [{ date: '2025-04-15T23:30Z', status: { type: { name: 'STATUS_FINAL', completed: true } }, competitors: [] }] } } }, regressed: false, ...over });

    test('the first visit reads and keeps; the next one opens from the copy and asks nothing', async () => {
        const first = await visit();
        expect((await kept()).customMetadata).toMatchObject({ kind: 'data_api' }); expect(content(await kept()).excitement).toEqual(EX); // read for the copy, though this viewer's page has no GEI
        [sched, rows, excitement].forEach((f) => f.mockClear());
        const second = await visit();
        for (const f of [sched, rows, excitement, proc, espn]) expect(f).not.toHaveBeenCalled();
        expect(second.prep.game).toEqual(first.prep.game);
        expect(second.cache).toEqual(first.cache); // the same year, the same tags the purges use
        expect(second.cache[0]).toMatchObject({ maxAge: YEAR, tags: ['game-completed', 'nba'] });
    });
    test('off: no stamp, no bucket read, nothing kept', async () => {
        await (await pack()).buildBasketballPack('nba', ID); stamped.mockClear(); rows.mockClear(); const before = await kept();
        const off = await visit({ 'bball-packs': false });
        expect(off.prep.game.source).toBe('data_api'); expect(rows).toHaveBeenCalledTimes(1); expect(rows).toHaveBeenCalledWith(ID, 'nba');
        expect(r2.gets).toBe(0); expect(stamped).not.toHaveBeenCalled(); expect(await kept()).toBe(before);
    });
    test('a week-old copy whose tables have ingested is drawn now and rebuilt behind the page', async () => {
        await visit(); await aged(8); stamp = 'tuesday'; rows.mockClear();
        const r = await visit();
        expect(r.prep.game.source).toBe('data_api'); expect(r.cache[0].maxAge).toBe(3600);
        expect(rows).toHaveBeenCalledTimes(1); expect((await kept()).customMetadata.stamp).toContain('tuesday');
        expect(Date.now() - (await kept()).uploaded.getTime()).toBeLessThan(WEEK * 1000);
    });
    test("with 'queue-repacks' on the page hands the rebuild over, saying which copy it saw; a queue that takes nothing leaves it to the page", async () => {
        const { queues } = await import('./helpers/queues');
        const { env } = await import('cloudflare:workers');
        await visit(); await aged(8); stamp = 'tuesday'; rows.mockClear(); const old = await kept();
        try {
            const sent = queues.on('repack', env as any);
            const r = await visit();
            expect(r.cache[0].maxAge).toBe(3600); expect(rows).not.toHaveBeenCalled(); expect(await kept()).toBe(old);
            expect(sent).toEqual([{ body: { league: 'nba', id: ID, seen: old.uploaded.getTime() }, delay: 0 }]);
            // the queue's own run, twice as Queues may deliver it: one build
            const { jobHandlers } = await import('../src/resources/jobHandlers');
            const purged: string[] = [];
            const { repack } = jobHandlers(async ({ tags }) => { purged.push(...tags); return { success: true }; });
            expect(await repack([sent[0].body, sent[0].body])).toEqual(['done', 'done']);
            expect(rows).toHaveBeenCalledTimes(1); expect((await kept()).customMetadata.stamp).toContain('tuesday');
            expect(purged).toEqual([`astro-path:/nba/game/${ID}`, `astro-path:/nba/game/${ID}/card.png`]);

            await aged(8); stamp = 'wednesday'; rows.mockClear(); vi.spyOn(console, 'error').mockImplementation(() => {});
            queues.on('repack', env as any, false);
            await visit(); expect(rows).toHaveBeenCalledTimes(1);
        } finally { queues.off(); }
    });
    test('visits that overlap rebuild a due copy once', async () => {
        await visit(); await aged(8); stamp = 'tuesday'; rows.mockClear();
        await Promise.all([visit(), visit(), visit()]);
        expect(rows).toHaveBeenCalledTimes(1);
        await aged(8); stamp = 'wednesday'; await visit(); expect(rows).toHaveBeenCalledTimes(2); // and again when next due
    });
    test('a visit that read the old copy, and gets to its rebuild after another has finished one, builds nothing', async () => {
        await visit(); await aged(8); stamp = 'tuesday'; rows.mockClear();
        const get = r2.objects.get.bind(r2.objects), old = { ...(await kept()) };
        await visit(); const built = await kept(); expect(rows).toHaveBeenCalledTimes(1); expect(built.customMetadata.stamp).toContain('tuesday');
        vi.spyOn(r2.objects, 'get').mockImplementationOnce(() => old).mockImplementation(get); // this page read before that rebuild landed
        const late = await visit(); vi.mocked(r2.objects.get).mockRestore();
        expect(late.cache[0].maxAge).toBe(3600); // drawn from the old copy, found due
        expect(rows).toHaveBeenCalledTimes(1); expect(await kept()).toBe(built);
        // newer than the copy that page saw, but from before another ingest: built again
        stamp = 'wednesday'; const m = await pack();
        expect(await m.buildBasketballPack('nba', ID, true, false, old.uploaded.getTime())).toMatchObject({ state: 'built' });
    });
    test("a final the Data API does not have is kept from the processor's payload", async () => {
        sched.mockResolvedValue(null); espn.mockResolvedValue(espnPage()); proc.mockResolvedValue(processed());
        const first = await visit(); expect((await kept()).customMetadata.kind).toBe('processor');
        espn.mockClear(); proc.mockClear(); sched.mockClear();
        const second = await visit();
        for (const f of [sched, espn, proc]) expect(f).not.toHaveBeenCalled();
        expect(second.prep.game).toEqual(first.prep.game); expect(second.cache[0].maxAge).toBe(86400);
    });
    test('not kept: an outage of the Data API, a regressed ESPN page, a game under two days old, no stamp', async () => {
        espn.mockResolvedValue(espnPage()); proc.mockResolvedValue(processed());
        sched.mockRejectedValueOnce(new Error('down')); expect((await visit()).prep.game.source).toBe('processor');
        rows.mockRejectedValueOnce(new Error('down')); expect((await visit()).prep.game.source).toBe('processor');
        sched.mockResolvedValueOnce(null); espn.mockResolvedValueOnce(espnPage({ regressed: true, reason: 'older' })); expect((await visit()).prep.game.source).toBe('processor');
        const fresh = api(); fresh.schedule[0].date = new Date(Date.now() - 86400_000).toISOString();
        rows.mockResolvedValueOnce(fresh); expect((await visit()).prep.game.source).toBe('data_api');
        stamp = undefined; expect((await visit()).prep.game.source).toBe('data_api');
        expect(r2.objects.size).toBe(0);
    });
    test("an admin's ?source= is never answered from a copy, nor kept as one", async () => {
        await visit(); r2.gets = 0; const before = await kept();
        espn.mockResolvedValue(espnPage()); proc.mockResolvedValue(processed());
        await visit({ 'bball-packs': true, 'source-switch': true }, '?source=espn', { adminAuthed: true });
        expect(r2.gets).toBe(0); expect(await kept()).toBe(before);
    });
    test("the CSV export's game opens from the copy where the flag is on for its viewer", async () => {
        const { retrieveBasketballGameAsPage } = await import('../src/routes/basketball/game');
        const on = { flagOverrides: { 'bball-packs': true } } as any;
        const plain = await retrieveBasketballGameAsPage(ID, 'nba'); expect(r2.gets).toBe(0);
        await (await pack()).buildBasketballPack('nba', ID); [sched, rows].forEach((f) => f.mockClear());
        expect(await retrieveBasketballGameAsPage(ID, 'nba', on)).toEqual(plain);
        expect(sched).not.toHaveBeenCalled(); expect(rows).not.toHaveBeenCalled();
        // an export alone renews a due copy too
        await aged(8); stamp = 'tuesday'; const work: Promise<unknown>[] = [];
        await retrieveBasketballGameAsPage(ID, 'nba', { ...on, cfContext: { waitUntil: (p: Promise<unknown>) => work.push(p) } });
        await Promise.all(work); expect(rows).toHaveBeenCalledTimes(1); expect((await kept()).customMetadata.stamp).toContain('tuesday');
    });
});
