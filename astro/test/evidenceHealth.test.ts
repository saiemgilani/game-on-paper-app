import { describe, expect, test } from 'vitest';
import { CARD_MAX_AGE_MS } from '../src/utils/flagVotes';
import { maxAge, publicationOutcome, publicationHealth, publicationIndex } from '../scripts/lib/evidence-health.mjs';

// Deployment #950 overtook the #949 measurement. Both were distinct main builds.
const commit = '631387ef675537a1f61e4bd0df005c4471465daa';
const build = commit + '-51120507182';
const generated_at = '2026-12-22T17:22:05.000Z';
const time = Date.parse(generated_at);
const route = '/nba/game/401909281';
const method = 'production-preview';
// Preserve the published verdict shape alongside the historic deployment replay.
const statuses = { E1: 'pass', E2: 'pass', E3: 'pass', E4: 'pass', E5: 'n/a', E6: 'n/a', E10: 'pass' };
const card = { generated_at, method, commit, statuses, automated_state: 'passing',
    verdict_digest: '6266af4a1de94449bc8be5d3e52d88dfb13b48d07668769b8bdfaa0516fe7715', routes: [route], servedVersions: { [route]: [build] } };
const run = { generated_at, method, commit, flags: { nba: card }, previewFlags: ['nba'] };

describe('published evidence age', () => {
    test('rejects invalid verdicts before stamping and after a partial replacement', () => {
        const full = publicationIndex({}, run, false);
        for (const patch of [{ verdict_digest: '' }, { statuses: {} }, { statuses: { ...statuses, E2: 'fail' } }]) {
            const invalid = { ...run, flags: { nba: { ...card, ...patch } } };
            expect(() => publicationIndex({}, invalid, false)).toThrow('unverified');
            expect(publicationHealth(publicationIndex(full, invalid, true), build, time).status).toBe('awaiting full production evidence');
        }
        // A genuine failing measurement is still evidence of this deployment.
        const failing = { ...card, automated_state: 'failing', statuses: { ...statuses, E2: 'fail' } };
        expect(publicationHealth(publicationIndex(full, { ...run, flags: { nba: failing } }, true), build, time).status)
            .toBe('matches latest deploy');
    });
    test('empty or absent cards cannot certify a matching full stamp', () => {
        const full = publicationIndex({}, run, false);
        for (const flags of [undefined, null, {}]) {
            const index = { ...full, previewFlags: [], flags };
            expect(publicationHealth(index, build, time).status).toBe('awaiting full production evidence');
        }
    });
    test('separates superseded deployments from retries without moving the full deadline', () => {
        const full = publicationIndex({}, run, false);
        const later = new Date(time + 1000).toISOString();
        const partial = publicationIndex(full, { ...run, generated_at: later, flags: { nba: { ...card, generated_at: later } } }, true);
        const expiresAt = new Date(time + maxAge).toISOString();
        expect(publicationHealth(partial, build, time + 1000)).toMatchObject({ reason: null, expiresAt });
        expect(publicationHealth(partial, commit + '-1', time + 1000)).toMatchObject({
            reason: 'Full measurement covers a different deployment', expiresAt,
        });
        expect(publicationHealth(partial, build, time + 1000, time + 1)).toMatchObject({
            reason: 'Full measurement predates this deployment attempt', expiresAt,
        });
        expect(publicationHealth(partial, build, time + maxAge + 1).reason).toBe('Full measurement expired');
        expect(publicationHealth(full, build, time - 1).expiresAt).toBeNull();
    });

    test('a full run matches only the measured deployment and ages out with E10', () => {
        expect(maxAge).toBe(CARD_MAX_AGE_MS);
        const full = publicationIndex({}, run, false);
        expect(publicationHealth(full, build, time + maxAge)).toMatchObject({ status: 'matches latest deploy', build, stale: false });
        expect(publicationHealth(full, build, time + maxAge + 1).stale).toBe(true);
        expect(publicationHealth(full, build, time - 1).stale).toBe(true);
        expect(publicationHealth(full, build, time + 100, time + 1).status).toBe('awaiting full production evidence');
        expect(publicationHealth(full, commit + '-1', time).status).toBe('awaiting full production evidence');
        expect(() => publicationIndex({}, { ...run, flags: { nba: { ...card, servedVersions: {} } } }, false)).toThrow('unverified');
        const incomplete = { ...full, previewFlags: ['nba', 'wnba'] };
        expect(publicationHealth(incomplete, build, time).status).toBe('awaiting full production evidence');
        expect(() => publicationIndex({}, incomplete, false)).toThrow('unverified');
    });

    test('a full publication requires one real UTC matrix timestamp, even on a repeated build', () => {
        const next = new Date(time + 1000).toISOString();
        const stamped = publicationIndex({}, run, false);
        for (const updated of [undefined, 'bad', new Date(time - 1).toISOString(), new Date(time + 2000).toISOString()]) {
            expect(publicationHealth({ ...stamped, generated_at: updated }, build, time + 1000).status)
                .toBe('awaiting full production evidence');
        }
        expect(publicationHealth({ ...stamped, flags: { nba: { ...card, generated_at: next } } }, build, time + 1000).status)
            .toBe('awaiting full production evidence');
        const mixed = { ...run, flags: { nba: { ...card, generated_at: next } } };
        expect(() => publicationIndex({}, mixed, false)).toThrow('unverified');
        const full = publicationIndex({}, run, false);
        expect(publicationHealth(publicationIndex(full, { ...mixed, generated_at: next }, true), build, time + 1000).status)
            .toBe('matches latest deploy');
        for (const invalid of ['2026-02-30T17:22:05.000Z', '2026-12-22', generated_at.slice(0, -1)]) {
            const malformed = { ...run, generated_at: invalid, flags: { nba: { ...card, generated_at: invalid } } };
            expect(() => publicationIndex({}, malformed, false)).toThrow('unverified');
        }
    });
    test('a full marker cannot rescue a missing, older or future individual measurement', () => {
        const full = publicationIndex({}, run, false);
        for (const generated_at of [undefined, 'invalid', new Date(time - 1).toISOString(), new Date(time + 1).toISOString()]) {
            const index = { ...full, flags: { nba: { ...card, generated_at } } };
            expect(publicationHealth(index, build, time).status).toBe('awaiting full production evidence');
        }
    });

    test('partial writes and local fallback never move the production measurement clock', () => {
        const full = publicationIndex({}, run, false);
        const later = { ...run, generated_at: new Date(time + maxAge).toISOString() };
        const partial = publicationIndex(full, later, true);
        const local = publicationIndex(partial, { ...later, method: 'local-build' }, false);
        expect(publicationHealth(local, build, time + maxAge).status).toBe('awaiting full production evidence');
        for (const index of [local, partial]) {
            expect(publicationHealth(index, build, time + maxAge + 1)).toMatchObject({ timestamp: generated_at, stale: true });
        }
    });

    test('migration preserves the oldest card without attributing a legacy index to the new build', () => {
        const old = '2026-12-22T07:52:46.565Z';
        const legacy = { ...run, flags: { nba: { ...card, generated_at: old } } };
        for (const index of [legacy, publicationIndex(legacy, run, true)]) {
            expect(publicationHealth(index, build, time)).toMatchObject({ timestamp: old, build: 'unverified', stale: false });
            expect(publicationHealth(index, build, time + maxAge).stale).toBe(true);
        }
        for (const generated_at of ['invalid', undefined]) {
            const prior = { ...legacy, generated_at };
            for (const index of [prior, publicationIndex(prior, run, true)]) {
                expect(publicationHealth(index, build, time)).toMatchObject({ timestamp: old, stale: false });
            }
        }
    });

    test('a legacy local or mixed index cannot renew production age', () => {
        for (const prior of [
            { ...run, method: 'local-build' },
            { ...run, flags: { nba: { ...card, method: 'local-build' } } },
            { ...run, flags: { nba: { ...card, generated_at: 'invalid' } } },
            { ...run, flags: {} },
        ]) {
            for (const index of [prior, publicationIndex(prior, run, true)]) {
                expect(publicationHealth(index, build, time)).toMatchObject({ timestamp: 'unknown', stale: true });
            }
        }
    });
});

test('publication distinguishes the write from the health of the published index', () => {
    const current = { status: 'matches latest deploy', stale: false };
    const full = 'published full production evidence';
    expect(publicationOutcome(full, 'success', current)).toBe('published');
    expect(publicationOutcome(full, 'success', { ...current, status: 'awaiting full production evidence' })).toBe('overtaken');
    expect(publicationOutcome('published partial refresh (production-preview)', 'success', current)).toBe('partial');
    expect(publicationOutcome('published local build', 'success', current)).toBe('local');
    expect(publicationOutcome('no changes', 'success', current)).toBe('unchanged');
    for (const result of ['superseded at queue check', 'superseded during Lighthouse', 'superseded during measurement', 'superseded before publication', 'unverified production response']) {
        expect(publicationOutcome(result, 'success', current)).toBe('retained');
        expect(publicationOutcome(result, 'success', { ...current, stale: true })).toBe('stale');
    }
    expect(publicationOutcome(full, 'failure', current)).toBe('failed');
    expect(publicationOutcome('unknown', 'success', current)).toBe('unverified');
});
