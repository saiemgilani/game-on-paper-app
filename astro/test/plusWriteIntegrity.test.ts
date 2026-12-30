import { afterEach, expect, test, vi } from 'vitest';
import { SESSION } from './helpers/memKV';
import { GET, PUT } from '../src/pages/plus/api/teams';
import { GET as readStars, PUT as saveStars } from '../src/pages/plus/api/players/[league]';
import { readPlusWrite } from '../src/utils/plusApi';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

const origin = 'https://example.invalid';
function request(body: BodyInit, type = 'application/json', signal?: AbortSignal, path = '/plus/api/teams') {
    return new Request(origin + path, { method: 'PUT', headers: { origin, 'content-type': type },
        body, signal, duplex: 'half' } as RequestInit);
}
const submit = (body: unknown) => PUT({ request: request(JSON.stringify(body)), locals: { plus: { email: 'local' } } } as any);
afterEach(() => {
    vi.restoreAllMocks();
    SESSION.m.clear();
});

test('JSON parameters are valid, a lookalike content type is not', async () => {
    expect(await readPlusWrite(request('{}', 'Application/JSON; charset=UTF-8'), 100)).toEqual({ body: {} });
    for (const type of ['application/jsonp', 'application/json-patch+json']) {
        const req = request('{}', type);
        expect(await readPlusWrite(req, 100)).toMatchObject({ refused: { status: 415 } });
        expect(req.bodyUsed).toBe(false);
    }
});

test('an aborted stream cannot apply a syntactically complete prefix as the entire save', async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{}')); }, cancel });
    const pending = readPlusWrite(request(stream, 'application/json', controller.signal), 100);
    controller.abort();
    expect(await pending).toMatchObject({ refused: { status: 400 } });
    expect(cancel).toHaveBeenCalledOnce();
});

test('invalid UTF-8 and broken streams return private client errors', async () => {
    const broken = new ReadableStream({ start(c) { c.error(new Error('private failure')); } });
    for (const body of [new Uint8Array([34, 255, 34]), broken]) {
        const result = await readPlusWrite(request(body), 100);
        expect(result).toMatchObject({ refused: { status: 400 } });
        if ('refused' in result) expect(result.refused.headers.get('Cache-Control')).toBe('no-store');
    }
});

test('an invalid list cannot wipe saved teams or partially apply other leagues', async () => {
    const put = vi.spyOn(SESSION, 'put');
    for (const nfl of [null, '7', {}, ['bad'], [['7']]]) {
        expect((await submit({ cfb: ['150'], nfl })).status).toBe(400);
    }
    expect(put).not.toHaveBeenCalled();
    expect((await submit({ cfb: ['150', 'bad'], nfl: [] })).status).toBe(200);
    expect(put).toHaveBeenCalledTimes(2);
});

test('a failed save never logs the storage key or exception detail', async () => {
    vi.spyOn(SESSION, 'put').mockRejectedValueOnce(new Error('private failure'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await submit({ cfb: ['150'] })).status).toBe(503);
    expect(JSON.stringify(log.mock.calls)).not.toContain('private failure');
});

const local = { plus: { email: 'local' }, flagOverrides: { nba: true, 'bball-starred-players': true, 'starred-players-sync': true } };
const star = (body: unknown, signal?: AbortSignal) => saveStars({ params: { league: 'nba' }, locals: local,
    request: request(JSON.stringify(body), 'application/json', signal, '/plus/api/players/nba') } as any);
const saved = 'plus:players:local:nba';

test('team saves skip disabled leagues on the follow-up read as well as the write', async () => {
    const get = vi.spyOn(SESSION, 'get');
    const result = await PUT({ locals: { ...local, flagOverrides: { 'bball-my-teams': false } },
        request: request(JSON.stringify({ cfb: ['1'], nba: ['2'] })) } as any);
    expect(result.status).toBe(200);
    expect(get.mock.calls.map(([key]) => key).sort()).toEqual(['plus:teams:local:cfb', 'plus:teams:local:nfl']);
    expect([...SESSION.m.keys()]).toEqual(['plus:teams:local:cfb']);
});

test('a partial star change cannot coerce an array into another player or apply only the removal', async () => {
    const put = vi.spyOn(SESSION, 'put');
    for (const add of [[['1629008']], [false], ['missing'], [{ toString: false }]]) {
        expect((await star({ add, drop: ['2544'] })).status).toBe(400);
    }
    expect(put).not.toHaveBeenCalled();
});

test('a damaged saved list cannot clear another device or be overwritten', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const data of [{ ids: ['2544'] }, [['2544']], ['2544', 'broken']]) {
        await SESSION.put(saved, JSON.stringify(data));
        const read = await readStars({ locals: local, params: { league: 'nba' } } as any);
        expect(read.status).toBe(503);
        expect((await star({ add: ['1629008'], drop: [] })).status).toBe(503);
        expect(await SESSION.get(saved, 'json')).toEqual(data);
    }
});

test('a cancellation during a saved-list read does not commit the change', async () => {
    const controller = new AbortController();
    vi.spyOn(SESSION, 'get').mockImplementationOnce(async () => { controller.abort(); return ['2544']; });
    const put = vi.spyOn(SESSION, 'put');
    expect((await star({ add: [], drop: ['2544'] }, controller.signal)).status).toBe(400);
    expect(put).not.toHaveBeenCalled();
});

test('an unavailable store keeps both read errors private and suppresses address details in logs', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(SESSION, 'get').mockRejectedValue(new Error('private-store-key'));
    for (const result of [await GET({ locals: local } as any), await readStars({ locals: local, params: { league: 'nba' } } as any),
        await star({ add: ['1629008'], drop: [] })]) {
        expect(result.status).toBe(503);
        expect(result.headers.get('Cache-Control')).toBe('no-store');
        expect(await result.text()).not.toContain('private-store-key');
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-store-key');
});
