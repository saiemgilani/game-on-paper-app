// The self-serve account (lane G7): storage. The pure half is utils/account.ts.
//
//   bill:subs:<email>  {[sub id]: SubscriptionView}  each subscription's status, period end and scheduled cancel,
//                      written by the webhook from the reads it already makes; /account shows it

import { env } from 'cloudflare:workers';
import { mergeViews, subscriptionView, type SubscriptionView } from '../utils/account';
import { subscriptionState } from '../utils/billing';
import { getSubscription } from './billing';

const kv = (): KVNamespace => (env as any).SESSION;

export async function readSubscriptionViews(email: string): Promise<Record<string, SubscriptionView>> {
    return mergeViews(await kv().get(`bill:subs:${email}`, 'json'), {});
}

/** What a view says, without when it was read. */
const content = (views: Record<string, SubscriptionView>) => JSON.stringify(Object.entries(views).map(([id, { at: _, ...v }]) => [id, v]).sort());

/** Store what `subs` (raw Stripe subscriptions of this address, read from `readAt` on) say, over what was stored.
 * Written only when what they say changed: one Checkout sends several events within a second, and KV takes one
 * write per key per second.
 * ponytail: read-modify-write without a lock, like the entitlement row; a write racing another (a webhook, or an
 * /account self-heal working from a KV copy up to 60 s old) can drop that one's view until the next event re-reads
 * it. A per-email Durable Object if that ever matters. */
export async function writeSubscriptionViews(email: string, subs: any[], readAt = Date.now()): Promise<void> {
    const fresh = Object.fromEntries(subs.filter((s) => typeof s?.id === 'string').map((s) => [s.id, subscriptionView(s, readAt)]));
    if (!Object.keys(fresh).length) return;
    const stored = mergeViews(await kv().get(`bill:subs:${email}`, 'json'), {});
    const merged = mergeViews(stored, fresh);
    if (content(merged) !== content(stored)) await kv().put(`bill:subs:${email}`, JSON.stringify(merged));
}

/** Per-IP burst limit on pages that read Stripe for an anonymous visitor (/billing/success): the PRO_LOGIN_RATE
 * binding under its own key prefix, so it counts apart from sign-ins. true = don't call Stripe. Fails open. */
export async function stripeLookupLimited(headers: Headers): Promise<boolean> {
    try {
        const rate = (env as unknown as { PRO_LOGIN_RATE?: RateLimit }).PRO_LOGIN_RATE;
        return !!rate && !(await rate.limit({ key: `billing-success:${headers.get('cf-connecting-ip') ?? 'unknown'}` })).success;
    } catch { return false; }
}

/**
 * The views /account needs that the webhook hasn't stored (a plan bought before bill:subs existed, a webhook not in
 * yet): read from Stripe once and stored. The ids come from the address's own entitlement row, and a subscription
 * is kept only if it names this address (metadata.gop_email). A Stripe failure leaves them missing.
 */
export async function fillSubscriptionViews(email: string, have: Record<string, SubscriptionView>, ids: (string | undefined)[]): Promise<Record<string, SubscriptionView>> {
    const missing = [...new Set(ids.filter((id): id is string => !!id && /^sub_\w+$/.test(id) && !Object.hasOwn(have, id)))];
    if (!missing.length) return have;
    try {
        const readAt = Date.now();
        // one id Stripe no longer has (deleted, or another mode's) doesn't hide the others
        // ponytail: such an id is asked for again on each /account load; a "no status" marker if that ever costs
        const read = await Promise.allSettled(missing.map(getSubscription));
        for (const r of read) if (r.status === 'rejected') console.warn(`[account] a subscription status not read: ${(r.reason as Error)?.message}`);
        const subs = read.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])).filter((s) => subscriptionState(s).email === email);
        await writeSubscriptionViews(email, subs, readAt);
        return { ...have, ...Object.fromEntries(subs.map((s) => [s.id, subscriptionView(s, readAt)])) };
    } catch (err) {
        console.warn(`[account] subscription status not read: ${(err as Error).message}`);
        return have;
    }
}
