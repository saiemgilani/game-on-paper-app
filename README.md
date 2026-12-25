# **Game on Paper** <a href='https://gameonpaper.com'><img src='https://raw.githubusercontent.com/saiemgilani/game-on-paper-app/main/astro/public/assets/img/favicon.svg' align="right" width="20%" min-width="100px" alt="Game on Paper logo" /></a>

Live scores, play-by-play, advanced box scores and season comparisons for college football and the NFL, at
[gameonpaper.com](https://gameonpaper.com).

<!-- badges: start -->

[![tests](https://img.shields.io/github/actions/workflow/status/saiemgilani/game-on-paper-app/test.yml?branch=main&label=tests&logo=github&style=for-the-badge)](https://github.com/saiemgilani/game-on-paper-app/actions/workflows/test.yml)
[![deploy](https://img.shields.io/github/actions/workflow/status/saiemgilani/game-on-paper-app/deploy.yml?branch=main&label=deploy&logo=github&style=for-the-badge)](https://github.com/saiemgilani/game-on-paper-app/actions/workflows/deploy.yml)
[![Contributors](https://img.shields.io/github/contributors/saiemgilani/game-on-paper-app?style=for-the-badge)](https://github.com/saiemgilani/game-on-paper-app/graphs/contributors)
[![GitHub stars](https://img.shields.io/github/stars/saiemgilani/game-on-paper-app?logo=github&style=for-the-badge)](https://github.com/saiemgilani/game-on-paper-app)
[![X Follow](https://img.shields.io/twitter/follow/SportsDataverse?color=blue&label=%40SportsDataverse&logo=x&style=for-the-badge)](https://x.com/SportsDataverse)

<!-- badges: end -->

Use the [architecture and contributor guide](docs/README.md) to trace a game
request, find the module that owns a change and choose checks. The
[December review](docs/2026-12-16-maintainability.md) records the earlier baseline.

## **Features**

- **Games:** live scoreboards and game pages with win probability and expected points charts, advanced box scores and
  every play. College football uses the root URLs and the NFL uses `/nfl`.
- **Season tables:** team, player and coach leaderboards by season and across seasons, rankings and standings.
- **Charts and tools:** team trends, a chart builder, a matchup builder and a search across player seasons.
- **In progress:** the four basketball namespaces and other unreleased pages follow the current
  [feature flags](astro/src/utils/features.ts).

## **Stack**

| Part | Built with | Where |
| --- | --- | --- |
| Site | [Astro](https://astro.build/) on Cloudflare Workers, with [Svelte](https://svelte.dev/) for the interactive charts | [`astro/`](astro) |
| Game processor | Flask and [sportsdataverse-py](https://py.sportsdataverse.org/), in Docker behind nginx | [`python/`](python), [`nginx/`](nginx) |
| Data | ESPN, [CollegeFootballData](https://collegefootballdata.com) and the [SportsDataverse](https://sportsdataverse.org/) | [`astro/src/resources/`](astro/src/resources) |

## **Run locally**

### Prerequisites

Make sure you have the following installed:

- [Node >= 22.23.4 and npm](https://docs.npmjs.com/downloading-and-installing-node-js-and-npm)
- [Docker](https://www.docker.com/products/docker-desktop/)
- [`uv`](https://docs.astral.sh/uv/getting-started/installation/) for the Python 3.14 processor tests

For local development, copy [astro/.env.example](astro/.env.example) to `astro/.env`
if you do not already have one. Keep credentials out of version control.

- For `SDV_AUTH_TOKEN`, contact [@akeaswaran](https://github.com/akeaswaran) or
  [@saiemgilani](https://github.com/saiemgilani) for access to the
  [SportsDataverse web platform](https://www.sportsdataverse.org).
- Keep `PYTHON_HTTP_TOKEN` in sync with the local value in `docker-compose.yml`.
- Set `PYTHON_HTTP_URL` to `http://localhost:8080` for the local nginx proxy.

### Quickstart

You can run `scripts/run.sh` from the root of this repository to install all dependencies, build Docker images, and start the servers.

The containers keep running after the frontend exits. Run `docker compose stop`
from the repository root to stop them.

### Web (frontend) Development

From the repository root, install the locked dependencies and start the
development server with hot reload.

```sh
cd astro
npm ci
npm run dev
```

More on Astro and its Cloudflare integration: https://docs.astro.build/en/guides/integrations-guide/cloudflare/

### API (backend) Development

Make sure you have Docker installed. Once you do, `cd` into the repo and run the following commands:

```sh
$ docker compose pull && docker compose up --build
```

This starts the local Flask processor behind nginx. The local Docker build
uses the SportsDataverse revision in `python/uv.lock`. To run the whole pytest
suite inside the runtime image, run the following from the repository root with
Bash, Python 3.11+ and Docker.

```sh
bash scripts/test-processor-image.sh
# On the newest sportsdataverse-py, as a deploy and the processor-image PR check do.
# A full 40-character commit SHA works too.
bash scripts/test-processor-image.sh main
```

The script builds once and runs the tests offline in that image. It never
publishes.

You can make sure the API is live by sending a HTTP GET to http://localhost:8080/healthcheck via Postman.

The authenticated `/espn/proxy` relay handles ESPN 403 responses from the
Cloudflare frontend. Its explicit HTTPS host allowlist includes
`sports.core.api.espn.com` for CFB and NFL team information; without that host,
team pages can return 404 even while the API healthcheck succeeds.

### Local checks

Run each block from the repository root. The [test workflow](.github/workflows/test.yml)
runs each check in its own step. On failure, open the job summary for the command,
runner platform, revision and a short list of files mentioned in the output.
The step log contains the full diagnostics.

#### Web

```sh
cd astro
npm ci
npm run verify
```

Verification stops at the first failure. Run any stage separately from `astro/`.

| Command | What it checks |
| --- | --- |
| `npm run lint` | [ESLint](astro/eslint.config.mjs) checks JS, TypeScript, Astro and Svelte for control flow, object and component errors. |
| `npm run check:deps` | [Knip](astro/knip.ts) checks for unresolved imports, undeclared packages and missing binaries. |
| `npm run check:cycles` | The [graph check](astro/scripts/module-graph.mjs) rejects cycles in static TypeScript value imports and lists the most imported modules. |
| `npm run check:types` | Astro checks source and test files. |
| `npm test` | Vitest runs the web suite. |
| `npm run build` | Astro builds the Cloudflare Worker. |

Before changing a shared module, run
`npm run deps:why -- src/layouts/GenericPage.astro` to list direct importers
under `src/`. This also reads Astro frontmatter, component script blocks, local Astro script sources and
literal dynamic imports. It follows relative paths and skips type-only imports.
Computed paths, glob discovery and framework routing can still load a file.

Run `npm run audit:unused` for the full Knip report. It exits nonzero on
findings and runs separately from verification. Check route discovery,
walkthroughs and external consumers before deleting a candidate. Keep the
exports in [metricRegistry.ts](astro/src/resources/metricRegistry.ts) in sync
with the SportsDataverse generator, both locked and newest. The [registry test](python/tests/test_metric_registry_sync.py)
checks the entire file, including types used only inside the module.
Wrangler supplies the Worker entry point. Register additional dynamic entry
points in `knip.ts`. Browser scripts load `playwright-core`
separately and depend on host tools such as `ffmpeg` and `pwsh`.

On native Windows, put Git Bash before the WSL launcher in the current
PowerShell session so the workflow tests use the right shell. For large type
checks, use the same Node heap allowance as CI.

```powershell
$env:Path = "C:\Program Files\Git\bin;$env:Path"
$env:NODE_OPTIONS = "--max-old-space-size=8192"
```

Component tests can use [renderLocals](astro/test/helpers/renderLocals.ts) for
Worker context and automatic failure reporting from `waitUntil`. See the
[review](docs/2026-12-16-maintainability.md#verification) for the baseline
and [design conventions](docs/design-conventions.md) for visual checks.

#### Processor

Run the [processor checks](python/scripts/verify.sh) on Linux or WSL.
Telemetry exercises `fcntl` and `/proc`. When sharing a checkout with Windows,
set `UV_PROJECT_ENVIRONMENT` to a Linux directory unique to the worktree
so each platform has its own environment.

```sh
cd python
bash scripts/verify.sh
```

The script installs the locked environment with `uv sync --locked`, checks
all Python files with `uv run --locked ruff check .` and
`uv run --locked ty check --error-on-warning .`, then runs
`PYTHON_HTTP_TOKEN=test uv run --locked pytest -q`. The test token applies
only to pytest. The processor image keeps pytest for the offline tests and
omits Ruff and ty. Both tools run against the full processor tree, including
tests and offline analysis scripts.

## **Deploy**

A merge to `main` deploys the API and the site.

The [deploy workflow](.github/workflows/deploy.yml) resolves the
requested revision or the current upstream main once, verifies the lock and
installed package, then publishes the tested image and pins Compose by digest.
The Worker keys processed games on a version per sport, a hash of the code in the
tested image that processes it ([processor_version.py](python/processor_version.py)).

A failing test stops the deploy before anything is published. When the cause is
the newest sportsdataverse-py, fix it there, or update this repository in a PR
when the new behavior is right. To deploy in the meantime, run the deploy
workflow by hand with `sportsdataverse_py_sha` set to the last good commit. Read
it from the last green deploy's `sdv-py-sha` artifact
(`gh run download <run-id> -n sdv-py-sha`), since GitHub masks parts of it in
the log. A newer push or dispatch replaces a manual run still waiting in the
queue, so check that yours started.

### Worker configuration

Edit bindings and settings in `astro/wrangler.jsonc`. The adapter reads them
through `astro/cloudflare.config.ts`. The parity test catches any new field
that needs a translation. Keep secret values in `.dev.vars` for local work.

From `astro/`, run `npm run build` before `npm run preview` or
checking the deploy package with the same config used in production.

```sh
npx wrangler deploy --config .cloudflare/output/v1/workers/default/bundle/wrangler.json --dry-run
```

The build generates this config beside the compiled Worker. Keep the explicit
`--config` in the deploy workflow. A plain `wrangler deploy` refuses projects
with Cloudflare Build Output, even when the implicit dry run succeeds.
Local evidence changes the preview manifest only. Rebuild to reset it.

## **Admin observability**

`/admin` (named accounts or the shared login at `/admin/login`, see *Admin accounts*
below; scripts use basic auth with `ADMIN_USER`/`ADMIN_PASS`; enforced in Astro middleware)
shows request latency, live-game processing health, ESPN upstream status, errors
(server + client), traffic, and system stats, with a per-page drill-down of
missing datasets (degraded vs failed renders). Telemetry flows: Astro middleware
and the client beacon POST events to python `/gop/ingest` (shared
`GOP_INGEST_KEY`); python batches everything into the `gop` schema on the
sdv-data Postgres (`GOP_PG_DSN` / `GOP_PG_DSN_RO`). All paths are fail-open —
if python or Postgres is down the site is unaffected. `TELEMETRY_ENABLED=0`
disables. Setup runbook: sdv-db `docs/gop-telemetry-runbook.md`. Local dev:
`astro/.env.example` + `scripts/seed_gop.py`. Visitor analytics: Plausible
Cloud (tag in `GenericPage.astro`).
`astro/wrangler.jsonc` sets `global_fetch_strictly_public`, so on Workers the
`http://python:7000` fallback is refused by the runtime — `PYTHON_HTTP_URL`
is a plaintext Worker variable set to the public API URL.

## **Admin accounts**

Each admin signs in at `/admin/login` as themself, so the Audit tab names who did
what. Accounts live in two Worker secrets (no account UI, nothing in the repo).

The owner manages both with one script (PowerShell 7, `pwsh`, on any OS; it needs a
`wrangler login` with Workers write on the Game on Paper account and opens one if missing):

```
pwsh astro/scripts/admin-accounts.ps1 -User <you> -Name "<Your Name>"        # first run
pwsh astro/scripts/admin-accounts.ps1 -AddReviewers jack:Jack,akshay:Akshay   # add people
pwsh astro/scripts/admin-accounts.ps1 -ResetPassword jack                     # or -Remove jack
```

It sets `ADMIN_SESSION_SECRET` if missing, checks the new list with the Worker's own parser
(so a list the site would reject never goes up), rebuilds `ADMIN_ACCOUNTS`, ends every
session of a removed or reset reviewer, checks the live login page switched to named
accounts, and signs each new reviewer in once (then out). You type only your own password.
Reviewers get generated passwords that are never printed: each lands in a ready-to-send
invite in `gop-admin-invites/` under your local app-data folder (never a synced one), which
opens when the run finishes; send it as a direct message, then delete the folder. A
`-Reviewers` line that would replace an existing reviewer's password asks first.
The secret can't be read back, so the script keeps your username and the reviewers' entries
(hashes only) under your app-data folder (`gop-admin/`), saved before each upload, and
rebuilds from them each run: run it from one machine, and if a run is interrupted, run it
again with no arguments. The reviewer list is saved last, and an invite goes live only once
it is, so a re-run never uploads a password whose invite was lost; if a run stopped before
that point, the re-run deletes its unsaved invite and says which command to repeat. Any invite
still in the folder is signed in and opened again on the next run, so delete the folder once
they are sent. On a machine without that folder it refuses to replace a live list
unless you pass `-Rebuild` and re-add everyone. `-Reviewers <file>` adds entries reviewers
made themselves (below), and `-DryRun` builds and validates the list and changes nothing.

**Accounts tab (preview, flag `admin-accounts`).** The owner can also manage
reviewers from `/admin` → *Accounts* (with the preview cookie while the flag is `preview`): add a
reviewer (a generated password, shown once as a ready-to-send invite), reset a password, remove
someone, set the address their flag-ready emails go to, or end anyone's sessions. Those reviewers live
in KV (`GOP_ADMIN` `admin:account:<user>`, hashes only), beside the secret, which keeps the owner and
wins on any name; a new or reset reviewer must choose their own password at `/admin/password` before
anything else in `/admin` opens, and can change it there later. An invite's temporary password works
for 14 days; after that sign-in says the invite expired and the owner presses *Reset password* for a
new one. Every change is an `admin-account` row in the Audit tab, and is also kept in KV for 400 days
(`admin:account-log:*`); *Account changes* on the tab lists the latest 50. A UI reviewer's
flag-ready emails go to the address set for them (`admin:account-email:<user>`); the secret's accounts keep theirs in
`FLAG_REVIEW_EMAILS`. Every admin, a UI reviewer included, can grant paid access: the Add form says
so (owner 2026-12-12; a per-account "can grant" box comes before a 4th person is added). Accounts in the secret
are changed with the script as before. Setting the flag to `off` ignores every KV account. When it is
promoted, the script becomes break-glass only: it is still how the owner is set up or recovered.

By hand, the two secrets are:

- `ADMIN_SESSION_SECRET`: 32+ random characters that sign admin sessions only.
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put ADMIN_SESSION_SECRET`
- `ADMIN_ACCOUNTS`: a JSON array, one entry per person, role `owner` (exactly one) or
  `reviewer`. Each person makes their own entry (it holds a salted PBKDF2 hash, never
  the password): `node scripts/admin-account.mjs <user> "<Name>" <owner|reviewer> --file ../../admin-accounts.json`
  (prompts for a password of 12+ characters), then
  `npx wrangler secret put ADMIN_ACCOUNTS < ../../admin-accounts.json` and delete the file.
  The file is written owner-only on macOS and Linux; Windows ignores that mode, so keep it
  in your own profile folder there.
  Run both from `astro/`.

Until both secrets are set and valid, the shared `ADMIN_USER`/`ADMIN_PASS` form and its
old cookies keep working (a bad value is logged by the Worker and shown on `/admin`); once they are, the form refuses the shared pair and old cookies stop verifying.
`ADMIN_USER`/`ADMIN_PASS` stay as the **service account**: HTTP basic auth on `/admin/**`
for scripts such as the purge workflow, audited as `svc:<ADMIN_USER>`. Preview cookies
and preview links are still signed with `ADMIN_PASS`.

Signing out ends every session of that person on every device (KV `GOP_ADMIN`,
`admin:sessver:<user>`). To remove someone, drop their entry from `ADMIN_ACCOUNTS`; to
end everyone's sessions, rotate `ADMIN_SESSION_SECRET`. Sign-in is throttled: 10 attempts
a minute per IP on the form (the `ADMIN_LOGIN_RATE` rate limiter) and, separately, 10 a minute per IP
for basic auth (`ADMIN_BASIC_RATE`, so the service account never spends the form's budget), and over a 15-minute window 10
failures per IP or 50 per username, after which the form (and basic auth, for that IP)
refuses until the window ends. A locked-out IP writes one *throttled* audit row per window
and account, not one per refused request. To lift a lock early, delete its `admin:fail:*` keys in the
`GOP_ADMIN` namespace (username buckets are keyed by a hash of the name).

## **NBA cap sheet data**

The `nba-team-cap-sheet` preview page (`/nba/team/<id>/cap`) reads `gop_team_cap.json` from the
`nba_cap_sheets` release of the private repo `sportsdataverse/nba-cap-data`, server-side, and keeps it
6 hours in memory (while a re-read fails, the last copy serves until it is 24 hours old). Optional secret:

- `NBA_CAP_DATA_TOKEN`: a fine-grained GitHub token, read-only (Contents: read) on that one repo. It is
  sent only to `api.github.com`, never logged or rendered; the raw file never reaches a browser. Unset
  or failing with no copy in memory, a signed-in admin sees a "cap data not configured/unavailable" notice on
  the page and everyone else gets the 404. The same goes for an `admin_only_fields` name the page cannot
  strip: it fails closed rather than show the field.
  - Production: `cd astro && npx wrangler secret put NBA_CAP_DATA_TOKEN`.
  - Local: add it to `astro/.dev.vars` and, in your working copy only, to `wrangler.jsonc`
    `secrets.required` (as for `DISCORD_INBOX_WEBHOOK_URL` below). Don't commit either.

The Python processor never reads it, so `docker-compose.yml` does not carry it.

## **Team feedback inbox**

With the `feedback-inbox` flag on, a signed-in admin (the `gop_admin`
cookie from `/admin/login`) sees a floating **Feedback** button on every page.
It opens a sheet (type, title, message, optional screenshot or photo) that
posts to `POST /admin/api/feedback`, which files a new post in the `#gop-inbox`
Discord forum with the type's tag and the page's context. Nobody else is ever
sent the button: an admin's render is never cached. Optional secret:

- `DISCORD_INBOX_WEBHOOK_URL`: the `#gop-inbox` forum's webhook URL (Discord:
  Server Settings > Integrations > Webhooks > New Webhook, channel `#gop-inbox`,
  Copy Webhook URL). Create it on the `#gop-inbox` **forum** channel, not a text
  channel (on a text channel posts still arrive, as plain messages without tags). It must be a `https://discord.com/api/webhooks/...` URL;
  anything else counts as unset. Unset, the endpoint answers 503 and the sheet
  says feedback isn't configured. Never commit it.
  - Production: `cd astro && npx wrangler secret put DISCORD_INBOX_WEBHOOK_URL`
    (paste the URL at the prompt), then redeploy or wait for the next deploy.
  - Local: add `DISCORD_INBOX_WEBHOOK_URL=https://discord.com/api/webhooks/<id>/<token>`
    to `astro/.dev.vars` (git-ignored). Because `wrangler.jsonc` declares
    `secrets.required`, a local run loads only the secrets named there, so also add
    `"DISCORD_INBOX_WEBHOOK_URL"` to that list **in your working copy only**. Don't
    commit it: newer wrangler versions refuse to deploy when a required secret is unset,
    and this one is optional.

## **The SportsDataverse**

Game on Paper is built on the SportsDataverse packages, which are free to use in your own work.

| Package | Sport / Scope |
| --- | --- |
| [**sportsdataverse-py**](https://py.sportsdataverse.org/) | SportsDataverse data for Python; it processes the games here |
| [**cfbfastR**](https://cfbfastR.sportsdataverse.org/) | College football data for R |
| [**sportsdataverse-R**](https://r.sportsdataverse.org/) | The R packages: hoopR, wehoop, cfbfastR, fastRhockey, baseballr and more |
| [**sportsdataverse.js**](https://js.sportsdataverse.org/) | SportsDataverse data for Node.js and TypeScript |

See the full ecosystem at [sportsdataverse.org](https://sportsdataverse.org/).

## **Follow the [SportsDataverse](https://x.com/SportsDataverse) on X and star this repo**

[![X Follow](https://img.shields.io/twitter/follow/SportsDataverse?color=blue&label=%40SportsDataverse&logo=x&style=for-the-badge)](https://x.com/SportsDataverse)
[![GitHub stars](https://img.shields.io/github/stars/saiemgilani/game-on-paper-app.svg?color=eee&logo=github&style=for-the-badge&label=Star%20game-on-paper-app&maxAge=2592000)](https://github.com/saiemgilani/game-on-paper-app)

Game on Paper is also on [Bluesky](https://bsky.app/profile/gameonpaper.com) and [X](https://x.com/gameonpaper).

## **Our Authors**

- [Akshay Easwaran](https://github.com/akeaswaran)
  <a href="https://github.com/akeaswaran" target="blank"><img src="https://img.shields.io/github/followers/akeaswaran?color=eee&logo=Github&style=for-the-badge" alt="@akeaswaran" /></a>
- [Saiem Gilani](https://x.com/saiemgilani)
  <a href="https://x.com/saiemgilani" target="blank"><img src="https://img.shields.io/twitter/follow/saiemgilani?color=blue&label=%40saiemgilani&logo=x&style=for-the-badge" alt="@saiemgilani" /></a>
  <a href="https://github.com/saiemgilani" target="blank"><img src="https://img.shields.io/github/followers/saiemgilani?color=eee&logo=Github&style=for-the-badge" alt="@saiemgilani" /></a>

See everyone who has contributed on the [contributors page](https://github.com/saiemgilani/game-on-paper-app/graphs/contributors).

## **Citations**

To cite [**Game on Paper**](https://gameonpaper.com) in publications, use:

BibTeX Citation

```bibtex
@misc{easwaran_gilani_game_on_paper,
  author = {Easwaran, Akshay and Gilani, Saiem},
  title = {Game on Paper},
  url = {https://gameonpaper.com}
}
```

## **License**

This repository does not include a license file. Please ask the authors before reusing the code. Team names and logos
belong to their owners, and data belongs to its sources.
