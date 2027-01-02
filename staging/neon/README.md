# GoP account Worker rehearsal

This standalone Worker tests the single-card path and a separate purchase ledger for synthetic GoP accounts. It runs on local workerd with ephemeral KV and R2 and an opt-in, dedicated Neon project. There is no deploy configuration. Do not run it against customer data or a shared database. It uses the GoP cookie verifier, session revocation check, profile parser, billing reducer, subscription views and existing KV/R2 readers. No real email, Stripe, SDV, processor, sports API, DNS or Cloudflare account is needed.

## Run

Use Node 24. Install the locked dependencies with npm ci in astro and in staging/neon. Run npm test here for offline contracts. The hosted tests are skipped unless GOP_STAGE_MODE is synthetic.

For the hosted tests, provision a dedicated Neon project in the supported US East region. Create gop_migrate11 as the non-inheriting owner of the empty gop_stage schema. Create gop_worker11 and gop_billing11 as separate non-inheriting roles without administrative or schema privileges. Apply schema.sql and then queue.sql once as the owner over a direct connection. The HTTP runner uses the transaction pool for its queries. Use disposable credentials. Restrict access to the runner.

Pass GOP_STAGE_HOST (direct endpoint hostname), GOP_STAGE_PROJECT (expected project ID), GOP_STAGE_BRANCH (expected branch ID), GOP_STAGE_OPERATOR, GOP_STAGE_WORKER and GOP_STAGE_BILLING through the isolated runner's secret store. Set GOP_STAGE_MODE to synthetic. Run npm test. The operator password stays in Node. The Worker has separate execution-only credentials for account requests and signed test subscription changes. Local egress is limited to Neon SQL in the configured region. Both legacy instances run offline. The signing key and cookie key are random per run.

Inspect the test result and confirm that gop_stage.runs, accounts, grants and events are empty. A failed or killed process may leave an isolated run behind. Inspect its ID and phase before removing that run as owner. Disable the temporary logins and remove their passwords at the end of the rehearsal.

## Single-card switch and rollback

1. Stop legacy writes and sign-in changes. Transfer the session invalidation timestamps and load the complete fixture manifest in one database transaction. A signed-out session must remain invalid. Reject unsupported snapshots.
2. Activate Neon as the only account writer. Check profile changes, signed billing events, cancellation, erasure and the UTC daily export allowance. A database failure returns an error. It never selects an older store.
3. Freeze the run with a database lock that waits for active transactions. Drain requests before publication. Restore only a complete manifest to an offline KV/R2 namespace. Apply tombstones and restore the latest session invalidations. Read back every profile, subscription view, entitlement and counter.
4. An interrupted copy leaves both writers blocked. Retry from the frozen run. Publish the return marker only after verification. If the final marker write is interrupted after the phase becomes returned, keep traffic blocked and verify the destination before manually resuming. Confirm the original account readers and export reservations operate without Neon.

These fixtures use one operator, a local KV namespace and a local R2 bucket. The local gate does not coordinate distributed production traffic. A real migration needs an independently enforced writer fence, a durable deletion journal, multi-region propagation and failure testing, full subscription and identity coverage, reconciliation, backups and separate approval. Do not promote this entrypoint or the synthetic subscription handler.

## Two-region rehearsal

Use two dedicated hosts, each with an independent workerd instance and fresh, offline KV and R2 bindings. Pin the same synthetic run and cookie key on both hosts. Keep the SQL owner off both Workers. Exercise concurrent exports against three remaining slots, a remote profile update, a stale cookie and an erasure.

1. Stop sign-ins, drain requests and freeze the run as above. Confirm stale writes return 503 on both hosts. Query the joined rows in restore once on the coordinator, including the explicit grant_mode flag. Keep the same serialized rows for all replicas.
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

The single-card path still rejects mixed purchases. Do not infer the missing source records from one row. For the independent grant test, use a fresh empty staging schema. For an existing empty pilot, the owner can instead apply the new grant section, replace request and sync and apply the final revocations and grants together in one transaction after confirming the installed function definitions match the prior version. Never do this with active runs.

## Independent grants and three Workers

Use the operator-only loadPortfolios helper with a complete trusted synthetic journal. Each fixture supplies its subject, synthetic profile name, UTC quota day, usage and full set of purchases including cancellations. This is an explicit import contract. It cannot reconstruct billing history or session state from legacy keys. An invalid grant rolls back the entire batch.

Each source belongs to exactly one subject. Cards cover Plus, Analyst or Pro. Invoices cover a named Program or Agency seat or an add-on attached to a specific purchase. Changes have strictly increasing per-source revisions. Exact retries are idempotent. Cancellation is terminal. Changes in scope or product require a new source. A signed test observation binds the run and actor to the grant. The synthetic signing key represents a trusted fixture issuer. There is no payment-provider connection.

The read path chooses the highest live tier, then the later expiry and finally a stable source ID. It never extends a higher tier with a cheaper purchase. Only the winning purchase supplies scope and add-ons. This deterministic tie rule is for rehearsal. It does not combine competing team or agency scopes.

The connected fleet test starts three local Workers with separate cookie checks and KV stores. The local traffic shaper limits the test client. The database independently limits all dispatchers to two active jobs. Only explicit busy responses allow a bounded dispatch retry. The test exercises signed cookie validation and revocation, without a hosted sign-in provider.

For a grant-aware rollback, freeze the run and block all sign-ins. Prepare an inaccessible destination with a fresh run ID. Merge the session revocation watermarks from every source before activation. Call gop_stage.handoff as the operator with the complete subject array including erasures. The transaction compares the frozen account and purchase rows before switching the only active writer. A failure keeps the source frozen. This tests a fresh run on the same database. Returning to an old single-card Worker or a flattened KV copy would lose purchase ownership and is blocked. An older independent backup must be quarantined and reconciled before access is restored.

Use two **distinct synthetic accounts**. With an operator outside the reader process, commit exactly one metered request per account. Run 120 seconds uninterrupted, then use fresh fixtures for another run with a console restart of the dedicated staging compute. Verify the project, branch and absence of unrelated sessions first. Never restart a shared service.

By default eight readers split the two identities evenly, each starting at most once per 800 ms. Pass 4 as the fourth argument to compare four readers at a 400 ms interval. Both target ten reads per second. Slow requests reduce throughput. Capture stdout as JSON lines with completion time (Unix ms), result and elapsed ms. Count every unavailable response separately. Reject any unexpected response or reader failure. Record backend counts by role and the server start timestamp periodically from an independent connection. Sampling can miss spikes. Compare the busiest sample to each role's own connection limit, not the database maximum.

Before declaring recovery, verify the server start timestamp changed, both identities again return the right data, and one new metered request per identity takes each counter to exactly two. Do not retry an ambiguous write. Remove only the new fixtures, disable the test logins, clear their passwords and check session counts. A console restart exercises reconnection on the same endpoint. It does not simulate an availability-zone outage or demonstrate automatic failover.

## Automatic failover evidence still required

Use a provider-supported test on an isolated project when available. Require independent provider evidence that the writer moved between distinct availability zones without manual promotion. Record the writer identity, zone and timestamp before and after the event. Keep the old writer fenced. Verify reconnects from each client, an acknowledged write, no duplicate charge after an interrupted transaction, rejection of revoked access and a new write on the surviving writer. Reconcile uncertain write outcomes before reopening writes. A manual restart, local connection loss or same-database handoff alone cannot pass this check.

## Durable billing and purchase reconciliation in staging

Install while the test store is empty and before starting clients. This is a one-time migration. Run queue.test.sql as the owner on the isolated, empty synthetic schema. Its fixtures are removed in the same transaction. Stop on any error.

Admission commits before dispatch. Dispatch locks one account in arrival order, skips locked accounts and applies changes and receipts in one transaction. Two shared transaction locks limit simultaneous dispatch across instances. They do not bound ingress connections. Keep the connection pool and upstream delivery rate bounded. A busy response can leave a committed job pending. An interrupted transaction releases its locks automatically. Always reuse the same delivery identity.

Use `drainBilling(env, 32)` from database.mjs with the isolated billing role and the exact active run. Signed card events use the event ID. Independent purchases use the owner-bound source and revision. A different observation for an accepted identity is rejected. Erasure clears deliveries. Drain before freezing a run. The database rejects a freeze with outstanding work. Offline quarantine discards the queue before fencing the restored run.

Compare a complete synthetic ledger with `select gop_stage.reconcile_purchases(:run, cast(:manifest as jsonb))`. Include the latest record for every purchase, even expired or canceled ones. Use source, subject, product, expires, revision, canceled and any non-null parent or scope. Include a separate record for each surviving single-card account with source equal to `legacy:` plus subject, subject, entitlement (including null), issued and ended. Do not flatten independent purchases. A superseded grant stays stale on replay. To investigate a mismatch, compare the source and revision against the independent journal and re-submit verified observations in order. Never synthesize an upgrade from the current account view.

Run a bounded drain at runner startup and periodically during a rehearsal. An empty batch can also mean another runner holds a lock. Check pending counts and the oldest queued_at before stopping. Investigate persistent errors instead of dropping jobs. No scheduler, payment integration or production connection is installed.

Pass the expected manifest as a nonempty JSON array, independently of the database under test. The read-only operator check reports missing, unexpected, changed and pending counts. Require four zeros at a quiet checkpoint and review rejected deliveries separately. A count match alone cannot establish that a real provider export is complete. Keep customer migration off.

## Timed recovery and export rehearsal

Use a dedicated empty synthetic branch. Start with the staging setup above and provide the exact expected project and branch IDs. The standalone runner uses GOP_STAGE_MODE=synthetic, the active fixture run in GOP_STAGE_RUN and the staging billing credential. Keep migration and account credentials out of its environment. Run `node schedule.mjs` with `GOP_STAGE_TICKS` between 1 and 120. Each tick processes up to four jobs, with a one-second delay after each completed tick. The finite process leaves no background service installed. Use a supervisor outside the application for repeated runs.

The runner exits unsuccessfully on a rejected delivery or transport error. Counts describe completed calls only. A busy slot can look idle. Check the queue as the operator after each run. Alert on a missing heartbeat, unresolved rejection or increasing age of the oldest pending delivery. Stop admission before the final comparison. A zero exit status alone cannot clear the gate.

For the automated exercise, set `GOP_STAGE_GATES=synthetic` and supply `GOP_STAGE_SKUS` as a JSON array of the complete active recurring lookup keys from the test catalog. Run `node --test gates.test.mjs`. The operator test starts and stops a runner, queues work over at least 90 seconds without it, then launches a fresh process. It intentionally omits a cancellation. Require the independent check to detect the discrepancy after the queue drains, then apply the missing delivery and require all four comparison counts to be zero. The test uses disposable fixtures and cleans up only its own records. Verify role and session cleanup separately.

### Export boundary

Use readJournal(pages, sources, snapshot) in journal.mjs before the operator comparison. Use every independent card and invoice source as the roster, including expired and canceled grants. Keep parent and scope on the corresponding purchases. The independent-grant reader does not accept flattened accounts. Supply nonempty numbered pages with one synthetic snapshot ID, livemode false and a final has_more false. Obtain the independent control roster before pagination. Compare at a fixed cutoff. Never build the roster from the destination database. The fixture simulates normalized records and tests the comparator. It cannot prove completeness of an external provider export.

Before testing provider deliveries, verify a dedicated sandbox has no destinations pointing to a live service. Do not change shared webhook settings. Keep migration blocked until the complete external record set, including terminal changes and late events, has passed reconciliation.

### Provider recovery evidence

Record both writer IDs and availability zones from provider evidence, the operation time and cause, fencing of the first writer, a reconnect from each client and a successful new write. Check retained usage, revoked access and all ambiguous deliveries against the independent journal. A previous promotion or a queue restart does not prove automatic cross-zone compute failover. See [Neon high availability](https://neon.com/docs/introduction/high-availability) and [the provider roadmap](https://neon.com/docs/introduction/roadmap).

## Independent issuer history

Use checkedJournal with the per-source issuer history captured before reading the paginated snapshot. Bind every page to the same cutoff in Unix seconds. Supply the snapshot, livemode false, total source count, changes count and history as separate controls. Include every revision from one, each with its observation time in at and the full normalized grant fields. A skipped revision, changed owner, changed product or scope, later revision after cancellation or mismatched final expiration stops reconciliation. Annual and monthly for one card tier map to the same product. Test fixtures simulate both sides and cannot establish provider completeness.

## Service credential rehearsal

Run the adminAccounts test with the mocked secret store. Check named account sign-in and a distinct session signing key first. Inventory the Worker, deployment and scheduled jobs, pack builder, cache purges, journey and preview checks, and service clients outside the repository. In a separately approved window coordinate all consumers, verify the new service credential, old credential refusal and named-session continuity, then replace preview links and cookies. Keep time-limited access to a recovery procedure with a fresh replacement credential. Do not restore an exposed credential. No live rotation or preview distribution is part of this test.


## Aggregate account inventory rehearsal

Run `node --test inventory.test.mjs` here without credentials. The inventory function accepts
invented, normalized observations in memory. It has no deployed entry point. Follow the example
in that test for the input contract.

- Capture an independent synthetic account roster, including free accounts and tombstones.
  Supply the separate issuer history and paginated export described above.
- Bind the roster, issuer pages, three copies and recovery observations to the same snapshot
  and cutoff. Use Unix seconds for entitlement expiry and session invalidation (zero if absent).
  Normalize each profile to its synthetic name, or an empty object for an erased account.
- Compare legacy, candidate and restored accounts with the roster and each other. Supply each
  copy's complete normalized grant journal separately from its observed access. Flattened
  subscriptions alone cannot satisfy this check. Preserve cancellation history, scope,
  parent linkage, UTC export day and count, and the session invalidation watermark.
- For each modeled environment use opaque fixture labels for the project, operator, Worker,
  billing, service and signer identities. Never pass credentials or actual identifiers.
  Simulate a fenced writer, automatic transfer between distinct writers and zones, an
  independent restore, client reconnection, verified write and no delivery backlog.

The report contains counts and fixed blocker names. Unexpected paid counts are roster
members with observed access and no active issuer-backed seat. Missing or extra accounts,
changed tiers and other mismatches also block. Check counts independently, since a single
account can contribute to several categories. A synthetic pass never authorizes traffic.
This cannot verify provider exports, live access bindings or an actual failover.

## Disposable PostgreSQL and local Worker exercise

Run two local workerd instances against a single temporary PostgreSQL 17 cluster on
127.0.0.1. Use a fresh database named `gop_worker_trial` on a non-default port.
Create the three non-inheriting login roles described above with temporary passwords.
Create the `gop_stage` schema owned by `gop_migrate11` and apply `schema.sql` and
`queue.sql` as that role. Do not use a shared instance or an SSH tunnel.

Leave `GOP_STAGE_MODE` unset. Pass `NODE_ENV=test`, `GOP_TRIAL_MODE=loopback`,
`GOP_TRIAL_PORT` and the three temporary passwords in `GOP_TRIAL_OWNER`,
`GOP_TRIAL_WORKER` and `GOP_TRIAL_BILLING` only to the disposable test process.
Run `node --test local-worker.test.mjs` here. Check that no runs remain and
discard the temporary cluster after testing. The test is skipped by default.

The local transport intercepts the Worker database requests. It accepts only
the three expected SQL templates and executes fixed statements with bound
parameters under the matching service role. No request is forwarded externally.
The exercise races the final export for each tier, interrupts a cancellation
after admission, verifies the pending hold and retries from a fresh Worker.
It compares the database against two independent synthetic issuer pages before
and after a fenced handoff. It checks the original writers, session invalidation,
account erasure and counters on the target. These instances share one host.
A hosted region outage, automatic writer promotion, real issuer delivery and
provider storage durability remain separate checks.

## Physical PostgreSQL recovery exercise

For a separate local run, use Node 24 with the locked dependencies and trusted
PostgreSQL 17 binaries. Set `NODE_ENV=test`, `GOP_TRIAL_MODE=recovery` and
`GOP_TRIAL_BIN` to the absolute path of the directory containing `postgres`,
`pg_ctl` and `initdb`. Leave `GOP_STAGE_MODE` unset. Run
`node --test local-worker.test.mjs` as a non-root user. Allow about 500 MB
of temporary disk space. The fixture creates its own loopback databases, roles,
passwords and random ports, then shuts down and removes its temporary clusters.
Use only disposable local test environments without service credentials.

The source stops briefly for a cold copy after the initial six grants. Later
exports, an interrupted add-on cancellation, erasure and a write freeze must all
survive recovery. The first restore intentionally omits the later write-ahead
log (WAL) and must fail to reach the required position. A new restore includes
the closed WAL segments through the freeze. The harness shuts down the source
before starting the recovered database and verifies that all three roles lose
connectivity. It compares the five restored tables against a single snapshot
digest captured before shutdown and reconciles synthetic issuer records before
handoff. The test process holds this digest, so separate custody remains
unverified. The live promotion test compares against the fenced source after
the final acknowledged write. The Worker test checks stale
writers, stale sessions, quota enforcement, a new write and surviving grants.

This is a controlled recovery after a clean freeze on a single machine. It
requires the source WAL and the local session stores for revocation replay.
It does not prove off-host backup retention, recovery after loss of both stores,
automatic failover, or a provider recovery time. Do not use this fixture to
restore any existing database.

## Automatic standby exercise

Use the same locked local setup as the physical recovery exercise. Set
`GOP_TRIAL_MODE=failover` and run `node --test local-worker.test.mjs`. The
fixture creates a PostgreSQL 17 primary and a synchronous loopback standby.
Both data directories and all credentials are temporary. The test never
accepts an existing database URL or uses a remote Worker.

After confirmed synchronous replication, local Workers change grants,
quotas and sign-out state. The fixture interrupts PostgreSQL during an
uncommitted erasure. A local monitor requires confirmed process death,
the matching database system and run, replay through the last observed
flush position, and no unresolved billing deliveries. It refuses a live
primary and a deliberately unreachable log position. Two concurrent
promotion attempts must produce exactly one exclusive local claim.

Before each stop the fixture blocks new Worker and billing logins on the
writer while leaving replication intact. Both application paths must return
503. The monitor must refuse promotion and leave the claim unallocated,
because an already authenticated Worker session can still commit a profile
change. The test waits for the later flush position to replay before
interrupting the next transaction. It checks the committed name on the
replacement Worker after each handoff. This models partial admission loss
on loopback. It does not simulate a provider network outage.

The old database restarts with login denied to both app roles. Both runs
must freeze before the replacement admits application connections. The
exercise verifies five tables, reconciles purchases, carries over session
revocations and opens the replacement run only after validation. Stale
Workers and billing attempts must still be refused.

The drill then seeds a fresh standby from the promoted writer, retaining the
retired database behind its login fence. After the new standby starts, a
Worker commits an erasure. The second abrupt stop and promotion must retain
that erasure, reject a purchase replay for the deleted account, and preserve
the earlier cancellation, quota and sign-out decisions. Both retired
databases must reject both service logins. The surviving Worker must commit
a new write and reconcile the remaining purchases.

This is a one-host controller with exclusive ownership of both processes.
It depends on the source directory remaining accessible, a known last
commit position and intact local session stores. It cannot establish
provider-managed automatic failover, distributed consensus, loss of an
entire host, remote backup custody or a recovery-time objective. Never
apply it to a deployed service.

### Disposable PostgreSQL connection test

Run `node --test managed-reconnect.test.mjs` from this directory for offline refusal checks.
For an integration run use only a fresh, isolated PostgreSQL 17 writer named
`gop_synthetic_ha`. Install `schema.sql` and `queue.sql` as `gop_migrate11` with the
restricted roles above. Do not use a shared, customer or application database.
Check the target against the trial resource ID outside the test and require
verified TLS for hosted connections. Role and database names alone cannot
establish isolation.

Import `testPurchaseReconnect` from `./managed-reconnect.mjs`.
Pass an async function taking a role name and returning a newly connected
`pg.Client` for that role. Use dedicated logins with no administrative privileges
or inherited grants. Set finite connection and statement timeouts. Each call
closes its own connection, including when a transaction is interrupted.
The test needs separate migration, billing and Worker logins. It checks duplicate
delivery, rollback during grant and cancellation, access and final reconciliation.
Discard the test database after the run. A successful reconnect does not
establish provider failover, replication durability or recovery time.

### Private latency checks

Run `node --test private-latency.test.mjs` from this directory for offline tests.
Use `./private-latency.mjs` only from an isolated test runner with dedicated,
verified TLS pools and synthetic rows. Pin each pool to its own private writer
and check the cluster identity before connecting. Use the role and database
names from the connection test. Do not point these checks at a production pool.

Call `entitlementRead(pool, batch, actor, expectedTier)` with a known synthetic
grant. Accept only a successful account lookup whose access matches the fixture.
A pending cancellation, missing result or stale grant must fail the check.

Measure local pooled calls independently from Worker round trips. Discard
failed connections and include errors in the availability count. Report
successful latency percentiles separately. Scheduled Workers can run in
different locations, so record the sample window and a no-database baseline.
A planned writer change does not establish zone-level recovery.

### Lost billing replies

Run `node --test private-latency.test.mjs` for the offline cases. For a
database drill use only the isolated writer, roles and verified TLS pools
described above. Install the schema and queue in that order. Supply idle
autocommit connections, with separate pools for billing and Worker reads.

Start one synthetic account in independent grant mode with a revision-one
Pro card grant, expiry 4102444800 and source `card:<actor>:<purchaseId>`.
Use a random 32-character lowercase hex purchase ID. From
`rehearse-receipt.mjs`, call `interruptCancellation(billing, worker, run,
actor, purchaseId)`. The enqueue reply is deliberately hidden. Verify the
pending cancellation blocks access. Optionally restore the isolated snapshot,
including the queue and sequence, into a clean test writer before continuing.

Call `finishCancellation` with the same arguments. This hides the dispatch
reply, retries the exact event eight ways and checks conflicting and stale
delivery. Independently verify one revision increment, the canceled grant
and zero pending jobs. Dispose of the test databases. Queue receipts describe
delivery only. Always use a fresh writer read to authorize access. A lost
reply is simulated on the client and does not exercise a server crash.

### Recovery acceptance checks

Run `node --test continuity-check.test.mjs` from this directory.
These offline checks take no credentials and cannot authorize a release.

Use reconcileCancellations on a fresh run and one independent synthetic actor.
Pass the original journal of activation and cancellation pairs, all queue
outcomes in ascending job order, and every final grant for that actor. Use
numeric revisions, expiry seconds and status codes. An accepted pair must
have two recorded changes and one canceled grant.

For each independent client path, pass ordered observations from a single
clock to recoveryWindow. Report successful latency and failed attempts
separately. Require an observed interruption followed by recovery, a maximum
gap of 900 seconds and zero missing acknowledged changes. The maximum gap
includes sampling delays. A planned replacement does not prove crash recovery.
Also measure the full handoff including fencing, archive retrieval, replay
and verification by an independent operator.

### Shared PostgreSQL trial

Use a disposable cluster with two synthetic databases. Revoke PUBLIC
database privileges, including CONNECT and TEMP, and restrict schema
creation. Grant each login CONNECT only on its own database. Use separate
migration roles and revoke database creation privileges after setup.

Call checkSharedLogin in ./shared-login.mjs with a connected runtime
client, its expected role and an async probeSibling(database, role)
callback. Open a fresh connection on that same cluster with the same TLS
settings and credentials, execute no SQL and close any successful connection.
Never supply a live database or credential.

For the trial, cap each database at seven sessions. Allow three for the
read login, two for writes and one for migrations. Reserve the last slot.
Check that the next connection for each full login fails with SQLSTATE
53300 while the other application can connect. Account for all pools
including overlapping deployments before choosing real limits.

Stop each reader separately. Withdraw CONNECT and schema usage, verify
denial on retained and fresh sessions and check a sibling read before
restoring access. Stop writes and reconcile journals before recovery.
Restore each archive separately and check every receipt and replay.
Administration, CPU, disk, maintenance, provider recovery and failover
remain shared. Split for independent recovery or performance requirements.

### Check the empty destination before enabling any login

Run check-dormant.sql inside a read-only transaction using an independently
verified TLS connection to this product's empty account database. Confirm
the provider project, cluster and private network before connecting. Run
the companion check in the other product as well. Only one result row
with all five values true passes. Missing evidence, unavailable metadata
or an error means hold. The query checks the writer, database limits and
public grants, six disabled role slots, and the absence of application
relations. It does not create accounts or grant rollout authority.

Use this check only before activation. After the first schema, data or
login is introduced, require a separate active-state review. Check trusted
sources, administrator access, backups and actual application bindings
outside SQL. Never use a production credential in these tests.

### Offline session recovery

Run `node --test revocations.test.mjs` in this directory. The local Worker drills
seal the greatest per-account sign-out time across the declared KV sources
before losing a database. Each offline destination verifies the copy against
a separately retained digest, the ordered fixture roster and its own unique
handoff ID before opening access. Keep sign-in writes stopped from capture
through verification. Discard an incomplete target or retry while offline.
The harness retains the receipt in memory. It cannot attest to the completeness
of a real fleet or replace external custody of the copy and trusted receipt.

### Private access rehearsal

The synthetic Worker mode `private-read` handles only `GET /access`. It
rechecks the signed session and sign-out state, requires the bound actor
and calls a service binding with no public fallback. Issue one secret per
fixture. The private handler checks the actor and run before querying the
restricted tier projection. The Worker receives neither database
credentials nor raw account records through this binding.

Apply `private-access.sql` after the billing queue in a fresh isolated
trial. Use a dedicated, unprivileged `gop_route_reader` with no inherited
roles or access to other databases. Supply a bounded private pool.
The owner grants one 15-minute lease tied to the current server process,
run and actor. Deleting it blocks later reads. Drain existing reads and
rotate the service secret on withdrawal. After recovery, verify the
target and restore sign-outs before issuing a fresh lease and secret.

Run `node --test private-access.test.mjs` for the offline rejection checks.
The local recovery and failover suites exercise the service binding,
pending cancellations, restart restrictions and revoked cookies. The
binding remains a fixture-only rehearsal. A live service would also
require independent identity, transport and recovery verification.

The private reader repeats the signed cookie and sign-out check after it
has consumed a successful tier response. Both recovery modes exercise a
sign-out delivered while that response is pending. This checks a change
visible to the Worker. It cannot establish when another region sees it.
Require verified revocation delivery before allowing real accounts.

### Shared withdrawal rehearsal

For the isolated private reader, provision a new enrollment UUID on each
grant. Wait for the next second before signing a fresh cookie. Both reads
require the current server start, enrollment, actor, run and a cookie minted
after the grant. Only matching tiers under one three-second deadline can
return successfully.

An empty same-origin POST to `/withdraw` with `X-Confirm: withdraw` uses
a separate service binding and credential. Only the trusted fixture writer
can call the withdrawal function. The reader cannot remove or issue grants.
This ends the private lease only. Treat timeouts as unknown and verify
denial before any reissue. A stale retry cannot cancel the replacement.

The recovery tests hold the first read open, withdraw via another local
Worker, and check denial with stale session storage. Withdrawal after the
last database check can still race delivery.

### Account-wide sign-out rehearsal

The isolated Worker accepts the same-origin profile form with only the
signout-all action. It validates the synthetic session and account,
withdraws that enrollment through the writer and passes the canonical
form to the Astro profile handler. A local environment adapter supplies
the fixture cookie key. No Astro routes or deployed settings change.
Browser logout only clears the cookie.

A recent user can receive a replacement browser cookie, which cannot
reopen the withdrawn grant. If the acknowledgement is lost, the same
enrollment and cookie issue time can finish local sign-out for up to
15 minutes. The retry clears the cookie and never renews a session.
Re-enrollment clears the receipt. A different server rejects the old
receipt. Verify withdrawal and the session cutoff before reissuing access.

Exercise recovery and failover on separate disposable clusters. Check
the local session cutoff and denial on a second Worker with stale
session storage. One enrollment per synthetic service is intentional.
This does not establish propagation across production locations.

### Erasure after a handoff

A fresh import gets its own family identifier. Handoffs preserve it. Erasure
scrubs that subject's profile, entitlements, counters, events, grant rows and
queued deliveries from the active and returned copies on the same writer.
The private route extension also retires matching leases and retry receipts.
Pseudonymous tombstones remain. A separate import reusing the same synthetic
subject is unaffected.

Run both local recovery and failover modes on fresh clusters with the updated
schema. The checks include an aborted erase, an unrelated import and a second
promotion. Keep detached former writers and older archives fenced. They need
separate erasure replay and verification before reuse.

### Compare account reads without spending an export

Run the disposable recovery and failover modes and `node --test compare-decision.test.mjs`.
The operator compares two local Workers using the same synthetic cookie. Only
`GET /me` is requested. The comparison returns a category and drops the profile,
scope, expiry dates and counters. A simultaneous denial is distinct from a
matching authenticated read. A stop, a pending cancellation, a service failure
or a UTC date change holds the comparison. An in-flight read can still finish
after cancellation. Its result cannot become a match.

The fixture checks all paid tiers, the separate Plus expiry behind Pro, an
add-on cancellation, the final daily export, account deletion and stale sign-out
state. Ordinary export attempts and synthetic billing updates are separate
from the comparison. Nothing is attached to deployed requests.

## Private managed PostgreSQL

The private-pg fixture uses two internal service bindings. Only the account binding can request account operations. Only the billing binding can admit and dispatch a purchase after Worker signature validation. Each binding closes over a fixed run and database role. Never expose either as an HTTP route. The Worker receives no database passwords and sends no SQL.

Run node --test private-store.test.mjs for offline checks. The loopback integration exercises the same bindings. For a disposable private pair only, create the unprivileged gop_route_reader role for the lease schema and install schema.sql, queue.sql and private-access.sql in order as gop_migrate11 in gop_synthetic_ha. The reader does not need a login for this trial. Grant database connect only to the owner and the two service roles. Use a fresh database with no existing runs. In the isolated runner set NODE_ENV=test, GOP_TRIAL_MODE=private-do, GOP_DO_STAGE_HOST to private trial DNS and GOP_DO_CA to its PEM certificate. Supply GOP_TRIAL_OWNER, GOP_TRIAL_WORKER and GOP_TRIAL_BILLING through a private process environment. Run node --test local-worker.test.mjs from the private network. Stop the runner before removing the temporary database. No application deployment is required.

## Hosted synthetic Worker

Build the scheduled-only module with scheduledBundle() in runtime.mjs. It has no inbound handler. Use a temporary Worker with public URLs and previews disabled, a new empty SESSION namespace, STAGE set to synthetic and a private PROBE binding that reaches only the trial host. Do not bind any application namespace. Wait for confirmation that public access is disabled before adding a schedule.

For the single-account path create an isolated gop_session11 login without memberships or existing application privileges. Apply private-session.sql after private-access.sql on a fresh trial. Use privatePool with gop_session11 for the account pool and gop_billing11 for the purchase pool. Keep the bulk harness credential off the listener.

Have the operator insert the active run and account, then one private_lease row with batch and actor. Pass the returned enrollment UUID only to the loopback host. Never backdate this lease. Mint the signed fixture cookie after the enrollment second and finish within fifteen minutes. A restart, promotion or sign-out requires a new enrollment and sign-in. The service trusts the isolated Worker to verify the cookie and supply its issue time. The database rechecks the enrollment during each operation. This path supports synthetic grants only.

On that host, call listenPrivateTrial from private-listener.mjs. This listener binds to loopback only. Pass a fresh run UUID, distinct random 32-byte hex values for accountKey, billingKey and control, and an expires timestamp in milliseconds less than an hour away. Reserve the owner credential for a separate process. Start with one synthetic account in an active run, grant_mode enabled and 99 units used for the current UTC date. In the Worker only, provide SETUP as a secret containing run, accountKey, billingKey, control and expires (omit enrollment) plus new signing and cookie keys, a fixture actor and a random 16-byte hex source suffix. No real session, mail, payment or sports data belongs in this exercise.

The listener accepts a single claim during its lifetime. Use a new run after a restart or a partial attempt. Stop the schedule after the first report. Independently confirm erasure and empty grant, event, queue and lease records in PostgreSQL. Remove the Worker, namespace, private service and tunnel before retiring the trial host and database. The elapsed checks include network and processing time. They do not measure sustained load.

Run node --test private-gateway.test.mjs for boundary tests. The full scheduled test additionally needs NODE_ENV=test, GOP_TRIAL_MODE=recovery and GOP_TRIAL_BIN set to the absolute PostgreSQL 17 binary directory. It uses disposable storage, the bundled Worker runtime and a loopback HTTP listener.
