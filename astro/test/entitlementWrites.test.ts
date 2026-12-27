import { afterEach, beforeEach, expect, test, vi } from 'vitest';
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { PRO_BUCKET as bucket, SESSION as kv } from './helpers/memKV';
import { EntitlementBusy, RECEIPT_PREFIX, withEntitlementWrites } from '../src/resources/entitlementWrites';
import { deleteEntitlement, sha256Hex, sweepLoginMarkers, updateEntitlement } from '../src/resources/pro';

const email = 'owner@example.com';
const other = 'new@example.com';
const key = 'pro:ent:' + email;
const grant = { tier: 'plus' as const, expires: '2034-01-01T00:00:00Z' };
const marker = async () => RECEIPT_PREFIX + await sha256Hex(email) + '.json';

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    kv.m.clear();
    bucket.m.clear();
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

test('a move excludes admin and webhook writes at both addresses and releases partial acquisitions', async () => {
    await withEntitlementWrites([email, other], async () => {
        await expect(updateEntitlement(email, () => grant)).rejects.toThrow(EntitlementBusy);
        await expect(deleteEntitlement(other)).rejects.toThrow(EntitlementBusy);
        await expect(withEntitlementWrites(['a@example.com', email], async () => {})).rejects.toThrow(EntitlementBusy);
        await updateEntitlement('a@example.com', () => grant);
    });
    await updateEntitlement(email, () => grant);
    expect(await kv.get(key, 'json')).toEqual(grant);
    const snapshot = JSON.stringify([...bucket.m]);
    expect(snapshot).not.toContain('@');
    expect(snapshot).not.toContain(grant.expires);
});

test('two Workers starting together cannot both enter with the same KV snapshot', async () => {
    const results = await Promise.allSettled([1, 2].map(() => updateEntitlement(email, () => grant)));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: expect.any(EntitlementBusy) });
});

test('stale missing and stale present reads cannot erase a grant or undo a deletion', async () => {
    await updateEntitlement(email, () => grant);
    const etag = bucket.m.get(await marker())!.etag;
    vi.spyOn(kv, 'get').mockResolvedValueOnce(null);
    await expect(deleteEntitlement(email)).rejects.toThrow(EntitlementBusy);
    expect(bucket.m.get(await marker())!.etag).toBe(etag);
    expect(await kv.get(key, 'json')).toEqual(grant);
    await deleteEntitlement(email);
    vi.spyOn(kv, 'get').mockResolvedValueOnce(grant);
    await expect(updateEntitlement(email, () => grant)).rejects.toThrow(EntitlementBusy);
    expect(await kv.get(key)).toBeNull();
});

test('a worker that outlives its lease cannot overwrite or release its successor', async () => {
    await expect(withEntitlementWrites([email], async stale => {
        vi.setSystemTime(Date.now() + 360_000);
        await updateEntitlement(email, () => grant);
        await stale.store(email, null);
    })).rejects.toThrow(EntitlementBusy);
    expect(await kv.get(key, 'json')).toEqual(grant);
    await deleteEntitlement(email);
});

test('an interrupted release retains the intended digest until recovery', async () => {
    const put = bucket.put.bind(bucket);
    vi.spyOn(bucket, 'put').mockImplementation(async (k, v, o) => {
        if (JSON.parse(v).until === 0) throw new Error('outage');
        return put(k, v, o);
    });
    await expect(updateEntitlement(email, () => grant)).rejects.toThrow(EntitlementBusy);
    vi.restoreAllMocks();
    const receipt = JSON.parse(bucket.m.get(await marker())!.v);
    expect(receipt.pending).toBe(await sha256Hex(JSON.stringify(grant)));
    await expect(deleteEntitlement(email)).rejects.toThrow(EntitlementBusy);
    vi.setSystemTime(Date.now() + 360_000);
    await updateEntitlement(email, current => { expect(current).toEqual(grant); return undefined; });
    expect(JSON.parse(bucket.m.get(await marker())!.v).digest).toBe(receipt.pending);
});

test('a failed KV write does not certify a row that was never written', async () => {
    vi.spyOn(kv, 'put').mockRejectedValueOnce(new Error('timeout'));
    await expect(updateEntitlement(email, () => grant)).rejects.toThrow('timeout');
    await expect(updateEntitlement(email, () => grant)).rejects.toThrow(EntitlementBusy);
    vi.setSystemTime(Date.now() + 360_000);
    await updateEntitlement(email, current => { expect(current).toBeNull(); return grant; });
});

test('a stale daily listing cannot delete a newer claim', async () => {
    await updateEntitlement(email, () => grant);
    vi.setSystemTime(Date.now() + 86_401_000);
    const stale = await bucket.list();
    await withEntitlementWrites([email], async () => {
        vi.spyOn(bucket, 'list').mockResolvedValueOnce(stale);
        expect(await sweepLoginMarkers()).toBe(0);
        await expect(deleteEntitlement(email)).rejects.toThrow(EntitlementBusy);
    });
    vi.setSystemTime(Date.now() + 86_401_000);
    expect(await sweepLoginMarkers()).toBe(1);
    expect(bucket.m.has(await marker())).toBe(false);
});

test('a failed sweep cannot strand the address until the next daily run', async () => {
    await updateEntitlement(email, () => grant);
    vi.setSystemTime(Date.now() + 86_401_000);
    vi.spyOn(bucket, 'delete').mockRejectedValueOnce(new Error('delete failed'));
    await expect(sweepLoginMarkers()).rejects.toThrow('delete failed');
    await expect(deleteEntitlement(email)).rejects.toThrow(EntitlementBusy);
    vi.setSystemTime(Date.now() + 360_000);
    await deleteEntitlement(email);
    expect(await kv.get(key)).toBeNull();
});
