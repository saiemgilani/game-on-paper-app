/**
 * 'queue-purges', 'queue-repacks', 'queue-webhooks' (ACC-2026-0458; resources/jobs.ts, jobHandlers.ts): sending a job or saying it was not taken, how a batch is answered,
 * what each job does, the queues in workerd, and the settings wrangler.jsonc must have before the switch can go on. How the four
 * callers use it is beside their own tests: purgeGame, sourceOverride, billing, basketballPack and recentFinalCopy.
 */
import { readFileSync } from 'node:fs';
import { parse } from 'jsonc-parser';
import { createTestHarness } from 'wrangler';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { memEnv, memKV } from './helpers/memKV';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv, cache: {}, WorkerEntrypoint: class {}, DurableObject: class {} }));
vi.mock('@astrojs/cloudflare/handler', () => ({ handle: async () => new Response('page') }));
const build = vi.hoisted(() => ({ football: vi.fn(), basketball: vi.fn(), event: vi.fn() }));
vi.mock('../src/resources/python', async (orig) => ({ ...(await orig<typeof import('../src/resources/python')>()), buildSettledPack: build.football }));
vi.mock('../src/resources/basketballPack', async (orig) => ({ ...(await orig<typeof import('../src/resources/basketballPack')>()), buildBasketballPack: build.basketball }));
vi.mock('../src/pages/billing/webhook', () => ({ applyEvent: build.event }));
import { askRepack, DEAD_QUEUE, enqueue, jobsOn, MAX_DELAY_S, QUEUES, REPORT_AT, runJobs, type JobHandlers, type JobKind, type Outcome } from '../src/resources/jobs';
import worker from '../src/worker';
import { jobHandlers } from '../src/resources/jobHandlers';
import { FLAGS } from '../src/utils/features';
import { PURGE_BATCH_LIMIT } from '../scripts/lib/football-delivery.mjs';
import { queues } from './helpers/queues';

/** the switches as they ship: queues.off() below turns every one off */
const SHIPPED = { ...FLAGS } as Record<string, string>;

const KINDS = Object.keys(QUEUES) as JobKind[];
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); Object.values(build).forEach((f) => f.mockReset()); });
afterEach(() => { queues.off(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('handing a job over', () => {
    const job = { league: 'nba', id: '1' } as const;
    test('off, or on with that queue not declared: not taken, and nothing is sent', async () => {
        const sent = queues.on('repack');
        queues.flag('repack', 'off');
        expect(await enqueue('repack', job)).toBe(false);
        queues.flag('repack', 'on'); queues.flag('purge', 'on');
        expect(await enqueue('purge', { tags: ['a'] })).toBe(false);
        expect([jobsOn('purge'), jobsOn('repack')]).toEqual([false, true]);
        expect(sent).toEqual([]);
        expect(await enqueue('repack', job, 90)).toBe(true);
        expect(sent).toEqual([{ body: job, delay: 90 }]);
    });
    test('a delay is whole seconds within what Queues allows', async () => {
        const sent = queues.on('repack');
        for (const s of [-5, 1.2, 40 * 3600]) await enqueue('repack', job, s);
        expect(sent.map((s) => s.delay)).toEqual([0, 2, MAX_DELAY_S]);
    });
    test('a send that fails or hangs is not taken, so the caller does the work', async () => {
        queues.on('repack');
        memEnv.REPACK_QUEUE = { send: async () => { throw new Error('Too Many Requests'); } };
        expect(await enqueue('repack', job)).toBe(false);
        vi.useFakeTimers();
        memEnv.REPACK_QUEUE = { send: () => new Promise(() => {}) };
        const slow = enqueue('repack', job);
        await vi.advanceTimersByTimeAsync(2000);
        expect(await slow).toBe(false);
    });
});

/** runs one batch whose messages come to `outcomes`; what each message was told, and what was reported */
async function answers(kind: JobKind, outcomes: Outcome[] | Error, attempts: number[]) {
    const told: unknown[] = [], reports: string[] = [];
    const messages = attempts.map((n, i) => ({ body: i, attempts: n, ack: () => { told[i] = 'ack'; }, retry: (o: any) => { told[i] = o.delaySeconds; } }));
    const handler = async () => { if (outcomes instanceof Error) throw outcomes; return outcomes; };
    await runJobs({ queue: QUEUES[kind].queue, messages } as unknown as MessageBatch, { repack: handler, purge: handler, webhook: handler } as JobHandlers, async (m) => { reports.push(m); });
    return { told, reports };
}

describe('asking for a repack', () => {
    const job = { league: 'cfb', id: '7' } as const;
    test('a missing or synchronously broken deduplication store never loses a rebuild', async () => {
        const sent = queues.on('repack');
        const previous = memEnv.ESPN_API_CACHE;
        try {
            delete memEnv.ESPN_API_CACHE;
            expect(await askRepack(job, 60)).toBe(true);
            const down = () => { throw new Error('cache details'); };
            memEnv.ESPN_API_CACHE = { get: down, put: down };
            expect(await askRepack(job, 60)).toBe(true);
            const put = vi.fn();
            memEnv.ESPN_API_CACHE = { get: async () => 'broken', put };
            expect(await askRepack(job, NaN)).toBe(true);
            expect(put).not.toHaveBeenCalled();
            expect(await askRepack(job, 60, Infinity)).toBe(false);
            expect(sent).toHaveLength(3);
        } finally { memEnv.ESPN_API_CACHE = previous; }
    });

    test('once for a game while the mark lasts, and again when a send was refused', async () => {
        const kv = memKV();
        memEnv.ESPN_API_CACHE = kv;
        try {
            queues.on('repack', undefined, false);
            expect(await askRepack(job, 3600)).toBe(false); // not taken, so not marked
            const sent = queues.on('repack');
            expect([await askRepack(job, 3600, 60), await askRepack(job, 3600), await askRepack({ ...job, id: '8' }, 3600)]).toEqual([true, true, true]);
            expect(sent.map((s) => [s.body.id, s.delay])).toEqual([['7', 60], ['8', 0]]);
            vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3601_000 });
            await askRepack(job, 3600);
            expect(sent).toHaveLength(3);
            kv.get = async () => { throw new Error('KV down'); }; kv.put = kv.get;
            expect(await askRepack(job, 3600)).toBe(true); // sent, unmarked
            queues.flag('repack', 'off');
            expect(await askRepack(job, 3600)).toBe(false);
        } finally { delete memEnv.ESPN_API_CACHE; }
    });
});

describe('answering a batch', () => {
    test('a non-finite wait uses normal backoff without affecting other acknowledgements', async () => {
        const invalid = { wait: NaN, why: 'bad delay' };
        expect(await answers('purge', ['done', invalid, 'done'], [1, 2, 1])).toEqual({ told: ['ack', 30, 'ack'], reports: [] });
    });

    test('each message is answered by itself', async () => {
        expect(await answers('purge', ['done', { error: 'limited' }, { wait: 99.5, why: 'w' }, 'done'], [1, 1, 1, 1])).toEqual({ told: ['ack', 15, 100, 'ack'], reports: [] });
        expect((await answers('repack', [{ wait: 50 * 3600, why: 'w' }], [1])).told).toEqual([MAX_DELAY_S]);
    });
    test('waits double up to a cap, and together they last as long as the comments say', async () => {
        const hours: Record<JobKind, number> = { repack: 0, purge: 0, webhook: 0 };
        for (const kind of KINDS) for (let n = 1; n <= QUEUES[kind].consumer.max_retries; n++) {
            const [s] = (await answers(kind, [{ error: 'x' }], [n])).told as number[];
            expect(s).toBeLessThanOrEqual(QUEUES[kind].cap);
            hours[kind] += s / 3600;
        }
        expect(hours.webhook).toBeCloseTo(72, 0); // Stripe's own three days, inside the four a message is kept
        expect(hours.purge * 60).toBeCloseTo(83, 0);
        expect(hours.repack).toBeLessThan(24);
    });
    test('a handler that throws fails the whole batch, and none of it is lost', async () => {
        expect((await answers('webhook', new Error('boom'), [1, 2])).told).toEqual([60, 120]);
    });
    const deployment = '2ae64cabf2c3b3b857909588f0435bae3c48d2fa-52203450048';
    test.each([undefined, 'sensitive', deployment])('purge summaries redact tags and invalid consumer builds (%#)', async version => {
        const previous = memEnv.APP_VERSION;
        memEnv.APP_VERSION = version;
        const info = vi.spyOn(console, 'info').mockImplementation(() => {});
        try {
            expect(PURGE_BATCH_LIMIT).toBe(QUEUES.purge.consumer.max_batch_size);
            const messages = [1, 2, 3, QUEUES.purge.consumer.max_retries + 1].map(attempts => ({
                body: { tags: ['sensitive'] }, timestamp: new Date(0), attempts, retry: vi.fn(), ack: vi.fn(),
            }));
            const start = Math.floor(Date.now() / 1000);
            const purge = async (): Promise<Outcome[]> => ['done', 'done', { error: 'limited' }, { error: 'failed' }];
            await runJobs({ queue: QUEUES.purge.queue, messages } as unknown as MessageBatch, { purge, webhook: vi.fn(), repack: vi.fn() }, async () => {});
            expect(info).toHaveBeenCalledWith('purge-batch', {
                observedAtMs: expect.any(Number),
                consumerBuild: version === deployment ? deployment : null, acknowledged: 2, recovered: 1, exhausted: 1, retrying: 1, oldestSeconds: expect.any(Number),
            });
            expect(info.mock.calls[0][1].oldestSeconds).toBeGreaterThanOrEqual(start);
            expect(JSON.stringify(info.mock.calls)).not.toContain('sensitive');
        } finally {
            info.mockRestore();
            if (previous === undefined) delete memEnv.APP_VERSION;
            else memEnv.APP_VERSION = previous;
        }
    });

    test('the fifth failure and the last are reported, once for a batch that failed the same way', async () => {
        const last = QUEUES.webhook.consumer.max_retries + 1;
        for (const n of [1, REPORT_AT - 1, REPORT_AT + 1, last - 1]) expect((await answers('webhook', [{ error: 'x' }], [n])).reports).toEqual([]);
        expect((await answers('webhook', [{ error: 'x' }], [REPORT_AT])).reports).toEqual(['webhook job failed on try 5 and is still being tried: x']);
        expect((await answers('webhook', [{ error: 'x' }], [last])).reports).toEqual([`webhook job given up after ${last} tries, kept in ${DEAD_QUEUE}: x`]);
        expect((await answers('purge', [{ error: 'x' }, { error: 'x' }, { error: 'y' }], [5, 5, 5])).reports).toHaveLength(2);
    });
    test('a job still waiting on its last try says where it ended', async () => {
        const last = QUEUES.repack.consumer.max_retries + 1;
        expect((await answers('repack', [{ wait: 60, why: 'cfb game 7: not settled yet' }], [last - 1])).reports).toEqual([]);
        expect(await answers('repack', [{ wait: 60, why: 'cfb game 7: not settled yet' }], [last])).toEqual({ told: [60], reports: [`repack job given up after ${last} tries, kept in ${DEAD_QUEUE}: cfb game 7: not settled yet`] });
    });
    test('a queue no job reads is an error, not a silent ack', async () => {
        await expect(runJobs({ queue: 'other', messages: [] } as unknown as MessageBatch, {} as JobHandlers, async () => {})).rejects.toThrow('other');
    });
});

describe('what each job does', () => {
    const calls: string[][] = [];
    let answer: { success: boolean; errors?: unknown[] };
    const { repack, purge, webhook } = jobHandlers(async ({ tags }) => { calls.push(tags); return answer; });
    beforeEach(() => { calls.length = 0; answer = { success: true }; });

    test('a repack builds the copy, then clears that game\'s pages', async () => {
        build.football.mockResolvedValue({ state: 'built' }); build.basketball.mockResolvedValue({ state: 'built' });
        expect(await repack([{ league: 'nfl', id: '7' }, { league: 'nba', id: '8', seen: 123 }])).toEqual(['done', 'done']);
        expect(build.football).toHaveBeenCalledWith('nfl', '7');
        expect(build.basketball).toHaveBeenCalledWith('nba', '8', true, false, 123);
        expect(calls).toEqual([['/nfl/game/7', '/nfl/game/7/card.png', '/nfl/game/7/spans.json'], ['/nba/game/8', '/nba/game/8/card.png']].map((l) => l.map((p) => `astro-path:${p}`)));
    });
    test('...through the purge queue when there is one, and a purge that fails does not build it again', async () => {
        build.football.mockResolvedValue({ state: 'built' });
        const sent = queues.on('purge');
        await repack([{ league: 'cfb', id: '7' }]);
        expect([sent.length, calls.length]).toEqual([1, 0]);
        queues.off(); answer = { success: false, errors: [{ code: 1134 }] };
        expect(await repack([{ league: 'cfb', id: '7' }])).toEqual(['done']);
    });
    test('a game that has not settled waits, and a copy already there costs nothing more', async () => {
        const [o] = await repack([{ league: 'cfb', id: '7', at: Date.now() + 3600_000 }]);
        expect((o as { wait: number }).wait).toBeCloseTo(3600, 0);
        expect(build.football).not.toHaveBeenCalled();
        build.football.mockResolvedValue({ state: 'fresh' });
        expect(await repack([{ league: 'cfb', id: '7', at: Date.now() - 1 }])).toEqual(['done']);
        expect(calls).toEqual([]);
    });
    test('a failed build is tried again; a game ESPN does not call final is not', async () => {
        build.football.mockResolvedValueOnce({ state: 'failed', error: 'busy' }).mockResolvedValueOnce({ state: 'failed', error: 'not a settled final (ESPN: not completed, or under two days)' });
        expect(await repack([{ league: 'cfb', id: '7' }, { league: 'cfb', id: '8' }])).toEqual([{ error: 'cfb game 7: busy' }, 'done']);
    });
    test("an NFL final still waiting for the NFL's air yards is asked again in four hours, past the next night's file, not counted as failed", async () => {
        build.football.mockResolvedValueOnce({ state: 'failed', error: "waiting for the NFL's air yards" });
        expect(await repack([{ league: 'nfl', id: '7' }])).toEqual([{ wait: 4 * 3600, why: "nfl game 7: waiting for the NFL's air yards" }]);
        // every try spent on it, after two days to settle, still ends inside the four days a message is kept
        expect(48 + 4 * QUEUES.repack.consumer.max_retries).toBeLessThan(96);
        expect(4 * (QUEUES.repack.consumer.max_retries - 2)).toBeGreaterThanOrEqual(24);
        expect(calls).toEqual([]);
        expect(readFileSync(new URL('../src/resources/python.ts', import.meta.url), 'utf8')).toContain("error: \"waiting for the NFL's air yards\"");
    });
    test("a basketball rebuild whose rows can't replace the kept copy is dropped, not tried again", async () => {
        build.basketball.mockResolvedValueOnce({ state: 'failed', error: "the Data API's rows no longer pass the gate; the kept copy stays" });
        expect(await repack([{ league: 'nba', id: '7' }])).toEqual(['done']);
        expect(readFileSync(new URL('../src/resources/basketballPack.ts', import.meta.url), 'utf8')).toContain('new Error("the Data API\'s rows no longer pass the gate');
    });
    test('both builders still open that answer with the words looked for here', () => {
        for (const f of ['python', 'basketballPack']) expect(readFileSync(new URL(`../src/resources/${f}.ts`, import.meta.url), 'utf8')).toContain("'not a settled final (");
    });
    test('invalid queue entries cannot reach builders or repeat adjacent successful games', async () => {
        build.football.mockRejectedValueOnce(new Error('upstream details')).mockResolvedValue({ state: 'built' });
        const game = { league: 'cfb', id: '400869270' } as const;
        const invalid = [null, { ...game, league: 'constructor' }, { ...game, id: '1/2' },
            { ...game, at: Infinity }, { ...game, seen: -1 }, { ...game, id: 1 }];
        const result = await repack([...invalid, game, { league: 'nfl', id: '401872922' }] as Parameters<typeof repack>[0]);
        expect(result).toEqual([...invalid.map(() => ({ error: 'invalid rebuild request' })),
            { error: 'cfb game 400869270: rebuild interrupted' }, 'done']);
        expect(build.football).toHaveBeenCalledTimes(2);
        expect(build.basketball).not.toHaveBeenCalled();
        expect(calls).toHaveLength(1);
        expect(calls[0]).toContain('astro-path:/nfl/game/401872922');
    });

    test('bad tag lists fail independently and never send a partial purge', async () => {
        const invalid = [null, {}, { tags: [] }, { tags: ['valid', ''] }, { tags: [1] }, { tags: ['invalid tag'] }];
        expect(await purge([...invalid, { tags: ['shared', 'shared'] }] as Parameters<typeof purge>[0]))
            .toEqual([...invalid.map(() => ({ error: 'invalid purge request' })), 'done']);
        expect(calls).toEqual([['shared']]);
    });

    test('purges are merged into one call, and only the messages it failed are tried again', async () => {
        expect(await purge([{ tags: ['a', 'b'] }, { tags: ['b', 'c'] }])).toEqual(['done', 'done']);
        expect(calls).toEqual([['a', 'b', 'c']]);
        calls.length = 0;
        let n = 0;
        const { purge: second } = jobHandlers(async ({ tags }) => { calls.push(tags); return n++ ? { success: false, errors: [{ code: 1134 }] } : { success: true }; });
        const many = (from: number) => ({ tags: Array.from({ length: 100 }, (_, i) => `t${from + i}`) });
        const [first, ...rest] = await second([many(0), many(100), many(200)]);
        expect(first).toBe('done');
        for (const o of rest) expect((o as { error: string }).error).toContain('1134');
        expect(calls).toHaveLength(2); // once the limit is reached the rest is not asked
    });
    test('a Stripe event is applied, and one that throws is tried again with its name', async () => {
        build.event.mockResolvedValueOnce('ok').mockRejectedValueOnce(new Error('stripe GET subscriptions/sub_1 500'));
        expect(await webhook([{ id: 'evt_1', type: 'invoice.paid' }, { id: 'evt_2', type: 'invoice.paid' }])).toEqual(['done', { error: 'invoice.paid evt_2: stripe GET subscriptions/sub_1 500' }]);
    });
});

/** wrangler.jsonc's `queues` with everything on */
const declared = {
    producers: KINDS.map((k) => ({ binding: QUEUES[k].binding, queue: QUEUES[k].queue })),
    consumers: KINDS.map((k) => ({ queue: QUEUES[k].queue, ...QUEUES[k].consumer })),
};

describe('the queues, in workerd', () => {
    // no waiting for company and no second try, so a test takes a moment; the rest is what is declared
    const consumers = [...declared.consumers.map((c) => ({ ...c, max_batch_timeout: 1, max_retries: 0 })), { queue: DEAD_QUEUE, max_batch_timeout: 0 }];
    const server = createTestHarness({ workers: [{ config: {
        name: 'jobs', main: 'test/workers/jobs.ts', compatibility_date: '2026-05-24', compatibility_flags: ['nodejs_compat'], queues: { ...declared, consumers },
    } }] });
    beforeAll(async () => { await server.listen(); });
    afterAll(() => server.close());
    const send = async (kind: JobKind, body: unknown) => (await server.getWorker('jobs').fetch(`http://site.test/${kind}`, { method: 'POST', body: JSON.stringify(body) })).json();
    const seen = async () => (await server.getWorker('jobs').fetch('http://site.test/ran')).json() as Promise<{ ran: { kind: string; bodies: any[] }[]; reports: string[] }>;

    test('each kind reaches its own job, and a purge that fails for good is the only one in the dead-letter queue', async () => {
        expect(await Promise.all([send('repack', { id: '1' }), send('webhook', { id: 'evt' }), send('purge', { tags: ['good'] }), send('purge', { tags: ['bad'] })])).toEqual([true, true, true, true]);
        await vi.waitFor(async () => expect((await seen()).ran.map((r) => r.kind)).toContain('dead'), { timeout: 15_000, interval: 200 });
        const { ran } = await seen();
        const of = (kind: string) => ran.filter((r) => r.kind === kind).flatMap((r) => r.bodies);
        expect([of('repack'), of('webhook'), of('dead')]).toEqual([[{ id: '1' }], [{ id: 'evt' }], [{ tags: ['bad'] }]]);
        expect(of('purge')).toHaveLength(2);
    }, 30_000);
});

describe('wrangler.jsonc', () => {
    const file = new URL('../wrangler.jsonc', import.meta.url);
    const config = parse(readFileSync(file, 'utf8'));
    test('declares the queue of every switch that is on, and each it declares has the settings the code counts on', () => {
        const { producers = [], consumers = [] } = config.queues ?? {};
        // a flag that is on has a queue to send to
        for (const { flag, binding } of Object.values(QUEUES)) if (SHIPPED[flag] === 'on') expect(producers.map((p: any) => p.binding)).toContain(binding);
        // a queue is sent to and read, or neither
        expect(consumers.map((c: any) => c.queue).sort()).toEqual(producers.map((p: any) => p.queue).sort());
        for (const p of producers) expect(declared.producers).toContainEqual(p);
        for (const c of consumers) expect(declared.consumers).toContainEqual(c);
    });
    test('the build carries the queues once they are declared', async () => {
        const { CloudflareConfigSchema, convertToWranglerConfig } = await import('@cloudflare/config');
        vi.resetModules();
        vi.doMock('node:fs', async (orig) => {
            const real = await orig<typeof import('node:fs')>();
            return { ...real, readFileSync: (...a: Parameters<typeof real.readFileSync>) => (String(a[0]).endsWith('wrangler.jsonc') ? JSON.stringify({ ...config, queues: declared }) : real.readFileSync(...a)) };
        });
        try {
            const { default: built } = await import('../cloudflare.config');
            expect(convertToWranglerConfig(CloudflareConfigSchema.parse(built)).queues).toEqual(declared);
        } finally { vi.doUnmock('node:fs'); vi.resetModules(); }
    });
});

test('src/worker.ts runs a batch through Site\'s purge, and reports a job that keeps failing', async () => {
    const purged: string[][] = [], told: unknown[] = [], ingest = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', ingest);
    const ctx = { exports: { Site: { purge: async (tags: string[]) => { purged.push(tags); return { success: false, errors: [{ code: 1134 }] }; } } }, waitUntil: () => {}, passThroughOnException: () => {} };
    const batch = { queue: 'gop-purge', messages: [{ body: { tags: ['season'] }, attempts: REPORT_AT, ack: () => told.push('ack'), retry: () => told.push('retry') }] };
    try { await (worker as any).queue(batch, { PYTHON_HTTP_URL: 'http://127.0.0.1:9', GOP_INGEST_KEY: 'k' }, ctx); } finally { vi.unstubAllGlobals(); }
    expect([purged, told]).toEqual([[['season']], ['retry']]);
    expect(String(ingest.mock.calls[0][1].body)).toContain('purge job failed on try 5');
});
