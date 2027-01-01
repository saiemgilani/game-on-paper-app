# GoP account Worker rehearsal

This standalone Worker tests a single GoP Plus subscription per synthetic user. It runs on local workerd with ephemeral KV and R2 and an opt-in, dedicated Neon project. There is no deploy configuration. Do not run it against customer data or a shared database. It uses the GoP cookie verifier, session revocation check, profile parser, billing reducer, subscription views and existing KV/R2 readers. No real email, Stripe, SDV, processor, sports API, DNS or Cloudflare account is needed.

## Run

Use Node 24. Install the locked dependencies with npm ci in astro and in staging/neon. Run npm test here for offline contracts. The paired test is skipped unless GOP_STAGE_MODE is synthetic.

For the paired test, provision a dedicated Neon project in the supported US East region. Create gop_migrate11 as the non-inheriting owner of the empty gop_stage schema. Create gop_worker11 and gop_billing11 as separate non-inheriting roles without administrative or schema privileges. Apply schema.sql once as the owner. Use disposable credentials. Restrict access to the runner.

Pass GOP_STAGE_HOST (direct endpoint hostname), GOP_STAGE_PROJECT (expected project ID), GOP_STAGE_OPERATOR, GOP_STAGE_WORKER and GOP_STAGE_BILLING through the isolated runner's secret store. Set GOP_STAGE_MODE to synthetic. Run npm test. The operator password stays in Node. The Worker has separate execution-only credentials for account requests and signed test subscription changes. Local egress is limited to Neon SQL in the configured region. Both legacy instances run offline. The signing key and cookie key are random per run.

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
