import { afterEach, expect, test, vi } from 'vitest';
import { ProcessorError, requestProcessor } from '../src/resources/python';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const answer = (headers: Record<string, string>) => {
    const fetch = vi.fn(async () => new Response('{"status":"bad"}', { status: 503, headers }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
};

test('a busy 503 is retried, as before (the #734 queue bound relies on it)', async () => {
    vi.useFakeTimers();
    const fetch = answer({});
    const p = requestProcessor('cfb/1/process', 60).catch((e) => e);
    await vi.runAllTimersAsync();
    expect(await p).toBeInstanceOf(ProcessorError);
    expect(fetch).toHaveBeenCalledTimes(5);
});

test('a 503 tagged X-GOP-No-Retry (an ESPN fetch failure sdv-py already retried) is not asked again', async () => {
    const fetch = answer({ 'X-GOP-No-Retry': '1' });
    const e = await requestProcessor('cfb/1/process', 60).catch((e) => e);
    expect(e).toMatchObject({ status: 503, noRetry: true });
    expect(fetch).toHaveBeenCalledTimes(1);
});
