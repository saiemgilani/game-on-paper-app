import { applySubscriptions, holdReason, liftRefunds, subscriptionState, type Hold, type SubscriptionState } from '../utils/billing';
import { revokeEntitlement } from '../utils/entitlements';
import { EntitlementBusy, withEntitlementWrites } from './entitlementWrites';
import { updateEntitlement } from './pro';
import { writeSubscriptionViews } from './account';
import { getSubscription, readHold, subscriptionIdsFor, withHolds, writeCustomer, writeHold } from './billing';

// The one way a subscription's state reaches its address's entitlement row: the Stripe webhook after any event, and
// /admin when it lifts a hold. Its own module so both can call it (account.ts imports billing.ts, so not there).

/** Not done yet: the webhook answers 503 so Stripe sends the event again. */
export class RetryLater extends Error {}

/** Apply the current state of every subscription of `id`'s address, held ones ended, and return them (read fresh,
 * never from search). `fresh`: a hold just decided for `id` (or another subscription), not yet stored. The hold of
 * `id` is written here, once, after the gop_email check: one KV write per key per event (KV takes one a second),
 * and none for a subscription this Worker never applies. A renewal paid after a refund lifts the refund hold, read
 * off the subscription's latest invoice, so whichever order the refund and the renewal arrive in, it ends up right. */
export async function syncSubscription(id: string, fresh: Record<string, Hold | null> = {}, checkoutCustomer?: string): Promise<{ detail: string; subs: SubscriptionState[]; hold: Hold | null }> {
    const readAt = Date.now();  // keep any status view read after the first Stripe lookup
    const owner = subscriptionState(await getSubscription(id));
    const given = Object.hasOwn(fresh, id);
    // ponytail: only subscriptions this Worker's Checkout made carry gop_email; Payment Links stay on /admin
    if (!owner.email) return { detail: `${id}: no gop_email; left to /admin`, subs: [owner], hold: given ? fresh[id] : null };
    const email = owner.email;
    try {
        return await withEntitlementWrites([email], async writes => {
            // A move or deletion may have completed during the lookup. Never apply
            // the pre-lock Stripe snapshot to an address that no longer owns it.
            const raw = await getSubscription(id);
            const s = subscriptionState(raw);
            if (s.email !== email) throw new RetryLater('subscription owner changed');
            const own = given ? fresh[id] : await readHold(id);
            const hold = own ? liftRefunds(own, raw?.latest_invoice) : null;
            await writes.checkpoint();
            if (given || hold !== own) await writeHold(id, hold);
            let others: any[];
            try {
                others = (await Promise.all((await subscriptionIdsFor(s.email)).filter((x) => x !== id).map(getSubscription)))
                    .filter((o) => subscriptionState(o).email === s.email);
            } catch (err) {
                // a hold doesn't wait on Stripe: end this subscription's own part now (the others' are left as they are);
                // the retry applies the whole address
                const product = s.plan?.product;
                if (holdReason(hold) && product) await updateEntitlement(s.email, (cur) => revokeEntitlement(cur, product, { sub: id }), writes);
                throw err;
            }
            const subs = await withHolds([s, ...others.map(subscriptionState)], { ...fresh, [id]: hold });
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
        });
    } catch (err) {
        if (err instanceof EntitlementBusy) throw new RetryLater(err.message);
        throw err;
    }
}
