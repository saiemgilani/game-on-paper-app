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

## Shared preview shell

After changing install, search, navigation or footer behavior, run
`npm run test:preview-shell -- --maxWorkers=1` in `astro/`. This includes the
Matchup Builder and ratings shelf byte checks as well as basketball HTML
budgets. Inspect any changed fragments before accepting snapshots.

For anonymous football delivery checks, keep the three samples on one build
and cache state. Incomplete first-screen fonts or visible images invalidate
the median. Inspect the failed resources before repeating the measurement.

The optional purge receipt accompanies each route as a separate consumer
summary. Check the consumer build, retry counts and oldest message age
before comparing page samples. Acknowledgement cannot prove freshness.
The mobile probe also reports the largest layout shift window during
each visit. A missing observation leaves median CLS unavailable even
when all three paint times are valid. This short sample does not cover
the full page lifetime. The report identifies the page area of the paint and
the affected areas of the largest individual shift. An affected element can
be a bystander. Inspect the trace before attributing cause. Missing cache
status suppresses medians even when all three reads lack the header.

When a receipt is provided, `pageVsConsumer` compares observed page
versions with the consumer build. A match can mean both are stale. Check
the target deployment, queue result and page readings separately.
With a receipt, `currentPair` requires an acknowledgement on the target
build and three usable page responses with known cache states. A
`STALE` or `UPDATING` response keeps this check open even with a matching
footer. `staleVisits` lists the affected visits starting at one. Timing
can still be measured, subject to the same cache grouping rules.
An incomplete first screen reports font loading, failed font counts and
pending or broken visible image counts without saving asset names.

A missing flag card, an omitted route on an existing card and a missing
version on a listed route require different follow-up. The publication
check counts these separately without emitting any remote paths.

## Owner checks

Use the verification list in the evidence summary to group private screenshots,
session checks and publisher follow-up. A cap 404 can mean a missing token,
a stale or unavailable release or an absent team. Only the owner should verify
the binding and release. Keep these checks separate from the viewer’s entitlement.
The list does not grant access or change any result.

Use the install observation to separate interstitials, unexpected MIME types
and asset drift. CSP observations apply only to matching app responses. For
a challenge, compare the same path and time in the edge logs with the browser
probe before changing a rule. Never exempt a whole route family.

## Product and device qualification

From `astro`, use the repository Node version with dependencies installed. Supply the normal read-only `SDV_AUTH_TOKEN` and authenticate Wrangler for read access to the app's remote `SESSION` binding. With multiple accounts, set `CLOUDFLARE_ACCOUNT_ID` for this process. Set `DEPLOYED_BUILD_UTC` to the actual UTC timestamp of the served build because football rolls over on the first build from August 20 onward. Use an explicit UTC instant with seconds, such as `2026-12-25T08:02:47Z`. A date alone or a local time cannot establish the football cutoff. Never include credentials or individual KV entries in a report.

```sh
node scripts/check-product-qualification.mjs --built-at "$DEPLOYED_BUILD_UTC" > qualification.json
```

The report is a read-only sample across independent services. Exit 0 means the automated reads found observations and the shell matched. Exit 1 indicates missing settled samples, missing season data, or a missing or mismatched preview source or shell asset. Exit 2 takes precedence for unavailable or invalid evidence, including blocked asset requests. Resolve unavailable reads before drawing conclusions. Keep the report private with the matching revision and run date. No exit code authorizes a launch.

- **Predictions.** Review the current season and postseason counts per league. The tracker starts no earlier than its first captured season. The qualification sample excludes preseason. The separate `tracker` totals include preseason and show the original stored scores. For MBB and WBB, compare these totals with `collegePage` below. Impossible settlement clocks make evidence unavailable even when the page scores those predictions. Investigate any nonzero `clockAnomalies` before interpreting aggregates. Only settled regular and postseason records captured strictly before the final event's start contribute to scores. Brier and margin error include ties. Accuracy and calibration use decided outcomes. Agree on minimum samples, calibration and postseason criteria for each league before deciding on design and rollout. Wait for new pregame observations where needed. Never backfill from finals.
- **College coaches.** Check both current and previous seasons for MBB and WBB. A coach row count cannot prove team coverage. After the season require the producer's 95% check on the coach and roster capture, an explicit build for that season, and a new report. Keep the previous season label until verified.
- **Cumulative EPA.** Check the six historical windows. If the independent calculation fails, rerun `node scripts/check-team-epa.mjs` to see the assertion. Leave [#147](https://github.com/saiemgilani/game-on-paper-app/issues/147) parked until the owner chooses retirement or a mobile and desktop review.
- **Install and push.** The shell check compares three deployed text assets with this revision, normalizing CRLF. Confirm blocked reads in an ordinary browser. The device checklist stays unverified until an authorized tester with a consenting recipient records results separately for Android Chrome and iOS 16.4+ Home Screen. Use a non-admin session, open a saved final offline, exercise permission rejection and grant, follow a game, verify just one alert despite repeated polls, open its game link, unsubscribe and verify silence after revocation. The command never registers a subscription or sends a notification.

For a score conflict, compare `inventory.regular.comparison` or its postseason counterpart.
Both columns cover only the same settled, leak-free games with matching phases and
complete schedule scores. The schedule column estimates the effect of a revision.
The operator repeats the schedule read after listing predictions and suppresses
the comparison if either snapshot is unavailable or the schedule changes. Even
matching reads cannot prove which source changed first.
It never updates a settlement or changes the calibration decision. A missing comparison
can also indicate unverifiable evidence or a clock anomaly.

A college action of `verify-coach-build` requires a working previous season, a
current final, current RAPM and matching repeats of both seasons and their ingestion metadata. Check the coach producer for that season before
any reload. Other sources and the producer coverage threshold remain independent.

Each snapshot rechecks KV metadata before writing a forecast or final.
Overlapping writers for the same game in one Worker isolate skip the
contended update and rely on a later poll. KV does not serialize writers
across isolates. If two isolates both read the same stale metadata before
writing, the last write can still win. Keep independent verification in
place and review competing snapshots before an owner correction.

### Verify a disputed final

Supply up to 20 distinct **public** ESPN events to the same read-only command.
Use IDs for the tracked season. This check never selects IDs from private KV data.

```sh
node scripts/check-product-qualification.mjs --built-at "$DEPLOYED_BUILD_UTC" \
  --verify-final wbb/401929098 --verify-final cfb/401874415 > qualification.json
```

The optional `finalReview` array in each league uses the one-based input position.
Keep the input order with the private report. No event identifiers, scores or
forecasts are included in these actions. Two matching schedule reads with the
same ingestion time and an ESPN final identifying the exact event, teams, sides,
start, season and phase are required. A second list read per requested league
confirms the requested records are unchanged. A missing or swapped home or
away ID in SDV counts as a team conflict for scored pairs. Only an independently
corroborated neutral reversal can receive the specific review actions below.
Missing or changed evidence blocks
advice. Neither repeated reads nor a matching replica guarantee atomicity.
ESPN and the schedule can share a source.
Agreement still requires correction history and owner review.

For a repeated `await-schedule`, compare the same public events with the
producer Parquet and keep its release timestamp and SHA-256 alongside
`scheduleFreshness.ingestedAt`. Verify both team assignments and scores.
Use the season assets in the SportsDataverse `cfb_schedules` and
`espn_nba_schedules` releases. NFL uses nflverse `schedules/games.parquet`
through the season-aware ESPN crosswalk and the derived `nfl.espn_schedule`
table. Check the loaded base schedule and derived build independently. A
newer asset containing the final points to the load or serving path. A
missing producer row calls for a producer review before any reload.

- `await-schedule` means ESPN agrees with the settlement and the completed schedule
  predates kickoff or was ingested before ESPN's confirmed end-of-game play
  (`timing` is `during-game` for the latter). Only an explicit public probe can
  establish that distinction. The aggregate `otherAbsent` count still includes
  in-game loads. Repeat after the next successful load. The final remains held.
- `review-schedule` means ESPN agrees with the settlement but the schedule
  disagrees or still omits it. Check ingestion, cancellations and upstream revisions.
- `review-settlement` means the final and schedule agree against the settlement.
  Verify both scores against the gamebook and review the correction history.
  Before any separately approved change, the owner must re-read the record,
  confirm nothing changed since review, preserve the original forecast including
  its line, timestamps, kickoff and teams, and record the correction provenance.
  Reconcile again afterward. Do not backfill or recompute a forecast.
- `review-reversed-score` means that on a college neutral court ESPN and
  the schedule agree on the final teams and scores. The stable prior matches
  the recorded forecast order. Both final sources reverse that order.
  The stored points match the
  final positions instead of the original teams. Confirm the gamebook and
  review by team ID. Never flip the prediction, spread or stored result
  automatically.
- `review-designation` means the same neutral reassignment occurred but
  the stored points already match each team. Do not swap the scores. Both
  actions remain mismatches, excluded from the verified sample and the
  college page's scored totals. The raw `tracker` report still includes the
  originally stored results.
  A changing prior, a tie, or disagreement between sources blocks this
  classification. For example, review the public schedule and prior for
  MBB 401917571 before passing `--verify-final mbb/401917571`.
- `verify-sources` means the evidence is conflicting or incomplete. Resolve that
  first. `none` means all three results agree. Neither action clears other holds.

A mismatch returns at least exit 1. An unavailable verification returns 2.
The snapshot job leaves a forecast pending if the final lacks explicit matching
home and away teams, season or phase. Pregame lines stay with the original team
designation. A new pairing or phase requires a fresh quote for that projection.
The inventory reports `reversedTeams` as a subset of
`teamConflict`, even when the two numeric scores happen to agree. Confirm both
sides against the original scoreboard and gamebook. Do not swap the stored
forecast, spread or final automatically. Historical records are untouched.
No verification writes to KV. Without the option the command makes no new ESPN calls.

### Check all held college results for a date range

Choose a public ESPN scoreboard window for either or both college leagues. These dates
cover the Dec 26 review of 2026 games. Each league can cover up to 20 consecutive
Eastern calendar days, inclusive. Use separate commands for adjacent windows.

```sh
node scripts/check-product-qualification.mjs --built-at "$DEPLOYED_BUILD_UTC" \
  --verify-college mbb/2026-12-05/2026-12-24 \
  --verify-college wbb/2026-12-05/2026-12-24 > college-review.json
```

Supply one window per league in either order.
This option cannot be combined with `--verify-final`. Each request uses the
operator's dates, including days without a held game. No IDs or dates from
private records are sent to ESPN. The daily scoreboard can corroborate team
designations and scores. Use an explicit public event for end-of-game timing.

Read `heldReview` for each selected league. It counts the same held results as
`collegePage`. `preseason` counts held exhibitions separately, regardless of
date. They remain held and excluded from the regular and postseason checks.
`outside` counts other held games with tipoff outside the window.
`unverified` counts games inside it without enough evidence, including duplicate
or missing scoreboard events and three-way score conflicts (`verify-sources`).
`failedDays` counts unavailable, malformed or
potentially truncated pages. `actions` counts only corroborated disputes.
An unstable schedule or tracker prevents the aggregate from being issued.

For a complete window, `heldReview.neutralReplay` compares correct picks for
corroborated neutral reversals using the saved score slots and the public final
keyed by team ID. Its denominator covers only `review-reversed-score` games.
A separate settlement dispute stays outside this comparison. Preserve the held
status, original forecasts, lines and published results until gamebook review.
Absence of a replay means the comparison was unavailable or had no eligible games.
When holds exist but the window corroborates none, the review is unavailable.
Require zero preseason, outside, unverified and failed days before treating a single
window as covering every hold. Do not sum held counts across windows. Recheck
each gamebook and preserve the original forecast. A fully corroborated dispute
remains a mismatch and does not qualify for calibration or launch.

To compare these holds with independently reviewed official finals, add
`--gamebooks /path/to/private.json` to the same college window command.
Keep the file outside the checkout. Supply a JSON array of 1–500 entries
with `league` (mbb or wbb), `gameId`, `teams` (two objects with `id` and integer
`score`), `winnerId` and a nonempty `source` reference. Use decimal strings for
ESPN IDs. When the school publishes a line score, include an optional
`periods` array for each team, starting with two halves for MBB or four
quarters for WBB. Both arrays must include every overtime, match the final
scores and show a tie before each overtime. To include the opposing school's
result, add a `confirmation` object with its own `source` and two `teams`
entries containing `id` and `score`. A disagreement stops processing before
any reads. To claim independent confirmation, identify each publication
with the reporting school's ESPN team ID in `publisherTeamId` and its
original HTTP(S) publication URL in `originalSource`. Set `kind` to
`school-box` on the primary book and `school-recap` on the opponent's
own reporting. Use this designation only after checking authorship.
Record the date played in Eastern time as `gameDate` (YYYY-MM-DD) on
both entries. Use the game date even if the recap ran the next morning.
For example, a tip at midnight UTC on December 14 belongs to December 13
in the Eastern scoreboard window. An undated account can agree on scores
but cannot confirm the game. Two conflicting dates stop the input check.
Matching books for a different scoreboard day count as conflicting.
If one school reproduces the other's account, record the actual original.
For an unknown origin or a shared statistics feed, leave provenance unset.

Confirmation requires opposing team IDs and distinct publishers. Each
citation must share the original publication's final two hostname labels.
This conservatively groups subdomains and some shared hosting services.
If multiple games cite the same page or original publication, review all
of them manually. The checker withholds confirmation for each affected game.
HTTP and HTTPS, a leading www, trailing slashes, print=1 and tracking parameters
do not distinguish two citations. Keep game identifiers in paths and queries.
Missing evidence, offline citations, mirrored articles and two matching
box scores alone can still agree. They do not count as confirmed.
The operator must verify syndication and independence. The command cannot
authenticate the supplied declarations.
Towson beat Stony Brook 69–57 on both February 12 and March 3, 2026.
The March gamebook alone cannot confirm the February result. See
the three public examples in
`astro/test/fixtures/college-gamebooks.json`. Their identity and dates do
not establish that any game is in the private sample. Each league needs its own requested window. Duplicate games,
ambiguous teams, ties and contradictory winners fail before any reads.
The operator verifies provenance. The command never fetches the reference.
Read `heldReview.gamebooks` for in-window agreement, conflict, missing books
and unresolved sources. Only independently corroborated public and schedule
finals can be compared. An agreement never clears a hold or rewrites a result.

### Assign the next college checks offline

Keep the dual-window JSON outside the checkout. From `astro`, run
`node scripts/check-college-holds.mjs /path/to/college-review.json`.
It reads the saved file only. For each league, compare the season and dates
to the requested sample. The checklist orders review steps by affected games.
A missing league, incomplete window or inconsistent inventory returns exit 2.
You can still use a complete result for the other league. Exit 1 indicates
remaining holds. Exit 0 means both windows reconcile with zero holds. This
narrow check never clears unrelated issues in the original qualification run.

The checklist reconciles the difference between stored and published scored
counts with the held games and checks the action totals against both phases.
Use these fields in the original `heldReview` for further investigation.

- `scheduleReview.beforeTip` counts missing games where the schedule predates
  tipoff. Recheck after ingestion. `absent` counts other missing games and
  `conflicting` counts listed scores contradicted by ESPN and the tracker.
- `settlements` separates corrections that would change the winner from
  same-winner score differences and stored ties. It excludes changed team
  designations. A tied public college final or contradictory winner is unverified.
- With independent gamebooks, `booksByAction` separates reversed scores,
  changed designations and ordinary settlement disputes. Unresolved sources
  remain in `gamebooks.unresolved`. Investigate conflicting books first.
  Recheck a specific public game with `--verify-final` in a separate run.

For each phase, `calibrationReview.schedule.verifiedShare` divides settled,
leak-free score matches by all listed finals. This describes the observed
schedule, including pre-tracker games and teams outside the model. It cannot
measure coverage among eligible forecasts. A zero denominator gives null.
For college coaching, `coaches.teamsWithGames` counts distinct team IDs with a
positive game count, so a midseason coaching change cannot inflate this measure.
The producer's eligible-team denominator is still required.

For an installation challenge, correlate the recorded asset path and ray ID
with edge logs. Repeat anonymously in a supported browser. Matching assets alone
leave device, account, CSP and delivery signoff with their owners.

## Reading mobile measurements

Each route in the E3 check includes `failed_runs`, the number of individual
Lighthouse runs beyond the existing failure thresholds. A run that exceeds
both limits counts once. Inspect a nonzero count even if the median passes.
A null count means the evidence cannot establish the count. Keep the
median as the grade and compare identical routes on a single served build.
Production requires a complete set of paired CLS and LCP readings. A shard
with incomplete results requests a serial retry. The four production shards
can start trials for up to 64 minutes after the script starts, stopping earlier
if needed to keep seven minutes for finishing and upload. A missing trial
after retries sends the page to the serial runner for all three readings.
A slow result still counts. Local checks grade only CLS.

For an offline review, use the deployed revision’s registry. Obtain the SHA,
deployment run and evidence run independently from Actions. For example, for
the first attempts of both runs, from `astro`:

```sh
gh run download 52645028054 --pattern 'lighthouse-1-*' --dir ./reports
node scripts/check-evidence-shards.mjs ./reports 7d6218cb972c1bc92d05de64e2c1faad61951d84 52642914260 1 52645028054 1
```

Use the evidence attempt number in the artifact pattern. A successful read
checks the identities, route order and measurements. Review the reported
grades and serial retries against the final published cards before promotion.
Each worker reports completed measurement time and the longest completed route
in milliseconds. These exclude unfinished trials and setup. Trailing retries
show how many routes remained after the last usable result. Check the logs
for a deadline before attributing the gap to a timeout. Earlier retries
identify gaps followed by successful measurements.

## Interpreting qualification

Use `inventory.regular.matchedSample` and its postseason counterpart to
review calibration on schedule-matched results. Only leak-free finals with
the same season, phase, ordered teams and scores enter the sample.
The CLI withholds paired results if the schedule or prediction metadata
changes between reads, or settlement clocks are invalid. Check the inventory
state first. Each phase's `calibrationReview.verified`, `shortfall`, bins and intervals use
only the matched sample. A verified empty sample has the full shortfall.
A null shortfall means the denominator is unknown. The tracker retains the
original stored totals. For example, 18 verified postseason results out of
20 stored still leave two to verify before the advisory minimum of 20.
A selected subset cannot establish coverage or clear a dispute.

`reversedNeutralForecasts` counts reversed pairs marked neutral when forecast.
`reversedScoreSlots` counts leak-free reversals where scores agree by slot
despite different teams. These counts can overlap. Verify team and line
provenance before owner review. Never swap scores on this evidence alone.

For MBB and WBB, `reversalSources` checks both sides against two reads of
the entire season's public `rated_priors` table. It counts matches in the
saved forecast or final schedule order, different teams and missing events.
`neutralForecastOrder` is the subset in forecast order marked neutral in
both the prior and forecast. A null result means no reversals or no stable
corroboration. A current prior cannot prove which feed changed first.
The check never requests a private event ID from the API.


Run `node scripts/check-basketball-freshness.mjs` from Astro. The current season's
`context` pairs it with the last season in the same league. Recheck a waiting
postseason after its first completed series game. For college coaches, confirm
the end-of-season build with the producer and verify at least 95% coverage.
Blank data still fails its original check. A missing schedule, incomplete control
or missing ingestion date cannot establish that a delay is expected.

The operator compares settled predictions with completed SDV schedule rows by game, phase and both scores. Review `inventory` per phase. Conflicts and missing finals return exit 1 and move affected phases to investigation. A phase disagreement appears on both affected sides. Unavailable or incomplete reads return exit 2. Incomplete scores are counted separately and cannot verify a scored prediction. Only explicit STATUS_FINAL results enter the final inventory. See `withoutFinalStatus` for completed listings without that status. The operator reads the schedule before the KV listing. Pending settlements for listed finals and missing scores also hold the affected phase. These sources can advance independently. Recheck after ingestion. For absent finals, `scheduleFreshness.beforeStart` counts games missing from both completed schedules whose kickoff is later than the matching `Last-Modified` timestamps on both schedule responses. Recheck those after the next load. Investigate `otherAbsent` separately, including cancellations. Unknown counts mean ingestion time was unavailable or changed. Different schedule rows across the two reads invalidate the comparison. No age observation clears a mismatch. Confirm disagreements against the official final before any owner-approved correction. Untracked rows include pre-tracker dates and games outside model coverage, so the inventory cannot establish an eligibility percentage. No game IDs or KV records appear in the report.

In `check-product-qualification.mjs`, read `calibrationReview` separately for
regular and postseason claims. Review at 100 verified regular games per football
league or 250 per basketball league, and 20 verified postseason games per league
for a postseason claim. These are advisory sample sizes. A review still needs
coverage against the schedule, the Brier score, pending and excluded games,
calibration and design signoff. Do not infer missing forecasts from pending games.
A clock anomaly, excluded result or margin pick outside the probability
bins calls for investigation. A scheduled postseason awaiting its first
final is distinct from an empty schedule. Prior coach rows establish the
last observed season only. Check producer coverage independently.

The absolute gap weights each favorite probability bin by its decisions. The
Wilson 95% intervals describe observed win rates within bins. Even forecasts and
ties have no favorite decision and remain in the Brier sample. No observations
means no estimate. No threshold in this report changes launch permissions.

## Season reader spend checks

Keep the reader admin-only. A failed cache read prevents a purchase.
A time-limited R2 digest claim guards repeated questions across Workers.
Different questions can still race on the default KV spend total. Confirm
the active counter mode and provider ceiling with the owner. The optional
[shared R2 counter](secrets.md) reserves the full estimate, even on a
timeout. Reconcile reserved estimates with actual provider charges.

Before expanding access, verify contention, lost responses, delayed writes
and UTC month rollover against an isolated store. Review counts of
`season read: claim unavailable`, `spend in progress`, `season reservation`
storage failures and `season spend: correction failed` without recording
prompts or digests. Run model evaluation only with approved data and spend.

## Football availability controls

The qualification report checks the full coordinator page projection, then
tests Kansas City offense in the active season, 2024 defense and the 2023–25
offensive coordinator career. A missing table requires a producer or catalog
check. These samples alone cannot qualify a historical release.

For the 2007 and 2010 partial games and the 2024 overtime control, compare
`game_id`, `n_periods` and `pbp_partial` with the coverage replay. Only an
explicit unknown-marker error permits a second projection without the marker.
A present row still fails that control until the marker is available and
correct. The fallback is diagnostic only. Keep rebuilds, ingestion and
publication with the source owners.

## Interpreting a qualification run during a rollout

The read-only qualification command also probes the 2025 NBA Finals filter
and the 2025 and 2026 CFB travel tables. In `previewSources`, `missing` means
a known unsupported parameter, an unknown table or an empty control sample.
`unavailable` means the client could not verify the response. Check the
unfiltered NBA query first. The five qualifying 30-point player games must
also appear there, together with games from earlier rounds. A successful
response that ignores the round filter or returns a different travel season
is a mismatch. A travel sample checks availability, season and columns only. Verify coverage and miles separately.

Check the two 2027 NBA projection sources separately. Qualification requests
a Dec 25 player projection and the Dec 23 points grades. The captured grade
sample has a single after-tip cohort of 340. Reconcile any changed cohort
or count against the producer before updating the control. A missing grade sample still permits the partial player
view. Both controls must return usable rows before claiming source recovery.
They do not establish full-season completeness.

Basketball qualification also checks 12 source tables in sequence, with
one read per league and table. Each entry in `previewSources` records its
source, season, control type, HTTP status and state. The seven `capture`
controls use the 2026 men's and women's NCAA title games, Houston's 2026
preseason outlook, the 2026 NBA and men's college points leaders, and a
first-period player line from each of the 2025 NBA and 2026 men's college
split-box fixtures. Each asks for up to two rows to detect duplicate keys.
The five `sample` controls check a single 2026 row for the women's college
outlook, WNBA and women's college ranks, and WNBA and women's college
box splits. They verify selected columns, filters and basic metrics.
For the first-period box, all 13 scoring, shooting and other counting
fields must be nonnegative safe integers. Seconds may be fractional.
Both ranked feeds assign ties their mean place, so a half-rank can be
valid. SDV returns an explicit null continuation for these limit queries.
A passing sample cannot establish full coverage or player parity. See
`astro/test/fixtures/README.md` for capture provenance. Reconcile a
`mismatch` with the producer before changing a control. Keep the page
checks and release holds in place until the served data is verified.

For neutral games, `reversalSources.neutralScores` breaks down the subset
where two stable prior reads support the saved team order. `bySlot` means
the numeric scores agree in home/away order despite reversed team IDs.
`byTeam` means they agree for the same teams. Ties cannot distinguish the
two. Check the event and final with the source owner before any correction.
None of these games enter the matched calibration sample.

In the production evidence artifact, compare each route's `servedBuild`
with the expected deployment **and** the published `lastFullProduction.build`.
A null route build means the cards do not establish a single matching preview
build. A run artifact alone does not certify publication. Inspect `failed_cls`
and `failed_lcp` beside `runs` and `failed_runs` for NFL Trends, Conference
Paths and playoff formats. A trial can fail both metrics and counts only once
in `failed_runs`. A null metric count is unknown. Recheck intermittent failures
even when the median passes. Local runs do not grade LCP.

An `invalidVerdict` in the publication check means a malformed digest,
a missing or unknown grade field, a missing E10 stamp grade or a conflict
between the blocking grades and the reported outcome. Incomplete cards can
legitimately carry explicit null grades. When reviewing a promotion, refresh
the card and the index together if their check grades or route versions
differ. Extra version entries outside the listed routes also fail verification.

### College basketball prediction checks

For MBB and WBB, the tracker checks settled forecasts against one season of
completed games before displaying results. A game needs a matching final,
season, phase, home and away IDs, and points for each team. A disputed score
or missing final stays out of accuracy, calibration, margin errors and the
daily spread log. The projection remains visible with an unverified result.
If the schedule fails or is incomplete, the page withholds all final scores
and skips its page cache. The original forecasts and settlements stay in KV.

After two stable schedule and tracker reads, the qualification report shows
the same calculation under `collegePage`. Compare `held` against the team and
score conflicts and absent finals in `inventory`. Allow for the page cache
and ingestion delay. If `collegePage` is absent, check for changed reads,
missing evidence or clock anomalies. Verify disputed games with the source
owner before any correction. Never transpose a neutral-site forecast.

### Offline shell integrity

The worker verifies the SHA-256 digest of both installed assets. Serving a
challenge as HTTP 200 must never replace a valid offline copy. The two digests
also partition the shell cache from a previous deployment. Updating either file
requires reviewing its new contents and changing the matching constant in
`astro/public/sw.js`. From `astro/`, use the following to calculate the values.

```sh
node --input-type=module -e "
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
for (const file of ['public/offline.html','public/assets/img/web-app-manifest-192x192.png']) {
  const bytes = readFileSync(file);
  const input = file.endsWith('.html') ? bytes.toString().replaceAll(/\r\n/g, '\n') : bytes;
  console.log(file, createHash('sha256').update(input).digest('hex'));
}"
```

Run `npx vitest run test/pwa.test.ts` against the checked-in assets. Verify
installation, activation and offline navigation separately in a browser.

## Distinguishing missing feeds from delayed routes

For NFL props, compare the direct read with the catalog on both sides of the
probe and the NFL usage control. A stable catalog omission calls for publisher
confirmation. A listed table returning 404 calls for a route visibility check.
If the catalog changes or the control fails, repeat the probe before assigning
a cause. A readable feed alone does not establish redistribution rights.

For college coaches, confirm that the producer explicitly requested the new
season when both reads find prior teams but no current teams. Shared table
freshness cannot establish a publication date for an individual season.

The Worker logs one `purge-batch` summary per delivered purge batch. Recovered
messages count toward acknowledgements. Count acknowledged, retrying and
exhausted deliveries once each. Their combined count cannot exceed the
consumer's 100-message batch limit. The oldest age covers only observed
deliveries with valid timestamps. Compare retries and exhausted deliveries
with queue metrics and read back a public page separately to verify freshness.

For the same rollout, run `node scripts/check-football-delivery.mjs <full-sha>-<deploy-run> [purge-batch.json]`
from `astro`. The optional private input is one summary object from the consumer log,
without the log envelope, tags or records. Check its timestamp against the deployment
first. Acknowledgement covers only that batch. A different consumer revision,
exhaustion, retries or invalid counters keep the combined check open even if the
pages match. A missing log explicitly reports consumer delivery as unverified. With a valid log,
`visits` compares each sample with the consumer build and `states` compares it
with the target deployment. No live purge is sent.

New batch summaries contain the observation time in epoch milliseconds
(`observedAtMs`). The probe compares it to each navigation’s first byte and
the response’s `Age` in seconds. A visit before the receipt, an older cached
response or a hit with no valid age blocks confirmation. Inspect the clocks
before acting on a conflict. Dated checks require three distinct visits in order.
Both the receipt and mobile median checks require each timed navigation to start
after the prior visit’s largest paint and observation window. New mobile
samples also need 1.5 seconds of observation after the last largest paint.
`undated` means a legacy log supports only the
build comparison. `no-age` means a non-hit provided no age. Neither confirms
that a particular tag was purged.

A `readinessTimeout` excludes that visit from the median even if the page
eventually finishes loading. A failed probe reports the phase (setup,
navigation, visual readiness or measurement) without request details.

Keep the CFB and NFL samples separate. Inspect TTFB, response-to-paint, LCP type
and the cache result. Mixed cache states have no pooled median. UNKNOWN records
no recognized cache signal. Three matching visits are a spot check only.
Use `worstClsVisit` (counting from one) to inspect the worst visit even when
the median is low. Compare its `worstWindow` against `largestShift`. The highest-scoring group
of shifts can occur before or after the largest individual shift. The times
in milliseconds and affected areas help locate the interval in a trace.
Moving elements alone cannot establish the cause. If a challenge intervenes,
stop and ask the owner for a normal device trace.

## Verify disputed sources before a repair

Run these offline from `astro` using a private qualification report.

```sh
node scripts/check-college-holds.mjs /private/qualification.json
node scripts/check-coach-coverage.mjs /private/qualification.json /private/coach-run.log
```

- For held finals, the checklist also reconciles the schedule, winner impact and
  gamebook breakdowns when supplied. A conflicting book needs review even if
  the score change would preserve the winner. The checklist never changes a
  stored result. The tracker shows season counts and a reason beside each
  held game. Reversed home and away labels describe the schedule only.
  A missing final may reflect a delayed load. Neither establishes a winner.
- For college coaches, export the plain producer summary for each league
  from one explicit-season run. Include one line per league in the form
  `mbb coach_seasons YYYY: K of N carded teams kept a coach`. The producer
  needs source cards for that season and the preceding one. The 95% floor
  uses that run's carded denominator. The producer emits the counts before
  enforcing its gate, so compare the kept count with served rows and confirm
  the release identity and publication date separately. Exit 0 means matching
  counts, 1 means a discrepancy or missed floor, and 2 means insufficient
  evidence. Prior-year API team counts cannot establish this year's floor.
  The sdv-db season-products timer targets 16:00 UTC daily. The script
  processes NBA, WNBA, MBB and WBB in order for their live seasons. Check
  the actual league completion times before promising a publication date.
- For NFL props and coordinators, a stable unlisted route calls for publisher
  or catalog registration review. A listed 404 calls for a route visibility
  check. A changing usage control or target stamp invalidates the comparison.
  Check the NFL props publisher against the odds and ESPN schedule inputs
  for the proposed sdv-db `nfl_player_props` build. For coordinators, verify
  `coaching-staffs-data/data/nfl/coordinator_seasons.parquet`, then its
  first load and permitted audience. A catalog entry in source code does
  not establish that a caller can read the table. Keep tier exclusions intact.
- For the 2025 NBA split, check the historical `game_stints` build.
  The four NBA loaders take start year 2024 for the 2025 play-by-play,
  lineup, possession and schedule assets. The live-season run skips past
  years. Reproduce game `0052400101` with `nba_stint_rows`, `nba_box_events`
  and `game_player_box_splits` before checking the database partition.
  Period one for player `1627747` has 414 seconds and two points.
- When the captured NBA split is empty, the probe checks for other players
  in the same period, other periods or families in that game, then any game
  from the same season. A newer served season does not clear the missing
  play-in control. Check the Finals filter independently.
- The owner-only source panel identifies release access, asset lookup,
  download or file validation failures even when a cached cap sheet still
  renders. It does not fetch extra private reports. Check the redacted
  inputs and the authorized page separately to verify WAR rendering.
