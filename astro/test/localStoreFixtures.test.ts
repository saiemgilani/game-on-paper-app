import { describe, expect, test } from 'vitest';
import { FIXTURE_EMAIL, SEEDED_SOURCES, localStoreFixtures } from '../scripts/lib/local-store-fixtures.mjs';
import { localStores } from '../scripts/lib/flag-evidence-checks.mjs';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { activeEntitlement, proAllows } from '../src/utils/pro';
import { predictionKey } from '../src/utils/predictions';
import { pickLeague } from '../src/utils/proOdds';
import { CURRENT_YEAR } from '../src/utils/constants';

// The flag evidence job's local-build fixtures (scripts/seed-local-stores.mjs): each must read back through the site's
// own code the way a real row does, or the page it was written for renders its empty state and the grade means nothing.
const now = Date.UTC(2026, 11, 5, 12);
const { kv, r2 } = localStoreFixtures(CURRENT_YEAR, now);
const value = (key: string) => JSON.parse(kv.find((e) => e.key === key)!.value);

describe('local-build store fixtures', () => {
    test('every seeded source is a manifest source, word for word', () => {
        const sources = new Set(Object.values(FLAG_EVIDENCE).flatMap((e) => e.sources ?? []));
        for (const s of SEEDED_SOURCES) expect(sources, s).toContain(s);
    });

    test('the four store-reading flags read only seeded sources, so a seeded local build grades them', () => {
        for (const flag of ['prediction-tracker', 'pro-odds', 'pro', 'gop-plus']) {
            expect(localStores(FLAG_EVIDENCE[flag], SEEDED_SOURCES), flag).toEqual([]);
            expect(localStores(FLAG_EVIDENCE[flag]).length, flag).toBeGreaterThan(0);
        }
    });

    test('the predictions are this season\'s records, keyed as the tracker lists them, one still to play', () => {
        const preds = kv.filter((e) => e.key.startsWith('pred:v1:'));
        expect(preds.length).toBeGreaterThanOrEqual(2);
        for (const p of preds) {
            expect(p.metadata).toMatchObject({ v: 1, league: 'cfb', season: CURRENT_YEAR });
            expect(p.key).toBe(predictionKey('cfb', CURRENT_YEAR, p.metadata.gameId));
            expect(p.metadata.at).toBeLessThan(Date.parse(p.metadata.kickoff));
        }
        expect(preds.some((p) => !p.metadata.final)).toBe(true);
        expect(preds.some((p) => p.metadata.final)).toBe(true);
    });

    test('the fixture viewer is a live Pro entitlement that opens /pro/odds', () => {
        const ent = activeEntitlement(value(`pro:ent:${FIXTURE_EMAIL}`), now);
        expect(ent).not.toBeNull();
        expect(proAllows({ ...ent!, email: FIXTURE_EMAIL } as any, '/pro/odds')).toBe(true);
        expect(FIXTURE_EMAIL.endsWith('.test')).toBe(true);
    });

    test('the odds board has a league with a game', () => {
        const board = JSON.parse(r2.find((o) => o.key === 'pro/odds/odds.json')!.body);
        expect(pickLeague(board, null)?.games.length).toBeGreaterThan(0);
    });
});
