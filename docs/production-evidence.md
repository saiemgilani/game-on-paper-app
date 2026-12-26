# Check production flag evidence

While signed in to production, read `app_version` from the uncached
`/admin/api/version` endpoint, or check **App version** on a freshly loaded
page in the site footer. Use the full value as `SERVED_BUILD` below. An
upload can go live even when the deploy smoke test fails, so copying a
successful run ID from Actions can give a stale answer.

Use authenticated GitHub CLI and locked web dependencies. Run the current
verifier from main. When the serving revision differs, install the locked
dependencies in a separate clean checkout of that revision too, then set
`FLAG_EVIDENCE_ASTRO_ROOT` to its absolute `astro` directory. This keeps
the attempt checks even when the rollback predates the verifier. The
workflow similarly uses the gate revision's scripts with the deployed
revision's registry. From the current repository root run

```sh
node astro/scripts/check-evidence-publication.mjs --live "$SERVED_BUILD"
```

The check reads the latest successful main deploy and pins the public index
by blob ID. It can report mismatches without a serving version, but requires
a matching observed version before reporting success or grades. If the deploy,
registry checkout, serving version or index changes, retry with a fresh
observation. Manual gates and failing grades still need review.

For an offline check, use the same verifier and registry checkouts. From the repository root, use the full SHA and run ID of the latest successful main **deploy**, ordered by completion. A rerun of the evidence workflow has its own ID. The version printed in the site footer should match the deploy.

```sh
gh api -H 'Accept: application/vnd.github.raw+json' \
  'repos/saiemgilani/game-on-paper-app/contents/flag-evidence/index.json?ref=pr-previews' > "$TMPDIR/gop-index.json"
node astro/scripts/check-evidence-publication.mjs "$TMPDIR/gop-index.json" "$DEPLOY_SHA-$DEPLOY_RUN_ID" "$DEPLOY_WEB_COMPLETED_MS"
```

Set the four shell variables before running these commands. Use a writable temporary directory outside the checkout. The verifier exits 1 for stale or missing evidence and lists affected cards. It checks the registered preview set, manifest digests, required routes and every measured preview version, including an extra live game. A successful check establishes publication identity. Inspect the actual grades, screenshots, timestamps and outstanding manual gates separately.

A full production refresh checks the staged index before pushing. After a push, the workflow fetches the remote branch, verifies its index blob and checks the newest successful deploy again. If a deployment completed during the push, the job fails and marks the publication stale. Wait for the new build’s evidence. An unrelated PR media commit can advance the branch without changing this blob. A manual partial refresh can legitimately leave other cards on older builds. A local fallback cannot demonstrate production performance.

Lighthouse 12 can navigate to Chrome's internal terms document between preview requests. The tracker ignores only that exact internal URL during Lighthouse collection. It still rejects an unversioned preview, a different deployment, or a public page reached instead of preview.

### Reading the publication job

Check the **Publication** job name in Actions. A green measurement can leave the old index in place.

- **published** means a full production write matched the latest completed deployment when checked. Still verify the live footer and run the release check before voting.
- **partial**, **local** and **unchanged** do not establish a new full production measurement.
- **retained** means the workflow withheld a write. Inspect the artifact's `superseded.json` for the phase, observed versions and reason. A queue mismatch skips the serial pass after Lighthouse. **overtaken** means the deployment changed after a full write.
- **stale**, **failed** and **unverified** need investigation. Check the publication log, latest deployment attempt and any replacement run. The 48-hour freshness limit still applies.

After a retained or overtaken automatic run, the next deployment can queue a full replacement even if its own diff is unrelated. If no replacement is pending, run the existing full dispatch with the flag list blank.

The automatic settle step checks the deployment queue again after reading
deployment history. A new rollout can start during that lookup. Both checks
share a budget of 20 one-minute waits. Only a verified replacement can skip
the Lighthouse jobs. A rollout that begins later can still interrupt them,
so check the publication outcome even when every browser job succeeds.

### Production timing and recovery

On a deploy of the current main revision with production access, four read-only jobs split eligible Lighthouse paths. Each runner opens a separate Chrome profile per path and measures its three runs serially. Queries stay distinct. Routes that require the test customer's session, panel checks, owner routes and live samples stay with the main evidence job. Manual refreshes, scheduled runs, local fallback and rollbacks keep the serial path.

The session goes to `/plus` pages, to `/pro` pages on a Pro tier, and to a manifest route whose entry says `viewer: 'plus'` (a Plus page at a public URL without a teaser, such as the Chart Builder's player mode). It is scoped to that one load's `/preview` path. A route another flag lists without `viewer` stays a guest's load.

Only complete CLS and LCP medians from this exact deployment, workflow run and attempt can enter the coordinator. A missing or malformed report stops publication. A version change during measurement retains the prior index. A path explicitly marked for retry is measured on the coordinator, which also handles site 403s. Skipped, challenged and unavailable routes still go through the usual checks. The earliest shard start determines evidence age.

Use **Re-run all jobs** for a failed matrix. Re-running only a failed job can mix attempts, so the coordinator rejects that combination. A deployment that interrupts even the first worker queues a replacement. Check the latest deployment before retrying. Never transfer an artifact to a different run.

For a skipped publication, inspect the job summary and the artifact's `superseded.json` if present. Check for a later successful deploy before scheduling new work. The artifact also contains `timings.jsonl` for completed page and Lighthouse measurements, in milliseconds per route including retries. Use the slowest routes to diagnose timeouts. Interrupted attempts retain completed lines. The workflow never reuses those measurements for another build.

The Data API probes share a five-requests-per-second start limit. A 429 pauses both workers for the server's Retry-After interval or the existing backoff. A requested wait beyond the remaining two-minute cooldown budget stops further Data API calls. The remaining checks stay failed.

For missing football data, run the [read-only release probes](football-contracts.md). Keep upstream failures visible while checking the fallback separately.

## Selecting a release

`node astro/scripts/deployed-build.mjs --history` shows the last two main
Worker rollouts, with the attempt and completion time in UTC milliseconds.
The gate and publisher use the same resolver. A run's metadata can change
months later. Its update time is only a bound for the job lookup.
The resolver orders actual deploy-web jobs from the exact attempts.
A newer failed rollout, a skipped smoke job, an incomplete successful
attempt or a tie requires investigation. Review deploy web and API summaries
for any route skipped during an ESPN outage, then recheck that route.

The public version includes the run ID but omits the attempt number.
A rerun invalidates evidence collected before its web job finished.
Compare the measured version again after publication. The live verifier
also requires a matching full measurement within 48 hours. Offline comparison requires the completed UTC epoch milliseconds
from the exact deploy-web attempt in DEPLOY_WEB_COMPLETED_MS.
Use the first result of the history command while online. Keep that
snapshot with the index and repeat the live check before any promotion.

If an evidence run stops, check its job summary, the serving version and the
next queued full run. An overtaking deploy schedules a replacement even
when its diff is unrelated to flags. If a cancelled or failed measurement
has no successor for the current build, dispatch flag-evidence on main
with the flag list blank. Never approve based on a skipped gate or local run.

## Reviewing a batch

The `reviewBatches` array in the Actions artifact's `review.json` puts
prerequisites ahead of their dependent flags, including basketball league
switches. Each round names the owner area, leagues, route prefixes,
prerequisite states and manual gates. A partial run covers just its own
selection. Check all prerequisites against the current registry, including
ones outside the selection. The route prefixes are hints for grouping work.
Verify each paid panel and denied plan in the owner access matrix.

### Interpreting Insights failures

In the Actions summary, compare **unique route and device pairs** with the
affected flag list. A shared load can appear under several flags. The
captured pair means an HTTP 200 page with just the two Chrome errors for
the same Insights script, a failed request and no visible script response.
This does not establish whether the edge, the CDN or the browser caused it.
Compare a clean profile at the same revision. The redacted group withholds
the original console entries. Review it privately. A failed root check on
any copy of the load puts the pair in the mixed group, even if another
flag saw only the script errors. Keep every E2 failure blocking.

## Owner review

For each applicable item, record the owner, UTC time, tested build, evidence
location and decision in the private review. A missing result keeps the
corresponding feature on hold. No check below enables delivery or changes a
plan, credential, policy or rollout setting.

| Area | Evidence needed before approval |
| --- | --- |
| Private data | Confirm display and export rights for the specific feed and tier. Verify season, release, coverage and sample values against the licensed source with the owner. Check the allowed plan, denied plans, direct links and exports. A guest page or public teaser cannot verify a paid panel. |
| Season reader | Keep access admin-only. Confirm the provider ceiling and review [counter mode and concurrency](release-readiness.md#season-reader-spend-checks) against an isolated store before any proposed expansion. Record approval for the evaluation dataset and spend separately. |
| Install and alerts | Complete [both physical device columns](install-qualification.md#device-acceptance) with a consenting recipient. Require one delivery across repeated polls, the correct destination and silence after removal. Verify permission revocation and account changes for both single-game and follow controls. |
| Retention | Reconcile the 12-month policy with the owner and review the latest authorized count-only results. Verify complete coverage, no unreadable rows and correct treatment of active plans, open checkouts and pending address changes. In count mode `deleted` estimates a capped batch. It proves no deletion. Test export and removal in isolation. Any production change requires a separate decision. |
| CSP | Require a working reporting sink, seven days of report-only evidence and review of actionable violations across checkout returns, previews and charts. Check [verified app responses](install-qualification.md#recovery-and-browser-evidence). Interstitials prove nothing about the app policy. Enforcement needs its own approval. |

## Saving release recommendations

To review the entire deployed registry, read the serving version again and
request a new file. The command refuses to overwrite previous reviews.

```sh
node astro/scripts/check-evidence-publication.mjs --live "$SERVED_BUILD" --review "$TMPDIR/gop-review.json"
```

The report pins the deployment attempt, web completion time, observed build,
index blob, full measurement and expiry. A rerun or a new publication invalidates
the snapshot immediately. Compare the version and rerun the verifier before
voting, even within the 48-hour window.

- If the checkout, observed serving version or remote identity does not match,
  the command stops. Discard that observation and repeat with fresh inputs.
- If the observed deployment is correct but the index is incomplete or stale,
  the command exits 1. The report lists publication issues and recommends
  **retain** for every flag. No grades from a different build are used.
  A partial write cannot replace a full measurement with an older card.
- A certified publication establishes identity and freshness only. **Release**
  means a candidate for owner review with passing checks, active prerequisites
  and no pending manifest notes or manual gates. A data check may be inapplicable
  when the feature has no table reads. Verify screenshots, access and voting
  requirements in the admin panel.
- **Retain** lists the gates, prerequisites and checks to revisit. A preview
  prerequisite must actually ship before its dependents can qualify. Rebuild
  the report after that deployment. Cycles and their dependents appear in
  `unresolvedPrerequisites`.
- **Retire** proposes owner review of the unlinked agent tour. Confirm that
  representatives no longer use it before removing the page and its flag.
  A failed check alone never implies retirement.

The `rounds` array preserves dependency order. Record the human decision and
reason on a separate copy. Neither a recommendation nor editing that file
changes flags, clears gates or grants access.

## Diagnose mobile paint on paired routes

Each successful Lighthouse navigation logs a `sample` line with the manifest
path and run number. Match it to the same run's LCP and CLS before comparing
with the route median. Server, last CSS/font, observed paint, first contentful
paint, DOM ready, load and element render delay describe the recorded load.
Lighthouse's simulated LCP and estimated blocking savings are different
measurements. Longest task, total blocking time and the longest request chain
help separate script work and network dependencies. They do not by themselves
establish the cause of a delay.

Resource totals cover finished HTTP(S) requests in five categories. Bytes
mean transferred bytes, high means High or VeryHigh priority and cached counts
disk, memory and prefetch hits. Missing metrics stay null or n/a. Only a small
set of element tags is logged. Never attach raw reports, URLs from the network
log, DOM snippets, selectors, cookies or private traces to an evidence card.

Pair CFB form with NFL form, NBA player comparison with team comparison,
MBB with WBB bracketology and NBA with WNBA standings. Compare filtered views
with their defaults. Freeze the inputs and alternate five cold and warm runs
per variant on the same runner before changing scripts, fonts or caching.
Inspect both themes, layout shift, data, keyboard navigation and no-script
fallbacks. Use the production run for grading. Neither one local win nor a
faster server response changes a flag's grade.
