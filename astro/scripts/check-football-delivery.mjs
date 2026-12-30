// Read-only, anonymous delivery samples. No cache busting, preview cookies,
// purge requests or service workers. Use the build from deploy-web.
import { launchOptions, loadChromium } from './lib/browser.mjs';
import { readFileSync } from 'node:fs';
import { PAINT_WINDOW_MS, ageSeconds, allowResource, cacheState, consumerState, deliveryState, firstScreenReady, layoutShiftWindow, mobileSummary, receiptEvidence } from './lib/football-delivery.mjs';

const [expected, purgeFile, ...extra] = process.argv.slice(2);
if (!/^[a-f0-9]{40}-\d+$/.test(expected ?? '') || extra.length) {
    console.error('Usage: node scripts/check-football-delivery.mjs <full-sha>-<deploy-run> [purge-batch.json]');
    process.exit(2);
}
let batch;
if (purgeFile !== undefined) {
    try {
        batch = JSON.parse(readFileSync(purgeFile, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
        console.error('Expected a local JSON object from a purge-batch summary.');
        process.exit(2);
    }
    const state = consumerState(batch, expected);
    console.error('Purge consumer:', state);
    if (state !== 'acknowledged') process.exitCode = 1;
}
const origin = 'https://gameonpaper.com';
const routes = ['/game/401729745', '/nfl/year/2025/team/12'];
const browser = await (await loadChromium()).launch(launchOptions());
async function read(path) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 },
        isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    let phase = 'setup';
    try {
        const page = await context.newPage();
        await page.route('**/*', route => {
            const req = route.request();
            return allowResource(req, origin + path) ? route.continue() : route.abort();
        });
        await page.addInitScript(() => {
            // LCP stops updating in the background. Returning to the tab
            // before the final snapshot cannot recover that missing interval.
            window.backgrounded = document.hidden;
            document.addEventListener('visibilitychange', () => {
                if (document.hidden) window.backgrounded = true;
            });
            // Never record text, selectors, URLs or arbitrary class names.
            const area = node => {
                const el = node?.nodeType === 1 ? node : node?.parentElement;
                if (!el) return 'unknown';
                for (const tag of ['nav', 'header', 'table', 'footer', 'main']) {
                    if (el.closest(tag)) return tag;
                }
                if (el.matches('.container, .container-fluid')) return 'page-container';
                return 'other';
            };
            if (PerformanceObserver.supportedEntryTypes.includes('layout-shift')) {
                window.shifts = [];
                new PerformanceObserver(list => {
                    for (const { value, startTime, hadRecentInput, sources } of list.getEntries()) {
                        const regions = [...new Set((sources ?? []).map(source => area(source.node)))];
                        window.shifts.push({ value, startTime, hadRecentInput, regions });
                        if (!hadRecentInput && value > (window.largestShift?.value ?? 0)) {
                            window.largestShift = { value, atMs: Math.round(startTime), areas: regions };
                        }
                    }
                }).observe({ type: 'layout-shift', buffered: true });
            }
            new PerformanceObserver(list => {
                const last = list.getEntries().at(-1);
                window.lastPaint = last?.startTime;
                window.paintArea = area(last?.element);
                window.paintType = last?.url ? 'image' : 'text';
            }).observe({ type: 'largest-contentful-paint', buffered: true });
        });
        phase = 'navigation';
        const response = await page.goto(origin + path, { waitUntil: 'load', timeout: 30000 });
        const status = response?.status();
        if (status !== 200) return { status, phase };
        phase = 'visual-readiness';
        let readinessTimeout = false;
        try {
            await page.waitForFunction(firstScreenReady, undefined, { timeout: 5000 });
        } catch (error) {
            if (error.name !== 'TimeoutError') throw error;
            readinessTimeout = true;
        }
        // A late hero image can become the largest paint just before
        // sampling ends. Give it the same observation window as earlier paints.
        await page.waitForTimeout(PAINT_WINDOW_MS);
        if (!readinessTimeout) {
            try {
                await page.waitForFunction(ms => performance.now() - window.lastPaint >= ms,
                    PAINT_WINDOW_MS, { timeout: 5000 });
            } catch (error) {
                if (error.name !== 'TimeoutError') throw error;
                readinessTimeout = true;
            }
        }
        const screen = await page.evaluate(firstScreenReady, true);
        phase = 'measurement';
        const { shifts, ...timing } = await page.evaluate(() => ({
            shifts: window.shifts,
            backgrounded: window.backgrounded,
            paintWindowMs: window.lastPaint ? Math.floor(performance.now() - window.lastPaint) : null,
            canonical: document.querySelector('link[rel="canonical"]')?.href === location.href,
            version: (() => {
                const versions = [...document.querySelectorAll('.container-fluid.border-top .text-muted > p')]
                    .map(p => p.textContent.trim()).filter(value => value.startsWith('App version:'));
                return versions.length === 1 ? versions[0].match(/^App version:\s*([a-f0-9]{40}-\d+)$/)?.[1] ?? null : null;
            })(),
            responseStartMs: Math.round(performance.timeOrigin + performance.getEntriesByType('navigation')[0].responseStart),
            ttfb: Math.round(performance.getEntriesByType('navigation')[0].responseStart),
            lcp: Math.round(window.lastPaint) || null,
            paintType: window.paintType ?? null,
            paintArea: window.paintArea ?? null,
            largestShift: window.largestShift ?? null,
            overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth),
        }));
        // The biggest single shift can fall outside the window that determines CLS.
        const worstWindow = shifts ? layoutShiftWindow(shifts) : null;
        const cls = shifts ? (worstWindow?.score ?? 0) : null;
        // Late assets can look complete at the end without a full observation window.
        const headers = response.headers();
        return { status, ...screen, readinessTimeout, cls, worstWindow, cache: cacheState(headers['cf-cache-status']),
            ageSeconds: ageSeconds(headers.age), ...timing };
    } catch { return { status: null, phase }; }
    finally { await context.close(); }
}
try {
    const readings = new Map(routes.map(path => [path, []]));
    for (let round = 0; round < 3; round++) {
        for (const path of round % 2 ? routes.toReversed() : routes) {
            const samples = readings.get(path);
            // Do not retry challenges, unexpected documents or superseded builds.
            if (samples.length && deliveryState(samples.at(-1), expected) !== 'matched') continue;
            samples.push(await read(path));
        }
    }
    for (const [path, samples] of readings) {
        const summary = mobileSummary(samples, expected);
        const receipt = receiptEvidence(batch, samples, expected);
        console.log(JSON.stringify({ path, expected, ...receipt, samples, ...summary }));
        // A timing median may still be useful when the browser lacks layout-shift support.
        if (!summary.complete || !summary.layoutMeasured || (batch && !receipt.currentPair)) process.exitCode = 1;
    }
} finally { await browser.close(); }
