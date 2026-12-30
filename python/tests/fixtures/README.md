# Paper Index oracle fixtures

`paper_index_oracle.json` (college) and `paper_index_oracle_nfl.json` (NFL) are
written by `python/tools/fit_paper_index.py` and never edited by hand. Each holds
the fitted weights, a `provenance` block, and 12 real holdout games with their
model inputs and the share the trainer computed at full weight precision. The
tests in `tests/test_paper_index.py` assert that `paper_index.py` reproduces
every share with its committed (4-decimal) weights, that the committed
constants equal the fixture's, that the provenance metrics still clear the
trainer's gates, and that the installed field-position curve matches the
fingerprint the weights were fitted against.

## Generator

From `python/`:

```bash
uv run python tools/fit_paper_index.py --league cfb
uv run python tools/fit_paper_index.py --league nfl --pbp-dir /path/to/espn_nfl/pbp
```

The trainer writes a fixture only when every gate passes (`GATES[<league>]`
plus the paired EPA-only rule `mean_delta + 2 * se <= 0`). NFL refits are on hold: the
second command prints the fit and writes nothing, whatever the gates say (the trainer's
docstring lists the test new NFL weights must pass). For college, then paste the
printed `WEIGHTS[<league>]`, `LEAGUE_PTS_PER_OPP[<league>]` and `IMPORTANCE[<league>]`
into `paper_index.py` (`test_importance_is_the_fits` holds `IMPORTANCE` to the oracle). `tools/paper_index_curve_sensitivity.py` produces the
`holdout_contamination.curve_sensitivity` numbers.

## Sources

| league | source | identity (in `provenance.seasons[<season>].input`) |
|---|---|---|
| cfb | `sportsdataverse-data` release tag `espn_cfb_pbp`, `play_by_play_<season>.parquet` | asset `bytes` + `updated_at` from the GitHub release API; all ten seasons' assets were updated 2026-12-14 (10:44–15:39 UTC), the rev 23 republish |
| nfl | `nfl-data` `out/espn_nfl/pbp/play_by_play_<season>.parquet`, the local build that is published as `espn_nfl_pbp` (rebuilt 2026-09-15 with sportsdataverse-py #495: `scoring_opp` keyed to `start.yardsToEndzone`, nflverse closing lines) | local file `bytes` + `sha256` |

`provenance.sportsdataverse` records the installed package version and git sha
(the processor whose EPA, success, explosiveness, havoc and drive fields the
inputs are built from), `provenance.fp_curve` the sha256 and five anchor points
of the bundled `<league>_field_position_ep.parquet`, and `provenance.fitted_at`
the UTC time of the run.

## Id dtypes

- `gameId` is a string, cast from the pbp's `game_id: Int64` (ESPN event id).
- Team ids in the trainer are cast to `Utf8` at the boundary (`pos_team_id`,
  `homeTeamId`, `awayTeamId` ship as `Int64`); the fixture stores only the
  aggregated inputs, keyed by side (`home` / `away`).

## Rows

Per-season accounting lives in `provenance.seasons`: `games_in_pbp` (distinct
`game_id` in the parquet), `after_join` (both offenses joined), `after_filters`
(ties dropped, both sides >= 20 scrimmage snaps, finite EPA), `games` (after the
ext-feature joins; the fitted rows), and for the NFL `non_franchise_dropped`.

| league | split | train games | holdout games | fixture games |
|---|---|---|---|---|
| cfb | train 2016-2023, holdout 2024-2025 | 6,657 | 1,902 | 12 (2024-2025) |
| nfl | train 2016-2021, holdout 2022-2025 | 1,615 | 1,137 | 12 (2022-2025) |

The NFL holdout was widened for power after the 2024-2025 holdout (n=570) failed
the paired EPA-only gate (mean -0.0141, se 0.0078); the trainer docstring
carries both runs.

## The cfb parity fixture

`paper_index_parity_cfb.json` is not a fit. `fit_paper_index.py --league cfb --score-shipped`
builds the same per-game panel from the pbp the release serves today and scores the
holdout with the SHIPPED `WEIGHTS["cfb"]` and `LEAGUE_PTS_PER_OPP["cfb"]`. The
no-opportunity fill is the shipped constant, not the rows' train average; the
provenance records that average beside it. The run also does the train/serve parity
check and picks 12 games the way the fitter does.

Why it exists: the release is republished in place, so the oracle records the rows its
fit read, while this fixture records the shipped weights on the rows the release serves
now. It lets sportsdataverse-py's end-to-end test (released pbp -> inputs -> share) run
on today's rows. It was first written when `espn_cfb_pbp` was rebuilt (assets updated
2026-12-03) after the 2026-09-07 fit and the refit on those rows was declined (no
measurable gain; ClaudeCowork `notes/2026-12-02-m-luck-review.md`). After the rev 23
republish (assets updated 2026-12-14) the cfb weights were refit on those rows and
shipped, and this fixture was re-scored with them.

On the rev 23 holdout (1,902 games) the shipped weights score Brier 0.0668, the fit's
own number at the 4-decimal weights, and the run re-checks every gate the fit had
(league gates and the paired EPA-only rule: mean -0.0263, se 0.0042, against an
EPA-only baseline at Brier 0.0930); it writes nothing when one fails. The provenance records the gates,
the EPA-only baseline, and how many holdout team-games took the neutral fill (17).
`test_parity_fixture_*` pins the fixture, and sportsdataverse-py pins the same
sha256 for its copy.

## Known gaps

- Ties are dropped (the target is "home won"); e.g. NFL 2022 loses two games
  (401437637, 401437880).
- The cancelled 2022 BUF–CIN week 17 game is not in the pbp at all (only their
  week 2 meeting, 401438007, exists), so nothing had to drop it.
- NFL Pro Bowls (ESPN team ids 31/32) are dropped by `FRANCHISE_ALLOWLIST`:
  400878708 (2016), 400999088 (2017), 401038851 (2018), 401131046 (2019),
  401326637 (2021); the ids are listed per season in `non_franchise_dropped`.
- The NFL 2005 season parquet is an 18-game stub and is outside both splits.
- Holdout contamination: the bundled NFL field-position curve (2016-2025
  drives) and the NFL EP model (1999-2025), and the college EP model
  (2004-2026 per its card), all span the holdouts; see
  `provenance.holdout_contamination` and the curve sensitivity run
  (NFL: train-only curve gives holdout Brier 0.1177 vs 0.1174).

- `nba_summary_401585607.json.gz`: ESPN NBA summary (ORL vs TOR, 2024-03-17, 450 plays), the same capture sdv-py tests `espn_nba_pbp` on; no pickcenter line, so the prior is home-court only.
- `wnba_summary_250603003.json.gz`: ESPN WNBA summary (`https://site.api.espn.com/apis/site/v2/sports/basketball/wnba/summary?event=250603003`,
  captured 2026-10-18, verbatim, gzip -9 -n): 2005-06-03, New York (ESPN 9) at Detroit (ESPN 3, abbreviation "TUL" in ESPN's data), 66-68,
  `format.regulation.periods` 2, one overtime (period 3), 459 plays, no pickcenter, not neutral. The pre-2006 halves game (spec §3.1, D14).
- `wnba_summary_401736325.json.gz`: same endpoint, `event=401736325`, captured 2026-10-18, verbatim: 2025-08-15, Seattle (14) vs Atlanta (20,
  home) at Rogers Arena, Vancouver, 80-78, `neutralSite` true, no pickcenter, four quarters, 391 plays. The neutral-site prior (D13).
- `nba_process_401585607.payload.json` regenerated 2026-10-18 on the sportsdataverse lock b4229f1c (sdv-py main, includes #900's
  `format` guard) through `test_nba_process_parity._body`: differs from 4298cacf only on sdv-py plan #1's 17 rebuilt running-score
  rows (`home_score` / `away_score` / `home_win_prob`) and `wp_delta` on them and the row after each (resolution R15; first at sequence 128, 26-24).
- `mbb_summary_401820775.json.gz`: ESPN men's college basketball summary
  (`https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/summary?event=401820775`, captured 2026-10-18, verbatim,
  gzip -9 -n): 2026-02-28, NC State (152) at Notre Dame (87), 90-96, two halves and one overtime (period 3), 466 plays, DraftKings line
  (NCSU -6.5), not neutral. The OT final.
- `mbb_summary_401744223.json.gz`: same endpoint, `event=401744223`, captured 2026-10-18: 2025-03-07, Old Dominion (295) vs Texas State
  (326, home) at Pensacola Bay Center (Sun Belt tournament), 64-61, `neutralSite` true, no pickcenter, 485 plays. The neutral prior (D13).
- `mbb_summary_401926140_live.json.gz`: same endpoint, `event=401926140`, San Diego State at UCLA read on 2026-12-29 (ET) while it was played, with
  5:39 left; the news, videos, broadcasts, standings and odds blocks are left out. The live lineups' tests (`liveStints`).
- `mbb_summary_401829457.json.gz`: same endpoint, `event=401829457`, captured 2026-10-18: 2025-11-23, Coastal Carolina (324) vs North Dakota
  (155, home) at Western Hall, 75-58 to CCU, neutral, no pickcenter, 538 plays; every ESPN play row carries the away team's score in
  `homeScore` (plan #1's neutral-site swap). The processor's repaired score.
- `wbb_summary_401805076.json.gz`: ESPN women's college basketball summary
  (`https://site.api.espn.com/apis/site/v2/sports/basketball/womens-college-basketball/summary?event=401805076`, captured 2026-10-19, verbatim,
  gzip -9 -n): 2026-03-07, UTEP (2638) at Louisiana Tech (2348), 87-91, four quarters and one overtime (period 5), 479 plays, no pickcenter,
  not neutral. The quarters-era OT final.
- `wbb_summary_401856459.json.gz`: same endpoint, `event=401856459`, captured 2026-10-19: 2026-03-15, CAA final, Hofstra (2275) vs Charleston
  (232, home) at CareFirst Arena, 56-68, `neutralSite` true, no pickcenter, 411 plays. The neutral prior (D13).
- `wbb_summary_400550784.json.gz`: same endpoint, `event=400550784`, captured 2026-10-19: 2014-04-05, WNIT final, Rutgers (164) at UTEP (2638),
  56-54, two halves, 355 plays, no coordinates; ESPN's last two rows read 54-54 and 52-54 (plan #1's un-re-based rows). The halves-era
  final; the processor serves the rebuilt 54-56.
- `wbb_summary_273130043.json.gz`: same endpoint, `event=273130043`, captured 2026-10-19: 2007-11-09, Stanford (24) at Yale (43), 100-44, two
  halves, 358 plays, no turnovers under any box key. The D12 game (turnover rates null before 2009).
- `nba_process_401585607.payload.json` moved with main's sportsdataverse lock f94d8cb9 (GOP #348), patched cell by cell through
  `test_nba_process_parity._body`: sdv-py plan #1's 17 rebuilt running-score rows (`away_score` / `home_win_prob`,
  `wp_delta` on them and the row after; first at sequence 128, 26-24) and 9 `start_game_seconds_remaining` values that lost a
  Float32 tail (2213.1001 -> 2213.1, the Float64 clock dtype). No other field moved.
- `nba_process_401585607.payload.json` moved with the sportsdataverse lock 353e42b2 (GOP BB-G29), patched cell by cell through
  `test_nba_process_parity._body`: sdv-py #1075 refit the NBA/WNBA in-game WP, so `home_win_prob` moved on 448 of 450 rows and
  `wp_delta` on 160; the last row still settles at 1.0. No other field moved. The payload's new `excitement` key is additive
  (`ADDED_IN_PR0`), checked in `test_basketball_route`.
- `{nba,wnba,mbb,wbb}_shot_quality_cells.json.gz`: the Data API's `GET /v1/<league>/shot_quality_cells?limit=5000` (sdv-db BB-D40,
  sdv-db #215), read 2026-11-10, the response's `data` array as written (`as_of` 2026-11-10; nba 1,293 rows, wnba 1,172, mbb 1,304,
  wbb 1,371), `json.dumps(..., separators=(",", ":"))`, gzip `mtime=0`. The league's as-of shot counts the processor prices every
  field-goal attempt against (`shot_cells.py`); seeded into its cache by `test_game_expected_payload.py`, never read live.
- `game_team_expected_api.json`: the Data API's `GET /v1/<league>/game_team_expected?season=<s>&game_id=<id>&limit=10`, read
  2026-12-28 (after sdv-py #1588 and #1589 redrew the rim; from the table behind the route, `row_to_json`), the `data` arrays keyed by league: wnba 2025 401736325, mbb 2026 401820775, wbb 2026 401805076 (two rows each, scored
  as of each game's own date). `test_game_expected_payload.py` checks the processor's counts equal them (but for one
  fast break of Atlanta's, `ORDER_SHIFT`) and its expected points sit
  within 5% (the cells above are a later as-of window). NBA 2023-24 is not built yet, so it has no rows here.

## cfb_extreme_plays.json

Selected fields from the December 19, 2026 CFB ESPN capture replayed at
sportsdataverse-py bd9bd8942eab. The full replay has 161,353 plays in 929
games. Keep the union of plays at or below the unrounded WPA or EPA of
401874295199, plus the first overtime and first Penalty rows ordered by
(game_id, id). Deduplicate and sort on that pair. The resulting 45 rows
preserve both ranks for this play only. They are not a full game history.
See [football checks](../../../docs/football-contracts.md) for the full replay.

## nfl_usage_stints.json

Both team stints for Tank Bigsby in the public espn_nfl_usage_players
usage_players_2025.parquet release, projected to the 15 leaderboard columns.
SHA-256 29c9b5911a08d7f284590035d9ab951a778db05fb27a132244d36aedd1ecff13.
Only the 66-opportunity stint qualifies. The profile must include both.

# Box function goldens

`box_goldens/` holds what the game page's box functions return on six real finals, saved by
`python/tools/box_goldens.py` and compared value for value by `tests/test_box_goldens.py`. Never edit
one by hand.

| file | game | holds |
|---|---|---|
| `cfb_400869270`, `nfl_401872922` `.json.gz` | the finals of `cfb_summary_400869270` and `nfl_summary_401872922` | `all_span_boxes`, `non_garbage_box` (null for the college game, which has no garbage time), `create_situational_stats` for the game and each window |
| the same two, `.plays.parquet` | the same | the modelled plays those functions read, so a new model does not move them |
| `nba_401585607`, `wnba_401736325`, `mbb_401820775`, `wbb_401856459` `.json.gz` | the finals of the `<league>_summary_*` fixtures | every frame of `game_page_frames`, without shot cells |

`sdv_py_sha.txt` is the sportsdataverse-py they were saved with. When a `uv.lock` bump changes an
output on purpose, save again and list the moved values in the pull request.

## nfl_air_yards_2026.parquet

What `nfl_air_yards.py` reads from release `espn_nfl_pbp`: the seven columns it needs, for three 2026 games: JAX at CLE
(401872922, the game of `nfl_summary_401872922`; 45 charted throws), 401872656 (57) and one of the preseason (401873271,
where `air_yards_source` is `espn`). Made on 2026-12-26 by running nfl-data's
`nfl_espn_build/native_air_yards.py` over the published `play_by_play_2026.parquet` and `model_pbp_2026.parquet`, since
the published file did not carry the NFL's numbers yet. Cut it again from the release once it does.
