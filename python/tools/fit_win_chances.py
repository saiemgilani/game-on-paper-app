"""Fit how far off a college team's rating can be, so the chance of N wins on /win-totals happens as often as the page says.

A forecast made after week w (0 is before the season) prices every game left with the site's pregame model on two ratings:
  rating   the opponent-adjusted net EPA per play through week w, blended with last season's final one as if that were
           PRIOR_GAMES games; a team new to the FBS starts from NEW_TEAM
  chance   normal(SCALE * (rating - opponent) + HOME * site, SD), as SDV_RATINGS_PREDICTION_CONFIG.cfb in
           astro/src/resources/sdv/predictions.ts; FCS_CHANCE against a team outside the FBS
Adding those games up as if each were its own coin flip is too sure of itself: a team rated too high is rated too high in every game.
So each team's margins share one normal error, whose SD in points is fitted here for each week.

Split: PRIOR_GAMES, NEW_TEAM and the SDs were chosen on 2005 to 2018 and scored once on 2019 to 2026. 2020 is in neither. The file is written only if, on
the held-out seasons, the log loss of the final win total beats the same forecast without the shared error by more than two standard errors
(clustered by team season) and no tenth of the chances misses what happened by more than TOLERANCE.

The schedule table names conference title games from 2022, so before it a title game counts as a game left. The page starts in 2022.

Run (from python/): uv run python tools/fit_win_chances.py [--cache DIR]
Writes ../astro/src/static/win-chances-model.json, which the site reads (src/utils/winForecast.ts).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import urllib.request
from math import erf, sqrt
from pathlib import Path
from statistics import NormalDist

import numpy as np
import polars as pl

RELEASES = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download"
WEEKLY = ("cfb_ratings_weekly", "cfb_ratings_weekly_{y}.parquet")
SCHEDULE = ("cfb_schedules", "cfb_schedules_{y}.parquet")
OUT = Path(__file__).resolve().parents[2] / "astro/src/static/win-chances-model.json"
TRAIN, HOLDOUT, SKIP = range(2005, 2019), range(2019, 2027), 2020
SCALE, HOME, SD, FCS_CHANCE = 40.3653, 2.7625, 17.1504, 0.928
PRIOR_GAMES, NEW_TEAM = 3, -0.23
WEEKS = range(14)
GRID = (0, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13)
NODES = 15
SHIFTS = np.array([round(NormalDist().inv_cdf((i + 0.5) / NODES), 6) for i in range(NODES)])
LIKELY = 0.8
TOLERANCE = 0.03


def read(cache: Path, source: tuple[str, str], y: int, inputs: dict[str, dict]) -> pl.DataFrame:
    tag, name = source[0], source[1].format(y=y)
    path = cache / name
    if not path.exists():
        cache.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(f"{RELEASES}/{tag}/{name}", timeout=120) as r:  # noqa: S310 (a fixed https host)
            path.write_bytes(r.read())
    body = path.read_bytes()
    inputs[name] = {"size": len(body), "sha256": hashlib.sha256(body).hexdigest()}
    return pl.read_parquet(path)


def played(schedule: pl.DataFrame) -> list[dict]:
    """The regular season's finished games, once each, title games out where they are named (utils/bowlEligibility.ts regularGames)."""
    seen, out = set(), []
    for g in schedule.filter((pl.col("season_type_id") == 2) & pl.col("completed") & pl.col("week").is_not_null()).sort("game_id").iter_rows(named=True):
        if re.search("championship", g["notes"] or "", re.I) or g["home_points"] is None or g["home_points"] == g["away_points"]:
            continue
        key = (*sorted((g["home_id"], g["away_id"])), g["home_points"] + g["away_points"], g["start_date"][:7])
        if key not in seen:
            seen.add(key)
            out.append(g)
    return out


def forecasts(cache: Path, inputs: dict[str, dict]) -> list[dict]:
    """One row per season, week and team with games left: the margins left (None against an FCS team) and how many of them it won."""
    rows, last = [], {}
    for y in range(TRAIN[0] - 1, HOLDOUT[-1] + 1):
        by: dict[int, dict] = {}
        for team, net, week, games in read(cache, WEEKLY, y, inputs).select("team_id", "adj_net", "through_week", "games").drop_nulls().iter_rows():
            by.setdefault(week, {})[team] = (net, games)
        final = by[max(by)]
        if y in TRAIN or (y in HOLDOUT and y != SKIP):
            mine: dict[int, list] = {}
            for g in played(read(cache, SCHEDULE, y, inputs)):
                for us, them, sign in (("home", "away", 1), ("away", "home", -1)):
                    mine.setdefault(g[f"{us}_id"], []).append((g["week"], g[f"{them}_id"], 0 if g["neutral_site"] else sign, g[f"{us}_points"] > g[f"{them}_points"]))
            for week in WEEKS:
                now = by.get(max((w for w in by if w <= week), default=-1), {})
                rating = {}
                for t in final:
                    prior = last.get(t, (NEW_TEAM,))[0]
                    net, n = now.get(t, (0.0, 0))
                    rating[t] = (net * n + PRIOR_GAMES * prior) / (n + PRIOR_GAMES)
                for t in final:
                    left = [g for g in mine.get(t, []) if g[0] > week]
                    if left:
                        rows.append({"season": y, "week": week, "team": t, "won": sum(g[3] for g in left),
                                     "margins": [SCALE * (rating[t] - rating[g[1]]) + HOME * g[2] if g[1] in rating else None for g in left]})
        last = final
    return rows


def distribution(margins: list[float | None], sd: float) -> np.ndarray:
    """The chance of each number of wins, averaged over the shared error."""
    known = np.array([m for m in margins if m is not None])
    shift = SHIFTS * sd if sd else np.zeros(1)
    p = 0.5 * (1 + np.vectorize(erf, otypes=[float])((known[None, :] + shift[:, None]) / SD / sqrt(2)))
    p = np.hstack([p, np.full((len(shift), len(margins) - len(known)), FCS_CHANCE)])
    d = np.zeros((len(shift), p.shape[1] + 1))
    d[:, 0] = 1
    for j in range(p.shape[1]):
        n = d * (1 - p[:, j : j + 1])
        n[:, 1:] += d[:, :-1] * p[:, j : j + 1]
        d = n
    return d.mean(0)


def loss(row: dict, sd: float) -> float:
    return -float(np.log(max(distribution(row["margins"], sd)[row["won"]], 1e-9)))


def likely(d: np.ndarray) -> tuple[int, int]:
    """The fewest totals in a row that hold LIKELY of the chance; of several as short, the likeliest (utils/winForecast.ts likelyRange)."""
    c = np.concatenate([[0], np.cumsum(d)])
    for width in range(1, len(d) + 1):
        inside = c[width:] - c[:-width]
        if inside.max() >= LIKELY - 1e-9:
            low = int(inside.argmax())
            return low, low + width - 1
    return 0, len(d) - 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=Path(__file__).resolve().parent / ".win_chances_cache")
    args = ap.parse_args()
    inputs: dict[str, dict] = {}
    rows = forecasts(args.cache, inputs)
    sds = []
    for week in WEEKS:
        fit = [r for r in rows if r["week"] == week and r["season"] in TRAIN]
        sds.append(min(GRID, key=lambda s, fit=fit: sum(loss(r, s) for r in fit)))
    held = [r for r in rows if r["season"] in HOLDOUT]
    ours, plain = (np.array([loss(r, sds[r["week"]] if shared else 0) for r in held]) for shared in (True, False))
    _, at = np.unique([f"{r['season']}:{r['team']}" for r in held], return_inverse=True)
    gain = ours - plain
    se = float(np.sqrt((np.bincount(at, weights=gain - gain.mean()) ** 2).sum()) / len(gain))
    given, happened = [], []
    for r in held:
        d = distribution(r["margins"], sds[r["week"]])
        reach = np.cumsum(d[::-1])[::-1]
        given += reach[1:].tolist()
        happened += [r["won"] >= n for n in range(1, len(d))]
    g, h = np.array(given), np.array(happened, dtype=float)
    tenths = []
    for i in range(10):
        inside = (g >= i / 10) & (g < (i + 1) / 10 if i < 9 else g <= 1)
        tenths.append({"from": i * 10, "chances": int(inside.sum()), "given": round(float(g[inside].mean()), 3), "happened": round(float(h[inside].mean()), 3)})
    before = np.array([r["week"] == 0 for r in held])
    miss = max(abs(t["given"] - t["happened"]) for t in tenths)
    passed = gain.mean() + 2 * se < 0 and miss <= TOLERANCE
    out = {"script": "python/tools/fit_win_chances.py", "train": [TRAIN[0], TRAIN[-1]], "holdout": [HOLDOUT[0], HOLDOUT[-1]], "skipped": SKIP,
           "prior_games": PRIOR_GAMES, "new_team": NEW_TEAM, "fcs_chance": FCS_CHANCE, "likely": LIKELY, "sd_by_week": sds, "shifts": SHIFTS.tolist(),
           "record": {"team_seasons": int(at.max()) + 1, "forecasts": len(held), "tenths": tenths,
                      "log_loss": round(float(ours.mean()), 4), "log_loss_unshared": round(float(plain.mean()), 4), "gain": [round(float(gain.mean()), 4), round(se, 4)],
                      "preseason_log_loss": [round(float(ours[before].mean()), 4), round(float(plain[before].mean()), 4)],
                      "likely_held": round(float(np.mean([low <= r["won"] <= high for r in held for low, high in [likely(distribution(r["margins"], sds[r["week"]]))]])), 3),
                      "preseason_miss": round(float(np.mean([abs(r["won"] - np.dot(distribution(r["margins"], sds[0]), np.arange(len(r["margins"]) + 1))) for r in held if r["week"] == 0])), 2)},
           "inputs": inputs}
    print("sds", sds)
    print({k: v for k, v in out["record"].items() if k != "tenths"})
    for t in tenths:
        print("  ", t)
    if not passed:
        print("MISSED A GATE; nothing written")
        return 1
    OUT.write_text(json.dumps(out, indent=2) + "\n")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
