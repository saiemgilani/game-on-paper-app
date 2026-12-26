import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import edge from './fixtures/flag-evidence/edge-2026-12-26.json';
import { inspect, readBrowserBody, shellSummary } from '../scripts/lib/install-shell.mjs';

// Public anonymous probe, 2026-12-26 02:50 UTC. Only paths, clients and states retained.
test('distinguishes a common challenge from a browser-only failure and a broken comparison', () => {
    const rows = edge.shell;
    const report = shellSummary(rows);
    expect(report.matched).toEqual(['/sw.js']);
    expect(report.challengedBoth).toHaveLength(6);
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
        await expect(readBrowserBody(new Response(offline), 20)).resolves.toBe(offline);
        expect(vi.getTimerCount()).toBe(0);
        const stalled = { text: () => new Promise(() => {}) };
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
