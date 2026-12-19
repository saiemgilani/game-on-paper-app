import { describe, expect, test } from 'vitest';
import { FIXTURE_EMAIL, SEEDED_SOURCES, localStoreFixtures, mintProCookie } from '../scripts/lib/local-store-fixtures.mjs';
import { localStores } from '../scripts/lib/flag-evidence-checks.mjs';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { activeEntitlement, proAllows, verifyProCookie } from '../src/utils/pro';
import { predictionKey } from '../src/utils/predictions';
import { implied, pickLeague } from '../src/utils/proOdds';
import { calculatePredictedWinProb } from '../src/resources/sdv';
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

    test('a seeded local build grades the tracker and the odds board, and leaves the unseeded sources not measured', () => {
        for (const flag of ['prediction-tracker', 'pro-odds']) {
            expect(localStores(FLAG_EVIDENCE[flag], SEEDED_SOURCES), flag).toEqual([]);
            expect(localStores(FLAG_EVIDENCE[flag]).length, flag).toBeGreaterThan(0);
        }
        // only odds.json is in the bucket and only a test viewer's row in entitlements; saved teams are not seeded
        for (const flag of ['pro', 'gop-plus']) expect(localStores(FLAG_EVIDENCE[flag], SEEDED_SOURCES).length, flag).toBeGreaterThan(0);
    });

    test("the fixture viewer's cookie is one the site's own verifyProCookie accepts", async () => {
        const nowS = Math.floor(now / 1000);
        const c = mintProCookie(FIXTURE_EMAIL, 'test-secret', nowS);
        expect(await verifyProCookie(c, 'test-secret', nowS)).toBe(FIXTURE_EMAIL);
        expect(await verifyProCookie(c, 'other-secret', nowS)).toBeNull();
    });

    test('the predictions are this season\'s records, keyed as the tracker lists them, one still to play', () => {
        const preds = kv.filter((e) => 'metadata' in e).filter((e) => e.key.startsWith('pred:v1:'));
        expect(preds.length).toBeGreaterThanOrEqual(2);
        for (const p of preds) {
            expect(p.metadata).toMatchObject({ v: 1, league: 'cfb', season: CURRENT_YEAR });
            expect(p.key).toBe(predictionKey('cfb', CURRENT_YEAR, p.metadata.gameId));
            expect(p.metadata.at).toBeLessThan(Date.parse(p.metadata.kickoff));
        }
        const pending = preds.filter((p) => !p.metadata.final);
        expect(pending.length).toBeGreaterThan(0);
        for (const p of pending) expect(Date.parse(p.metadata.kickoff)).toBeGreaterThan(now);
        for (const p of preds.filter((x) => x.metadata.final)) expect(Date.parse(p.metadata.kickoff)).toBeLessThan(now);
    });

    test("each prediction's pHome is the site's own win probability for its margin, so the pick and the Brier agree", () => {
        for (const p of kv.filter((e) => 'metadata' in e).filter((e) => e.key.startsWith('pred:v1:'))) {
            const { margin, pHome } = p.metadata;
            expect(pHome, p.key).toBeCloseTo(calculatePredictedWinProb(margin, 'cfb')!, 3);
            expect(Math.sign(pHome - 0.5), p.key).toBe(Math.sign(margin));
        }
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

    test("the odds board's holds, fair chances and best-pair hold follow from its prices", () => {
        const game = JSON.parse(r2.find((o) => o.key === 'pro/odds/odds.json')!.body).leagues[0].games[0];
        for (const b of game.books) {
            expect(b.hold, b.book).toBeCloseTo(implied(b.away_price) + implied(b.home_price) - 1, 10);
            expect(b.away_fair + b.home_fair, b.book).toBeCloseTo(1, 10);
        }
        expect(game.best_hold).toBeCloseTo(implied(game.best.away.price) + implied(game.best.home.price) - 1, 10);
        expect(game.best_hold).toBeGreaterThan(0);
        expect(game.crossed).toBe(false);
    });
});
