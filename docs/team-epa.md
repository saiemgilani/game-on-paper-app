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

## Paper Index release check

The chart uses observed game boxes. It does not depend on a new model fit.
For [#574](https://github.com/saiemgilani/game-on-paper-app/issues/574), run the
following from python with SDV_AUTH_TOKEN supplied by the normal environment.

```sh
uv run --locked python -m tools.check_paper_index_refit --season 2026
```

Exit 1 means the release or trainer is not ready. Exit 2 means evidence is unavailable.
Review the final CFP result and get the final republish identity from the reprocessing
owner before rechecking with `--confirmed-release`. The trainer's CFB holdout currently
ends in 2025. Review its split before any fit, including any contamination of
the holdout by the field position curve. Exit 0 only establishes readiness for review.
Follow the [model registry](../CLAUDE.md#model-registry) for the gated fit, refreshed
oracle, shipped-weight scoring, both repositories' fixture pins and downstream parity.
Do not change weights or pins on the strength of a release timestamp.
