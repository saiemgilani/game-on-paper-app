import { afterEach, expect, test, vi } from 'vitest';
import { POST } from '../src/pages/admin/api/customers';
import { seatsNote, type CustomerListing } from '../src/utils/adminCustomersTab';
import { runProDigest } from '../src/resources/pro';
import { monthlyBudget } from '../src/resources/seasonMonthlyBudget';
import { PRO_BUCKET, SESSION } from './helpers/memKV';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    PRO_BUCKET.m.clear();
    SESSION.m.clear();
});

test('an unbounded spending limit or deadline must never authorize a monthly debit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00Z'));
    await PRO_BUCKET.put('quota/season-budget/current.json', JSON.stringify({ month: '2026-12', calls: 0, microUsd: 0 }));
    const put = vi.spyOn(PRO_BUCKET, 'put');
    const budget = await monthlyBudget(PRO_BUCKET as unknown as R2Bucket, new Date());
    const deadline = Date.now() + 5000;
    for (const limit of [NaN, Infinity, Number.MAX_VALUE, -Infinity]) {
        expect(await budget.reserve(0.01, limit, deadline)).toBe(false);
    }
    expect(await budget.reserve(0.01, 50, Infinity)).toBe(false);
    expect(put).not.toHaveBeenCalled();
    expect(await budget.reserve(0.01, 50, deadline)).toBe(true);
    expect(put).toHaveBeenCalledOnce();
});

test('a contract spans the hundredth and hundred-first reads even if the second batch needs per-row fallback', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ setup: false })));
    for (let n = 1; n <= 101; n++) {
        const key = 'pro:ent:test' + String(n).padStart(3, '0') + '@example.org';
        const scope = n < 100 ? { tier: 'plus' } : { tier: 'program', contract: 'State', team: n === 100 ? 'A' : 'B' };
        await SESSION.put(key, JSON.stringify({ ...scope, expires: '2099-01-01' }));
    }
    const read = SESSION.get.bind(SESSION);
    const sizes: number[] = [];
    vi.spyOn(SESSION, 'get').mockImplementation(async (key, type) => {
        if (Array.isArray(key) && key[0]?.startsWith('pro:ent:')) {
            sizes.push(key.length);
            if (sizes.length === 2) throw new Error('batch unavailable');
        }
        return read(key, type);
    });
    const request = new Request('https://gameonpaper.com/admin/api/customers', { method: 'POST', body: JSON.stringify({ q: 'absent' }) });
    const locals = { adminAuthed: true, adminUser: { user: 'owner', name: 'Owner', role: 'owner', source: 'secret' } };
    const response = await POST({ request, locals } as any);
    expect(response.status).toBe(200);
    const listing = await response.json() as CustomerListing;
    expect(sizes).toEqual([100, 1]);
    expect(listing.rows).toHaveLength(0);
    expect(listing.seats).toHaveLength(2);
    expect(listing.seatsUnread).toBe(0);
    expect(seatsNote(listing)).toContain('different tiers or organizations under the same contract (State)');
});

test('a stop between listing and reading filters spares that subscriber without losing the next page', async () => {
    const people = ['first@example.org', 'second@example.org'];
    const keys = people.map(email => ({ name: 'pro:filters:' + email }));
    for (const email of people) {
        await SESSION.put('pro:ent:' + email, JSON.stringify({ tier: 'pro', expires: '2099-01-01', addons: ['portal'] }));
        await SESSION.put('pro:filters:' + email, JSON.stringify({ pos: 'WR' }));
    }
    const list = vi.spyOn(SESSION, 'list').mockImplementation(async ({ cursor } = {}) => {
        if (cursor) return { keys: [keys[1]], list_complete: true };
        await SESSION.delete(keys[0].name);
        return { keys: [keys[0]], list_complete: false, cursor: 'next' };
    });
    const sent: string[] = [];
    const count = await runProDigest('2026-12-01', '2026-12-10', 'https://gameonpaper.com', async msg => {
        sent.push(msg.to);
        return true;
    });
    expect(list).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenLastCalledWith({ prefix: 'pro:filters:', cursor: 'next' });
    expect(count).toBe(1);
    expect(sent).toEqual([people[1]]);
});
