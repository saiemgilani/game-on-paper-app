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

/** Store what `subs` (raw Stripe subscriptions of this address, read from `readAt` on) say, over what was stored.
 * ponytail: read-modify-write without a lock, like the entitlement row; two syncs of one address finishing in the same
 * instant can drop the other's view until the next event re-reads it. A per-email Durable Object if that ever matters. */
export async function writeSubscriptionViews(email: string, subs: any[], readAt = Date.now()): Promise<void> {
    const fresh = Object.fromEntries(subs.filter((s) => typeof s?.id === 'string').map((s) => [s.id, subscriptionView(s, readAt)]));
    if (!Object.keys(fresh).length) return;
    await kv().put(`bill:subs:${email}`, JSON.stringify(mergeViews(await kv().get(`bill:subs:${email}`, 'json'), fresh)));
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
        const subs = (await Promise.all(missing.map(getSubscription))).filter((s) => subscriptionState(s).email === email);
        await writeSubscriptionViews(email, subs, readAt);
        return { ...have, ...Object.fromEntries(subs.map((s) => [s.id, subscriptionView(s, readAt)])) };
    } catch (err) {
        console.warn(`[account] subscription status not read: ${(err as Error).message}`);
        return have;
    }
}
