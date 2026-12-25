"""Fit what roster continuity has been worth to a college team the next season (/continuity on the site).

A team's opponent-adjusted net EPA per play this season, on last season's and three roster numbers known before the first game:
  off, def   the share of last season's offensive and defensive production on this season's roster (cfb_returning_production)
  portal     the share of the roster that came as transfers (cfb_team_portal)
Every number is taken less its season's FBS average, so the fit compares teams within a season: rosters turn over far more since 2021 than
before, and a raw fit would read that as a change in teams.

Checked by leaving out one season at a time, 2015 to 2026. The file is written only if the three numbers cut the absolute error of a forecast
from last season's result alone by more than two standard errors (clustered by season) and each has the sign it had in every left-out fit.
It is a small edge: recruiting talent, which this page leaves to /talent, says more.

Run (from python/): uv run python tools/fit_roster_continuity.py [--cache DIR]
Writes ../astro/src/static/roster-continuity-model.json, which the site reads (src/utils/rosterContinuity.ts).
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
SUMMARIES = ("espn_cfb_team_summaries", "cfb_team_summaries_{y}.parquet")
RETURNING = ("cfb_returning_production", "cfb_returning_production_{y}.parquet")
PORTAL = ("cfb_team_portal", "cfb_team_portal_{y}.parquet")
OUT = Path(__file__).resolve().parents[2] / "astro/src/static/roster-continuity-model.json"
SEASONS = range(2015, 2027)
INPUTS = ("off", "def", "portal")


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


def load(cache: Path, inputs: dict[str, dict]) -> pl.DataFrame:
    """One row per FBS team and season with every number, each less its season's average over the teams that have it."""
    c = pl.col
    team = c("team_id").cast(pl.Int64)
    net = {y: read(cache, SUMMARIES, y, inputs).select(team, net=c("net_adj_epa").cast(pl.Float64)) for y in range(SEASONS[0] - 1, SEASONS[-1] + 1)}
    out = []
    for y in SEASONS:
        returning = read(cache, RETURNING, y, inputs).filter(~c("is_estimated").fill_null(False)).select(team, off="off_returning", **{"def": "def_returning"})
        portal = read(cache, PORTAL, y, inputs).select(team, portal="portal_share")
        season = net[y].join(returning, on="team_id", how="left").join(portal, on="team_id", how="left").with_columns((c(k) - c(k).mean()) for k in INPUTS)
        season = season.join(net[y - 1].rename({"net": "last"}), on="team_id").drop_nulls()
        out.append(season.with_columns(c("net") - c("net").mean(), c("last") - c("last").mean(), season=pl.lit(y)))
    return pl.concat(out)


def fit(d: pl.DataFrame, columns: list[str]) -> np.ndarray:
    return np.linalg.lstsq(d.select(columns).to_numpy(), d["net"].to_numpy(), rcond=None)[0]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=Path(__file__).resolve().parent / ".roster_continuity_cache")
    args = ap.parse_args()
    inputs: dict[str, dict] = {}
    d = load(args.cache, inputs)
    full = ["last", *INPUTS]
    held, signs = [], []
    for y in SEASONS:
        rest, this = d.filter(pl.col("season") != y), d.filter(pl.col("season") == y)
        b, alone = fit(rest, full), fit(rest, ["last"])
        signs.append(np.sign(b[1:]))
        held.append(this.with_columns(alone=pl.Series(this["last"].to_numpy() * alone[0]), lift=pl.Series(this.select(INPUTS).to_numpy() @ b[1:]),
                                      ours=pl.Series(this.select(full).to_numpy() @ b)))
    h = pl.concat(held)
    error = (h["net"] - h["ours"]).abs(), (h["net"] - h["alone"]).abs()
    gain = h.with_columns(g=error[0] - error[1]).group_by("season").agg(pl.col("g").sum(), n=pl.len()).sort("season")
    mean = float(gain["g"].sum() / gain["n"].sum())
    se = float(np.sqrt(((gain["g"] - mean * gain["n"]) ** 2).sum()) / gain["n"].sum())
    b = np.round(fit(d, full), 4)
    steady = all((s == np.sign(b[1:])).all() for s in signs)
    fifths = (h.with_columns(fifth=((pl.col("lift").rank(descending=True) - 1) * 5 / h.height).floor().cast(pl.Int64) + 1, over=pl.col("net") - pl.col("alone"))
              .group_by("fifth").agg(teams=pl.len(), over=pl.col("over").mean(), better=(pl.col("over") > 0).mean()).sort("fifth"))
    out = {"script": "python/tools/fit_roster_continuity.py", "seasons": [SEASONS[0], SEASONS[-1]], "team_seasons": d.height,
           "weights": dict(zip(full, b.tolist())),
           "record": {"error": round(float(error[0].mean()), 4), "error_last_alone": round(float(error[1].mean()), 4), "gain": [round(mean, 5), round(se, 5)],
                      "seasons_better": int((gain["g"] < 0).sum()),
                      "fifths": [{"teams": r["teams"], "over": round(r["over"], 4), "better": round(r["better"], 3)} for r in fifths.iter_rows(named=True)]},
           "inputs": inputs}
    print(out["weights"], {k: v for k, v in out["record"].items() if k != "fifths"})
    for f in out["record"]["fifths"]:
        print("  ", f)
    if not (steady and mean + 2 * se < 0):
        print("MISSED A GATE; nothing written")
        return 1
    OUT.write_text(json.dumps(out, indent=2) + "\n")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
