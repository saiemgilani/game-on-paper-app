"""The NFL figures behind the target tree's receiver shading (astro/src/utils/targetEpaShade.ts).

The cfb figures are sum(target_epa) / sum(targets) over every player of a season in
espn_cfb_usage_players. The NFL usage release does not carry target_epa yet, so this computes the
same ratio straight from the play-by-play the usage box is built from: the espn_nfl_pbp release,
whose EPA is sportsdataverse's ESPN NFL model, the one the processor's game-page box uses.

A target here is what sportsdataverse-py's usage box counts as one (football/usage_box.py,
#1486): a scrimmage play that stood (penalty_no_play false), `target` true, naming a receiver.
Its EPA is the play's `EPA`, a null counting 0. The NFL pbp names receivers by name only, as the
usage box keys them. Pro Bowls (ESPN team ids 31/32) are dropped, as in fit_paper_index.py.

It also prints what the cfb constants were checked against:
- attribution: the share of incompletions that name a receiver and the named targets' catch rate
  (cfb leaves a season unshaded when the play-by-play names the receiver on 55% or fewer of them);
- shrinkage: (receiver-season EPA per target - season figure)^2 = tau^2 + s^2 / targets, least
  squares on [1, 1/targets], so k = s^2 / tau^2 is the targets' worth of the league figure.

Run (from python/), after downloading the release's parquets:
    gh release download espn_nfl_pbp -R sportsdataverse/sportsdataverse-data -p 'play_by_play_20*.parquet' -D <dir>
    uv run python tools/target_epa_base.py --pbp-dir <dir> --start 2002 --end 2025
"""

from __future__ import annotations

import argparse
import pathlib

import numpy as np
import polars as pl

PRO_BOWL_TEAM_IDS = (31, 32)
# a season with fewer games than this in the release is a partial capture, not a season
MIN_GAMES = 250
# cfb's rule (targetEpaShade.ts LOW_ATTRIBUTION_SEASONS): a season naming the receiver on this share of its
# incompletions or fewer has catch-heavy named targets and gets no figure
LOW_ATTRIBUTION = 0.55
# "C.Olave": a receiver named by initial. Where a season mostly spells names out, these are a few plays
# (mostly interceptions) whose text names the receiver that way, so the usage box keys them as another
# player and the full-name row loses those targets; `abbreviated` / `full_name_figure` show how much.
ABBREVIATED = r"^[A-Z][a-z]?\.[A-Z][a-z]"  # not "J.K. Dobbins" or "A.J. Brown", whose names these are
# a season that names this share of its targets one way (initial or full name) or more keeps one row a receiver
CONSISTENT = 0.99
COLUMNS = [
    "game_id",
    "pos_team_id",
    "scrimmage_play",
    "penalty_no_play",
    "target",
    "completion",
    "EPA",
    "receiver_player_name",
]


def season_targets(path: pathlib.Path) -> tuple[pl.DataFrame, int]:
    """The season's targets that stood (receiver named or not), and its game count."""
    df = pl.read_parquet(path, columns=COLUMNS)
    df = df.filter(
        ~pl.col("pos_team_id").cast(pl.Int64, strict=False).is_in(PRO_BOWL_TEAM_IDS)
    )
    games = df["game_id"].n_unique()
    df = df.filter(
        (pl.col("scrimmage_play") == True)  # noqa: E712
        & (pl.col("penalty_no_play").fill_null(False) == False)  # noqa: E712
        & (pl.col("target").cast(pl.Boolean, strict=False).fill_null(False) == True)  # noqa: E712
    )
    return df.with_columns(
        named=pl.col("receiver_player_name").is_not_null(),
        caught=pl.col("completion").cast(pl.Boolean, strict=False).fill_null(False),
        epa=pl.col("EPA").cast(pl.Float64, strict=False).fill_null(0.0),
    ), games


def wls_moments(rs: pl.DataFrame, weighted: bool) -> tuple[float, float]:
    """tau^2 and s^2 from least squares of dev2 on [1, 1/n], each receiver-season weighted 1 or n."""
    n = rs["n"].cast(pl.Float64).to_numpy()
    w = n if weighted else np.ones_like(n)
    b, y = 1.0 / n, rs["dev2"].to_numpy()
    s00, s01, s11 = w.sum(), (w * b).sum(), (w * b * b).sum()
    t0, t1 = (w * y).sum(), (w * b * y).sum()
    det = s00 * s11 - s01 * s01
    return (s11 * t0 - s01 * t1) / det, (s00 * t1 - s01 * t0) / det


def print_shrinkage(rs: pl.DataFrame, seasons: list[int]) -> None:
    """The binned deviations and the moment fit of k over the receiver-seasons of `seasons`."""
    print(
        f"\nshrinkage over {seasons}, {rs.height} receiver-seasons (keyed by team and name)"
    )
    for lo, hi in ((1, 4), (5, 14), (15, 29), (30, 59), (60, 10_000)):
        b = rs.filter(pl.col("n").is_between(lo, hi))
        print(
            f"  {lo}-{hi if hi < 10_000 else ''} targets: {b.height} receiver-seasons, mean squared deviation {b['dev2'].mean():.3f}"
        )
    for min_n in (1, 5, 10, 20, 30):
        for weighted in (False, True):
            tau2, s2 = wls_moments(rs.filter(pl.col("n") >= min_n), weighted)
            k = f"{s2 / tau2:.0f}" if tau2 > 0 else "n/a (tau^2 <= 0)"
            print(
                f"  min_n {min_n:>2}, weights {'n' if weighted else '1'}: tau^2 {tau2:.4f} s {s2**0.5:.3f} k {k}"
            )


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--pbp-dir", required=True)
    ap.add_argument("--start", type=int, default=2002)
    ap.add_argument("--end", type=int, default=2025)
    args = ap.parse_args()

    figures: dict[int, float] = {}
    low: list[int] = []
    consistent: list[int] = []
    receivers = []
    print(
        "season games named_targets named_share incompletions_named named_caught figure abbreviated full_name_figure"
    )
    for season in range(args.start, args.end + 1):
        path = pathlib.Path(args.pbp_dir) / f"play_by_play_{season}.parquet"
        if not path.exists():
            print(f"{season} missing")
            continue
        t, games = season_targets(path)
        if games < MIN_GAMES:
            print(f"{season} {games} games: partial, skipped")
            continue
        named = t.filter(pl.col("named"))
        incompletions_named = t.filter(~pl.col("caught"))["named"].mean()
        figure = named["epa"].sum() / named.height
        abbreviated = named.filter(
            pl.col("receiver_player_name").str.contains(ABBREVIATED)
        )
        full = named.filter(~pl.col("receiver_player_name").str.contains(ABBREVIATED))
        print(
            f"{season} {games} {named.height} {named.height / t.height:.3f} "
            f"{incompletions_named:.3f} {named['caught'].mean():.3f} {figure:.4f} "
            f"{abbreviated.height / named.height:.3f} {full['epa'].sum() / max(full.height, 1):.4f}"
        )
        if incompletions_named <= LOW_ATTRIBUTION:
            low.append(season)
            continue
        figures[season] = round(figure, 3)
        # the shrinkage needs one row per receiver: only a season that names (nearly) everyone one way
        if (
            abbreviated.height / named.height >= CONSISTENT
            or abbreviated.height / named.height <= 1 - CONSISTENT
        ):
            consistent.append(season)
            receivers.append(
                named.group_by("pos_team_id", "receiver_player_name")
                .agg(n=pl.len(), epa=pl.col("epa").sum())
                .with_columns(dev2=(pl.col("epa") / pl.col("n") - figure) ** 2)
            )

    if receivers:
        print_shrinkage(pl.concat(receivers), consistent)
    else:
        print(
            "\nno season in the range names its receivers one way: no shrinkage check"
        )
    print(
        f"\nlow attribution (incompletions naming a receiver <= {LOW_ATTRIBUTION:.0%}): {low}"
    )
    print(
        "nfl: {\n    "
        + ", ".join(f"{y}: {v:.3f}" for y, v in figures.items())
        + ",\n},"
    )


if __name__ == "__main__":
    main()
