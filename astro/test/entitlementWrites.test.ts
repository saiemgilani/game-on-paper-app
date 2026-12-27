import { afterEach, beforeEach, expect, test, vi } from 'vitest';
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { PRO_BUCKET as bucket, SESSION as kv } from './helpers/memKV';
import { EntitlementBusy, RECEIPT_PREFIX, updateHold, verifiedHold, withEntitlementWrites } from '../src/resources/entitlementWrites';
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
    await expect(updateEntitlement(email, () => grant)).resolves.toEqual(grant);
    vi.restoreAllMocks();
    const receipt = JSON.parse(bucket.m.get(await marker())!.v);
    expect(receipt.pending).toBe(await sha256Hex(JSON.stringify(grant)));
    await expect(deleteEntitlement(email)).rejects.toThrow(EntitlementBusy);
    vi.setSystemTime(Date.now() + 360_000);
    await updateEntitlement(email, current => { expect(current).toEqual(grant); return undefined; });
    expect(JSON.parse(bucket.m.get(await marker())!.v).digest).toBe(receipt.pending);
});

test('a failed or delayed KV acknowledgement fences the old row past the deadline', async () => {
    vi.spyOn(kv, 'put').mockRejectedValueOnce(new Error('timeout'));
    await expect(updateEntitlement(email, () => grant)).rejects.toThrow('timeout');
    await expect(updateEntitlement(email, () => grant)).rejects.toThrow(EntitlementBusy);
    vi.setSystemTime(Date.now() + 360_000);
    await expect(deleteEntitlement(email)).rejects.toThrow(EntitlementBusy);
    // The write was accepted and finally becomes visible.
    await kv.put(key, JSON.stringify(grant));
    const renewed = { ...grant, expires: '2035-01-01T00:00:00Z' };
    await updateEntitlement(email, current => { expect(current).toEqual(grant); return renewed; });
    expect(await kv.get(key, 'json')).toEqual(renewed);
    expect(JSON.parse(bucket.m.get(await marker())!.v)).toMatchObject({
        until: 0, digest: await sha256Hex(JSON.stringify(renewed)),
    });
});

test('a successor cannot start while an expired writer is still in KV', async () => {
    const put = kv.put.bind(kv);
    vi.spyOn(kv, 'put').mockImplementationOnce(async (k, ...args) => {
        vi.setSystemTime(Date.now() + 360_000);
        await expect(deleteEntitlement(email)).rejects.toThrow(EntitlementBusy);
        return put(k, ...args);
    });
    await updateEntitlement(email, () => grant);
    expect(await kv.get(key, 'json')).toEqual(grant);
    await deleteEntitlement(email);
    expect(await kv.get(key)).toBeNull();
});

test('a move renews both claims and stops before further side effects after expiry', async () => {
    await withEntitlementWrites([email, other], async writes => {
        vi.setSystemTime(Date.now() + 180_000);
        await writes.checkpoint();
        vi.setSystemTime(Date.now() + 180_000);
        for (const address of [email, other]) await expect(deleteEntitlement(address)).rejects.toThrow(EntitlementBusy);
        vi.setSystemTime(Date.now() + 180_000);
        await expect(writes.checkpoint()).rejects.toThrow(EntitlementBusy);
    });
});

test('the login sweep never removes a receipt, even after the deadline', async () => {
    await updateEntitlement(email, () => grant);
    vi.setSystemTime(Date.now() + 86_401_000);
    expect(await sweepLoginMarkers()).toBe(0);
    expect(bucket.m.has(await marker())).toBe(true);
    await bucket.put(await marker(), JSON.stringify({ until: 0, digest: null }));
    await expect(deleteEntitlement(email)).rejects.toThrow(EntitlementBusy);
    expect(await kv.get(key, 'json')).toEqual(grant);
});

test('a refused KV write leaves the prior row available for retry', async () => {
    vi.spyOn(kv, 'put').mockRejectedValueOnce(new Error('KV PUT failed: 429 Too Many Requests'));
    await expect(updateEntitlement(email, () => grant)).rejects.toThrow(EntitlementBusy);
    expect(await kv.get(key)).toBeNull();
    await updateEntitlement(email, () => grant);
    expect(await kv.get(key, 'json')).toEqual(grant);
});

test('a throttled receipt retries with the same condition', async () => {
    const put = vi.spyOn(bucket, 'put').mockRejectedValueOnce({ status: 429 });
    await updateEntitlement(email, () => grant);
    expect(put.mock.calls[1]).toEqual(put.mock.calls[0]);
    expect(await kv.get(key, 'json')).toEqual(grant);
});

const dispute = { disputes: ['dp_1'], refunds: [], lost: [], closed: [], refundedAt: 0 };
const storeDispute = () => withEntitlementWrites([email], writes => updateHold(writes, 'sub_1', () => dispute));

test('an explicit hold throttle can retry, while an ambiguous timeout fences the old row', async () => {
    vi.spyOn(kv, 'put').mockRejectedValueOnce(new Error('KV PUT failed: 429 Too Many Requests'));
    await expect(storeDispute()).rejects.toThrow(EntitlementBusy);
    await expect(storeDispute()).resolves.toEqual(dispute);
    vi.spyOn(kv, 'delete').mockRejectedValueOnce(new Error('timeout after 429 ms'));
    const clear = () => withEntitlementWrites([email], writes => updateHold(writes, 'sub_1', () => null));
    await expect(clear()).rejects.toThrow(EntitlementBusy);
    vi.setSystemTime(Date.now() + 360_000);
    await expect(verifiedHold('sub_1')).rejects.toThrow(EntitlementBusy);
    await expect(storeDispute()).rejects.toThrow(EntitlementBusy);
    await kv.delete('bill:hold:sub_1'); // the deletion finally becomes visible
    expect(await verifiedHold('sub_1')).toBeNull();
    await storeDispute();
    expect(await verifiedHold('sub_1')).toEqual(dispute);
});

test('duplicate holds skip KV, and a cleared hold stays cleared across a stale read', async () => {
    await storeDispute();
    const put = vi.spyOn(kv, 'put');
    const del = vi.spyOn(kv, 'delete');
    await storeDispute();
    expect(put).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(await verifiedHold('sub_1')).toEqual(dispute);
    await withEntitlementWrites([email], writes => updateHold(writes, 'sub_1', () => ({ ...dispute, disputes: [] })));
    expect(await kv.get('bill:hold:sub_1')).toBeNull();
    vi.spyOn(kv, 'get').mockResolvedValueOnce(dispute);
    await expect(verifiedHold('sub_1')).rejects.toThrow(EntitlementBusy);
    expect(await verifiedHold('sub_1')).toBeNull();
    const objects = JSON.stringify([...bucket.m]);
    expect(objects).not.toContain('sub_1');
    expect(objects).not.toContain('dp_1');
});

test('a legacy address release needs time to settle, and old Workers defer after the upgrade', async () => {
    const k = await marker();
    const digest = await sha256Hex('null');
    await bucket.put(k, JSON.stringify({ until: 0, digest, nonce: 'legacy' }));
    const run = () => withEntitlementWrites([email], async () => {}, { protectHolds: true });
    await expect(run()).rejects.toThrow(EntitlementBusy);
    vi.setSystemTime(Date.now() + 360_000);
    await run();
    const receipt = () => JSON.parse(bucket.m.get(k)!.v);
    // The previous implementation checks only the deadline. Upgraded
    // writers still serialize by ETag, including an intervening admin edit.
    expect(receipt().until).toBeGreaterThan(Date.now());
    await updateEntitlement(email, () => grant);
    expect(receipt().until).toBeGreaterThan(Date.now());
    await withEntitlementWrites([email], async () => {
        await expect(run()).rejects.toThrow(EntitlementBusy);
    });
    vi.setSystemTime(Date.now() + 360_000);
    expect(receipt().until).toBeLessThanOrEqual(Date.now());
});

test('a legacy hold cannot be read or overwritten when single and bulk snapshots disagree', async () => {
    await kv.put('bill:hold:sub_1', JSON.stringify(dispute));
    const get = kv.get.bind(kv);
    const stale = vi.spyOn(kv, 'get').mockImplementation((k, type) => Array.isArray(k)
        ? Promise.resolve(new Map([['bill:hold:sub_1', dispute]]))
        : k === 'bill:hold:sub_1' ? Promise.resolve(null) : get(k, type));
    await expect(verifiedHold('sub_1')).rejects.toThrow(EntitlementBusy);
    await expect(withEntitlementWrites([email], w => updateHold(w, 'sub_1', () => null))).rejects.toThrow(EntitlementBusy);
    stale.mockRestore();
    expect(await verifiedHold('sub_1')).toEqual(dispute);
});
