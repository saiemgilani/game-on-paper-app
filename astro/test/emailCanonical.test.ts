import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { isEmail, mintProCookie, normalizeEmail, verifyProCookie } from '../src/utils/pro';

// Expected values come from the Data API's own functions (sdv-db tiers.py), not written by hand: the fixture's
// `source` names the sdv-db commit. Regenerate it from sdv-db when its canonical form changes.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/sdv-canonical-email.json', import.meta.url), 'utf8')) as {
    source: string; cases: { input: string; canonical: string | null }[];
};

describe('normalizeEmail matches the Data API canonical form', () => {
    test.each(fixture.cases.filter((c) => c.canonical !== null))('$input -> $canonical', ({ input, canonical }) => {
        expect(normalizeEmail(input)).toBe(canonical);
        expect(isEmail(normalizeEmail(input))).toBe(true);
    });
    test.each(fixture.cases.filter((c) => c.canonical === null))('$input is refused, as sdv-db refuses it', ({ input }) => {
        expect(isEmail(normalizeEmail(input))).toBe(false);
    });
    test('the fixture covers the +tag cases', () => {
        expect(fixture.cases.some((c) => c.canonical && c.input.includes('+') && !c.canonical.includes('+'))).toBe(true);
    });
});

describe('normalizeEmail edge cases', () => {
    test('non-strings and empties', () => {
        expect(normalizeEmail(null)).toBe('');
        expect(normalizeEmail(undefined)).toBe('');
        expect(normalizeEmail('  ')).toBe('');
    });
    test('idempotent', () => {
        for (const c of fixture.cases) expect(normalizeEmail(normalizeEmail(c.input))).toBe(normalizeEmail(c.input));
    });
    test('a tag-only local part is kept whole', () => {
        expect(normalizeEmail('+x@x.org')).toBe('+x@x.org');
    });
    test('a malformed tag is not stripped into a valid address', () => {
        expect(isEmail(normalizeEmail('ann+bad space@x.org'))).toBe(false);
        expect(isEmail(normalizeEmail('ann+a;b@x.org'))).toBe(false);
    });
});

describe('a cookie minted for a non-canonical address', () => {
    test('is refused, so the viewer signs in again as the canonical address', async () => {
        expect(await verifyProCookie(await mintProCookie('ann+gop@x.org', 's'), 's')).toBeNull();
        expect(await verifyProCookie(await mintProCookie('Ann@x.org', 's'), 's')).toBeNull();
        expect(await verifyProCookie(await mintProCookie('ann@x.org', 's'), 's')).toBe('ann@x.org');
    });
});
