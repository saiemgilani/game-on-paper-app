// POST /admin/api/revenue: the Revenue tab of /admin. {} -> a year of revenue by month, MRR and the daily Stripe
// check's stored result (resources/revenue.ts says what each number is). Behind the /admin gate like everything here,
// and the route takes the owner only (utils/adminAuth.ts isAdminOwner), never the shared login. It reads and changes
// nothing, so it writes no audit row. A part that could not be read carries its own `error`; the rest still answers.
import type { APIRoute } from 'astro';
import { readRevenue } from '../../../resources/revenue';
import { ownerPostBody } from '../../../utils/adminAuth';

export const prerender = false;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export const POST: APIRoute = async ({ request, locals }) => {
    const ask = await ownerPostBody(request, locals);
    if (ask instanceof Response) return ask;
    return json(await readRevenue());
};
