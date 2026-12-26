// Read-only diagnostics for the public install shell. Run from the deployed
// revision, without a cookie. No service worker registration or push delivery.
import { readFile } from 'node:fs/promises';
import { launchOptions, loadChromium } from './lib/browser.mjs';
import { assetText, inspect, origin, paths, publicPolicy, readBrowserBody, shellSummary } from './lib/install-shell.mjs';

const timeout = 20_000;
const policy = publicPolicy(await readFile(new URL('../public/_headers', import.meta.url), 'utf8'));
const chromium = await loadChromium();
const browser = await chromium.launch(launchOptions());

async function nodeRead(url) {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    return { status: res.status, headers: Object.fromEntries(res.headers),
        text: assetText(await res.arrayBuffer(), res.headers.get('content-type')) };
}

async function chromeRead(url) {
    // Separate fresh sessions so an earlier challenge cannot change later results.
    const context = await browser.newContext({ serviceWorkers: 'block', javaScriptEnabled: false });
    try {
        const page = await context.newPage();
        await page.route('**/*', (route) => {
            const req = route.request();
            return req.isNavigationRequest() && req.url() === url ? route.continue() : route.abort();
        });
        const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
        if (!res || res.url() !== url) throw new Error('unexpected navigation');
        return { status: res.status(), headers: res.headers(), text: await readBrowserBody(res, timeout) };
    } finally {
        await context.close();
    }
}

const rows = [];
try {
    for (const [path, { file, types }] of Object.entries(paths)) {
        const expected = file ? assetText(await readFile(new URL('../public/' + file, import.meta.url)), types[0]) : undefined;
        for (const [client, read] of Object.entries({ node: nodeRead, chromium: chromeRead })) {
            let result;
            try {
                result = inspect(path, await read(origin + path), expected, policy);
            } catch (error) {
                result = { state: 'unavailable', error: error.name };
            }
            rows.push({ path, client, state: result.state });
            console.log(JSON.stringify({ at: new Date().toISOString(), path, client, ...result }));
            if (result.state !== 'match') process.exitCode = 1;
        }
    }
} finally {
    // Keep stdout machine-readable as one record per request.
    console.error(JSON.stringify(shellSummary(rows)));
    await browser.close();
}
