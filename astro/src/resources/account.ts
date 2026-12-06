// The self-serve account (lane G7): storage. The pure half is utils/account.ts.
//
//   bill:subs:<email>  {[sub id]: SubscriptionView}  each subscription's status, period end and scheduled cancel,
//                      written by the webhook from the reads it already makes; /account shows it

import { env } from 'cloudflare:workers';
import { mergeViews, subscriptionView, type SubscriptionView } from '../utils/account';

const kv = (): KVNamespace => (env as any).SESSION;

export async function readSubscriptionViews(email: string): Promise<Record<string, SubscriptionView>> {
    return mergeViews(await kv().get(`bill:subs:${email}`, 'json'), {});
}

/** Store what `subs` (raw Stripe subscriptions of this address) say now, over what was stored.
 * ponytail: read-modify-write without a lock; two deliveries at once each write a fresh Stripe read, so the loser is seconds stale */
export async function writeSubscriptionViews(email: string, subs: any[], now = Date.now()): Promise<void> {
    const fresh = Object.fromEntries(subs.filter((s) => typeof s?.id === 'string').map((s) => [s.id, subscriptionView(s, now)]));
    if (!Object.keys(fresh).length) return;
    await kv().put(`bill:subs:${email}`, JSON.stringify(mergeViews(await kv().get(`bill:subs:${email}`, 'json'), fresh)));
}
