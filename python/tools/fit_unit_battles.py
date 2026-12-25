"""Fit the chance that an offense runs, and passes, better than the average game against the defense it faces.

An offense wins its battle when its EPA per play is above PAR, the average game from 2015 to 2021 rounded to the nearest
0.05. Two logistic fits, runs and passes. Each reads only what was known before kickoff:
  off      the offense's EPA per play over its earlier games this season, blended with last season's as if that were
           BLEND_GAMES games
  def      the same for what the defense allowed
  elo      pregame Elo difference / 100
  home     1 at home, -1 away, 0 at a neutral site
  talent   roster talent difference / 100
EPA and results come from the released `espn_cfb_adv_team_gamelog` (every game a team played, FCS opponents included); the
games, Elo and talent from `cfb_matchup_line`.

Do not take off and def from the pregame EPA columns of `cfb_matchup_line`. They are on another scale than the game log, and
the scale moved in 2026 (mean pass EPA from week 6 on: 0.25 in 2024 and 2025, 0.16 in 2026, while the game log stayed at 0.05).
The first fit did, and its 2026 chances averaged 5 points below what happened (pass 45% against 50%, run 49% against 54%).

Split: features and BLEND_GAMES chosen on 2022-2023 after fitting 2015-2021, then refitted on 2015-2023 and scored on
2024-2026. The held-out seasons were scored twice: once for the first fit above, once for this one, whose inputs were changed
for the scale fault and whose settings were chosen again without them. A fit ships only if, on the held-out games, its Brier
score beats both an even split at the training base rate and an Elo-and-home fit by more than two standard errors (paired,
clustered by game), and its calibration slope is within 0.2 of 1. If either misses, nothing is written.

Which of the two teams runs or passes better has no chance on the site: fits for it missed these gates in the first round (their gain on Elo
and home was inside two standard errors).

Run (from python/): uv run python tools/fit_unit_battles.py [--cache DIR]
Writes ../astro/src/static/unit-battles-model.json, which the site reads (src/utils/unitBattles.ts).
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
LINE = ("cfb_matchup_line", "cfb_matchup_line_{y}.parquet")
LOG = ("espn_cfb_adv_team_gamelog", "adv_team_gamelog_{y}.parquet")
OUT = Path(__file__).resolve().parents[2] / "astro/src/static/unit-battles-model.json"
TRAIN = range(2015, 2024)
HOLDOUT = range(2024, 2027)
BLEND_GAMES = 2
PAR = {"run": 0.0, "pass": 0.05}
UNITS = {"run": ("rushes", "EPA_rushing_overall"), "pass": ("passes", "EPA_passing_overall")}
SLOPE_TOLERANCE = 0.2


def read(cache: Path, tag: str, name: str, inputs: dict[str, dict]) -> pl.DataFrame:
    path = cache / name
    if not path.exists():
        cache.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(f"{RELEASES}/{tag}/{name}", timeout=120) as r:  # noqa: S310 (a fixed https host)
            path.write_bytes(r.read())
    body = path.read_bytes()
    inputs[name] = {"size": len(body), "sha256": hashlib.sha256(body).hexdigest()}
    return pl.read_parquet(path)


def team_games(log: pl.DataFrame) -> pl.DataFrame:
    """One row per team and game: plays and EPA of its own offense (off_) and of the offense it faced (def_)."""
    c = pl.col
    own = log.select(c("game_id", "team_id", "opponent_id").cast(pl.Int64), day=c("start_date").cast(pl.String).str.slice(0, 10), **{
        f"off_{u}_{k}": c(col).cast(pl.Float64).fill_null(0) for u, (n, epa) in UNITS.items() for k, col in (("n", n), ("epa", epa))})
    faced = own.select("game_id", opponent_id="team_id", **{f"def_{u}_{k}": c(f"off_{u}_{k}") for u in UNITS for k in ("n", "epa")})
    return own.join(faced, on=["game_id", "opponent_id"], how="left").sort("team_id", "day", "game_id")


def rate(epa: str, n: str) -> pl.Expr:
    """EPA per play, 0 (about the average game) with no plays behind it."""
    return pl.when(pl.col(n) > 0).then(pl.col(epa) / pl.col(n)).otherwise(0.0)


def load(cache: Path, seasons: range, inputs: dict[str, dict]) -> pl.DataFrame:
    c, out = pl.col, []
    sides = [f"{s}_{u}" for s in ("off", "def") for u in UNITS]
    totals = [f"{x}_{k}" for x in sides for k in ("n", "epa")]
    for y in seasons:
        last, now = (team_games(read(cache, LOG[0], LOG[1].format(y=s), inputs)) for s in (y - 1, y))
        # strictly before this game, so a game never sees itself
        now = now.with_columns(games=pl.int_range(pl.len()).over("team_id"), **{f"{t}_b": (c(t).cum_sum() - c(t)).over("team_id") for t in totals})
        before = now.join(last.group_by("team_id").agg(pl.sum(*totals)), on="team_id", how="left", suffix="_last").with_columns(c("^.*_last$").fill_null(0))
        before = before.select("game_id", "team_id", "opponent_id",
                               **{f"{u}_epa": pl.when(c(f"off_{u}_n") > 0).then(c(f"off_{u}_epa") / c(f"off_{u}_n")) for u in UNITS},
                               **{x: (c("games") * rate(f"{x}_epa_b", f"{x}_n_b") + BLEND_GAMES * rate(f"{x}_epa_last", f"{x}_n_last"))
                                  / (c("games") + BLEND_GAMES) for x in sides})
        ours = before.drop([f"def_{u}" for u in UNITS])
        theirs = before.select("game_id", opponent_id="team_id", **{f"def_{u}": c(f"def_{u}") for u in UNITS})
        line = read(cache, LINE[0], LINE[1].format(y=y), inputs)
        games = pl.concat([line.select(
            c("game_id").cast(pl.Int64), "start_date", team_id=c(f"{us}_team_id").cast(pl.Int64),
            home=pl.when(c("neutral_site") == True).then(0).otherwise(sign).cast(pl.Float64),  # noqa: E712
            elo=(c(f"{us}_pregame_elo") - c(f"{them}_pregame_elo")).cast(pl.Float64) / 100,
            talent=(c(f"{us}_talent") - c(f"{them}_talent")).cast(pl.Float64) / 100,
        ) for us, them, sign in (("home", "away", 1), ("away", "home", -1))])
        out.append(games.join(ours, on=["game_id", "team_id"]).join(theirs, on=["game_id", "opponent_id"]).sort("game_id", "team_id"))
    return pl.concat(out)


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


def offense_frame(d: pl.DataFrame, u: str) -> tuple[pl.DataFrame, np.ndarray, np.ndarray, np.ndarray]:
    f = d.drop_nulls([f"{u}_epa", "elo", "talent"])
    one = pl.lit(1.0).alias("one")
    x = f.select(one, f"off_{u}", f"def_{u}", "elo", "home", "talent").to_numpy()
    return f, x, f.select(one, "elo", "home").to_numpy(), (f[f"{u}_epa"].to_numpy() > PAR[u]).astype(float)


def paired(ours: np.ndarray, theirs: np.ndarray, games: np.ndarray) -> tuple[float, float]:
    """Mean squared-error difference and its standard error, clustered by game."""
    d = ours - theirs
    _, at = np.unique(games, return_inverse=True)
    sums = np.bincount(at, weights=d - d.mean())
    return float(d.mean()), float(np.sqrt((sums**2).sum()) / len(d))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=Path(__file__).resolve().parent / ".unit_battles_cache")
    args = ap.parse_args()
    inputs: dict[str, dict] = {}
    train, held = load(args.cache, TRAIN, inputs), load(args.cache, HOLDOUT, inputs)
    out: dict = {"script": "python/tools/fit_unit_battles.py", "train": [TRAIN[0], TRAIN[-1]], "holdout": [HOLDOUT[0], HOLDOUT[-1]],
                 "holdout_through": str(held["start_date"].max()), "blend_games": BLEND_GAMES, "par": PAR, "models": {}, "inputs": inputs}
    missed = False
    for u in UNITS:
        _, x, xe, y = offense_frame(train, u)
        f, hx, hxe, hy = offense_frame(held, u)
        b = np.round(fit(x, y), 4)  # what the site multiplies by, so what is scored
        p, pe = predict(hx, b), predict(hxe, fit(xe, y))
        loss, loss_e, loss_b = (p - hy) ** 2, (pe - hy) ** 2, (y.mean() - hy) ** 2
        ids = f["game_id"].to_numpy()
        vs_e, vs_b = paired(loss, loss_e, ids), paired(loss, loss_b, ids)
        z = np.log(p / (1 - p))
        slope = float(fit(np.c_[np.ones(len(z)), z], hy)[1])
        passed = vs_e[0] + 2 * vs_e[1] <= 0 and vs_b[0] + 2 * vs_b[1] <= 0 and abs(slope - 1) <= SLOPE_TOLERANCE
        missed |= not passed
        out["models"][f"offense_{u}"] = {
            "weights": dict(zip(["intercept", "off", "def", "elo", "home", "talent"], b.tolist())), "train_n": len(y), "holdout_n": len(hy),
            "brier": round(float(loss.mean()), 4), "brier_elo": round(float(loss_e.mean()), 4), "brier_even": round(float(loss_b.mean()), 4),
            "vs_elo": [round(v, 5) for v in vs_e], "vs_even": [round(v, 5) for v in vs_b], "slope": round(slope, 3),
            "mean_chance": round(float(p.mean()), 4), "mean_won": round(float(hy.mean()), 4), "favored_won": round(float(((p > 0.5) == (hy > 0.5)).mean()), 4)}
        print(u, "passed" if passed else "MISSED A GATE", out["models"][f"offense_{u}"])
        for s in HOLDOUT:
            i = f["start_date"].cast(pl.String).str.slice(0, 10).is_between(pl.lit(f"{s}-08-01"), pl.lit(f"{s + 1}-02-01")).to_numpy()
            print("  ", s, "chance", round(float(p[i].mean()), 3), "won", round(float(hy[i].mean()), 3), "brier", round(float(loss[i].mean()), 4))
    if missed:
        print("nothing written")
        return 1
    OUT.write_text(json.dumps(out, indent=2) + "\n")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
