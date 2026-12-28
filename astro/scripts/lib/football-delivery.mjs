// Logos and headshots in both captured pages can be LCP candidates.
// Keep third-party scripts, analytics and cross-origin navigations out.
export function allowResource(request, target) {
    if (request.method() !== 'GET') return false;
    const url = new URL(request.url());
    if (request.isNavigationRequest()) return url.href === target;
    return url.origin === new URL(target).origin ||
        (url.origin === 'https://a.espncdn.com' && request.resourceType() === 'image');
}

// A queue acknowledgement cannot tell us which document the next reader gets.
// Require the complete deployment identifier, including the Actions run suffix.
export function deliveryState(sample, expected) {
    if (typeof expected !== "string" || !/^[a-f0-9]{40}-\d+$/.test(expected) || sample?.status !== 200 || sample.canonical !== true ||
        typeof sample.version !== "string" || !/^[a-f0-9]{40}-\d+$/.test(sample.version)) return 'unverified';
    if (sample.version !== expected) return 'different-build';
    if (!Number.isFinite(sample.lcp) || sample.lcp <= 0 || !Number.isFinite(sample.ttfb)
        || sample.ttfb < 0 || sample.ttfb > sample.lcp || !Number.isFinite(sample.overflow) || sample.overflow < 0) return 'incomplete';
    return sample.overflow > 0 ? 'overflow' : 'matched';
}

export function mobileSummary(samples, expected) {
    const states = samples.map(row => deliveryState(row, expected));
    if (samples.length !== 3 || states.some(s => s !== 'matched')) return { states, complete: false };
    const median = values => values.toSorted((a, b) => a - b)[1];
    // Subtract on the same navigation. The median TTFB and median LCP
    // need not be from the same sample.
    return { states, complete: true, medianLcpMs: median(samples.map(row => row.lcp)),
        medianTtfbMs: median(samples.map(row => row.ttfb)),
        medianAfterResponseMs: median(samples.map(row => row.lcp - row.ttfb)) };
}
