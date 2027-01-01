# GoP account Worker rehearsal

This standalone Worker tests a single GoP Plus, Analyst or Pro card subscription per synthetic user. It runs on local workerd with ephemeral KV and R2 and an opt-in, dedicated Neon project. There is no deploy configuration. Do not run it against customer data or a shared database. It uses the GoP cookie verifier, session revocation check, profile parser, billing reducer, subscription views and existing KV/R2 readers. No real email, Stripe, SDV, processor, sports API, DNS or Cloudflare account is needed.

## Run

Use Node 24. Install the locked dependencies with npm ci in astro and in staging/neon. Run npm test here for offline contracts. The paired tests are skipped unless GOP_STAGE_MODE is synthetic.

For the paired test, provision a dedicated Neon project in the supported US East region. Create gop_migrate11 as the non-inheriting owner of the empty gop_stage schema. Create gop_worker11 and gop_billing11 as separate non-inheriting roles without administrative or schema privileges. Apply schema.sql once as the owner. Use disposable credentials. Restrict access to the runner.

Pass GOP_STAGE_HOST (direct endpoint hostname), GOP_STAGE_PROJECT (expected project ID), GOP_STAGE_BRANCH (expected branch ID), GOP_STAGE_OPERATOR, GOP_STAGE_WORKER and GOP_STAGE_BILLING through the isolated runner's secret store. Set GOP_STAGE_MODE to synthetic. Run npm test. The operator password stays in Node. The Worker has separate execution-only credentials for account requests and signed test subscription changes. Local egress is limited to Neon SQL in the configured region. Both legacy instances run offline. The signing key and cookie key are random per run.

Inspect the test result and confirm that gop_stage.runs, accounts and events are empty. A failed or killed process may leave an isolated run behind. Inspect its ID and phase before removing that run as owner. Disable the temporary logins and remove their passwords at the end of the rehearsal.

## Switch and rollback

1. Stop legacy writes and sign-in changes. Transfer the session invalidation timestamps and load the complete fixture manifest in one database transaction. A signed-out session must remain invalid. Reject unsupported snapshots.
2. Activate Neon as the only account writer. Check profile changes, signed billing events, cancellation, erasure and the UTC daily export allowance. A database failure returns an error. It never selects an older store.
3. Freeze the run with a database lock that waits for active transactions. Drain requests before publication. Restore only a complete manifest to an offline KV/R2 namespace. Apply tombstones and restore the latest session invalidations. Read back every profile, subscription view, entitlement and counter.
4. An interrupted copy leaves both writers blocked. Retry from the frozen run. Publish the return marker only after verification. If the final marker write is interrupted after the phase becomes returned, keep traffic blocked and verify the destination before manually resuming. Confirm the original account readers and export reservations operate without Neon.

These fixtures use one operator, a local KV namespace and a local R2 bucket. The local gate does not coordinate distributed production traffic. A real migration needs an independently enforced writer fence, a durable deletion journal, multi-region propagation and failure testing, full subscription and identity coverage, reconciliation, backups and separate approval. Do not promote this entrypoint or the synthetic subscription handler.

## Two-region rehearsal

Use two dedicated hosts, each with an independent workerd instance and fresh, offline KV and R2 bindings. Pin the same synthetic run and cookie key on both hosts. Keep the SQL owner off both Workers. Exercise concurrent exports against three remaining slots, a remote profile update, a stale cookie and an erasure.

1. Stop sign-ins, drain requests and freeze the run as above. Confirm stale writes return 503 on both hosts. Query the joined rows in restore once on the coordinator. Keep the same serialized rows for all replicas.
2. On each host, call prepareReturn(run, actors, rows, target, sessionSource) with RETURN_RUN set on the offline Worker. Inject an interrupted copy and verify both rollback Workers still reject writes. Retry against the same frozen rows. Compare both returned digests, including sign-out timestamps. Keep both targets sealed on any mismatch.
3. One trusted operator checks that both receipts match and performs the conditional frozen-to-returned update in restore exactly once. After one successful update, set fixture:returned to the run ID on the designated target alone. Never run restore independently on each host. If publication is ambiguous, stop and inspect the selected target. Keep the standby offline after new writes.
4. Verify quota, sign-out, profile and erasure behavior with Neon offline on the destination. Repeat with fresh fixtures and the other region as primary. Remove test bindings, runs and hosts and disable temporary logins.

This tests a coordinated return to independent local emulations on hosted machines. Cloudflare-managed propagation, automatic failover and recovery after loss of the coordinator require separate tests.

## Independent failure and recovery checks

Use only disposable synthetic instances. Keep the operator and deletion journal separate from the database. Disable automatic restarts on the disposable primary for this exercise.

1. Replicate one active fixture run between two PostgreSQL hosts over a private connection. Require synchronous replication with remote_apply, and check that the standby reports streaming and sync before any test writes. Save a separate pg_dump archive and its digest outside the pair.
2. Erase one fixture and commit an export for another. Record the erasure and the acknowledged counter independently. Begin a second export in an open transaction. Interrupt the test primary before commit. Require positive evidence that the original writer is stopped and cannot restart before promoting one standby. Loss of connectivity alone is insufficient.
3. Verify the erased actor returns 404, only the committed export is counted and a new export increments the counter once. Measure from interruption to that verified new write. This exercises PostgreSQL recovery, not managed Neon failover.
4. Restore the older archive into a separate synthetic_rollback database listening only on a private Unix socket. All three fixture roles must have NOLOGIN. In one trusted session load quarantine.sql and call pg_temp.quarantine_gop(run_id, deleted_actors) with the independently retained manifest. Roll back once to test interruption, then retry and commit. Confirm run freeze, erased profiles, preserved usage, no grants and no access. Keep the copy offline. Destroy all copies and temporary credentials.

## Reconciliation and managed storage

Use reconciliationDelivery with a trusted synthetic subscription and original observation time. Deliver its result to POST /subscription. Verify the profile after each attempt. Retrying the same observation must not create a new grant. A newer cancellation is terminal. The supported prices cover monthly and annual Plus, Analyst and Pro. Program, Agency, add-ons and overlapping subscriptions require separate review. Existing empty staging installations must replace only the sync function from schema.sql as the same owner and verify the execute grants before the paired tests.

To test managed propagation separately, use propagation.mjs on a disposable Worker with fresh KV and LOG (R2) bindings. Set a unique RUN marker and use GET /probe with X-Rehearsal set to RUN. From both regions read generation at v1, update R2 and KV to v2, then delete both. Record region and time until both agree at each step. A mismatch, missing value or failed read must deny the test. Never put credentials or account records in the probe. Delete the disposable bindings and Worker. The marker is diagnostic only. Neither cache agreement nor a cached grant authorizes a user request.

## Connection and restart rehearsal

Use continuity.mjs from an isolated Node runner. Call exercise(env, actors, seconds) with only GOP_STAGE_MODE=synthetic, GOP_STAGE_HOST, GOP_STAGE_PROJECT, GOP_STAGE_BRANCH, GOP_STAGE_RUN and GOP_STAGE_WORKER. Supply the two active fixture subjects in order. Their profile names must be Synthetic A and Synthetic B, each with unexpired Plus and one export today. Avoid a UTC day rollover. The local Worker calls Neon over HTTP and reads each account with a distinct signed cookie. Neither billing nor operator access belongs in this process.

Program and Agency seats, add-ons, multiple views and combined subscriptions cannot be represented by one subscription and expiry. The contracts check legacy renewals, cancellation ownership and scope changes, then require both the importer and billing role to reject unsupported combinations without partial writes. Keep those accounts out of any migration until separate grants can be preserved. Existing synthetic schemas must replace only gop_stage.sync from schema.sql as the migration role, preserving the existing execution grants.

Use two **distinct synthetic accounts**. With an operator outside the reader process, commit exactly one metered request per account. Run 120 seconds uninterrupted, then use fresh fixtures for another run with a console restart of the dedicated staging compute. Verify the project, branch and absence of unrelated sessions first. Never restart a shared service.

By default eight readers split the two identities evenly, each starting at most once per 800 ms. Pass 4 as the fourth argument to compare four readers at a 400 ms interval. Both target ten reads per second. Slow requests reduce throughput. Capture stdout as JSON lines with completion time (Unix ms), result and elapsed ms. Count every unavailable response separately. Reject any unexpected response or reader failure. Record backend counts by role and the server start timestamp periodically from an independent connection. Sampling can miss spikes. Compare the busiest sample to each role's own connection limit, not the database maximum.

Before declaring recovery, verify the server start timestamp changed, both identities again return the right data, and one new metered request per identity takes each counter to exactly two. Do not retry an ambiguous write. Remove only the new fixtures, disable the test logins, clear their passwords and check session counts. A console restart exercises reconnection on the same endpoint. It does not simulate an availability-zone outage or demonstrate automatic failover.
