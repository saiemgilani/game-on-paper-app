import type { APIRoute } from 'astro';
import { accessSources } from '../../../admin/accessSources';
import { isAdminOwner } from '../../../utils/adminAuth';
import { isFeatureEnabled } from '../../../utils/features';

export const prerender = false;

export const GET: APIRoute = async ({ locals, request }) => {
    const headers = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' };
    if (!isAdminOwner(locals) || !isFeatureEnabled('admin-access', locals))
        return new Response('Not found', { status: 404, headers });
    if (request.method !== 'GET') return new Response(null, { status: 405, headers });
    return Response.json(await accessSources(), { headers });
};
