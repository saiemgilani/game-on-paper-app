import { expect, test } from 'vitest';
import { runTrials, observedTimings, paintSample, summarizeVitals, timingSummary } from '../scripts/lib/evidence-lighthouse.mjs';

test('a partial shard defers to a complete serial measurement without discarding slow readings', async () => {
    const valid = { cls: 0, lcp: 2400 };
    const readings = [{ ...valid, lcp: 4501 }, valid, valid];
    const config = { count: 3, retries: 1, backoff: async () => {}, shard: true, deadline: Infinity };
    const complete = await runTrials((i: number) => Promise.resolve(readings[i]), config);
    expect(complete).toEqual(readings);
    expect(summarizeVitals(complete)).toMatchObject({ runs: 3, breaches: 1 });
    const missing = [{ error: 'no report' }, valid, valid];
    const measure = async (i: number) => missing[i];
    expect(await runTrials(measure, config)).toEqual(missing.slice(0, 1));
    expect(await runTrials(measure, { ...config, shard: false })).toEqual(missing);
    let calls = 0;
    const challenged = async () => ++calls === 1 ? { blocked: true } : valid;
    expect(await runTrials(challenged, config)).toEqual([valid, valid, valid]);
    expect(calls).toBe(4);
});

test('a shard cannot start another trial or retry once its budget expires', async () => {
    const valid = { cls: 0, lcp: 2400 };
    for (const first of [valid, { blocked: true }]) {
        let time = 10, calls = 0;
        const results = await runTrials(async () => { calls++; time = 20; return first; }, {
            count: 3, retries: 2, backoff: async () => {}, shard: true, deadline: 20, now: () => time,
        });
        expect(calls).toBe(1);
        expect(summarizeVitals(results).runs).toBeLessThan(3);
    }
});

test('summarizes observed network times separately from simulated LCP, without report content', () => {
    // Local Worker replay of /year/2026/form. Rounded request times, shortened URLs.
    const items = [
        { resourceType: 'Stylesheet', finished: true, url: 'http://localhost/bootstrap.css', networkEndTime: 27.71 },
        { resourceType: 'Stylesheet', finished: true, url: 'http://localhost/dark-game.css', networkEndTime: 28.06 },
        { resourceType: 'Font', finished: true, url: 'http://localhost/Chivo-Regular.woff2', networkEndTime: 71.13 },
        { resourceType: 'Font', finished: true, url: 'data:font/woff2;base64,omitted', networkEndTime: 197 },
    ];
    const observed = observedTimings({
        'server-response-time': { numericValue: 2 },
        'network-requests': { details: { items } },
        metrics: { details: { items: [{ observedLargestContentfulPaint: 204 }] } },
    });
    const summary = timingSummary([{ ...observed, lcp: 2256.56745, cls: 0.0013671544 }]);
    expect(summary).toBe('server=2ms cssEnd=28ms fontEnd=71ms paint=204ms lcp=2257ms cls=0.0014');
    expect(timingSummary([observedTimings({})])).toBe('server=n/a cssEnd=n/a fontEnd=n/a paint=n/a lcp=n/a cls=n/a');
});

test('keeps per-run diagnostics without copying private report text or request URLs', () => {
    // Local Worker Lighthouse capture, projected to the relevant fields and URL redacted.
    const sample = paintSample({
        'lcp-breakdown-insight': { details: { items: [
            { type: 'table', items: [{ subpart: 'elementRenderDelay', duration: 187.856 }] },
            { type: 'node', path: '1,HTML,1,BODY,4,DIV,0,DIV,0,DIV,1,P', snippet: 'private snippet' },
        ] } },
        'network-dependency-tree-insight': { details: { items: [
            { value: { type: 'network-tree', longestChain: { duration: 290 } } },
        ] } },
        'render-blocking-insight': { metricSavings: { LCP: 300 } },
        'total-blocking-time': { numericValue: 0 },
        'long-tasks': { details: { items: [{ duration: 210.9999999999999, url: 'private task' }] } },
        'network-requests': { details: { items: [
            { url: 'http://localhost/private', finished: true, cache: 'none', priority: 'VeryHigh',
                resourceType: 'Document', transferSize: 19620 },
            { url: 'data:font/woff2;base64,private', finished: true, resourceType: 'Font' },
        ] } },
    });
    expect(sample).toMatchObject({
        element: 'P', renderDelayMs: 188, longestChainMs: 290, blockingSavingsMs: 300,
        blockingTimeMs: 0, longestTaskMs: 211,
        resources: { html: { bytes: 19620, high: 1, count: 1, cached: 0 }, fonts: { count: 0 } },
    });
    expect(JSON.stringify(sample)).not.toContain('private');
});

test('missing or malformed optional audits neither leak private labels nor report zero timings', () => {
    expect(paintSample({
        'lcp-breakdown-insight': { details: { items: [{ type: 'node', path: 'private element' }] } },
        'long-tasks': { details: { items: [null, { duration: NaN }] } },
        'total-blocking-time': { numericValue: -1 },
    })).toEqual({
        firstContentfulPaintMs: null, domContentLoadedMs: null, loadMs: null,
        element: 'other', renderDelayMs: null, longestChainMs: null, blockingSavingsMs: null,
        blockingTimeMs: null, longestTaskMs: null, resources: null,
    });
});

test('rejects mismatched samples while keeping local CLS and blocked-page rules', () => {
    const run = { cls: 0.0013671544, lcp: 2256.56745 };
    for (const bad of [null, -1, NaN, Infinity]) {
        expect(summarizeVitals([run, { ...run, cls: bad }, { ...run, lcp: bad }]))
            .toEqual({ runs: 1, error: 'incomplete Lighthouse sample' });
    }
    expect(summarizeVitals([run, { ...run, lcp: 0 }])).toEqual({ runs: 1, error: 'incomplete Lighthouse sample' });
    expect(summarizeVitals([run, { error: 'left preview' }])).toEqual({ runs: 1, error: 'left preview' });
    expect(summarizeVitals([run, { blocked: true }])).toMatchObject({ unmeasured: true, runs: 1 });
    expect(summarizeVitals([{ blocked: true }])).toEqual({ blocked: true, runs: 0 });
    expect(summarizeVitals([{ ...run, lcp: null }], true)).toMatchObject({ runs: 1, cls: run.cls, breaches: 0 });
    expect(summarizeVitals([run, run, { ...run, cls: 0.11, lcp: 4001 }])).toEqual({ ...run, runs: 3, breaches: 1, clsBreaches: 1, lcpBreaches: 1 });
    expect(summarizeVitals([run, { ...run, cls: 0.11 }, { ...run, lcp: 4001 }]))
        .toMatchObject({ breaches: 2, clsBreaches: 1, lcpBreaches: 1 });
    expect(summarizeVitals([{ ...run, lcp: 4001 }], true)).toMatchObject({ breaches: 0, lcpBreaches: null });
});
