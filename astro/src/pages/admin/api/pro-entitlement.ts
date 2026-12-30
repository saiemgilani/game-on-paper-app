import { EntitlementBusy } from '../../../resources/entitlementWrites';
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { ENTITLEMENT_TIERS, isEmail, normalizeEmail, PRO_ADDONS, PRO_TIERS, type EntitlementTier, type ProAddon } from '../../../utils/pro';
import { isFeatureEnabled } from '../../../utils/features';
import { deleteEntitlement, updateEntitlement } from '../../../resources/pro';
import { grantEntitlement, seatContract, seatOrganization, SEAT_TIERS, storedExpiryTime } from '../../../utils/entitlements';
import { auditAdmin } from '../../../utils/telemetry';
import { capRequest, tooLarge } from '../../../utils/feedback';
import { readHold, StripeError, subscriptionIdsFor } from '../../../resources/billing';
import { syncSubscription } from '../../../resources/billingSync';
import { holdReason } from '../../../utils/billing';
import { readSubscriptionViews } from '../../../resources/account';

export const prerender = false;

// Hand-entered Game on Paper Pro and Plus entitlements (KV pro:ent:<email>), for invoiced plans and
// corrections; card sales arrive through the Stripe webhook. Behind /admin auth via the middleware.
// A save merges (utils/entitlements.ts): granting `plus` to a Pro holder keeps the Pro tier and records
// the Plus end date beside it; granting a Pro tier keeps a paid Plus end date. To take a tier away,
// remove the row and grant again.
//   GET  ?email=a@b.c                          -> the stored row, expired or not, and any refund/dispute holds
//                                                 on the address's subscriptions (bill:hold, utils/billing.ts)
//   POST form {email, tier, expires, team?, contract?, action=save|remove} -> 303 back to /admin. `contract` names the
//                                                 contract a Program or Agency seat is under (utils/seatRecord.ts); blank
//                                                 keeps the one on record
//   POST form {email, sub, action=lift-hold}   -> clears that subscription's hold (a mistaken one, an appeal won by
//                                                 hand) and re-applies it from Stripe at once: access returns now
// `expires` is a date (YYYY-MM-DD); access runs to the end of that day, UTC.
export const GET: APIRoute = async ({ url }) => {
    const email = normalizeEmail(url.searchParams.get('email'));
    if (!isEmail(email)) return Response.json({ ok: false, error: 'email required' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    const row = await (env as any).SESSION.get(`pro:ent:${email}`, 'json');
    // a held subscription has no part in the row any more: its id comes from Stripe (complete) and from what
    // /account lists (bill:subs), either one enough when the other can't be read
    const subs = [...new Set([...Object.keys(await readSubscriptionViews(email).catch(() => ({}))),
        ...await subscriptionIdsFor(email).catch(() => [] as string[])])];
    const holds = Object.fromEntries((await Promise.all(subs.map(async (id) => [id, await readHold(id)] as const))).filter(([, h]) => h));
    return Response.json({ ok: true, email, entitlement: row, holds }, { headers: { 'Cache-Control': 'no-store' } });
};

export const POST: APIRoute = async (context) => {
    try {
        return await save(context);
    } catch (err) {
        if (err instanceof EntitlementBusy) return new Response(err.message, { status: 503, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } });
        throw err;
    }
};

const save: APIRoute = async ({ request, locals }) => {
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
    if (field('action') === 'lift-hold') {
        const sub = field('sub');
        if (!/^sub_\w{1,64}$/.test(sub)) return back('error: a subscription id (sub_...) is required');
        let held = false;
        // re-applied now, from Stripe; the sync stores the lifted hold. With no hold it still re-applies (idempotent),
        // so a lift that failed part-way can be pressed again. Closed disputes stay remembered, so a late `created`
        // can't hold it again; a lifted dispute that Stripe later closes `lost` holds again (a real loss).
        let r: Awaited<ReturnType<typeof syncSubscription>>;
        try {
            // Refuse to clear a new dispute that arrived while Stripe was being queried.
            const expected = await readHold(sub);
            r = await syncSubscription(sub, {
                changeHold(current) {
                    if (JSON.stringify(current) !== JSON.stringify(expected)) throw new EntitlementBusy();
                    if (!current || !holdReason(current)) return current;
                    held = true;
                    return { ...current, refunds: [], disputes: [], lost: [] };
                },
            });
        } catch (err) {
            auditAdmin(locals, 'pro-entitlement', `lift-hold ${sub} failed (form ${email})`, false);
            return back(`error: ${sub} not fully applied (${err instanceof StripeError ? `Stripe ${err.status}` : (err as Error).message}); press Lift again`);
        }
        const owner = r.subs[0]?.email;
        if (!owner) return back(`error: ${sub} has no gop_email (not a Checkout subscription); grant by hand instead`);
        auditAdmin(locals, 'pro-entitlement', `lift-hold ${sub} (${owner})`, true);
        return back(`${held ? 'hold lifted on' : 'no hold on'} ${sub} (${owner}), re-applied: ${r.detail}${owner === email ? '' : ` (the form said ${email})`}`);
    }
    if (field('action') === 'remove') {
        await deleteEntitlement(email);
        auditAdmin(locals, 'pro-entitlement', `remove ${email}`, true);
        return back(`removed ${email}`);
    }
    const tier = field('tier') as EntitlementTier;
    // 'gop-plus': `plus` is a tier too (Plus only); off, the Pro tiers only, as before
    const tiers: readonly string[] = isFeatureEnabled('gop-plus', locals) ? ENTITLEMENT_TIERS : PRO_TIERS;
    const day = field('expires');
    if (!tiers.includes(tier) || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(storedExpiryTime(day))) {
        return back('error: tier and an expiry date are required');
    }
    // a Plus row is the tier and its expiry only: a Program team or a Pro add-on means nothing there
    const isPlus = tier === 'plus';
    const team = isPlus ? '' : seatOrganization(field('team'));
    const seat = (SEAT_TIERS as readonly string[]).includes(tier);
    const contract = isPlus ? undefined : seatContract(tier, field('contract'));
    const addons = isPlus ? [] : (form?.getAll('addons') ?? []).map(String).filter((a): a is ProAddon => (PRO_ADDONS as readonly string[]).includes(a));
    const row = await updateEntitlement(email, (cur) => grantEntitlement(cur, isPlus
        ? { tier, expires: `${day}T23:59:59Z` }
        : { tier, expires: `${day}T23:59:59Z`, team, addons, ...(contract ? { contract } : {}) }));
    auditAdmin(locals, 'pro-entitlement', `${email} ${tier}${addons.length ? `+${addons.join('+')}` : ''} to ${day}${team ? ` (${team})` : ''}${contract ? ` under ${contract}` : ''}`, true);
    const kept = row && row.tier !== tier ? ` (kept ${row.tier} to ${row.expires.slice(0, 10)})` : '';
    const under = !seat || !row || row.tier !== tier ? '' : row.contract ? `, contract ${row.contract}` : ', no contract recorded';
    return back(`saved ${email}: ${tier} to ${day}${kept}${under}`);
};
