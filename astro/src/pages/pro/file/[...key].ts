import type { APIRoute } from 'astro';
import { claimDownload, isProKey, proFile } from '../../../resources/pro';
import { isFeatureEnabled } from '../../../utils/features';
import { isProMbbPath, proAllows } from '../../../utils/pro';

export const prerender = false;

// /pro/file/<R2 key>: streams a Pro PDF or CSV from the private bucket to an
// entitled viewer. The middleware already answered 403 to anyone else; the check
// is repeated here so the route is safe on its own. Never a redirect to the raw
// object -- the bucket has no public URL, and the Worker is the only reader.
export const GET: APIRoute = async ({ params, locals, request }) => {
    const headers = { 'Cache-Control': 'no-store' };
    const key = params.key ?? '';
    // the tier too (a .pff.pdf report is program/agency only), not just a signed-in viewer
    if (!locals.pro || !proAllows(locals.pro, `/pro/file/${key}`)) return new Response('Forbidden', { status: 403, headers });
    if (isProMbbPath(`/pro/file/${key}`) && !isFeatureEnabled('pro-mbb', locals)) return new Response('Not found', { status: 404, headers });
    if (request?.signal?.aborted) return new Response(null, { status: 499, headers });
    let file: Awaited<ReturnType<typeof proFile>> = null;
    // Astro uses GET for HEAD and discards the body afterwards. A metadata
    // probe must pass the same gates without consuming a download.
    const head = request?.method === 'HEAD';
    try {
        file = isProKey(key) ? await proFile(key, head) : null;
        if (head && request?.signal?.aborted) return new Response(null, { status: 499, headers });
        if (!file) return new Response('Not found', { status: 404, headers });
        // The client can disconnect during the bucket read. Do not spend
        // a download on an abandoned request or leave its stream open.
        // Recheck after the conditional write. A committed debit stays in
        // place, but a disconnected client must not keep the stream open.
        const claimed = !head && !request?.signal?.aborted && await claimDownload(locals.pro, key);
        if (!head && (!claimed || request?.signal?.aborted)) {
            if (file.body instanceof ReadableStream) await file.body.cancel().catch(() => {});
            if (request?.signal?.aborted) return new Response(null, { status: 499, headers });
            return new Response('Download limit reached for today (or this month on Analyst). See /pricing.', { status: 429, headers });
        }
    } catch {
        // A store failure is neither an absent report nor proof of an
        // exhausted allowance. Keep the object key and exception private.
        if (file?.body instanceof ReadableStream) await file.body.cancel().catch(() => {});
        return new Response('Report unavailable', { status: 503, headers });
    }
    return new Response(file.body, {
        headers: {
            ...headers,
            'Content-Type': file.contentType,
            'Content-Length': String(file.size),
            'Content-Disposition': `attachment; filename="${key.split('/').slice(-3).join('-')}"`,
        },
    });
};
