/**
 * The nightly account clean-up (resources/accountCleanup.ts): an account goes 12 months after its plan ends. Off by
 * default; "count" writes nothing. It never cancels anything, and anything it can't be sure of keeps the account.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const secrets = vi.hoisted(() => ({} as Record<string, string>));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memEnv, SESSION as kv } from './helpers/memKV';
import { withEntitlementWrites } from '../src/resources/entitlementWrites';
import { cleanupMode, noPlanSince, pastKeep, planEnd } from '../src/utils/accountCleanup';
import { cleanupLog, MAX_DELETIONS, runAccountCleanup } from '../src/resources/accountCleanup';
import { lockChange, startEmailChange } from '../src/resources/account';
import { mintProCookie, PRO_COOKIE } from '../src/utils/pro';
import { proSessionEmail, sha256Hex } from '../src/resources/pro';

const DAY = 86_400_000;
const NOW = Date.UTC(2028, 0, 15, 4, 8);
const iso = (t: number) => new Date(t).toISOString();
const bucket = memEnv.PRO_BUCKET;
let calls: string[] = [];
let mails = 0;
let stripeStatus = 200;
let SUBS: Record<string, any> = {};

beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    kv.m.clear(); bucket.m.clear();
    calls = []; mails = 0; stripeStatus = 200; SUBS = {};
    memEnv.RESEND_API_KEY = 're_test';
    Object.assign(secrets, { PRO_COOKIE_SECRET: 'pro-secret', STRIPE_SECRET_KEY: 'sk_test_x' });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const u = new URL(String(url));
        const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
        if (u.hostname === 'api.resend.com') { mails++; return json({ id: 'm' }); }
        if (u.hostname !== 'api.stripe.com') return json({});
        calls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
        if (stripeStatus !== 200) return json({ error: { message: 'no' } }, stripeStatus);
        if (u.pathname === '/v1/subscriptions/search') {
            const who = /'([^']+)'$/.exec(u.searchParams.get('query') ?? '')?.[1];
            return json({ data: Object.values(SUBS).filter((s) => s.metadata.gop_email === who) });
        }
        const s = SUBS[u.pathname.split('/').pop()!];
        return s ? json(s) : json({ error: { message: 'No such subscription' } }, 404);
    }));
});
afterEach(() => {
    vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
    delete memEnv.RESEND_API_KEY;
    for (const k of Object.keys(secrets)) delete secrets[k];
});

/** An account with every kind of row, whose plan ended `ago` days before NOW. */
const seed = async (e: string, ago: number) => {
    const end = NOW - ago * DAY;
    await kv.put(`pro:ent:${e}`, JSON.stringify({ tier: 'pro', expires: iso(end), sub: 'sub_gone' }));
    await kv.put(`bill:subs:${e}`, JSON.stringify({ sub_gone: { status: 'canceled', plan: null, periodEnd: end / 1000, cancelAtPeriodEnd: false, cancelAt: null, at: end } }));
    await kv.put(`pro:cust:${e}`, 'cus_a');
    await kv.put(`pro:acct:${e}`, JSON.stringify({ name: 'Ada', providers: { email: iso(end).slice(0, 10) } }));
    for (const k of ['pro:board', 'pro:board-mbb', 'pro:filters']) await kv.put(`${k}:${e}`, '[]');
    await kv.put(`plus:teams:${e}:cfb`, '["1"]');
    await kv.put(`plus:players:${e}:nba`, '["1"]');
    await kv.put(`plus:alerts:${e}`, '{"follows":[],"devices":[]}');
    const h = await sha256Hex(e);
    await bucket.put(`quota/dl/${h}.json`, '{}');
    await bucket.put(`quota/plus/${h}.json`, '{}');
};
const left = (e: string) => [...kv.m.keys()].filter((k) => k.includes(e) && !k.startsWith('pro:since:')).sort();
const everything = () => JSON.stringify([[...kv.m], [...bucket.m]]);
const run = (setting: unknown = '1', now = NOW) => runAccountCleanup(setting, now);

describe('the switch', () => {
    test('unset, or anything but "1" and "count", reads and writes nothing', async () => {
        await seed('a@example.com', 800);
        const before = everything();
        const list = vi.spyOn(kv, 'list');
        for (const v of [undefined, '', '0', 'true', 1]) expect(await runAccountCleanup(v, NOW)).toBeNull();
        expect(cleanupMode('1')).toBe('delete');
        expect(list).not.toHaveBeenCalled();
        expect(everything()).toBe(before);
    });

    test('"count" says how many are due and changes nothing, not even a mark', async () => {
        await seed('a@example.com', 800);
        await seed('b@example.com', 10);
        await kv.put('pro:acct:c@example.com', '{}');
        const before = everything();
        const r = (await run('count'))!;
        expect(r).toMatchObject({ addresses: 3, due: 1, deleted: 1, kept: 0, marked: 0 });
        expect(cleanupLog(r)).toContain('1 would be deleted tonight');
        expect(cleanupLog(r)).not.toContain('@');
        expect(everything()).toBe(before);
        expect(calls.every((c) => c.startsWith('GET '))).toBe(true);
    });

    test('"count" leaves out what a real run would keep', async () => {
        for (const e of ['a@example.com', 'b@example.com', 'c@example.com']) await seed(e, 800);
        await kv.put('bill:open:a@example.com', '["cs_1"]');
        SUBS.sub_new = { id: 'sub_new', status: 'active', metadata: { gop_email: 'b@example.com' } };
        const before = everything();
        expect(await run('count')).toMatchObject({ due: 3, deleted: 1, kept: 2 });
        expect(everything()).toBe(before);
    });
});

describe('deleting', () => {
    test.each(['new_state', 'canceled ', 'ACTIVE'])('hold unknown subscription status %s before counting or deleting', async status => {
        const email = 'unknown@example.com';
        await seed(email, 800);
        await kv.put('bill:subs:' + email, JSON.stringify({ sub_gone: { status, at: NOW - 800 * DAY } }));
        const before = left(email);
        for (const mode of ['count', '1']) {
            expect(await run(mode)).toMatchObject({ due: 0, deleted: 0 });
            expect(left(email)).toEqual(before);
            expect(calls).toEqual([]);
        }
    });

    test('a newer subscription view on the direct read keeps the account in both modes', async () => {
        const email = 'view@example.com';
        await seed(email, 800);
        const get = kv.get.bind({ ...kv }); // bulk reads retain the original snapshot
        vi.spyOn(kv, 'get').mockImplementation(async (k, type) => {
            if (k === 'bill:subs:' + email) return { sub_gone: { status: 'canceled', at: NOW - DAY } };
            return get(k, type);
        });
        const before = left(email);
        for (const mode of ['count', '1']) {
            expect(await run(mode)).toMatchObject({ due: 1, kept: 1, deleted: 0 });
            expect(left(email)).toEqual(before);
            expect(calls).toEqual([]);
        }
    });

    test('an ended view missing from the final read prevents cleanup', async () => {
        const email = 'missing@example.com';
        await seed(email, 800);
        await kv.delete('pro:ent:' + email);
        const get = kv.get.bind({ ...kv }); // bulk reads retain the original snapshot
        vi.spyOn(kv, 'get').mockImplementation(async (k, type) => k === 'bill:subs:' + email ? null : get(k, type));
        const before = left(email);
        expect(await run()).toMatchObject({ due: 1, kept: 1, deleted: 0 });
        expect(left(email)).toEqual(before);
    });

    test('ambiguous historical dates hold both grants and planless accounts', async () => {
        const dates = ['2021-2-29', 'Feb 29 2021', '2021/02', 'Mon, 29 Feb 2021 00:00:00 GMT', '2021-02-28T24:00:00Z'];
        for (const [i, date] of dates.entries()) {
            await kv.put('pro:ent:old' + i + '@example.com', JSON.stringify({ tier: 'plus', expires: date }));
            await kv.put('pro:noplan:mark' + i + '@example.com', JSON.stringify(date));
        }
        const before = everything();
        for (const mode of ['count', '1']) {
            expect(await run(mode)).toMatchObject({ due: 0, deleted: 0, unreadable: dates.length * 2 });
            expect(everything()).toBe(before);
            expect(calls).toEqual([]);
        }
    });

    test('bad markers and unreadable sign-ins cannot age a planless account out', async () => {
        await kv.put('pro:noplan:mark@example.com', JSON.stringify('2024-02-31'));
        await kv.put('pro:noplan:signin@example.com', JSON.stringify(iso(NOW - 800 * DAY)));
        await kv.put('pro:acct:signin@example.com', JSON.stringify({ providers: { email: '2024-01-01', google: '2027-02-29' } }));
        const before = everything();
        expect(await run()).toMatchObject({ unreadable: 2, due: 0, deleted: 0, marked: 0 });
        expect(everything()).toBe(before);
        expect(calls).toEqual([]);
    });

    test('a stale bulk read cannot remove a newly renewed invoice plan', async () => {
        const email = 'renewed@example.com';
        await seed(email, 800);
        const get = kv.get.bind(kv);
        const fresh = { tier: 'pro', expires: iso(NOW + DAY) };
        vi.spyOn(kv, 'get').mockImplementation(async (k, type) => {
            if (k === 'pro:ent:' + email) return fresh;
            if (Array.isArray(k)) {
                const rows = await get(k, type);
                if (rows.has('pro:ent:' + email)) rows.set('pro:ent:' + email, { tier: 'pro', expires: iso(NOW - 800 * DAY) });
                return rows;
            }
            return get(k, type);
        });
        await run();
        expect(kv.m.has('pro:ent:' + email)).toBe(true);
        expect(kv.m.has('pro:acct:' + email)).toBe(true);
    });

    test('an account a year past its plan goes whole, its cookies are refused, nobody is mailed, and others are untouched', async () => {
        const cookie = `${PRO_COOKIE}=${await mintProCookie('a@example.com', 'pro-secret', NOW / 1000 - 60)}`;
        expect(await proSessionEmail(cookie, 'pro-secret')).toBe('a@example.com');
        await seed('a@example.com', 400);
        await seed('b@example.com', 300);
        await seed('aa@example.com', 300);   // a name containing the other's
        const others = JSON.stringify([...kv.m].filter(([k]) => /:(b|aa)@/.test(k)));
        expect(await run()).toMatchObject({ addresses: 3, due: 1, deleted: 1, kept: 0 });
        expect([...kv.m.keys()].filter((k) => /:a@example\.com/.test(k) && !k.startsWith('pro:since:'))).toEqual([]);
        expect(JSON.stringify([...kv.m].filter(([k]) => /:(b|aa)@/.test(k)))).toBe(others);
        const h = await sha256Hex('a@example.com');
        const receipt = `entwrite/${h}.json`;
        expect([...bucket.m.keys()].filter((k) => k.includes(h)).sort()).toEqual([`auth/deldone/${h}.json`, receipt]);
        expect(JSON.parse(bucket.m.get(receipt)!.v)).toMatchObject({ until: 0, digest: await sha256Hex('null') });
        expect([...kv.m.keys()].filter((k) => k.startsWith('pro:del:'))).toEqual([]);
        expect(await proSessionEmail(cookie, 'pro-secret')).toBeNull();
        expect(mails).toBe(0);
        expect(calls.every((c) => c.startsWith('GET '))).toBe(true);   // Stripe is only read
    });

    test('12 calendar months to the minute', async () => {
        const end = Date.UTC(2027, 0, 15, 4, 8);
        expect(pastKeep(end, NOW)).toBe(true);
        expect(pastKeep(end + 60_000, NOW)).toBe(false);
        // February 29 ends its year on February 28, not March 1
        const leap = Date.UTC(2028, 1, 29, 12);
        expect(pastKeep(leap, Date.UTC(2029, 1, 28, 12))).toBe(true);
        expect(pastKeep(leap, Date.UTC(2029, 1, 28, 11))).toBe(false);
    });

    test('at most ten a night, and ten that stay kept do not hold up the rest', async () => {
        const kept = Array.from({ length: MAX_DELETIONS }, (_, i) => `a${i}@example.com`);
        for (const e of kept) { await seed(e, 500); await kv.put(`bill:open:${e}`, '["cs_1"]'); }
        for (let i = 0; i < 5; i++) await seed(`z${i}@example.com`, 500);
        let deleted = 0;
        for (let d = 0; d < 3; d++) { const r = (await run('1', NOW + d * DAY))!; deleted += r.deleted; expect(r.deleted + r.kept).toBeLessThanOrEqual(MAX_DELETIONS); }
        expect(deleted).toBe(5);
        expect(left(kept[0]).length).toBeGreaterThan(5);
    });
});

describe('kept', () => {
    test.each(['active', 'past_due', 'unpaid', 'paused'])('Stripe still has a subscription (%s): kept, and not canceled', async (status) => {
        await seed('a@example.com', 800);
        SUBS.sub_new = { id: 'sub_new', status, metadata: { gop_email: 'a@example.com' } };
        const rows = left('a@example.com');
        expect(await run()).toMatchObject({ due: 1, deleted: 0, kept: 1 });
        expect(left('a@example.com')).toEqual(rows);
        expect(calls.every((c) => c.startsWith('GET '))).toBe(true);
        expect([...bucket.m.keys()].some((k) => k.startsWith('chg/lock/'))).toBe(false);   // the lock is dropped
    });

    test.each([[{}], [{ gop_email: 'other@example.com' }]])('the plan row\'s own subscription still bills but names %j: kept', async (metadata) => {
        await seed('a@example.com', 800);
        SUBS.sub_gone = { id: 'sub_gone', status: 'active', metadata };
        expect(await run()).toMatchObject({ due: 1, deleted: 0, kept: 1 });
        expect(left('a@example.com').length).toBeGreaterThan(7);
    });

    test.each([500, 401, 403])('Stripe answers %i: nothing is deleted and the run stops', async (status) => {
        for (const e of ['a@example.com', 'b@example.com']) await seed(e, 800);
        stripeStatus = status;
        const r = (await run())!;
        expect(r).toMatchObject({ due: 2, deleted: 0, error: `Stripe ${status}` });
        expect(cleanupLog(r)).toContain(`stopped early (Stripe ${status})`);
        expect(left('a@example.com').length).toBe(left('b@example.com').length);
        expect(left('a@example.com').length).toBeGreaterThan(7);
    });

    test('no Stripe key: nothing is deleted', async () => {
        await seed('a@example.com', 800);
        delete secrets.STRIPE_SECRET_KEY;
        expect(await run()).toMatchObject({ deleted: 0, error: expect.any(String) });
        expect(left('a@example.com').length).toBeGreaterThan(7);
    });

    test('an open checkout, an email change part-way through, and a plan bought since the list was read', async () => {
        for (const e of ['a@example.com', 'b@example.com', 'c@example.com']) await seed(e, 800);
        await kv.put('bill:open:a@example.com', '["cs_1"]');
        const change = await startEmailChange('b@example.com', 'new@example.com');
        expect(await lockChange('b@example.com', change)).toBe('new');
        const get = kv.get.bind(kv);
        let reads = 0;
        vi.spyOn(kv, 'get').mockImplementation(async (k: any, t?: string) => {
            if (Array.isArray(k) && k.includes('pro:ent:c@example.com') && reads++ > 0) await kv.put('pro:ent:c@example.com', JSON.stringify({ tier: 'plus', expires: iso(NOW + DAY) }));
            return get(k, t);
        });
        expect(await run()).toMatchObject({ due: 3, deleted: 0, kept: 3 });
        const h = await sha256Hex('b@example.com');
        expect(bucket.m.get(`chg/lock/${h}.json`)?.v).toBe(change);   // the change still holds its lock
    });

    test('a read that fails decides nothing', async () => {
        await seed('a@example.com', 800);
        const get = kv.get.bind(kv);
        vi.spyOn(kv, 'get').mockImplementation(async (k: any, t?: string) => { if (Array.isArray(k)) throw new Error('KV'); return get(k, t); });
        expect(await run()).toMatchObject({ unreadable: 1, due: 0, deleted: 0, marked: 0 });
    });

    test('a removal that fails part-way is finished the next night', async () => {
        await seed('a@example.com', 800);
        const del = kv.delete.bind(kv);
        const spy = vi.spyOn(kv, 'delete').mockImplementation(async (k: string) => { if (k.startsWith('pro:filters:')) throw new Error('KV'); return del(k); });
        expect(await run()).toMatchObject({ deleted: 0, error: 'Error' });
        expect(left('a@example.com')).toContain('pro:noplan:a@example.com');   // when the plan ended is still on record
        spy.mockRestore();
        expect(await run('1', NOW + DAY)).toMatchObject({ deleted: 1 });
        expect(left('a@example.com')).toEqual([]);
    });

    test.each(['pro:since:', 'auth/deldone/'])('the rows are gone but %s could not be written: tried again, not forgotten', async (key) => {
        const cookie = `${PRO_COOKIE}=${await mintProCookie('a@example.com', 'pro-secret', NOW / 1000 - 60)}`;
        await seed('a@example.com', 800);
        const store: { put: (...a: any[]) => Promise<any> } = key.startsWith('auth/') ? bucket : kv;
        const put = store.put.bind(store);
        const spy = vi.spyOn(store, 'put').mockImplementation(async (...a: any[]) => { if (a[0].startsWith(key)) throw new Error('down'); return put(...a); });
        expect(await run()).toMatchObject({ deleted: 0, error: 'Error' });
        expect(left('a@example.com')).toEqual(['pro:noplan:a@example.com']);
        spy.mockRestore();
        expect(await run('1', NOW + DAY)).toMatchObject({ due: 1, deleted: 1 });
        expect(left('a@example.com')).toEqual([]);
        expect(await proSessionEmail(cookie, 'pro-secret')).toBeNull();
        expect(bucket.m.has(`auth/deldone/${await sha256Hex('a@example.com')}.json`)).toBe(true);
    });

    test('a plan row that will not go keeps its download counters', async () => {
        await seed('a@example.com', 800);
        const del = kv.delete.bind(kv);
        vi.spyOn(kv, 'delete').mockImplementation(async (k: string) => { if (k.startsWith('pro:ent:')) throw new Error('KV'); return del(k); });
        expect(await run()).toMatchObject({ deleted: 0, error: 'Error' });
        expect(bucket.m.has(`quota/dl/${await sha256Hex('a@example.com')}.json`)).toBe(true);
    });
});

describe('an account with no record of a plan', () => {
    test('its year starts the first night it is seen, or at a later sign-in', async () => {
        await kv.put('plus:teams:a@example.com:nfl', '["1"]');
        await kv.put('pro:acct:b@example.com', JSON.stringify({ providers: { google: iso(NOW).slice(0, 10) } }));
        expect(await run()).toMatchObject({ addresses: 2, due: 0, marked: 2 });
        expect(await run('1', NOW + DAY)).toMatchObject({ marked: 0, due: 0 });
        await kv.put('pro:acct:b@example.com', JSON.stringify({ providers: { google: iso(NOW + 200 * DAY).slice(0, 10) } }));
        expect(await run('1', NOW + 365 * DAY)).toMatchObject({ due: 0 });   // 2028 is a leap year: still a day short
        expect(await run('1', NOW + 366 * DAY)).toMatchObject({ due: 1, deleted: 1 });
        expect(left('a@example.com')).toEqual([]);
        expect(left('b@example.com').length).toBe(2);
    });

    test('an account with only starred players or only alerts is found too', async () => {
        await kv.put('plus:players:a@example.com:nba', '["1"]');
        await kv.put('plus:players:a@example.com:wnba', '["22"]');
        await kv.put('plus:alerts:b@example.com', '{"follows":[],"devices":[]}');
        const before = everything();
        expect(await run('count')).toMatchObject({ addresses: 2, due: 0, marked: 0 });
        expect(everything()).toBe(before);
        expect(await run()).toMatchObject({ addresses: 2, marked: 2 });
        expect(await run('1', NOW + 366 * DAY)).toMatchObject({ due: 2, deleted: 2 });
        expect([...left('a@example.com'), ...left('b@example.com')]).toEqual([]);
    });

    test('a mark that can not be written is counted and logged', async () => {
        await kv.put('plus:teams:a@example.com:nfl', '["1"]');
        vi.spyOn(kv, 'put').mockRejectedValue(new Error('KV'));
        const r = (await run())!;
        expect(r).toMatchObject({ marked: 0, markFailed: 1 });
        expect(cleanupLog(r)).toContain('1 marks not written');
    });

    test('a plan that comes back clears the mark', async () => {
        await kv.put('pro:noplan:a@example.com', JSON.stringify(iso(NOW - 800 * DAY)));
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'plus', expires: iso(NOW + DAY) }));
        expect(await run()).toMatchObject({ due: 0, deleted: 0 });
        expect(left('a@example.com')).toEqual(['pro:ent:a@example.com']);
    });
});

describe('planEnd', () => {
    const view = (o: object) => ({ sub_a: { status: 'canceled', plan: null, periodEnd: null, cancelAtPeriodEnd: false, cancelAt: null, at: 1_000, ...o } });
    test('both parts use the stored entitlement calendar and retain legacy timestamps', () => {
        for (const invalid of ['2024-02-31', '2024', '2024-01']) {
            expect(planEnd({ tier: 'plus', expires: invalid }, null, NOW).state).toBe('unreadable');
            expect(planEnd({ tier: 'pro', expires: iso(5000), plusExpires: invalid }, null, NOW).state).toBe('unreadable');
            expect(noPlanSince(invalid, null)).toBeNull();
        }
        for (const date of ['2024-03-01 00:00:00Z', 'Fri, 01 Mar 2024 00:00:00 GMT']) {
            expect(planEnd({ tier: 'plus', expires: date }, null, NOW)).toEqual({ state: 'ended', at: Date.UTC(2024, 2, 1) });
        }
    });
    test('bad sync times and malformed subscription ends cannot imply an early end', () => {
        for (const patch of [{ status: ' ' }, { at: -1 }, { at: 0 }, { periodEnd: 'soon' }, { cancelAt: false }]) {
            expect(planEnd(null, view({ status: 'active', ...patch }), NOW).state).toBe('unreadable');
        }
    });
    test('uncertain provider records do not fall back to the old mark', () => {
        for (const acct of ['bad', [], { providers: null }, { providers: { google: false } }, { providers: { email: '2021-02-29' } }]) {
            expect(noPlanSince(iso(5000), acct)).toBeNull();
        }
    });
    test('the latest end any row names', () => {
        expect(planEnd({ tier: 'pro', expires: iso(5_000), plusExpires: iso(9_000) }, view({}), NOW)).toEqual({ state: 'ended', at: 9_000 });
        expect(planEnd({ tier: 'plus', expires: iso(5_000) }, view({ at: 12_000 }), NOW)).toEqual({ state: 'ended', at: 12_000 });
        expect(planEnd(null, view({ status: 'active', periodEnd: 60 }), NOW)).toEqual({ state: 'ended', at: 60_000 });
        expect(planEnd(null, view({ periodEnd: NOW }), NOW)).toEqual({ state: 'ended', at: 1_000 });   // canceled early: when it ended, not the period
    });
    test('live, none and unreadable', () => {
        expect(planEnd({ tier: 'pro', expires: iso(5_000), plusExpires: iso(NOW + 1) }, null, NOW).state).toBe('live');
        expect(planEnd(null, view({ status: 'active', periodEnd: NOW / 1000 + 60 }), NOW).state).toBe('live');
        expect(planEnd(null, null, NOW).state).toBe('none');
        expect(planEnd(null, {}, NOW).state).toBe('none');
        for (const ent of ['x', [], {}, { tier: 'pro' }, { tier: 'gold', expires: iso(1) }, { tier: 'pro', expires: 'soon' }, { tier: 'pro', expires: iso(1), plusExpires: 7 }]) {
            expect(planEnd(ent, null, NOW).state).toBe('unreadable');
        }
        for (const v of [[], 'x', { sub_a: null }, view({ at: undefined }), view({ status: 3 })]) expect(planEnd(null, v, NOW).state).toBe('unreadable');
    });
    test('a mark that is no date is no start', () => {
        expect(noPlanSince('soon', null)).toBeNull();
        expect(noPlanSince(iso(5), null)).toBe(5);
    });
});

test('a busy address is kept and the next due account is still processed', async () => {
    await seed('a@example.com', 500);
    await seed('b@example.com', 500);
    await withEntitlementWrites(['a@example.com'], async () => {
        expect(await run()).toMatchObject({ due: 2, deleted: 1, kept: 1 });
    });
    expect(await kv.get('pro:ent:a@example.com')).not.toBeNull();
    expect(await kv.get('pro:ent:b@example.com')).toBeNull();
});
