// Logos and headshots in both captured pages can be LCP candidates.
// Keep third-party scripts, analytics and cross-origin navigations out.
export function allowResource(request, target) {
    if (request.method() !== 'GET') return false;
    const url = new URL(request.url());
    if (request.isNavigationRequest()) return url.href === target;
    return url.origin === new URL(target).origin ||
        (url.origin === 'https://a.espncdn.com' && request.resourceType() === 'image');
}

// Bound a receipt to a single consumer batch (resources/jobs.ts).
// Recovered deliveries are already included in acknowledged.
export const PURGE_BATCH_LIMIT = 100;

// Accept only the fields written by jobs.ts. A read-only comparison never
// replays a message or treats an acknowledgement as proof of page freshness.
export function consumerState(batch, expected) {
    const counts = [batch?.acknowledged, batch?.recovered, batch?.retrying, batch?.exhausted];
    if (!counts.every(n => Number.isSafeInteger(n) && n >= 0) ||
        batch.recovered > batch.acknowledged || !counts.some(Boolean) ||
        batch.acknowledged + batch.retrying + batch.exhausted > PURGE_BATCH_LIMIT ||
        typeof batch.consumerBuild !== 'string' || !/^[a-f0-9]{40}-\d+$/.test(batch.consumerBuild)) return 'unverified';
    if (batch.consumerBuild !== expected) return 'different-build';
    if (batch.exhausted) return 'exhausted';
    if (batch.retrying) return 'retrying';
    return 'acknowledged';
}

// Preserve only the queue's bounded set of fields, never the object or
// any request identifiers. An acknowledgement and a page read are
// independent observations, even on the same deployment.
export function consumerSummary(batch, expected) {
    const state = consumerState(batch, expected);
    if (state === 'unverified') return { state };
    const { acknowledged, recovered, retrying, exhausted, oldestSeconds } = batch;
    return { state, acknowledged, recovered, retrying, exhausted,
        oldestSeconds: Number.isSafeInteger(oldestSeconds) && oldestSeconds >= 0 ? oldestSeconds : null };
}

// The receipt and the page can agree with each other while BOTH are stale.
// Compare full deployment IDs independently of the target-build verdict.
export function receiptComparison(batch, samples, expected) {
    return receiptEvidence(batch, samples, expected).pageVsConsumer;
}

function compareVisits(states) {
    if (!states.length) return 'unverified';
    // A later challenge cannot erase a mismatch already witnessed.
    if (states.includes('different-build')) return 'different-consumer';
    return states.includes('unverified') ? 'unverified' : 'same-consumer';
}

// Layout shifts within one second of each other count together for up
// to five seconds. Input-driven shifts do not extend a window.
export function layoutShiftWindow(entries) {
    let start = -Infinity, previous = -Infinity, sum = 0, count = 0;
    const areas = new Set();
    let worst = null;
    for (const { startTime, value, hadRecentInput, regions } of entries) {
        if (hadRecentInput) continue;
        if (startTime - previous >= 1000 || startTime - start >= 5000) {
            start = startTime;
            sum = 0;
            count = 0;
            areas.clear();
        }
        previous = startTime;
        sum += value;
        count++;
        for (const area of regions ?? []) areas.add(area);
        if (sum > (worst?.score ?? 0)) {
            worst = { score: sum, startMs: Math.round(start), endMs: Math.round(previous), count, areas: [...areas] };
        }
    }
    return worst;
}

export function layoutShiftScore(entries) {
    return layoutShiftWindow(entries)?.score ?? 0;
}

// Preserve the cache signal, never the raw headers or page text.
export function cacheState(header) {
    const state = typeof header === 'string' ? header.toUpperCase() : '';
    return ['HIT', 'MISS', 'STALE', 'REVALIDATED', 'EXPIRED', 'UPDATING', 'BYPASS', 'DYNAMIC'].includes(state)
        ? state : 'UNKNOWN';
}

// Serialized by Playwright. A text paint on an unfinished first screen
// cannot stand in for a visit with the team marks and fonts loaded.
export function firstScreenReady(diagnose = false) {
    // FontFaceSet can return to 'loaded' after a failed download.
    const fontsLoading = document.fonts.status !== 'loaded';
    const failedFonts = [...document.fonts].filter(face => face.status === 'error').length;
    let pendingImages = 0, brokenImages = 0;
    for (const image of document.images) {
        const rect = image.getBoundingClientRect();
        if (!rect.width || !rect.height || rect.top >= innerHeight || rect.left >= innerWidth
            || rect.bottom <= 0 || rect.right <= 0 || getComputedStyle(image).visibility !== 'visible') continue;
        if (!image.complete) pendingImages++;
        else if (!image.naturalWidth) brokenImages++;
    }
    // A blocked layout stylesheet can make an unstyled document look fast.
    // Reading link.sheet does not require access to cross-origin CSS rules.
    const missingStyles = [...document.querySelectorAll('link[rel~="stylesheet" i][href]')].filter(link =>
        !link.disabled && !link.relList.contains('alternate') && (!link.media || matchMedia(link.media).matches)
        // Chromium can expose an empty CSSStyleSheet even after HTTP 404.
        && (!link.sheet || performance.getEntriesByName(link.href, 'resource').at(-1)?.responseStatus >= 400)).length;
    const visualReady = !fontsLoading && !failedFonts && !pendingImages && !brokenImages && !missingStyles;
    // Keep only counts. A failed visit must not disclose a font name or image URL.
    return diagnose ? { visualReady, fontsLoading, failedFonts, pendingImages, brokenImages, missingStyles } : visualReady;
}

export const PAINT_WINDOW_MS = 1500;

// A queue acknowledgement cannot tell us which document the next reader gets.
// Require the complete deployment identifier, including the Actions run suffix.
export function deliveryState(sample, expected) {
    if (typeof expected !== "string" || !/^[a-f0-9]{40}-\d+$/.test(expected) || sample?.status !== 200 || sample.canonical !== true ||
        typeof sample.version !== "string" || !/^[a-f0-9]{40}-\d+$/.test(sample.version)) return 'unverified';
    if (sample.version !== expected) return 'different-build';
    if (sample.paintWindowMs !== undefined &&
        (!Number.isFinite(sample.paintWindowMs) || sample.paintWindowMs < PAINT_WINDOW_MS)) return 'incomplete';
    if (sample.backgrounded || sample.readinessTimeout || sample.visualReady !== true || !Number.isFinite(sample.lcp) || sample.lcp <= 0 || !Number.isFinite(sample.ttfb)
        || sample.ttfb < 0 || sample.ttfb > sample.lcp || !Number.isFinite(sample.overflow) || sample.overflow < 0) return 'incomplete';
    return sample.overflow > 0 ? 'overflow' : 'matched';
}

// Stale pages can retain the current footer through a revalidation.
// Keep the visit numbers for diagnosis, never their raw cache headers.
function staleVisitsOf(samples) {
    return samples.flatMap((row, i) =>
        ['STALE', 'UPDATING'].includes(cacheState(row?.cache)) ? [i + 1] : []);
}

export function ageSeconds(value) {
    if (value === undefined) return null;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return 'invalid';
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? seconds : 'invalid';
}

// Age is rounded to whole seconds and the clocks are independent. An
// explicit conflict rules out confirmation. Agreement does not prove a
// particular cache tag was invalidated.
function receiptTiming(batch, row) {
    if (row?.ageSeconds === 'invalid') return 'unverified';
    const observed = batch.observedAtMs;
    if (observed === undefined) return 'undated';
    if (!Number.isSafeInteger(observed) || observed <= 0 ||
        !Number.isSafeInteger(row?.responseStartMs) || row.responseStartMs <= 0) return 'unverified';
    const elapsed = row.responseStartMs - observed;
    // responseStart includes the request wait. A slow in-flight request
    // can finish after a purge while still returning the earlier page.
    if (!Number.isFinite(row.ttfb) || row.ttfb < 0) return 'unverified';
    if (elapsed < row.ttfb) return 'before-receipt';
    if (row.ageSeconds == null && cacheState(row.cache) !== 'HIT') return 'no-age';
    if (!Number.isSafeInteger(row.ageSeconds) || row.ageSeconds < 0) return 'unverified';
    return row.ageSeconds > Math.ceil(elapsed / 1000) ? 'older-than-receipt' : 'consistent';
}

// One browser visits the pages in series. First byte alone is too early:
// a second request cannot precede the previous paint and observation window.
// Archived samples can lack clocks. Never combine timed and untimed visits.
function orderedVisits(samples) {
    if (samples.every(row => row?.responseStartMs === undefined)) return true;
    let earliestStart = 0;
    for (const row of samples) {
        if (!Number.isSafeInteger(row?.responseStartMs) || !Number.isFinite(row.ttfb)) return false;
        const start = row.responseStartMs - row.ttfb;
        if (start < earliestStart) return false;
        earliestStart = start + row.lcp + (row.paintWindowMs ?? 0);
    }
    return true;
}

// Compare every visit independently. A stale consumer can serve the same
// revision as a stale page, so neither comparison substitutes for the other.
export function receiptEvidence(batch, samples, expected) {
    const consumer = consumerSummary(batch, expected);
    if (consumer.state === 'unverified') return { consumer, pageVsConsumer: 'unverified' };
    const visits = samples.map(sample => deliveryState(sample, batch.consumerBuild));
    // Agreement alone includes old builds and non-rendering pages. Keep it
    // distinct from a current acknowledgement with three usable page reads.
    const staleVisits = staleVisitsOf(samples);
    const timing = samples.map(row => receiptTiming(batch, row));
    const ordered = orderedVisits(samples);
    const currentPair = ordered && consumer.state === 'acknowledged' && visits.length === 3
        && visits.every(state => state === 'matched') && !staleVisits.length
        && timing.every(value => ['undated', 'consistent', 'no-age'].includes(value))
        && samples.every(row => cacheState(row.cache) !== 'UNKNOWN');
    return { consumer, pageVsConsumer: compareVisits(visits), visits, currentPair, staleVisits, timing, ordered };
}

export function mobileSummary(samples, expected) {
    const states = samples.map(row => deliveryState(row, expected));
    if (samples.length !== 3 || states.some(s => s !== 'matched')) return { states, complete: false };
    if (!orderedVisits(samples)) return { states, complete: false, unordered: true };
    // Pooling cold and warm responses hides whether the origin or the
    // renderer is slow. Keep each raw visit but withhold a mixed median.
    const staleVisits = staleVisitsOf(samples);
    if (staleVisits.length) return { states, complete: false, staleVisits };
    const caches = new Set(samples.map(row => cacheState(row.cache)));
    if (caches.has('UNKNOWN')) return { states, complete: false, unknownCache: true };
    if (caches.size > 1) return { states, complete: false, mixedCache: true };
    const median = values => values.toSorted((a, b) => a - b)[1];
    // Subtract on the same navigation. The median TTFB and median LCP
    // need not be from the same sample.
    const validCls = samples.every(row => Number.isFinite(row.cls) && row.cls >= 0);
    const worstCls = validCls ? Math.max(...samples.map(row => row.cls)) : null;
    return { states, complete: true, layoutMeasured: validCls,
        medianCls: validCls ? median(samples.map(row => row.cls)) : null,
        worstCls,
        // One-based visit number points back to the actual window and LCP,
        // rather than combining timings from unrelated visits.
        worstClsVisit: worstCls ? samples.findIndex(row => row.cls === worstCls) + 1 : null,
        medianLcpMs: median(samples.map(row => row.lcp)),
        medianTtfbMs: median(samples.map(row => row.ttfb)),
        medianAfterResponseMs: median(samples.map(row => row.lcp - row.ttfb)) };
}
