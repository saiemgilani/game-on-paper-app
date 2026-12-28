# NFL usage monitoring

[NFL usage parity](../.github/workflows/nfl-usage.yml) runs daily at 07:19 UTC after the
last scheduled overnight ingestion poll. It checks the prior season through
September 14 UTC to avoid preseason-only boards. Use the season input to
check opening week earlier or revisit another release. A failed job is a
read-only alert. No build, publication or database operation follows it.

From the repository root with the read-only `SDV_AUTH_TOKEN` available,
run both checks even when one fails. The workflow runs them in independent
jobs. Each retries a changing snapshot once and rejects it if still unstable. `GH_TOKEN` for public GitHub requests
is optional locally.

```sh
(cd python && uv run --locked tools/nfl_usage.py 2026)
node astro/scripts/check-nfl-usage.mjs 2026
```

1. Compare the eleven published NFL usage Parquets with the same season
   served by the Data API. Each file must match its GitHub digest. Each
   response must be complete, with unique keys, matching schema and all
   values in agreement. `changed` counts common rows that differ in at least
   one field. `fields` counts mismatches per column. `ingested` is the API
   dataset timestamp across seasons. Use it for diagnosis only.
2. Independently reconstruct player credit totals and touch shares from
   counted games. Check the two credited teams against completed regular
   and postseason franchise games in the served schedule. This detects a
   missing final even when the season release and API agree. Missing and
   one-sided games get a raw source diagnostic for up to 16 games. It
   checks nested drive plays at a single nfl-raw commit. If the commit
   cannot be resolved, the diagnostic says so and the credit gap still fails.
   The monitor depends on the served schedule having recorded the final.

### Trace a game-level gap

For the 2026 controls, run `(cd python && uv run --locked python -m tools.source_trace)`
with the same read-only credentials. This checks the digest of the underlying
`adv_player_usage` file and compares each game, phase, team, player, opportunity
and touch count with the served snapshot, including preseason. Compare the
first 16 missing and changed game IDs with the credit and scoreboard reports
separately. A final that is already in the release but missing from the API
calls for an ingestion and serving review. Check the producer if a confirmed
final is missing from both. The release comparison alone cannot detect that case.

The same command checks team and opponent IDs, home and neutral designations,
distances, time-zone shifts and rest days for both CFB travel seasons
and the 2026 NCAA tournament games by score. Each line is independent.
Any discrepancy or unverifiable snapshot exits nonzero. A digest with HTTP 404
means to check catalog deployment, load state and route visibility. It does
not establish which one failed. Keep these diagnostics local.

The qualification report's `previewSources[].nextCheck` points separately
to derived ranks and box splits, empty seasons, access denials and the NBA
round parameter. The parameter hint requires a working unfiltered control
and the API's explicit unsupported-parameter response.

When the schedule itself might be behind, compare one Eastern game day with
the public ESPN scoreboard. Supply the NFL season separately for January games.

```sh
node astro/scripts/check-nfl-usage.mjs 2026 --day 20261225
```

The separate `scoreboard` record identifies public franchise finals missing
from the served schedule, still incomplete or assigned to different teams
or phases. Verify the schedule first, then repeat the credit checks after
the next load. A conflicting or unverified day exits nonzero. The daily
comparison cannot certify dates or games absent from the public feed, and
never adds a game to the official usage denominator.

With `--day`, raw checks cover public finals with a missing or incomplete
schedule entry first, then missing credit pairs, sharing one 16-game cap
and one raw revision. A `schedule` field in place of `missingSides` means
that the raw identity came from the public final. If the raw file already
has plays for a verified final, check schedule ingestion before diagnosing
missing credits. Conflicting team or phase assignments require independent
review. They cannot create a new raw target from the scoreboard.

On Dec 26 at 06:56 UTC the Dec 25 scoreboard showed 401873143 as final.
The served schedule and the raw file at `7bc3e4fab` were both still
nonfinal. Only 401873141 and 401873142 counted as missing credit pairs.

Only a stable snapshot produces individual gap records. `missingSides` identifies
which side lacks credits. The monitor compares the raw event ID, competition,
season, phase and both team assignments before suggesting a next check. For
example, the Dec 25 capture at `7bc3e4fab` still had 401873141 and 401873142
scheduled, even though the served schedule had both finals. A `raw scrape`
finding directs the source owner to check game status and play collection.
A matching credit-gap final with plays directs the owner to `credits and ingestion`.
The raw check requires first-quarter evidence and an End of Game marker
in the fourth quarter or later with both final scores matching the header.
An unverified span or score needs a source review, including for finals
with an unusual ending. Passing these endpoint checks does not establish
that every drive or credit is present.
A mismatched or unverifiable response requires independent source review.
These hints never authorize a refresh or change the failing coverage grade.

If the raw file still says scheduled or lacks plays, check the upstream
`nfl-raw` scrape. When raw plays are available, check the `nfl-data` build
for game credits and season publication, then the `sdv-db` ingest for all
eleven tables. Fresh finals may arrive between jobs. Recheck after those
jobs settle and compare the published digests before escalating a persistent
mismatch. A fresh timestamp alone does not clear a discrepancy.

## Reader-facing checks

For seasons from 2005, the player table result includes `views`. It checks
the app's 30-opportunity floor, projected fields, descending touch-share order
and 150-row limit against the same verified release. `wrong_rows` counts
incorrect identities or values among the rows returned. `wrong_ranks` counts
positions with the wrong share, including missing or extra positions. Rows
with identical shares may trade places even at the cutoff, but identities
must remain unique. The API supports one order key.

The profile probes check the leader, the cutoff and first excluded player
when present, plus a qualifier with multiple team stints when available.
All season rows for each sampled player must match, including unqualified
stints. Profile probes are bounded at four. The monitor checks origin reads.
Separately verify rendered pages using an entitled preview after the same
ingestion, since a stale page or teaser may differ from the origin response.

## Check a frozen producer correction before publication

Run from `python/` with no network or database credentials. Use two builds
from the **same** raw cutoff, with an independently frozen set of completed
ESPN summaries. A newer season download is a different experiment. Use immutable, isolated input directories.
The audit fingerprints the inputs before, during and after the comparison.
Record the raw and SDK revisions, season, expected game list and input hashes in the
rebuild handoff. Keep scheduled jobs and releases under the producer owner's
control.

```sh
uv run --locked python -m tools.nfl_rebuild 2026 BEFORE CANDIDATE SUMMARIES > audit.json
```

If the strict audit stops on the first difference, rerun the same command
with `--inventory` before the redirect and use a separate output file.
It counts added and removed identities and reports changes on shared rows
with a deterministic example per field. The diagnostic checks input hashes,
table keys and game membership, then exits 2 even for identical tables.
Invalid inputs stop the command. It does not verify gamebooks, season rollups
or rankings. Preserve the original audit failure until a fresh strict check succeeds.

Use `tables.adv_team_usage.completion_review` in the inventory to compare
both cuts against the frozen ESPN summaries. The report groups team games by
phase and includes unchanged differences. A reference count requires identical
team and passing-section C/ATT values plus the same number of receiving catches.
All three come from one provider. A match cannot authorize a correction.
Investigate `baseline_only`, `neither_matches` and `unavailable` alongside
candidate repairs. Reconcile the gamebooks and rerun the strict audit.

Each build directory must contain one `TABLE_YEAR.parquet` at its root or
under `TABLE/` for each of the 11 season boards and all 11 game tables listed
in `tools.nfl_rebuild.GAME_TABLES`. This includes drives, tackles, special
teams and team usage. A yardage correction cannot silently change another
statistic on a game row, even if two edits cancel on the season board.
Blocks, kickers, punters and returners can be absent from a game. For these
tables the audit checks both cuts against each other and rejects any game
outside the frozen schedule. Point SUMMARIES at the season directory of
`GAME_ID.json.gz` files. Confirm the frozen game list independently. This
audit cannot detect a game missing from all three inputs.

The audit checks each changed player credit against the team, player, stat
category, attempts or catches and yards in the box score. It reconciles the
group **deltas** by game. Group totals can include plays with no player
credit. Both sets of season rollups must match their respective game rows
after excluding preseason. Recompute rates from season numerators and
denominators, including the team totals for games in that player's stint.
Keep NFL SDK #1829's exact carry check. A box score including extra kneels
cannot authorize a correction to usage yards for a different set of rushes. Every other board must retain its identities,
games and non-EPA values. The report counts changed competition ranks for
qualified team-player stints (30+ opportunities, equal values tie). These
are sensitivity checks, including displaced players. They don't represent
the app's displayed sort order for every column.

Use `qualified_rank_rows` for each affected team and player, including corrections at the same rank and players displaced by another player's correction. Each metric lists the old and new rank and value. The counts in `qualified_rank_changes` and `qualified_value_changes` overlap when both changed.

For every nonzero `epa_max_abs`, inspect `epa_peak_rows` in the same table for the identity and values behind the maximum. Its identity is the table key from `tools.nfl_usage.BOARDS` in order, prefixed by game ID for game rows. Equal maxima use the first sorted key. Any EPA change still requires review.

- Exit 0 means the yardage checks passed and no other values changed.
- Exit 1 means an invalid comparison or a failed check.
- Exit 2 means the yardage checks passed but the report contains separate
  EPA drift. Review all nonzero counts and maxima with the producer. There
  is no automatic tolerance or release approval.

Archive the report with the input hashes. Repeat on the final coordinated
cut, get approval for publication, ingestion and rollback, then use the
live monitor above to check serving parity. This command never publishes.

### Receiver reconciliation

In the frozen inventory, a candidate completion count that disagrees with
the verified team box now includes a `receivers` diagnostic. Compare each
receiver's `box_receptions` with the number of `completion_ids`. Review
`other_target_ids` too, especially a scoring play marked incomplete or a
nullified touchdown. A null diagnostic means receiver evidence was missing
or inconsistent. Agreement with the play feed alone cannot settle a dispute.
Keep the release blocked pending gamebook adjudication and a new strict run.

The inventory also reports a `hypothesis` when a single play explains the
disputed receiver's catches and yards, team completions, attempts, receiving
yards, carries and rushing yards. The identified passer's individual C/ATT
must also agree after the change, including in multi-passer games.
A proposed rush must also reconcile that
runner's carries and yards. The deltas apply to the captured play totals.
The tool leaves the candidate and discrepancy counts unchanged. A null or
absent hypothesis means no unique explanation passed these checks.

The 273-game 2026 cut produced three hypotheses for gamebook review.

| Play | Evidence | Proposed usage change |
| --- | --- | --- |
| 4018729553001 | The scoring description records a pass to Saubert. He also recovered his own fumble. | Add one attempt, one catch and 13 receiving yards. Preserve the fumble. |
| 4018729583351 | At 0:00 the catch would advance Arizona to the SF 22. Play 4018729583396 instead repeats second-and-eight at the SF 26 to open the fourth. | Remove one attempt and Love's four-yard catch. His 21 carries for 90 yards already match. Check the clock before changing credit. |
| 4018730753980 | Mendoza gained a yard before throwing the illegal forward pass. The touchdown was nullified. | Remove one attempt and Nailor's one-yard catch. Add a one-yard rush for Mendoza, retaining the penalty. |

These checks use a single provider. Confirm the official scoring and review
each affected play's EPA, touches and board impact before rebuilding.

## Confirm the archive corrections independently

From `python/` with the usual read-only Data API environment, run
`python -m tools.football_release`. This checks the published bytes after
a producer run, independently of the current-season usage checks above.
The command exits 0 on matching controls, 1 on a known mismatch or 2 if
a comparison was unavailable. A matched archive does not certify the
current season, a model, or every game in a league.

The passing check covers all 625 lines in 268 games of the 2013 NFL
player box. It compares the exact identity and stat projection after
the seven-field layout fix and the rating corrections in
[nfl-data #159](https://github.com/sportsdataverse/nfl-data/pull/159) and
[#161](https://github.com/sportsdataverse/nfl-data/pull/161).
The projection includes season, phase, game, team, athlete, completions
and attempts, passing yards, touchdowns, interceptions and passer rating.
It excludes unrelated categories and adjusted QBR. A correct release has
all lines named and 586 empty ratings. The digest also detects swapped
values or dropped identities that preserve those counts.

The December 27 capture in `tests/fixtures/football_release.json.gz`
contains the projected original rows from the public
`sportsdataverse/sportsdataverse-data` release `espn_nfl_player_box`,
asset `player_box_2013.parquet`, SHA-256
`973bf474a0232bccc620809bf7b62aed3135b640e3183c09e899b9733fa0e717`.
It retains positional fields for the 23 previously unnamed passing lines.
The test rebuilds the expected projection from those rows and the NFL
passer-rating formula with the producer's display rule. Check individual
changes against original gamebooks before updating the expected digest.

The same fixture includes a matched 2007 EPA pair from each league.
See [the team EPA checks](team-epa.md) for the release and API comparison.

The check also matches both sides and phase of each of the 267
regular-season and postseason finals in the 2013 NFL ESPN schedule.
The extra six passing lines belong to the Pro Bowl (340126035, teams
35 and 36). Keep those lines in the digest while evaluating scheduled
coverage separately. All 534 scheduled sides were present on December
27 despite the passing layout defect.

`python/tests/fixtures/football_schedule.json.gz` contains the December 27
Data API projections selected by `tools.football_release.finals` from
`nfl/espn_schedule` (2007 and 2013) and `cfb/schedule` (2007). The EPA
samples for 270909013, 270916010 and 272440333 use the same day's
`adv_team` API and 2007 Parquet projections. A changed schedule digest
requires checking the new schedule against the original games before
updating the pin.

The passing gate now also verifies `nfl/espn_player_box` against the
same expected digest. This table uses ESPN game IDs. On December 27,
the API and release agreed on all 625 lines including the defects.
The 23 unnamed rows match the seven displayed labels and stat values
in ESPN's NFL summary box scores for nine games. Their seven labels
end in RTG, while the eight keys also include adjQBR. The
`passing` projection in `tests/fixtures/nfl_archive_controls.json.gz`
retains the ESPN game, team and athlete IDs, keys, labels and values. Verify
the layout separately from the rating formula because an RTG label
alone does not establish a valid passer rating.

## Local NFL comparison files

Run from python on the reviewed December 27 archive files. The output
directory must be new. All three inputs are SHA-256 pinned.

    python -m tools.nfl_archive_replay PLAYER_BOX_2013.parquet PBP_2007.parquet TEAM_BOX_2007.parquet NEW_DIRECTORY

The passing comparison restores the 23 positional lines and clears
inconsistent ratings. It retains 625 lines, including 586 empty ratings,
and must match the full corrected digest. The EPA comparison aggregates
44,607 plays by possession team using scrimmage, pass, rush and special
teams flags and checks the four sums for all 534 published team rows.
Game 270906011 has no credited possession teams and remains absent.
The test fixture nfl_2007_credit.parquet contains the play fields used
for that game and two complete controls, 270909013 and 270916010.

These are narrow local projections. The archive and API checks still
apply independently. Neither projection supplies missing game coverage
or decides which version of the historical credits to publish.
