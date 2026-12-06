import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { ENTITLEMENT_TIERS, isEmail, normalizeEmail, PRO_ADDONS, PRO_TIERS, type EntitlementTier, type ProAddon } from '../../../utils/pro';
import { isFeatureEnabled } from '../../../utils/features';
import { deleteEntitlement, updateEntitlement } from '../../../resources/pro';
import { grantEntitlement } from '../../../utils/entitlements';
import { auditAdmin } from '../../../utils/telemetry';
import { capRequest, tooLarge } from '../../../utils/feedback';

export const prerender = false;

// Hand-entered Game on Paper Pro and Plus entitlements (KV pro:ent:<email>), for invoiced plans and
// corrections; card sales arrive through the Stripe webhook. Behind /admin auth via the middleware.
// A save merges (utils/entitlements.ts): granting `plus` to a Pro holder keeps the Pro tier and records
// the Plus end date beside it; granting a Pro tier keeps a paid Plus end date. To take a tier away,
// remove the row and grant again.
//   GET  ?email=a@b.c                          -> the stored row, expired or not
//   POST form {email, tier, expires, team?, action=save|remove} -> 303 back to /admin
// `expires` is a date (YYYY-MM-DD); access runs to the end of that day, UTC.
export const GET: APIRoute = async ({ url }) => {
    const email = normalizeEmail(url.searchParams.get('email'));
    if (!isEmail(email)) return Response.json({ ok: false, error: 'email required' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    const row = await (env as any).SESSION.get(`pro:ent:${email}`, 'json');
    return Response.json({ ok: true, email, entitlement: row }, { headers: { 'Cache-Control': 'no-store' } });
};

export const POST: APIRoute = async ({ request, locals }) => {
    let form: FormData | null = null;
    try {
        const capped = await capRequest(request, 4 * 1024); // email, tier, date, team, action
        if (!capped) return tooLarge();
        form = await capped.formData();
    } catch { /* falls to the 400 */ }
    const field = (k: string) => String(form?.get(k) ?? '').trim();
    const email = normalizeEmail(field('email'));
    const back = (status: string) => new Response(null, {
        status: 303, headers: { Location: `/admin?pro=${encodeURIComponent(status)}`, 'Cache-Control': 'no-store' },
    });
    if (!isEmail(email)) return back('error: not an email');
    if (field('action') === 'remove') {
        await deleteEntitlement(email);
        auditAdmin(locals, 'pro-entitlement', `remove ${email}`, true);
        return back(`removed ${email}`);
    }
    const tier = field('tier') as EntitlementTier;
    // 'gop-plus': `plus` is a tier too (Plus only); off, the Pro tiers only, as before
    const tiers: readonly string[] = isFeatureEnabled('gop-plus', locals) ? ENTITLEMENT_TIERS : PRO_TIERS;
    const day = field('expires');
    if (!tiers.includes(tier) || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day))) {
        return back('error: tier and an expiry date are required');
    }
    // a Plus row is the tier and its expiry only: a Program team or a Pro add-on means nothing there
    const isPlus = tier === 'plus';
    const team = isPlus ? '' : field('team').slice(0, 100);
    const addons = isPlus ? [] : (form?.getAll('addons') ?? []).map(String).filter((a): a is ProAddon => (PRO_ADDONS as readonly string[]).includes(a));
    const row = await updateEntitlement(email, (cur) => grantEntitlement(cur, isPlus
        ? { tier, expires: `${day}T23:59:59Z` }
        : { tier, expires: `${day}T23:59:59Z`, team, addons }));
    auditAdmin(locals, 'pro-entitlement', `${email} ${tier}${addons.length ? `+${addons.join('+')}` : ''} to ${day}${team ? ` (${team})` : ''}`, true);
    const kept = row && row.tier !== tier ? ` (kept ${row.tier} to ${row.expires.slice(0, 10)})` : '';
    return back(`saved ${email}: ${tier} to ${day}${kept}`);
};
