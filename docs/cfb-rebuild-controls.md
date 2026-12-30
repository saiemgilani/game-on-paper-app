# CFB rebuild controls

Two shootout games had six unpriced attempts in the December 22, 2026 serving cut. The same feed also had an incorrect 34–27 score on the tying second-overtime field goal in Jacksonville State at Ohio. Recompute the games in full, including the possessions before the shootout. Filling null WPA values alone leaves an incorrect score and probability chain.

## Check the local candidate

Run `uv run --locked python -m tools.cfb_rebuild DIRECTORY` from `python/` with the following six Parquets from one frozen candidate. This command is offline and exits nonzero on any failure.

| File | Required material |
| --- | --- |
| `401858528.parquet` | UCLA at Michigan, 179 plays ending 18–16 |
| `401866418.parquet` | Jacksonville State at Ohio, 186 plays ending 29–27 |
| `401858308.parquet` | Stanford at California, 181 plays ending 28–44 in home–away order |
| `schedule.parquet` | Completed schedules for the exact 50 IDs in `tools.cfb_coverage.CONTROLS` |
| `story-summary.parquet` | The matching 50 rows of the candidate story summary |
| `story-periods.parquet` | The matching 135 period rows, including the overtime period in 401628333 |

Use `tools.cfb_shootouts.COLUMNS` for each processed game, including the integer `period` and play ID. Read the schedule and summary columns listed in `tools.cfb_rebuild`. Extract these controls from the proposed rebuild before publication. Keep the SDK revision, feed digests and release revision together. The controls certify this slice only.

The check compares every play ID, team perspective, finite WPA and EPA, and the change in win probability. It also checks the order, scores, direction of each attempt and continuity from the tying field goal through the final attempt. The intervening penalty in fourth overtime must leave win probability unchanged. The terminal win probability belongs to the winning home team even when the last attempt belongs to the visitor. Review the source before updating an identity digest.

Check regulation too. On play 40185852876, UCLA completed an eight-yard pass for a first down and Michigan's offside penalty was declined. SDK 601239e354 classified it as a penalty with 0.822527 EPA. The replay in `cfb_2026_ucla_replay.parquet` uses SDK 9b0a76eaa352 and the same UCLA input below. Only that play changed, to a pass reception with 1.314986 EPA. Both versions pass the shootout check. The combined control requires the reception without freezing the EPA model value.

The story check requires 42 partials, seven early finals and one full-length game. Compare the scheduled teams, scores, winner, loser and margin even for partials. For example, 302450005 shows 28–26 after three periods and finishes 31–32. Replacing the third period with the final would misstate both the score progression and the leader. The historical seasons are 2007 through 2013 and 2024. Preserve the rest of the rebuilt seasons and their story tables.

For a ranking sensitivity check, add `--season-file play_by_play_2026.parquet`. Supply the unmodified December 23, 2026 [season asset](https://github.com/sportsdataverse/sportsdataverse-data/releases/tag/espn_cfb_pbp) with 162,859 plays across 937 games. The command checks the complete file against `SEASON_SHA256` in `tools.cfb_rebuild`. Before changing that pin for a new cut, independently verify the release digest and the full retained play inventory. A projection or re-encoded file will fail.

The command compares retained IDs, order, periods and offensive teams for the three games before substituting 546 plays in memory. It reports the season file digest, loss leaders and ranks of 401874295199. The `scenario_only` result cannot certify a rebuilt season. Indiana's interception moved from 46th among scored WPA losses to 45th in this scenario. It remained eighth by EPA loss.

## Reproduce the regression fixture

The projected captures in `python/tests/fixtures/cfb_rebuild.json.gz` come from [sportsdataverse-py at 0c40ab50a5ca](https://github.com/sportsdataverse/sportsdataverse-py/tree/0c40ab50a5ca2247e138bf9e8fe853e8f5c57d21) and the December 22 SDV serving cut. Use these ESPN summaries from the SDK’s `tests/cfb/fixtures` directory with the corresponding released pregame inputs.

| File | Spread | Home favorite | Total |
| --- | ---: | --- | ---: |
| `shootout_attempts/401858528.json.gz` | 3.5 | false | 36.5 |
| `summary_401866418_trimmed.json.gz` | 1.5 | true | 48.5 |

Run `CFBPlayProcess` with the odds override and available spread, supplying each decompressed summary to `espn_cfb_pbp`. Use `run_processing_pipeline(fourth_down_probs=False, two_pt_probs=False)` and sort `plays_frame` by `game_play_number`. The two SHA-256 values in the control module cover the comma-separated numerically sorted play IDs without a trailing newline. These sets matched the independent serving API. ESPN score progression and team identities anchor the expected tail, so a newly calculated model can change the probabilities without requiring a fixture rewrite.

The separate `cfb_2026_stanford_replay.parquet` projects the same columns from [SDK 9b0a76eaa352](https://github.com/sportsdataverse/sportsdataverse-py/tree/9b0a76eaa352495305e72ec755608e08c8d0373e) using the [ESPN game summary](https://site.api.espn.com/apis/site/v2/sports/football/college-football/summary?event=401858308) captured December 23 (SHA-256 `4af28137f10da1a7596055a060838025a0811e7f0ea6b0174905feaeae7ee908`). The released spread is 2.5, California is the underdog, and the total is 55.5 with availability unknown. Preserve the original `cfb_2026_stanford.parquet` as a failing control. Check that Stanford keeps its 23rd point through the feed correction at 401858308407, then reaches 30 on 401858308448. An earlier replay reached the right final despite dropping the point for ten plays. The digest in `tools.cfb_play_controls` binds all 181 ordered plays to their teams and scores, independent of fitted probabilities.

For the historical rows use the summary and periods from `cfb_game_story(pbp, schedule=schedule)` on 5,577 captured plays with the corresponding 50 schedule finals. Project `SCHEDULE`, `SUMMARY` and `PERIODS` from `tools.cfb_rebuild`. Compute the two digests with `tools.cfb_coverage.read_digest` on the projected schedule and period rows, independently of the candidate. The comparison ignores row order and retains duplicates. Review upstream corrections, including the recorded −3 in Q2 of 282852229, before refreshing this baseline.

## After the coordinated release

Record the resolved sportsdataverse-py commit from the raw producer, season publisher and story builder, plus the raw processing stamp and input hashes. Verify the SDK revision against the existing raw pin before resolving a stale lock PR. A newer raw pin can already contain the correction. Rebuild using the same tested revision across all three. Keep release, database and deployment approvals separate. Compare the complete season with an independently processed copy using `tools.football_extremes`. Never publish a scenario as a season.

Separate missing story rows from a missing API column when reading the coverage report.
`missing_control_stories` lists scheduled replay controls without a summary.
`period_fields` counts absent keys and invalid values independently for every
served row. A zero row count cannot certify the schema. A null period count is
allowed outside the pinned controls, but every record needs the key. On the
Dec 25 API, game 401628333 had five periods and no `pbp_partial` column, while
302450005 and 272580024 returned no summary at all. Verify the producer output
and the API projection separately. A column refresh alone cannot fill missing rows.

After ingestion, run `uv run --locked python -m tools.cfb_coverage` with `SDV_AUTH_TOKEN`. It checks all three games using the deployed API, including string play IDs. Reconcile the play rankings, story marker projection and source timestamps. A correct marker on all controls does not imply full historical play coverage. Compare the visible games, including partial labels on 302450005 and 272580024 and no label on 401628333.

### Bind the comparison to an independent snapshot

Recompute the independent snapshot with this checker. It includes play data for up to five scheduled games with conflicting team identities per season. All conflicts still block the check. The December 23 serving cut showed three distinct cases.

| Games | Evidence | Producer follow-up |
| --- | --- | --- |
| 272510098, 312950333 | All 48 and 19 plays respectively lack both team IDs, EPA and WPA. | Find complete sources or retain an explicit coverage gap. Do not fabricate a story from the final score. |
| 312602572 | All 162 plays are priced and match the scheduled teams. The served story has no team IDs. | Regenerate the summary and periods, then check the 52–6 final. |
| 401677085, 401677093 | ESPN headers, play identities and stories agree on Coastal Carolina and Texas A&M as home teams. The schedule has the opposite assignments. | Reconcile the schedule with the headers. Preserve each team's points and verify the game pages. |

The coverage digest now includes the 2025 schedule and story inventory
and checks the play feeds for 401754622 and 401778314. Recompute the
expected digest from the independent snapshot before the next comparison.
A missing schedule entry is reported in `missing_control_finals`. An empty
play feed remains a failure even if its story reappears. The full schedule
gap count includes games outside model coverage. Check eligibility before
inferring how many stories the producer should build.

Use `fbs_participant` to triage missing stories among finals with an FBS
participant, including mixed-division games. A missing or invalid marker
belongs to the unknown counts. The schedule cohort is independent of model
eligibility and the full-schedule gate still applies. The two feed controls
require at least one play with both finite EPA and WPA on that row. Separate
counts on disjoint plays do not demonstrate paired coverage. Include
`fbs_participant` in the independent schedule projection when regenerating
the expected digest.

The API can cache freshness metadata. An unchanged timestamp alone cannot certify a release. Run the same coverage reads against an independently frozen, verified serving snapshot of the release and retain its `cut_sha256`. The digest covers every queried path and every response row, preserving duplicates and ignoring response order. Supply this expected value through `CFB_COVERAGE_SHA256` on the post-ingestion check. A mismatch discards the entire report. Without the expected digest the command emits diagnostics with `snapshot_matched: false` and exits nonzero, even if individual controls pass. Never take the digest from the live run under review as its own reference.

If a supplemental play sample times out or disconnects, the report marks that game as `source unavailable` and retains the conflicts. The incomplete run has no cut digest, sets `snapshot_matched` to false and exits nonzero. Retry before comparing snapshots.

## Recalculate sensitivity on the serving cut

To compare against the current scoring population, add
`--served CURRENT_PARQUET EXPECTED_SHA256` to the offline command with
`--season-file`. This explicitly enables read-only SDV queries using
`SDV_AUTH_TOKEN`. Supply the current season Parquet and its independently
verified release SHA-256, without a prefix. Keep the frozen season file
and all local play and story controls. The default command remains offline.

The tool compares all 546 projected plays against that frozen cut, checks
the identities of missing plays and the control plays below the target,
and repeats every query under the same revision markers. It also derives
the expected results for all eight queries from the verified release.
Discard the comparison if the controls changed, a read moved or the
serving responses differ from the pinned asset. The December 24 release
has 163,515 rows and SHA-256
`0de17225d25631bdb449b95a6fae4eb90a8532beac6a00dae222fa6eb7a1d8a7`.
Use a fresh independent digest when the serving data changes.
If `remaining_missing` is nonzero, other unpriced plays are outside the
replay and the conditional rank still covers only the scored population.
The conditional `worst_rank_if_missing_lower` places every remaining unscored
play below the target. This sensitivity bound assumes no other score changes.

The served ranking includes `lowest_game` and `lowest_value` for tracing the
most negative play. Compare `lower_sha256` between cuts to detect changed
play identities or values below the target even if its rank stays the same.

Read `rankings.served_scenario.rankings` separately from the archived
season ranks. The conditional rank subtracts the control plays below
the scored target and adds the replacements below it. On the December 24
SDV cut, Indiana moved from 46th to 45th in WPA. One already scored
play moved above the target. None of the six restored plays fell below it.
EPA stayed ninth, versus eighth on the December 23 archive. The regression
fixture `cfb_unpriced_tail.json` captures the seven relevant rows from
the served projection, including the field goal before the second shootout.

Even a successful comparison cannot clear the #574 hold. Run the independent
full inventory and historical checks. In particular, the December 24 SDV
cut still lacked plays and stories for 2025 finals 401754622 (59–12) and
401778314 (20–17). Confirm the missing feeds with the producer before a refit.

### Missing feeds and score checks

The coverage probe checks the play source for each pinned historical final
missing a story, regardless of its FBS flag. On Dec 26, all 42 such finals
had plays matching the scheduled teams, with EPA and WPA on all 4,482
plays. Check story generation and ingestion. Those prices alone do not
establish full game coverage. Retain the partial-game markers.

The probe also inspects up to five additional missing FBS-participant
stories per season, alongside the two 2025 feeds and team conflict samples.
`unsampled_gaps` counts gaps outside that sample. Inspect `source_samples`
for failed requests before drawing conclusions. The full schedule remains
the denominator. New requests change the digest, so verify the expanded cut
independently before pinning it.

For a complete review of the missing FBS stories, run
`uv run --locked python -m tools.cfb_coverage --inspect-fbs` from `python/`.
This checks up to 300 gaps across the audited seasons and stops if a season
would exceed the remaining budget. Every successful feed read is repeated
for stability. The full inspection checks a 15-minute budget between requests,
including the second pass. If the budget expires during a request, the
inspection stops after that request and returns no digest.
Keep the default sampled and full inspection digests separate.
On Dec 26, 202 of 255 missing stories had no plays, 11 had only unpriced
plays and 42 had plays matching the scheduled teams and both metrics.
Check the summary builder only for the last group. A priced play does not
prove full coverage or authorize a rebuild.

The ranking check also compares the target and more negative WPA values
against the starting offense and home probabilities. A matching delta alone
can hide reversed teams. Include these columns in independently pinned cuts.

For each missing metric, `missing_fields` shows which of EPA, WPA and the
two probability inputs are absent or non-finite. Stanford's full sequence
digest remains authoritative. On a mismatch, `score_differences` compares
the ten plays from 401858308407 through 401858308445 with the validated
23–14 replay. An empty list still requires checking the rest of the game.

`away_point_deficit` distinguishes two captured cases. The early replay
lost one point on plays 91–100. The Dec 26 serving cut lost it on all 93
plays numbered 91 through 184, ending 43–28 instead of 44–28. Play
numbers are not contiguous in the 181 captured rows. A range appears
only if the entire ordered path matches the reference after accounting for
that difference. Both cases fail the release check. A null range means the
discrepancy needs further investigation.

After the inventory check the probe repeats each distinct successful
query once, including season schedules, stories, supplemental play feeds
and cross-season controls. Page order can change. If any row changes, the
probe rejects the report even if the dataset timestamps are unchanged.
Rerun against a stable cut.

### Check a proposed 2026 repair offline

Use an independently recorded SHA-256 for the proposed full season and
the frozen December 23 baseline. Run from `python/` with the six controls
described above.

```sh
uv run --locked python -m tools.cfb_rebuild DIRECTORY --season-file BASELINE.parquet --verify-repair PROPOSAL.parquet SHA256
```

This checks that every frozen game/play pair is retained and all 546 replay
rows match the proposal on every projected field, including score, possession
and probability inputs. All other frozen games must keep their exact rows
and projected values. Only new games may add plays to the ranking. Duplicate
game/play pairs anywhere in the proposal invalidate the comparison. The final
`release_rankings` come directly from the proposed season after full
probability, EPA and identity checks. The earlier `scenario_only` result
remains the December 23 substitution experiment. The unrepaired December
24 asset fails the replay comparison, as expected.

Reconcile any removed plays with the owner before revising the baseline.
This check cannot detect a game absent from both cuts. Keep the independent
schedule, story, serving and refit checks in place.

## Cross-check schedule coverage

The served coverage check pins all 50 historical control IDs to their
captured seasons. Inspect `missing_control_finals` for games absent from
the schedule or no longer final. Check `misplaced_controls` for IDs that
appeared in another season. Either blocks the gate even if both the schedule
and story table dropped the same game and `without_story` is zero.
Verify the schedule cut before deciding which summaries need rebuilding.

The final schedule inventory uses four bounded ID ranges across all seasons
and includes the two 2025 feed controls. A missing, duplicate or re-keyed
game appears in `season_conflicts` with the expected and observed seasons.
The additional reads change the coverage digest. Capture and independently
verify a fresh cut before supplying `CFB_COVERAGE_SHA256`.

## Read the per-game repair list

The coverage report groups pinned controls under `control_repairs` by
the first unmet check. Check final schedule status and story presence
before comparing teams, scores, projected fields and period values.
A missing row cannot establish whether its marker would have been valid.
Use the separate source sample and period field checks for the next step.

The ranking report fingerprints missing rows as well as each scored tail.
If one query returns a play that qualifies for the other metric, the
second result must account for it too. This detects a stable omission
across the two queries. It cannot discover a play omitted by both.
Keep the full play-inventory controls and the missing-value rank bounds.

## Processor fallback for early feeds

When the served story is missing, the CFB processor now passes the
completed ESPN header as a one-game schedule to SDKs supporting that
argument. The final determines the winner. Periods and edges still end
where the plays stop. Older adapters retain their original behavior.
The partial story remains behind the existing preview flag. Run
`python -m pytest tests/test_cfb_story_final.py` from `python/` on both
the pinned and deployment SDKs. A processor replay does not restore a
warehouse row or prove the API serves the partial marker.

On the December 27 release (SHA-256
`7bb8b1d31ae417c9cbff7ab7a06916c10cc9b00596b457392bd401a02715f71b`),
all 546 control rows matched the served projection. Stanford had all
181 plays, with a one-point deficit on 93. The six missing WPA values
were split between UCLA at Michigan (two) and Jacksonville State at
Ohio (four). Substituting the three checked replays in memory across
164,683 plays in 948 games placed Indiana's interception 45th by WPA
loss and ninth by EPA loss. The published cut still gives 46–52 and
ninth. Keep the frozen December 23 baseline for the repair gate.

To reproduce the extended scenario, use the same six files described at
the top of this guide and the unmodified December 27 Parquet.

```sh
python -m tools.cfb_rebuild DIRECTORY --extended-season DEC27.parquet
```

To check a proposed repair against **both** inventories, add
`--season-file DEC23.parquet --verify-repair PROPOSAL.parquet SHA256`.
The extended check covers 1,824 more plays across eleven games. The
December 23 file is still required for repair verification. The two
scenario outputs identify their inputs by digest.

On a partial football story the game page checks that the quarters
cover the stated interval and add up to their running totals. A quarter
can carry a scoring correction. If the marker or the period rows are
inconsistent, the page tries the processor story.

The replay lists `rank_crossings` for each metric. Each play that crosses
the unrounded target contributes one position in either direction.
Those movements must reconcile the pre-repair scored rank to the full
replay. On December 27, only Ohio's tying field goal (401866418846)
moved Indiana's WPA rank, from 46 to 45. The six restored probabilities
added comparisons without crossing the threshold. No play crossed the
EPA threshold. `cfb_2026_ohio.parquet` projects all 186 original plays
from that pinned file using the control columns.

The game story checks now cover all 42 partial feeds, seven early
finals and one overtime game in the historical capture. The page falls
back to the processor if the API mixes game IDs across story tables.

## Two-cut rehearsal and producer checks

When both pinned season files are supplied, the rebuild command now runs an
additional in-memory retention check. It replaces the three replay games in
the December 27 projection and verifies the result against both baselines.
The expected additions are 1,824 plays relative to December 23 and zero
relative to December 27. This checks the columns in the ranking projection
only. A real release still needs its own digest and --verify-repair.

Run from python with the app environment.

    python -m tools.cfb_source drives RAW_CONTROL.parquet SEASON_CONTROL.parquet
    python -m tools.cfb_source served

Supply independent exports of games 272580024, 302450005 and 401628333 in
the drive check. Select DRIVE_COLUMNS with integer play IDs, string drive
IDs and floating point drive_pts. Each export must reproduce all 374 rows,
irrespective of order. Passing only establishes parity on those controls.
The checker cannot prove producer provenance. Retain both source revisions
and the export commands with the results.

The fixture cfb_source.json.gz contains the outputs of SDV Python revision
c92bd1b6bcb9963e35c7f0682f37813a5aafc6f9. For each game, sort the captured CFB
plays by game_play_number, apply football.drive_points.with_drive_points to
the input fields and select DRIVE_COLUMNS. Generate the six story tables
using cfb_game_story on the plays with the corresponding schedule row.
Read digests use canonical sorted JSON rows including duplicates. Serving
adds season, which is checked separately when present. Exact comparison
also flags new columns and numeric representation changes. Investigate
those differences before attributing a mismatch to gameplay.

On December 27 the first two games had no served rows in any frame. For
401628333 the periods and runs matched. The summary lacked pbp_partial,
the edges and performers differed, and the served moment identified
401628333104957801 while the pinned replay chose 401628333104999901.
Compare the play revisions before publishing either interpretation.

## Source attribution on December 27

The December 14 season files for 2007, 2010 and 2024 reproduce all 18
pinned story frames with the SDK revision above. The served command now
also checks exact play IDs, WPA and EPA, and checks the moment against
the corresponding play in the home perspective. Home and away IDs must
match the summary, and the offense must match the team credited in the
moment. All three play digests match. The served overtime moment has
WPA -0.28762805461883545 versus -0.2833290100097656 from that play.
See cfb_served_moment.json. The two partial games still lack stories.

For cfb_raw_drives.parquet, process the three ESPN game summaries using
CFBPlayProcess, join_participants disabled and both fourth-down and
two-point probability options off. Alias start.pos_team.id to pos_team_id
and apply the same drive projection to raw and season inputs. All 374
drive points agree. The raw replay of 302450005 differs on two home and
16 away score values. The drives check still fails on these differences.

The two-cut rehearsal counts added games and identifies every new loss
strictly worse than Indiana's. The 11 additions include only one such EPA
loss, 401874412619, and no such WPA losses. cfb_2026_extension.parquet
contains the December 27 projected columns for that entire game.

For the 2010 discrepancy append --score-replay 302450005.json to the
drives command with the ESPN summary. The season scores advance on
052, 077 and 094 before scoring plays 068, 078 and 095 respectively.
Deferring those changes reproduces the entire raw drive projection.
The command still exits 1 on the original disagreement. No source rows
or publication checks change. The scoring fixture retains only the
summary's scoring IDs, teams, quarters, clocks and totals.

The served check also compares play order, teams and score timing on
every control play. For the selected highlight, `moment_details_match`
compares the period, clock and play text with the same play ID. Check
these independently of the WPA and winner calculations.
The repair check reports the new games and exact plays moving each
competition rank relative to each frozen schedule. It independently
recounts the rank without additions before accepting the proposed file.
Every added play must include nonnegative integer scores on both sides.
This checks completeness. Confirm final scores with the schedule separately.

The served command separates missing frames from changed ones. Check
coverage_matches for the two partial markers, period counts and overtime
status. A passing result must repeat across both sweeps of all 24 pages
with stable publication metadata. A changing refresh requires a new check.
A failed first sweep returns its diagnostics without repeating it.
The cfb_served_stories fixture preserves the earlier response with two
absent bundles and the older overtime story. It makes no current claim.

The extra three pages are schedule finals. A partial summary must match
the official teams, scores and result. In 302450005 UAB led 28–26 when
the feed stopped but lost 31–32. The
[2010 school game notes, page 36](https://s3.us-east-2.amazonaws.com/sidearm.nextgen.sites/usf.sidearmsports.com/documents/2010/9/29/713903.pdf#page=36)
also confirm the scoring teams and post-conversion totals at 3:36 and
0:46 of the second quarter and 11:50 of the third. The score replay
checks each clock and quarter independently of the play identifiers.
For each preceding score, check the scorer, period and clock as well
as both totals. Play 079 records UAB's extra point with 0:46 left
in the second quarter and repeats the 21–12 totals on play 078.

The proposed-release report gives the nearest strictly worse and better
plays on either side of Indiana's unrounded value. The tie count includes
Indiana. In the December 27 projection six WPA values display as -0.32
to two decimals, but only one has the target's exact value.

### Recovery checks

- For stories compare `moment_comparison.served_id` with the play IDs at
  the largest absolute WPA. The IDs are strings to preserve precision.
  The two home-perspective WPA fields distinguish a changed value on the
  same play from a changed selection. Compare `served_winner_wpa` with
  `play_winner_wpa` separately. UAB led 28–26 when the feed ended but
  lost 31–32, so the winner's WPA has the opposite sign from home WPA.
  A repriced play can pass
  `moment_matches_play` and still fail `moment_is_leader`. A duplicate
  play ID cannot confirm either result. Equal magnitudes keep every
  candidate. When a single leader can be verified against the play
  digests, scheduled winner and pinned SDK moment, `expected_moment`
  shows the row to compare even if the served story is missing.
  This local reconstruction cannot satisfy the serving checks.
  A second sweep that differs identifies the affected query.
- For drives run the same score replay as rows are repaired. It now
  reports just the rows still differing within the three known windows.
  An aligned pair produces an empty list. Within a scoring window a
  partial correction can shift the scoring boundary, but a score that
  rises and then drops before the touchdown fails. Compare the previous
  scoring event with the pre-window score too. Keep conversion 079 even
  though it repeats touchdown 078's totals. Check all ten scoring events
  against the season in order. The score increase on play 108 belongs
  to FAU despite UAB starting on offense. Unrelated changes still fail
  and each export must independently satisfy the original digest.
- For Indiana retain the exact digest of the proposed repair. A failed
  comparison reports incompatible game or play key types before joining
  the proposed and frozen files. Otherwise it identifies the first
  missing or extra game and play ID,
  or the first changed row and its fields, on the retained projection.
  In an added game each ESPN play ID must begin with the game's ID,
  as in both archived seasons. A play copied from a frozen game could
  otherwise count toward the rank twice under different composite keys.
  Review `additional_scoreboards` against the schedule. These are last
  available scores. In the fourth quarter or later, a home WP of zero
  or one must agree with the team ahead on that snap. Confirm completion
  separately before treating a score as final. To require an exact match
  to a completed ESPN schedule cut, append
  `--repair-schedule cfb_schedule_2026.parquet SHA256` to `--verify-repair`.
  This checks the season, game set, both team IDs and both final scores.
  The December 27 [schedule](https://github.com/sportsdataverse/sportsdataverse-data/releases/tag/espn_cfb_schedules)
  (asset 951406468, SHA-256
  `c34b042ca7aed1d76129703ca78576cf02623a39f82cbf86ea782a3080c952ca`)
  matches all 948 projected scoreboards, including the 11 new games.
  A later cut needs a matching schedule and its own digest. Agreement
  with a schedule cannot establish full play coverage or publication.
  Correct the producing data before comparing the ranks again.
