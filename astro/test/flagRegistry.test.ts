import { expect, test } from 'vitest';
import { flagNames, flagsTouched } from '../scripts/admin-changelog.mjs';
import { flagFiles, flagSource } from '../scripts/lib/flag-sources.mjs';
import { applyAdminView } from '../src/utils/adminView';
import { FLAGS, BBALL_PLUS_FLAGS, BBALL_PRO_FLAGS, NFL_PRO_FLAGS, isFlagName } from '../src/utils/features';
import { combine } from '../src/features/flags/types';

test('registry keys and source tooling agree, including new owner files', () => {
    const keys = Object.keys(FLAGS).sort();
    expect(flagNames().sort()).toEqual(keys);
    // Same quoted declaration shape that the Lighthouse preview build switches on.
    const declared = [...flagSource().matchAll(/^\s*'([\w-]+)': '(?:off|preview|on)'/gm)].map(m => m[1]);
    expect(declared.sort()).toEqual(keys);
    expect(flagFiles().length).toBeGreaterThan(1);
    expect(flagsTouched([{ filename: 'astro/src/features/flags/states/football.ts', patch: "-    'retired': 'on'," }], keys)).toEqual(['retired']);
});

test('duplicate ownership fails even when both declarations agree', () => {
    expect(() => combine({ a: { nfl: 'on' }, b: { nfl: 'on' } })).toThrow(/Duplicate flag nfl/);
});

test('prototype names register as mutable own keys and cannot be redeclared', () => {
    const owner = { ['__proto__']: 'preview' };
    const flags = combine({ owner });
    expect(Object.keys(flags)).toEqual(['__proto__']);
    flags['__proto__'] = 'on';
    expect(flags['__proto__']).toBe('on');
    expect(() => combine({ owner, second: owner })).toThrow(/Duplicate flag __proto__/);
});

test('an unknown or inherited key cannot become a request override', () => {
    const locals: { flagOverrides?: Record<string, boolean> } = {};
    applyAdminView(new URL('https://gameonpaper.com/?flags=nfl:off,absent:on,constructor:on'), locals);
    expect(locals.flagOverrides).toEqual({ nfl: false });
    expect(isFlagName('toString')).toBe(false);
});

test('entitlement sets only reference registered keys and cannot compete', () => {
    const names = [...BBALL_PLUS_FLAGS, ...BBALL_PRO_FLAGS, ...NFL_PRO_FLAGS];
    expect(names.every(isFlagName)).toBe(true);
    expect(new Set(names).size).toBe(names.length);
});
