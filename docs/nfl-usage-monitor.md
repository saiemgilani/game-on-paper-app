# NFL usage monitoring

[NFL usage parity](../.github/workflows/nfl-usage.yml) runs daily at 07:19 UTC after the
last scheduled overnight ingestion poll. It checks the prior season through
September 14 UTC to avoid preseason-only boards. Use the season input to
check opening week earlier or revisit another release. A failed job is a
read-only alert. No build, publication or database operation follows it.

From the repository root with the read-only `SDV_AUTH_TOKEN` available,
run both checks even when one fails. The workflow runs them in independent
jobs. Each retries a changing snapshot once and rejects it if still unstable. `GH_TOKEN` for public GitHub requests
is optional locally.

```sh
(cd python && uv run --locked tools/nfl_usage.py 2026)
node astro/scripts/check-nfl-usage.mjs 2026
```

1. Compare the eleven published NFL usage Parquets with the same season
   served by the Data API. Each file must match its GitHub digest. Each
   response must be complete, with unique keys, matching schema and all
   values in agreement. `changed` counts common rows that differ in at least
   one field. `fields` counts mismatches per column. `ingested` is the API
   dataset timestamp across seasons. Use it for diagnosis only.
2. Independently reconstruct player credit totals and touch shares from
   counted games. Check the two credited teams against completed regular
   and postseason franchise games in the served schedule. This detects a
   missing final even when the season release and API agree. Missing and
   one-sided games get a raw source diagnostic for up to 16 games. It
   checks nested drive plays at a single nfl-raw commit. If the commit
   cannot be resolved, the diagnostic says so and the credit gap still fails.
   The monitor depends on the served schedule having recorded the final.

If the raw file still says scheduled or lacks plays, check the upstream
`nfl-raw` scrape. When raw plays are available, check the `nfl-data` build
for game credits and season publication, then the `sdv-db` ingest for all
eleven tables. Fresh finals may arrive between jobs. Recheck after those
jobs settle and compare the published digests before escalating a persistent
mismatch. A fresh timestamp alone does not clear a discrepancy.
