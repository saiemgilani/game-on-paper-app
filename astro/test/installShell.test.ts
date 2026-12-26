import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import edge from './fixtures/flag-evidence/edge-2026-12-26.json';
import { assetText, inspect, paths, publicPolicy, readBrowserBody, shellSummary } from '../scripts/lib/install-shell.mjs';
import manifest from '../public/app.webmanifest?raw';

const icons = (JSON.parse(manifest).icons as { src: string }[]).map(icon => icon.src);

// Public anonymous probe, 2026-12-26 02:50 UTC. Only paths, clients and states retained.
test('distinguishes a common challenge from a browser-only failure and a broken comparison', () => {
    // Include the four additional matched icon controls captured at 06:57 UTC.
    const rows = [...edge.shell, ...icons.flatMap(path => ['node', 'chromium'].map(client => ({ path, client, state: 'match' })))];
    const report = shellSummary(rows);
    expect(report.matched).toEqual(['/sw.js', ...icons]);
    expect(shellSummary(edge.shell).incomplete).toEqual(icons);
    expect(report.challengedBoth).toHaveLength(6);
    expect(report.unmatchedResponses.workerScript).toEqual([]);
    expect(report.unmatchedResponses.precacheInputs).toEqual(['/offline']);
    expect(report.unmatchedResponses.manifest).toEqual(['/app.webmanifest']);
    expect(report.unmatchedResponses.charts).toEqual(['/charts/league', '/nfl/charts/league', '/charts/trends', '/nfl/charts/trends']);
    const allMatched = shellSummary(rows.map(row => ({ ...row, state: 'match' })));
    expect(allMatched.unmatchedResponses).toEqual({ workerScript: [], precacheInputs: [], manifest: [], charts: [] });
    expect(allMatched.browserLifecycle).toEqual({
        registration: 'not-tested', activation: 'not-tested', precaching: 'not-tested',
    });
    expect(shellSummary(edge.shell).unmatchedResponses.precacheInputs).toContain('/assets/img/web-app-manifest-192x192.png');
    expect(report.challengedOne).toEqual([]);
    expect(report.incomplete).toEqual([]);
    const [first, second, ...rest] = rows;
    const mismatch = { ...first, state: 'wrong-type', ray: 'withheld' };
    const mixed = shellSummary([mismatch, second, ...rest]);
    expect(mixed.challengedOne).toEqual([first.path]);
    expect(mixed.content).toEqual([first.path]);
    expect(JSON.stringify(mixed)).not.toContain('withheld');
    for (const pair of [[first], [first, first], [first, second, second], [first, { ...second, state: 'unavailable' }]]) {
        expect(shellSummary([...pair, ...rest]).incomplete).toEqual([first.path]);
    }
});

const body = (name: string) => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8');
const offline = body('offline.html');
const response = { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' }, text: offline };

test('the precached and install icons match the deployed files byte for byte', async () => {
    for (const path of icons) {
        expect(Object.hasOwn(paths, path)).toBe(true);
        const bytes = readFileSync(new URL('../public' + path, import.meta.url));
        const headers = { 'content-type': 'image/png' };
        const expected = bytes.toString('base64');
        const text = await readBrowserBody({ body: async () => bytes, headers: () => headers }, 100);
        expect(inspect(path, { status: 200, headers, text }, expected).state).toBe('match');
        expect(inspect(path, { status: 200, headers, text: assetText(bytes.subarray(1), 'image/png') }, expected).state).toBe('mismatch');
        expect(inspect(path, response, expected).state).toBe('wrong-type');
        expect(inspect(path, { ...response, text: '<title>Just a moment...</title>' }, expected).state).toBe('challenge');
    }
});

test('shell files require the correct content and MIME type, allowing checkout line endings', () => {
    const lf = offline.replaceAll('\r\n', '\n');
    const crlf = lf.replaceAll('\n', '\r\n');
    expect(crlf).not.toBe(lf);
    expect(inspect('/offline', { ...response, text: crlf }, lf).state).toBe('match');
    expect(inspect('/offline', { ...response, text: lf }, crlf).state).toBe('match');
    expect(inspect('/offline', { ...response, text: offline + '<script></script>' }, offline).state).toBe('mismatch');
    for (const [file, mime] of [['app.webmanifest', 'application/manifest+json'], ['sw.js', 'text/javascript']]) {
        const text = body(file);
        expect(inspect('/' + file, { ...response, text }, text).state).toBe('wrong-type');
        expect(inspect('/' + file, { ...response, text, headers: { 'content-type': mime } }, text).state).toBe('match');
    }
});

test('challenge, access denial, missing file and unrelated HTML are distinct failures', () => {
    // The anonymous browser probe received this title on /offline. The diagnostic never emits the HTML.
    const challenge = { ...response, status: 403, text: '<title>Just a moment...</title>' };
    expect(inspect('/offline', challenge, offline).state).toBe('challenge');
    expect(inspect('/offline', { ...response, headers: { 'cf-mitigated': 'challenge' } }, offline).state).toBe('challenge');
    expect(inspect('/offline', { ...response, status: 403 }, offline).state).toBe('unavailable');
    expect(inspect('/offline', { ...response, status: 404 }, offline).state).toBe('missing');
    expect(inspect('/nfl/charts/league', response).state).toBe('missing-root');
    expect(inspect('/charts/trends', response).state).toBe('missing-root');
});

test.each([
    ['/charts/league', '<div id="multiples-controls"></div>'],
    ['/charts/trends', '<h1>National Trends</h1>'],
])('chart checks distinguish both leagues on %s and reject missing or ambiguous canonicals', (path, marker) => {
    const nfl = '/nfl' + path;
    const link = (route: string) => '<link rel="canonical" href="https://gameonpaper.com' + route + '">';
    const page = (links: string) => ({ ...response, text: links + marker });
    expect(inspect(path, page(link(path))).state).toBe('match');
    expect(inspect(nfl, page(link(nfl))).state).toBe('match');
    expect(inspect(path, page(link(nfl))).state).toBe('wrong-canonical');
    expect(inspect(nfl, page(link(path))).state).toBe('wrong-canonical');
    expect(inspect(path, page('')).state).toBe('wrong-canonical');
    expect(inspect(path, page(link(path) + link(nfl))).state).toBe('wrong-canonical');
});

test('browser reads release timers on success and reject stalled bodies', async () => {
    vi.useFakeTimers();
    try {
        await expect(readBrowserBody({ body: async () => Buffer.from(offline), headers: () => response.headers }, 20)).resolves.toBe(offline);
        expect(vi.getTimerCount()).toBe(0);
        const stalled = { body: () => new Promise(() => {}) };
        const check = expect(readBrowserBody(stalled, 20)).rejects.toMatchObject({ name: 'TimeoutError' });
        await vi.advanceTimersByTimeAsync(20);
        await check;
        expect(vi.getTimerCount()).toBe(0);
    } finally {
        vi.useRealTimers();
    }
});

test('only verified responses supply CSP evidence and raw policy never escapes', () => {
    const headers = { ...response.headers, 'content-security-policy-report-only': "script-src 'nonce-secret'; report-uri /api/csp-report" };
    const result = inspect('/offline', { ...response, headers }, offline);
    expect(result.csp).toEqual({ enforced: false, reportOnly: true, reportsToApp: true });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(inspect('/offline', { ...response, headers, status: 403 }, offline).csp).toBeNull();
    const other = { ...response.headers, 'content-security-policy': 'report-uri /api/csp-report-other' };
    expect(inspect('/offline', { ...response, headers: other }, offline).csp)
        .toEqual({ enforced: true, reportOnly: false, reportsToApp: false });
});

test('anonymous shell checks require the deployed policy, including its mode, only on verified content', () => {
    // The anonymous /sw.js response matched this exact _headers rule on 2026-12-26.
    const worker = body('sw.js');
    const source = body('_headers');
    const rule = publicPolicy(source);
    const enforced = 'content-security-policy';
    const reportOnly = 'content-security-policy-report-only';
    const name = source.toLowerCase().includes(reportOnly + ':') ? reportOnly : enforced;
    const other = name === enforced ? reportOnly : enforced;
    const policy = source.match(/^\s*Content-Security-Policy(?:-Report-Only)?:\s*(.+)$/mi)![1];
    const probe = (headers: Record<string, string>, text = worker) => inspect('/sw.js', {
        status: 200, headers: { 'content-type': 'application/javascript', ...headers }, text,
    }, worker, rule);
    expect(probe({ [name]: policy }).state).toBe('match');
    expect(probe({ [name]: policy }, worker + 'x').state).toBe('mismatch');
    expect(probe({ 'cf-mitigated': 'challenge' }).state).toBe('challenge');
    for (const headers of [
        {}, { [name]: policy + '; script-src nonce-secret' }, { [name]: policy.replace('/api/csp-report', '/elsewhere') },
        { [name]: policy, [other]: policy }, { [other]: policy },
    ]) {
        const result = probe(headers);
        expect(result.state).toBe('policy-drift');
        expect(JSON.stringify(result)).not.toContain('secret');
    }
    const alternate = publicPolicy(source.replace(/^  content-security-policy(?:-report-only)?:/mi, '  ' + other + ':'));
    expect(alternate({ [other]: policy })).toBe(true);
    expect(alternate({ [name]: policy })).toBe(false);
    expect(() => publicPolicy('')).toThrow();
    expect(() => publicPolicy(source + '\n' + source)).toThrow();
    expect(() => publicPolicy(source.replace(/^\/\*$/m, '/unrelated'))).toThrow();
});

test('policy drift remains visible beside a challenge and never qualifies as matched', () => {
    const rows = edge.shell.map(row => row.path !== '/sw.js' ? row : {
        ...row, state: row.client === 'node' ? 'policy-drift' : 'challenge',
    });
    const report = shellSummary(rows);
    expect(report.policyDrift).toEqual(['/sw.js']);
    expect(report.challengedOne).toEqual(['/sw.js']);
    expect(report.matched).toEqual([]);
    expect(report.content).toEqual([]);
});
