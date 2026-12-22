import { afterEach, expect, test, vi } from 'vitest';
import { dataReadPacer } from '../scripts/lib/evidence-pacing.mjs';

afterEach(() => { vi.useRealTimers(); });

test('two Data API workers share pacing and honor a later Retry-After', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-22T13:15:39Z') });
    const pace = dataReadPacer();
    expect(await pace.start()).toBe(true);
    const started = vi.fn();
    const waiting = pace.start().then(started);
    await vi.advanceTimersByTimeAsync(100);
    pace.limited('2', 10000);
    await vi.advanceTimersByTimeAsync(1999);
    expect(started).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(started).toHaveBeenCalledWith(true);
});

test('overlapping date and delay headers consume one cooldown and excessive waits stop all reads', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-22T13:15:39Z') });
    const pace = dataReadPacer();
    pace.limited('Tue, 22 Dec 2026 13:17:09 GMT', 10000);
    pace.limited('90', 10000);
    expect(pace.stopped).toBe(false);
    const start = pace.start();
    await vi.advanceTimersByTimeAsync(90000);
    expect(await start).toBe(true);
    pace.limited('60', 10000);
    expect(pace.stopped).toBe(true);
    expect(await pace.start()).toBe(false);
});

test('missing Retry-After uses the existing retry interval', async () => {
    vi.useFakeTimers();
    const pace = dataReadPacer();
    const now = Date.now();
    pace.limited(null, 10000);
    const start = pace.start();
    await vi.runAllTimersAsync();
    expect(await start).toBe(true);
    expect(Date.now() - now).toBe(10000);
});
