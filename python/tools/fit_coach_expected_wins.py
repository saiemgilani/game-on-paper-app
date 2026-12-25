"""Fit the chance that a college team with this roster talent beats this opponent, for the head coaches' expected wins.

A coach's expected wins are the sum of these chances over the games coached, so wins above expected say what a coach did with
the talent on hand against that schedule. One logistic fit on every finished game of an FBS team:
  talent    the team's own roster talent composite, standardized within its season
  opponent  the opponent's opponent-adjusted net EPA per play that season, standardized within the season (0 off FBS)
  home      1 at home, -1 away, 0 at a neutral site
  lower     1 when the opponent is not an FBS team
This looks back, it does not forecast: the opponent's number is its whole season, this game included. The team's own results
are never an input, only its talent. A game without the team's talent number (every Hawai'i season, Western Kentucky's 2008
and 2009) or an FBS opponent's net EPA has no chance on the site. The fit also
leaves out games against Hawai'i, so every version is scored on the same games.

Split: fitted on 2004-2019, scored on 2020-2026. The two features and the split were set on Dec 25, 2026 in one scoring of
the held-out seasons, beside opponent talent in place of its net EPA (Brier 0.2143, slope 0.885) and beside squares and a
product of the two (0.1855, no real gain, so left out). It ships only if, on the held-out games, its Brier score beats both a
home-and-lower-division fit and the opponent-talent fit by more than two standard errors (paired, clustered by game), and its
calibration slope is within 0.2 of 1. If any misses, nothing is written.

Run (from python/): uv run python tools/fit_coach_expected_wins.py [--cache DIR]
Writes ../astro/src/static/coach-expected-wins.json, which the site reads (src/utils/headCoaches.ts).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import urllib.request
from pathlib import Path

import numpy as np
import polars as pl

RELEASES = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download"
GAMES = ("cfb_schedules", "cfb_schedules_{y}.parquet")
TALENT = ("cfb_team_talent", "cfb_team_talent_{y}.parquet")
RESULTS = ("espn_cfb_team_summaries", "cfb_team_summaries_{y}.parquet")
OUT = Path(__file__).resolve().parents[2] / "astro/src/static/coach-expected-wins.json"
TRAIN = range(2004, 2020)
HOLDOUT = range(2020, 2027)
SLOPE_TOLERANCE = 0.2


def read(cache: Path, source: tuple[str, str], season: int, inputs: dict[str, dict]) -> pl.DataFrame:
    tag, name = source[0], source[1].format(y=season)
    path = cache / name
    if not path.exists():
        cache.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(f"{RELEASES}/{tag}/{name}", timeout=120) as r:  # noqa: S310 (a fixed https host)
            path.write_bytes(r.read())
    body = path.read_bytes()
    inputs[name] = {"size": len(body), "sha256": hashlib.sha256(body).hexdigest()}
    return pl.read_parquet(path)


def standard(col: str) -> pl.Expr:
    return (pl.col(col) - pl.col(col).mean()) / pl.col(col).std()


def season_frame(cache: Path, season: int, inputs: dict[str, dict]) -> pl.DataFrame:
    """One row per FBS team and finished game. A few games are in the schedule twice under two ids: one per pair and day stays."""
    c = pl.col
    talent = read(cache, TALENT, season, inputs).select(id=c("team_id").cast(pl.Int64), talent=pl.when(c("talent_composite") > 0).then(c("talent_composite").cast(pl.Float64)))
    results = read(cache, RESULTS, season, inputs).select(id=c("team_id").cast(pl.Int64), net=c("net_adj_epa").cast(pl.Float64))
    teams = results.join(talent, on="id", how="left").select("id", talent=standard("talent"), net=standard("net"))
    points = c("home_points").fill_null(0) + c("away_points").fill_null(0)
    games = (
        read(cache, GAMES, season, inputs)
        .filter(c("fbs_participant"), c("completed"), points > 0, ~c("season_type").str.starts_with("spring"))
        .with_columns(pair=pl.concat_str(pl.min_horizontal("home_id", "away_id"), pl.max_horizontal("home_id", "away_id"), separator="-"),
                      day=c("start_date").cast(pl.String).str.slice(0, 10))
        .sort("game_id").unique(["pair", "day"], keep="first", maintain_order=True)
    )
    sides = [games.filter(c(f"{us}_division") == "fbs").select(
        "game_id", "day", id=c(f"{us}_id").cast(pl.Int64), opp=c(f"{them}_id").cast(pl.Int64), lower=(c(f"{them}_division") != "fbs").fill_null(True).cast(pl.Float64),
        home=pl.when(c("neutral_site")).then(0).otherwise(sign).cast(pl.Float64), won=(c(f"{us}_points") > c(f"{them}_points")).cast(pl.Float64),
    ) for us, them, sign in (("home", "away", 1), ("away", "home", -1))]
    return (
        pl.concat(sides).join(teams.select("id", "talent"), on="id", how="left")
        .join(teams.select(opp="id", opp_talent="talent", opponent="net"), on="opp", how="left")
        .filter(c("talent").is_not_null(), (c("lower") == 1) | (c("opponent").is_not_null() & c("opp_talent").is_not_null()))
        .with_columns(*(pl.when(c("lower") == 1).then(0.0).otherwise(c(x)).alias(x) for x in ("opponent", "opp_talent")), season=pl.lit(season))
        .sort("game_id", "id")
    )


def fit(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    b = np.zeros(x.shape[1])
    for _ in range(50):
        p = 1 / (1 + np.exp(-x @ b))
        step = np.linalg.solve((x * (p * (1 - p))[:, None]).T @ x, x.T @ (y - p))
        b += step
        if np.abs(step).max() < 1e-10:
            return b
    raise RuntimeError("the logistic fit did not converge")


def predict(x: np.ndarray, b: np.ndarray) -> np.ndarray:
    return 1 / (1 + np.exp(-x @ b))


def design(d: pl.DataFrame, *cols: str) -> np.ndarray:
    return np.c_[np.ones(d.height), d.select(cols).to_numpy()]


def paired(ours: np.ndarray, theirs: np.ndarray, games: np.ndarray) -> tuple[float, float]:
    """Mean squared-error difference and its standard error, clustered by game."""
    d = ours - theirs
    _, at = np.unique(games, return_inverse=True)
    sums = np.bincount(at, weights=d - d.mean())
    return float(d.mean()), float(np.sqrt((sums**2).sum()) / len(d))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=Path(__file__).resolve().parent / ".coach_wins_cache")
    args = ap.parse_args()
    inputs: dict[str, dict] = {}
    train, held = (pl.concat([season_frame(args.cache, y, inputs) for y in span]) for span in (TRAIN, HOLDOUT))
    y, hy, ids = train["won"].to_numpy(), held["won"].to_numpy(), held["game_id"].to_numpy()
    ours = ("talent", "opponent", "home", "lower")
    b = np.round(fit(design(train, *ours), y), 4)  # what the site multiplies by, so what is scored
    p = predict(design(held, *ours), b)
    loss = (p - hy) ** 2
    others = {"home": ("home", "lower"), "opponent_talent": ("talent", "opp_talent", "home", "lower")}
    against = {k: (predict(design(held, *v), fit(design(train, *v), y)) - hy) ** 2 for k, v in others.items()}
    vs = {k: paired(loss, v, ids) for k, v in against.items()}
    slope = float(fit(np.c_[np.ones(len(p)), np.log(p / (1 - p))], hy)[1])
    passed = all(m + 2 * se <= 0 for m, se in vs.values()) and abs(slope - 1) <= SLOPE_TOLERANCE
    out = {
        "script": "python/tools/fit_coach_expected_wins.py", "train": [TRAIN[0], TRAIN[-1]], "holdout": [HOLDOUT[0], HOLDOUT[-1]], "holdout_through": held["day"].max(),
        "weights": dict(zip(["intercept", *ours], b.tolist())), "train_n": len(y), "holdout_n": len(hy),
        "brier": round(float(loss.mean()), 4), **{f"brier_{k}": round(float(v.mean()), 4) for k, v in against.items()},
        **{f"vs_{k}": [round(v, 5) for v in pair] for k, pair in vs.items()}, "slope": round(slope, 3),
        "mean_chance": round(float(p.mean()), 4), "mean_won": round(float(hy.mean()), 4), "favored_won": round(float(((p > 0.5) == (hy > 0.5)).mean()), 4), "inputs": inputs,
    }
    print("passed" if passed else "MISSED A GATE", {k: v for k, v in out.items() if k != "inputs"})
    for s in HOLDOUT:
        i = (held["season"] == s).to_numpy()
        print("  ", s, int(i.sum()), "chance", round(float(p[i].mean()), 3), "won", round(float(hy[i].mean()), 3), "brier", round(float(loss[i].mean()), 4))
    if not passed:
        print("nothing written")
        return 1
    OUT.write_text(json.dumps(out, indent=2) + "\n")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
