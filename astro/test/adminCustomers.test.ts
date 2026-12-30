import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// The /admin Customers tab: its API (pages/admin/api/customers.ts) over an in-memory KV with the API host played
// by a stubbed fetch, and the tab's pure row builders (utils/adminCustomersTab.ts).
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => ({ GOP_INGEST_KEY: 'ingest-key', PYTHON_HTTP_URL: 'https://api.test' } as Record<string, string>)[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { CONTRACT_MAX } from '../src/utils/entitlements';
import { SESSION } from './helpers/memKV';
import { HOLD_READS, POST, READ_CAP } from '../src/pages/admin/api/customers';
import { markEvent } from '../src/resources/billing';
import { customerKey } from '../src/utils/pro';
import {
    CUSTOMER_HEAD, CUSTOMER_PAGE_SIZE, SEAT_HEAD, seatCells, seatsNote, customerCells, listNote, refreshCustomers, signInCells, signInNote, subscriptionPill,
    type CustomerDetail, type CustomerListing, type CustomerRow,
} from '../src/utils/adminCustomersTab';

const DAY = 86_400_000;
const iso = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const OWNER = { adminAuthed: true, adminUser: { user: 'saiem', name: 'Saiem', role: 'owner', source: 'secret' } };
const sub = (over: Record<string, unknown> = {}) => ({ status: 'active', plan: 'gop_pro_monthly', periodEnd: 1_800_000_000, cancelAtPeriodEnd: false, cancelAt: null, customer: 'cus_ann', at: 1, ...over });

/** What the API host answers per endpoint, every URL it was asked for and each POST body. null: it is down. */
let host: Record<string, unknown> | null;
let asked: string[];
let bodies: unknown[];
beforeEach(async () => {
    SESSION.m.clear();
    host = { customers: { setup: true, seen: [], signins: [], recent: [], week: [] }, customer: { setup: true, seen: null, signins: [], errors: [] } };
    asked = [];
    bodies = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        asked.push(url.href);
        if (init?.body) bodies.push(JSON.parse(String(init.body)));
        expect(new Headers(init?.headers).get('X-GOP-Key')).toBe('ingest-key');
        if (!host) throw new Error('down');
        return Response.json(host[url.pathname.split('/').pop()!]);
    });
    await SESSION.put('pro:ent:ann@x.org', JSON.stringify({ tier: 'pro', expires: iso(30), addons: ['portal'], sub: 'sub_ann' }));
    await SESSION.put('bill:subs:ann@x.org', JSON.stringify({ sub_ann: sub(), sub_old: sub({ status: 'canceled', at: 0 }) }));
    await SESSION.put('pro:acct:ann@x.org', JSON.stringify({ name: 'Ann', providers: { email: '2026-12-01', google: '2026-12-09' } }));
    await SESSION.put('pro:cust:ann@x.org', 'cus_ann');
    await SESSION.put('pro:ent:bo@x.org', JSON.stringify({ tier: 'plus', expires: iso(10) }));
    await SESSION.put('pro:ent:cy@y.org', JSON.stringify({ tier: 'analyst', expires: iso(-3), sub: 'sub_cy' }));
    await SESSION.put('bill:subs:cy@y.org', JSON.stringify({ sub_cy: sub({ customer: 'cus_cy' }) }));
    await SESSION.put('bill:hold:sub_cy', JSON.stringify({ refunds: ['ch_1'], disputes: [], lost: [], closed: [], refundedAt: 1 }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The list, asked the way the tab asks: the filter and the page in a POST body (`qs` is only this file's shorthand). */
const list = async (qs = '', locals: unknown = OWNER) => {
    const request = new Request('https://gameonpaper.com/admin/api/customers', { method: 'POST', body: JSON.stringify(Object.fromEntries(new URLSearchParams(qs.slice(1)))) });
    const res: Response = await (POST as any)({ request, locals });
    return { res, body: await res.json() as CustomerListing };
};
const open = async (email: unknown, locals: unknown = OWNER, headers: Record<string, string> = {}) => {
    const request = new Request('https://gameonpaper.com/admin/api/customers', { method: 'POST', body: JSON.stringify({ email }), headers });
    const res: Response = await (POST as any)({ request, locals });
    return { res, body: await res.json() as CustomerDetail };
};

describe('who may read it', () => {
    test('a named owner account; nobody else', async () => {
        expect((await list()).res.status).toBe(200);
        expect((await open('ann@x.org')).res.status).toBe(200);
        for (const locals of [
            {}, { adminUser: OWNER.adminUser },  // a user the middleware never authed
            { adminAuthed: true },  // the shared login: it takes the service account's password
            { adminAuthed: true, adminUser: { user: 'jack', name: 'Jack', role: 'reviewer', source: 'ui' } },
            { adminAuthed: true, adminUser: { user: 'svc:admin', name: 'Service account', role: 'service' } },
        ]) {
            const { res, body } = await list('', locals);
            expect(res.status).toBe(403);
            expect(JSON.stringify(body)).not.toContain('x.org');
            expect((await open('ann@x.org', locals)).res.status).toBe(403);
        }
        expect(asked.length).toBe(2);  // a refused request reads nothing
    });

    test('never cached, and a cross-site POST is refused', async () => {
        expect((await list()).res.headers.get('Cache-Control')).toBe('no-store');
        expect((await open('ann@x.org', OWNER, { origin: 'https://evil.example' })).res.status).toBe(403);
        expect((await open('ann@x.org', OWNER, { origin: 'https://gameonpaper.com' })).res.status).toBe(200);
    });
});

describe('the list', () => {
    test('every entitlement with its tier, Stripe state, holds and sign-in days; counts by live tier', async () => {
        const { body } = await list();
        expect(body).toMatchObject({ ok: true, total: 3, capped: false, matched: 3, page: 1, pages: 1, counts: { pro: 1, plus: 1, expired: 1 } });
        const [ann, bo, cy] = body.rows;
        expect(ann).toMatchObject({ email: 'ann@x.org', tier: 'pro', holds: {}, providers: { google: '2026-12-09' } });
        expect(ann.entitlement).toMatchObject({ addons: ['portal'], sub: 'sub_ann' });
        expect(Object.keys(ann.subs).sort()).toEqual(['sub_ann', 'sub_old']);
        expect(bo).toMatchObject({ email: 'bo@x.org', tier: 'plus', subs: {}, providers: {} });
        expect(cy).toMatchObject({ email: 'cy@y.org', tier: 'expired', holds: { sub_cy: 'refund ch_1' } });
    });

    test('the API host is asked by address in a POST body, never a URL, and its answer is joined back', async () => {
        const [ann, bo, stranger] = ['ann@x.org', 'bo@x.org', 'stranger@z.org'];
        host!.customers = {
            setup: true,
            seen: [{ who: ann, first_seen: 'Tue, 01 Dec 2026 10:00:00 GMT', source: 'entitlement' }],
            signins: [{ who: ann, last_ok: 'Wed, 09 Dec 2026 10:00:00 GMT', failed_7d: 2 }, { who: 'gone@z.org', last_ok: null, failed_7d: 9 }],
            recent: [{ ts: 'x', who: bo, step: 'signin', method: 'email', ok: true, reason: null, ip_net: '203.0.113.0/24' },
                { ts: 'x', who: stranger, step: 'request', method: 'email', ok: false, reason: 'no-entitlement', ip_net: null }],
            week: [{ step: 'signin', method: 'email', ok: true, n: 4 }],
        };
        const { body } = await list();
        expect(asked).toEqual(['https://api.test/gop/admin/customers']);
        expect(bodies).toEqual([{ who: 'ann@x.org,bo@x.org,cy@y.org' }]);
        expect(body.rows[0]).toMatchObject({ firstSeen: 'Tue, 01 Dec 2026 10:00:00 GMT', lastSignIn: 'Wed, 09 Dec 2026 10:00:00 GMT', failed7d: 2 });
        expect(body.rows[1]).toMatchObject({ firstSeen: null, lastSignIn: null, failed7d: 0 });
        expect(body.signin?.recent.map((r) => r.email)).toEqual(['bo@x.org', null]);
        expect(body.signin).toMatchObject({ setup: true, week: [{ n: 4 }] });
    });

    test('filters by address and by tier; a page past the end is the last page', async () => {
        expect((await list('?q=X.ORG')).body.rows.map((r) => r.email)).toEqual(['ann@x.org', 'bo@x.org']);
        expect((await list('?tier=expired')).body).toMatchObject({ matched: 1, total: 3, rows: [{ email: 'cy@y.org' }] });
        expect((await list('?q=nobody')).body).toMatchObject({ matched: 0, pages: 1, page: 1, rows: [] });
        for (let i = 0; i < 2 * CUSTOMER_PAGE_SIZE; i++) await SESSION.put(`pro:ent:p${String(i).padStart(3, '0')}@z.org`, JSON.stringify({ tier: 'plus', expires: iso(5) }));
        const second = (await list('?page=2')).body;
        expect(second).toMatchObject({ total: 103, pages: 3, page: 2, counts: { plus: 101 } });
        expect(second.rows).toHaveLength(CUSTOMER_PAGE_SIZE);
        expect((await list('?page=99')).body).toMatchObject({ page: 3 });
        expect((await list('?page=abc')).body).toMatchObject({ page: 1 });
    });

    test('an expired seat with continuing Plus access does not count as an active contract seat', async () => {
        await SESSION.put('pro:ent:ann@x.org', JSON.stringify({
            tier: 'program', expires: iso(-1), plusExpires: iso(6), contract: 'State 2027',
        }));
        await SESSION.put('pro:ent:bo@x.org', JSON.stringify({ tier: 'agency', expires: iso(5), contract: '   ' }));
        const { body } = await list('');
        expect(body.seats).toMatchObject([
            { email: 'ann@x.org', live: false, contract: 'State 2027' },
            { email: 'bo@x.org', live: true, contract: '' },
        ]);
        expect(seatsNote(body)).toContain('1 seat held now, 1 ended. By contract: State 2027 (0).');
    });

    test('a shared name flags conflicting active seat scopes even outside the current filter', async () => {
        const seat = async (name: string, tier: string, team: string, days = 7) =>
            SESSION.put('pro:ent:' + name + '@x.org', JSON.stringify({ tier, team, expires: iso(days), contract: name === 'ann' ? 'State 2027' : 'STATE  2027' }));
        await seat('ann', 'program', 'State');
        await seat('bo', 'program', ' STATE ');
        await seat('cee', 'agency', 'Agency', -1);
        const note = async () => seatsNote((await list('?q=absent')).body);
        expect(await note()).not.toContain('Check active seats');
        await seat('bo', 'program', 'State', 30);
        expect(await note()).toContain('different end dates under the same contract (State 2027)');
        await seat('bo', 'program', '');
        expect(await note()).toContain('Missing organization on some active seats for State 2027 (1 of 2).');
        expect(await note()).not.toContain('different tiers or organizations');
        expect(await note()).not.toContain('different end dates');
        await seat('ann', 'program', '   ');
        expect(await note()).toContain('No organization is recorded for any active seat on State 2027.');
        await seat('ann', 'program', 'State');
        expect(await note()).not.toContain('No organization is recorded');
        await seat('bo', 'program', 'Other');
        expect(await note()).toContain('different tiers or organizations');
        expect(await note()).not.toContain('Missing organization');
        await seat('bo', 'agency', 'State');
        expect(await note()).toContain('Check active seats');
    });

    test('organization cells agree with the contract summary on blank and padded labels', async () => {
        for (const [name, team] of [['ann', ' \t '], ['bo', ' State   College ']]) {
            await SESSION.put('pro:ent:' + name + '@x.org', JSON.stringify({
                tier: 'program', expires: iso(3), team, contract: 'State 2027',
            }));
        }
        const { body } = await list('?q=absent');
        expect(seatsNote(body)).toContain('Missing organization on some active seats for State 2027 (1 of 2).');
        expect(body.seats.map(s => seatCells(s)[2])).toEqual(['—', 'State College']);
    });

    test('legacy rows group by the effective entitlement contract, including an ended seat', async () => {
        const contract = 'A'.repeat(CONTRACT_MAX);
        for (const [name, days] of [['ann', 3], ['bo', 3], ['cee', -2]] as const) {
            await SESSION.put('pro:ent:' + name + '@x.org', JSON.stringify({
                tier: 'program', expires: iso(days), team: name === 'ann' ? 'State' : 'South', contract: contract + name,
            }));
        }
        const { body } = await list('?q=absent');
        expect(body.seats.map(s => s.contract)).toEqual([contract, contract, contract]);
        expect(seatsNote(body)).toContain(contract + ' (2)');
        expect(seatsNote(body)).toContain('different tiers or organizations');
    });

    test('legacy spacing cannot hide a scope conflict at the contract length limit', async () => {
        const prefix = 'x'.repeat(CONTRACT_MAX - 2);
        const contract = prefix + ' Y';
        for (const [name, label] of [['ann', contract], ['bo', ' ' + contract], ['cee', prefix + '   Y']]) {
            await SESSION.put('pro:ent:' + name + '@x.org', JSON.stringify({
                tier: 'program', expires: iso(3), team: name === 'ann' ? 'State' : 'South', contract: label,
            }));
        }
        const { body } = await list('?q=absent');
        expect(body.seats.map(s => s.contract)).toEqual([contract, contract, contract]);
        expect(seatsNote(body)).toContain(contract + ' (3)');
        expect(seatsNote(body)).toContain('different tiers or organizations');
    });

    test('contract review compares effective add-ons across all live seats, ignoring order and duplicates', async () => {
        const seat = (name: string, addons: string[], days = 5) => SESSION.put('pro:ent:' + name + '@x.org',
            JSON.stringify({ tier: 'program', team: 'State', expires: iso(days), contract: 'State 2027', addons }));
        await seat('ann', ['portal', 'dossier']);
        await seat('bo', ['dossier', 'unknown', 'portal', 'portal']);
        await seat('cee', ['portal'], -1);
        const read = async () => (await list('?q=absent')).body;
        const before = await read();
        expect(seatsNote(before)).not.toContain('different add-ons');
        expect(seatCells(before.seats[1]).at(-1)).toBe('portal, dossier');
        expect(seatCells(before.seats[2]).at(-1)).toBe('—');
        const legacy = { ...before.seats[1], addons: undefined };
        expect(seatCells(legacy).at(-1)).toBe('Unknown');
        expect(seatsNote({ ...before, seats: [before.seats[0], legacy] })).not.toContain('different add-ons');
        await seat('bo', []);
        expect(seatsNote(await read())).toContain('different add-ons under the same contract (State 2027)');
    });

    test('who holds a Program or Agency seat, under which contract: every one, whatever the page or filter shows', async () => {
        await SESSION.put('pro:ent:dee@state.edu', JSON.stringify({ tier: 'program', expires: iso(90), team: 'State', contract: 'State 2027' }));
        await SESSION.put('pro:ent:abe@state.edu', JSON.stringify({ tier: 'program', expires: iso(90), team: 'State', contract: 'state  2027' }));
        await SESSION.put('pro:ent:gus@agency.com', JSON.stringify({ tier: 'agency', expires: iso(-2), team: 'Big Agency', contract: 'Agency 1' }));
        await SESSION.put('pro:ent:hal@agency.com', JSON.stringify({ tier: 'agency', expires: iso(60) }));
        const { body } = await list('?q=ann');
        expect(body.rows.map((r) => r.email)).toEqual(['ann@x.org']);
        expect(body.seats.map((s) => [s.contract, s.email, s.live])).toEqual([
            ['Agency 1', 'gus@agency.com', false], ['state 2027', 'abe@state.edu', true], ['State 2027', 'dee@state.edu', true], ['', 'hal@agency.com', true]]);
        expect(seatsNote(body)).toBe('3 seats held now, 1 ended. By contract: Agency 1 (0), state 2027 (2). 1 has no contract recorded: save the seat again under Overview with one, and with its team and add-ons.');
        expect(seatsNote({ seats: [], seatsUnread: 2, capped: true })).toBe('2 stored rows could not be read, so a seat may be missing here. The list is capped, so a seat past it is not shown.');
        for (const s of body.seats) expect(seatCells(s)).toHaveLength(SEAT_HEAD.length);
        expect(seatCells(body.seats[3])[1]).toEqual([{ label: 'none recorded', cls: 'warn' }]);
        expect(seatCells(body.seats[0])[4]).toEqual([{ label: `ended ${iso(-2).slice(0, 10)}`, cls: 'crit' }]);
    });

    test('past the cap the list covers the first READ_CAP addresses and says so', async () => {
        for (let i = 0; i < READ_CAP; i++) await SESSION.put(`pro:ent:z${i}@z.org`, JSON.stringify({ tier: 'plus', expires: iso(5) }));
        expect((await list()).body).toMatchObject({ capped: true, total: READ_CAP, pages: READ_CAP / CUSTOMER_PAGE_SIZE });
    });

    test('the API host down, its database down, or the log not set up: the KV half still lists', async () => {
        host!.customers = { setup: false, seen: [], signins: [], recent: [], week: [] };
        expect((await list()).body).toMatchObject({ total: 3, signin: { setup: false, recent: [] } });
        host!.customers = { setup: null, seen: [], signins: [], recent: [], week: [] };  // it could not ask its database
        expect((await list()).body).toMatchObject({ total: 3, signin: null });
        host!.customer = { setup: null, seen: null, signins: [], errors: [] };
        expect((await open('ann@x.org')).body).toMatchObject({ tier: 'pro', signin: null });
        host = null;
        const { res, body } = await list();
        expect(res.status).toBe(200);
        expect(body).toMatchObject({ total: 3, signin: null });
        expect(body.rows).toHaveLength(3);
    });
});

describe('one customer', () => {
    test('the row, subscriptions, holds, account and the log; errors asked for by key', async () => {
        host!.customer = { setup: true, seen: { first_seen: 'Tue, 01 Dec 2026 10:00:00 GMT', source: 'signin' },
            signins: [{ ts: 'x', step: 'signin', method: 'google', ok: false, reason: 'no-entitlement', ip_net: null }],
            errors: [{ ts: 'x', service: 'client', level: 'error', message: 'boom', path: '/pro' }] };
        const { body } = await open(' Cy+tag@Y.org ');
        expect(body).toMatchObject({ ok: true, email: 'cy@y.org', tier: 'expired', holds: { sub_cy: 'refund ch_1' }, customers: ['cus_cy'], name: null });
        expect(body.signin).toMatchObject({ setup: true, firstSeen: 'Tue, 01 Dec 2026 10:00:00 GMT', signins: [{ reason: 'no-entitlement' }], errors: [{ message: 'boom' }] });
        expect(asked).toEqual(['https://api.test/gop/admin/customer']);
        expect(bodies).toEqual([{ who: 'cy@y.org', key: await customerKey('cy@y.org') }]);
        const ann = (await open('ann@x.org')).body;
        expect(ann).toMatchObject({ tier: 'pro', name: 'Ann', providers: { email: '2026-12-01' }, customers: ['cus_ann'], holds: {} });
    });

    test('an address with no row still opens; not an address is a 400', async () => {
        expect((await open('nobody@z.org')).body).toMatchObject({ ok: true, tier: null, entitlement: null, subs: {}, events: [] });
        for (const bad of ['not an address', '', 7, null]) expect((await open(bad)).res.status).toBe(400);
        const notJson = new Request('https://gameonpaper.com/admin/api/customers', { method: 'POST', body: 'email=ann@x.org' });
        expect(((await (POST as any)({ request: notJson, locals: OWNER })) as Response).status).toBe(400);
        const big = new Request('https://gameonpaper.com/admin/api/customers', { method: 'POST', body: JSON.stringify({ email: `${'a'.repeat(2000)}@x.org` }) });
        expect(((await (POST as any)({ request: big, locals: OWNER })) as Response).status).toBe(413);
    });

    test('its stored webhook events: by the key\'s metadata, or by the ids in an older event\'s text', async () => {
        await markEvent('evt_3', 'customer.subscription.updated: sub_ann active: pro to 2027-01-01', { object: 'subscription', id: 'sub_ann', customer: 'cus_ann' });
        await markEvent('evt_4', 'invoice.paid: applied', { object: 'invoice', id: 'in_1', customer: { id: 'cus_ann' }, subscription: 'sub_x' });
        await markEvent('evt_5', 'customer.subscription.updated: sub_cy active', { object: 'subscription', id: 'sub_cy', customer: 'cus_cy' });
        await markEvent('evt_6', 'charge.dispute.created: sub_ann held', { object: 'dispute', id: 'dp_1', charge: 'ch_9' });  // names no customer
        await SESSION.put('bill:evt:evt_1', 'customer.subscription.created: sub_ann active: pro to 2026-12-31');  // before the metadata
        await SESSION.put('bill:evt:evt_2', 'customer.subscription.created: sub_other active');
        expect((await SESSION.list({ prefix: 'bill:evt:evt_3' })).keys[0].metadata).toMatchObject({ c: 'cus_ann', s: 'sub_ann' });
        expect((await SESSION.list({ prefix: 'bill:evt:evt_4' })).keys[0].metadata).toMatchObject({ c: 'cus_ann', s: 'sub_x' });
        const { events } = (await open('ann@x.org')).body;
        expect(events.map((e) => e.id).sort()).toEqual(['evt_1', 'evt_3', 'evt_4', 'evt_6']);
        expect(events.find((e) => e.id === 'evt_3')).toMatchObject({ text: expect.stringContaining('pro to 2027-01-01'), at: expect.any(Number) });
        expect((await open('cy@y.org')).body.events.map((e) => e.id)).toEqual(['evt_5']);
    });

    test('the newest events by time, not by the order the keys list in', async () => {
        // event ids are random: the times are a shuffle of the key order, so neither the first keys nor the last are the newest
        const id = (i: number) => `evt_${String(i).padStart(3, '0')}`, at = (i: number) => 1_000_000 + (i * 37) % 205;
        for (let i = 0; i < 205; i++) await SESSION.put(`bill:evt:${id(i)}`, `invoice.paid ${i}`, { metadata: { c: 'cus_ann', at: at(i) } });
        const newest = [...Array(205).keys()].sort((a, b) => at(b) - at(a)).slice(0, 100).map(id);
        expect(newest).toEqual(expect.arrayContaining([id(3), id(4), id(203), id(204)]));  // from both ends of the listing
        expect((await open('ann@x.org')).body.events.map((e) => e.id)).toEqual(newest);
    });

    test('an event stored before the metadata existed is dated from its expiry', async () => {
        // the real binding lists each key's expiry (unix s); the in-memory one keeps it and does not list it
        const real = SESSION.list.bind(SESSION);
        vi.spyOn(SESSION, 'list').mockImplementation(async (o) => {
            const r = await real(o);
            return { ...r, keys: r.keys.map((k) => ({ ...k, expiration: Math.floor((SESSION.m.get(k.name)!.exp ?? 0) / 1000) || undefined })) };
        });
        await SESSION.put('bill:evt:evt_old', 'customer.subscription.created: sub_ann active', { expirationTtl: 86_400 });  // a day left of its 30
        const [event] = (await open('ann@x.org')).body.events;
        expect(event.id).toBe('evt_old');
        expect(Math.abs(event.at! - (Date.now() - 29 * DAY))).toBeLessThan(5000);
    });

    test('holds: read for every shown subscription when the hold listing is cut or fails, and never past the budget', async () => {
        const cy = async () => (await list('?q=cy')).body.rows[0].holds;
        expect(await cy()).toEqual({ sub_cy: 'refund ch_1' });
        // 1,000 other holds list first: the listing is cut before sub_cy, so it is no longer trusted as the whole index
        const hold = SESSION.m.get('bill:hold:sub_cy')!;
        SESSION.m.delete('bill:hold:sub_cy');
        for (let i = 0; i < 1000; i++) SESSION.m.set(`bill:hold:sub_a${i}`, hold);
        SESSION.m.set('bill:hold:sub_cy', hold);
        expect(await cy()).toEqual({ sub_cy: 'refund ch_1' });
        // the budget: a page whose subscriptions need more reads than HOLD_READS stops there
        for (let c = 0; c < 20; c++) {
            await SESSION.put(`pro:ent:h${c}@h.org`, JSON.stringify({ tier: 'plus', expires: iso(5) }));
            await SESSION.put(`bill:subs:h${c}@h.org`, JSON.stringify(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`sub_a${c * 10 + i}`, sub()]))));
        }
        const gets = vi.spyOn(SESSION, 'get');
        const { rows, holdsPartial } = (await list('?q=@h.org')).body;
        expect(rows).toHaveLength(20);
        expect(holdsPartial).toBe(true);  // and the tab says so above the list
        expect(listNote({ capped: false, holdsPartial, total: 20 })).toMatch(/Not every hold/);
        expect(listNote({ capped: false, holdsPartial: false, total: 20 })).toBe('');
        expect(rows.flatMap((r) => Object.keys(r.holds))).toHaveLength(HOLD_READS);
        expect(gets.mock.calls.filter(([k]) => String(k).startsWith('bill:hold:'))).toHaveLength(HOLD_READS);
    });

    test('a row KV could not read says so, in the list and on its own page: not expired, not missing', async () => {
        const real = SESSION.get.bind(SESSION);
        vi.spyOn(SESSION, 'get').mockImplementation(async (k, t) => { if (k === 'pro:ent:ann@x.org') throw new Error('kv'); return real(k, t); });
        const { body } = await list();
        expect(body.counts).toEqual({ unreadable: 1, plus: 1, expired: 1 });
        expect(body.rows.find((r) => r.email === 'ann@x.org')).toMatchObject({ tier: 'unreadable', entitlement: null });
        expect((await open('ann@x.org')).body).toMatchObject({ ok: true, tier: 'unreadable', entitlement: null });
    });

    test('customers are read 100 to a KV read; a failed batch is read again a row at a time', async () => {
        const real = SESSION.get.bind({ ...SESSION }) as any;  // a copy: the fake's bulk read calls its own get, which is not a read the route made
        const reads: unknown[] = [];
        const get = vi.spyOn(SESSION, 'get').mockImplementation(async (k: any, t: any) => { reads.push(k); return real(k, t); });
        expect((await list()).body.counts).toMatchObject({ pro: 1, plus: 1, expired: 1 });
        const ent = (k: unknown) => String(Array.isArray(k) ? k[0] : k).startsWith('pro:ent:');
        expect(reads.filter(ent)).toEqual([['pro:ent:ann@x.org', 'pro:ent:bo@x.org', 'pro:ent:cy@y.org']]);
        get.mockImplementation(async (k: any, t: any) => { if (Array.isArray(k) || k === 'pro:ent:ann@x.org') throw new Error('kv'); return real(k, t); });
        expect((await list()).body.counts).toMatchObject({ unreadable: 1, plus: 1, expired: 1 });
    });
});

describe('the tab\'s rows', () => {
    const row = (over: Partial<CustomerRow> = {}): CustomerRow => ({
        email: 'ann@x.org', tier: 'pro', entitlement: { tier: 'pro', expires: '2027-01-15T23:59:59.000Z', addons: ['portal'], team: 'State', plusExpires: '2027-03-01T00:00:00.000Z' },
        subs: { sub_ann: sub() as any, sub_old: sub({ status: 'canceled' }) as any }, holds: {}, providers: { email: '2026-12-01', google: '2026-12-09' },
        firstSeen: 'Tue, 01 Dec 2026 10:00:00 GMT', lastSignIn: null, failed7d: 0, ...over,
    });

    test('a customer: tier and extras, expiry, running subscriptions, first seen, the latest sign-in day', () => {
        const cells = customerCells(row());
        expect(cells).toHaveLength(CUSTOMER_HEAD.length);
        expect(cells).toEqual(['ann@x.org',
            [{ label: 'pro', cls: 'good' }, { label: 'portal, team State, plus to 2027-03-01', cls: 'muted' }],
            '2027-01-15', [{ label: 'gop_pro_monthly active', cls: 'good' }], '2026-12-01', [{ label: '2026-12-09 (google)', cls: 'muted' }]]);
    });

    test('expired, held, ended-only, by hand, failed sign-ins', () => {
        const held = customerCells(row({ tier: 'expired', holds: { sub_old: 'refund ch_1' }, failed7d: 3, providers: {}, firstSeen: null }));
        expect(held[1]).toEqual([{ label: 'pro (expired)', cls: 'crit' }, { label: 'portal, team State, plus to 2027-03-01', cls: 'muted' }]);
        expect(held[3]).toEqual([{ label: 'gop_pro_monthly active', cls: 'good' }, { label: 'gop_pro_monthly canceled · held: refund ch_1', cls: 'crit' }]);
        expect(held.slice(4)).toEqual(['—', [{ label: '—', cls: 'muted' }, { label: '3 failed in 7 days', cls: 'warn' }]]);
        expect(customerCells(row({ subs: { sub_old: sub({ status: 'canceled' }) as any } }))[3]).toEqual([{ label: 'gop_pro_monthly canceled', cls: 'crit' }]);
        expect(customerCells(row({ subs: {}, entitlement: null, tier: 'expired' })).slice(1, 4))
            .toEqual([[{ label: 'no tier (expired)', cls: 'crit' }], '—', [{ label: 'none (entered by hand)', cls: 'muted' }]]);
        expect(subscriptionPill(sub({ cancelAtPeriodEnd: true }) as any).label).toBe('gop_pro_monthly active, ends 2027-01-15');
        expect(subscriptionPill(sub({ status: 'past_due', plan: null }) as any)).toEqual({ label: 'no plan past_due', cls: 'warn' });
        expect(customerCells(row({ tier: 'unreadable', entitlement: null }))[1]).toEqual([{ label: 'unreadable', cls: 'warn' }]);
        // Plus that outlasts the Pro part it came with: the live tier's own end, not the stored row's
        expect(customerCells(row({ tier: 'plus', access: '2027-03-01T00:00:00.000Z' }))[2]).toBe('2027-03-01');
        // the log's sign-in when it is later than the account's own record (whose write can fail); else the account's
        expect(customerCells(row({ lastSignIn: 'Thu, 10 Dec 2026 10:00:00 GMT' }))[5]).toEqual([{ label: '2026-12-10', cls: 'muted' }]);
        expect(customerCells(row({ lastSignIn: 'Tue, 08 Dec 2026 10:00:00 GMT' }))[5]).toEqual([{ label: '2026-12-09 (google)', cls: 'muted' }]);
        // a capped list did not read every customer: a key with no address is unmatched, not a stranger
        const stray = { ts: 'x', who: 'stray@z.org', email: null, step: 'signin', method: 'email', ok: true, reason: null, ip_net: null } as any;
        expect(signInCells(stray)[1]).toBe('stray@z.org (not a customer)');
        expect(signInCells(stray, true, true)[1]).toBe('stray@z.org (unmatched)');
        // only ended subscriptions: the one whose period ended last, wherever it sits in the stored object
        const ended = { sub_a: sub({ status: 'canceled', plan: 'older', periodEnd: 1_700_000_000 }), sub_b: sub({ status: 'canceled', plan: 'newer', periodEnd: 1_750_000_000 }) } as any;
        expect(customerCells(row({ subs: ended }))[3]).toEqual([{ label: 'newer canceled', cls: 'crit' }]);
    });

    test('a sign-in attempt, and the log\'s state in a sentence', () => {
        const base = { ts: 'Wed, 09 Dec 2026 10:05:00 GMT', step: 'signin', method: 'google', ok: true, reason: null, ip_net: '203.0.113.0/24' };
        expect(signInCells({ ...base, email: 'ann@x.org' })).toEqual(['2026-12-09 10:05', 'ann@x.org', 'sign-in', 'google', [{ label: 'signed in', cls: 'good' }], '203.0.113.0/24']);
        expect(signInCells({ ...base, step: 'request', ok: false, reason: 'no-entitlement', who: 'x@y.org', ip_net: null }))
            .toEqual(['2026-12-09 10:05', 'x@y.org (not a customer)', 'link request', 'google', [{ label: 'no-entitlement', cls: 'warn' }], '—']);
        expect(signInCells({ ...base, ok: false, reason: 'send-failed' }, false)).toEqual(['2026-12-09 10:05', 'sign-in', 'google', [{ label: 'send-failed', cls: 'crit' }], '203.0.113.0/24']);
        expect(signInNote(null)).toContain('did not answer');
        expect(signInNote({ setup: false, week: [], recent: [] })).toContain('python/sql/2026-12-11_signin_log.sql');
        expect(signInNote({ setup: true, recent: [], week: [
            { step: 'signin', method: 'email', ok: true, n: 4 }, { step: 'signin', method: 'google', ok: true, n: 2 }, { step: 'signin', method: 'email', ok: false, n: 1 },
            { step: 'request', method: 'email', ok: true, n: 5 }, { step: 'request', method: 'email', ok: false, n: 3 },
        ] })).toBe('Last 7 days: 6 sign-ins, 1 failed; 5 links sent, 3 link requests refused.');
    });
});

describe('the tab\'s loads', () => {
    test('a first load that fails is not repeated by the page timer; the tab\'s own controls ask again', async () => {
        vi.stubGlobal('document', { getElementById: () => null });
        const fetched = vi.fn(async () => { throw new Error('down'); });
        vi.stubGlobal('fetch', fetched);
        await refreshCustomers();
        await refreshCustomers();  // the timer's call
        expect(fetched).toHaveBeenCalledTimes(1);
        await refreshCustomers(true);
        expect(fetched).toHaveBeenCalledTimes(2);
    });

    test('an answer to an earlier ask never replaces a later one', async () => {
        const note = { textContent: '', hidden: true };
        vi.stubGlobal('document', { getElementById: (id: string) => (id === 'cust-note' ? note : null) });
        const answers: ((r: Response) => void)[] = [];
        vi.stubGlobal('fetch', () => new Promise<Response>((r) => { answers.push(r); }));
        const first = refreshCustomers(true), second = refreshCustomers(true);
        answers[1](Response.json({ ok: false, error: 'second' }));
        await second;
        answers[0](Response.json({ ok: false, error: 'first' }));
        await first;
        expect(note.textContent).toBe('second');
    });
});

