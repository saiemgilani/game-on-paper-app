import { afterEach, expect, test, vi } from 'vitest';
import { monthlyBudget } from '../src/resources/seasonMonthlyBudget';

afterEach(() => { vi.useRealTimers(); });

function counter(month: string) {
    let record = { month, calls: 3, microUsd: 400_000 };
    let version = 1;
    const info = (key: string) => ({ key, etag: String(version), size: JSON.stringify(record).length });
    const bucket = {
        async get(key: string) {
            const state = { ...record };
            return { ...info(key), json: async () => state };
        },
        async put(key: string, body: string, options: { onlyIf: { etagMatches: string } }) {
            if (options.onlyIf.etagMatches !== String(version)) return null;
            record = JSON.parse(body);
            version++;
            return info(key);
        },
    } as unknown as R2Bucket;
    return { bucket, read: () => record };
}

test('two readers cannot both spend the last reservation, even on month rollover', async () => {
    vi.useFakeTimers().setSystemTime(new Date('2030-01-01T00:01Z'));
    for (const month of ['2029-12', '2030-01']) {
        const { bucket, read } = counter(month);
        const readers = await Promise.all([monthlyBudget(bucket, new Date()), monthlyBudget(bucket, new Date())]);
        const decisions = await Promise.all(readers.map(r => r.reserve(0.6, 1, Date.now() + 5000)));
        expect(decisions.filter(Boolean)).toHaveLength(1);
        expect(read()).toEqual(month === '2029-12'
            ? { month: '2030-01', calls: 1, microUsd: 600_000 }
            : { month, calls: 4, microUsd: 1_000_000 });
    }
});

test('a missing or future budget cannot be recreated by the reader', async () => {
    const date = new Date('2030-01-01T00:01Z');
    await expect(monthlyBudget(counter('2030-02').bucket, date)).rejects.toThrow('invalid monthly budget');
    const missing = { get: async () => null } as unknown as R2Bucket;
    await expect(monthlyBudget(missing, date)).rejects.toThrow('missing monthly budget');
});
