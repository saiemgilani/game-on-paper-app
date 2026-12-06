import { describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { CSP_REPORT_ONLY, SECURITY_HEADERS, withSecurityHeaders } from '../src/utils/securityHeaders';
import { POST as cspReport } from '../src/pages/api/csp-report';

// Lane G12 (ACC-2026-0183): every Worker response carries the security headers, cache HITs included, and the
// static files get the same ones from public/_headers.
const html = (headers: Record<string, string> = {}) =>
    new Response('<p>hi</p>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });

describe('withSecurityHeaders', () => {
    test('adds HSTS, nosniff, frame and referrer headers, and the Report-Only policy on HTML', () => {
        const res = withSecurityHeaders(html());
        expect(res.headers.get('Strict-Transport-Security')).toBe('max-age=31536000');
        expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
        expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
        expect(res.headers.get('Content-Security-Policy-Report-Only')).toBe(CSP_REPORT_ONLY);
        expect(res.headers.has('Content-Security-Policy')).toBe(false); // not enforcing yet
    });
    test('the policy covers what the pages load and reports to the endpoint', () => {
        for (const part of ["frame-ancestors 'self'", "object-src 'none'", 'https://plausible.io', 'https://a.espncdn.com',
            'https://api.gameonpaper.com', 'https://www.youtube-nocookie.com', 'https://raw.githubusercontent.com', 'report-uri /api/csp-report'])
            expect(CSP_REPORT_ONLY).toContain(part);
    });
    test("keeps a header the route set, and puts no policy on JSON", () => {
        const res = withSecurityHeaders(html({ 'Referrer-Policy': 'no-referrer' }));
        expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
        const json = withSecurityHeaders(Response.json({ ok: true }));
        expect(json.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(json.headers.has('Content-Security-Policy-Report-Only')).toBe(false);
    });
    test('copies an immutable response and keeps its status, body and headers', async () => {
        const redirect = Response.redirect('https://gameonpaper.com/nba', 301); // immutable headers
        const res = withSecurityHeaders(redirect);
        expect(res.status).toBe(301);
        expect(res.headers.get('Location')).toBe('https://gameonpaper.com/nba');
        expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
        expect(await withSecurityHeaders(html()).text()).toBe('<p>hi</p>');
    });
});

describe('worker.ts', () => {
    test('a cached (Site) response and an uncached admin render both leave with the headers', async () => {
        vi.resetModules();
        const handle = vi.fn(async () => html());
        vi.doMock('@astrojs/cloudflare/handler', () => ({ handle }));
        const { default: worker } = await import('../src/worker');
        const fetch = vi.fn(async () => html());
        const ctx = { exports: { Site: { fetch } } } as any;
        const cached = await worker.fetch!(new Request('https://gameonpaper.com/nba') as any, {} as Env, ctx);
        const admin = await worker.fetch!(new Request('https://gameonpaper.com/nba', { headers: { cookie: 'gop_admin=1' } }) as any, {} as Env, ctx);
        expect(fetch).toHaveBeenCalledOnce();
        expect(handle).toHaveBeenCalledOnce();
        for (const res of [cached, admin]) {
            expect(res.headers.get('Strict-Transport-Security')).toBe('max-age=31536000');
            expect(res.headers.get('Content-Security-Policy-Report-Only')).toBe(CSP_REPORT_ONLY);
        }
    });
});

describe('public/_headers', () => {
    test('the static files get the same headers as the Worker sets', () => {
        const file = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
        const block = file.slice(file.indexOf('\n/*\n'));
        for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, 'Content-Security-Policy-Report-Only': CSP_REPORT_ONLY }))
            expect(block).toContain(`\n  ${k}: ${v}\n`);
        expect(block).not.toMatch(/Cache-Control/); // the adapter's /_astro/* rule owns Cache-Control
    });
});

describe('POST /api/csp-report', () => {
    const post = (body: BodyInit) => cspReport({ request: new Request('https://gameonpaper.com/api/csp-report', { method: 'POST', body }) } as any);
    test('logs the directive and the page path, never the query string', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const res = await post(JSON.stringify({ 'csp-report': { 'document-uri': 'https://gameonpaper.com/pro/auth?token=secret',
            'effective-directive': 'script-src-elem', 'blocked-uri': 'https://evil.example/x.js?k=leak1', 'source-file': 'https://gameonpaper.com/pro/auth?token=leak2' } }));
        expect(res.status).toBe(204);
        const line = warn.mock.calls[0][0] as string;
        expect(line).toContain('script-src-elem');
        expect(line).toContain('/pro/auth');
        for (const s of ['secret', 'leak1', 'leak2']) expect(line).not.toContain(s);
        expect(line).toContain('https://evil.example/x.js');
        warn.mockRestore();
    });
    test('an empty body is a 204, not an error', async () => {
        expect((await post('')).status).toBe(204);
    });
    test('refuses a body over 8 KB with 413', async () => {
        const res = await post('x'.repeat(8 * 1024 + 1));
        expect(res.status).toBe(413);
    });
});
