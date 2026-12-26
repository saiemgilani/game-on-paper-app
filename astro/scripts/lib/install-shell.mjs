import { JSDOM } from 'jsdom';
import { assetState } from './product-qualification.mjs';

// Only public entry points. No admin cookies, preview keys or account pages.
export const origin = 'https://gameonpaper.com';
// The service worker precaches the 192px icon. A valid manifest alone
// doesn't tell us whether installation can finish or the icons can load.
const icons = ['manifest', 'maskable'].flatMap(kind => [192, 512].map(size =>
    `assets/img/web-app-${kind}-${size}x${size}.png`));
export const paths = {
    '/app.webmanifest': { file: 'app.webmanifest', types: ['application/manifest+json', 'application/json'] },
    '/sw.js': { file: 'sw.js', types: ['text/javascript', 'application/javascript'] },
    '/offline': { file: 'offline.html', types: ['text/html'] },
    ...Object.fromEntries(icons.map(file => ['/' + file, { file, types: ['image/png'] }])),
    '/charts/league': { root: 'id="multiples-controls"', types: ['text/html'] },
    '/nfl/charts/league': { root: 'id="multiples-controls"', types: ['text/html'] },
    '/charts/trends': { root: '<h1>National Trends</h1>', types: ['text/html'] },
    '/nfl/charts/trends': { root: '<h1>National Trends</h1>', types: ['text/html'] },
};

// A challenge script may be injected into an otherwise valid page. Only the
// challenge response header or the interstitial title identifies a challenge.
/**
 * @param {string} path
 * @param {{status: number, headers: Record<string, string>, text: string}} response
 * @param {string} [expected] The deployed file for static asset checks.
 * @param {(headers: Record<string, string>) => boolean} [policy] Optional check for a pinned deployment.
 */
export function inspect(path, response, expected, policy) {
    const { status, headers, text } = response;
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
    if (csp && policy && !policy(headers)) state = 'policy-drift';
    return { status, mime, state, ray, csp };
}

// The same wildcard policy covers both Worker pages and static files. Check
// the anonymous mode and exact value together, without returning either to logs.
export function publicPolicy(source) {
    let wildcard = false;
    let rule;
    for (const line of source.split(/\r?\n/)) {
        if (!line.trim() || line.trimStart().startsWith('#')) continue;
        if (!/^\s/.test(line)) wildcard = line.trim() === '/*';
        const match = line.match(/^\s+(content-security-policy(?:-report-only)?):\s*(.*)$/i);
        if (!match) continue;
        if (!wildcard || rule || !match[2].trim()) throw new Error('Ambiguous public CSP in _headers');
        const key = match[1].toLowerCase();
        const other = key.endsWith('-report-only') ? 'content-security-policy' : 'content-security-policy-report-only';
        rule = headers => headers[key]?.trim() === match[2].trim() && !(other in headers);
    }
    if (!rule) throw new Error('Missing public CSP in _headers');
    return rule;
}

// Keep paths in every applicable group. A challenge in one client must
// not hide a content or network failure in the other. Never echo headers.
export function shellSummary(rows) {
    const report = { matched: [], challengedBoth: [], challengedOne: [], content: [], policyDrift: [], incomplete: [] };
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
        if (pair.some(row => row.state === 'policy-drift')) report.policyDrift.push(path);
        if (pair.some(row => !['match', 'challenge', 'unavailable', 'policy-drift'].includes(row.state))) report.content.push(path);
    }
    // This anonymous HTTP probe blocks service workers. Even perfect
    // responses cannot establish registration, activation or cache writes.
    const unchecked = candidates => candidates.filter(path => !report.matched.includes(path));
    return { ...report, browserLifecycle: {
        registration: 'not-tested', activation: 'not-tested', precaching: 'not-tested',
    }, unmatchedResponses: {
        workerScript: unchecked(['/sw.js']),
        precacheInputs: unchecked(['/offline', '/assets/img/web-app-manifest-192x192.png']),
        manifest: unchecked(['/app.webmanifest', ...icons.map(file => '/' + file)]),
        charts: unchecked(Object.keys(paths).filter(path => paths[path].root)),
    } };
}

function policySummary(headers) {
    const policy = headers['content-security-policy'] ?? '';
    const report = headers['content-security-policy-report-only'] ?? '';
    const endpoint = /(?:^|;)\s*report-uri\s+\/api\/csp-report\s*(?:;|$)/i;
    return { enforced: Boolean(policy.trim()), reportOnly: Boolean(report.trim()),
        reportsToApp: endpoint.test(report) || endpoint.test(policy) };
}

// Compare binary assets losslessly. Decode HTML even on an icon URL so
// a challenge page is identified before checking for an image mismatch.
export function assetText(bytes, contentType) {
    return Buffer.from(bytes).toString(/^image\/png(?:;|$)/i.test(contentType ?? '') ? 'base64' : 'utf8');
}

// Playwright's navigation timeout does not cover the subsequent body read.
// On timeout the caller closes the isolated context before probing the next URL.
export async function readBrowserBody(response, timeout) {
    let timer;
    try {
        return await Promise.race([
            response.body().then(bytes => assetText(bytes, response.headers()['content-type'])),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new DOMException('Body read timed out', 'TimeoutError')), timeout);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}
