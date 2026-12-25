# Football release triage

From the Python directory, run the standard frozen audit first. If it fails on
the first unexpected field, retain its failure and use the same input paths.

```sh
python -m tools.nfl_rebuild 2026 BEFORE AFTER SUMMARIES
python -m tools.nfl_credit_review 2026 BEFORE AFTER SUMMARIES
```

The second command is offline. It reports changes to carries, receptions and
yards, new and removed identities, team touch denominators and plays marked
both sack and pass attempt. It always returns 2 for a diagnostic, 1 for invalid
inputs. Check the hashes against the frozen cut before comparing reports.
Each `team_touch_edits` entry pairs the team's change with the changed player
lines from that game. Read each line in `touch_fields` order. An absent player
has a null line. A null `unexplained_delta` means a whole team is missing on
one side. Zero means the arithmetic reconciles. Verify the individual
credits against the box even then, since both cuts can agree on a bad credit.

A kneel difference explains a comparison but never authorizes an edit. A
missing individual line includes unassigned team rows. Review removed rows
separately. Confirm final replay text, player IDs and box counts before asking
the producer to rebuild. Repeat the full release audit on a corrected cut.

For CFB run `python -m tools.cfb_coverage` with read-only SDV access.
The worst rank assumes only missing values change and all fall below the
target. Use the listed game and play IDs for a producer replay. An unknown
partial label requires the story projection and historical source review.
Neither a score match nor an empty play list certifies complete coverage.

In the [offline ranking scenario](cfb-rebuild-controls.md), review
`rankings.control_changes` for each changed play. Each field lists the frozen
value followed by the candidate value. A null followed by a number marks a
restoration. Check the already scored changes separately before attributing
a rank change to missing plays. Always label the frozen season date.

## Resolve a disputed individual line

For a `conflict`, inspect `review[].gamebook`. The diagnostic checks that the
player's processed rushes or completions reproduce the candidate count and
yards. It then looks for the same play IDs in the final drives. Missing,
ambiguous or inconsistent evidence stops the comparison for that line.
`box_delta` is the difference between the final box and processed totals,
in count and yards order. Findings describe possible explanations only.

| 2026 game | Check | Evidence to reconcile with the gamebook |
| --- | --- | --- |
| 401872981 | repeated-snap | Jalen Hurts has two 2-yard credits at the same clock, down and spots, on 401872981470 and 401872981497. Verify which event survived the replay. |
| 401872951 | stat-yardage | Jonathan Taylor's 4018729512830 has 0 rushing yards and 4 net yards from scrimmage after an aborted snap. Check the recovery and individual attribution. |
| 401873121 | spot-change | Isaiah Likely's 4018731211600 begins 95 yards from goal. Play 4018731211578 ended 96 yards from goal. Verify the official spot before changing the seven-yard credit. |

Do not infer an adjustment from an empty findings list, a penalty, or a
drive-level yardage match. The original conflict stays open in every case.
`nfl_credit_drives.json.gz` projects the three observed box comparisons, the
player rushes and completions, and their original drive snaps and immediate
predecessors from the frozen 273-game 2026 summary set. It omits play text.
After owner review, repeat the full 22-table audit including team totals,
qualification and ranking checks before publication.
