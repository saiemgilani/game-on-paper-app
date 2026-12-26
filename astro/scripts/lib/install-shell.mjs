import { JSDOM } from 'jsdom';
import { assetState } from './product-qualification.mjs';

// Only public entry points. No admin cookies, preview keys or account pages.
export const origin = 'https://gameonpaper.com';
export const paths = {
    '/app.webmanifest': { file: 'app.webmanifest', types: ['application/manifest+json', 'application/json'] },
    '/sw.js': { file: 'sw.js', types: ['text/javascript', 'application/javascript'] },
    '/offline': { file: 'offline.html', types: ['text/html'] },
    '/charts/league': { root: 'id="multiples-controls"', types: ['text/html'] },
    '/nfl/charts/league': { root: 'id="multiples-controls"', types: ['text/html'] },
    '/charts/trends': { root: '<h1>National Trends</h1>', types: ['text/html'] },
    '/nfl/charts/trends': { root: '<h1>National Trends</h1>', types: ['text/html'] },
};

// A challenge script may be injected into an otherwise valid page. Only the
// challenge response header or the interstitial title identifies a challenge.
export function inspect(path, { status, headers, text }, expected) {
    const { file, types, root } = paths[path];
    const mime = (headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const ray = headers['cf-ray'] ?? null;
    let state;
    if (headers['cf-mitigated'] === 'challenge' || (mime === 'text/html' && /<title>Just a moment[.]*<\/title>/i.test(text))) {
        state = 'challenge';
    } else if (status === 200 && !types.includes(mime)) {
        state = 'wrong-type';
    } else if (file) {
        state = assetState(status, expected, text);
    } else if (status !== 200) {
        state = 'unavailable';
    } else if (!text.includes(root)) {
        state = 'missing-root';
    } else {
        // Both leagues share page markers. Reject an otherwise valid page for the wrong league.
        const { document } = new JSDOM(text).window;
        const links = document.head.querySelectorAll('link[rel="canonical"]');
        state = links.length === 1 && links[0].getAttribute('href') === origin + path ? 'match' : 'wrong-canonical';
    }
    // Only attribute policy to a verified app response, never to the edge
    // interstitial. Do not write raw policy, reporting URLs or nonces to logs.
    const csp = state === 'match' ? policySummary(headers) : null;
    return { status, mime, state, ray, csp };
}

// Keep paths in every applicable group. A challenge in one client must
// not hide a content or network failure in the other. Never echo headers.
export function shellSummary(rows) {
    const report = { matched: [], challengedBoth: [], challengedOne: [], content: [], incomplete: [] };
    for (const path of Object.keys(paths)) {
        const pair = rows.filter(row => row.path === path);
        if (pair.length !== 2 || !['node', 'chromium'].every(client => pair.some(row => row.client === client))) {
            report.incomplete.push(path);
            continue;
        }
        if (pair.every(row => row.state === 'match')) {
            report.matched.push(path);
            continue;
        }
        const challenges = pair.filter(row => row.state === 'challenge').length;
        if (challenges === 2) report.challengedBoth.push(path);
        if (challenges === 1) report.challengedOne.push(path);
        if (pair.some(row => row.state === 'unavailable')) report.incomplete.push(path);
        if (pair.some(row => !['match', 'challenge', 'unavailable'].includes(row.state))) report.content.push(path);
    }
    return report;
}

function policySummary(headers) {
    const policy = headers['content-security-policy'] ?? '';
    const report = headers['content-security-policy-report-only'] ?? '';
    const endpoint = /(?:^|;)\s*report-uri\s+\/api\/csp-report\s*(?:;|$)/i;
    return { enforced: Boolean(policy.trim()), reportOnly: Boolean(report.trim()),
        reportsToApp: endpoint.test(report) || endpoint.test(policy) };
}

// Playwright's navigation timeout does not cover the subsequent body read.
// On timeout the caller closes the isolated context before probing the next URL.
export async function readBrowserBody(response, timeout) {
    let timer;
    try {
        return await Promise.race([
            response.text(),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new DOMException('Body read timed out', 'TimeoutError')), timeout);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}
