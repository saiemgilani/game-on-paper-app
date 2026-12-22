import type { APIContext, MiddlewareHandler } from 'astro';
import { isAdminOwner } from '../utils/adminAuth';
import { isFeatureEnabled } from '../utils/features';
import { inspect, samples, selection } from './accessPolicy';

// Report only fixed hints after the owner and policy checks. A route may
// deliberately hide private data failures behind a 404 or a rewrite.
function missingDocument(path: string, status: number): string {
    const prefix = `Plan allows this route. No preview document was returned (HTTP ${status}).`;
    if (status >= 300 && status < 400) return prefix + ' Check the route’s subscription and flag settings.';
    if (path.startsWith('/pro/mbb/')) return prefix + ' Check the Pro bucket for the matching player or roster JSON in the current pro/mbb release.';
    if (path === '/pro/odds') return prefix + ' Check the Pro bucket and the latest pro/odds/odds.json snapshot.';
    if (path === '/nba/team/1610612751/cap') {
        return prefix + ' Check the cap data configuration, the gop_team_cap.json release and the Brooklyn sheet.';
    }
    return prefix + ' Check data availability and route flags.';
}

// One server-rendered document per explicit selection. Never navigate a real account in the frame.
export async function renderSample(context: APIContext, next: Parameters<MiddlewareHandler>[1]): Promise<Response> {
    // The sandbox gives the document an opaque origin. Allow site CSS explicitly.
    const origin = context.url.origin;
    const headers = {
        'Cache-Control': 'private, no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow',
        'Content-Security-Policy': `sandbox; default-src 'none'; style-src 'self' ${origin} 'unsafe-inline'; img-src 'self' data: https://a.espncdn.com; font-src 'self' data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`,
    };
    const deny = (status: number, message: string) => new Response(message, { status, headers });
    if (!isAdminOwner(context.locals) || !isFeatureEnabled('admin-access', context.locals)) return deny(404, 'Not found');
    if (context.request.method !== 'GET') return deny(405, 'GET only');
    const params = context.url.searchParams;
    const audience = selection(params);
    const sample = samples.find(s => s.path === params.get('frame') && !s.matrixOnly);
    if (!sample || !audience) return deny(400, 'Choose a listed page and plan.');
    const { access, locals, reason } = inspect(sample, audience);
    if (access !== 'Open' && access !== 'Teaser') return deny(403, reason);
    // next(request) rewrites once, after the owner check. Strip every inherited identity and
    // override, even when the operator has both an admin cookie and a paid account.
    const target = new Request(new URL(sample.path, context.url));
    for (const key of ['adminUser', 'adminActor', 'adminPending', 'plusTeaser'] as const) delete context.locals[key];
    Object.assign(context.locals, locals);
    try {
        const response = await next(target);
        if (response.status !== 200 || !response.headers.get('content-type')?.startsWith('text/html')) {
            await response.body?.cancel();
            return deny(502, missingDocument(sample.path, response.status));
        }
        // Sandbox in the response too, including direct navigation. No forms, links, scripts,
        // secondary frames, session cookies or redirects can escape the snapshot.
        const snapshot = new Response(response.body, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
        return new HTMLRewriter()
            .on('script, iframe, object, embed, meta[http-equiv], base', { element(el) { el.remove(); } })
            // An opaque frame cannot make anonymous CORS stylesheet requests to the site.
            // CSS remains restricted to this request's origin by CSP.
            .on('link[rel="stylesheet"][crossorigin]', { element(el) { el.removeAttribute('crossorigin'); } })
            .on('link[rel="preload"][as="font"]', { element(el) { el.remove(); } })
            .on('a, area', { element(el) { el.removeAttribute('href'); } })
            .on('form, button, input, textarea, select', { element(el) { el.setAttribute('inert', ''); } })
            .transform(snapshot);
    } catch {
        return deny(502, 'Unable to render this preview. Check data availability and route flags.');
    } finally {
        // A rewritten page can opt into caching. Clear its Astro policy after rendering.
        try { context.cache?.set(false); } catch { /* no cache provider in dev */ }
    }
}
