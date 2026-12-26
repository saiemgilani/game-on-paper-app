"""Receivers' EPA per target with the defenses taken out: the second version (ACC-2026-0300, gate M-ADJ-RECEIVER)

The first version (check_player_opponent_adjustment.py) failed for receivers: forecast error -0.000112 +- 0.000064 on 2014 to 2026.
Looking into those seasons found two faults, and they are what changed. The rule below was committed before any earlier season was scored.

WHAT WAS WRONG
  1. The play-by-play often leaves out who an incompletion was meant for (in 2024 it names a receiver on 69% of attempts, in 2025 on 95%).
     Where it does, "EPA per target" is close to EPA per catch, and it depends on who kept the book.
  2. The defense's number was EPA per dropback: it holds sacks and scrambles, which are not targets, and it holds the receiver's own game.

THE NUMBER
  Only team games where the play-by-play names the receiver on at least NAMED of the pass attempts, the site's own line for shading a
  target tree (astro/src/utils/targetEpaShade.ts MIN_NAMED_SHARE, set on 2026-12-04 for that page), against FBS defenses.
  Each season, one ridge regression over those team games of EPA per named target on the offense, the defense and home field, weighted by
  targets. The penalties are not tuned: they are the ratios of the variance components, by restricted maximum likelihood on 2014 to 2026
  (one target 2.508, offenses 0.0112, defenses 0.0051, nothing left over for the game).
    a defense's number for a game = its coefficient with THAT GAME left out
    adjusted EPA = his EPA - his targets * that number
  A season's value is the total over those games divided by the targets, with at least 30 targets in them.

THE SEASONS
  Development, already looked at: 2014 to 2026. It chose the two changes above, so its result proves nothing.
  Test: pairs whose first season is 2005 to 2013. No player adjustment has been scored on them. They are scored once.

THE GATES, on the test pairs alone; all four have to hold to show it, and none is lowered afterwards
  G1 stability, G2 prediction, G3 low samples: exactly those of check_player_opponent_adjustment.py, the same code.
  G4 the defenses matter within a season: a game's EPA per target less the receiver's season average, on the defense's number less the
     average of those he faced; the slope is above zero by more than two standard errors (whole teams redrawn, as in the others).
  If one fails, receiving stays off the page unless the owner decides otherwise with these numbers in hand.

Run (from python/): uv run python tools/check_receiver_opponent_adjustment.py [--cache DIR] [--counts | --development]
--counts prints how many pairs there are and scores nothing; --development scores 2014 to 2026 and writes nothing.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import polars as pl

sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_player_opponent_adjustment import DRAWS, SEED, read, score  # noqa: E402

OUT = Path(__file__).resolve().parents[1] / "tests/fixtures/receiver_opponent_adjustment.json"
NAMED, FLOOR = 0.8, 30
TARGET, OFFENSE, DEFENSE = 2.508, 0.0112, 0.0051
TEST, DEVELOPMENT = range(2005, 2015), range(2014, 2027)
c = pl.col


def receiver_games(cache: Path, y: int, inputs: dict[str, dict]) -> pl.DataFrame:
    """One row per receiver and well-named team game against an FBS defense: targets (`plays`) and EPA."""
    keys = ["game_id", "team_id"]
    rows = (read(cache, "espn_cfb_adv_receiving", f"adv_receiving_{y}.parquet", inputs)
            .select("game_id", team_id="pos_team_id", player="receiver_player_name", plays=c("Tar").cast(pl.Float64), epa=c("EPA"))
            .filter(c("player").is_not_null(), c("plays") > 0))
    attempts = (read(cache, "espn_cfb_adv_passing", f"adv_passing_{y}.parquet", inputs)
                .group_by("game_id", team_id="pos_team_id").agg(attempts=c("Att").sum()))
    games = (read(cache, "espn_cfb_adv_team_gamelog", f"adv_team_gamelog_{y}.parquet", inputs).unique(keys)
             .select(*keys, "opponent_id", home=pl.when(c("neutral_site").fill_null(False)).then(0.0).when(c("is_home")).then(1.0).otherwise(-1.0)))
    fbs = (read(cache, "cfb_adjusted_breakdowns", f"cfb_adjusted_breakdowns_{y}.parquet", inputs)
           .filter(c("epa_pass_def_shrunk").is_not_null()).select(opponent_id="team_id"))
    well_named = (rows.group_by(keys).agg(named=c("plays").sum()).join(attempts, on=keys)
                  .filter(c("named") / c("attempts") >= NAMED).select(keys))
    return rows.filter(c("epa").is_not_null()).join(games, on=keys).join(fbs, on="opponent_id").join(well_named, on=keys)


def with_defenses(rows: pl.DataFrame) -> pl.DataFrame:
    """`rows` with `defense`: the opponent's EPA per target allowed against the average, from its games but that one."""
    g = (rows.group_by("game_id", "team_id", "opponent_id").agg(w=c("plays").sum(), e=c("epa").sum(), home=c("home").first())
         .sort("game_id", "team_id"))
    teams = sorted(set(g["team_id"]) | set(g["opponent_id"]))
    at, n, i = {t: k for k, t in enumerate(teams)}, len(teams), np.arange(g.height)
    offense, defense = np.array([at[t] for t in g["team_id"]]), n + np.array([at[t] for t in g["opponent_id"]])
    x = np.zeros((g.height, 2 * n + 2))
    x[i, offense], x[i, defense], x[:, -2], x[:, -1] = 1, 1, g["home"].to_numpy(), 1
    w, y = g["w"].to_numpy(), (g["e"] / g["w"]).to_numpy()
    penalty = np.r_[np.full(n, TARGET / OFFENSE), np.full(n, TARGET / DEFENSE), 0, 0]
    inverse = np.linalg.inv(x.T @ (x * w[:, None]) + np.diag(penalty))
    b, reach = inverse @ (x.T @ (w * y)), inverse @ x.T
    left_out = (y - x @ b) / (1 - w * (x.T * reach).sum(axis=0))
    return rows.join(g.select("game_id", "team_id", defense=pl.Series(b[defense] - reach[defense, i] * w * left_out)), on=["game_id", "team_id"])


def pairs(games: dict[int, pl.DataFrame]) -> pl.DataFrame:
    """A receiver's season beside his next one, each value less its season's target-weighted average over the pairs."""
    seasons = pl.concat([
        d.group_by("team_id", "player").agg(
            games=pl.len(), n=c("plays").sum(), raw=c("epa").sum() / c("plays").sum(), faced=(c("defense") * c("plays")).sum() / c("plays").sum(),
        ).with_columns(season=pl.lit(y)) for y, d in games.items()
    ]).filter(c("n") >= FLOOR).with_columns(adj=c("raw") - c("faced"))
    after = seasons.with_columns(c("season") - 1).rename({k: f"{k}_next" for k in ("games", "n", "raw", "faced", "adj")})
    d = seasons.join(after, on=["team_id", "player", "season"]).sort("season", "team_id", "player")
    for k in ("raw", "faced", "adj"):
        for tail in ("", "_next"):
            w = c(f"n{tail}")
            d = d.with_columns((c(k + tail) - (c(k + tail) * w).sum().over("season") / w.sum().over("season")).alias(k + tail))
    return d


def within_season(games: dict[int, pl.DataFrame]) -> dict:
    """The slope of a receiver's game on the defense's number, both less his own season's average."""
    who = ["season", "team_id", "player"]
    d = (pl.concat([g.select("team_id", "player", "plays", "defense", value=c("epa") / c("plays")).with_columns(season=pl.lit(y)) for y, g in games.items()])
         .filter(c("plays").sum().over(who) >= FLOOR))
    d = d.with_columns([(c(k) - (c(k) * c("plays")).sum().over(who) / c("plays").sum().over(who)).alias(k) for k in ("value", "defense")])
    t = d.group_by("team_id").agg(xy=(c("plays") * c("value") * c("defense")).sum(), xx=(c("plays") * c("defense") ** 2).sum()).sort("team_id")
    xy, xx = t["xy"].to_numpy(), t["xx"].to_numpy()
    rng = np.random.default_rng(SEED)
    draws = [xy[k].sum() / xx[k].sum() for k in (rng.integers(0, len(xy), len(xy)) for _ in range(DRAWS))]
    return {"games": d.height, "slope": round(float(xy.sum() / xx.sum()), 4), "se": round(float(np.std(draws, ddof=1)), 4)}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=Path(__file__).resolve().parent / ".player_opponent_cache")
    ap.add_argument("--counts", action="store_true")
    ap.add_argument("--development", action="store_true")
    args = ap.parse_args()
    inputs: dict[str, dict] = {}
    seasons = DEVELOPMENT if args.development else TEST
    games = {y: with_defenses(receiver_games(args.cache, y, inputs)) for y in seasons}
    d = pairs(games)
    print("pairs", d.height, "teams", d["team_id"].n_unique(), "by first season", dict(d.group_by("season").len().sort("season").iter_rows()), "median targets", d["n"].median())
    if args.counts:
        return 0
    record = score(d)
    if not args.development:  # G4 reads the test seasons alone: 2014 is there only as a next season
        games.pop(TEST[-1])
    record["within_season"] = within_season(games)
    record["gates"]["G4"] = record["within_season"]["slope"] - 2 * record["within_season"]["se"] > 0
    record["shown"] = all(record["gates"].values())
    print(json.dumps(record))
    if args.development:
        return 0
    OUT.write_text(json.dumps({"script": "python/tools/check_receiver_opponent_adjustment.py", "first_seasons": [TEST[0], TEST[-2]],
                               "record": record, "inputs": inputs}, indent=2) + "\n")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
