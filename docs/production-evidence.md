# Check production flag evidence

While signed in to production, read `app_version` from the uncached
`/admin/api/version` endpoint, or check **App version** on a freshly loaded
page in the site footer. Use the full value as `SERVED_BUILD` below. An
upload can go live even when the deploy smoke test fails, so copying a
successful run ID from Actions can give a stale answer.

From a clean checkout of the deployed revision with authenticated GitHub CLI
and locked web dependencies, run

```sh
node astro/scripts/check-evidence-publication.mjs --live "$SERVED_BUILD"
```

The check reads the latest successful main deploy and pins the public index
by blob ID. It can report mismatches without a serving version, but requires
a matching observed version before reporting success or grades. If the deploy,
registry checkout, serving version or index changes, retry with a fresh
observation. Manual gates and failing grades still need review.

For an offline check, use the deployed revision of the repository and install the locked web dependencies. From the repository root, use the full SHA and run ID of the latest successful main **deploy**, ordered by completion. A rerun of the evidence workflow has its own ID. The version printed in the site footer should match the deploy.

```sh
gh api -H 'Accept: application/vnd.github.raw+json' \
  'repos/saiemgilani/game-on-paper-app/contents/flag-evidence/index.json?ref=pr-previews' > "$TMPDIR/gop-index.json"
node astro/scripts/check-evidence-publication.mjs "$TMPDIR/gop-index.json" "$DEPLOY_SHA-$DEPLOY_RUN_ID"
```

Set the three shell variables before running these commands. Use a writable temporary directory outside the checkout. The verifier exits 1 for stale or missing evidence and lists affected cards. It checks the registered preview set, manifest digests, required routes and every measured preview version, including an extra live game. A successful check establishes publication identity. Inspect the actual grades, screenshots, timestamps and outstanding manual gates separately.

A full production refresh checks the staged index before pushing. After a push, the workflow fetches the remote branch, verifies its index blob and checks the newest successful deploy again. If a deployment completed during the push, the job fails and marks the publication stale. Wait for the new build’s evidence. An unrelated PR media commit can advance the branch without changing this blob. A manual partial refresh can legitimately leave other cards on older builds. A local fallback cannot demonstrate production performance.

Lighthouse 12 can navigate to Chrome's internal terms document between preview requests. The tracker ignores only that exact internal URL during Lighthouse collection. It still rejects an unversioned preview, a different deployment, or a public page reached instead of preview.

For a skipped publication, inspect the job summary and the artifact's `superseded.json` if present. Check for a later successful deploy before scheduling new work. The artifact also contains `timings.jsonl` for completed page and Lighthouse measurements, in milliseconds per route including retries. Use the slowest routes to diagnose timeouts. Interrupted attempts retain completed lines. The workflow never reuses those measurements for another build.

The Data API probes share a five-requests-per-second start limit. A 429 pauses both workers for the server's Retry-After interval or the existing backoff. A requested wait beyond the remaining two-minute cooldown budget stops further Data API calls. The remaining checks stay failed.

For missing football data, run the [read-only release probes](football-contracts.md). Keep upstream failures visible while checking the fallback separately.
