"""Fit how college football's closing point spreads add up to a team rating (the Market column of the GoP vs Polls view of /rankings).

The rating through week w is the set of team numbers that best explains the regular season's closing spreads so far, in points:
  expected home margin (the spread, sign turned) = home rating - away rating + home edge (none at a neutral site)
fitted by weighted least squares over the games between two FBS teams (cfb_matchup_line):
  decay       a game k weeks before w counts decay^k, so a line from September says little by November
  prior       every team starts at `carry` times last season's final rating, which counts as `prior` games played in week 0 (it fades by
              `decay` too); a team with no last season starts from the NEW_TEAM percentile of last season's ratings
  home edge   starts at HOME points, as if it had been seen in HOME_GAMES games
Last season's final rating is the same fit on all its regular-season lines at equal weight, each team pulled to zero by LAST_PRIOR games.

It reads betting lines only, never a result, so it is what the market thinks, not a forecast of ours. It is judged by the lines it has not
seen: the mean absolute miss on the next week's closing spreads.

Split: decay, prior and carry were chosen on 2016 to 2021 and scored once on 2022 to 2026. The rule, set before that run: the file is written
only if the choice beats (a) this season's lines at equal weight with no last season and (b) last season's rating alone, each by more than
two standard errors, clustered by week. A prior that does not fade was tried in the same grid and lost.

Run (from python/): uv run python tools/fit_market_rating.py [--cache DIR]
Writes ../astro/src/static/market-rating-model.json, which the site reads (src/utils/marketRating.ts).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import urllib.request
from concurrent.futures import ProcessPoolExecutor
from itertools import product
from pathlib import Path
from typing import NamedTuple

import numpy as np
import polars as pl

RELEASE = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/cfb_matchup_line"
FILE = "cfb_matchup_line_{y}.parquet"
OUT = Path(__file__).resolve().parents[2] / "astro/src/static/market-rating-model.json"
FIRST, TRAIN, HOLDOUT = 2015, range(2016, 2022), range(2022, 2027)
HOME, HOME_GAMES, LAST_PRIOR, NEW_TEAM = 2.5, 5, 0.05, 10


class Setting(NamedTuple):
    decay: float
    prior: float
    carry: float
    fades: bool = True


GRID = [
    *(Setting(d, p, c) for d, p, c in product((0.3, 0.4, 0.5, 0.6, 0.7, 0.8), (0.2, 0.5, 1, 2, 4), (0.8, 0.9, 1))),
    *(Setting(d, p, c, False) for d, p, c in product((0.3, 0.4, 0.5, 0.6), (0.02, 0.05, 0.1, 0.15, 0.2), (0.8, 0.9, 1))),
]
RIVALS = {"equal_weight": Setting(1, 0.05, 0, False), "last_season": Setting(1, 1e6, 0.9, False)}
Lines = dict[str, np.ndarray]


def read(cache: Path, y: int, inputs: dict[str, dict]) -> Lines:
    name = FILE.format(y=y)
    path = cache / name
    if not path.exists():
        cache.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(f"{RELEASE}/{name}", timeout=120) as r:  # noqa: S310 (a fixed https host)
            path.write_bytes(r.read())
    body = path.read_bytes()
    inputs[name] = {"size": len(body), "sha256": hashlib.sha256(body).hexdigest()}
    d = pl.read_parquet(path).filter((pl.col("season_type") == "regular") & pl.col("spread").is_not_null())
    return {"week": d["week"].to_numpy(), "home": d["home_team_id"].to_numpy(), "away": d["away_team_id"].to_numpy(),
            "site": 1.0 - d["neutral_site"].cast(pl.Float64).to_numpy(), "margin": -d["spread"].to_numpy()}


def solve(g: Lines, week: int, start: dict[int, float], new: float, prior: float, decay: float) -> tuple[dict[int, float], float]:
    """Every team's rating and the home edge, from the lines through `week`."""
    teams = np.unique(np.concatenate([g["home"], g["away"]]))
    n, seen = len(teams), g["week"] <= week
    x = np.zeros((int(seen.sum()), n + 1))
    at = np.arange(len(x))
    x[at, np.searchsorted(teams, g["home"][seen])] = 1
    x[at, np.searchsorted(teams, g["away"][seen])] = -1
    x[:, n] = g["site"][seen]
    weight = decay ** (week - g["week"][seen])
    pull = np.append(np.full(n, float(prior)), HOME_GAMES)
    toward = np.append([start.get(int(t), new) for t in teams], HOME)
    b = np.linalg.solve((x * weight[:, None]).T @ x + np.diag(pull), (x * weight[:, None]).T @ g["margin"][seen] + pull * toward)
    return dict(zip(teams.tolist(), b[:n].tolist(), strict=True)), float(b[n])


def last_ratings(g: Lines) -> tuple[dict[int, float], float]:
    r, _ = solve(g, 99, {}, 0.0, LAST_PRIOR, 1.0)
    mean = float(np.mean(list(r.values())))
    r = {t: v - mean for t, v in r.items()}
    return r, float(np.percentile(list(r.values()), NEW_TEAM))


def misses(lines: dict[int, Lines], seasons: range, s: Setting) -> np.ndarray:
    """One row a season and week: games in the week after it, and the summed absolute miss on their closing spreads."""
    out = []
    for y in seasons:
        g = lines[y]
        last, new = last_ratings(lines[y - 1])
        start = {t: v * s.carry for t, v in last.items()}
        for week in range(1, int(g["week"].max())):
            r, home = solve(g, week, start, new * s.carry, s.prior * (s.decay**week if s.fades else 1), s.decay)
            k = g["week"] == week + 1
            guess = np.array([r[a] - r[b] for a, b in zip(g["home"][k].tolist(), g["away"][k].tolist(), strict=True)]) + home * g["site"][k]
            out.append((y, week, int(k.sum()), float(np.abs(g["margin"][k] - guess).sum())))
    return np.array(out)


def miss(rows: np.ndarray) -> float:
    return float(rows[:, 3].sum() / rows[:, 2].sum())


_LINES: dict[int, Lines] = {}


def _share(lines: dict[int, Lines]) -> None:
    _LINES.update(lines)


def _tune(s: Setting) -> float:
    return miss(misses(_LINES, TRAIN, s))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=Path(__file__).resolve().parent / ".market_rating_cache")
    ap.add_argument("--jobs", type=int, default=4)
    args = ap.parse_args()
    inputs: dict[str, dict] = {}
    lines = {y: read(args.cache, y, inputs) for y in range(FIRST, HOLDOUT[-1] + 1)}
    with ProcessPoolExecutor(args.jobs, initializer=_share, initargs=(lines,)) as pool:
        tuned = dict(zip(GRID, pool.map(_tune, GRID, chunksize=5), strict=True))
    best = min(tuned, key=tuned.__getitem__)
    ours = misses(lines, HOLDOUT, best)
    games = ours[:, 2].sum()
    record = {"games": int(games), "miss": round(miss(ours), 3), "tuning_miss": round(tuned[best], 3),
              "tuning_miss_without_fading": round(min(v for s, v in tuned.items() if not s.fades), 3),
              "by_season": {str(y): round(miss(ours[ours[:, 0] == y]), 2) for y in HOLDOUT},
              "by_weeks": {f"{lo}-{hi}": round(miss(ours[(ours[:, 1] >= lo) & (ours[:, 1] <= hi)]), 2) for lo, hi in ((1, 3), (4, 8), (9, 99))}}
    passed = best.fades
    for name, s in RIVALS.items():
        rival = misses(lines, HOLDOUT, s)
        gap = ours[:, 3] - rival[:, 3]
        gain = gap.sum() / games
        se = float(np.sqrt(((gap - gain * ours[:, 2]) ** 2).sum()) / games)
        record[name] = {"miss": round(miss(rival), 3), "gain": [round(float(gain), 3), round(se, 3)]}
        passed &= bool(gain + 2 * se < 0)
    print(best)
    print(json.dumps(record, indent=1))
    if not passed:
        print("MISSED A GATE; nothing written")
        return 1
    out = {"script": "python/tools/fit_market_rating.py", "train": [TRAIN[0], TRAIN[-1]], "holdout": [HOLDOUT[0], HOLDOUT[-1]],
           "decay": best.decay, "prior": best.prior, "carry": best.carry, "home": HOME, "home_games": HOME_GAMES, "last_prior": LAST_PRIOR, "new_team": NEW_TEAM,
           "record": record, "inputs": inputs}
    OUT.write_text(json.dumps(out, indent=2) + "\n")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
