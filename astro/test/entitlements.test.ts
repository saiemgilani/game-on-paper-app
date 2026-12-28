/**
 * Lane G4: merge-safe writes to the shared Plus/Pro entitlement row (utils/entitlements.ts), in every
 * order the admin form and the Stripe webhook can write them, and what the readers see afterwards.
 */
import { describe, expect, test, vi } from 'vitest';

vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { entitlementParts, grantEntitlement, revokeEntitlement } from '../src/utils/entitlements';
import { mergeEntitlementRows } from '../src/utils/account';
import { POST as entitlementPost } from '../src/pages/admin/api/pro-entitlement';
import { activeEntitlement, activeStoredEntitlement, hasPlus } from '../src/utils/pro';
import { SESSION } from './helpers/memKV';

const NOW = Date.parse('2026-12-06T00:00:00Z');
const d = (days: number) => new Date(NOW + days * 86_400_000).toISOString();

describe("a seat's contract", () => {
    const seat = { tier: 'program', expires: d(40), team: 'State', contract: 'State 2027' };
    test('is kept by a renewal, replaced when given, cleared by an empty one, and only a seat tier has one', () => {
        expect(grantEntitlement(seat, { tier: 'program', expires: d(90) }, { now: NOW })).toMatchObject({ contract: 'State 2027', expires: d(90) });
        expect(grantEntitlement(seat, { tier: 'agency', expires: d(90), contract: 'A 1' }, { now: NOW })).toMatchObject({ tier: 'agency', contract: 'A 1' });
        expect(grantEntitlement(seat, { tier: 'program', expires: d(90), contract: '' }, { now: NOW })).not.toHaveProperty('contract');
        expect(grantEntitlement(seat, { tier: 'pro', expires: d(90) }, { now: NOW })).not.toHaveProperty('contract');
        expect(grantEntitlement(null, { tier: 'pro', expires: d(90), contract: 'x' }, { now: NOW })).not.toHaveProperty('contract');
        // a seat renewed after it ended keeps it too, by the admin's save alone, and its team stays what the save says
        const ended = { ...seat, expires: d(-3) };
        expect(grantEntitlement(ended, { tier: 'program', expires: d(90), team: '' }, { now: NOW })).toEqual({ tier: 'program', expires: d(90), contract: 'State 2027' });
        expect(grantEntitlement(ended, { tier: 'program', expires: d(90), sub: 'sub_x' }, { now: NOW })).not.toHaveProperty('contract');
        // Plus beside it and a move to another address keep it
        expect(grantEntitlement(seat, { tier: 'plus', expires: d(9) }, { now: NOW })).toMatchObject({ contract: 'State 2027', plusExpires: d(9) });
        expect(mergeEntitlementRows(null, seat, NOW)).toMatchObject({ contract: 'State 2027' });
        expect(mergeEntitlementRows({ tier: 'program', expires: d(50), contract: 'State 2027' }, seat, NOW))
            .toEqual({ ...seat, expires: d(50) });
        // A bare row has no contract proof. Copying just the label would allow
        // a retried address move to inherit the old contract's access.
        expect(mergeEntitlementRows({ tier: 'program', expires: d(50) }, seat, NOW))
            .toEqual({ tier: 'program', expires: d(50) });
    });
    test("never reaches a page: the viewer's own entitlement leaves it out", () => {
        expect(activeStoredEntitlement(seat, NOW)).toEqual({ tier: 'program', expires: d(40), team: 'State', addons: [] });
        expect(activeEntitlement(seat, NOW)).not.toHaveProperty('contract');
    });
    test('an explicit change of seat contract drops old team and add-ons unless granted again', () => {
        const current = { ...seat, addons: ['portal'], plusExpires: d(100) };
        const grant = { tier: 'program' as const, expires: d(70), contract: 'Tech 2027' };
        expect(grantEntitlement(current, grant, { now: NOW })).toEqual({ ...grant, plusExpires: d(100) });
        expect(grantEntitlement(current, { ...grant, team: 'Tech', addons: ['dossier'] }, { now: NOW }))
            .toEqual({ ...grant, team: 'Tech', addons: ['dossier'], plusExpires: d(100) });
        expect(grantEntitlement(current, { ...grant, contract: 'STATE  2027' }, { now: NOW }))
            .toMatchObject({ team: 'State', addons: ['portal'] });
    });
    test.each(['program', 'agency'] as const)('explicit %s reassignment or clearing never renews unverified access', tier => {
        const old = { tier, expires: d(10), team: 'State', addons: ['portal'], plusExpires: d(80) };
        const renewal = { tier, expires: d(50) };
        for (const contract of ['', '   ', 'Tech']) {
            const grant = { ...renewal, contract };
            const expected = { ...renewal, plusExpires: d(80), ...(contract.trim() ? { contract } : {}) };
            expect(grantEntitlement(old, grant, { now: NOW })).toEqual(expected);
            expect(grantEntitlement({ ...old, contract: 'State' }, grant, { now: NOW })).toEqual(expected);
        }
        // Admin saves and webhooks that truly omit the contract still renew the same seat.
        expect(grantEntitlement(old, renewal, { now: NOW })).toEqual({ ...old, expires: d(50) });
        expect(grantEntitlement({ ...old, contract: 'State' }, renewal, { now: NOW }))
            .toEqual({ ...old, contract: 'State', expires: d(50) });
    });
    test.each(['agency', 'program'] as const)('switching to %s is never a renewal of the other seat type', tier => {
        const prior = { ...seat, tier: tier === 'agency' ? 'program' : 'agency', addons: ['portal'], plusExpires: d(80) };
        const grant = { tier, expires: d(50) };
        const clean = { ...grant, plusExpires: d(80) };
        for (const expires of [d(-1), d(30)]) {
            const current = { ...prior, expires };
            expect(grantEntitlement(current, grant, { now: NOW })).toEqual(clean);
            expect(grantEntitlement(current, { ...grant, contract: seat.contract }, { now: NOW }))
                .toEqual({ ...clean, contract: seat.contract });
            expect(grantEntitlement(current, { ...grant, team: 'New', addons: ['dossier'] }, { now: NOW }))
                .toEqual({ ...clean, team: 'New', addons: ['dossier'] });
        }
    });
    test.each(['program', 'agency'])('a missing %s contract never authorizes scope on an address merge', tier => {
        const scoped = { tier, expires: d(10), team: 'State', addons: ['portal'] };
        const bare = { tier, expires: d(20) };
        const named = { ...bare, contract: 'Tech' };
        for (const [a, b, expected] of [
            [scoped, named, named],
            [scoped, bare, bare],
            [{ ...scoped, contract: 'Tech' }, bare, bare],
            [{ ...scoped, contract: 'Tech' }, { ...bare, team: 'Tech' }, { ...bare, team: 'Tech' }],
            [named, { ...scoped, expires: d(40) }, { ...scoped, expires: d(40) }],
        ]) {
            expect(mergeEntitlementRows(a, b, NOW)).toEqual(expected);
            expect(mergeEntitlementRows(b, a, NOW)).toEqual(expected);
            expect(mergeEntitlementRows(mergeEntitlementRows(a, b, NOW), a, NOW)).toEqual(expected);
        }
    });
    test.each(['program', 'agency'])('merges %s renewals without borrowing another contract’s access', tier => {
        const prior = { ...seat, tier, addons: ['portal'], plusExpires: d(100) };
        const renewed = { tier, expires: d(90), contract: 'Other 2027' };
        for (const args of [[prior, renewed], [renewed, prior]]) {
            expect(mergeEntitlementRows(args[0], args[1], NOW)).toEqual({ ...renewed, plusExpires: d(100) });
        }
        expect(mergeEntitlementRows(prior, { ...renewed, contract: 'STATE   2027' }, NOW))
            .toMatchObject({ team: 'State', addons: ['portal'] });
        expect(mergeEntitlementRows(prior, { tier, expires: d(90), team: 'Tech' }, NOW))
            .toEqual({ tier, expires: d(90), team: 'Tech', plusExpires: d(100) });
        expect(mergeEntitlementRows({ ...prior, expires: d(-1) }, renewed, NOW)).toEqual({ ...renewed, plusExpires: d(100) });
    });
    test('the admin form stores it on a seat, keeps it when left blank, and drops it on another tier', async () => {
        const day = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10);
        const save = async (fields: Record<string, string>) => {
            const body = new URLSearchParams({ email: 'dee@state.edu', expires: day, action: 'save', ...fields });
            const res: Response = await (entitlementPost as any)({ locals: {}, request: new Request('https://gameonpaper.com/admin/api/pro-entitlement', { method: 'POST', body }) });
            return { said: new URL(res.headers.get('Location')!, 'https://x').searchParams.get('pro'), row: await SESSION.get('pro:ent:dee@state.edu', 'json') };
        };
        expect(await save({ tier: 'program', team: 'State' })).toMatchObject({ said: expect.stringMatching(/no contract recorded$/) });
        expect(await save({ tier: 'program', team: 'State', contract: ' State   2027 ' })).toMatchObject({ said: expect.stringMatching(/, contract State 2027$/), row: { contract: 'State 2027' } });
        expect((await save({ tier: 'program', team: 'State' })).row).toMatchObject({ contract: 'State 2027' });
        const pro = await save({ tier: 'pro', contract: 'State 2027' });
        expect(pro.row).not.toHaveProperty('contract');
        expect(pro.said).not.toContain('contract');
    });
});

describe('grantEntitlement', () => {
    test('Plus onto nothing is a Plus row', () => {
        expect(grantEntitlement(null, { tier: 'plus', expires: d(30) }, { now: NOW })).toEqual({ tier: 'plus', expires: d(30) });
    });

    test('Plus onto a live Pro tier never replaces it: the Plus end date sits beside it', () => {
        const pro = { tier: 'pro', expires: d(10), team: 'X', addons: ['portal'] };
        const row = grantEntitlement(pro, { tier: 'plus', expires: d(365), sub: 'sub_plus' }, { now: NOW });
        expect(row).toEqual({ ...pro, plusExpires: d(365), plusSub: 'sub_plus' });
        expect(activeEntitlement(row, NOW)?.tier).toBe('pro');
    });

    test('Pro onto paid Plus keeps the Plus end date, so Plus survives if Pro ends first', () => {
        const row = grantEntitlement({ tier: 'plus', expires: d(365), sub: 'sub_plus' }, { tier: 'analyst', expires: d(30), sub: 'sub_pro' }, { now: NOW });
        expect(row).toEqual({ tier: 'analyst', expires: d(30), sub: 'sub_pro', plusExpires: d(365), plusSub: 'sub_plus' });
        // while Pro is live it reads as Pro; after it ends, as Plus until the paid date
        expect(activeEntitlement(row, NOW)?.tier).toBe('analyst');
        const later = NOW + 40 * 86_400_000;
        expect(activeEntitlement(row, later)).toBeNull();
        expect(activeStoredEntitlement(row, later)).toMatchObject({ tier: 'plus', expires: d(365) });
        expect(hasPlus(activeStoredEntitlement(row, later))).toBe(true);
        expect(activeStoredEntitlement(row, NOW + 400 * 86_400_000)).toBeNull();
    });

    test('an expired Pro row with live Plus takes a new Plus grant as a Plus row', () => {
        const row = grantEntitlement({ tier: 'pro', expires: d(-1), plusExpires: d(20) }, { tier: 'plus', expires: d(50) }, { now: NOW });
        expect(row).toEqual({ tier: 'plus', expires: d(50) });
    });

    test('a renewal (extend) only moves the expiry forward', () => {
        const plus = { tier: 'plus', expires: d(40), sub: 's' };
        expect(grantEntitlement(plus, { tier: 'plus', expires: d(30), sub: 's' }, { now: NOW, extend: true })!.expires).toBe(d(40));
        expect(grantEntitlement(plus, { tier: 'plus', expires: d(70), sub: 's' }, { now: NOW, extend: true })!.expires).toBe(d(70));
        const pro = { tier: 'pro', expires: d(40), sub: 's', plusExpires: d(90) };
        const back = grantEntitlement(pro, { tier: 'pro', expires: d(10), sub: 's' }, { now: NOW, extend: true })!;
        expect(back.expires).toBe(d(40));
        expect(back.plusExpires).toBe(d(90));
        expect(grantEntitlement(pro, { tier: 'plus', expires: d(60) }, { now: NOW, extend: true })!.plusExpires).toBe(d(90));
    });

    test('without extend (the admin form) an expiry can be corrected downward', () => {
        expect(grantEntitlement({ tier: 'plus', expires: d(40) }, { tier: 'plus', expires: d(5) }, { now: NOW })!.expires).toBe(d(5));
    });

    test('a Pro renewal keeps the team and add-ons sold by invoice; an admin save sets them', () => {
        const pro = { tier: 'program', expires: d(10), team: 'State', addons: ['portal'], sub: 's' };
        expect(grantEntitlement(pro, { tier: 'program', expires: d(40), sub: 's' }, { now: NOW, extend: true }))
            .toEqual({ tier: 'program', expires: d(40), team: 'State', addons: ['portal'], sub: 's' });
        // an admin save sets them, and makes the part hand-made (no sub: no Stripe event ends it)
        expect(grantEntitlement(pro, { tier: 'program', expires: d(40), team: '', addons: [] }, { now: NOW }))
            .toEqual({ tier: 'program', expires: d(40) });
    });

    test('a renewal that lands after the Pro period ended keeps the invoiced team and add-ons', () => {
        const lapsed = { tier: 'program', expires: d(-1), team: 'State', addons: ['portal'], sub: 's' };
        expect(grantEntitlement(lapsed, { tier: 'program', expires: d(30), sub: 's' }, { now: NOW, extend: true }))
            .toEqual({ tier: 'program', expires: d(30), team: 'State', addons: ['portal'], sub: 's' });
    });

    test('an unreadable expiry throws and never overwrites a live date', () => {
        const pro = { tier: 'pro', expires: d(30), sub: 's' };
        for (const bad of [undefined, '', 'soon', 'NaN']) {
            expect(() => grantEntitlement(pro, { tier: 'pro', expires: bad as any, sub: 's' }, { now: NOW, extend: true })).toThrow(RangeError);
        }
    });

    test('an unknown tier throws', () => {
        for (const bad of ['Program', 'gold', undefined]) {
            expect(() => grantEntitlement(null, { tier: bad as any, expires: d(30), sub: 's' }, { now: NOW })).toThrow(RangeError);
        }
    });

    test("an old, unrelated expired row's team and add-ons never carry into a new purchase", () => {
        const old = { tier: 'program', expires: d(-400), team: 'State', addons: ['portal', 'dossier'] };
        expect(grantEntitlement(old, { tier: 'analyst', expires: d(30), sub: 'sub_new' }, { now: NOW, extend: true }))
            .toEqual({ tier: 'analyst', expires: d(30), sub: 'sub_new' });
        const otherSub = { ...old, sub: 'sub_old' };
        expect(grantEntitlement(otherSub, { tier: 'analyst', expires: d(30), sub: 'sub_new' }, { now: NOW, extend: true }))
            .toEqual({ tier: 'analyst', expires: d(30), sub: 'sub_new' });
    });

    test('a card plan never replaces an invoiced Program entered by hand, and cancelling the card leaves it', () => {
        const invoiced = { tier: 'program', expires: d(200), team: 'State', addons: ['portal'] };
        const card = grantEntitlement(invoiced, { tier: 'analyst', expires: d(365), sub: 'sub_card' }, { now: NOW, extend: true });
        expect(card).toEqual({ tier: 'program', expires: d(365), team: 'State', addons: ['portal'] });
        expect(revokeEntitlement(card, 'pro', { now: NOW, sub: 'sub_card' })).toEqual(card);
        // a shorter card period leaves the invoiced date
        expect(grantEntitlement(invoiced, { tier: 'pro', expires: d(30), sub: 'sub_card' }, { now: NOW, extend: true })).toEqual(invoiced);
    });

    test("a hand-made grant is not ended by a Stripe cancel; a Stripe renewal of it makes it Stripe's", () => {
        const stripe = { tier: 'pro', expires: d(30), sub: 'sub_x' };
        const hand = grantEntitlement(stripe, { tier: 'pro', expires: d(90) }, { now: NOW })!;
        expect(hand).toEqual({ tier: 'pro', expires: d(90) });
        expect(revokeEntitlement(hand, 'pro', { now: NOW, sub: 'sub_x' })).toEqual(hand);
        // a renewal short of the hand-made date leaves it hand-made: the cancel can't end time paid otherwise
        const short = grantEntitlement(hand, { tier: 'pro', expires: d(60), sub: 'sub_x' }, { now: NOW, extend: true })!;
        expect(short).toEqual({ tier: 'pro', expires: d(90) });
        expect(revokeEntitlement(short, 'pro', { now: NOW, sub: 'sub_x' })).toEqual(short);
        // one that pays past it makes it Stripe's
        const renewed = grantEntitlement(hand, { tier: 'pro', expires: d(120), sub: 'sub_x' }, { now: NOW, extend: true })!;
        expect(renewed).toEqual({ tier: 'pro', expires: d(120), sub: 'sub_x' });
        expect(revokeEntitlement(renewed, 'pro', { now: NOW, sub: 'sub_x' })).toBeNull();
    });

    test('Plus and Pro from two subscriptions: cancelling one leaves the other, and a replayed cancel changes nothing', () => {
        let row = grantEntitlement(null, { tier: 'analyst', expires: d(30), sub: 'sub_pro' }, { now: NOW, extend: true });
        row = grantEntitlement(row, { tier: 'plus', expires: d(365), sub: 'sub_plus' }, { now: NOW, extend: true });
        expect(row).toEqual({ tier: 'analyst', expires: d(30), sub: 'sub_pro', plusExpires: d(365), plusSub: 'sub_plus' });
        const afterPro = revokeEntitlement(row, 'pro', { now: NOW, sub: 'sub_pro' });
        expect(afterPro).toEqual({ tier: 'plus', expires: d(365), sub: 'sub_plus' });
        expect(revokeEntitlement(afterPro, 'pro', { now: NOW, sub: 'sub_pro' })).toEqual(afterPro);
        expect(revokeEntitlement(afterPro, 'plus', { now: NOW, sub: 'sub_pro' })).toEqual(afterPro);
    });

    test("a new subscription never inherits another's longer paid date as its own", () => {
        const linkPaid = { tier: 'analyst', expires: d(300) };            // a Payment Link sale, entered by hand
        const row = grantEntitlement(linkPaid, { tier: 'pro', expires: d(30), sub: 'sub_new' }, { now: NOW, extend: true });
        expect(row).toEqual({ tier: 'pro', expires: d(300) });
        expect(revokeEntitlement(row, 'pro', { now: NOW, sub: 'sub_new' })).toEqual(row);
        const plus = grantEntitlement({ tier: 'plus', expires: d(300), sub: 'sub_a' }, { tier: 'plus', expires: d(30), sub: 'sub_b' }, { now: NOW, extend: true });
        expect(plus).toEqual({ tier: 'plus', expires: d(300), sub: 'sub_a' });  // still sub_a's: its cancel ends it
    });

    test('the same subscription switching Plus to Pro drops the Plus part (its period was credited)', () => {
        const row = grantEntitlement({ tier: 'plus', expires: d(300), sub: 's' }, { tier: 'pro', expires: d(30), sub: 's' }, { now: NOW });
        expect(row).toEqual({ tier: 'pro', expires: d(30), sub: 's' });
    });

    test('the same subscription switching Pro to Plus ends the Pro part', () => {
        const row = grantEntitlement({ tier: 'analyst', expires: d(30), sub: 's' }, { tier: 'plus', expires: d(30), sub: 's' }, { now: NOW });
        expect(row).toEqual({ tier: 'plus', expires: d(30), sub: 's' });
    });

    test('add-ons are filtered and a Plus part never carries a team or add-ons', () => {
        expect(grantEntitlement(null, { tier: 'pro', expires: d(5), addons: ['portal', 'everything' as any] }, { now: NOW }))
            .toEqual({ tier: 'pro', expires: d(5), addons: ['portal'] });
        expect(grantEntitlement(null, { tier: 'plus', expires: d(5), team: 'X', addons: ['portal'] }, { now: NOW }))
            .toEqual({ tier: 'plus', expires: d(5) });
    });
});

describe('revokeEntitlement', () => {
    const both = { tier: 'pro', expires: d(30), sub: 'sub_pro', plusExpires: d(300), plusSub: 'sub_plus' };

    test('ending Pro leaves the paid Plus', () => {
        expect(revokeEntitlement(both, 'pro', { now: NOW, sub: 'sub_pro' })).toEqual({ tier: 'plus', expires: d(300), sub: 'sub_plus' });
    });

    test('ending Plus leaves the Pro tier', () => {
        expect(revokeEntitlement(both, 'plus', { now: NOW, sub: 'sub_plus' })).toEqual({ tier: 'pro', expires: d(30), sub: 'sub_pro' });
    });

    test("another subscription's event, or one for a hand-made grant, changes nothing", () => {
        expect(revokeEntitlement(both, 'pro', { now: NOW, sub: 'sub_other' })).toEqual(both);
        const manual = { tier: 'program', expires: d(30) };
        expect(revokeEntitlement(manual, 'pro', { now: NOW, sub: 'sub_pro' })).toEqual(manual);
    });

    test('ending the only part empties the row (null = delete)', () => {
        expect(revokeEntitlement({ tier: 'plus', expires: d(5), sub: 's' }, 'plus', { now: NOW, sub: 's' })).toBeNull();
        expect(revokeEntitlement(null, 'plus', { now: NOW, sub: 's' })).toBeNull();
    });
});

describe('the readers', () => {
    test('readers never hand out the Stripe subscription ids, and Pro readers drop plusExpires', () => {
        const row = { tier: 'pro', expires: d(30), sub: 'sub_pro', plusExpires: d(365), plusSub: 'sub_plus' };
        expect(activeStoredEntitlement(row, NOW)).toEqual({ tier: 'pro', expires: d(30), plusExpires: d(365), addons: [] });
        expect(activeEntitlement(row, NOW)).toEqual({ tier: 'pro', expires: d(30), addons: [] });
    });

    test('an existing row without the new fields reads exactly as before', () => {
        expect(activeStoredEntitlement({ tier: 'program', expires: d(5), team: 'X', addons: ['portal', 'bogus'] }, NOW))
            .toEqual({ tier: 'program', expires: d(5), team: 'X', addons: ['portal'] });
        expect(activeStoredEntitlement({ tier: 'plus', expires: d(5) }, NOW)).toEqual({ tier: 'plus', expires: d(5), addons: [] });
    });
});

describe('entitlementParts', () => {
    test('malformed and unknown rows have no parts', () => {
        for (const raw of [null, 'x', {}, { tier: 'platinum', expires: d(5) }, { tier: 'plus' }, { tier: 'pro', expires: 'soon' }]) {
            expect(entitlementParts(raw, NOW)).toEqual({ pro: null, plus: null });
        }
    });

    test('plusExpires on a Plus-tier row is ignored (only a Pro tier carries it)', () => {
        expect(entitlementParts({ tier: 'plus', expires: d(5), plusExpires: d(500) }, NOW).plus).toEqual({ expires: d(5) });
    });
});

describe('the admin form merges through the helper', () => {
    const post = async (fields: [string, string][]) => {
        const { POST } = await import('../src/pages/admin/api/pro-entitlement.ts');
        const form = new FormData();
        for (const [k, v] of fields) form.append(k, v);
        return (POST as any)({ request: new Request('https://gameonpaper.com/admin/api/pro-entitlement', { method: 'POST', body: form }), locals: { preview: true, adminAuthed: true } }) as Promise<Response>;
    };
    const stored = async (email: string) => JSON.parse((await SESSION.get(`pro:ent:${email}`)) as string);

    test('granting plus to a Pro holder keeps Pro and says so', async () => {
        const far = new Date(Date.now() + 90 * 86_400_000).toISOString();
        await SESSION.put('pro:ent:coach@example.edu', JSON.stringify({ tier: 'pro', expires: far }));
        const res = await post([['email', 'coach@example.edu'], ['tier', 'plus'], ['expires', '2099-01-31'], ['action', 'save']]);
        expect(res.status).toBe(303);
        expect(decodeURIComponent(res.headers.get('Location')!)).toContain('kept pro');
        expect(await stored('coach@example.edu')).toEqual({ tier: 'pro', expires: far, plusExpires: '2099-01-31T23:59:59Z' });
    });

    test('remove deletes the whole row, Pro and paid Plus alike', async () => {
        await SESSION.put('pro:ent:both@example.com', JSON.stringify({ tier: 'pro', expires: '2099-01-01T00:00:00Z', plusExpires: '2099-06-30T23:59:59Z' }));
        await post([['email', 'both@example.com'], ['action', 'remove']]);
        expect(await SESSION.get('pro:ent:both@example.com')).toBeNull();
    });

    test("a lookup lists refund/dispute holds on the address's subscriptions; lift-hold keeps it when Stripe can't be read", async () => {
        const { GET } = await import('../src/pages/admin/api/pro-entitlement.ts');
        await SESSION.put('bill:subs:held@example.com', JSON.stringify({ sub_h: { status: 'active', at: 1 }, sub_ok: { status: 'active', at: 1 } }));
        await SESSION.put('bill:hold:sub_h', JSON.stringify({ refunds: ['ch_1'], disputes: [], lost: [], closed: ['dp_0'], refundedAt: 5 }));
        const look = async () => (await (GET as any)({ url: new URL('https://gameonpaper.com/admin/api/pro-entitlement?email=held@example.com') })).json();
        expect((await look()).holds).toEqual({ sub_h: { refunds: ['ch_1'], disputes: [], lost: [], closed: ['dp_0'], refundedAt: 5 } });
        // lifting re-applies the subscription from Stripe (billing.test.ts); unreadable here, so nothing changes
        const res = await post([['email', 'held@example.com'], ['sub', 'sub_h'], ['action', 'lift-hold']]);
        expect(decodeURIComponent(res.headers.get('Location')!)).toContain('error: sub_h not fully applied');
        expect(JSON.parse((await SESSION.get('bill:hold:sub_h')) as string)).toMatchObject({ refunds: ['ch_1'] });
        const loc = async (sub: string) => decodeURIComponent((await post([['email', 'held@example.com'], ['sub', sub], ['action', 'lift-hold']])).headers.get('Location')!);
        expect(await loc('nope')).toContain('error');
        expect(await loc('sub_ok')).toContain('error: sub_ok not fully applied');  // no hold: still re-applied, so it needs Stripe too
    });

    test('granting Pro to a Plus subscriber keeps the Plus end date', async () => {
        await SESSION.put('pro:ent:fan@example.com', JSON.stringify({ tier: 'plus', expires: '2099-06-30T23:59:59Z', sub: 'sub_1' }));
        await post([['email', 'fan@example.com'], ['tier', 'analyst'], ['expires', '2099-01-31'], ['action', 'save']]);
        expect(await stored('fan@example.com')).toEqual({ tier: 'analyst', expires: '2099-01-31T23:59:59Z', plusExpires: '2099-06-30T23:59:59Z', plusSub: 'sub_1' });
    });
});
