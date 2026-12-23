# CFB rebuild controls

Two shootout games had six unpriced attempts in the December 22, 2026 serving cut. The same feed also had an incorrect 34–27 score on the tying second-overtime field goal in Jacksonville State at Ohio. Recompute the games in full, including the possessions before the shootout. Filling null WPA values alone leaves an incorrect score and probability chain.

## Check the local candidate

Run `uv run --locked python -m tools.cfb_rebuild DIRECTORY` from `python/` with the following five Parquets from one frozen candidate. This command is offline and exits nonzero on any failure.

| File | Required material |
| --- | --- |
| `401858528.parquet` | UCLA at Michigan, 179 plays ending 18–16 |
| `401866418.parquet` | Jacksonville State at Ohio, 186 plays ending 29–27 |
| `schedule.parquet` | Completed schedules for the exact 50 IDs in `tools.cfb_coverage.CONTROLS` |
| `story-summary.parquet` | The matching 50 rows of the candidate story summary |
| `story-periods.parquet` | The matching 135 period rows, including the overtime period in 401628333 |

Use `tools.cfb_shootouts.COLUMNS` for each processed game, including the integer `period` and play ID. Read the schedule and summary columns listed in `tools.cfb_rebuild`. Extract these controls from the proposed rebuild before publication. Keep the SDK revision, feed digests and release revision together. The controls certify this slice only.

The check compares every play ID, team perspective, finite WPA and EPA, and the change in win probability. It also checks the order, scores, direction of each attempt and continuity from the tying field goal through the final attempt. The intervening penalty in fourth overtime must leave win probability unchanged. The terminal win probability belongs to the winning home team even when the last attempt belongs to the visitor. Review the source before updating an identity digest.

The story check requires 42 partials, seven early finals and one full-length game. Compare the scheduled teams, scores, winner, loser and margin even for partials. For example, 302450005 shows 28–26 after three periods and finishes 31–32. Replacing the third period with the final would misstate both the score progression and the leader. The historical seasons are 2007 through 2013 and 2024. Preserve the rest of the rebuilt seasons and their story tables.

## Reproduce the regression fixture

The projected captures in `python/tests/fixtures/cfb_rebuild.json.gz` come from [sportsdataverse-py at 0c40ab50a5ca](https://github.com/sportsdataverse/sportsdataverse-py/tree/0c40ab50a5ca2247e138bf9e8fe853e8f5c57d21) and the December 22 SDV serving cut. Use these ESPN summaries from the SDK’s `tests/cfb/fixtures` directory with the corresponding released pregame inputs.

| File | Spread | Home favorite | Total |
| --- | ---: | --- | ---: |
| `shootout_attempts/401858528.json.gz` | 3.5 | false | 36.5 |
| `summary_401866418_trimmed.json.gz` | 1.5 | true | 48.5 |

Run `CFBPlayProcess` with the odds override and available spread, supplying each decompressed summary to `espn_cfb_pbp`. Use `run_processing_pipeline(fourth_down_probs=False, two_pt_probs=False)` and sort `plays_frame` by `game_play_number`. The two SHA-256 values in the control module cover the comma-separated numerically sorted play IDs without a trailing newline. These sets matched the independent serving API. ESPN score progression and team identities anchor the expected tail, so a newly calculated model can change the probabilities without requiring a fixture rewrite.

For the historical rows use the summary and periods from `cfb_game_story(pbp, schedule=schedule)` on 5,577 captured plays with the corresponding 50 schedule finals. Project `SCHEDULE`, `SUMMARY` and `PERIODS` from `tools.cfb_rebuild`. Compute the two digests with `tools.cfb_coverage.read_digest` on the projected schedule and period rows, independently of the candidate. The comparison ignores row order and retains duplicates. Review upstream corrections, including the recorded −3 in Q2 of 282852229, before refreshing this baseline.

## After the coordinated release

Use the same tested SDK revision across the raw producer, season publisher and story builder. Keep release, database and deployment approvals separate from this check. Compare the complete season from the candidate and an independently processed copy before publication using `tools.football_extremes`. Do not publish a two-game replacement as a season.

After ingestion, run `uv run --locked python -m tools.cfb_coverage` with `SDV_AUTH_TOKEN`. It checks both games again using the deployed API, including string play IDs. Reconcile the play rankings, story marker projection and source timestamps. A correct marker on all controls does not imply full historical play coverage. Compare the visible games, including partial labels on 302450005 and 272580024 and no label on 401628333.

### Bind the comparison to an independent snapshot

The schedule query now includes both team IDs. Recompute the independent snapshot with this version of the checker. In the December 23 cut, 401677085 and 401677093 had reversed home and away identities in the 2024 stories. Reconcile the side assignments against the game header before releasing. Both teams had the right scores when matched by ID.

The API can cache freshness metadata. An unchanged timestamp alone cannot certify a release. Run the same coverage reads against an independently frozen, verified serving snapshot of the release and retain its `cut_sha256`. The digest covers every queried path and every response row, preserving duplicates and ignoring response order. Supply this expected value through `CFB_COVERAGE_SHA256` on the post-ingestion check. A mismatch discards the entire report. Without the expected digest the command emits diagnostics with `snapshot_matched: false` and exits nonzero, even if individual controls pass. Never take the digest from the live run under review as its own reference.
