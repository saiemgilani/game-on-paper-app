import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { render } from 'svelte/server';
import { beforeEach, expect, test, vi } from 'vitest';
import BinionBoxScore from '../src/components/game/metrics/BinionBoxScore.svelte';
import type { ProcessedBoxScore } from '../src/resources/python';
import { leagueSource } from '../src/utils/league';
import { readTable } from '../src/resources/sdv/transport';
import { clearPayloadMemo, payloadMemoStats, retrieveBodyFrom, retrievePercentiles, retrievePlayer,
    retrieveQaSeason, retrieveRowsFrom, sdvPin, type SDVSeasonPercentile } from '../src/resources/sdv';
import stamps from './fixtures/sdv/meta.json';
import empty from './fixtures/sdv/cfb-2027.json';
import invalidQuery from './fixtures/sdv/cfb-invalid.json';
import projected from './fixtures/sdv/cfb-projected.json';
import qaRow from './fixtures/sdv/qa-401856682.json';
import unknownQa from './fixtures/sdv/cfb-qa-2026.json';
import identity from './fixtures/sdv/player-4433971.json';

function capture(file: string) {
    return JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/' + file + '.json.gz', import.meta.url))).toString());
}
const cfb: { data: SDVSeasonPercentile[] } = capture('sdv/cfb-2026');
const nfl: { data: SDVSeasonPercentile[] } = capture('sdv/nfl-2025');
const medians: { data: SDVSeasonPercentile[] } = capture('sdv/cfb-medians');
const box: ProcessedBoxScore = capture('game-401729745').advBoxScore;
const source = leagueSource('cfb');
const { kv, requests, replies } = vi.hoisted(() => ({
    kv: new Map<string, string>(), requests: [] as string[], replies: [] as Response[],
}));

vi.mock('astro:env/server', () => ({ getSecret: (name: string) => name === 'SDV_AUTH_TOKEN' ? 'test' : undefined }));
vi.mock('cloudflare:workers', () => ({ env: { SDV_API_CACHE: {
    get: async (key: string, mode?: string) => {
        const value = kv.get(key);
        if (value === undefined) return null;
        return mode === 'json' ? JSON.parse(value) : value;
    },
    put: async (key: string, raw: string) => { kv.set(key, raw); },
} } }));
vi.mock('../src/utils/telemetry', async (original) => ({
    ...await original<typeof import('../src/utils/telemetry')>(),
    gopStorage: { getStore: () => ({ payloadMemo: true }) },
    wrappedFetch: async (url: string) => {
        if (url.endsWith('/v1/meta')) return Response.json(stamps);
        requests.push(url.split('/v1/')[1]);
        const response = replies.shift();
        if (!response) throw new Error('Unexpected read ' + url);
        return response;
    },
}));

beforeEach(() => {
    clearPayloadMemo();
    kv.clear();
    requests.length = replies.length = 0;
});

const tableKeys = () => [...kv.keys()].filter(key => !key.startsWith('sdv-meta'));
const renderBox = (percentiles: SDVSeasonPercentile[]) => render(BinionBoxScore, {
    props: { season: 2027, advancedBoxScore: box, percentiles },
}).body;

test('a published empty season falls back once, labels the source season and reuses both cached answers', async () => {
    replies.push(Response.json(empty), Response.json(cfb));
    const rows = await retrievePercentiles(2027);
    expect(rows).toEqual(cfb.data);
    expect(renderBox(rows)).toContain('performances in that stat in 2026.');
    expect(tableKeys()).toHaveLength(2);
    expect(await retrievePercentiles(2027)).toEqual(rows);
    expect(requests).toEqual(['cfb/percentiles?season=2027', 'cfb/percentiles?season=2026']);
});

test('a valid empty read at the floor stops, and a percentile-only query retains every season', async () => {
    replies.push(Response.json(empty), Response.json(medians), Response.json(nfl));
    expect(await retrievePercentiles(2027, undefined, 2027)).toEqual([]);
    expect(await retrievePercentiles(undefined, 0.5)).toEqual(medians.data);
    expect(await retrievePercentiles(2025, undefined, undefined, 'nfl')).toEqual(nfl.data);
    expect(requests).toEqual(['cfb/percentiles?season=2027', 'cfb/percentiles?pctile=0.5', 'nfl/percentiles?season=2025']);
});

// The bodies are captured. Deliberately replay the wrong response on a 200
// to model a broken producer without claiming the live endpoint did this.
test.each([
    ['error body with HTTP 200', invalidQuery, 200],
    ['bare player', identity, 200],
    ['projection missing pctile', projected, 200],
    ['wrong season', nfl, 200],
    ['empty array with a positive count', { ...cfb, data: [] }, 200],
    ['missing point', { data: cfb.data.slice(1) }, 200],
    ['duplicate point', { ...cfb, data: [cfb.data[1], ...cfb.data.slice(1)] }, 200],
    ['HTTP failure', invalidQuery, 422],
] as const)('%s cannot publish, cache or trigger an older ladder', async (_, body, status) => {
    replies.push(Response.json(body, { status }));
    const pin = sdvPin(stamps.datasets['cfb.percentiles'])!;
    const rows = await retrievePercentiles(2026, undefined, 2004, 'cfb', pin);
    expect(requests).toEqual(['cfb/percentiles?season=2026']);
    expect(rows).toEqual([]);
    expect(renderBox(rows)).not.toContain('Cell colors reflect');
    expect(pin.held).toBe(false);
    expect(tableKeys()).toEqual([]);
});

test('a truncated response cannot trigger a season fallback or a TTL callback', async () => {
    const partial = JSON.stringify(cfb).slice(0, -1);
    replies.push(new Response(partial), new Response(partial));
    expect(await retrievePercentiles(2026)).toEqual([]);
    const ttl = vi.fn(() => 60);
    await expect(retrieveRowsFrom(source, 'percentiles', {}, ttl, true)).rejects.toMatchObject({ status: 502 });
    expect(ttl).not.toHaveBeenCalled();
    expect(requests).toEqual(['cfb/percentiles?season=2026', 'cfb/percentiles']);
    expect(tableKeys()).toEqual([]);
});

test('an invalid cached ladder is replaced by a validated live read under the same pin', async () => {
    replies.push(Response.json(cfb), Response.json(cfb));
    await retrievePercentiles(2026);
    const [key] = tableKeys();
    kv.set(key, JSON.stringify(projected));
    const pin = sdvPin(stamps.datasets['cfb.percentiles'])!;
    expect(await retrievePercentiles(2026, undefined, 2004, 'cfb', pin)).toEqual(cfb.data);
    expect(pin.held).toBe(true);
    expect(JSON.parse(kv.get(key)!)).toEqual(cfb);
    expect(payloadMemoStats().entries).toBe(0);
    expect(await retrievePercentiles(2026)).toEqual(cfb.data);
    expect(payloadMemoStats().entries).toBe(1);
    expect(requests).toEqual(['cfb/percentiles?season=2026', 'cfb/percentiles?season=2026']);
});

test('bad cached and live reads cannot trigger a lookback or leave a pin held', async () => {
    replies.push(Response.json(cfb), Response.json(projected));
    await retrievePercentiles(2026);
    const [key] = tableKeys();
    kv.set(key, JSON.stringify(invalidQuery));
    const pin = sdvPin(stamps.datasets['cfb.percentiles'])!;
    expect(await retrievePercentiles(2026, undefined, 2004, 'cfb', pin)).toEqual([]);
    expect(pin.held).toBe(false);
    expect(requests).toEqual(['cfb/percentiles?season=2026', 'cfb/percentiles?season=2026']);
    expect(kv.get(key)).toEqual(JSON.stringify(invalidQuery));
    expect(payloadMemoStats().entries).toBe(0);
});

test('an unknown QA table is unavailable, while a successful empty table is unpublished', async () => {
    replies.push(Response.json(unknownQa, { status: 404 }), Response.json(empty));
    expect(await retrieveQaSeason(2026)).toEqual({ rows: [], ok: false });
    expect(tableKeys()).toEqual([]);
    expect(await retrieveQaSeason(2026)).toEqual({ rows: [], ok: true });
});

test('QA requires a list of rule IDs before caching a processor report', async () => {
    const malformed = { ...qaRow, failed_rule_ids: qaRow.warned_rule_ids[0] };
    replies.push(Response.json({ data: [malformed] }), Response.json({ data: [qaRow] }));
    expect(await retrieveQaSeason(qaRow.season)).toEqual({ rows: [], ok: false });
    expect(tableKeys()).toEqual([]);
    expect(await retrieveQaSeason(qaRow.season)).toEqual({ rows: [qaRow], ok: true });
});

test('a player without a usable seasons list cannot enter the cache', async () => {
    const { seasons, ...partial } = identity;
    replies.push(Response.json(partial), Response.json({ ...partial, seasons: seasons.map(String) }));
    await expect(retrievePlayer(identity.espn_id)).rejects.toMatchObject({ status: 502 });
    await expect(retrievePlayer(identity.espn_id)).rejects.toMatchObject({ status: 502 });
    expect(tableKeys()).toEqual([]);
});

test('only the identity route accepts a bare player, and an empty table cannot substitute for one', async () => {
    replies.push(Response.json(identity), Response.json(identity), Response.json(empty));
    expect(await retrievePlayer(identity.espn_id)).toEqual(identity);
    await expect(retrieveRowsFrom(source, 'players', {}, 60, true)).rejects.toMatchObject({ status: 502 });
    kv.clear();
    await expect(retrievePlayer(identity.espn_id)).rejects.toMatchObject({ status: 502 });
    expect(tableKeys()).toEqual([]);
});

test('a failed response remains distinct from a malformed success for strict and optional consumers', async () => {
    const options = { source, cacheTTL: 60 };
    replies.push(Response.json(invalidQuery), Response.json(invalidQuery, { status: 422 }),
        Response.json(invalidQuery), Response.json(invalidQuery), Response.json(invalidQuery, { status: 422 }));
    expect(await readTable('percentiles', options)).toMatchObject({ kind: 'invalid', error: { status: 502 } });
    expect(await readTable('percentiles', options)).toMatchObject({ kind: 'failure', error: { status: 422 } });
    expect(await retrieveRowsFrom(source, 'percentiles', {}, 60)).toEqual([]);
    await expect(retrieveBodyFrom(source, 'percentiles', {}, 60)).rejects.toMatchObject({ status: 502 });
    expect(await retrieveQaSeason(2026)).toEqual({ rows: [], ok: false });
    expect(tableKeys()).toEqual([]);
});
