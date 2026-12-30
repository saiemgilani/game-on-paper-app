import { describe, expect, it, vi } from 'vitest';
import { ageSeconds, allowResource, cacheState, consumerState, consumerSummary, deliveryState, firstScreenReady, layoutShiftScore, layoutShiftWindow, mobileSummary, receiptComparison, receiptEvidence } from '../scripts/lib/football-delivery.mjs';

const build = '2ae64cabf2c3b3b857909588f0435bae3c48d2fa-52203450048';
const sample = { cache: 'HIT', status: 200, visualReady: true, canonical: true, version: build, overflow: 0, lcp: 1200, ttfb: 100 };

describe('anonymous delivery evidence', () => {
    it('rejects failed fonts after loading ends but permits unused faces', () => {
        const face = { status: 'unloaded' };
        const fonts = Object.assign([face], { status: 'loaded' });
        vi.stubGlobal('document', { fonts, images: [], querySelectorAll: () => [] });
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

    it('withholds an unstyled paint without requiring print or disabled stylesheets', () => {
        const link = { href: '/style.css', relList: { contains: () => false }, media: 'screen', disabled: false, sheet: null as object | null };
        const links = [link, { ...link, media: 'print' }, { ...link, disabled: true },
            { ...link, relList: { contains: (name: string) => name === 'alternate' } }];
        vi.stubGlobal('document', {
            fonts: Object.assign([], { status: 'loaded' }), images: [],
            querySelectorAll: () => links,
        });
        const resource = { responseStatus: 404 };
        vi.stubGlobal('performance', { getEntriesByName: () => [resource] });
        vi.stubGlobal('matchMedia', (media: string) => ({ matches: media === 'screen' }));
        try {
            expect(firstScreenReady(true)).toMatchObject({ visualReady: false, missingStyles: 1 });
            link.sheet = {};
            expect(firstScreenReady()).toBe(false);
            resource.responseStatus = 200;
            expect(firstScreenReady()).toBe(true);
        } finally { vi.unstubAllGlobals(); }
    });

    it('reports failed and pending first-screen resources without identifying them', () => {
        const fonts = Object.assign([{ status: 'error' }], { status: 'loaded' });
        const image = (complete: boolean, top: number) => ({
            complete, naturalWidth: 0, src: 'private',
            getBoundingClientRect: () => ({ width: 32, height: 32, top, bottom: top + 32, left: 0, right: 32 }),
        });
        vi.stubGlobal('document', { fonts, querySelectorAll: () => [], images: [image(true, 5), image(false, 35), image(true, 844)] });
        vi.stubGlobal('innerWidth', 390);
        vi.stubGlobal('innerHeight', 844);
        vi.stubGlobal('getComputedStyle', () => ({ visibility: 'visible' }));
        try {
            expect(firstScreenReady(true)).toEqual({
                visualReady: false, failedFonts: 1, fontsLoading: false, pendingImages: 1, brokenImages: 1, missingStyles: 0,
            });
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

    it('does not count a late first screen as a stable observation', () => {
        const backgrounded = { ...sample, backgrounded: true };
        expect(mobileSummary([sample, sample, backgrounded], build).complete).toBe(false);
        const late = { ...sample, readinessTimeout: true };
        expect(deliveryState(late, build)).toBe('incomplete');
        expect(mobileSummary([sample, sample, late], build).complete).toBe(false);
    });

    it('requires a complete observation after the last paint', () => {
        expect(deliveryState({ ...sample, paintWindowMs: 1499 }, build)).toBe('incomplete');
        expect(deliveryState({ ...sample, paintWindowMs: 1500 }, build)).toBe('matched');
        expect(deliveryState({ ...sample, paintWindowMs: null }, build)).toBe('incomplete');
    });

    it('keeps repeated or overlapping navigations out of both the median and the purge receipt', () => {
        const batch = { consumerBuild: build, acknowledged: 1, recovered: 0, retrying: 0, exhausted: 0, observedAtMs: 1798590095000 };
        const visit = (start: number) => ({ ...sample, responseStartMs: batch.observedAtMs + start + sample.ttfb,
            ageSeconds: 0, paintWindowMs: 1500, cls: 0 });
        const first = visit(0), last = visit(7000);
        for (const mid of [first, visit(500), visit(2699), last, sample]) {
            const rows = [first, mid, last];
            expect(mobileSummary(rows, build).complete).toBe(false);
            expect(receiptEvidence(batch, rows, build).currentPair).toBe(false);
        }
        const ordered = [first, visit(2700), last];
        expect(mobileSummary(ordered, build).complete).toBe(true);
        expect(receiptEvidence(batch, ordered, build).currentPair).toBe(true);
    });

    it('an untrusted response clock on any visit prevents a current receipt and median', () => {
        const batch = { consumerBuild: build, acknowledged: 1, recovered: 0, retrying: 0, exhausted: 0, observedAtMs: 1798590095000 };
        const visits = [1, 4, 7].map(age => ({ ...sample, ageSeconds: age, responseStartMs: batch.observedAtMs + age * 1000 }));
        expect(receiptEvidence(batch, visits, build).currentPair).toBe(true);
        for (const bad of visits) for (const responseStartMs of [undefined, 0, bad.responseStartMs + 0.5, Number.MAX_SAFE_INTEGER + 1]) {
            const rows = visits.map(row => row === bad ? { ...row, responseStartMs } : row);
            expect(receiptEvidence(batch, rows, build).currentPair).toBe(false);
            expect(mobileSummary(rows, build).complete).toBe(false);
        }
    });

    it('distinguishes the exact Age boundary from the next second on all three dated visits', () => {
        const batch = { consumerBuild: build, acknowledged: 1, recovered: 0, retrying: 0, exhausted: 0, observedAtMs: 1798590095000 };
        const visits = [1, 4, 7].map(ageSeconds => ({ ...sample, ageSeconds, paintWindowMs: 1500,
            responseStartMs: batch.observedAtMs + ageSeconds * 1000 }));
        expect(receiptEvidence(batch, visits, build).currentPair).toBe(true);
        for (const visit of visits) {
            const rows = visits.map(row => row === visit ? { ...row, ageSeconds: row.ageSeconds + 1 } : row);
            expect(receiptEvidence(batch, rows, build).currentPair).toBe(false);
        }
    });

    it('checks the age of hits against a dated receipt even when all footers match', () => {
        const batch = { consumerBuild: build, acknowledged: 2, recovered: 1, retrying: 0, exhausted: 0, observedAtMs: 1798590095000 };
        const row = { ...sample, responseStartMs: batch.observedAtMs + 2300, ageSeconds: ageSeconds('2') };
        const first = { ...row, responseStartMs: batch.observedAtMs + 100, ageSeconds: 0 };
        const last = { ...row, responseStartMs: row.responseStartMs + 2000 };
        const check = (patch: object) => receiptEvidence(batch, [first, { ...row, ...patch }, last], build);
        expect(receiptEvidence(batch, [row, row, row], build).currentPair).toBe(false);
        expect(receiptEvidence(batch, [first, last, row], build).currentPair).toBe(false);
        expect(check({ responseStartMs: first.responseStartMs + 50, ageSeconds: 0 }).currentPair).toBe(false);
        expect(check({})).toMatchObject({ currentPair: true, timing: ['consistent', 'consistent', 'consistent'] });
        expect(check({ ageSeconds: 4 })).toMatchObject({
            currentPair: false, timing: ['consistent', 'older-than-receipt', 'consistent'],
        });
        expect(check({ responseStartMs: batch.observedAtMs - 1 }).currentPair).toBe(false);
        // A slow response can arrive after the purge even if requested before it.
        expect(check({ responseStartMs: batch.observedAtMs + 50 })).toMatchObject({
            currentPair: false, timing: ['consistent', 'before-receipt', 'consistent'],
        });
        expect(receiptEvidence(batch, [first, row, last], build).currentPair).toBe(true);
        expect(check({ cache: 'MISS', ageSeconds: null }).currentPair).toBe(true);
        expect(ageSeconds(undefined)).toBeNull();
        expect(check({ ageSeconds: ageSeconds(undefined) }).currentPair).toBe(false);
        for (const age of ['', '-1', '1.5', '1,2', '1e2', '9007199254740992']) {
            expect(ageSeconds(age)).toBe('invalid');
            expect(check({ cache: 'MISS', ageSeconds: ageSeconds(age) }).currentPair).toBe(false);
            expect(check({ cache: 'REVALIDATED', ageSeconds: ageSeconds(age) }).currentPair).toBe(false);
            expect(check({ ageSeconds: ageSeconds(age) }).currentPair).toBe(false);
        }
    });

    it('separates purge acknowledgement from page delivery and failed retries', () => {
        const batch = { consumerBuild: build, acknowledged: 2, recovered: 1, retrying: 0, exhausted: 0 };
        expect(consumerState(batch, build)).toBe('acknowledged');
        expect(consumerState({ ...batch, acknowledged: 100, recovered: 100 }, build)).toBe('acknowledged');
        for (const excess of [{ acknowledged: 101 }, { retrying: 99 }, { exhausted: 99 }]) {
            const invalid = { ...batch, ...excess };
            expect(consumerSummary(invalid, build)).toEqual({ state: 'unverified' });
            expect(receiptComparison(invalid, [sample], build)).toBe('unverified');
        }
        expect(receiptComparison(batch, [sample], build)).toBe('same-consumer');
        // Same old release on both sides still fails the target build check.
        expect(receiptComparison(batch, [sample], build + '1')).toBe('same-consumer');
        expect(receiptComparison(batch, [sample, { ...sample, version: build + '1' }], build)).toBe('different-consumer');
        expect(receiptComparison(batch, [{ status: 403 }], build)).toBe('unverified');
        const challenge = { status: 403 };
        expect(receiptComparison(batch, [sample, challenge], build)).toBe('unverified');
        expect(receiptComparison({ ...batch, consumerBuild: build + '1' }, [sample, challenge], build))
            .toBe('different-consumer');
        expect(receiptComparison(batch, [], build)).toBe('unverified');
        expect(receiptEvidence(undefined, [sample], build)).toEqual({
            consumer: { state: 'unverified' }, pageVsConsumer: 'unverified',
        });
        expect(receiptEvidence(batch, [sample, { ...sample, version: build + '1' }, challenge], build))
            .toMatchObject({ pageVsConsumer: 'different-consumer', visits: ['matched', 'different-build', 'unverified'] });
        const trio = [sample, sample, sample];
        expect(receiptEvidence(batch, trio, build).currentPair).toBe(true);
        for (const cache of ['STALE', 'updating', 'UNKNOWN']) {
            const visits = [sample, { ...sample, cache }, sample];
            expect(receiptEvidence(batch, visits, build)).toMatchObject({
                pageVsConsumer: 'same-consumer', currentPair: false, staleVisits: cache === 'UNKNOWN' ? [] : [2],
            });
        }
        expect(receiptEvidence(batch, [sample], build).currentPair).toBe(false);
        expect(receiptEvidence(batch, trio, build + '1').currentPair).toBe(false);
        expect(receiptEvidence({ ...batch, retrying: 1 }, trio, build).currentPair).toBe(false);
        expect(receiptEvidence(batch, [...trio.slice(1), { ...sample, visualReady: false }], build).currentPair).toBe(false);
        const receipt = consumerSummary({ ...batch, oldestSeconds: 75, request: 'private' }, build);
        expect(receipt).toEqual({ state: 'acknowledged', acknowledged: 2, recovered: 1,
            retrying: 0, exhausted: 0, oldestSeconds: 75 });
        expect(consumerSummary({ ...batch, recovered: 3 }, build)).toEqual({ state: 'unverified' });
        expect(consumerSummary({ ...batch, oldestSeconds: 'private' }, build).oldestSeconds).toBeNull();
        expect(consumerState(batch, build + '1')).toBe('different-build');
        expect(consumerState({ ...batch, retrying: 1 }, build)).toBe('retrying');
        expect(consumerState({ ...batch, retrying: 1, exhausted: 1 }, build)).toBe('exhausted');
        for (const bad of [null, {}, { ...batch, recovered: 4 }, { ...batch, consumerBuild: null },
            { ...batch, retrying: -1 }, { ...batch, acknowledged: 0, recovered: 0 }]) {
            expect(consumerState(bad, build)).toBe('unverified');
        }
    });

    it('stale visits cannot qualify a timing median even without a purge receipt', () => {
        for (const cache of ['STALE', 'updating']) {
            const rows = Array(3).fill({ ...sample, cache, cls: 0 });
            expect(mobileSummary(rows, build)).toMatchObject({ complete: false, staleVisits: [1, 2, 3] });
            expect(mobileSummary(rows, build)).not.toHaveProperty('medianLcpMs');
            expect(mobileSummary([sample, rows[0], sample], build)).toMatchObject({ staleVisits: [2] });
        }
    });

    it('does not pool hits and misses or save unexpected header data', () => {
        expect(cacheState('hit')).toBe('HIT');
        for (const cache of ['UNKNOWN', '', undefined, 'missing/private']) {
            const summary = mobileSummary(Array(3).fill({ ...sample, cache }), build);
            expect(summary).toMatchObject({ complete: false, unknownCache: true });
            expect(summary).not.toHaveProperty('medianLcpMs');
        }
        expect(cacheState('unknown/private')).toBe('UNKNOWN');
        expect(mobileSummary(['HIT', 'MISS', 'HIT'].map(cache => ({ ...sample, cache })), build))
            .toMatchObject({ complete: false, mixedCache: true });
    });

    it('reports the worst shift window and never fills in unsupported readings as zero', () => {
        const shift = (startTime: number, value = 0.01, hadRecentInput = false) => ({ startTime, value, hadRecentInput });
        const entries = [0, 900, 1800, 2700, 3600, 4500, 5000].map(t => shift(t));
        expect(layoutShiftScore(entries)).toBeCloseTo(0.06);
        expect(layoutShiftScore([shift(100, 0.1), shift(500, 0.5, true), shift(1100, 0.2)])).toBe(0.2);
        const window = layoutShiftWindow([
            { ...shift(100, 0.07), regions: ['nav'] }, { ...shift(500, 0.6, true), regions: ['footer'] },
            { ...shift(900, 0.06), regions: ['nav', 'table'] }, { ...shift(2000, 0.1), regions: ['main'] },
        ]);
        expect(window).toEqual({ score: 0.13, startMs: 100, endMs: 900, count: 2, areas: ['nav', 'table'] });
        expect(layoutShiftWindow([])).toBeNull();
        const readings = [0, 0.01, 0.7].map(cls => ({ ...sample, cls }));
        expect(mobileSummary(readings, build)).toMatchObject({ medianCls: 0.01, worstCls: 0.7, worstClsVisit: 3 });
        expect(mobileSummary(readings.map(row => ({ ...row, cls: 0 })), build))
            .toMatchObject({ worstCls: 0, worstClsVisit: null });
        expect(mobileSummary([sample, ...readings.slice(1)], build)).toMatchObject({ worstCls: null, worstClsVisit: null });
        expect(mobileSummary(readings, build).layoutMeasured).toBe(true);
        expect(mobileSummary([sample, ...readings.slice(1)], build)).toMatchObject({ layoutMeasured: false, medianCls: null });
        expect(mobileSummary(Array(3).fill({ ...sample, cls: 0 }), build)).toMatchObject({ layoutMeasured: true, worstCls: 0 });
    });

    it('computes response-to-paint within each visit before taking the median', () => {
        expect(mobileSummary([sample, { ...sample, lcp: 1000, ttfb: 700 },
            { ...sample, lcp: 1400, ttfb: 1300 }], build)).toMatchObject({
            complete: true, medianLcpMs: 1200, medianTtfbMs: 700, medianAfterResponseMs: 300,
        });
    });
});
