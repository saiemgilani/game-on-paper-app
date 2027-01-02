# game-on-paper-app — working notes

Astro 7 SSR on Cloudflare Workers (Svelte 5 islands) in `astro/`; a Flask
processor (`sportsdataverse` play-by-play) in `python/`. The site renders two
leagues: `cfb` (unprefixed, the default) and `nfl` (explicit pages under
`astro/src/pages/nfl/**`; see `astro/src/utils/league.ts`).

A third league, `nba` (`astro/src/pages/nba/**`, behind the `'nba'` flag), renders the Blazing the Nets shooting dashboards from the Data API's `nba_stats.shot_*` tables; its chart code is carried over from blazing-the-nets under `astro/src/nba/` (see `PROVENANCE.md` there). The same flag covers `/nba/scoreboard` and `/nba/game/<id>`: the game page reads the Data API (`nba.*` tables) first and falls through to the Flask processor's `GET /nba/<id>/process` (`python/nba_game.py`, which builds the payload from ESPN) when the game is not ingested or fails the sanity gate; the payload's `source` says which. The WNBA has the NBA's surface (`/wnba` is a teams index; `/wnba/{players,teams,team,scatter,leaders}` from the Data API's `wnba_stats.shot_*` tables; `/wnba/scoreboard`, `/wnba/game/<id>`, `GET /wnba/<id>/process`) from `BASKETBALL.wnba` (`astro/src/basketball/config.ts`) and `nba/data/wnbaTeams.ts`, behind the `wnba` preview flag; its courts, rank thresholds and team names are per season (`courtFor`, `rankMins`, `teams.inSeason`). Men's college basketball has the same surface (`/mbb` is the season's teams by conference; `/mbb/{players,teams,team,scatter,leaders}` from the Data API's `mbb.shot_*` tables, built by sdv-db from stats.ncaa.org shot charts, 2019–2026, regular season + postseason; `/mbb/scoreboard?date=&group=`, `/mbb/game/<id>`, `GET /mbb/<id>/process`) from `BASKETBALL.mbb` (`astro/src/basketball/config.ts`, incl. `shotFirstSeason`, `hidePie`, `leadersRead`), `basketball/dashboards.ts` and `nba/data/mbbTeams.ts` (ESPN-id keyed: player lists take `?team=<ESPN team id>`), behind the `mbb` preview flag. Women's college basketball has the same surface (`/wbb` is every member of the season — a conference row and at least one game — by conference (D38/D43/D47, plan #9's `withSeasonMembers`); `/wbb/{players,teams,team,scatter,leaders}` from the Data API's `wbb.shot_*` tables, built by sdv-db from stats.ncaa.org shot charts, 2019–2026, regular season + postseason; `/wbb/scoreboard?date=&group=top25|all|<conference id>`, `/wbb/game/<id>`, `GET /wbb/<id>/process`) from `BASKETBALL.wbb` (`astro/src/basketball/config.ts`, incl. `shotFirstSeason`, `hidePie`, `leadersRead`, `currentMembers`, `memberSeasons`; two regulation eras: halves before 2015-16, quarters from it), `basketball/dashboards.ts` and `nba/data/wbbTeams.ts` (ESPN's core D-I list, ESPN-id keyed: player lists take `?team=<ESPN team id>`), behind the `wbb` preview flag.

The NBA team cap sheet (`/nba/team/<id>/cap`, `'nba-team-cap-sheet'`, preview only, owner D5) renders one team from the private `gop_team_cap.json` (release `nba_cap_sheets`, `sportsdataverse/nba-cap-data`), read server-side with the `NBA_CAP_DATA_TOKEN` secret and kept 6 h in memory, the last copy serving until 24 h old while re-reads fail (`resources/nbaCap.ts`; the token goes to `api.github.com` only and the storage redirect is followed without it). Middleware 404s the path without the flag and reads the Plus entitlement there whether or not Plus launched; the route (`routes/nba/teamCap.ts`) is no-store, gives a viewer without Plus the Plus card and none of the file, and removes the file's `admin_only_fields` server-side for everyone but an admin outside `?admin_view=live` (`utils/nbaCap.ts` `ADMIN_FIELD_PATHS` maps each dotted name onto the shape; a name it cannot strip fails closed). No token or a failed read: a notice for an admin, the 404 for anyone else. Tests: `test/nbaCap.test.ts` on the synthetic `test/fixtures/nba-team-cap.json`; never commit real salary data.

## Local gates
- Astro needs Node >= 22.23.4 (`astro/package.json` engines): check `node -v` first. On an older Node, `astro check` /
  `astro build` / `astro dev` can't run locally and **CI covers the templates**. What still runs locally:
  `cd astro && npx vitest run` (the locked Vitest needs Node 22.12+ or 24) and `cd python && pytest`. Run both before a PR.
- A deploy installs the newest sportsdataverse-py, not `python/uv.lock`. CI's `pytest` job runs the lock; `processor-image`
  and the deploy itself run the same suite in the image on the newest. Red there with `pytest` green is usually upstream:
  README *API (backend) Development* says how to deploy on an earlier commit meanwhile.
- Vitest never reaches the network: `astro/test/helpers/networkGuard.ts` (a
  `setupFiles` entry) replaces the global `fetch` and fails the test, naming the URL,
  on any non-localhost read, even one the code under test catches. A partial
  `vi.mock` of `src/resources/sdv` that spreads the real module still reads
  `/v1/meta` and every function it doesn't override: stub `wrappedFetch` in
  `src/utils/telemetry` too (the `{"data":[]}` mock in `explicitRoutes.test.ts`).
- Never claim a rendered change works from the code alone. Exercise it: vitest
  for logic, and a **visual check** (below) for anything a person sees.

## Design adherence (read before any UI change)

**Match the existing site.** Never introduce a new font, colour, spacing scale,
table format, or component when one already exists — when unsure, copy the
closest existing page's pattern. Most of PRs #218–#256 were reworked by the
design owner (@akeaswaran) for breaking a convention already in the tree.

Before writing UI code: read **`docs/design-conventions.md`** and the
source-of-truth files it names (`public/assets/css/{gop-tokens,base,index,nav-header,dark-*}.css`,
`src/layouts/**`, `components/DarkModeLogos.astro`, `utils/{misc,constants,playShade}.ts`);
open the reference page it lists for your surface and build beside it; and check
`git log --author=akeaswaran -- astro/` for corrections newer than the doc.

Shared colors are `--gop-*` tokens (`gop-tokens.css`; its header says how to change one). `test/designLint.test.ts`
fails on most new color literals, fonts, inline margins or paddings and `xs` classes (chart code and team colors are
exempt from the color rule); before opening a UI PR, run the `gop-design-reviewer` agent on the diff for the rest.

**Everything that is not a fix to already-public behaviour ships behind a
preview flag.** New pages, features, sections, restyles, data surfaces: add a
`'preview'` entry in the owner module under `astro/src/features/flags/states/`.
Add the matching evidence under `astro/src/features/flags/evidence/`. Follow the
[registry guide](astro/src/features/flags/README.md). Use `isFeatureEnabled`
at the component branch or middleware for an entire namespace. Mint a link
from `/admin` via *Copy preview link* and include it in the PR. Akshay and
Saiem decide when to promote a flag in a separate reviewed change.
For public fixes, verify the public route with preview disabled.

Self-check before opening a PR: the checklists in `docs/design-conventions.md`
§10–11, plus the four-shot matrix and the PR evidence workflow below.

## Visual verification — REQUIRED for any UI change
Any change that touches a rendered page, an Astro/Svelte component, or CSS —
including "just a copy/colour tweak" — is not done until it has been seen in
**all four combinations**, because each is a different code path or layout:

|          | light | dark |
|----------|-------|------|
| desktop (1280×800) | ✓ | ✓ |
| mobile (390×844)   | ✓ | ✓ |

Dark mode is driven by `prefers-color-scheme` (see `public/assets/css/dark-*.css`),
so it must be **emulated**, not faked by resizing a window or toggling a class —
a real dark-mode viewer hits the media query. Mobile is a real narrow viewport,
not a scaled-down desktop. So: two viewports × two schemes, every time.

Capture the matrix with the committed helper (it emulates both axes and shoots
full-page at 2× density):

```bash
cd astro
# against the deployed site (or a local `npm run preview` on :4321):
BASE=https://gameonpaper.com npm run visual-check -- /nfl /nfl/year/2025/teams/tendencies
# writes astro/img/visual/<route>-<device>-<scheme>.png (4 per route)
```

`scripts/visual-check.mjs` uses `playwright-core` (install it once with
`npm i -g playwright-core` or `npm i -D playwright-core`; it downloads **no**
browser) driving your installed Google Chrome, or the chromium at
`$VISUAL_CHECK_EXECUTABLE`. It is deliberately not a repo dependency, so
`npm ci` stays lean, and it exits non-zero if a route fails to load so an error
page never passes as a valid shot. (Isolated root container that needs the
Chrome sandbox off: set `VISUAL_CHECK_NO_SANDBOX=1`.)

When a change is league-specific, shoot the `/nfl` route **and** its `cfb` twin —
the two share components, so a regression usually hits both. `img/visual/` is
git-ignored; don't commit the PNGs.

## PR evidence — REQUIRED on every PR, posted automatically
Every PR that touches `astro/` or `python/` carries three pieces of evidence. A
backend change counts: the processor's output is what the game page renders.
PRs confined to docs, CI, or repo config are exempt.

1. **The four preview screenshots** of the PR: desktop-light, desktop-dark,
   mobile-light, mobile-dark (the matrix above), as above-the-fold thumbnails
   linking to full pages.
2. **A Lighthouse comparison of the PR against its base**, on the same page(s).
3. **Walkthrough videos** of the change being used (below): a scroll-through of
   every evidence route, plus any scripted flow the PR names. Screenshots show
   what it looks like; the video shows what it does. Both are required — the
   video is not a substitute for the matrix and the matrix is not a fallback
   for the video.

**`.github/workflows/pr-evidence.yml` produces all three on every push** to a
same-repo PR and keeps them in one PR comment. It compares GitHub's PR merge
commit against the base tip it merged onto, so only this PR's changes differ even
after `main` moves. Choose pages with an `Evidence routes: /a /b` line in the PR
description (up to 4; a query string of letters, digits and `_.=&-` is kept, e.g.
`/players/4837248?season=2025`, and so is a `#fragment` of letters, digits and `_-` that
the browser steps navigate to, e.g. `#lineups`; any other token, or a fifth route, fails
the job instead of being dropped); the default is a final game with full play-by-play (`/game/401856682`),
the heaviest page. Plain lists split on spaces and commas. Use a JSON array on
that same line to preserve commas inside a query, for example
`Evidence routes: ["/nba/players/compare?ids=1629008,1641730&season=2026","/nba/standings"]`.
The four-route limit and path validation apply to both formats. Fork PRs get no secrets, so their evidence (screenshots and the
walkthrough) is produced locally and pasted into the template. When the workflow fails, fix the cause or explain
in the PR; never paste numbers the workflow didn't measure.

**Walkthrough video:** `lighthouse-compare.mjs --walkthrough` runs
`astro/scripts/walkthrough.mjs` against the head preview it is already serving
(desktop + mobile, light), the workflow publishes the mp4s beside the screenshots
on `pr-previews` and links them in the comment (each link downloads the clip —
`raw.githubusercontent` serves octet-stream; GitHub does not inline third-party video). A `Walkthrough steps:
scripts/walkthroughs/a.mjs` line in the PR description (max 4, committed files)
records those flows too. A steps module is plain Playwright (`export default
async (page, base) => { … }`), one flow per file, under ~60 s, kept in the repo
so the next PR to that flow re-records the same thing. A copy/colour-only change
needs only the route scroll-through the workflow already records; a change that
adds or alters an interaction (panel, filter, toggle, nav, flagged page) commits a
steps module and names it. A `python/`-only change records the game page it
affects. Locally: `cd astro && BASE=http://localhost:4321 npm run walkthrough --
/game/401856682` or `-- --steps scripts/walkthroughs/<flow>.mjs` writes
`astro/img/walkthrough/*.webm` (+ `*.mp4` with `ffmpeg` on PATH; git-ignored; recording
needs Playwright's own ffmpeg once, `playwright-core install ffmpeg`) —
against a production `astro build` + `npm run preview`, never `astro dev`;
`WALKTHROUGH_SCHEMES=light,dark` when the change is theme-sensitive. A clip you
record by hand (fork PR) is dragged into the PR description under
**Walkthrough** — mp4 or webm, GitHub accepts both.

Run the same thing locally with `astro/scripts/lighthouse-compare.mjs`. Its
header documents the flags, including `LH_ASTRO_PREFIX` for hosts whose glibc
is too old for workerd:

```bash
cd astro
node scripts/lighthouse-compare.mjs --base origin/main --head HEAD --shots \
  --python-url http://127.0.0.1:5177 \
  --backend-cmd 'uv run gunicorn app:app -c gunicorn.conf.py -b 127.0.0.1:5177' /game/401856682
node scripts/pr-evidence-comment.mjs --out img/lighthouse/<base>-<head>   # the comment, as markdown
```

Why the method is what it is (the script enforces all of it):
- **Builds:** production `astro build` of both trees, never `astro dev`, with every
  `preview` flag forced on in **both**. This keeps gated sections comparable.
  A `preview` flag normally renders only for a viewer holding the signed preview
  cookie. Nothing a headless Lighthouse run can present, so the script instead
  rewrites `'preview'` → `'on'` in the flag owner files inside its throwaway
  worktrees (never in your checkout). `--flags a,b` limits which flags it rewrites.
- **Frontend-only by default:** uncached local page generation (15–20 s on a game
  page) swamps frontend differences, so each tree's rendered HTML is served with its
  own built client assets from a gzip server. `astro preview` doesn't compress, so
  this is also the only place HTML/JS sizes match production. `--mode both` adds
  end-to-end runs.
- **Run ranges and floors:** Performance varies by 10+ points between identical
  builds, and a game page's CLS swings 0.56–1.13 with hydration timing. Every metric
  keeps its min–max range. A delta is flagged only when the gap between the base and
  PR ranges clears an absolute floor **and** the median moved by a relative floor
  (`astro/scripts/lighthouse-verdicts.mjs`). Performance is the exception: it is
  already a 0–100 score, so it needs only the range gap (3 points), with no relative floor. Merely non-overlapping ranges produced
  false flags on identical HTML (TBT in #247, CLS by 0.006 in #250). When base and PR
  serve identical HTML (ignoring Astro's random island `uid`s) and identical built
  client files for a page, frontend results say so instead of listing deltas. A live
  game gets a warning, since base and PR capture different plays. Base and PR runs
  alternate.
- **Findings:** non-overlapping regressions are listed with a likely cause (the
  largest layout-shift element for CLS), along with audits that newly fail.
- **New routes:** a route the base tree answers 404 to (the PR adds the page) is
  captured, shot and measured on head only; its table carries absolute PR numbers
  with no deltas, and the comment marks it as new.

**Hosting images:** the GitHub API cannot upload images, so screenshots go on the
orphan branch `pr-previews` (`pr<N>/<head-sha7>/…`) and are embedded via
`raw.githubusercontent.com/<owner>/<repo>/<commit-sha>/…`, pinned to the commit
so later pushes can't change an old comment. No workflow triggers on that branch.

## Opening a section before Plus is on sale
A flag in `BBALL_PLUS_FLAGS` that is `'on'` stays hidden from visitors until `'gop-plus'` launches (`isPlusWithheld` in
`features/flags/resolve.ts`): no page, link, tab, search entry or "(Plus)" text, only the 404 a preview gets. So the free basketball
sections can open first, and a Plus feature never goes out free. A preview or admin viewer still sees them, and an admin's
`?flags=` wins. Give a new Plus page its path in `utils/plus.ts`, and hide a Plus part of a free page with `isPlusWithheld`, not
by its flag's state. The college depth ladder has its own flag, `bball-depth-ladder-college`.

Football's Plus parts work the other way: a page that is already public (`/portal`) stays whole for everybody until `'gop-plus'` launches, and only then
holds its Plus part back. `playerSectionLocked(locals)` is the one test. Take the locked part out in the page's prepare step, so it never reaches the HTML or an
island's props, ignore the address's filters and sorts for that reader, and show `components/plus/PlusTeaser.astro` in its place. A new one needs its path in
`CFB_BOARD_PLUS_FLAGS` or `FOOTBALL_PLUS_PAGES`, its name in `FOOTBALL_PLUS_PARTS` (one line per group on the pricing card; `test/plusCard.test.ts` fails
when a locked page has no name there, or a name no page), and a test of what the free reader gets (`test/helpers/plusLock.ts`).

**`visitor-check.yml`** runs on a pull request that turns flags on, drafts included. The other two evidence jobs force every preview flag on,
so they never show the public page; this one serves the build as it ships, opens every page the opened flags' evidence entries
name on a phone and a desktop, and fails on a missing section, an error, a section still in preview, words about Plus before it is
on sale, or a dead link. Pictures are in the run's artifact. A switch that is only ever `'off'` or `'on'` has no evidence
entry: name the pages it runs on in `SWITCH_PAGES` (`scripts/lib/visitor-check.mjs`). Tests that need the basketball flags in preview import
`test/helpers/basketballPreview.ts` first.

## Feature flags and admin tools

Flags live in `astro/src/features/flags/states/` and the rules for them are
`docs/design-conventions.md` §9: anything that is not a fix to already-public
behaviour ships `'preview'`, and promotion to `'on'` is its own reviewed
one-line commit.

Every `'preview'` flag has an entry in `astro/src/features/flags/evidence/`
(`test/flagEvidence.test.ts` enforces it). The `flag-evidence` workflow turns
each entry into an evidence card nightly (Data API support, the flagged root
on production's `/preview` surface at 390 and 1280 px, phone CLS/LCP, tests,
screenshots, PRs) and publishes them to `pr-previews` under `flag-evidence/`.
The zone is on Cloudflare Pro, and Super Bot Fight Mode challenges GitHub runners.
The job sends the `CF_EVIDENCE_BYPASS` secret (set since 2026-12-05) as the
host-only cookie `gop_evidence`, and the first WAF custom rule, *GOP flag-evidence CI*,
skips Super Bot Fight Mode, the other custom rules, browser integrity, security
level and the rate-limit and managed-rules phases for a request carrying it. It falls back to a production build of the same
commit on the runner when production still challenges a page load, or every
Lighthouse run of a path, after retries, and the
cards' `fallback_reason` says why. With the secret unset the job never tries
production and measures that local build. Another rule, *GOP Worker subrequests to the API*,
skips the same checks for `api.gameonpaper.com` requests whose `cf.worker.upstream_zone`
is `gameonpaper.com` or whose `X-GOP-Origin` header is the `GOP_ORIGIN_KEY` value: without it Super Bot
Fight Mode challenges the Worker's own calls to the Python API (`/gop/ingest`, `/<league>/<id>/process`,
`/espn/proxy`). The header part (2027-01-02) is for calls no visitor started, such as a queue job's: they arrive
without that zone field. So a new Worker call to the API must go through `apiHeaders`, and a
rotated `GOP_ORIGIN_KEY` goes into this rule too (`docs/secrets.md`). To rotate the evidence secret, change the
first rule's expression and the repo secret together (ClaudeCowork
`notes/2026-12-05-cloudflare-ci-skip-rule.md`). Each card's `method` says which
(`production-preview` or `local-build`); a local card grades CLS but not LCP,
and has its own digest. Its KV and R2 start empty, apart from synthetic fixtures (`scripts/lib/local-store-fixtures.mjs`,
written by `scripts/seed-local-stores.mjs` before the preview serves; a failed seed leaves them empty and the
run unseeded): a page reading only seeded sources (`SEEDED_SOURCES`) is graded, its E2 reason saying it ran
against fixtures, and one reading any other KV or R2 source is left not measured.
The daily run and the run after a deploy split Lighthouse over four runners, once production serves the commit; one
runner reaches its deadline with about half the cards unmeasured.
A deploy that changes registry TypeScript files or the compatibility modules starts a full run (it
waits for a running one, never cancels it); for one flag's card sooner, run it
by hand with a flag list (`workflow_dispatch`).
Locally: `node astro/scripts/flag-evidence.mjs --out <dir> --flags a,b
--base http://localhost:4321` against `npm run preview`, with `ADMIN_PASS`
set to the preview build's own.

**Ready-to-proof emails** (ACC-2026-0143): at :25 past each hour the Worker's cron
(`resources/flagReadyNotify.ts`, logic in `utils/flagReadyNotify.ts`) reads the published
`flag-evidence/index.json` and mails each named reviewer about every flag whose card is `passing`, whose
flag is still `'preview'` in the deployed `FLAGS` and that has no current vote. A vote under
`flagvote:<flag>:` in `GOP_ADMIN` counts when it is approve, abstain or block, is at most 14 days old by its `ts` (a vote with no readable `ts` does not count), and
names the index's `verdict_digest` as its `card_digest` (or, lacking one, `digest`). The Flags tab stores
that `card_digest` on every vote, because its own digest adds the gates' and notes' real state. A block is
the exception (spec §3, owner 2026-12-05): it stands until its author withdraws or replaces it or the owner overrides it, whatever its age or
evidence, and while it stands the flag gets no email; an owner override (`flagoverride:<flag>:<user>`) names
the block it lifts by `block_id` (`block_ts` for an older block). The email holds:
- what the flag does: whole sentences, up to 400 characters, of the first paragraph of its comment in
  its owner file, which the evidence job copies onto each card and index entry;
- up to 4 of its routes on the uncached `/preview/<path>` surface, never `?admin_view=preview`, which only an
  admin session reads (anyone else is keyed without it and gets the cached public page); a Pro route also says it needs an entitlement;
- the preview screenshots, the card and the vote link.

It waits until the card at `<flag>/evidence.json` carries the index's digest and says `passing` (the digest leaves out
the screenshots, so a card republished incomplete can keep it). Throttle:
- One email per reviewer per digest, in `flagnotify:<flag>:<account>` = [the last 8 digests mailed], written
  only after Resend accepts the email. One key per reviewer, since KV takes one write a second to a key.
- Before its first attempt the email is kept as `flagnotify-pending:<flag>:<account>:<digest>` = `{digest, at,
  reply, subject, text}` (no address; a week's TTL, never deleted; one per digest, so a newer digest never replaces it).
  `reply` is the email's reply line: a kept email whose line no longer matches (the owner's address removed, the
  Flags tab live) is written again, so its text never asks for a reply the envelope can't take.
  Until the record says mailed, every retry resends that subject and text, under an `Idempotency-Key` of the flag,
  account, digest and a hash of recipient, reply-to, subject and text. Resend sends a repeated key and body once in
  24 hours, so a send that failed, timed out, or went out before its run stopped is delivered once if it is retried
  within the day. The kept email has no age limit, so a later night's evidence time never reaches a retry. The
  bound: a retry more than 24 hours after an attempt whose outcome was unknown (a timeout after Resend accepted it,
  a run cut short, a record write that failed) can deliver a second copy. That needs the flag to leave the due list
  for a day (a failing night, a digest flip, a vote later withdrawn, a block that stood for days and was then
  lifted) or KV writes to fail that long. A changed address (the reviewer's, or the owner's reply-to while
  `VOTE_PAGE_LIVE` is off) or reply policy (the owner's address removed, `VOTE_PAGE_LIVE`
  turned on) between that attempt and its retry can do the same within the day: either gives the retry a new key.
- A changed address gets a new key, so the email goes to the new address. Any other non-2xx answer, Resend's 409
  for a reused key included, is a failure: Resend's docs don't say a failed request leaves no key, so a 409 can't
  prove the email went out. That email is retried until its key expires.
- At most 2 emails a run, at most 48 a day, because Resend's free 100 a day also carries Pro sign-ins. A reviewer
  whose send failed is skipped for just under 3 hours (`flagnotify-down:<account>` = the run's scheduled time,
  kept a week). A reviewer with a failure on record (past its backoff) is left out of the flag loop, so working
  addresses get the run's sends first, however many fail. Then the failing ones get one retry between them: the
  longest-ago failure, on the first flag it is due, and its other due flags once a send works. A failure moves it to
  the back, so failing reviewers take turns whichever flags they are due on. A send that works clears the record. The run's result counts the reviewers it skipped (`backedOff`).
- The records are per account name: renaming an account in `ADMIN_ACCOUNTS` and `FLAG_REVIEW_EMAILS` makes it a new
  reviewer, mailed about every ready flag newer than the baseline. A vote's `ts` is epoch milliseconds or an ISO
  time: anything else (epoch seconds included) reads as stale or unknown, and the flag is mailed again.
- No backlog (owner, 2026-12-04): the first run with reviewers writes `flagnotify-baseline` =
  `{at, index_at, flags: {<flag>: digest}}` for every preview flag on the index, passing or not, and sends nothing.
  A flag is mailed only for a digest other than its baseline one. A reviewer added later is mailed only for evidence
  newer than the baseline. The key is written only while it is missing, never from an index with no preview flags.
  An unreadable value (a stored `null` or text that is not JSON included) is never overwritten: the run sends
  nothing and says so. Deleting the key re-baselines on the
  next run. The digest includes the card's `method`, so if the job switches between `local-build` and
  `production-preview` cards, every flag counts as new evidence once.

Recipients are `ADMIN_ACCOUNTS` names with an address in the `FLAG_REVIEW_EMAILS` secret, a JSON object of
account name to address, plus the Accounts tab's reviewers (`admin:account:<user>` in `GOP_ADMIN`, flag
`admin-accounts` not `off`) at the address the owner set for them (`admin:account-email:<user>`, `withUiReviewers`). A
UI account is skipped while its name is in the secret (shadowed) or until it has chosen its password (after an add or
a reset); any name whose
address is already a recipient is skipped, so each address gets one email; a UI list that fails leaves the secret's reviewers mailed. Moving a reviewer from the secret to the tab
keeps their name, so their `flagnotify:*` records and votes carry over; for the same reason a removed name is not
reused for another person. A malformed `FLAG_REVIEW_EMAILS` stops the whole run, the tab's reviewers included. No address lives in code. With neither
source set, nothing is sent. A misconfigured
value is logged by name, never by address. It sends through `sendEmail` (Resend, `RESEND_API_KEY`). The
Flags tab takes votes (`VOTE_PAGE_LIVE`, on since 2026-12-05), so the email links to it and asks for no reply;
set it false only if the tab is taken down, and the email asks for the verdict by reply to the owner again.

Rollout:
1. Dispatch `flag-evidence` (so the cards carry summaries), and let it finish.
2. Set the secret with the owner's address alone. The next :25 run records the baseline and sends nothing.
3. Add the reviewers.

After the deploy that turns on a league's flag (or any flag that changes the
Header) has fully rolled out, run the `purge-game-cache` workflow with
`tags=league-flip` (a request the old version serves after the purge would cache
the old Header again). It is idempotent: if a page still shows the old Header,
one an old render finished writing after the purge, run it once more. Every
cached page keeps the Header it was rendered with until it expires (a final
game page caches for a year), so without the purge the new league is missing
from the league switch on most pages. The preset purges every cached HTML page
(the middleware tags each one `html`) and the sitemaps.

Demoting a game-page flag that changes what a cached final page loads needs the
same kind of purge, since a final game page keeps its markup for a year. After
the demoting deploy has fully rolled out, run `purge-game-cache` with
`tags=game-completed` (every final game page and its cached `spans.json`; run it
again if a page still shows the old markup):
- `'lean-game-html'` (on since 2026-12-23; or removing `/game/<id>/spans.json`): a cached final's span
  picks load `spans.json`, which answers 404 with the flag off, so without the
  purge they fall back to the Game box. `spans.json` is cached as its page is and
  bound to the spans its page read (generation, source and a digest;
  `astro/src/routes/gameSpans.ts`): any other read is a 409 and the pick falls
  back to the Game box. A `python/CACHE_GENERATION` bump and a
  `packs-backfill --stale` pass need the same purge, and it is automatic: deploy.yml
  runs `purge-game-cache` with `tags=game-completed` once a deploy that changed the
  generation is out, and packs-backfill.yml once a `--stale` pass that built a copy
  stops. A deploy purge that did not succeed is retried by the next deploy; a
  backfill one that failed or was skipped (a dropped session, 255) is not: run it
  by hand then. A change to how the Worker shapes the box scores (`shapeProcessedGame`
  in `resources/python.ts`, `withoutUsageSections`) moves the digest too, so it needs
  the purge by hand: `test/leanGameHtml.test.ts` pins the digest and fails on one.
- `'static-wp-line'` (on since 2026-12-23): a promotion or demotion reaches cached
  finals only through the purge. Until then a cached page keeps the head it was
  rendered with; the chart reads `staticHead` from that page's own props, so either
  version still works.
- `'lean-game-css'` (on since 2026-12-12): a promotion or demotion reaches cached
  finals only through the purge; until then they keep the links they were rendered
  with, which still style them while the four sheets and
  `public/assets/css/game-lean.css` stay. Removing the sheet, or regenerating it with
  `node scripts/lean-css.mjs --prune` (the generator only adds rules otherwise),
  needs the purge once that deploy is out: an old sheet's hash is answered with
  the current sheet (`astro/src/utils/assetUrl.ts`).

`'lean-site-css'` (on since 2026-12-26; `'off'` or `'on'` only): `GenericPage` and the pregame page link `site-lean.css` in place of
bootstrap.min, base, nav-header and dark-game, and the scoreboards link `schedule-lean.css` in place of bootstrap.min,
index and dark-index. `node scripts/lean-css.mjs` writes both with `game-lean.css` (the deploy runs it too), add-only for
the same reason, and `test/leanSiteCss.test.ts` fails on a stale one: rerun it after a CSS edit or a new class anywhere
in `src/`. A page cached before a flip keeps the links it was rendered with, and both versions style it, so a flip needs
no purge. `--prune` prunes these two as well: once the flag has been on, it needs every page purged (`tags=league-flip`),
also after the flag is turned off again, since pages cached while it was on still link the two sheets.

**Admin tools are a different thing and are never promoted.** They render only
for a request the middleware authenticated with the `gop_admin` session cookie
(`astro/src/utils/adminSession.ts`), which is distinct from the `gop_preview`
cookie: a preview viewer is not an admin. For every other viewer the parameters
below are never read, so the page and the API request are byte-for-byte what
they are today, and `keyedRequest` (`astro/src/utils/cacheKey.ts`) drops
`?admin_view=`, `?flags=` and `?source=` from the Workers cache key of a
request without the admin cookie, so a shared admin link is the public page's
cached copy. An admin's render is forced
uncacheable by `withPreviewCacheGuard`, for the same reason a preview render
is: a cached copy would be served to the wrong viewer.

The four that exist, all on the game page (the first three in
`astro/src/utils/adminView.ts`), composable in any combination:

| Control | Parameter | What it does |
|---|---|---|
| View | `?admin_view=live\|preview` | The base flag state for this request only. Named `?view=` until 2026-12-11, which the page tabs also use (bracketology, the playoff pictures, the NBA Cup); the old `?view=live\|preview` is still read when `?admin_view=` is absent, since no tab is named `live` or `preview`. The navigating selects (`SELECT_NAV`, every `onchange` select except the game page's own admin tools), the link helpers (`carryAdminParams`) and the forms that list them as hidden fields (`adminParams`) carry `?admin_view=` / `?flags=` along; other GET forms and the Svelte dropdowns do not yet. `live` renders what an anonymous visitor gets (every `'preview'` entry off) even while the admin holds a preview cookie; `preview` renders them all on. It lands on `locals.preview`, so every `isFeatureEnabled` call follows it: including the pregame sections in `PreGamePage.astro` and middleware namespace gates. A signed-in admin reads Plus-gated boards and the basketball Plus sections whole, as a Plus viewer does (`locals.adminPlus`, `features.ts` `hasPlusView`); `live` drops that, so `?admin_view=live&flags=gop-plus:on,plus-teasers:on` shows a Plus board's teaser (unless the admin also holds a real Plus sign-in, which still reads Plus). `/plus/**` still needs a real entitlement. |
| Flags | `?flags=game-colours:off,coaches:on` | `locals.flagOverrides` overrides the base for active flags. Retired switches in old links have no effect. Anything that is not exactly `name:on` or `name:off` is dropped |
| Source | `?source=<name>` | Which feed the API processed the game from. Needs an admin session **and** the `'source-switch'` flag; the list is the sportsdataverse-py contract's registry, read from `GET /{league}/{id}/sources` |
| Pin | *Pin <source>* / *Unpin* beside the source select | A durable per-game source override: kept in KV (`source-override:<league>:<id>` in `ESPN_API_CACHE`, no expiry) until removed here or from `/admin` → Games → *Source overrides*. Every viewer's game page, share card and player-log QA badge for that game then process from it, wherever `'source-switch'` is on; an admin's explicit `?source=` still wins. Set/remove go through `POST /admin/api/source-override`, validated against the game's registry, purge the page and card, and land in `admin_audit` as `source-override` (`utils/sourceOverride.ts`). Kept share cards are keyed per source. **When `'source-switch'` is promoted**, purge every pinned game (`/admin` → Purge, ids from the overrides table): pages cached while the flag was off never read the pin. Once promoted, purge a pinned game again a minute after changing its pin, since KV takes up to 60 s to reach every colo and a colo still reading the old value can re-cache the page |

One interaction to know: on the uncacheable `/preview/<path>` surface the
middleware sets `locals.preview = true` before the admin block runs, so
`?admin_view=live` still wins and the page renders public: every flag still at
`'preview'` is off, middleware namespace gates included. A namespace whose flag is
still `'preview'` answers the site's 404 there, which is exactly what an anonymous
visitor gets; one that is `'on'` renders its public page. Drop `?admin_view=live` (or
use `preview`) to get the preview surface back.

The controls render from `astro/src/components/game/AdminGameTools.astro`,
mounted in `GameHeader.astro` — the one file both game-page twins import, so
they are written once and an admin can flip between the twins from either side.

The basketball game pages (nba/wnba/mbb/wbb) have the Source control only, under
the same flag and admin session: `routes/basketball/game.ts` reads `?source=`,
skips the Data API for that render (the warehouse is ESPN's play-by-play) and
hands `components/nba/game/NbaAdminSourceTools.astro` the registry (its select adds a
`default` option that clears `?source=`, the public render) plus, for a non-ESPN
source, the ESPN processor payload; a source request is held a minute at most; `compareBasketballSources`
(`utils/sourceCompare.ts`) sets them side by side on score, team box, four-factor
rates and play count.

**Feedback inbox** (`'feedback-inbox'`, on, admins and paying subscribers on top of the flag): a
floating *Feedback* button (`components/FeedbackButton.astro`, mounted in
`Footer.astro`, which every page shell renders) opens a native `<dialog>` sheet whose
report goes to `POST /admin/api/feedback` (behind the `/admin` gate, and it re-checks
`locals.adminAuthed` and the flag). The endpoint files a new post in the `#gop-inbox`
Discord forum through the webhook in the `DISCORD_INBOX_WEBHOOK_URL` secret (setup:
README *Team feedback inbox*; the webhook must be created on the `#gop-inbox` FORUM
channel; unset = 503): `thread_name` = title, `applied_tags` =
the type's tag (`utils/feedback.ts` `FEEDBACK_TAGS`), `allowed_mentions: {parse: []}`,
the image as `files[0]`. Rules that keep it safe, pinned by `test/feedback*.test.ts`:
the secret is read server-side only (the page gets a configured yes/no), never logged
(plain `fetch`, not `wrappedFetch`/`timedFetch`, which log or record the URL) and is
the only URL fetched, and only when it is an `https://discord.com/api/webhooks/...`
URL; the button and its inline script exist only in an admin's render, which
`withPreviewCacheGuard` keeps out of Workers Caching. The admin session has no
per-person identity, so the sender picks a name from `FEEDBACK_SENDERS`; the rate
limit (10 per sender per 10 min) is a KV counter in `ESPN_API_CACHE`. A clean URL an
admin reaches through a cache HIT shows no button; `/preview/<path>` and `/admin` always do.
A paying subscriber (ACC-2026-0182) gets the same sheet without the name picker on a render made for their live
entitlement (`locals.plus`/`locals.pro`: `/plus/**`, `/pro/**`, `/account`, a game page's Plus or Pro sections; all
no-store via `isPerViewerRender`), only while `'gop-plus'` or `'pro'` is live for them and the inbox webhook is a valid
Discord URL (else no button, rather than one that can't send), posting to `POST /account/feedback`, which reads the sign-in cookie and a live
entitlement of any tier (401 otherwise) and sends their own address as the sender (the tracker files it as
"Customer"). Both routes share `resources/feedbackPost.ts`. Billing alerts (`resources/billing.ts` `alertDiscord`) go
to the private ops webhook `DISCORD_BILLING_WEBHOOK_URL` (ACC-2026-0176) and never to the inbox: unset or not a Discord
webhook URL, nothing is posted (logged).
The secret is deliberately **not** in `wrangler.jsonc` `secrets.required`, because the feature is
optional and a deploy must never wait on it. Keep `observability.traces` off: traces record
subrequest URLs, and the webhook URL carries its token.

**Admin changelog and the `Feedback:` line.** `/admin/changelog` lists every PR merged since
2026-11-01: summary (the body's Summary or What paragraph), the flags it touched (quoted on a
changed line under `astro/src`, or a `FLAGS` entry it changed) and the site feedback it answers.
`astro/scripts/admin-changelog.mjs` builds it in the deploy workflow, before the build, into the
gitignored `astro/src/data/admin-changelog.json` (no GitHub call at request time; a build without it
shows a "not generated" note): PR bodies from one GraphQL listing, flags from each PR's merge commit in
the checkout's own git history (deepened past the window), never a REST call per PR, which would spend
GITHUB_TOKEN's 1,000/hour repo budget. Only PRs whose merge commit the deploy contains are listed. **A PR that answers site feedback names it in its body:**
`Feedback: <#gop-inbox Discord thread id or URL>, ACC-YYYY-NNNN` (ACC ids and thread URLs
elsewhere in the body count too). Links go to the admin Feedback tab once `/admin` has one
(`data-t="feedback"`), else the Discord thread. The Header's **Admin** link renders only when
`locals.adminAuthed === true`, so it never reaches a cached page (`test/adminNavLink.render.test.ts`).

**Feedback tracker** (the `/admin` *Feedback* tab, an admin tool with no flag): what each
`#gop-inbox` report became. Entries live in the `GOP_ADMIN` KV namespace as `feedback:<thread id>`
(flag-approval votes will share it under `vote:`). An unbound namespace makes the API answer 503, and
reports are still sent. A sent report creates its entry (`recordReport`, fail-open). The tab edits through
`POST /admin/api/feedback-tracker` `op:'edit'`, which names the `rev` it was made on (a stale one gets
a 409). The hourly inbox sweep calls `op:'upsert'` (ClaudeCowork `tools/gop_feedback_sync.py`, basic
auth, signed `inbox sync`). It is idempotent, and it moves a status (or adds links) only with a later
`status_at` and only until someone changes the entry's status or links in the panel (`panel_at`). After
that the panel owns them, so the sync never undoes an edit. Each change is copied to the Data API
(`PUT /v1/admin/gop-feedback`, sdv-db) when the optional `SDV_ADMIN_TOKEN` secret is set. A failed copy leaves a `feedback:pending:<id>`
marker (holding its rev) that the next write retries, 50 at a time, and *Resync* sends everything again.
A copy clears a marker only up to the rev it sent. Logic and tests:
`utils/feedbackTracker.ts`, `utils/adminFeedback.ts`, `test/feedbackTracker.test.ts`.

**Flags tab** (`/admin/flags`, `/admin/flags/<flag>`; an admin tool with no flag; spec ACC-2026-0134 §3-§5):
each `'preview'` flag's evidence card (the published `flag-evidence` index and cards, 5-minute cache), joined
with what people add in `GOP_ADMIN`: gate clearances (E8, `flaggate:<flag>:<gate>`), the caveat and backfill
note (E9, `flagnote:<flag>` plus a `flagnote:<flag>:<rev>` copy per revision, with an optional known-lag
caveat), votes (`flagvote:<flag>:<user>`, one per account) and owner overrides (`flagoverride:<flag>:<user>`).
Every write also goes to the append-only `flagvote-log:<flag>:<id>` (newest first) and to `auditAdmin` under the
account's name. Writes go through `POST /admin/api/flag-vote` from a named owner or reviewer account only (30 per
account per 10 minutes). The service account and the shared login can read the tab but not write.
- **Votes** are approve (with a spot-check line), abstain or block (with a reason), or withdraw. A vote stores the
  tab's `digest` (the card's `verdict_digest` plus the note's content and each cleared gate's time, note and link) and the card's
  `card_digest`, which the ready-to-proof emails read.
- **Staleness:** a vote is stale when the digest moves or it is 14 days old. While the card is `incomplete`,
  its votes are held, not stale (14 days still stales them). Staleness dismisses approvals only: a block stands until
  its author withdraws or replaces it, or the owner overrides it; an override lifts that one block for good. A note or
  gate save that changes nothing is not a revision.
- **Approval:** the checks pass, the owner (the `ADMIN_ACCOUNTS` owner) approves, and no other person's block
  stands unless the owner overrode it in writing.
  - The checks are E1-E4 measured and passing (an E2 warn or an unknown status or state blocks), complete evidence,
    an E1 warn only with a known lag whose expected date has not passed, a card under 48 h, every gate cleared and
    every `before` backfill item done.
  - An approve is refused while they fail.
  - A `local-build` card grades CLS only: a CLS fail still blocks, but its LCP is recorded and not graded, so
    the page says LCP is not graded and the approver checks it on a phone (owner, 2026-12-05).
- **What approval does:** it only shows "ready to promote". The flip stays a reviewed PR that the owner merges.
- **The promotion button** (spec phase P6; the owner's, `POST /admin/api/flag-promote`, `utils/flagPromotion.ts`): the owner ticks
  approved flags and one PR opens for the batch, 20 at most. The Worker reads each flag's card, votes, gates and note again and
  refuses the whole batch if one is not approved now, is in an open promotion PR, or its evidence entry changed since it was
  measured; and it takes one request in 5 minutes. A card from an earlier build is good for its 48 hours, and the PR says so. It writes
  the PR's text (the evidence, every vote with its name and reason, what is left to do) and starts `flag-promote.yml`, which edits
  the registry with `astro/scripts/promote-flags.mjs` (the state line to `'on'`, the evidence entry out), runs the registry tests,
  pushes `chore/promote-*` and opens the PR. It never merges.
  - Setup, both the owner's: the `GH_DISPATCH_TOKEN` secret (`docs/secrets.md`; unset, the button is off and the tab says so), and
    *Settings > Actions > General > Allow GitHub Actions to create and approve pull requests* (without it the run pushes the branch,
    ends red and links the compare page).
  - The PR's tests and evidence start when someone presses *Approve workflows to run* in its merge box. The token can't
    write code (`main` has no branch protection), but it can start any workflow, `deploy.yml` included: treat it as a deploy credential.
  - The repository is public, so the PR publishes the votes, overrides, gate notes, caveat and backfill items it quotes.
Logic and tests: `utils/flagVotes.ts`, `test/flagVotes.test.ts`, `test/flagPromotion.test.ts`.

**Customers tab** (the `/admin` *Customers* tab, an admin tool with no flag; the owner only, `utils/adminAuth.ts`
`isAdminOwner`: a named owner account, never the shared login, a reviewer or the service account). It reads and
changes nothing: every `pro:ent:*` row with its tier, expiry, add-ons, what Stripe last said (`bill:subs:*`),
refund and dispute holds (`bill:hold:*`), first-seen date and last sign-in, counts by tier, and one customer's
stored webhook events (`bill:evt:*`, matched by the KV metadata `markEvent` writes), sign-in attempts and errors.
Entitlements are still changed under Overview.
- **Seats:** the tab lists every Program and Agency seat by contract (`utils/seatRecord.ts`, ACC-2026-0175 G-S). A seat is one
  address's entitlement row on `SEAT_TIERS`; its `contract` is typed on the Pro entitlements form (blank keeps the one on record, a lapsed seat's too)
  and lives in that row, so it moves and goes with the account. Honor system: it counts seats and enforces no limit (owner
  2026-12-07). `activeStoredEntitlement` leaves `contract` out, so no page a customer opens carries it, except their own
  `/account/export`, which lists the stored row.
- **Sign-in log:** every sign-in handler (`pages/pro/login.astro`, `pro/auth.astro`, `pro/google/callback.ts`)
  logs its attempt through `resources/signinLog.ts` into `gop.signin_log`; a new entitlement row and a first
  sign-in write `gop.customer_seen` once (`python/sql/2026-12-11_signin_log.sql`, applied by hand: until then the
  tab says "not set up" and `telemetry.py` drops the rows; it finds the new tables within five minutes, no restart).
- **The address, and its erasure:** a row names the customer by address (`normalizeEmail`) and the visitor by a
  coarse network (`coarseIp`). Deleting the account erases the address's rows and an email change moves them
  (`forgetSignIns` -> API host `/gop/forget` -> `gop.forget_signins`, the one thing `gop_writer` may do beyond
  INSERT). The deletion or change only writes the request to `GOP_ADMIN` (`ops:forget:<ms>:<uuid>`, address in
  the metadata, 30 days); the cron's `runForgets` runs each once, every 15 minutes, once it is 15 minutes old
  (the API host's write buffer has flushed), oldest first, stopping at the first the host cannot take (a 400 is
  dropped and logged; a day of refusals fails the cron task at most hourly, which the digest shows). Once and in
  order, because a repeated move would take rows a later account wrote at the freed address. The cutoff is 10
  seconds past `until` (the request's time) on `signin_log.ts`, which the API host stamps on receipt, and a minute
  past it on `customer_seen.first_seen` (stamped at the host's flush): a row received later (a sign-in attempt made
  after the deletion) stays, like a stranger's. A new account at the same address within those 15 to 30 minutes
  keeps its sign-ins but loses its first-seen row until its next sign-in. Rows older than 13
  months are pruned nightly (sdv-db `infra/postgresql/gop_prune.sql`). The tab asks the API host by address in a POST body, never a URL
  (`/gop/admin/customers`, `/gop/admin/customer`). Logs keep the hash: a signed-in customer's render failure or
  script error carries `customerKey` in `error_log.context`, and the detail asks for those by key.
- **Accounts a year past their plan** (`resources/accountCleanup.ts`, 04:08 UTC): off until `ACCOUNT_CLEANUP` is `"1"`;
  `"count"` only logs how many would go, so set that first. The 12 months are `ACCOUNT_KEEP_MONTHS`, which the privacy
  policy quotes. It reads Stripe but never cancels anything, and keeps whatever it can't be sure of. A new row kept under an
  address goes in both `ROWS` (`resources/account.ts`) and its `FAMILIES`.
- **Ceiling:** the list reads every entitlement row on each load (`READ_CAP` in `pages/admin/api/customers.ts`),
  so it loads when the tab opens and on its own controls, never on the page's 45-second timer. One customer's events
  come from the first 3,000 `bill:evt:*` keys. An address change moves the sign-ins and first-seen date to the new
  address; the errors before it stay under the old address's key.
Logic and tests: `utils/adminCustomersTab.ts`, `test/adminCustomers.test.ts`, `test/signinLog.test.ts`.

## Ops checks
- **Post-deploy smoke** (`deploy.yml`): `deploy-web` ends with `node scripts/smoke-check.mjs` (ten routes in
  `astro/scripts/lib/smoke-checks.mjs`: status, a known string, a time limit, sent with `CF_EVIDENCE_BYPASS`), and
  `smoke-api` runs `scripts/api-host/gop-api-smoke.sh` on the API host over SSH (nginx, both pools, one `/process`).
  The Cloudflare skip rule covers `gameonpaper.com` only, which is why the API is checked on the host. A red smoke
  step means the deploy is live and wrong: read the step summary; it rolls nothing back. The game checks use
  settled finals (CFB and NFL), which render from their kept R2 copy without ESPN (`retrieveSettledGame`). One with no
  copy at this `CACHE_GENERATION` still reads ESPN on a cache miss, so an ESPN outage is a SKIP with a warning, not
  a failure: a failing game page asks ESPN, and is skipped only when ESPN is down (a 403/429 refuses the runner, it
  is not an outage) and the page's answer is the 503 or "Game Not Found" page an outage causes (else one more try,
  then FAIL); `/process`'s "ESPN is unavailable" 503 is a SKIP only when ESPN fails the API host too. A SKIP is a
  `::warning` on the run. During an outage neither half checks the processor: read the warnings.
- **Nightly signed-in journey** (`journey.yml`, 10:30 UTC): signs in as the test customer through
  `POST /api/journey-token` and the real `/pro/auth` steps, then opens `/account` and `/plus`. Secrets: Worker
  `JOURNEY_KEY` + `JOURNEY_EMAIL`, repo `JOURNEY_KEY` (same value) and `DISCORD_ALERT_WEBHOOK_URL`. With the repo
  key unset the run passes saying "not set up" and the route is a 404; set the Worker secrets before the repo one.
  `JOURNEY_EMAIL` is a role address, never a person's (the evidence job screenshots pages signed in as it). A leaked
  key: remove the test customer's entitlement in `/admin`, then rotate both secrets. `flag-evidence` uses the same
  sign-in for `/plus` and `/pro` pages (its cookie is scoped to those paths, so teaser cards still read as a reader
  without Plus), and for the routes of a manifest entry with `viewer: 'plus'` (the player charts).
- **Feature and funnel events**: the names are `FEATURE_EVENTS` (`utils/telemetry.ts`); each is a
  `gop.client_event` row with `tier = <plan>` (also in `type = 'feature:<tier>'`), `name = <event>` and no ip or user agent. The browser sends
  one with `track('<name>')` (`utils/track.ts`, also a Plausible custom event), called from the component that owns
  the action; the server counts `Sign In` and `Flag Preview Opened` with `featureEvent('<name>', ...)`. The evidence job, the
  journey and crawlers are not counted (`isJobRequest`). A new event
  is a name in the list plus one call; `test/telemetry.test.ts` fails when the two drift. Never add the call to the
  shared layout or `Scripts.astro`: a script tag there changes every byte-identity capture under `test/`.

**Queries tab** (the `/admin` *Queries* tab, an admin tool with no flag; the owner only). A fixed list of saved
queries, one `.sql` file each under `python/sql/queries/` (its first line, a `-- ` comment, is the label): the tab
shows a result as a table, 50 rows to a page, with a CSV download. **Adding a query is adding a file**: one read-only
statement, no placeholders, written for the `gop` schema, ending in its own `LIMIT` of 1,000 or less (a test holds
every file to it). Nobody types SQL: the route (`pages/admin/api/queries.ts`)
passes only a name, and the API host (`gop_routes.py` `_query`) looks it up in the directory listing and runs it
through `gop_reader` in a read-only transaction with a 5 second `statement_timeout` and a 1,000-row cap (every other
panel read on that connection is bounded at 15 seconds, `_ro_connect`). The image
must carry the files (`python/Dockerfile` copies `sql/queries`). CSV cells that a spreadsheet would run as a formula
get a leading apostrophe (`toCsv`). Logic and tests: `utils/adminQueriesTab.ts`, `test/adminQueries.test.ts`,
`python/tests/test_gop_routes.py`.

**Revenue tab** (the `/admin` *Revenue* tab, an admin tool with no flag; the owner only). It reads and changes nothing:
GET requests to Stripe with the site's own key when the tab opens or *Reload* is pressed, and one KV read.
- **Revenue by month:** the last 12 Eastern-time months, each currency on its own. Paid is `amount_paid` of every paid invoice on the
  account, by the month it was paid; net takes off refunds and what disputes moved, each in its own month, but not Stripe's fees. A
  list that can't be read leaves no net figure. Invoices not from a plan bought on the site are counted and named.
- **MRR:** active subscriptions at list price, a yearly plan as a twelfth. Past due is shown apart; trials are in neither.
- **Caps** (`REVENUE_PAGES`, pages of 100): a list with more is cut there, and the tab marks the months it affects.
- **Paid without access, access without a payment:** the daily Stripe check's stored result (below), with when it ran and whether it was partial.
- **The key** needs read access to Invoices, Subscriptions, Refunds (or Charges) and Disputes. A list it may not read is named on the tab.
- **Logs** name the list and the HTTP status only: Stripe's own message can carry an address.

Logic and tests: `utils/revenue.ts` (the sums), `resources/revenue.ts` (the reads), `utils/adminRevenueTab.ts`, `test/adminRevenue.test.ts`.

**Daily digest and Stripe check** (`resources/dailyDigest.ts`, on the Worker cron in `worker.ts`).
- **09:00 UTC, the Stripe check:** lists the subscriptions Checkout made (`metadata.gop_email`), reads every
  `pro:ent:*` row, and runs the webhook's own merge (`applySubscriptions`) without writing: access it would grant
  that the row lacks is *paid without access*; a subscription's access it would end, or whose subscription Stripe
  does not list, is *access without payment*; any other change the merge would make to a row (a missed upgrade or
  renewal) is *out of step*. It only reads (GET requests to Stripe, no KV write but its own result
  under `ops:stripe-check` in `GOP_ADMIN`). Past 2,000 subscriptions, 700 rows or 100 held subscriptions, or when
  a KV read fails, it says `partial` and leaves out what it could not read (a hold or a row not read is never judged;
  without the list of holds nobody is).
  Rows are read 100 to an operation (`getMany` in `utils/kvList.ts`): the cron minute's tasks share 1,000 operations.
- **13:00 UTC, the digest:** one Discord message to `DISCORD_ALERT_WEBHOOK_URL` (the uptime alerts' channel): new
  customers and sign-ins, subscriptions started and canceled, the two mismatch lists, top five errors, slowest
  routes, open inbox items, failed cron tasks. The Postgres half comes from `/gop/admin/digest`. It carries
  subscription ids, never an address or a customer id, and log text goes through `logText` (the Sentry scrubber's
  rules, then every query string and IPv6; scrubbed before it is cut) inside code marks. A part whose source is missing reads "unavailable" or "not set up", and a
  Stripe check older than 12 hours is marked "last ran". The one-line parts come first and whole lines are dropped
  from the end to fit Discord's 2,000 characters. No webhook: nothing is posted.
- **Failed cron tasks:** a task's `.catch` in `worker.ts` (`failed('<task>')`) also writes an `error_log` row with
  service `cron` (`recordCronFailure`), which the digest lists. A new cron task uses the same `failed` helper.
Tests: `test/dailyDigest.test.ts`.

## Live shared copy and live cap (`'live-shared-copy'`)
F5 of the 5x-readiness plan: with the edge cache alone a CFB live game was computed 0.83 times a minute (p90 1.9), one
per colo, and 35% of those calls answered 503 busy. The flag is infrastructure, global (never per viewer, so `'off'` or
`'on'`, never `'preview'`). Merged `'off'` in #783; turned `'on'` in #784 (owner 2026-12-11, NM-0065).
- **On:** a live game (ESPN state `in`) is read through one copy in R2 (`PRO_BUCKET`, `processed/live/<league>/<id>.json.gz`,
  `resources/liveCopy.ts`): fresh for the page's live TTL, then one viewer claims the refresh (a conditional put on
  the copy's etag; the rewrite adds a trailing space, since R2's etag is the content's MD5) and computes while every
  other viewer serves the copy. The refresh skips the edge cache under its own key (so a colo's minute-old entry is
  never stamped as computed now); each football attempt is cut at 120 s (basketball 25 s), and a busy 503 is
  still retried with backoff, so that is not a deadline for the whole refresh. It is kept unless a newer compute's copy is there, so a slow
  refresh never replaces a newer one. A copy computed 10 minutes ago or more is never served (the viewer gets the 503
  page), but it is still claimed, so one viewer refreshes it. A game with no copy yet is computed by each concurrent
  viewer once (shortcut, `liveCopy.ts`). When R2 does not answer, the read is the flag-off one (counted, nothing kept). Football and basketball game
  pages, share cards, the CSV export and the live QA badge all read it; a `?source=` or a pinned source keeps its own
  edge entry. A copy from before a deploy is claimed the same way, so its old payload stands in for one compute rather
  than every viewer computing. Those reads, source reads included, send `X-GOP-Live: 1`, and the processor counts them
  before its one-heavy lock, so a refusal is never a retried busy (`python/app.py` `live_games_capped`): a football game weighs 6 against
  `GOP_LIVE_BUDGET` (default 150), so a box computes ~25 live football or ~150 other live games; a game it already holds
  keeps its place (first come, first served), one quiet for 3 minutes gives it up. The registry is per container
  (`GOP_SLOT_DIR`, `/tmp`), so a redeploy starts it empty. A new game past the budget gets `503 live-cap` (not retried):
  the page renders the game's last copy (computed up to 10 minutes before the refusal, served for a TTL after it; the
  football page marks every render of a copy computed over two TTLs ago `degraded`, with the `error_log` message "live
  game served from its last shared copy"), or, with none, the 503 "could not be processed" page with `Retry-After: 60`.
  A busy, timed-out or unreachable processor (502-504, 520-527, a failed fetch) falls back the same way; any other
  failure stands. A payload is shared only once it has plays (and, on the football game page, has shaped). Reads that
  cannot tell a live game are not counted: the fallback when ESPN's game fetch fails, the admin source tools, the basketball page's
  ESPN comparison under a selected source.
- **Off:** none of it runs: no R2 read or write, no `X-GOP-Live`, so the processor never counts or refuses (the
  tests in `test/liveSharedCopy.test.ts` and `python/tests/test_live_cap.py` hold both sides to that).
- **R2 lifecycle rule (in place):** `live-copies-2d` on bucket `gop-pro` deletes `processed/live/` after 2 days (added 2026-12-12 UTC).
  Nothing in code deletes a live copy, and there is one per live game (~320 KB gzipped for football).
- **Flip (done, #784):** `'live-shared-copy': 'on'` in `astro/src/features/flags/states/platform.ts`, its own reviewed one-line commit; the deploy
  that ships it turns both halves on (the processor half deploys with the code and stays inert until the header comes). Watch `gop.request_log` for
  `/process` rows with `render_outcome = 'live-cap'` and the `error_log` message above. `GOP_LIVE_BUDGET` in the API
  host's environment (`docker-compose.do.yml`, read at start: recreate the container) tunes the cap without a Worker deploy.
- **Roll back:** the same line back to `'off'` and deploy. The copies left under `processed/live/` are never read
  again, and the lifecycle rule clears them.

## Pushed live scores (`'live-score-push'`)
ACC-2026-0458, on since 2026-12-27 (Saiem, Dec 26): a live football game page hears the score, clock and status over a WebSocket, about 15 seconds
after ESPN has them instead of one to two minutes (a model on real play times, not yet seen on a live game).
- **How:** sdv-db's live writer posts each change of a game to `/api/live/publish/<league>/<id>`; the game's Durable Object
  (`resources/liveGame.ts`, one per game) sends one line of about 110 bytes to every page connected to
  `/api/live/<league>/<id>`; the page puts it in its header (`utils/livePush.ts`). Every message is the whole line, so a lost one needs no
  catching up. The page's refresh each minute is unchanged and is the fallback: plays, charts and boxes still come from it.
- **Which is newer:** a line shows only while it is newer than the page's own "Updated" time and the page isn't further into the game (clock,
  then points): a line is dated when it is sent, and with many games on at once the writer sends one a minute or more after it read ESPN. The reader's
  broadcast delay holds a line as it holds a render. A reader with none chosen, or one set to suit the old lag, can now see a score before their TV.
- **What it needs outside the code:**
  1. The Worker secret `LIVE_PUBLISH_TOKEN`.
  2. On the live writer's host, `/etc/sdv-db/live-publish.env` (root, 600) with `SDV_LIVE_PUBLISH_URL=https://gameonpaper.com/api/live` and
     `SDV_LIVE_PUBLISH_TOKEN` the same value, read by a drop-in of `sdv-db-live-writer` alone (`systemctl edit sdv-db-live-writer`, a second
     `EnvironmentFile=`; then `systemctl daemon-reload` and restart it): in the shared `sdv-db.env` the
     basketball writer would post too, to addresses that are a 404 here (sdv-db `docs/api-tiers.md`, "Publish hook").
  3. A Cloudflare skip rule for that host's posts to `/api/live/publish/`, or Super Bot Fight Mode challenges them.

  Without the first or the third no line reaches a page and nothing else changes; a refused post is in `journalctl -u sdv-db-live-writer` there.
  Never leave the second half done: with the address and no token (or an address that isn't https) the writer stops at start, and so do the live tables.
- **Stop the pushes at once, with no deploy:** `npx wrangler secret delete LIVE_PUBLISH_TOKEN` from `astro/`: every post is refused and the pages keep to their refresh.
- **Roll back:** the flag to `'off'` (and its line in `test/livePush.test.ts`) and deploy: no script on the page and both addresses are the 404.
  **Leave `LiveGame` declared in `astro/wrangler.jsonc`**: a commit that takes it out fails to deploy while the code has the class. The Worker
  can't be rolled back to a version from before that line (Cloudflare refuses across a new class). Pages opened before then go on asking every few minutes, get a 404 and keep to their refresh.
- **Not covered:** games the writer doesn't follow (FCS and below), basketball, the scoreboards, the tab's title. Those keep their refresh.

## Shared copy of a recent final (`'recent-final-copy'`)
Infrastructure built on the live copy's code (`resources/liveCopy.ts`) with its own flag, on since 2026-12-26, `'off'` or `'on'` only. A football
final has no kept copy until it settles (48 h after kickoff, `utils/settledGame.ts`), so without this each colo asks the
processor for it, and holds the payload and the page it got for a year.
- **On:** a final in that window is read through `processed/live/<league>/final-<id>.json.gz` in `PRO_BUCKET` (cleared
  by the bucket's 2-day rule), recomputed by one viewer every 10 minutes until 8 hours after kickoff and every 6 hours
  after that. The game page is held until the game settles (an hour at least) instead of a year, so its next view after
  that carries ESPN's corrections. A copy that can't be refreshed keeps being served; a page drawn from one, or while
  its refresh runs, is held 10 minutes and logged "recent final served from its last shared copy". It never sends
  `X-GOP-Live`, so the live cap does not count it. With R2 down each colo holds its own payload for that time, under a
  key of its own (`&recent=edge`). The read at settlement, whose payload is kept for good, has one too (`&settled=1`), so
  it finds neither that nor what a colo stored before the flag went on. A share card drawn from such an old copy is
  held 10 minutes and not kept. A `?source=` or pinned source, live games and settled finals are
  unchanged.
- **When it goes on:** a final cached before that deploy keeps the page it has for the rest of its year, as today. To move the
  last two days' finals over at once, run `purge-game-cache` with `tags=game-completed` once the deploy is out (it
  empties every final page, so ask first).
- **Off:** none of it runs (`test/recentFinalCopy.test.ts` holds the request to today's).

## Air yards of an NFL final
`python/nfl_air_yards.py`: a finished NFL game from 2006 on takes the NFL's air yards for every charted throw from the published
`espn_nfl_pbp` season file (rows whose `air_yards_source` is `nfl`), and its passing and receiving boxes are cut again. A live
game keeps ESPN's completions, and so do other leagues. `airYardsSource` on the payload says how it went:
- `nfl`: filled. `espn`: the file will never have this game (the preseason, the Pro Bowl, a week gone by), so it keeps ESPN's.
- `waiting`: not in the file yet, or the file could not be read. The processor answers 203, the edge and the page hold it an
  hour at most, and neither `retrieveProcessedGame` nor `packs-backfill` keeps it in R2 for good. `test/nflAirYardsWait.test.ts`
  pins this. Its shared copy of the first two days (`'recent-final-copy'`) is due again after an hour too.
- `CompAirYds` counts ESPN's completions, the published boxes the NFL's: 12 to 48 throws a season differ.
- A final saved before this keeps its old numbers until `packs-backfill` rebuilds it (`stale`), then `purge-game-cache` with
  `tags=game-completed`. The season files carry the NFL rows for every season from 2006 since December 27, 2026;
  a file published without them would leave every recent final waiting.

## Kept copies of settled basketball finals (`'bball-packs'`)
The basketball half of football's settled copy (`utils/settledGame.ts`), in preview: `resources/basketballPack.ts`. A final two
days old opens from one R2 object, `processed/bball/<league>/<id>.json.gz`, holding what the page was read from (the Data
API's rows and the GEI row, or the processor's payload where the Data API has no game), never what was worked out from it.
- **Stale:** a copy whose rows were read with other columns is never drawn from. A copy whose tables have ingested since
  (nightly, for a season in progress) is still drawn; the visit that finds it a week old rebuilds it behind the page.
- **Bulk build:** `packs-backfill` with `leagues: nba,wnba,mbb,wbb` (its schedule stays football). Ask first, as for football.
- **When it goes on:** a page cached before then keeps its year; it needs no purge, since both draw the same page.

## Queues for repacks, purges and webhooks (`'queue-repacks'`, `'queue-purges'`, `'queue-webhooks'`)
ACC-2026-0458. The queues are declared; `'queue-purges'` and `'queue-repacks'` are `'on'`, `'queue-webhooks'` `'off'`: work that runs inside someone's request, or in the seconds after it, goes to Cloudflare Queues, which try again until
it is done. `resources/jobs.ts` sends and retries, `resources/jobHandlers.ts` does the work, `worker.ts` `queue` runs it.

| Queue | Sent by | Does |
|---|---|---|
| `gop-repack` | a basketball page whose kept copy is due (`'bball-packs'`); a football final's page, for just after it settles | builds the copy, then purges that game's pages |
| `gop-purge` | `/admin`'s purge form (`&queue=1`), for what the purge limit refused; a source pin whose purge failed; a repack that built | merges up to 100 messages into as few purge calls as fit |
| `gop-webhook` | `/billing/webhook`, once the signature is checked | applies the event as the route does (`applyEvent`), one at a time, for about three days of tries |
| `gop-dead` | Cloudflare, when the tries run out | nothing reads it |

- **Its flag off, its queue not declared in `wrangler.jsonc`, or a send that fails: the caller does the work itself**, as before.
- **A job can run twice** (Queues deliver at least once): keep every job harmless to repeat, and never put a send where a second one costs something.
- **Failures:** a job that fails on its fifth try, and one whose tries run out, each write an `error_log` row (service `cron`), which the daily digest lists. A job that is only waiting
  (a game not settled, an NFL final whose air yards are not in yet) is no failure, unless it is still waiting on its last try.
- **To turn it on** (creating the queues, and each switch, are the owner's yes):
  1. From `astro/`: `npx wrangler queues create gop-dead --message-retention-period-secs 1209600` (14 days), then `npx wrangler queues create`
     `gop-purge`, `gop-repack` and `gop-webhook`. Declaring one that doesn't exist can create it at the deploy, with 4 days' retention.
  2. `CLOUDFLARE_API_TOKEN` (the deploy's) needs permission to edit Queues.
  3. A PR that declares `queues` in `astro/wrangler.jsonc`, a producer and a consumer for each, their settings as `QUEUES` in `jobs.ts` has them
     (`test/jobs.test.ts` holds the two together), with the flags still `'off'`. **Never declare a queue in the PR that turns its flag on:**
     Wrangler puts the Worker live before it attaches the consumers, so if that step fails Stripe is told "queued" and nothing reads the queue.
  4. Once that deploy is green and `npx wrangler queues info <queue>` names the Worker as its consumer, the flags, a one-line PR each:
     purges first, then repacks, and Stripe's events last, each once the one before has run a few days.
- **Roll back:** the flag to `'off'` and deploy, leaving the queues declared: nothing new is sent and what is queued is still done. An older
  Worker version has no `queue` handler, so roll back to one only with the queues empty or paused (`npx wrangler queues pause-delivery <queue>`).
- **In `gop-dead`:** a Stripe event is best sent again from Stripe's dashboard; a purge or a repack can be done from `/admin` or by `packs-backfill`.
  A Stripe event is cut to the fields its handlers read before it is queued (`cut` in `billing/webhook.ts`): no name, postal address, phone or
  card. A checkout still names the email its plan is for, for up to 14 days, and deleting an account does not reach it.
- **Not queued:** `packs-backfill` (it keeps to the quiet hours; a queue has none), the purge after an ingest (already tried every 15 minutes), alerts and emails.

## Final-score alerts (`'web-push'`)
NM-0385 Phase 1, behind `'web-push'` (preview) and `'pwa'` (the push arrives through `public/sw.js`). On a football game
that has not finished, a bell beside Share and Watch (`components/game/PushFollow.astro`, mounted in `GameHeader.astro`)
asks for notifications, subscribes the browser and follows the game through `POST /api/push`. Once the game is final,
the cron pushes the score to each follower once. Logic and tests: `utils/webPush.ts`, `test/webPush*.test.ts`.
- **Off until the owner acts, in three steps.**
  - With the secrets `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` unset, malformed or not one key pair, there is no
    bell, `/api/push` answers 503 and the cron sends nothing. A mismatched pair also fails the cron task once an
    hour (the pass at minute 1), which the daily digest lists.
  - To see the bell in `astro preview`, place the keys in `astro/.dev.vars` and add the two names as
    `{ "type": "secret" }` entries in `env` in the built `.cloudflare/output/v1/workers/default/worker.config.json`.
    Keep them out of `wrangler.jsonc`.
  - With the pair set, a viewer the flags are on for can follow a game, and still nothing is sent.
  - Sending starts only when `WEB_PUSH_SEND` is `"1"`, the go-live switch (`pushSendingOn`).
  - `VAPID_SUBJECT` (a `mailto:` or `https:` contact for the push services) is optional; it defaults to the site's URL.
  - `cd astro && node scripts/vapid-keys.mjs --put` makes the pair and sets both secrets.
  - None of these is in `wrangler.jsonc` `secrets.required`: a deploy never waits on them.
- **Following** (`/api/push`):
  - Each follow is checked with ESPN's summary (cached a minute per game): the game must exist in that league, not
    have finished and kick off within 12 days (the bell isn't shown earlier), and the kickoff stored is ESPN's, never
    the page's. A TBD kickoff (`timeValid: false`, on ESPN's game header) counts as noon Eastern of its day. An admin's
    `?flags=` / `?admin_view=` ride along to `/api/push`, so a bell an admin sees through them works.
  - A follow is one KV key in `ESPN_API_CACHE`, `push:watch:<subscription id>:<league>:<game id>`. The id is the first
    16 bytes of the endpoint's SHA-256. The key's metadata holds the subscription and the kickoff, so the cron reads
    every follow with list calls alone.
  - It expires two days after kickoff (one day at least, two weeks at most).
  - Limits: 25 follows per subscription (counted across every list page; two follows at once can pass it by one or two), and 10 calls per address a minute through the `PUSH_FOLLOW_RATE` binding
    (an IPv6 address by its /64). A limiter error refuses the call.
  - The endpoint is a capability URL. Nothing logs it, and the Sentry scrubber strips its path (`utils/sentryScrub.ts`).
- **The cron** (odd minutes, `worker.ts` → `resources/webPush.ts`):
  - It lists the follows (5 pages at most) and asks ESPN about each game from 2.5 hours after kickoff on: 40 games a
    pass, 5 at a time, each pass starting further along when more are due. The kickoff is ESPN's current one each
    pass: a game flexed, postponed to a new date or given its TBD time gets a record, `push:kick:<league>:<game id>`
    (the new kickoff in its metadata), which later passes read; the follows are never rewritten, so a pass can't undo
    an unfollow. A follow keeps its own expiry, so a game moved more than about two days later loses it. A game still
    not final 10 hours after kickoff is given up. The first pass each hour (minute 1) also asks about games kicking
    off in the next 72 hours, so a game moved earlier is caught before its old kickoff; it keeps 5 of the pass's 40
    slots even when more games are due.
  - On a final it sends each follower one payload (each pass starting further along a game's followers, so ones a
    push service keeps refusing can't hold every send), encrypted to its subscription (RFC 8291, aes128gcm) and signed with
    the VAPID key (RFC 8292). A pass makes at most 100 sends and starts nothing new after 60 s.
  - Staleness is judged by the run's own clock, so a late start never sends past the cutoff. A final is old news,
    dropped unsent, 90 minutes after its last play (the summary's newest play `wallclock`, trusted
    only from 2 hours after kickoff), or 6 hours after kickoff where ESPN has none (most college games). That covers an outage and follows made
    before go-live.
  - What happens to a follow after a send:

    | answer | follow |
    |---|---|
    | 2xx | deleted |
    | 404/410 (the subscription is gone) | every follow of that subscription the pass read deleted |
    | 400/403/413, or keys that do not encrypt | that follow deleted |
    | anything else | kept for the next pass |

  - A game's sent subscriptions are written once a pass to `push:done:<league>:<game id>` (two days), so a follow that
    KV's list still shows is not pushed twice.
  - A pass cut short between a send and that write can repeat a push. The notification's tag is the game, so the
    repeat replaces the first (silently while it is still showing; a dismissed one alerts again).
  - A canceled game's follows are deleted unsent.
  - A pass spends about 300 KV operations at most (a game's done record may go one past; the cron minute's tasks
    share 1,000); a follow left undeleted expires two days after kickoff. A failed KV read, write or list is counted
    (`kvErrors`); a failed list ends the pass with what it read.
- **Before promotion** (the `'web-push'` todo in `astro/src/features/flags/evidence/platform.ts`):
  - Set the pair and follow a game from an installed app on Android Chrome and on iOS 16.4+. iOS Safari has push only
    in a Home Screen app, so the bell stays hidden in the browser.
  - Set `WEB_PUSH_SEND=1` and see the final arrive.
  - Promoting changes the game header: after that deploy, run `purge-game-cache` with `tags=league-flip`. Do the same
    after replacing the key pair: a cached page carries the public key.
  - A final caches for a year but never carries the bell.

## Followed team and player alerts (`'follow-alerts'`)
ACC-2026-0612, a Plus feature in preview on top of `'web-push'`, `'pwa'` and `'gop-plus'`. A reader ticks alerts on a team or
player page (`components/FollowAlerts.astro`) or on `/plus`; `/plus/api/alerts` keeps them at `plus:alerts:<email>`.
- **Rules** are in `astro/src/utils/followAlerts.ts`; the reads and the hourly pass (minute 37) in `resources/followAlerts.ts`.
  `TYPES` lists what each league can alert on. Portal entries (source terms) and college injuries (stale table) are left out.
- **Sending needs all of**: the flag not off, `pushSendingOn` (so `WEB_PUSH_SEND`), and `FOLLOW_ALERTS_SEND` set to `"1"`.
- **State** is one document, `push:follow-state` in `ESPN_API_CACHE`, written once before the first send. A missing one is a
  first look: it records and sends nothing. Accounts past the cap (100 sends) wait in its `pending` for the next hour,
  six hours at most.
- A device's endpoint is a secret of that browser's: never log it or return it. The API answers with a hash.

## Metric pages and guides (`'metric-pages'`, `'guides'`)
ACC-2026-0610 and ACC-2026-0613, free and in preview. Both leagues.
- **Metric pages** (`/metrics/<slug>`): `utils/metricPages.ts` lists the metrics, `routes/metricPages.ts` reads. A page says what
  a stat means and links each season's leaderboard; it has no table of a season (ACC-2026-0664). A slug is a lasting
  address: never rename one without a redirect. All-time shows five rows and links to the Plus board.
- **Guides** (`/guides/<slug>`): the rules, dates and sites are written by hand for `GUIDE_SEASON` (`utils/guides.ts`). Each
  summer, read the new rule books and the playoff's page, correct the text, then move the season.

## Terms and privacy pages (`'legal-pages'`)
`/terms` and `/privacy`, in preview. The text is agreed wording: change it only with the owner's yes.
- `utils/legalPages.ts` holds the effective date and the mailing address. Both are `null` until the owner sets them; a test
  fails if the flag is on before that.
- The privacy page describes an optional feature only while that feature is on for the public (`privacyParts`). **A new
  feature that stores or sends something about a reader needs its line on the page before it goes public.**
  One that is turned off again keeps its line until what it stored is gone. Neither page is cached.
- `ACCOUNT_KEEP_MONTHS` is printed there too.

## Guardrails
- Branch + PR, never push `main`. Stage explicit paths. One logical change per PR.
- After merging a GOP PR, the deploy runs on push to `main` and smokes itself (above); check the run's
  `Smoke check the site` and `smoke-api` results before calling it shipped.
- Secrets: `docs/secrets.md` lists every Worker, API and Actions secret and the one place that sets it. A PR that
  adds, renames or retires a secret updates that table.

## Model registry
Fitted constants that ship in `python/`. Each row's artifact is the source of
truth for its numbers; the oracle fixture beside it records the split, gates,
input identities (asset size + `updated_at`, or local size + sha256),
sportsdataverse version + git sha, calibration and holdout contamination.

| model | artifact(s) | release tag | training data | fitting script | gates at publish | last retrain | cadence |
|---|---|---|---|---|---|---|---|
| Paper Index (Deserved Win %), cfb | `python/paper_index.py` `WEIGHTS["cfb"]`, `LEAGUE_PTS_PER_OPP["cfb"]`, `IMPORTANCE["cfb"]`; oracle `python/tests/fixtures/paper_index_oracle.json`; parity `python/tests/fixtures/paper_index_parity_cfb.json` (the shipped weights scored on the pbp the release serves) | `sportsdataverse-data` `espn_cfb_pbp` (rev 23, assets updated 2026-12-14) | train 2016-2023 (6,657 finals), holdout 2024-2025 (1,902) | `python/tools/fit_paper_index.py --league cfb` | `GATES["cfb"]`: holdout >= 1200, Brier < 0.09, resolution > 0.10, reliability < 0.01; paired vs EPA-only mean+2se <= 0 (observed Brier 0.0668 vs 0.0930, paired -0.0263 ± 0.0042). Against the 2026-09-07 weights on the same rows: Brier 0.0668 vs 0.0669, paired -0.0001, 95% CI [-0.0007, +0.0005], a tie; shipped for lineage (owner 2026-12-14, #574; ClaudeCowork `notes/2026-12-14-paper-index-cfb-refit.md`) | 2026-12-14 (the 2026-09-07 weights were kept through the 2026-12-03 rebuild) | after each season's final pbp republish |
| Paper Index (Deserved Win %), nfl | `python/paper_index.py` `WEIGHTS["nfl"]`, `LEAGUE_PTS_PER_OPP["nfl"]`; oracle `python/tests/fixtures/paper_index_oracle_nfl.json` | `nfl-data` `out/espn_nfl/pbp` local build (= `espn_nfl_pbp`, rebuilt 2026-09-15 with sdv-py #495) | train 2016-2021 (1,615 finals), holdout 2022-2025 (1,137); Pro Bowls dropped | `python/tools/fit_paper_index.py --league nfl --pbp-dir <espn_nfl/pbp>` | `GATES["nfl"]`: holdout >= 1000, Brier < 0.13, resolution > 0.10, reliability < 0.01; paired mean+2se <= 0 (observed Brier 0.1174 vs 0.1374, paired -0.0200 ± 0.0054). These no longer adopt new NFL weights: see the hold below | 2026-09-15 | on hold until 2027 games |
| Target-tree receiver shading figures, nfl | `astro/src/utils/targetEpaShade.ts` `TARGET_EPA_BASE.nfl`, `LOW_ATTRIBUTION_SEASONS.nfl`; shares `SHRINK_TARGETS` / `STEP_EPA` / `MIN_NAMED_SHARE` with cfb | `sportsdataverse-data` `espn_nfl_pbp` (2008-2025 assets updated 2026-12-04T18:58Z to 2026-12-05T01:08Z) | every target that stood and names a receiver, franchise teams only, in team-games naming at least `MIN_NAMED_SHARE` of their targets, 2008-2025 (no fit/holdout split: a per-season mean) | `python/tools/target_epa_base.py --pbp-dir <dir>` | low attribution = named targets >= 72% caught (2002-2007); shrinkage moment fit on 9,917 receiver-seasons, k 68-209 from 10+ targets, so the shared 80 stays | 2026-12-05 | after each season's final pbp republish; replace with `nfl/adv_player_usage` `target_epa` once that release carries it |
| Run and pass battles (`/battles`), cfb | `astro/src/static/unit-battles-model.json` (weights, held-out record, input sizes and sha256) | `sportsdataverse-data` `espn_cfb_adv_team_gamelog` and `cfb_matchup_line` | train 2015-2023 (12,566 team games; settings chosen on 2022-2023 after 2015-2021), holdout 2024 to 2026-12-20 (4,600) | `python/tools/fit_unit_battles.py` | paired vs Elo-and-home and vs the base rate mean+2se <= 0, slope within 0.2 of 1 (run Brier 0.2301 vs 0.2391, -0.0091 ± 0.0027, slope 1.103; pass 0.2266 vs 0.2335, -0.0069 ± 0.0022, slope 1.099). Second scoring of the holdout: the first fit read `matchup_line`'s pregame EPA, whose scale moved in 2026. Which team runs or passes better missed the gates and is not shown | 2026-12-24 | after each season's final pbp republish |
| College win totals (`/win-totals`, `/team/<id>/wins`), cfb | `astro/src/static/win-chances-model.json` (the shared rating error by week, held-out record, input sizes and sha256) | `sportsdataverse-data` `cfb_ratings_weekly` and `cfb_schedules` | train 2005-2018; holdout 2019-2026 without 2020 (932 team seasons, 12,538 forecasts, scored once) | `python/tools/fit_win_chances.py` | final win total's log loss vs the same forecast without the shared error mean+2se <= 0 (1.5927 vs 1.6669, -0.0743 ± 0.0093, clustered by team season), and every tenth of the chances within 0.03 of what happened (worst 0.013). The likely range held 88% | 2026-12-25 | after each season's final ratings |
| Market rating (the Market column of `/rankings?view=gop`), cfb | `astro/src/static/market-rating-model.json` (settings, held-out record, input sizes and sha256); `utils/marketRating.ts` solves the ratings on each render | `sportsdataverse-data` `cfb_matchup_line` | settings chosen on 2016-2021 (each week's next closing spreads; 2015 is only a last season); holdout 2022 to 2026-12-26 (3,530 spreads, scored once) | `python/tools/fit_market_rating.py` | mean absolute miss on the next week's closing spreads vs this season's lines at equal weight and vs last season's rating alone, mean+2se <= 0, clustered by week (3.56 points vs 4.75, -1.19 ± 0.21; vs 6.90, -3.34 ± 0.16). It reads spreads, never results | 2026-12-26 | after each season's last regular-season line |
| Yards projections (`/yards`), cfb | `astro/src/static/yards-projection-model.json` (sportsdataverse-py's `project_cfb_yards` constants, unchanged; `utils/yardsProjection.ts` is the port) | `sportsdataverse-data` `espn_cfb_player_box`, `cfb_schedules` and `cfb_ratings_weekly` as of 2026-12-24 | train 2021-2024 (4,656 team games); holdout 2025-2026 (2,424 team games, scored once); player ranges on 2016-2019 | sportsdataverse-py `tools/models/cfb_yards_projection` | squared error under the season average's for every line in both seasons (team passing 5,765 vs 6,499, rushing 4,896 vs 6,029); 80% ranges holding 77% to 83%: teams 82.7% and 81.8%. The player ranges failed that first (84% to 86%), then passed a second rule, for players with a line, on 2016-2019 (78.0% to 79.9%) | 2026-12-25 | copy sportsdataverse-py's constants when it refits; grade weekly in 2027 |
| Roster continuity (`/continuity`), cfb | `astro/src/static/roster-continuity-model.json` (weights, left-out record, input sizes and sha256) | `sportsdataverse-data` `espn_cfb_team_summaries`, `cfb_returning_production` and `cfb_team_portal` | 2015-2026 (1,560 team seasons), each season scored on the other 11 | `python/tools/fit_roster_continuity.py` | absolute error vs last season's rating alone mean+2se <= 0, clustered by season (0.1178 vs 0.1224, -0.0046 ± 0.0012; better in 11 of 12), and each weight keeps its sign in every fit. A small edge, and the page says so | 2026-12-25 | after each season's final ratings |
| Head coaches' expected wins (`/head-coaches`), cfb | `astro/src/static/coach-expected-wins.json` (weights, held-out record, input sizes and sha256) | `sportsdataverse-data` `cfb_schedules`, `cfb_team_talent` and `espn_cfb_team_summaries` | train 2004-2019 (24,347 team games); holdout 2020 to 2026-12-24 (11,141, scored once) | `python/tools/fit_coach_expected_wins.py` | Brier vs home and lower division alone and vs opponent talent in place of its net EPA, mean+2se <= 0, clustered by game (0.1857 vs 0.2300, -0.0443 ± 0.0019; vs 0.2143, -0.0286 ± 0.0015), slope within 0.2 of 1 (0.911). It looks back: the opponent's net EPA is its whole season | 2026-12-25 | after each season's final pbp republish; then rewrite `expected` in `test/fixtures/cfb-head-coaches.json` |
| Coach hot seat (`/head-coaches/hot-seat`), cfb | `astro/src/static/coach-hot-seat.json` (weights, held-out record, sample sizes) | the site's own head coach games: `cfb.head_coach_stints`, `cfb.schedule`, `cfb.team_talent` and `cfb.team_summaries` from the Data API, read 2027-01-02, through the row above | train 2006-2018 (1,587 team seasons; inputs chosen there by leaving one season out), holdout 2019-2025 (908, scored twice: the first fit wrongly held 2004 and 2005, Brier 0.1016) | `python/tools/fit_coach_hot_seat.py` | Brier vs the average and vs win rate alone, mean+2se < 0 (0.1018 vs 0.1235, -0.0217, se 0.0043; vs 0.1120, -0.0102, se 0.0031), slope within 0.2 of 1 (0.909). Results only, and "gone" includes retiring and leaving for the NFL | 2027-01-02 | each fall, once the new season's first coaches are in; refit after the row above is refitted |
| College lines, our total (`/lines`), cfb | `astro/src/static/game-totals-model.json` (weights, held-out record, input sizes and sha256); our spread there is the site's pregame margin, not fitted here | `sportsdataverse-data` `cfb_ratings_weekly`, `cfb_schedules` and, for the market's record, `cfb_matchup_line` | train 2005-2023 (13,902 games; inputs chosen on 2022-2023 after 2005-2021), holdout 2024 to 2026-12-23 (2,315, scored once) | `python/tools/fit_game_totals.py` | absolute error vs last season's average and vs the matchup page's total, mean+2se <= 0, clustered by week (12.71 vs 13.23, -0.514 ± 0.098; vs 12.89, -0.175 ± 0.074). The close is better (12.43), and picks against it went 1135-1168-12: the page says so | 2026-12-26 | after each season's final ratings |
| NFL coordinators, a unit's expected rating (`/nfl/coordinators`), nfl | `astro/src/static/nfl-coordinators-model.json`, a copy of the producer's report (weights, held-out record, input sizes and sha256); the site shows the finished numbers from `nfl.coordinator_seasons` and scores nothing | `sportsdataverse-data` `nfl_team_summaries`, nflverse weekly rosters and player stats | train 2003-2017 (480 units a side; inputs chosen there), holdout 2018-2025 (256 a side, 8 seasons; the model scored once, the coordinators' record again after names were corrected) | `scripts/nfl_coordinators.py fit` in the private `coaching-staffs-data` | squared error vs last season's rating alone, mean+2se <= 0, clustered by season, and every weight keeps its sign (offense 0.0073 vs 0.0083, -0.0010 ± 0.0003; defense 0.0048 vs 0.0054, -0.0006 ± 0.0003). With 8 clusters a season-level t-test gives p 0.02 on offense and 0.06 on defense, and the defense gate fails without any one of five seasons. It looks back: quarterbacks are weighted by this season's dropbacks, and offense fails without them. A coordinator's own record above expected missed the same gate on both sides, so the page never ranks careers and says so; the test would usually miss a lasting effect under 0.03 to 0.04 EPA per play | 2026-12-27, on the NFL files rebuilt and checked on 2026-12-26: same weights and held-out record as the first fit | after each season's final ratings; rebuild the table then too |
| Team rating to wins (`/nba/teams/trade`), nba | `astro/src/static/team-wins-model.json` (wins per rating point, held-out record, input sizes and sha256) | `sportsdataverse-data` `nba_current_impact` and `nba_stats_player_game_logs` | train 2015-2021; holdout 2022-2026 (150 team seasons, 2,266 forecasts), which an earlier look with a close variant had already seen | `python/tools/fit_team_wins.py` | typical miss on the wins left vs every team average mean+2se <= 0, clustered by team season (8.07 per 82 vs 11.62, -3.54 ± 0.56; the record so far misses by 8.51), slope within 0.2 of 1 (0.995). When players moved (303 teams, 2015-2026), a point of projected change went with 1.06 ± 0.20 real points | 2026-12-26 | after each season's last regular-season ratings |
| Normal rating at each age (the career chart), nba | `astro/src/static/nba-age-norms.json` (player-seasons, quartiles and median by age) | `sportsdataverse-data` `nba_stats_player_season_stats` and `nba_player_impact` | every regular season of 250 minutes or more, 1996-97 to 2025-26 (no fit, no holdout: a count) | `python/tools/build_nba_age_norms.py` | an age needs 40 player-seasons, or nothing is drawn there | 2027-01-02 | after each season's last regular-season ratings; also after the ratings are republished |

Retrain runbook: after each season's final pbp republish, from `python/`:
`uv run python tools/fit_paper_index.py --league <lg>` (NFL: on hold, below),
then paste the printed `WEIGHTS[<lg>]` / `LEAGUE_PTS_PER_OPP[<lg>]` / `IMPORTANCE[<lg>]`
into `paper_index.py` (a test holds `IMPORTANCE` to the oracle's printout), copy `WEIGHTS` and `IMPORTANCE` to
`astro/src/utils/paperIndex.ts` (`paperIndexRescore.test.ts` holds the two equal), and commit the regenerated oracle fixture.
The Worker scores a settled final's saved copy again with those weights, so a refit needs no reprocess for the game page
to agree with the season pages; run `purge-game-cache` with `tags=game-completed` once the refit's deploy is out. The trainer refuses
to write a fixture that fails a gate; never lower a gate to make one pass. Both
oracle tests re-assert the gates and the field-position curve fingerprint
against the installed sportsdataverse, so a silent upstream curve refit fails
the suite instead of moving served shares.

**NFL weights are on hold** (owner, 2026-12-30). A refit must pass a five-part test against the weights in use, listed in the
trainer's docstring, on games nobody has scored: 2005 to 2026 are used up, so 2027 or later. The trainer doesn't run that test,
so for the NFL it prints the fit and writes no fixture. The refit of December 30, 2026 passed four of the five (ClaudeCowork
`notes/2026-12-30-nfl-paper-index-test/`). College keeps its gates and its yearly refit.

When the pbp is rebuilt but the weights are kept (cfb, 2026-12-04: the refit on
the rebuilt `espn_cfb_pbp` was declined, ClaudeCowork
`notes/2026-12-02-m-luck-review.md`), run
`uv run python tools/fit_paper_index.py --league <lg> --score-shipped` instead:
no fit, it scores today's rows with the shipped `WEIGHTS` and
`LEAGUE_PTS_PER_OPP` and writes `tests/fixtures/paper_index_parity_<lg>.json`.
The oracle stays the fit's record; sportsdataverse-py's end-to-end parity test
reads the parity fixture, and both repos pin its sha256 (`PARITY_SHA256`).
After the next refit, regenerate the parity fixture with `--score-shipped` (or retire
it), copy it to sportsdataverse-py, re-capture `oracle_games_pbp_cfb.parquet` and
`gop_compute_cfb.json` there, and move both pins together:
`test_parity_fixture_scores_with_the_shipped_constants` fails until you do.
