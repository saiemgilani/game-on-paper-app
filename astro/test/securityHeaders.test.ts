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
    test('the policy covers what the pages load, each origin in the directive that needs it', () => {
        const policy = Object.fromEntries(CSP_REPORT_ONLY.split('; ').map((d) => { const [k, ...v] = d.split(' '); return [k, v]; }));
        const need: Record<string, string[]> = {
            'script-src': ["'self'", 'https://plausible.io', 'https://challenges.cloudflare.com'],
            'connect-src': ["'self'", 'https://plausible.io'],
            'img-src': ['https://a.espncdn.com', 'https://s.espncdn.com', 'https://raw.githubusercontent.com', 'data:'],
            'frame-src': ['https://www.youtube-nocookie.com', 'https://challenges.cloudflare.com'],
            'frame-ancestors': ["'self'"],
            'object-src': ["'none'"],
            'report-uri': ['/api/csp-report'],
        };
        for (const [directive, sources] of Object.entries(need)) expect(policy[directive], directive).toEqual(expect.arrayContaining(sources));
        expect(CSP_REPORT_ONLY).not.toContain('api.gameonpaper.com'); // called by the Worker only, never a browser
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
    test('keeps every Set-Cookie and a bodiless 304', () => {
        const h = new Headers({ 'content-type': 'text/html' });
        h.append('Set-Cookie', 'a=1; Path=/');
        h.append('Set-Cookie', 'b=2; Path=/');
        const res = withSecurityHeaders(new Response('<p>hi</p>', { headers: h }));
        expect(res.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/']);
        const notModified = withSecurityHeaders(new Response(null, { status: 304, headers: { ETag: '"x"' } }));
        expect(notModified.status).toBe(304);
        expect(notModified.body).toBeNull();
        expect(notModified.headers.get('ETag')).toBe('"x"');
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
    const post = (body: BodyInit, ip = '192.0.2.1') => cspReport({ request: new Request('https://gameonpaper.com/api/csp-report',
        { method: 'POST', body, headers: { 'cf-connecting-ip': ip } }) } as any);
    const report = (r: Record<string, string>) => JSON.stringify({ 'csp-report': { 'effective-directive': 'img-src', ...r } });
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
    test('drops browser-extension reports, logs a blob: or data: URL by its scheme only', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await post(report({ 'blocked-uri': 'chrome-extension://abc/inject.js' }), '192.0.2.2');
        await post(report({ 'source-file': 'moz-extension://abc/x.js', 'blocked-uri': 'inline' }), '192.0.2.2');
        expect(warn).not.toHaveBeenCalled();
        await post(report({ 'blocked-uri': 'blob:https://gameonpaper.com/1234-uuid' }), '192.0.2.2');
        await post(report({ 'blocked-uri': 'data:image/png;base64,AAAA' }), '192.0.2.2');
        expect(warn.mock.calls.map((c) => JSON.parse((c[0] as string).slice('csp-report '.length))['blocked-uri'])).toEqual(['blob:', 'data:']);
        warn.mockRestore();
    });
    test('logs at most 30 reports a minute from one IP', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        for (let i = 0; i < 35; i++) expect((await post(report({ 'blocked-uri': 'https://x.example/a' }), '192.0.2.3')).status).toBe(204);
        expect(warn).toHaveBeenCalledTimes(30);
        await post(report({ 'blocked-uri': 'https://x.example/a' }), '192.0.2.4'); // another IP still logs
        expect(warn).toHaveBeenCalledTimes(31);
        warn.mockRestore();
    });
});
