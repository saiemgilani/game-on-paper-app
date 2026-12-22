"""The NFL figures behind the target tree's receiver shading (astro/src/utils/targetEpaShade.ts).

The cfb figures are sum(target_epa) / sum(targets) over every player of a season in
espn_cfb_usage_players. The NFL usage release does not carry target_epa yet, so this computes the
same ratio straight from the play-by-play the usage box is built from: the espn_nfl_pbp release,
whose EPA is sportsdataverse's ESPN NFL model, the one the processor's game-page box uses.

A target here is what sportsdataverse-py's usage box counts as one (football/usage_box.py,
#1486): a scrimmage play that stood (penalty_no_play false), `target` true, naming a receiver by
id or name. Its EPA is the play's `EPA`, a null counting 0. A receiver is keyed as the box keys
him, coalesce(receiver_player_id, receiver_player_name). Only franchise teams' plays count (ESPN
ids 1-30, 33, 34, as in fit_paper_index.py): the Pro Bowl squads are 31/32 and, 2013-2015, 35/36.
Preseason games (season_type 1, in the release from 2026) don't count either.
The figure counts only the team-games the tree shades, whose share of targets naming a receiver is
at least MIN_NAMED_SHARE (targetEpaShade.ts): 2008's first seven weeks name a receiver only on
catches (like 2002-2007), and those games would otherwise lift the season's figure by 0.07.

It also prints what the shared constants were checked against:
- attribution: the share of incompletions naming a receiver and the named targets' catch rate. A
  season whose named targets are mostly catches gets no figure (LOW_ATTRIBUTION_CAUGHT);
- the named share of a team-game's targets (10th / 50th / 90th percentile), for MIN_NAMED_SHARE;
- shrinkage: (receiver-season EPA per target - season figure)^2 = tau^2 + s^2 / targets, least
  squares on [1, 1/targets], so k = s^2 / tau^2 is the targets' worth of the league figure.

Run (from python/), after downloading the release's parquets:
    gh release download espn_nfl_pbp -R sportsdataverse/sportsdataverse-data -p 'play_by_play_20*.parquet' -D <dir>
    uv run python tools/target_epa_base.py --pbp-dir <dir> --start 2002 --end 2025
"""

from __future__ import annotations

import argparse
import pathlib
from typing import cast

import numpy as np
import polars as pl

FRANCHISE_IDS = [*range(1, 31), 33, 34]
# a season with fewer games than this in the release is a partial capture, not a season
MIN_GAMES = 250
# cfb's low-attribution seasons have named targets 74-100% caught against 65-71% in the rest
# (targetEpaShade.ts LOW_ATTRIBUTION_SEASONS): a season at or above this gets no figure
LOW_ATTRIBUTION_CAUGHT = 0.72
# targetEpaShade.ts MIN_NAMED_SHARE: a team-game under it is not shaded, so it does not count
MIN_NAMED_SHARE = 0.8
COLUMNS = [
    "game_id",
    "season_type",
    "pos_team_id",
    "scrimmage_play",
    "penalty_no_play",
    "target",
    "completion",
    "EPA",
    "receiver_player_id",
    "receiver_player_name",
]


def season_targets(path: pathlib.Path) -> tuple[pl.DataFrame, int]:
    """The season's targets that stood (receiver named or not), and its game count."""
    df = pl.read_parquet(path, columns=COLUMNS)
    df = df.filter(
        pl.col("season_type").cast(pl.Int64).ne_missing(1),  # the 2026 file holds 49 preseason games
        pl.col("pos_team_id").cast(pl.Int64, strict=False).is_in(FRANCHISE_IDS),
    )
    games = df["game_id"].n_unique()
    df = df.filter(
        (pl.col("scrimmage_play") == True)  # noqa: E712
        & (pl.col("penalty_no_play").fill_null(False) == False)  # noqa: E712
        & (pl.col("target").cast(pl.Boolean, strict=False).fill_null(False) == True)  # noqa: E712
    )
    return df.with_columns(
        receiver=pl.coalesce(
            pl.col("receiver_player_id").cast(pl.Utf8),
            pl.col("receiver_player_name").cast(pl.Utf8),
        ),
        caught=pl.col("completion").cast(pl.Boolean, strict=False).fill_null(False),
        epa=pl.col("EPA").cast(pl.Float64, strict=False).fill_null(0.0),
    ).with_columns(named=pl.col("receiver").is_not_null()), games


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
    print(f"\nshrinkage over {seasons[0]}-{seasons[-1]}, {rs.height} receiver-seasons")
    for lo, hi in ((1, 4), (5, 14), (15, 29), (30, 59), (60, 10_000)):
        b = rs.filter(pl.col("n").is_between(lo, hi))
        print(
            f"  {lo}-{hi if hi < 10_000 else ''} targets: {b.height} receiver-seasons, mean squared deviation {b['dev2'].mean():.3f}"
        )
    for min_n in (1, 5, 10, 20, 30):
        for weighted in (False, True):
            tau2, s2 = wls_moments(rs.filter(pl.col("n") >= min_n), weighted)
            tau = f"{tau2**0.5:.3f}" if tau2 > 0 else "n/a"
            k = f"{s2 / tau2:.0f}" if tau2 > 0 else "n/a (tau^2 <= 0)"
            print(
                f"  min_n {min_n:>2}, weights {'n' if weighted else '1'}: tau {tau} s {s2**0.5:.3f} k {k}"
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
    receivers = []
    print(
        "season games named_targets named_share incompletions_named named_caught figure(shaded games) shaded_targets game_named_p10/p50/p90"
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
        caught = cast(float, named["caught"].mean())
        games_share = t.group_by("game_id", "pos_team_id").agg(pl.col("named").mean())
        share = games_share["named"]
        shaded = named.join(
            games_share.filter(pl.col("named") >= MIN_NAMED_SHARE).select(
                "game_id", "pos_team_id"
            ),
            on=["game_id", "pos_team_id"],
        )
        figure = float(shaded["epa"].sum()) / shaded.height if shaded.height else float("nan")
        p = "/".join(f"{share.quantile(q):.3f}" for q in (0.1, 0.5, 0.9))
        print(
            f"{season} {games} {named.height} {named.height / t.height:.3f} "
            f"{incompletions_named:.3f} {caught:.3f} {figure:.4f} {shaded.height} {p}"
        )
        if caught >= LOW_ATTRIBUTION_CAUGHT:
            low.append(season)
            continue
        figures[season] = round(figure, 3)
        receivers.append(
            shaded.group_by("receiver")
            .agg(n=pl.len(), epa=pl.col("epa").sum())
            .with_columns(dev2=(pl.col("epa") / pl.col("n") - figure) ** 2)
        )

    if receivers:
        print_shrinkage(pl.concat(receivers), list(figures))
    else:
        print("\nno season in the range has a figure: no shrinkage check")
    print(
        f"\nlow attribution (named targets {LOW_ATTRIBUTION_CAUGHT:.0%} or more caught): {low}"
    )
    print(
        "nfl: {\n    "
        + ", ".join(f"{y}: {v:.3f}" for y, v in figures.items())
        + ",\n},"
    )


if __name__ == "__main__":
    main()
