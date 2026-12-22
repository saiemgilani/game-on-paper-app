import { afterEach, expect, test, vi } from 'vitest';
import { readDeadline } from '../src/utils/readDeadline';

afterEach(() => { vi.useRealTimers(); });

test('settled reads clear the deadline and preserve the result or rejection', async () => {
    vi.useFakeTimers();
    const expiry = vi.fn(() => new Error('late'));
    const failure = new Error('upstream');
    await expect(readDeadline(Promise.resolve(0), 1, expiry)).resolves.toBe(0);
    await expect(readDeadline(Promise.reject(failure), 1, expiry)).rejects.toBe(failure);
    expect(vi.getTimerCount()).toBe(0);
    expect(expiry).not.toHaveBeenCalled();
});

test('a caller times out without cancelling the shared read', async () => {
    vi.useFakeTimers();
    const shared = new Promise<number>(resolve => setTimeout(() => resolve(1), 5));
    const expiry = new Error('timed out');
    const check = expect(readDeadline(shared, 4, () => expiry)).rejects.toBe(expiry);
    await vi.advanceTimersByTimeAsync(4);
    await check;
    await vi.advanceTimersByTimeAsync(1);
    await expect(shared).resolves.toBe(1);
    expect(vi.getTimerCount()).toBe(0);
});
