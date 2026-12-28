import { describe, expect, it, vi } from 'vitest';
import { allowResource, cacheState, consumerState, deliveryState, firstScreenReady, mobileSummary } from '../scripts/lib/football-delivery.mjs';

const build = '2ae64cabf2c3b3b857909588f0435bae3c48d2fa-52203450048';
const sample = { status: 200, visualReady: true, canonical: true, version: build, overflow: 0, lcp: 1200, ttfb: 100 };

describe('anonymous delivery evidence', () => {
    it('rejects failed fonts after loading ends but permits unused faces', () => {
        const face = { status: 'unloaded' };
        const fonts = Object.assign([face], { status: 'loaded' });
        vi.stubGlobal('document', { fonts, images: [] });
        try {
            expect(firstScreenReady()).toBe(true);
            fonts.status = 'loading';
            expect(firstScreenReady()).toBe(false);
            fonts.status = 'loaded';
            face.status = 'error';
            expect(firstScreenReady()).toBe(false);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('includes captured ESPN images without allowing external scripts or redirects', () => {
        const target = 'https://gameonpaper.com/game/401729745';
        const image = 'https://a.espncdn.com/combiner/i?img=/i/headshots/nophoto.png&w=150&scale=crop';
        const allowed = (url: string, type: string) => allowResource({
            url: () => url, method: () => 'GET', resourceType: () => type, isNavigationRequest: () => type === 'document',
        }, target);
        expect(allowed(image, 'image')).toBe(true);
        expect(allowed(image, 'script')).toBe(false);
        expect(allowed(image, 'document')).toBe(false);
        expect(allowed(target, 'document')).toBe(true);
        expect(allowed(target + '/other', 'document')).toBe(false);
    });

    it('holds challenged responses and never combines releases or incomplete visits', () => {
        // Both public football URLs returned the same challenge on this deployment.
        expect(mobileSummary([{ status: 403 }], build)).toEqual({ complete: false, states: ['unverified'] });
        for (const change of [{ canonical: false }, { version: build + '1' }, { version: null },
            { visualReady: false }, { visualReady: undefined }, { overflow: 2 }, { ttfb: 1500 }, { lcp: null }]) {
            expect(mobileSummary([sample, sample, { ...sample, ...change }], build)).toMatchObject({ complete: false });
        }
        expect(deliveryState(sample, build + '1')).toBe('different-build');
        expect(mobileSummary([sample, sample], build).complete).toBe(false);
    });

    it('separates purge acknowledgement from page delivery and failed retries', () => {
        const batch = { consumerBuild: build, acknowledged: 2, recovered: 1, retrying: 0, exhausted: 0 };
        expect(consumerState(batch, build)).toBe('acknowledged');
        expect(consumerState(batch, build + '1')).toBe('different-build');
        expect(consumerState({ ...batch, retrying: 1 }, build)).toBe('retrying');
        expect(consumerState({ ...batch, retrying: 1, exhausted: 1 }, build)).toBe('exhausted');
        for (const bad of [null, {}, { ...batch, recovered: 4 }, { ...batch, consumerBuild: null },
            { ...batch, retrying: -1 }, { ...batch, acknowledged: 0, recovered: 0 }]) {
            expect(consumerState(bad, build)).toBe('unverified');
        }
    });

    it('does not pool hits and misses or save unexpected header data', () => {
        expect(cacheState('hit')).toBe('HIT');
        expect(cacheState('unknown/private')).toBe('UNKNOWN');
        expect(mobileSummary(['HIT', 'MISS', 'HIT'].map(cache => ({ ...sample, cache })), build))
            .toMatchObject({ complete: false, mixedCache: true });
    });

    it('computes response-to-paint within each visit before taking the median', () => {
        expect(mobileSummary([sample, { ...sample, lcp: 1000, ttfb: 700 },
            { ...sample, lcp: 1400, ttfb: 1300 }], build)).toMatchObject({
            complete: true, medianLcpMs: 1200, medianTtfbMs: 700, medianAfterResponseMs: 300,
        });
    });
});
