import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { normalizeEmail } from '../src/utils/pro';
import { audit, canonical, keyAddress } from '../scripts/email-tag-audit.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/sdv-canonical-email.json', import.meta.url), 'utf8')) as {
    cases: { input: string }[];
};

describe('scripts/email-tag-audit.mjs', () => {
    test('its rule is normalizeEmail', () => {
        for (const { input } of fixture.cases) expect(canonical(input)).toBe(normalizeEmail(input));
    });
    test('finds the address segment of every email-keyed row shape', () => {
        expect(keyAddress('pro:ent:a+x@y.org')).toBe('a+x@y.org');
        expect(keyAddress('plus:teams:a+x@y.org:cfb')).toBe('a+x@y.org');
        expect(keyAddress('pro:chgn:a@y.org:2026-12-11')).toBe('a@y.org');
        expect(keyAddress('pro:chg:0123abcd')).toBeNull();
        // a `:` in the local part (isEmail allows it) stays in the address
        expect(keyAddress('pro:ent:a:b+x@y.org')).toBe('a:b+x@y.org');
        expect(keyAddress('plus:teams:a:b+x@y.org:nfl')).toBe('a:b+x@y.org');
    });
    test('reports stale rows and collisions; canonical rows alone are clean', () => {
        const r = audit(['pro:ent:ann+gop@x.org', 'plus:teams:ann+gop@x.org:cfb', 'pro:ent:ann@x.org', 'pro:ent:Bob@x.org', 'pro:ent:cy@x.org', 'pro:chg:ff']);
        expect(r.scanned).toBe(6);
        expect(r.stale.map((s: any) => [s.address, s.canonical, s.keys.length, s.canonicalKeys.length])).toEqual([
            ['ann+gop@x.org', 'ann@x.org', 2, 1],
            ['Bob@x.org', 'bob@x.org', 1, 0],
        ]);
        expect(r.collisions).toBe(1);
        expect(r.contested).toEqual(['ann@x.org']);
        // two stale forms of one address contest it even with no canonical rows yet
        expect(audit(['pro:ent:ann+one@x.org', 'pro:ent:ann+two@x.org']).contested).toEqual(['ann@x.org']);
        expect(audit(['pro:ent:ann@x.org', 'pro:cust:cy@x.org']).stale).toEqual([]);
    });
    test('the CLI exits 1 on stale rows and 0 on a clean list', () => {
        const run = (keys: unknown) => {
            try { execFileSync('node', ['scripts/email-tag-audit.mjs', '-'], { input: JSON.stringify(keys) }); return 0; }
            catch (e: any) { return e.status; }
        };
        expect(run([{ name: 'pro:ent:a+b@x.org' }])).toBe(1);
        expect(run([{ name: 'pro:ent:a@x.org' }])).toBe(0);
    });
});
