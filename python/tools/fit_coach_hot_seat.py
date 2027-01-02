"""Fit how often an FBS head coach with these results was gone a year later, for the hot seat board.

One row a team and season from 2006: the coach of its first game that season, unless that coach was an interim. The outcome is 1
when the coach held no game of the team's next season and was no other FBS team's head coach then either, so a coach who moved
up is not counted as gone; one who retired, left for the NFL or was let go is, because no source we hold says which. Inputs, all
from the games the coach held, on the site's own expected wins (static/coach-expected-wins.json):
  now      wins above expected per 12 games this season (over at least 8 games, so a short season moves it less)
  rate     share of this season's games won
  before   wins above expected per 12 games over the two seasons before on the same job (over at least 12 games; 0 without any)
  first    1 in the first season on the job
  second   1 in the second
2004 and 2005 are left out: the coaches' records start in 2004, so nobody's years on the job are known there.

Split: the inputs were picked by leave-one-season-out scores inside 2006-2018 from ten sets set down beforehand, then fitted on
2006-2018 and scored on 2019-2025 (Jan 2, 2027; scored twice, the first time with 2004 and 2005 wrongly in the fit, which gave
0.1016 against 0.1018). It is written only if, on those seasons, its Brier score beats both the plain average and a fit
on the win rate alone by more than two standard errors, and its calibration slope is within 0.2 of 1.

Input: the head coach games the site itself works out (astro/src/utils/headCoaches.ts coachGames), as JSON. From astro/, with the
four tables it takes saved as tables.json ({stints, games, talent, net}):
  npx esbuild src/utils/headCoaches.ts --bundle --format=esm --platform=node --outfile=/tmp/hc.mjs
  node -e "import('/tmp/hc.mjs').then(m=>process.stdout.write(JSON.stringify(m.coachGames(JSON.parse(require('fs').readFileSync('tables.json'))))))" > games.json
Run (from python/): uv run python tools/fit_coach_hot_seat.py games.json [--check teams.json]
Writes ../astro/src/static/coach-hot-seat.json. --check writes each row's points for a games file instead, for the site's tests.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

OUT = Path(__file__).resolve().parents[2] / "astro/src/static/coach-hot-seat.json"
FIRST, TRAIN_LAST = 2006, 2018
SLOPE_TOLERANCE = 0.2
COLS = ("now", "rate", "before", "first", "second")
TOP = 10


def per12(games: list[dict], floor: int) -> float:
    held = [g for g in games if g["chance"] is not None]
    return 12 * sum(g["won"] - g["chance"] for g in held) / max(len(held), floor) if held else 0.0


def rows(games: list[dict]) -> list[dict]:
    by: dict[tuple[int, int], list[dict]] = defaultdict(list)
    for g in games:
        by[(g["team"], g["season"])].append(g)
    newest = max(s for _, s in by)
    heads = {(g["coach"], g["season"], g["team"]) for g in games if not g["interim"]}
    jobs = defaultdict(set)
    for coach, season, team in heads:
        jobs[(coach, season)].add(team)
    out = []
    for (team, season), own in sorted(by.items()):
        coach = own[0]["coach"]
        now = [g for g in own if g["coach"] == coach]
        if season < FIRST or own[0]["interim"] or all(g["chance"] is None for g in now):
            continue
        since, prior = season, []
        while any(g["coach"] == coach for g in by.get((team, since - 1), [])):
            since -= 1
            if season - since <= 2:
                prior += [g for g in by[(team, since)] if g["coach"] == coach]
        gone = None
        if season < newest and (team, season + 1) in by:
            gone = int((coach, season + 1, team) not in heads and not jobs[(coach, season + 1)])
        out.append({
            "team": team, "season": season, "coach": coach, "gone": gone, "now": per12(now, 8), "rate": sum(g["won"] for g in now) / len(now),
            "before": per12(prior, 12), "first": int(since == season), "second": int(since == season - 1),
        })
    return out


def fit(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    b = np.zeros(x.shape[1])
    for _ in range(50):
        p = 1 / (1 + np.exp(-x @ b))
        step = np.linalg.solve((x * (p * (1 - p))[:, None]).T @ x, x.T @ (y - p))
        b += step
        if np.abs(step).max() < 1e-10:
            return b
    raise RuntimeError("the logistic fit did not converge")


def design(data: list[dict], *cols: str) -> np.ndarray:
    return np.array([[1.0, *(r[c] for c in cols)] for r in data])


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("games", type=Path)
    ap.add_argument("--check", type=Path)
    args = ap.parse_args()
    data = rows(json.loads(args.games.read_text()))
    if args.check:
        model = json.loads(OUT.read_text())
        w, mean = model["weights"], model["means"]
        args.check.write_text(json.dumps([
            [r["team"], r["season"], r["coach"], r["gone"], *(round(10 * w[c] * (r[c] - mean[c]), 4) for c in COLS),
             round(float(1 / (1 + np.exp(-(w["intercept"] + sum(w[c] * r[c] for c in COLS))))), 6)] for r in data]))
        return 0
    known = [r for r in data if r["gone"] is not None]
    train, held = [r for r in known if r["season"] <= TRAIN_LAST], [r for r in known if r["season"] > TRAIN_LAST]
    y, hy = (np.array([r["gone"] for r in d], float) for d in (train, held))
    b = np.round(fit(design(train, *COLS), y), 4)  # what the site multiplies by, so what is scored
    p = 1 / (1 + np.exp(-design(held, *COLS) @ b))
    loss = (p - hy) ** 2
    rate = 1 / (1 + np.exp(-design(held, "rate") @ fit(design(train, "rate"), y)))
    vs = {}
    for k, q in {"average": np.full(len(hy), y.mean()), "win_rate": rate}.items():
        d = loss - (q - hy) ** 2
        vs[k] = (round(float(((q - hy) ** 2).mean()), 4), round(float(d.mean()), 5), round(float(d.std(ddof=1) / np.sqrt(len(d))), 5))
    slope = float(fit(np.c_[np.ones(len(p)), np.log(p / (1 - p))], hy)[1])
    seasons = np.array([r["season"] for r in held])
    top = [int(hy[np.flatnonzero(seasons == s)[np.argsort(-p[seasons == s], kind="stable")[:TOP]]].sum()) for s in np.unique(seasons)]
    passed = all(m + 2 * se < 0 for _, m, se in vs.values()) and abs(slope - 1) <= SLOPE_TOLERANCE
    x = design(train, *COLS)
    out = {
        "script": "python/tools/fit_coach_hot_seat.py", "train": [FIRST, TRAIN_LAST], "holdout": [int(seasons.min()), int(seasons.max())],
        "weights": dict(zip(["intercept", *COLS], b.tolist())), "means": dict(zip(COLS, np.round(x[:, 1:].mean(axis=0), 4).tolist())),
        "train_n": len(y), "holdout_n": len(hy), "brier": round(float(loss.mean()), 4), **{f"vs_{k}": list(v) for k, v in vs.items()},
        "slope": round(slope, 3), "gone": round(float(hy.mean()), 4), "mean_chance": round(float(p.mean()), 4), "top": TOP, "top_gone": top,
    }
    print("passed" if passed else "MISSED A GATE", out)
    if not passed:
        print("nothing written")
        return 1
    OUT.write_text(json.dumps(out, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
