# Football EPA history

The preview flag `team-epa-timeline` enables the link on each football team profile and the two chart pages.
Try [Alabama](https://gameonpaper.com/preview/charts/team-epa?team=333&from=2025-08-01&to=2026-01-31)
and [Kansas City](https://gameonpaper.com/preview/nfl/charts/team-epa?team=12&from=2025-08-01&to=2026-02-28).
Change the team and dates with the form. Choose lines with the checkboxes.
The table shows every value behind the lines even when a series is hidden.

A season spans July through June so the playoff games count with the preceding fall.
The range includes both endpoints in Eastern time and accepts up to four seasons.
Summation starts at zero and uses unrounded inputs as served. Offense, passing and rushing
come directly from the team's advanced box. Defense is the negative of the opponent's
offense. Net special teams is the difference in the two special teams columns.
There is no assumption that passing and rushing sum to total offense or that the
displayed units sum to the box's all-play EPA. No opponent adjustment is applied.

## Verify

The two `astro/test/fixtures/team-epa-*.json` files were captured on 2026-12-22 from the
SportsDataverse Data API. To refresh, request season 2025 with limit 10000 using the
column lists in [teamEpa.ts](../astro/src/routes/teamEpa.ts). Use CFB schedule and
NFL espn_schedule, retaining games with team 333 and 12 respectively. Keep both
adv_team rows for each matching game. The files contain only those selected columns.
Run `npm test -- teamEpa` in astro. A missing box excludes the entire game and is
reported beside the chart. Duplicate scheduled games fail the request.

With SDV_AUTH_TOKEN available, run `node scripts/check-team-epa.mjs --history` from
astro. This checks the 2007 seasons for Alabama and Indianapolis, including every
available cumulative value. Games 273210333 and 270906011 lack both team boxes
in the archived data. A gap produces exit 1 even if all available values agree.
When a game returns, its pair and all subsequent totals must also reconcile.
The preview lists excluded finals and their reasons without counting them as zero.

## Paper Index release check

The chart uses observed game boxes. It does not depend on a new model fit.
For [#574](https://github.com/saiemgilani/game-on-paper-app/issues/574), run the
following from python with SDV_AUTH_TOKEN supplied by the normal environment.

```sh
uv run --locked python -m tools.check_paper_index_refit --season 2026
```

Exit 1 means the release or trainer is not ready. Exit 2 means evidence is unavailable.
Review the final CFP result and get the final republish identity from the reprocessing
owner before rechecking. Use the exact reviewed `release` string, including the digest,
and an unmodified local copy of the corresponding `espn_cfb_pbp` asset.

```sh
uv run --locked python -m tools.check_paper_index_refit --season 2026 \
  --confirmed-release "$REVIEWED_IDENTITY" --release-file /path/to/play_by_play_2026.parquet \
  --expected-inventory "$REPLAY_INVENTORY"
```

Compute `REPLAY_INVENTORY` from the independently processed season with
`tools.check_paper_index_refit.play_inventory` on a Polars frame containing
`game_id`, `game_play_number` and `id`. Use the entire retained play set.
Play numbers may legitimately skip. The 2025 title game has 171 plays through number 174.

The check compares the bytes with GitHub's SHA-256, verifies WPA and EPA and
reconciles each released game's final teams and score with the schedule. For
2026 it also checks both shootouts, the declined offside on UCLA's reception
and the entire Stanford at California scoring sequence.
Reconcile inconsistent `drive.isScore` values within each team's drive.
A single true flag makes the trainer count the entire drive as scored.
For each scrimmage play, `EPA_success` must match strictly positive EPA.
An incorrect flag affects both success rate and the set of plays used
to calculate average EPA on successful plays.
On scrimmage snaps with a scoring opportunity, retain signed points
and resolve any missing values before the fit can count them as zero.
It requires all completed games with an FBS participant and the
championship. Reconcile any missing games and repeat after schedule ingestion.
The preflight rechecks the schedule before reporting success. For an approved
CFB fit or shipped-weight check, pass the preflight's `digest` (including
`sha256:`) to the trainer via `--reviewed-sha256`. The trainer requires this
for holdouts ending in 2026 or later. It verifies CFB input bytes on cache misses
and keys cached rows by digest, including when using `--pbp-dir`.
Keep the independent full-season comparison in the [rebuild procedure](cfb-rebuild-controls.md).

Two release fixtures in `python/tests/fixtures` project `tools.cfb_shootouts.COLUMNS`
from [espn_cfb_pbp](https://github.com/sportsdataverse/sportsdataverse-data/releases/tag/espn_cfb_pbp).
Use game 401769076 from the 2025 asset dated 2026-12-14 for `cfb_2025_championship`
and 401858308 from the 2026 asset dated 2026-12-23 for `cfb_2026_stanford`.
The championship fixture includes the trainer columns and the producer’s pass
and rush flags. Check explosive EPA at 2.4 or higher on passes and 1.8 or
higher on rushes before accepting a refit.
Keep Stanford as a failing control. It reports 28–43 against a 28–44 schedule final.
The corrected `cfb_2026_stanford_replay.parquet` checks 181 plays. Stanford keeps
its 23rd point at play 401858308407 and reaches 30 at 401858308448. Checking the
final alone misses a temporary score drop. See the [replay inputs](cfb-rebuild-controls.md#reproduce-the-regression-fixture)
for this fixture and `cfb_2026_ucla_replay.parquet`.

The trainer's CFB holdout currently
ends in 2025. Review its split before any fit, including any contamination of
the holdout by the field position curve. Exit 0 only establishes readiness for review.
Follow the [model registry](../CLAUDE.md#model-registry) for the gated fit, refreshed
oracle, shipped-weight scoring, both repositories' fixture pins and downstream parity.
Do not change weights or pins on the strength of a release timestamp.

The release check requires unique, chronological holdouts ending in the requested
season. Before applying performance gates, the trainer verifies that paired scores
use matching sample sizes and rules, have finite values and ordered intervals,
and reconcile to the Brier difference within the reported rounding precision.

## Locate a historical gap

Run `python -m tools.football_release` from `python/` with
`SDV_AUTH_TOKEN`. For the 2007 controls the script downloads the public
`adv_team_2007.parquet` releases under `espn_cfb_adv_team` and
`espn_nfl_adv_team`, verifies their digests and compares both teams with
the Data API. It checks games 273210333 and 270906011 plus the healthy
controls 272440333 and 270916010. A missing pair in both places calls
for producer review. A complete pair only in the release calls for
checking ingestion and the serving projection. After both pairs match,
repeat `node scripts/check-team-epa.mjs --history` from `astro/` to
verify schedule inclusion and the cumulative totals independently.

The release check now compares both sides of **every** scheduled 2007
regular-season or postseason final in the NFL and every such CFB final
with an FBS participant. The original four controls stay in `games`.
Use `failures` for the full list of game IDs grouped by cause.

On December 27, 701 of 792 CFB pairs matched. The other 91 were absent
in both feeds. In the NFL, 230 of 267 pairs matched, 270906011 was
absent, and 36 pairs had different values in the archive and API.
Reconcile these separately before using the historical totals. The
check does not assess games outside these schedule cohorts.

## Reconcile a disputed EPA split

`python -m tools.football_release` lists each disputed field with its
game, team, archive value, served value and sign change. Compare the
ESPN-keyed `nfl/espn_pbp` feed with `espn_nfl_pbp` for these games.
The NFL 2007 December 27 controls reproduced all 38 differences across
36 games, including six sign changes. The totals differ for 22 rushing,
14 passing, one scrimmage and one special teams measure. Of those 38,
35 reflect changes in credited plays alone, two reflect changed play
values alone and one involves both. This establishes how each total
was computed. It does not determine which producer version to ship.

`python/tests/fixtures/nfl_archive_controls.json.gz` contains the
reconciliation projection. The two sources had the same 6,035 play
IDs across the 36 games and 270906011. That scheduled final has 28
plays, all unpriced. The public `play_by_play_2007.parquet` SHA-256 is
`aed7a2c9c5ec76737543d689fa1a543d79fc1adcde4b264f9394b95471150e6b`.
Each EPA entry lists game, team, measure, archive sum, served sum and
the plays contributing to either sum. Each play lists ID, both credit
flags and both values (archive then served). Use scrimmage plays for
offense, with the corresponding pass or rush flag for each split, and
`sp` with `EPA_sp` for special teams.

## Independent replay on December 27

The optional --nflverse WEEKLY_2013 PBP_2007 arguments to
tools.nfl_archive_replay require the pinned nflverse-data release files
stats_player/stats_player_week_2013.parquet and pbp/play_by_play_2007.parquet.
The fixtures nfl_2013_passing and nfl_2007_opener contain just the compared
fields. nfl_2013_game_ids comes from the ESPN player archive. The 619 mapped
passing lines match by game and player, including duplicate counts, over
completions, attempts, yards, touchdowns and interceptions. Six Pro Bowl
lines lack a weekly game mapping. Check their teams, players and ratings
against the original ESPN box in nfl_archive_controls.json.gz. The derived
play table splits Brees and reverses team assignments for this exhibition.

To reproduce nfl_2013_passers.csv use SDV's nfl-offline1218 cut a72066a9
of espn/pbp/play_by_play_2013.parquet and model_pbp/model_pbp_2013.parquet.
Join on nflverse game and the numeric play suffix after ESPN's nine-digit
game ID. Require identical short names and non-null IDs on both sides.
Discard three name conflicts. The 19,972 matching passes establish 86
pairs. For ESPN athlete 9646 use the same rule on 234 rushes. Keep each
pair's first witness sorted by ESPN game and play ID and the match count.
All 87 pairs are one-to-one. The weekly comparison excludes ratings.

For game 270906011, ESPN core has 29 first-quarter rows and the archive
has 28. The nflverse game 2007_01_NO_IND has 178 rows through a 41–10
final. The first touchdown between plays 616 and 658 is 638 in ESPN and
3525 in nflverse. Preserve source order. The comparison writes a local
crosswalk with 150 unpaired rows and no EPA. Reprocessing needs the model
owner to reconcile the source and credit rules before filling either box.
The 28 ESPN plays start with pass 0057 and run through kickoff 0674.
They match consecutive nflverse rows immediately after plays 1 and 35.
Check the first score in order. Indianapolis ran at 0–0, passed for a
touchdown and kicked the extra point. New Orleans received at 7–0.

Add --opener-model model_pbp/model_pbp_2007.parquet from the same cut
to compare the 172 model rows by play, quarter, score and priced team.
The timeout flags must cover the six standalone timeouts and the
New Orleans pass on play 3370. Only the six standalone rows, each
with zero EPA, are excluded from the 178 rows. Before dropping each one,
check its two neighboring play IDs and confirm the quarter and both
scores match the preceding play.
Two end markers are unpriced and play 1 has zero EPA without possession.
The model-only file sums all priced team rows, including special teams.
The two input files each supply running home and away EPA totals for
all plays, passes and runs. The tool recomputes all six fields in order
in each file. Seven paired EPA values have opposite signs, three for
Indianapolis and four for New Orleans. Net Indianapolis EPA is 31.2863
in the model and 28.5827 in nflverse. The two columns in the isolated
ledger distinguish the sources. The crosswalk remains free of EPA.
The ledger lists all seven play IDs and the largest absolute difference
per team. Those largest gaps occur on 950 for Indianapolis and 3370 for
New Orleans. Both are passes with negative EPA in both models. Sign
changes alone do not identify the largest credit differences.
Never substitute those totals for the four ESPN box splits.

For the exhibition, add `--exhibition PLAY_BY_PLAY_2013 ESPN_SUMMARY`.
Use the ESPN PBP path from the same cut and a saved
[ESPN 340126035 summary](https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=340126035).
The fixtures project the 167 plays and the six passer and 20 receiver
identities, labels and totals. On play 049 the direction is attached to
Brees's name. On 191 the feed credits a loss of eight to the Rice 34.
The following snap in the same drive starts at the Sanders 34. Using
that spot yields a gain of 24, matching both Gordon's longest catch and
his six catches for 66 yards. Smith then has 116 yards on 9/22.
[The 49ers' recap](https://www.49ers.com/news/morning-tailgate-eric-reid-alex-smith-win-for-rice-12524708)
independently places Smith on Team Rice with that passing line.

The [NFL Record & Fact Book, 2014 Pro Bowl summary](https://static.www.nfl.com/image/upload/league/apps/league-site/media-guides/2024/2024_Record_and_Fact_Book_incl_Supplemental.pdf#page=737)
independently confirms the 24-yard Smith-to-Gordon gain from Rice's 42.
It describes the later Jeffery catch as 12 yards. ESPN records 14 on
play 194, consistent with the next snap at the 20 and Jeffery's 22 total.
The [Chicago Bears recap](https://www.chicagobears.com/news/forte-jeffery-marshall-win-pro-bowl-12521469)
confirms Jeffery had two receptions for 22 yards for Team Rice.
The new exhibition-2013-spots.parquet compares each reviewed catch with
the next snap on the same drive. Jeffery advanced from 30 to 22 yards
from goal on play 046 and 34 to 20 on 194. The two gains reconcile
Chicago's total. Keep the NFL's 12 in the recap column and retain
ESPN's 14 pending the original play-by-play gamebook.

The comparison keeps the ESPN box team and the opposing drive team in
separate fields and identifies yardage before and after the spot review. It checks every attempt and completion against the drive
team and each passer and receiver total. Repeated passing lines for
one athlete fail even when both totals agree. Do not add a play for skipped ID 192
or change the original passing projection.

The 2013 exhibition feed names receivers on 44 of Rice's 54 throws
and 28 of Sanders's 34. The box lists 52 and 30 targets respectively.
Count both full names on completions and abbreviated names on missed
throws. Each receiver needs at least that many targets and the team
cannot exceed its passing attempts. Compare the 20 receiver rows in
`exhibition-2013-targets.parquet` against the captured box. Eight Rice
targets and two Sanders targets have no named play. These are differences
in counts. Leave all 16 unnamed throws unassigned until the gamebook
resolves them. Use `exhibition-2013-unnamed-attempts.parquet` to look up
each play by ID, drive, passer and interception status. Rice has ten
candidate plays and Sanders has six. Do not equate interceptions with
untargeted throws.

For the 2007 opener, the crosswalk also reconstructs both scores on all
178 nflverse rows from `td_team`, `field_goal_result` and `extra_point_result`.
The fixture adds these three columns from the same pinned play file.
New Orleans scored on a fumble return at play 950 and Indianapolis on an
interception return at 3925. Neither changes the team in possession at
the snap or authorizes transferring model EPA to ESPN.

The Paper Index trainer and preflight now use the same chronological
split check, including a continuous training range as reported in the
fit metadata. The 2026 refit remains on hold.

The Paper Index preflight reads the trainer's base and extended fields.
A play inventory alone cannot distinguish a ranking projection from
a fit input. Check scrimmage possession, both teams and complete binary
feature indicators before requesting review of a final release. Reject
snaps marked as both passes and rushes. Some plays, including fumble
recoveries, legitimately carry neither flag.

Count each game's scrimmage plays by home and away team. Missing or
unexpected team IDs identify a release problem. Review
`below_trainer_play_floor` for games the existing trainer would
exclude for low volume. This list is informational. Null means that
coverage could not be established, while an empty list means no
exclusions from that filter.

The trainer derives starting field position from the first scrimmage
row in each team drive. Keep that play first within its drive in the
released Parquet. Reversing plays can leave the sorted play inventory
unchanged while moving the starting field position. Check missing drive
IDs, missing Boolean drive flags and invalid first yard lines at the
producer before considering a refit.
