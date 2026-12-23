# Release checks across seasons

Use the full flag-evidence run on the latest served deployment. The summary lists the data grades separately from the automated page verdict. It groups failing probes by table and shows the affected flags, the decision owners and flags requiring other evidence. The individual sample URLs, dependency rounds and checks remain in the run artifact. An owner decision cannot waive a failed data check.

## College basketball

From `python`, with the normal read-only Data API token available, run the four season checks. They read public releases, verify their digests and compare every player and projected statistic. Each season must fit in a single complete table response.

```sh
uv run --locked python -m tools.rapm_parity wbb 2026
uv run --locked python -m tools.rapm_parity wbb 2027
uv run --locked python -m tools.rapm_parity mbb 2026
uv run --locked python -m tools.rapm_parity mbb 2027
```

Exit 1 indicates a mismatch. Exit 2 indicates an invalid or unavailable comparison. Keep the report alongside the deployment evidence. Database timestamps and release digests must remain stable across the check. Cached metadata cannot guarantee a transactional snapshot, so repeat after the load window. A full baseline must include the three standard errors starting in 2027. Earlier releases may omit them. If a newer table includes those fields for older seasons, verify they are null where absent in the original release.

After a successful load rerun `node scripts/check-basketball-freshness.mjs` from `astro` and inspect the impact panel, leaderboard and college scatter against the same season. Confirm the newest season and possession counts. The separate within-team model is unsuitable for these comparisons. Revisit coaching data after the season with complete rosters and the producer's 95% coverage check. Revisit series data at the first eligible final. A calendar wait remains visible.

## Release decisions

For each manual owner group review prerequisites first. Record an owner, decision, evidence URL and next review date for each retained flag. Review unused demos with the product owner before removal. Keep license, design, device and live-game checks separate from automated tests. Record prediction sample counts by league before requesting calibration approval. A league with no eligible settled predictions remains on hold.

Keep the Paper Index weights fixed until the final CFB play release. Check `tools.check_paper_index_refit` before a fit and compare the held-out results and SDK parity pins. Keep the cumulative EPA timeline in preview until the product owner reopens the design decision. Exercise the calendar and postseason controls using `node scripts/check-team-epa.mjs` before changing its state.

For NFL usage, compare both the published season boards and official game credits after the scheduled warehouse load. A passing leaderboard diff does not close a credit discrepancy. Coordinate producer correction and republication with the rebuild owner.
