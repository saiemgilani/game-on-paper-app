"""Fit the combined points of a game between two FBS teams, for the total beside the market's on /lines.

  total = intercept + efficiency * (both teams' offense + defense) + pace * (their average) + scoring * (their average)
  offense, defense   opponent-adjusted EPA a play through the week before (defense is EPA allowed, so higher means more points)
  pace               scrimmage plays a game through the week before
  scoring            combined points in each team's FBS games before this one
Each blends in last season's final value as if it were PRIOR_GAMES games. A team new to the FBS starts from zero efficiency, last season's
average pace and last season's average combined points. A regular-season game reads the newest ratings of an earlier week; a bowl or playoff
game, the season's last.

Split: the inputs and PRIOR_GAMES were chosen on 2022 and 2023 after fitting 2005 to 2021. The weights were then fitted on 2005 to 2023 and
scored once on 2024 to 2026. The file is written only if, on those held-out games, the absolute error beats both last season's average
combined points and the total the matchup page projects (CFB_TOTAL_PREDICTION in astro/src/resources/sdv/predictions.ts) by more than two
standard errors, clustered by week. The market's error and the picks against it are recorded, not gated: the market is better.

The record also scores the site's pregame margin (SDV_RATINGS_PREDICTION_CONFIG.cfb, fitted on 2014 to 2023) against the spread on the same
games. Lines are cfb_matchup_line's: the average across sportsbooks, the last one before kickoff.

Run (from python/): uv run python tools/fit_game_totals.py [--cache DIR]
Writes ../astro/src/static/game-totals-model.json, which the site reads (src/utils/lineBoard.ts).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import urllib.request
from math import erf, sqrt
from pathlib import Path

import numpy as np
import polars as pl

RELEASES = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download"
WEEKLY = ("cfb_ratings_weekly", "cfb_ratings_weekly_{y}.parquet")
SCHEDULE = ("cfb_schedules", "cfb_schedules_{y}.parquet")
LINES = ("cfb_matchup_line", "cfb_matchup_line_{y}.parquet")
OUT = Path(__file__).resolve().parents[2] / "astro/src/static/game-totals-model.json"
TRAIN, HOLDOUT = range(2005, 2024), range(2024, 2027)
PRIOR_GAMES = 2
TERMS = ("intercept", "efficiency", "pace", "scoring")
SCALE, HOME, SD, MARGIN_PRIOR, NEW_TEAM = 40.3653, 2.7625, 17.1504, 3, -0.23
MATCHUP_PAGE = {"intercept": 29.2191, "scale": 12.4216, "pace": 0.3785, "pace_k": 6}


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
    """A season's finished games between two FBS teams, once each, in the order they were played."""
    seen, out = set(), []
    both = (pl.col("home_division") == "fbs") & (pl.col("away_division") == "fbs") & pl.col("completed")
    for g in schedule.filter(both).sort("game_id").iter_rows(named=True):
        if g["home_points"] is None or g["home_points"] == g["away_points"]:
            continue
        key = (*sorted((g["home_id"], g["away_id"])), g["home_points"] + g["away_points"], g["start_date"][:7])
        if key not in seen:
            seen.add(key)
            out.append(g)
    return sorted(out, key=lambda g: (g["start_date"], g["game_id"]))


def weeks_of(rows: pl.DataFrame) -> dict[int, dict]:
    """week -> team -> (offense, defense, pace, net, games)"""
    out: dict[int, dict] = {}
    for team, off, dfn, pace, net, games, week in rows.select("team_id", "adj_off_epa", "adj_def_epa", "off_pace", "adj_net", "games", "through_week").drop_nulls().iter_rows():
        out.setdefault(week, {})[team] = (off, dfn, pace, net, games)
    return out


def blend(now: float, games: float, prior: float, k: float) -> float:
    return (now * games + k * prior) / (games + k)


def features(cache: Path, inputs: dict[str, dict]) -> list[dict]:
    """One row a game: the inputs, the combined points, and the two baselines and the margin the record needs."""
    rows: list[dict] = []
    last: dict | None = None
    before: dict[int, list[int]] = {}
    for y in range(TRAIN[0] - 1, HOLDOUT[-1] + 1):
        weekly, games = weeks_of(read(cache, WEEKLY, y, inputs)), played(read(cache, SCHEDULE, y, inputs))
        final = weekly[max(weekly)]
        points = [g["home_points"] + g["away_points"] for g in games]
        if last is not None:
            old_pace = float(np.mean([v[2] for v in last.values()]))
            old_points = float(np.mean([p for g in before.values() for p in g]) if before else 0)
            so_far: dict[int, list[int]] = {}
            for g, total in zip(games, points, strict=True):
                week = g["week"] - 1 if g["season_type_id"] == 2 else 99
                at = max((w for w in weekly if w <= week), default=None)
                now = weekly[at] if at is not None else {}
                sides = []
                for t in (g["home_id"], g["away_id"]):
                    off, dfn, pace, net, n = now.get(t, (0.0, 0.0, 0.0, 0.0, 0))
                    p_off, p_dfn, p_pace, p_net, _ = last.get(t, (0.0, 0.0, old_pace, NEW_TEAM, 0))
                    mine, prior = so_far.get(t, []), before.get(t)
                    sides.append({"efficiency": blend(off + dfn, n, p_off + p_dfn, PRIOR_GAMES), "pace": blend(pace, n, p_pace, PRIOR_GAMES),
                                  "scoring": blend(float(np.mean(mine)) if mine else 0.0, len(mine), float(np.mean(prior)) if prior else old_points, PRIOR_GAMES),
                                  "net": blend(net, n, p_net, MARGIN_PRIOR), "matchup_eff": blend(off + dfn, n, p_off + p_dfn, MARGIN_PRIOR),
                                  "matchup_pace": blend(pace, n, p_pace, MATCHUP_PAGE["pace_k"])})
                h, a = sides
                average_pace = float(np.mean([v[2] for v in (now or last).values()]))
                rows.append({"season": y, "game_id": g["game_id"], "week": (y, g["season_type_id"], g["week"]), "total": total, "won": g["home_points"] > g["away_points"],
                             "margin": g["home_points"] - g["away_points"], "x": [1.0, h["efficiency"] + a["efficiency"], (h["pace"] + a["pace"]) / 2, (h["scoring"] + a["scoring"]) / 2],
                             "average": old_points, "ours_margin": SCALE * (h["net"] - a["net"]) + (0 if g["neutral_site"] else HOME),
                             "matchup_page": MATCHUP_PAGE["intercept"] + MATCHUP_PAGE["scale"] * (h["matchup_eff"] + a["matchup_eff"]) + MATCHUP_PAGE["pace"] * h["matchup_pace"] * a["matchup_pace"] / average_pace})
                for t in (g["home_id"], g["away_id"]):
                    so_far.setdefault(t, []).append(total)
        last, before = final, {}
        for g, total in zip(games, points, strict=True):
            for t in (g["home_id"], g["away_id"]):
                before.setdefault(t, []).append(total)
    return rows


def paired(gain: np.ndarray, weeks: list) -> tuple[float, float]:
    """The mean difference and its standard error, clustered by week."""
    _, at = np.unique([str(w) for w in weeks], return_inverse=True)
    return float(gain.mean()), float(np.sqrt((np.bincount(at, weights=gain - gain.mean()) ** 2).sum()) / len(gain))


def picks(ours: np.ndarray, line: np.ndarray, result: np.ndarray) -> list[int]:
    """Right, wrong and pushed, taking our side of the line in every game."""
    push = result == line
    right = (ours > line) == (result > line)
    return [int((right & ~push).sum()), int((~right & ~push).sum()), int(push.sum())]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=Path(__file__).resolve().parent / ".game_totals_cache")
    args = ap.parse_args()
    inputs: dict[str, dict] = {}
    rows = features(args.cache, inputs)
    fit = [r for r in rows if r["season"] in TRAIN]
    weights = np.linalg.lstsq(np.array([r["x"] for r in fit]), np.array([r["total"] for r in fit], dtype=float), rcond=None)[0]
    market = {r["game_id"]: r for y in HOLDOUT for r in read(args.cache, LINES, y, inputs).iter_rows(named=True)}
    held = [r | {"line": market[r["game_id"]]} for r in rows if r["season"] in HOLDOUT and r["game_id"] in market and None not in (market[r["game_id"]]["over_under"], market[r["game_id"]]["spread"])]

    def col(f) -> np.ndarray:  # noqa: ANN001
        return np.array([f(r) for r in held], dtype=float)

    total, margin, weeks = col(lambda r: r["total"]), col(lambda r: r["margin"]), [r["week"] for r in held]
    ours, average, matchup = col(lambda r: np.dot(r["x"], weights)), col(lambda r: r["average"]), col(lambda r: r["matchup_page"])
    close, opened = col(lambda r: r["line"]["over_under"]), col(lambda r: r["line"]["over_under_open"] if r["line"]["over_under_open"] is not None else np.nan)
    ours_m, close_m = col(lambda r: r["ours_margin"]), col(lambda r: -r["line"]["spread"])
    open_m = col(lambda r: -r["line"]["spread_open"] if r["line"]["spread_open"] is not None else np.nan)

    def miss(p: np.ndarray, actual: np.ndarray) -> float:
        return round(float(np.nanmean(np.abs(p - actual))), 2)

    versus = {name: paired(np.abs(ours - total) - np.abs(p - total), weeks) for name, p in (("average", average), ("matchup_page", matchup), ("close", close))}
    won = col(lambda r: r["won"])
    chance = np.array([0.5 * (1 + erf(m / SD / sqrt(2))) for m in ours_m])
    passed = all(versus[k][0] + 2 * versus[k][1] < 0 for k in ("average", "matchup_page"))
    out = {"script": "python/tools/fit_game_totals.py", "train": [TRAIN[0], TRAIN[-1]], "train_games": len(fit), "holdout": [HOLDOUT[0], HOLDOUT[-1]], "prior_games": PRIOR_GAMES,
           "weights": {k: round(float(v), 6) for k, v in zip(TERMS, weights, strict=True)},
           "record": {"games": len(held),
                      "total": {"miss": miss(ours, total), "open": miss(opened, total), "close": miss(close, total), "average": miss(average, total), "matchup_page": miss(matchup, total),
                                "bias": round(float((ours - total).mean()), 2), "picks": picks(ours, close, total), "versus": {k: [round(v, 3) for v in pair] for k, pair in versus.items()}},
                      "spread": {"miss": miss(ours_m, margin), "open": miss(open_m, margin), "close": miss(close_m, margin), "picks": picks(ours_m, close_m, margin)},
                      "winners": {"ours": int(((ours_m > 0) == (margin > 0)).sum()), "close": int((((close_m > 0) == (margin > 0)) & (close_m != 0)).sum()), "brier": round(float(((chance - won) ** 2).mean()), 4)}},
           "inputs": inputs}
    print("weights", out["weights"])
    print(json.dumps(out["record"], indent=1))
    if not passed:
        print("MISSED A GATE; nothing written")
        return 1
    OUT.write_text(json.dumps(out, indent=2) + "\n")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
