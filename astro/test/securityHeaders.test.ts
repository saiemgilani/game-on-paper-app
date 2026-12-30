import { describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { FLAGS } from '../src/utils/features';
import { playerPhotoSrc } from '../src/utils/league';
import { CSP_POLICY, cspHeader, EMBED_CSP_POLICY, SECURITY_HEADERS, withPreviewCsp, withSecurityHeaders } from '../src/utils/securityHeaders';
import { POST as cspReport } from '../src/pages/api/csp-report';

// Lane G12 (ACC-2026-0183): every Worker response carries the security headers, cache HITs included, and the
// static files get the same ones from public/_headers.
const html = (headers: Record<string, string> = {}) =>
    new Response('<p>hi</p>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } });
// the header the public gets the policy in, and the one it must not get, as 'csp-enforce' stands
const PUBLIC_CSP = FLAGS['csp-enforce'] === 'on' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only';
const OTHER_CSP = FLAGS['csp-enforce'] === 'on' ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy';

describe('withSecurityHeaders', () => {
    test('adds HSTS, nosniff, frame and referrer headers, and the policy on HTML', () => {
        const res = withSecurityHeaders(html());
        expect(res.headers.get('Strict-Transport-Security')).toBe('max-age=31536000');
        expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
        expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
        expect(res.headers.get(PUBLIC_CSP)).toBe(CSP_POLICY);
        expect(res.headers.has(OTHER_CSP)).toBe(false); // one or the other, never both
    });
    test('the policy covers what the pages load, each origin in the directive that needs it', () => {
        const policy = Object.fromEntries(CSP_POLICY.split('; ').map((d) => { const [k, ...v] = d.split(' '); return [k, v]; }));
        const need: Record<string, string[]> = {
            'script-src': ["'self'", 'https://plausible.io', 'https://challenges.cloudflare.com', 'https://static.cloudflareinsights.com'],
            'connect-src': ["'self'", 'wss://gameonpaper.com', 'https://plausible.io'],
            'img-src': ['https://a.espncdn.com', 'https://s.espncdn.com', 'https://static.www.nfl.com', 'https://raw.githubusercontent.com', 'data:'],
            'form-action': ["'self'", 'https://checkout.stripe.com'], // /billing/checkout redirects its form post there
            'frame-src': ["'self'", 'https://www.youtube-nocookie.com', 'https://challenges.cloudflare.com'],
            'frame-ancestors': ["'self'"],
            'object-src': ["'none'"],
            'report-uri': ['/api/csp-report'],
        };
        for (const [directive, sources] of Object.entries(need)) expect(policy[directive], directive).toEqual(expect.arrayContaining(sources));
        expect(CSP_POLICY).not.toContain('api.gameonpaper.com'); // called by the Worker only, never a browser
    });
    test("keeps a header the route set, and puts no policy on JSON", () => {
        const res = withSecurityHeaders(html({ 'Referrer-Policy': 'no-referrer' }));
        expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
        const json = withSecurityHeaders(Response.json({ ok: true }));
        expect(json.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(json.headers.has(PUBLIC_CSP)).toBe(false);
    });
    test("keeps a route's own policy: /admin/access's sandboxed page sample is stricter than the site's", () => {
        const res = withSecurityHeaders(html({ 'Content-Security-Policy': "sandbox; default-src 'none'" }));
        expect(res.headers.get('Content-Security-Policy')).toBe("sandbox; default-src 'none'");
        expect(res.headers.has('Content-Security-Policy-Report-Only')).toBe(false);
    });
    test('a player photo comes from a host img-src allows: NFL.com from the roster, ESPN without one', () => {
        const allowed = CSP_POLICY.split('; ').find((d) => d.startsWith('img-src '))!.split(' ');
        // a real headshot URL, as the roster data holds it
        const nfl = playerPhotoSrc('nfl', 3139477, 'https://static.www.nfl.com/image/private/f_auto,q_auto/league/a014sgzctarbvhwb35lw');
        expect(new URL(nfl).origin).toBe('https://static.www.nfl.com');
        for (const src of [nfl, playerPhotoSrc('nfl', 3139477, null)]) expect(allowed).toContain(new URL(src).origin);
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

describe("'csp-enforce'", () => {
    test('the public gets the enforced header only when it is on: preview and off report only', () => {
        expect(cspHeader('on')).toBe('Content-Security-Policy');
        for (const state of ['preview', 'off']) expect(cspHeader(state)).toBe('Content-Security-Policy-Report-Only');
        expect(cspHeader()).toBe(PUBLIC_CSP); // the flag's own state
    });
    test.skipIf(FLAGS['csp-enforce'] !== 'preview')("in preview, a preview viewer's page enforces it and leaves the Worker with that header alone", () => {
        const res = withSecurityHeaders(withPreviewCsp({ preview: true }, html()));
        expect(res.headers.get('Content-Security-Policy')).toBe(CSP_POLICY);
        expect(res.headers.has('Content-Security-Policy-Report-Only')).toBe(false);
    });
    test('nobody else does: this render is cached, and a header kept with it would outlive a rollback', () => {
        for (const locals of [undefined, {}, { preview: false }, { preview: false, flagOverrides: { 'csp-enforce': true } }])
            expect(withPreviewCsp(locals as any, html()).headers.has('Content-Security-Policy')).toBe(false);
        // an admin looking at the public page (?admin_view=live) sees what the public gets; ?flags=csp-enforce:off does too
        expect(withPreviewCsp({ preview: false, adminAuthed: true } as any, html()).headers.has('Content-Security-Policy')).toBe(FLAGS['csp-enforce'] === 'on');
        expect(withPreviewCsp({ preview: true, adminAuthed: true, flagOverrides: { 'csp-enforce': false } } as any, html()).headers.has('Content-Security-Policy')).toBe(false);
    });
    test("a route's own policy is kept, and JSON gets none", () => {
        expect(withPreviewCsp({ preview: true }, html({ 'Content-Security-Policy': "default-src 'none'" })).headers.get('Content-Security-Policy')).toBe("default-src 'none'");
        expect(withPreviewCsp({ preview: true }, Response.json({})).headers.has('Content-Security-Policy')).toBe(false);
    });
    test('the middleware sets it on the render it also marks no-store', async () => {
        const { finalizePage } = await import('../src/utils/responsePolicy');
        const url = new URL('https://gameonpaper.com/preview/pricing');
        const ctx = (locals: object) => ({ request: new Request(url), url, locals, cache: { set: vi.fn(), options: null } }) as any;
        const res = finalizePage(ctx({ preview: true }), html(), url, null);
        expect(res.headers.has('Content-Security-Policy')).toBe(FLAGS['csp-enforce'] !== 'off');
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        const live = new URL('https://gameonpaper.com/pricing');
        expect(finalizePage({ ...ctx({ preview: false }), request: new Request(live), url: live }, html(), live, null).headers.has('Content-Security-Policy')).toBe(false);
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
            expect(res.headers.get(PUBLIC_CSP)).toBe(CSP_POLICY);
        }
    });
});

describe('public/_headers', () => {
    test("the static files get the same headers as the Worker sets, the policy's header name following 'csp-enforce'", () => {
        const file = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
        const block = file.slice(file.indexOf('\n/*\n'));
        for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, [PUBLIC_CSP]: CSP_POLICY }))
            expect(block).toContain(`\n  ${k}: ${v}\n`);
        expect(block).not.toContain(`\n  ${OTHER_CSP}: `);
        expect(block).not.toMatch(/Cache-Control/); // the adapter's /_astro/* rule owns Cache-Control
    });
});

describe('POST /api/csp-report', () => {
    const post = (body: BodyInit, ip = '192.0.2.1') => cspReport({ request: new Request('https://gameonpaper.com/api/csp-report',
        { method: 'POST', body, headers: { 'cf-connecting-ip': ip } }) } as any);
    const report = (r: Record<string, string>) => JSON.stringify({ 'csp-report': { 'effective-directive': 'img-src', ...r } });
    test('retains the location of a Chromium report-only violation without logging private data', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const raw = readFileSync(new URL('./fixtures/csp-chromium-report.json', import.meta.url), 'utf8');
            const event = JSON.parse(raw)['csp-report'];
            expect((await post(raw)).status).toBe(204);
            const logged = () => JSON.parse(warn.mock.calls.at(-1)![0].slice('csp-report '.length));
            expect(logged()).toMatchObject({ 'column-number': '9', 'line-number': '1', 'status-code': '200',
                'effective-directive': 'script-src-elem', disposition: 'report', 'blocked-uri': 'inline' });
            expect(JSON.stringify(logged())).not.toMatch(/trial|private|original-policy|script-sample/);
            await post(JSON.stringify({ 'csp-report': { ...event, 'status-code': 'private', 'column-number': '-1' } }));
            expect(logged()).not.toHaveProperty('status-code');
            expect(logged()).not.toHaveProperty('column-number');
            await post(report({ 'source-file': 'blob:chrome-extension://example/123' }));
            await post(JSON.stringify({ 'csp-report': { ...event, 'source-file': '\u0000 chrome-extension://example/x.js' } }));
            await post(JSON.stringify({ 'csp-report': { 'line-number': 10, 'status-code': 404 } }));
            expect(warn).toHaveBeenCalledTimes(2);
        } finally { warn.mockRestore(); }
    });
    test('a browser batch logs only its first useful violation using the legacy redaction rules', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const event = JSON.parse(readFileSync(new URL('./fixtures/csp-chromium-report.json', import.meta.url), 'utf8'))['csp-report'];
            const body = { effectiveDirective: event['effective-directive'], blockedURL: event['blocked-uri'],
                sourceFile: event['source-file'], lineNumber: event['line-number'], columnNumber: event['column-number'],
                statusCode: event['status-code'], disposition: event.disposition, sample: 'private' };
            const item = { type: 'csp-violation', url: event['document-uri'], body };
            await post(JSON.stringify([null, { ...item, type: 'other' }, { ...item, body: {} },
                { ...item, body: { ...body, sourceFile: 'chrome-extension://private' } },
                { ...item, body: { ...body, blockedURL: 'blob: \u001ffilesystem: moz-extension://private', lineNumber: 9 } },
                { ...item, body: { ...body, sourceFile: 'blob:filesystem:chrome-extension://private', lineNumber: 10 } },
                { ...item, body: { ...body, sourceFile: '\u001f  moz-extension://private', lineNumber: 20 } },
                { ...item, url: 'moz-extension://private', body: { ...body, documentURL: event['document-uri'], lineNumber: 7 } },
                { ...item, body: { ...body, blockedURL: 'blob:chrome-\nextension://private', lineNumber: 8 } }, item, item]));
            expect(warn).toHaveBeenCalledTimes(1);
            const line = warn.mock.calls[0][0] as string;
            expect(line).not.toMatch(/trial|private|sample/);
            expect(JSON.parse(line.slice('csp-report '.length))).toMatchObject({
                'line-number': '1', 'effective-directive': 'script-src-elem', 'blocked-uri': 'inline',
                page: event['document-uri'].split('?')[0],
            });
        } finally { warn.mockRestore(); }
    });
    test("says whether the report's policy is the one we send now, and never logs the policy", async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const event = JSON.parse(readFileSync(new URL('./fixtures/csp-chromium-report.json', import.meta.url), 'utf8'))['csp-report'];
            const labels = async (policy: unknown) => {
                await post(JSON.stringify({ 'csp-report': { ...event, 'original-policy': policy } }), '192.0.2.5');
                await post(JSON.stringify([{ type: 'csp-violation', url: event['document-uri'],
                    body: { effectiveDirective: 'img-src', blockedURL: 'inline', originalPolicy: policy } }]), '192.0.2.5');
                const lines = warn.mock.calls.splice(0).map(([l]) => l as string);
                expect(lines).toHaveLength(2);
                for (const l of lines) expect(l).not.toMatch(/original|plausible|report-uri|default-src/);
                return lines.map((l) => JSON.parse(l.slice('csp-report '.length)).policy);
            };
            expect(await labels(CSP_POLICY)).toEqual(['current', 'current']);
            expect(await labels(EMBED_CSP_POLICY)).toEqual(['current', 'current']);
            // the same policy written back another way: directives and sources reordered, a full report-uri
            const rewritten = CSP_POLICY.replace('report-uri /', 'report-uri https://gameonpaper.com/').split('; ').reverse()
                .map((d) => { const [k, ...v] = d.split(' '); return [k, ...v.reverse()].join(' '); }).join(';  ') + ';';
            expect(await labels(rewritten)).toEqual(['current', 'current']);
            // a policy with one source fewer (Cloudflare's script, added in PR 989), and the fixture's own
            expect(await labels(CSP_POLICY.replace(' https://static.cloudflareinsights.com', ''))).toEqual(['other', 'other']);
            expect(await labels(event['original-policy'])).toEqual(['other', 'other']);
            for (const none of [undefined, null, '', '  ', { a: 1 }]) expect(await labels(none)).toEqual([undefined, undefined]);
        } finally { warn.mockRestore(); }
    });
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
    test('relative, malformed and nonstring reports never log their queries or object contents', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            await post(JSON.stringify({ 'csp-report': {
                'document-uri': '/pro/auth?token=secret', 'blocked-uri': '//user:private@example.org/foo?token=secret',
                'source-file': { detail: 'secret' }, 'violated-directive': 'script-src#secret', 'line-number': 99,
            } }));
            const line = warn.mock.calls[0][0] as string;
            expect(line).not.toMatch(/secret|private/);
            expect(JSON.parse(line.slice('csp-report '.length))).toMatchObject({
                page: '/pro/auth', 'violated-directive': 'script-src', 'line-number': '99',
            });
        } finally { warn.mockRestore(); }
    });

    test('omits malformed reports, extension noise and non-URI fields containing private paths', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            for (const body of ['{}', '{"csp-report":[]}', report({ 'blocked-uri': ' MOZ-extension://example' })]) {
                expect((await post(body)).status).toBe(204);
            }
            await post(report({ 'line-number': '/private', disposition: '/private',
                'violated-directive': 'script-src https://example.org/private', 'blocked-uri': 'inline' }));
            expect(warn).toHaveBeenCalledOnce();
            expect(JSON.parse(warn.mock.calls[0][0].slice('csp-report '.length))).toEqual({
                'effective-directive': 'img-src', 'violated-directive': 'script-src', 'blocked-uri': 'inline',
            });
        } finally { warn.mockRestore(); }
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
        for (const scheme of ['chrome-extension', 'ms-browser-extension', 'safari-extension:', 'safari-web-extension://abc/x.js'])
            await post(report({ 'blocked-uri': scheme }), '192.0.2.2'); // as reported: the scheme alone, colon or not
        expect(warn).not.toHaveBeenCalled();
        await post(report({ 'blocked-uri': 'filesystem:blob:moz-extension://private' }), '192.0.2.2');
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
