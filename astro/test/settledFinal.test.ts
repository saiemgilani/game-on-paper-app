import { beforeEach, describe, expect, test, vi } from 'vitest';

// A settled final's processed payload is kept in R2 (resources/python.ts processPlays): the second
// render of it never reaches the processor, whatever data centre or deploy it lands on.
const processorCalls: string[] = [];
let payload: any = { plays: [{ id: 1, winProbability: {} }], teamInfo: { home: { id: '1' }, away: { id: '2' } }, header: { competitions: [{ status: { type: { completed: true } } }] } };
const bucket = new Map<string, { body: ArrayBuffer; meta: any }>();
const reads: string[] = [];
const failing = new Set<string>();  // keys whose R2 read throws
// distinct, so the stored metadata is seen to name the processor version, not the app's
vi.mock('astro:env/server', async (orig) => {
    const real = await orig<typeof import('astro:env/server')>();
    // cfb has its per-league key (deploy.yml); nfl has none, so its copies fall back to PROCESSOR_VERSION
    const versions: Record<string, string> = { APP_VERSION: 'app-test', PROCESSOR_VERSION: 'processor-test', PROCESSOR_VERSION_CFB: 'cfb-test' };
    return { ...real, getSecret: (k: string) => versions[k] ?? real.getSecret(k) };
});

vi.mock('../src/utils/telemetry', async (orig) => ({ ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => { processorCalls.push(String(url)); return new Response(JSON.stringify(payload), { status: 200 }); } }));
vi.mock('cloudflare:workers', () => ({ env: { PRO_BUCKET: {
    get: async (k: string) => { reads.push(k); if (failing.has(k)) throw new Error('R2 unavailable'); const o = bucket.get(k); return o ? { body: new Blob([o.body]).stream() } : null; },
    put: async (k: string, body: ArrayBuffer, opts: any) => { bucket.set(k, { body, meta: opts?.customMetadata }); },
} } }));

// the generation in python/CACHE_GENERATION: a bump changes this line and the tripwire below fails until it does
const GEN = 3;

beforeEach(() => { processorCalls.length = 0; reads.length = 0; bucket.clear(); failing.clear(); payload.plays = [{ id: 1, winProbability: {} }]; });

describe('settled finals in R2', () => {
    test('the first render processes and keeps the payload gzipped; the second reads it back', async () => {
        const { retrieveProcessedGame, CACHE_GENERATION } = await import('../src/resources/python');
        expect(CACHE_GENERATION).toBe(String(GEN));  // python/CACHE_GENERATION, comment lines skipped
        await retrieveProcessedGame('252810251', 60, 'cfb', undefined, false, 600, true);
        expect(processorCalls).toHaveLength(1);
        const key = `processed/g${GEN}/cfb/252810251.json.gz`;
        expect([...bucket.keys()]).toEqual([key]);
        const stored = await new Response(new Blob([bucket.get(key)!.body]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
        expect(stored.plays[0].id).toBe(1);
        expect(bucket.get(key)!.meta).toEqual({ processor: 'cfb-test' });

        const again = await retrieveProcessedGame('252810251', 60, 'cfb', undefined, false, 600, true);
        expect(processorCalls).toHaveLength(1);
        expect(again.plays[0].id).toBe(1);
    });
    test("a page's write carries its league's settled-copy key, else PROCESSOR_VERSION", async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        await retrieveProcessedGame('401547353', 60, 'nfl', undefined, false, 600, true);
        expect(bucket.get(`processed/g${GEN}/nfl/401547353.json.gz`)!.meta).toEqual({ processor: 'processor-test' });
    });
    test('a game that is not settled, or carries a source, never touches R2', async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        await retrieveProcessedGame('401520150', 60, 'cfb');
        await retrieveProcessedGame('401520151', 60, 'cfb', 'sports 247', false, 600, true);
        expect(processorCalls).toHaveLength(2);
        expect(reads).toEqual([]);
        expect(bucket.size).toBe(0);
    });
    test('a payload without plays is not kept', async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        payload.plays = [];
        await expect(retrieveProcessedGame('252810252', 60, 'cfb', undefined, false, 600, true)).rejects.toThrow('no PBP');
        expect(bucket.size).toBe(0);
    });
    test('a payload the render cannot shape is not kept', async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        const teamInfo = payload.teamInfo;
        delete payload.teamInfo;
        try {
            await expect(retrieveProcessedGame('252810253', 60, 'cfb', undefined, false, 600, true)).rejects.toThrow();
        } finally { payload.teamInfo = teamInfo; }
        expect(bucket.size).toBe(0);
    });
    test('an unusable stored copy is processed again and replaced', async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        const key = `processed/g${GEN}/cfb/252810254.json.gz`;
        const junk = await new Response(new Blob(['not json']).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
        bucket.set(key, { body: junk, meta: {} });
        const got = await retrieveProcessedGame('252810254', 60, 'cfb', undefined, false, 600, true);
        expect(got.plays[0].id).toBe(1);
        expect(processorCalls).toHaveLength(1);
        expect(bucket.get(key)!.meta).toEqual({ processor: 'cfb-test' });
    });
});

describe('after a re-key (CACHE_GENERATION bump)', () => {
    const gz = async (o: unknown) => new Response(new Blob([JSON.stringify(o)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    test('a final that no longer processes renders from the previous generation, which is not carried forward', async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        const old = { ...payload, plays: [{ id: 7, winProbability: {} }] };
        bucket.set(`processed/g${GEN - 1}/cfb/252810255.json.gz`, { body: await gz(old), meta: {} });
        payload.plays = [];  // today's processor gives no plays for it
        const got = await retrieveProcessedGame('252810255', 60, 'cfb', undefined, false, 600, true);
        expect(got.plays[0].id).toBe(7);
        expect(processorCalls).toHaveLength(1);
        expect(bucket.has(`processed/g${GEN}/cfb/252810255.json.gz`)).toBe(false);
    });
    test('only a payload served from an older copy is marked as one (routes/game.ts caches its page briefly)', async () => {
        const { retrieveProcessedGame, olderCopyMaxAge } = await import('../src/resources/python');
        bucket.set(`processed/g${GEN - 1}/cfb/252810262.json.gz`, { body: await gz({ ...payload, plays: [{ id: 7, winProbability: {} }] }), meta: {} });
        payload.plays = [];
        // the processor answered without plays: a game that no longer processes, held a day (olderCopyHold)
        expect(olderCopyMaxAge(await retrieveProcessedGame('252810262', 60, 'cfb', undefined, false, 600, true))).toBe(24 * 60 * 60);
        // processed fresh, then read back from the current generation: neither is
        payload.plays = [{ id: 1, winProbability: {} }];
        expect(olderCopyMaxAge(await retrieveProcessedGame('252810263', 60, 'cfb', undefined, false, 600, true))).toBeNull();
        expect(olderCopyMaxAge(await retrieveProcessedGame('252810263', 60, 'cfb', undefined, false, 600, true))).toBeNull();
        expect(reads.at(-1)).toBe(`processed/g${GEN}/cfb/252810263.json.gz`);
        expect(olderCopyMaxAge(null)).toBeNull();
    });
    test('it walks back past a generation that has no copy: a final last kept two bumps ago still renders', async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        const old = { ...payload, plays: [{ id: 9, winProbability: {} }] };
        bucket.set('processed/g1/cfb/252810257.json.gz', { body: await gz(old), meta: {} });
        payload.plays = [];
        const got = await retrieveProcessedGame('252810257', 60, 'cfb', undefined, false, 600, true);
        expect(got.plays[0].id).toBe(9);
        expect(reads).toEqual(Array.from({ length: GEN }, (_, i) => `processed/g${GEN - i}/cfb/252810257.json.gz`));
        expect([...bucket.keys()]).toEqual(['processed/g1/cfb/252810257.json.gz']);
    });
    test('the newest older copy that renders wins: a good g2 over g1, and past an unusable g2 to g1', async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        const copy = async (gen: number, id: string, plays: unknown) => bucket.set(`processed/g${gen}/cfb/${id}.json.gz`, { body: await gz({ ...payload, plays }), meta: {} });
        await copy(GEN - 1, '252810258', [{ id: 2, winProbability: {} }]);
        await copy(GEN - 2, '252810258', [{ id: 1, winProbability: {} }]);
        await copy(GEN - 1, '252810259', []);  // no plays: does not render
        await copy(GEN - 2, '252810259', [{ id: 1, winProbability: {} }]);
        payload.plays = [];
        expect((await retrieveProcessedGame('252810258', 60, 'cfb', undefined, false, 600, true)).plays[0].id).toBe(2);
        expect((await retrieveProcessedGame('252810259', 60, 'cfb', undefined, false, 600, true)).plays[0].id).toBe(1);
    });
    test('a failed read stops the walk: an older copy is never served in place of a newer one R2 could not read', async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        bucket.set(`processed/g${GEN - 2}/cfb/252810260.json.gz`, { body: await gz({ ...payload, plays: [{ id: 1, winProbability: {} }] }), meta: {} });
        failing.add(`processed/g${GEN - 1}/cfb/252810260.json.gz`);
        payload.plays = [];
        await expect(retrieveProcessedGame('252810260', 60, 'cfb', undefined, false, 600, true)).rejects.toThrow('no PBP');
        expect(reads).toEqual([`processed/g${GEN}/cfb/252810260.json.gz`, `processed/g${GEN - 1}/cfb/252810260.json.gz`]);
        // and when the current key's read failed, R2 is not asked again
        reads.length = 0;
        failing.add(`processed/g${GEN}/cfb/252810261.json.gz`);
        bucket.set(`processed/g${GEN - 1}/cfb/252810261.json.gz`, { body: await gz({ ...payload, plays: [{ id: 1, winProbability: {} }] }), meta: {} });
        await expect(retrieveProcessedGame('252810261', 60, 'cfb', undefined, false, 600, true)).rejects.toThrow('no PBP');
        expect(reads).toEqual([`processed/g${GEN}/cfb/252810261.json.gz`]);
    });
    test('without a previous copy the error stands', async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        payload.plays = [];
        await expect(retrieveProcessedGame('252810256', 60, 'cfb', undefined, false, 600, true)).rejects.toThrow('no PBP');
        expect(reads).toEqual(Array.from({ length: GEN }, (_, i) => `processed/g${GEN - i}/cfb/252810256.json.gz`));
    });
    test('a game that is not settled never reads an old generation', async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        payload.plays = [];
        await expect(retrieveProcessedGame('401520157', 60, 'cfb')).rejects.toThrow('no PBP');
        expect(reads).toEqual([]);
    });
});

describe('isSettledFinal', () => {
    test('completed and kicked off two days ago or more', async () => {
        const { isSettledFinal } = await import('../src/routes/game');
        const ago = (h: number) => new Date(Date.now() - h * 3600 * 1000).toISOString();
        const done = { type: { completed: true } };
        expect(isSettledFinal({ date: ago(49), status: done })).toBe(true);
        expect(isSettledFinal({ date: ago(47), status: done })).toBe(false);
        expect(isSettledFinal({ date: ago(500), status: { type: { completed: false } } })).toBe(false);
        expect(isSettledFinal({ status: done })).toBe(false);
    });
});
