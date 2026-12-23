# Rollout checks

Run these from `astro/` on a clean checkout with read access to the Data API, GitHub CLI and the processor environment. Replace the year if needed. Use UTF-8 for redirected output. Read the actual build from the fresh site footer or authenticated version endpoint.

```sh
(cd ../python && uv run --locked python tools/nfl_usage.py 2026) > usage.jsonl
node scripts/check-nfl-usage.mjs 2026 > credits.jsonl
npm run --silent rollout:report -- "$APP_VERSION" usage.jsonl credits.jsonl
```

A failing comparison still produces diagnostics. Preserve both exit statuses. The report requires eleven distinct tables and a matching credit season. It reads the published evidence index, the cache generation at the observed commit and the latest main runs. Missing fields mean unknown. Never commit these transient files. Rerun after any publish, ingestion or deploy.

- Compare completed games, exclusions and the release digests with the [NFL usage monitor](nfl-usage-monitor.md). Inspect the load time for each product. If the served rows differ, inspect the latest upstream and scheduled loads before considering a republish.
- Check journey, audit and deployment results at their run URLs. Inspect individual jobs for skipped smoke checks. Use [production evidence](production-evidence.md) to verify the exact deployed build, attempt, registry and age before changing any flag. The report groups E3 grades on the published branch, including stale entries. It cannot certify the current manifest.
- In the protected query console run `rollout_fallbacks` for the daily rate among classified processor responses and `web_vitals_by_page` for field performance. Distinguish missing telemetry from zero fallbacks. Review mobile Lighthouse traces for the affected routes separately. Keep query results private.
- Confirm the processor SHA and compare its cache generation with the web generation before investigating stale finals. Leave the three football release fallbacks in place until direct and release reads agree on identical samples. Never widen fallback on a generic error. Revert the specific offending change through review and confirm both services and the replacement evidence before promotion.
