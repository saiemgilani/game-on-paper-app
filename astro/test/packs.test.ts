/**
 * R2 precompute (pages/admin/api/packs.ts, resources/python.ts buildSettledPack): a settled final's copy is built
 * before a crawler's first visit, kept while this processor wrote it, and replaced in place when another did, so a
 * processor change marks copies stale without taking one away from the pages that read it.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { loadGzJson } from './helpers/tables';

const net = vi.hoisted(() => ({ body: '' as string, status: 200, calls: 0 }));
const bucket = vi.hoisted(() => new Map<string, { body: ArrayBuffer; meta: Record<string, string> }>());
const noBucket = vi.hoisted(() => ({ on: false }));
vi.mock('cloudflare:workers', async (orig) => {
    const real = await orig<typeof import('cloudflare:workers')>();
    const PRO_BUCKET = {
        head: async (k: string) => (bucket.has(k) ? { size: bucket.get(k)!.body.byteLength, customMetadata: bucket.get(k)!.meta } : null),
        get: async (k: string) => (bucket.has(k) ? { body: new Blob([bucket.get(k)!.body]).stream() } : null),
        put: async (k: string, body: ArrayBuffer, o?: { customMetadata?: Record<string, string> }) => { bucket.set(k, { body, meta: o?.customMetadata ?? {} }); },
    };
    return { ...real, env: new Proxy(real.env, { get: (t, k) => (k === 'PRO_BUCKET' ? (noBucket.on ? undefined : PRO_BUCKET) : (t as any)[k]) }) };
});
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (new URL(String(url)).pathname.endsWith('/process')) {
            net.calls++;
            return new Response(net.status === 200 ? net.body : '{"status":"bad"}', { status: net.status });
        }
        return new Response('{"data":[]}', { status: 200 });
    },
}));

// a real, offline /process payload of a settled final: CMU 30 at OKST 27 (2016)
const GAME = loadGzJson('usage-cfb-400869270.json.gz');
const ID = String(GAME.header.id);

beforeEach(() => { bucket.clear(); net.status = 200; net.calls = 0; net.body = JSON.stringify(GAME); });

async function post(body: unknown, headers: Record<string, string> = {}) {
    const { POST } = await import('../src/pages/admin/api/packs');
    const request = new Request('https://gameonpaper.com/admin/api/packs', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
    const res = await POST({ request, locals: {} } as any);
    return { status: res.status, json: (await res.json()) as any };
}

describe('buildSettledPack', () => {
    test('a missing copy is processed and kept under this processor', async () => {
        const { settledKey, processorVersion } = await import('../src/resources/python');
        const { json } = await post({ league: 'cfb', ids: [ID] });
        expect(json.results[0]).toMatchObject({ id: ID, state: 'built', processor: processorVersion('cfb') });
        expect(net.calls).toBe(1);
        expect(bucket.get(settledKey('cfb', ID))?.meta.processor).toBe(processorVersion('cfb'));
        // the kept bytes are the payload a page will read
        const kept = JSON.parse(gunzipSync(Buffer.from(bucket.get(settledKey('cfb', ID))!.body)).toString());
        expect(kept.header.id).toBe(GAME.header.id);
        expect(kept.plays).toHaveLength(GAME.plays.length);
    });

    test('a game ESPN does not call a settled final is never kept as one', async () => {
        const comp = GAME.header.competitions[0];
        for (const c of [{ ...comp, status: { ...comp.status, type: { ...comp.status.type, completed: false } } }, { ...comp, date: new Date().toISOString() }]) {
            net.body = JSON.stringify({ ...GAME, header: { ...GAME.header, competitions: [c] } });
            expect((await post({ league: 'cfb', ids: [ID] })).json.results[0]).toMatchObject({ state: 'failed', error: expect.stringContaining('not a settled final') });
        }
        expect(bucket.size).toBe(0);
    });

    test("this processor's copy is kept without a processor call, unless forced", async () => {
        const { settledKey, processorVersion } = await import('../src/resources/python');
        bucket.set(settledKey('cfb', ID), { body: new ArrayBuffer(10), meta: { processor: processorVersion('cfb') } });
        expect((await post({ league: 'cfb', ids: [ID] })).json.results[0].state).toBe('fresh');
        expect(net.calls).toBe(0);
        expect((await post({ league: 'cfb', ids: [ID], force: true })).json.results[0].state).toBe('built');
        expect(net.calls).toBe(1);
    });

    test("another processor's copy is stale: rebuilt in place, and a dry run only reports it", async () => {
        const { settledKey, processorVersion } = await import('../src/resources/python');
        bucket.set(settledKey('cfb', ID), { body: new ArrayBuffer(10), meta: { processor: 'older' } });
        expect((await post({ league: 'cfb', ids: [ID, '400869271'], dryRun: true })).json.results.map((r: any) => r.state)).toEqual(['stale', 'missing']);
        expect(net.calls).toBe(0);
        expect(bucket.get(settledKey('cfb', ID))?.meta.processor).toBe('older'); // a dry run writes nothing
        expect(bucket.size).toBe(1);
        expect((await post({ league: 'cfb', ids: [ID] })).json.results[0]).toMatchObject({ state: 'built', processor: processorVersion('cfb') });
        expect(bucket.get(settledKey('cfb', ID))?.meta.processor).toBe(processorVersion('cfb'));
    });

    test('a payload that cannot render, or a processor error, keeps nothing', async () => {
        net.body = JSON.stringify({ ...GAME, plays: [] });
        expect((await post({ league: 'cfb', ids: [ID] })).json.results[0].state).toBe('failed');
        net.status = 404;
        expect((await post({ league: 'nfl', ids: [ID] })).json.results[0]).toMatchObject({ state: 'failed', status: 404 });
        expect(bucket.size).toBe(0);
    });
});

describe('buildSettledPack without R2', () => {
    test('a missing PRO_BUCKET binding fails before any processor call', async () => {
        noBucket.on = true;
        try {
            expect((await post({ league: 'cfb', ids: [ID] })).json.results[0]).toMatchObject({ state: 'failed', error: 'no PRO_BUCKET binding' });
            expect(net.calls).toBe(0);
        } finally { noBucket.on = false; }
    });
});

describe('POST /admin/api/packs', () => {
    test('refuses a league without packs, a bad id list, and a cross-site request', async () => {
        expect((await post({ league: 'nhl', ids: [ID] })).status).toBe(400);
        expect((await post({ league: 'cfb', ids: [] })).status).toBe(400);
        expect((await post({ league: 'cfb', ids: Array.from({ length: 9 }, (_, i) => String(400869270 + i)) })).status).toBe(400);
        expect((await post({ league: 'cfb', ids: ['12ab'] })).status).toBe(400);
        // a status read takes up to 200 ids, and processes none
        expect((await post({ league: 'cfb', ids: Array.from({ length: 200 }, (_, i) => String(400869270 + i)), dryRun: true })).json.results).toHaveLength(200);
        expect((await post({ league: 'cfb', ids: Array.from({ length: 201 }, (_, i) => String(400869270 + i)), dryRun: true })).status).toBe(400);
        expect((await post({ league: 'cfb', ids: [ID] }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
        expect(net.calls).toBe(0);
    });
});
