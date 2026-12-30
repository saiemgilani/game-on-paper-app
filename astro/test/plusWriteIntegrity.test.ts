import { afterEach, expect, test, vi } from 'vitest';
import { SESSION } from './helpers/memKV';
import { PUT } from '../src/pages/plus/api/teams';
import { readPlusWrite } from '../src/utils/plusApi';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

const origin = 'https://example.invalid';
function request(body: BodyInit, type = 'application/json', signal?: AbortSignal) {
    return new Request(origin + '/plus/api/teams', { method: 'PUT', headers: { origin, 'content-type': type },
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
