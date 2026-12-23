import { expect, test } from 'vitest';
import { observedTimings, timingSummary } from '../scripts/lib/evidence-lighthouse.mjs';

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
