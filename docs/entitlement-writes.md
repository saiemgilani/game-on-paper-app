# Entitlement writes

Use `updateEntitlement` for an individual grant or revocation. Email changes, deletions, cleanup and subscription synchronization use `withEntitlementWrites` across the full operation. Pass its scope to any nested entitlement write. Acquire both addresses of a move together. Keep count-only cleanup read-only.

## What is stored

SESSION KV remains the source of the entitlement row. The existing private PRO_BUCKET binding stores one current receipt per guarded address at `entwrite/<sha256 of normalized address>.json`. A receipt holds a random generation, deadline and SHA-256 digests of the previous and intended serialized rows. Absence is hashed as JSON null. Treat these digests as private. Never log receipts or addresses.

Each conditional R2 write must match the version inspected. A writer reading stale KV after a grant or deletion must retry. Recheck a subscription's current owner under the guard before applying its state or saving a checkout customer. A nightly cleanup decision must agree with the guarded single-address read.

## Refunds and disputes

Use `syncSubscription` with a `changeHold` function. Verify the Stripe owner under the address guard before applying the function to the current hold. A lift from the admin panel also compares the hold seen at the start of the request and refuses to clear a changed hold.

The existing private receipt namespace also tracks the SHA-256 of `bill:hold:<subscription id>`. The digest follows the subscription across email changes. No subscription ID, dispute ID, refund ID or raw account data goes into the receipt. A duplicate or read-only check does not rewrite it. A cleared row has the digest of JSON null.

Apply the in-memory result to the current subscription. Siblings and email moves use `verifiedHold` to reject a stale KV response before granting access. Reports can read KV directly and never acquire leases. A hold and an entitlement are separate writes. A failed delivery retries the whole sync, including when the hold is already current.

## Failure handling

- An active lease or inconsistent KV snapshot refuses the change. Retry the same operation after propagation. Billing events stay retryable. A move needs both addresses and may be retried with the same link.
- A KV error may mean that a write completed without an acknowledgement. Leave the intent in place for the five-minute lease. After expiry the observed row must match the intended digest. Even the prior row could be stale. If the intended row never appears, keep writes blocked pending owner reconciliation.
- A stale listing cannot authorize deletion by key. The receipt stays outside the daily login sweep, including the digest of absence after a deletion. Each new write replaces the previous object. A failed final release logs a warning and a committed operation still succeeds. If a release fails after KV explicitly refused a write or a checkpoint stopped it, the intended digest may never appear. Treat that mismatch as a case for owner reconciliation.
- Never clear receipts to make a retry succeed. Investigate a sustained mismatch with the account owner. Verify the R2 binding, recent errors and whether any writer bypasses the guard. Production requires the binding.

## Rollout boundary

The preceding release (#1173) already acquired the same address receipt before writing a hold. If that version just released the address, wait one lease before trusting the legacy baseline. For an unreceipted hold the single-key and bulk KV snapshots must agree. These checks reduce migration risk but cannot prove that two identical cached responses are current.

A completed subscription sync or move leaves a version 2 release with a five-minute deadline. Upgraded Workers can claim it immediately by ETag. Older Workers see the deadline and must retry, including after an intervening admin edit. Rollbacks can therefore encounter temporary contention. Avoid sustained mixed-version deployments.

Only versions with this guard coordinate. The first write for an address with no receipt establishes its baseline from KV. Avoid overlapping manual account edits with deployment, draining older versions or rollback. A legacy request already in flight cannot consult a future guard. Treat any conflict with a legacy write as a reconciliation case. Check the current Stripe owner, entitlement and relevant admin history before any owner-authorized repair.

This coordinates entitlement mutations across Workers. KV reads may still lag. Subscription display caches, outbound messaging and Stripe side effects have their own retry semantics. A move is a sequence of idempotent steps and can finish on a subsequent attempt.

## Local verification

Run the Vitest suites for entitlementWrites, accountProfile, accountData, accountCleanup, billing, plusCacheRules and entitlements. They cover simultaneous acquisition, interruption, stale KV, deletion, email changes, billing retries and isolation from marker cleanup. Do not use live customer records for these tests.
