# Football preview release checks

From `astro`, run `node scripts/check-football-contracts.mjs` with `SDV_AUTH_TOKEN` supplied by the normal secret store.
This read-only check calls the production Data API directly. It bypasses the app's caches and compatibility reads.
Run it before promoting the four football previews below or removing the Luck fallback (`cfb-luck` is public since 2026-12-22). It does not need an admin session.

Each output line gives the flag, sample identity, HTTP status, OpenAPI registration (`listed`), dataset timestamp
(`ingested`) and sample result. The check exits 1 if a stamp is missing, a sample fails or either Luck season fails
parity. An unlisted path with a 404 and no ingestion stamp calls for release investigation. Verify producer output,
catalog registration, first load and the deployed API independently. A 404 alone cannot localize the failure.

| Flag | Release requirement |
|---|---|
| `cfb-luck` | Publish sdv-db #442's fifteen selectable fields. Compare unprojected and projected responses for all 136 teams in 2025 and 118 in 2004. Both must also match the independent parquet extracts for the board's rates, ranks and identities. Preserve nulls for zero opportunities. |
| `cfb-player-war` | Verify the first load and API after sdv-db #439. Confirm the 2025 passer and 2026 receiver have both passing and total WAR. A successful empty result can describe an unrated player. A missing endpoint degrades the page. |
| `nfl-team-breakdowns`, `nfl-special-teams-phase` | Verify sdv-db #433, the initial backfill and deployment. Test 1999, 2025 and 2026 on both endpoints. Require all projected fields, even nullable ones. |
| `nfl-props` | Verify actual market lines on game 401873094. Require at least one mapped athlete with a supported stat and finite line. Model projections cannot stand in for market lines. Confirm the rendered panel in an authorized Pro session. |

The Luck preflight makes two large full-season reads, so it runs on demand. `fullMatches` checks the independent
oracle. `matched` additionally requires a complete selectable response and agreement across all 15 fields.
A passing fallback alone never clears the alert. If data is republished, review any oracle drift against the dated
release before refreshing [captured fixtures](../astro/test/fixtures/README.md#cfb-luckjson).

After the checks pass, run the standard evidence workflow on the deployed version. Confirm browser results, access
gates and review decisions independently. This script never changes flags or publishes cards.

## Auditing season extremes

From `python/`, compare two complete Parquet captures for the same game set.
Each argument accepts one season file or a folder with one Parquet per game.
Keep captures outside Git. Pin the source revision and game list before
running, then compare the reported game and play counts with that list.

```sh
uv run --locked python tools/football_extremes.py /data/replay --reference /data/release.parquet --target 401874295199
```

The denominator includes every play in the supplied cut, including overtime
and penalties. No-play corrections count as recorded. Missing values, duplicate
identities, a missing target and inconsistent probability changes stop the check.
A changed reference comparison also exits nonzero. This is the starting
offense's WPA in probability units, including on a turnover. Rank is one plus
the count of strictly lower values before rounding. The page's Big Plays and
Most Important Plays panels instead order one game by absolute impact.
Do not recompute EPA from the two EP endpoints alone. Penalty attribution can
change a play's reported EPA.

For a regression, match the play IDs to the original ESPN summary and the
processor response. Check nullified plays, scoring corrections and possession
before comparing the API and rendered row. Compare the same game generation
and note any settled copy. Neither Parquet proves the current page rendered
that revision. The pinned Indiana–BYU interception (401874295199) ranked
37th by WPA and seventh by EPA on the December 19, 2026 CFB replay.
A new final or correction can legitimately change those ranks.

## Auditing NFL halftime WPA

Use the [native model release](https://github.com/sportsdataverse/sportsdataverse-data/releases/tag/nfl_model_pbp)
and its GitHub asset digest. From `python/`, run the local check before and
after replaying the same ordered inputs. Omit `--candidate` for a single cut.

```sh
uv run --locked python -m tools.nfl_halftime 2026 /data/model_pbp_2026.parquet \
  --digest "$RELEASE_DIGEST" --candidate /data/replay/model_pbp_2026.parquet
```

Keep file order. Play IDs can be out of sequence. At `END QUARTER 2` the
model fills WP from the Q3 kickoff, while `posteam` can still name the Q2
offense. Use `home_wp` or `away_wp` for the desired side. Never attribute
the marker's `wp` by joining it to `posteam`.

On the December 23 UTC cut, 86 of 145 named 2026 markers had this mismatch.
All 224 games had zero marker WPA. Each credited Q2 play agreed exactly with
the change to the kickoff WP from that offense's perspective. The other 58
games ended the half with an uncredited kneel. The JSON lists conflicting
labels separately from failed checks. Fixing a label alone preserves parity.

Exit 1 means an invalid boundary, a new label mismatch, or changed play
credit or context in the replay. Exit 2 means the inputs could not be
verified, including a changed ordered inventory. A pass covers only the
supplied games and halftime transitions. Verify game coverage against the
independent schedule and check ESPN usage releases separately.

## Checks that depend on producer timing

- Before clearing `game-story-partial`, recheck the 2007–13 and 2024 CFB
  story rebuild against the 42 known candidates. The 2024
  `cfb/game_story_summary?season=2024&select=game_id,pbp_partial&limit=10000`
  projection returned 400 on December 22. Verify the deployed snapshot,
  true and false samples and the existing score-based fallback separately.
- The cumulative EPA history check is in [preview release checks](preview-release-checks.md).
  Reconfirm the five series against game totals before closing #147.
- For #574, the settled-game display fix shipped in #583, the revision 23 refit in #848 and the SDK port in sportsdataverse-py #1661. For the next annual fit, check the previous season first. The December 23 API and release lacked play rows for completed 2025 finals 401754622 and 401778314. ESPN summaries had scoring plays but no drives. Seek an independent complete capture before refitting.
- Run `uv run --locked python -m tools.check_paper_index_refit --season 2026`
  in `python/`. Wait for the championship and confirmation of the final
  reprocessed play-by-play release. Before reporting readiness the preflight
  rechecks both schedule and release metadata for concurrent changes. Rerun
  against the new capture on drift. Review the training split before any fit.
  An accepted refit requires matching SDK weights, parity fixture and both pins.
