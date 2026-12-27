import { applySubscriptions, holdReason, liftRefunds, subscriptionState, type Hold, type SubscriptionState } from '../utils/billing';
import { revokeEntitlement } from '../utils/entitlements';
import { EntitlementBusy, updateHold, verifiedHold, withEntitlementWrites } from './entitlementWrites';
import { updateEntitlement } from './pro';
import { writeSubscriptionViews } from './account';
import { getSubscription, subscriptionIdsFor, withHolds, writeCustomer } from './billing';

// The one way a subscription's state reaches its address's entitlement row: the Stripe webhook after any event, and
// /admin when it lifts a hold. Its own module so both can call it (account.ts imports billing.ts, so not there).

/** Not done yet: the webhook answers 503 so Stripe sends the event again. */
export class RetryLater extends Error {}

interface SyncOptions {
    changeHold?: (current: Hold | null) => Hold | null;
    checkoutCustomer?: string;
}

/** Calculate a hold only after verifying ownership under the address guard.
 * Fold any paid renewal into the same write, then recompute the whole address. */
export async function syncSubscription(id: string, { changeHold, checkoutCustomer }: SyncOptions = {}): Promise<{ detail: string; subs: SubscriptionState[]; hold: Hold | null }> {
    const readAt = Date.now();  // keep any status view read after the first Stripe lookup
    const owner = subscriptionState(await getSubscription(id));
    // ponytail: only subscriptions this Worker's Checkout made carry gop_email; Payment Links stay on /admin
    if (!owner.email) return { detail: `${id}: no gop_email; left to /admin`, subs: [owner], hold: null };
    const email = owner.email;
    try {
        return await withEntitlementWrites([email], async writes => {
            // A move or deletion may have completed during the lookup. Never apply
            // the pre-lock Stripe snapshot to an address that no longer owns it.
            const raw = await getSubscription(id);
            const s = subscriptionState(raw);
            if (s.email !== email) throw new RetryLater('subscription owner changed');
            const hold = await updateHold(writes, id, current => {
                const own = changeHold ? changeHold(current) : current;
                return own ? liftRefunds(own, raw?.latest_invoice) : null;
            });
            let others: any[];
            let subs: SubscriptionState[];
            try {
                others = (await Promise.all((await subscriptionIdsFor(s.email)).filter((x) => x !== id).map(getSubscription)))
                    .filter((o) => subscriptionState(o).email === s.email);
                subs = await withHolds([s, ...others.map(subscriptionState)], async sub => sub === id ? hold : verifiedHold(sub));
            } catch (err) {
                // a hold doesn't wait on Stripe: end this subscription's own part now (the others' are left as they are);
                // the retry applies the whole address
                const product = s.plan?.product;
                if (holdReason(hold) && product) await updateEntitlement(s.email, (cur) => revokeEntitlement(cur, product, { sub: id }), writes);
                throw err;
            }
            let detail = '';
            await updateEntitlement(s.email, (cur) => {
                const r = applySubscriptions(cur, subs);
                detail = r.detail;
                return r.changed ? r.row : undefined;  // unchanged: no write
            }, writes);
            // what /account shows (status, renews or ends on); after the grant, so a failed write retries an idempotent sync
            try {
                await writes.checkpoint();
                await writeSubscriptionViews(s.email, [raw, ...others], readAt);
            } catch (err) {
                throw new RetryLater(`status not stored: ${(err as Error).message}`);
            }
            // Keep the mapping under the same verified owner as the grant. A move
            // cannot clear this address between sync and writing its customer.
            if (checkoutCustomer) {
                await writes.checkpoint();
                await writeCustomer(email, checkoutCustomer);
            }
            return { detail, subs, hold };
        }, { protectHolds: true });
    } catch (err) {
        if (err instanceof EntitlementBusy) throw new RetryLater(err.message);
        throw err;
    }
}
