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
