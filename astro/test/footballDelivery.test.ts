import { describe, expect, it } from 'vitest';
import { deliveryState, mobileSummary } from '../scripts/lib/football-delivery.mjs';

const build = '2ae64cabf2c3b3b857909588f0435bae3c48d2fa-52203450048';
const sample = { status: 200, canonical: true, version: build, overflow: 0, lcp: 1200, ttfb: 100 };

describe('anonymous delivery evidence', () => {
    it('holds challenged responses and never combines releases or incomplete visits', () => {
        // Both public football URLs returned the same challenge on this deployment.
        expect(mobileSummary([{ status: 403 }], build)).toEqual({ complete: false, states: ['unverified'] });
        for (const change of [{ canonical: false }, { version: build + '1' }, { version: null },
            { overflow: 2 }, { ttfb: 1500 }, { lcp: null }]) {
            expect(mobileSummary([sample, sample, { ...sample, ...change }], build)).toMatchObject({ complete: false });
        }
        expect(deliveryState(sample, build + '1')).toBe('different-build');
        expect(mobileSummary([sample, sample], build).complete).toBe(false);
    });

    it('computes response-to-paint within each visit before taking the median', () => {
        expect(mobileSummary([sample, { ...sample, lcp: 1000, ttfb: 700 },
            { ...sample, lcp: 1400, ttfb: 1300 }], build)).toMatchObject({
            complete: true, medianLcpMs: 1200, medianTtfbMs: 700, medianAfterResponseMs: 300,
        });
    });
});
