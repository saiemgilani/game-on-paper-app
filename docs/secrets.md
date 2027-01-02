# Secrets inventory

Every secret has exactly one place that sets it. Names only here; never write a value into this file, a commit, a log
or a PR. Update this table in the same PR that adds, renames or retires a secret.

Rules that hold for all of them:
- Token checks are constant time (`hmac.compare_digest` in `python/`, a timing-safe compare in `astro/src`), and an unset
  token matches nothing.
- The Worker and the API container each have their own Data API key (#673). Neither falls back to the repo's
  `SDV_AUTH_TOKEN`, which is CI's key.

## Worker secrets set by `deploy.yml` on every deploy
`cloudflare/wrangler-action` pushes these from GitHub Actions secrets; change the Actions secret, then deploy.

| Worker name | Actions secret | Used for |
|---|---|---|
| `PYTHON_HTTP_TOKEN` | `PYTHON_HTTP_TOKEN` | Worker to Flask processor bearer token |
| `SDV_AUTH_TOKEN` | `SDV_AUTH_TOKEN_WORKER` | the Worker's own Data API key |
| `ADMIN_USER`, `ADMIN_PASS` | same names | admin login |
| `GOP_INGEST_KEY` | `GOP_INGEST_KEY` | ingest endpoints shared with the API |
| `TELEMETRY_ENABLED` | `TELEMETRY_ENABLED` | telemetry switch (not secret, kept with them) |

`APP_VERSION`, `PROCESSOR_VERSION`, `PROCESSOR_VERSION_FOOTBALL` and `PROCESSOR_VERSION_BASKETBALL` are plain vars from
the same step; `PYTHON_HTTP_URL` and `SEASON_MODE` are plain vars in `astro/wrangler.jsonc`.

## Worker secrets set by hand
No workflow sets these. Set or rotate one with `npx wrangler secret put <NAME>` from `astro/`; it takes effect on the
next request, with no deploy.

| Worker name | Read in (main files) | Used for |
|---|---|---|
| `PRO_COOKIE_SECRET` | `middleware.ts`, `worker.ts`, `pages/account*`, `pages/billing/*`, `pages/pro/*` | signs the Pro/Plus session cookie, and the season finders' AI-read links (`features/seasonFinder/readLink.ts`: after a rotation an old one is read by the rules); rotating it signs every subscriber out |
| `ADMIN_SESSION_SECRET` | `utils/adminSession.ts`, `utils/adminAuth.ts` | signs the admin session |
| `ADMIN_ACCOUNTS` | `utils/adminAuth.ts`, `utils/adminAccounts.ts`, `worker.ts` | named admin accounts (beside the `GOP_ADMIN` KV list) |
| `RESEND_API_KEY` | `resources/pro.ts` | sends Pro/Plus sign-in and digest email |
| `GOP_ORIGIN_KEY` | `utils/telemetry.ts` `apiHeaders`, `middleware.ts`, `pages/admin/api/*` | sent as `X-GOP-Origin` on the Worker's calls to the API. The API host's nginx checks the same value, and so does the Cloudflare rule *GOP Worker subrequests to the API*, so rotate all three together: a Worker-only change fails every Worker-to-API call, and a rule left on the old value gets queue jobs challenged |
| `JOURNEY_KEY` | `pages/api/journey-token.ts` | journey/flag-evidence runs (also an Actions secret, see below) |
| `SDV_ADMIN_TOKEN` | `utils/feedbackTracker.ts`, `pages/admin/api/feedback*.ts` | Data API admin calls for the feedback tracker |
| `DISCORD_ALERT_WEBHOOK_URL` | `resources/uptime.ts`, `resources/dailyDigest.ts` | the uptime alerts and the 13:00 UTC daily digest (Discord); unset, both only log |
| `DISCORD_INBOX_WEBHOOK_URL` | `resources/feedbackPost.ts` (`pages/admin/api/feedback.ts`, `pages/account/feedback.ts`) | feedback inbox posts (the team's and subscribers'); never billing alerts |
| `DISCORD_BILLING_WEBHOOK_URL` | `resources/billing.ts` `alertDiscord` | billing alerts (refund, dispute, double subscription): a webhook on a private ops channel, since they carry Stripe customer ids and dashboard links; unset or invalid, nothing is posted |
| `GH_DISPATCH_TOKEN` | `utils/flagPromotion.ts` (`pages/admin/api/flag-promote.ts`, `pages/admin/flags/index.astro`) | the Flags tab's *Open the promotion PR* button: a fine-grained GitHub token on this repository alone with **Actions: read and write** and nothing else, so it can't write code. It can start or cancel any workflow here, `deploy.yml` included, so treat it as a deploy credential and give it an expiry date. Unset, the button is off and the tab says so |
| `NBA_CAP_DATA_TOKEN` | `resources/nbaCap.ts` | reads the private cap sheet release |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `pages/pro/google/*` | Google sign-in |
| `SEASON_READER_COUNTER` | `resources/claude.ts` | optional shared monthly reservations, unset by default. See the owner migration below before enabling `r2-v1` |
| `ANTHROPIC_API_KEY` | `resources/claude.ts` | reading a season finder question the rules can't (`pages/api/season-read.ts`), admins only while tested; the site stops at $50 a month, and the key's organization has a limit of its own. Unset, nothing is called |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | `resources/billing.ts`, `resources/revenue.ts`, `pages/billing/webhook.ts` | billing |
| `TURNSTILE_SECRET_KEY` | `components/Turnstile.astro`, `pages/billing/checkout.ts` | bot check on forms |
| `VAPID_PRIVATE_KEY` | `resources/webPush.ts` | web push. A pair with `VAPID_PUBLIC_KEY`: rotate both with `cd astro && node scripts/vapid-keys.mjs --put`, never this one alone |
| `LIVE_PUBLISH_TOKEN` | `worker.ts`, `resources/liveGame.ts` | what sdv-db's live writer sends with each live score (`'live-score-push'`): the same value as `SDV_LIVE_PUBLISH_TOKEN` in `/etc/sdv-db/live-publish.env` on its host, so rotate both together, then restart `sdv-db-live-writer` there. Unset or different, no score is pushed and the pages keep to their refresh each minute |
| `SENTRY_DSN` | `utils/sentry.ts`, `worker.ts` | Worker error reporting |

Config read the same way (public or not secret, still set by hand): `TURNSTILE_SITE_KEY` and `VAPID_PUBLIC_KEY` (both
rendered into pages), `VAPID_SUBJECT`, `PLUS_PRICE_MONTHLY`, `PLUS_PRICE_ANNUAL`, `BILLING_SITE_URL`,
`BILLING_AUTOMATIC_TAX`, `PRO_CONTACT_EMAIL`, `PRO_EMAIL_FROM`, `PRO_DIGEST_ENABLED`, `JOURNEY_EMAIL` (the journey
route 404s unless it and `JOURNEY_KEY` are both set), `FLAG_REVIEW_EMAILS`, `NBA_CAP_EVIDENCE_FIXTURE`, `WEB_PUSH_SEND`,
`FOLLOW_ALERTS_SEND` (followed team and player alerts are sent only while it is "1" and web push can send),
`ACCOUNT_CLEANUP` (deletes accounts a year after their plan ends: `count` only logs how many, `1` deletes, unset is off),
`SENTRY_ENVIRONMENT`. Bindings (`ASSETS`, `GOP_ADMIN`, `PRO_BUCKET`, the caches) are in `astro/wrangler.jsonc`.

The admin season reader uses the existing private `PRO_BUCKET` after a KV miss. Up to 256 objects under
`quota/season-read/` contain only SHA-256 cache-key digests and expiry times. Workers claim the digest
with an R2 conditional write before asking the provider. Each claim lasts 11 minutes from acquisition
(the 10-minute retry window plus one minute for the call and cache write). Expired entries are ignored
and pruned on subsequent writes to that shard. They can remain at rest until then. Do not clear active
claims to retry a request. A duplicate, missing binding or storage error returns 503 without another call.
A cache hit needs no reservation. A skipped call or an HTTP rejection recorded as unbilled releases its claim
early. A late spend write stops the provider call and leaves the conservative debit for reconciliation. This protects a
bounded retry interval. The default KV counter can still race across different questions.

**Optional shared season reader counter** (owner operation, disabled by default)

- Leave `SEASON_READER_COUNTER` unset for the current KV path. Keep the reader admin-only and the provider limit in place. The app reserves an estimate and cannot enforce the provider's actual bill.
- To migrate, stop and drain all callers, including old deployments. Reconcile KV, pending charges and provider usage. In the private `PRO_BUCKET`, seed `quota/season-budget/current.json` with the UTC month string `month`, cumulative integer `calls` and conservative integer `microUsd` (millionths of a dollar rounded up). Do not overwrite an active month. Use `r2-v1` on every Worker before resuming.
- Each request must win a conditional update. Missing or invalid month data, storage failure, persistent contention and unknown settings stop the call. No prompts or identifiers enter the counter. The full estimate remains reserved even for a refusal or timeout. Reported reservations can exceed actual costs.
- The first successful debit of a new UTC month rolls the counter forward atomically. Retain provider records for historical billing. For rollback, drain again and reconcile the shared total into KV before unsetting the option. Running mixed modes or reverting to a stale total can double the available budget.

For first deployment, or rollback to a version without reservations, pause admin AI reads before the
switch. Allow outstanding requests and the retry window to drain. Resume only after all traffic is on
one compatible version for at least 11 minutes. Older Workers cannot participate in conditional claims.
Ordinary finder searches do not need a pause. Check the fixed reservation error labels for binding,
timeout, claim or release failures. Do not record prompts, digest keys or provider responses.

## API droplet `.env`, written by `deploy.yml`
The deploy-api job writes these into the container's `.env` from Actions secrets on every deploy.

| `.env` name | Actions secret |
|---|---|
| `PYTHON_HTTP_TOKEN` | `PYTHON_HTTP_TOKEN` |
| `SDV_AUTH_TOKEN` | `SDV_AUTH_TOKEN_API` (the API's own Data API key) |
| `GOP_PG_DSN`, `GOP_PG_DSN_RO` | same names |
| `GOP_INGEST_KEY` | `GOP_INGEST_KEY` |
| `TELEMETRY_ENABLED` | `TELEMETRY_ENABLED` |
| `SENTRY_DSN` | `SENTRY_DSN_API` |

## GitHub Actions secrets used only by workflows

**Environments (owner 2026-12-15, ACC-2026-0183):** two GitHub Environments, both limited to the `main` branch with no
reviewers, are meant to hold the SSH, admin and deploy secrets. **Migration pending:** until the owner re-pastes the
secrets below into them and deletes the repo-level copies, the repo-level secrets still serve every job, so nothing is
isolated yet. A dispatch of deploy, packs-backfill or purge-game-cache from another branch now fails at its first
environment job (a `deploy_mode` test from a branch included). `production` is used by deploy.yml's `deploy-api`, `deploy-web` and
`smoke-api` jobs, and `ops` by packs-backfill's `build` and purge-game-cache's `purge`. An environment secret wins over a
repo secret of the same name, and once the repo copy is deleted no job outside those environments (or on another branch)
can read it.
- `production`: `SSH_PRIVATE_KEY`, `API_HOST`, `API_USERNAME`, `PORT`, `ADMIN_USER`, `ADMIN_PASS`, `CLOUDFLARE_API_TOKEN`,
  `GOP_PG_DSN`, `GOP_PG_DSN_RO`, `GOP_INGEST_KEY`.
- `ops`: `SSH_PRIVATE_KEY`, `API_HOST`, `API_USERNAME`, `PORT`, `ADMIN_USER`, `ADMIN_PASS`.
- After pasting, delete the repo-level `SSH_PRIVATE_KEY`, `API_HOST`, `API_USERNAME`, `PORT`, `ADMIN_USER`,
  `CLOUDFLARE_API_TOKEN`, `GOP_PG_DSN`, `GOP_PG_DSN_RO` and `GOP_INGEST_KEY`.
- Unused by any workflow (checked 2026-12-15), so delete them too, rotating first any that still opens the API host:
  `HOST`, `PASSWORD`, `USERNAME`, `API_PASSWORD`, `PERSONAL_ACCESS_TOKEN`, `GOP_DEPLOY_TOKEN`, `RUN_SA_KEY`, `RUN_PROJECT`,
  `SUMMARY_HTTP_URL`, `PYTHON_HTTP_URL`.
- Not isolated: `ADMIN_PASS` stays a repo secret too (journey and flag-evidence read it outside the environments), and
  every other secret in the table below stays at repo level (the environment jobs also read `PYTHON_HTTP_TOKEN`,
  `SDV_AUTH_TOKEN_WORKER`, `SDV_AUTH_TOKEN_API`, `CF_EVIDENCE_BYPASS`, `GH_USERNAME`, `SENTRY_DSN_API`,
  `TELEMETRY_ENABLED` and `CLOUDFLARE_ACCOUNT_ID` from there).

| Actions secret | Workflows | Used for |
|---|---|---|
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | deploy | Worker deploy (it needs permission to edit Queues, which `wrangler.jsonc` declares) |
| `API_HOST`, `API_USERNAME`, `PORT`, `SSH_PRIVATE_KEY` | deploy, packs-backfill, purge-game-cache | SSH to the API droplet |
| `GH_USERNAME` (+ the built-in `GITHUB_TOKEN`) | deploy | GHCR login |
| `SDV_AUTH_TOKEN` | test, pr-evidence, visitor-check, flag-evidence, nfl-usage | CI's Data API key; never deployed |
| `CF_EVIDENCE_BYPASS` | deploy, flag-evidence, journey | the `gop_evidence` cookie that skips bot checks for CI page loads |
| `JOURNEY_KEY` | journey, flag-evidence | must match the Worker's `JOURNEY_KEY` |
| `DISCORD_ALERT_WEBHOOK_URL` | journey | journey failure alerts |
| `ADMIN_USER` | packs-backfill, purge-game-cache (and deployed, table 1) | admin calls from jobs |
| `ADMIN_PASS` | packs-backfill, purge-game-cache, journey, flag-evidence (and deployed, table 1) | admin calls from jobs |
| `SDV_AUTH_TOKEN_API` | packs-backfill (and deployed, table 3) | the API's Data API key |
