import { expect, test } from 'vitest';
import { planEnd } from '../src/utils/accountCleanup';
import { mergeEntitlementRows } from '../src/utils/account';
import { entitlementParts, grantEntitlement, revokeEntitlement, PRO_TIERS } from '../src/utils/entitlements';
import { BBALL_PLUS_FLAGS, BBALL_PRO_FLAGS, isFeatureEnabled, isPlusClosed } from '../src/features/flags/resolve';
import { activeEntitlement, activeStoredEntitlement, proAllows } from '../src/utils/pro';
import { seatsOf } from '../src/utils/seatRecord';

const now = Date.parse('2027-01-01');
const expires = '2028-02-29T00:00:00Z';
const plusExpires = '2028-03-01';
const paid = { tier: 'program', expires, plusExpires, addons: ['portal'], contract: 'Local seat' };

test('unreadable dates cannot extend a paid renewal or open access by rolling over', () => {
    for (const bad of ['2027-02-29', '2027-04-31T01:00:00Z', '2027-02', '2028', '2028-01-32']) {
        expect(() => grantEntitlement(paid, { tier: 'program', expires: bad }, { now, extend: true })).toThrow(RangeError);
        expect(entitlementParts({ ...paid, expires: bad }, now)).toEqual({ pro: null, plus: { expires: plusExpires } });
        expect(entitlementParts({ ...paid, plusExpires: bad }, now).plus).toBeNull();
    }
    const offset = '2028-02-29T23:59:00-05:00';
    expect(activeEntitlement({ ...paid, expires: offset }, Date.parse(offset) - 1)?.tier).toBe('program');
    expect(activeEntitlement({ ...paid, expires: offset }, Date.parse(offset))).toBeNull();
});

test.each(['2028-02-29 23:59:59+00', 'Tue, 29 Feb 2028 23:59:59 GMT'])(
    'legacy timestamp %s survives account and subscription transitions', legacy => {
        const row = { ...paid, expires: legacy, sub: 'sub_pro', plusSub: 'sub_plus' };
        const at = Date.parse(legacy);
        expect(planEnd(row, null, now)).toEqual({ state: 'live' });
        expect(activeStoredEntitlement(row, at - 1)?.tier).toBe('program');
        expect(activeStoredEntitlement(row, at)?.tier).toBe('plus');
        expect(seatsOf([{ email: 'local', raw: row }], now)[0].live).toBe(true);
        expect(mergeEntitlementRows(row, { ...paid, sub: 'sub_pro' }, now)?.expires).toBe(legacy);
        const renewal = grantEntitlement(row, { tier: 'program', expires, sub: 'sub_pro' }, { now, extend: true });
        expect(renewal?.expires).toBe(legacy);
        expect(revokeEntitlement(row, 'plus', { now, sub: 'sub_plus' })?.expires).toBe(legacy);
        expect(() => grantEntitlement(null, { tier: 'program', expires: legacy }, { now })).toThrow(RangeError);
    });

test('seat records, renewals and page permissions agree on each distinct sold add-on', () => {
    const row = { ...paid, addons: ['portal', 'portal', 'unknown', 'dossier', 'portal'] };
    const renewed = grantEntitlement(row, { tier: 'program', expires }, { now, extend: true });
    expect(renewed?.addons).toEqual(['portal', 'dossier']);
    expect(activeEntitlement(row, now)?.addons).toEqual(seatsOf([{ email: 'local', raw: row }], now)[0].addons);
});

test('a separately paid Plus tail keeps basketball depth and loses Pro markets at the exact boundary', () => {
    const flagOverrides = Object.fromEntries(['gop-plus', ...BBALL_PLUS_FLAGS, ...BBALL_PRO_FLAGS].map(flag => [flag, true]));
    for (const time of [Date.parse(expires) - 1, Date.parse(expires), Date.parse(plusExpires)]) {
        const locals = { flagOverrides, plus: activeStoredEntitlement(paid, time), pro: activeEntitlement(paid, time) };
        for (const flag of BBALL_PLUS_FLAGS) expect(isFeatureEnabled(flag, locals), flag).toBe(time < Date.parse(plusExpires));
        for (const flag of BBALL_PRO_FLAGS) expect(isFeatureEnabled(flag, locals), flag).toBe(time < Date.parse(expires));
        expect(isPlusClosed(locals)).toBe(time >= Date.parse(plusExpires));
    }
});

test('basketball downloads follow report, add-on and tier permissions independently', () => {
    const base = '/pro/file/pro/mbb/2027/';
    for (const tier of PRO_TIERS) {
        const viewer = activeEntitlement({ ...paid, tier }, now)!;
        expect(proAllows(viewer, base + 'portal/board.csv')).toBe(true);
        expect(proAllows({ ...viewer, addons: [] }, base + 'portal/board.csv')).toBe(false);
        expect(proAllows(viewer, base + 'players/5041935.pdf')).toBe(true);
        expect(proAllows(viewer, base + 'rosters/150.pdf')).toBe(tier === 'pro' || tier === 'program');
        expect(proAllows(viewer, base + 'portal/internal.csv')).toBe(false);
    }
});

test('launch changes preview depth without converting preview into a Pro or Plus entitlement', () => {
    for (const launched of [true, false]) {
        const preview = { preview: true, flagOverrides: { 'gop-plus': launched, 'bball-epv': true, 'bball-lines': true } };
        expect(isFeatureEnabled('bball-epv', preview)).toBe(!launched);
        expect(isFeatureEnabled('bball-lines', preview)).toBe(false);
        expect(isFeatureEnabled('bball-epv', { ...preview, adminPlus: true })).toBe(true);
        expect(isFeatureEnabled('bball-lines', { ...preview, adminPlus: true })).toBe(false);
    }
});
