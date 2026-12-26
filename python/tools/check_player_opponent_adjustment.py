"""Does taking the defenses out of a college player's EPA per play make it say more about him? (ACC-2026-0300, gate M-ADJ-PLAYER)

The rule below was committed before the first scoring run. One scoring run; the record is ../tests/fixtures/player_opponent_adjustment.json.

THE NUMBER
  For each category (passing, rushing, receiving) and each of a player's games against an FBS defense:
    adjusted EPA = his EPA - his plays * (what that defense allowed that season - what the average FBS defense allowed)
  "Allowed" is the opponent-adjusted, shrunk EPA per play cfb_adjusted_breakdowns already publishes: epa_pass_def_shrunk for passing and
  receiving, epa_rush_def_shrunk for rushing. No constant is fitted. A game against a team outside the FBS has no such number, so it is
  left out of BOTH versions. A season's value is the total over those games divided by the plays.

THE PAIRS
  One player (team and name) with at least FLOOR plays in two seasons in a row, 2014 to 2026: 100 dropbacks, 50 carries, 30 targets.
  Every value is taken less its season's play-weighted average over the players in the pairs.

THE GATES, for each category on its own; all three have to hold for that category to be shown, and none is lowered afterwards
  G1 stability    correlation of a season with the next, adjusted less raw: above zero by more than two standard errors.
  G2 prediction   next season's raw EPA per play, given the defenses he then faced, forecast from this season's adjusted value and from
                  this season's raw value. Both forecasts are lines fitted on the pairs of the other seasons (leaving out one next season
                  at a time) and both are given next season's schedule. Adjusted less raw squared error, weighted by next season's plays:
                  below zero by more than two standard errors.
  G3 low samples  the same difference in squared error among the third of the pairs with the fewest plays this season: not above zero.
  Standard errors are from 2,000 bootstrap draws of whole teams (seed 300), since teammates share a schedule and a program keeps one.

Run (from python/): uv run python tools/check_player_opponent_adjustment.py [--cache DIR] [--counts]
--counts prints how many games, players and pairs there are and scores nothing.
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
OUT = Path(__file__).resolve().parents[1] / "tests/fixtures/player_opponent_adjustment.json"
SEASONS = range(2014, 2027)
DRAWS, SEED = 2000, 300
c = pl.col

# category -> (release tag, file, name column, plays, the defense's column, floor)
CATEGORIES = {
    "passing": ("espn_cfb_adv_passing", "adv_passing_{y}.parquet", "passer_player_name", c("Att") + c("Sck").fill_null(0), "epa_pass_def_shrunk", 100),
    "rushing": ("espn_cfb_adv_rushing", "adv_rushing_{y}.parquet", "rusher_player_name", c("Car"), "epa_rush_def_shrunk", 50),
    "receiving": ("espn_cfb_adv_receiving", "adv_receiving_{y}.parquet", "receiver_player_name", c("Tar"), "epa_pass_def_shrunk", 30),
}


def read(cache: Path, tag: str, name: str, inputs: dict[str, dict]) -> pl.DataFrame:
    path = cache / name
    if not path.exists():
        cache.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(f"{RELEASES}/{tag}/{name}", timeout=120) as r:  # noqa: S310 (a fixed https host)
            path.write_bytes(r.read())
    body = path.read_bytes()
    inputs[name] = {"size": len(body), "sha256": hashlib.sha256(body).hexdigest()}
    return pl.read_parquet(path)


def player_games(cache: Path, category: str, y: int, inputs: dict[str, dict]) -> pl.DataFrame:
    """One row per player and game against an FBS defense: plays, EPA, and the defense's number less the FBS average."""
    tag, name, player, plays, term, _ = CATEGORIES[category]
    games = read(cache, "espn_cfb_adv_team_gamelog", f"adv_team_gamelog_{y}.parquet", inputs).select("game_id", "team_id", "opponent_id")
    defenses = (read(cache, "cfb_adjusted_breakdowns", f"cfb_adjusted_breakdowns_{y}.parquet", inputs)
                .select(opponent_id="team_id", defense=c(term) - c(term).mean()).drop_nulls())
    return (read(cache, tag, name.format(y=y), inputs)
            .select("game_id", team_id="pos_team_id", player=player, plays=plays.cast(pl.Float64), epa=c("EPA"))
            .filter(c("player").is_not_null(), c("epa").is_not_null(), c("plays") > 0)
            .join(games.unique(["game_id", "team_id"]), on=["game_id", "team_id"]).join(defenses, on="opponent_id"))


def pairs(cache: Path, category: str, inputs: dict[str, dict]) -> pl.DataFrame:
    """A player's season beside his next one: raw and adjusted values, the schedule each was played against, and the plays."""
    seasons = pl.concat([
        player_games(cache, category, y, inputs).group_by("team_id", "player").agg(
            games=pl.len(), n=c("plays").sum(), raw=c("epa").sum() / c("plays").sum(), faced=(c("defense") * c("plays")).sum() / c("plays").sum(),
        ).with_columns(season=pl.lit(y)) for y in SEASONS
    ]).filter(c("n") >= CATEGORIES[category][5]).with_columns(adj=c("raw") - c("faced"))
    after = seasons.with_columns(c("season") - 1).rename({k: f"{k}_next" for k in ("games", "n", "raw", "faced", "adj")})
    d = seasons.join(after, on=["team_id", "player", "season"]).sort("season", "team_id", "player")
    for k in ("raw", "faced", "adj"):
        for tail in ("", "_next"):
            w = c(f"n{tail}")
            d = d.with_columns((c(k + tail) - (c(k + tail) * w).sum().over("season") / w.sum().over("season")).alias(k + tail))
    return d


def forecast_errors(d: pl.DataFrame, value: str) -> np.ndarray:
    """Squared error of next season's raw value less the schedule he then faced, forecast from `value`, each season left out in turn."""
    x, y, w, season = d[value].to_numpy(), (d["raw_next"] - d["faced_next"]).to_numpy(), d["n_next"].to_numpy(), d["season"].to_numpy()
    out = np.empty(len(x))
    for s in np.unique(season):
        rest, this = season != s, season == s
        slope = (w[rest] * x[rest] * y[rest]).sum() / (w[rest] * x[rest] ** 2).sum()
        out[this] = (y[this] - slope * x[this]) ** 2
    return out


def score(d: pl.DataFrame) -> dict:
    v = {k: d[k].to_numpy() for k in ("raw", "raw_next", "adj", "adj_next", "n", "n_next")}
    gain = forecast_errors(d, "adj") - forecast_errors(d, "raw")
    low = v["n"] <= np.quantile(v["n"], 1 / 3)
    _, team = np.unique(d["team_id"].to_numpy(), return_inverse=True)
    members = [np.flatnonzero(team == t) for t in range(team.max() + 1)]

    def numbers(i: np.ndarray) -> tuple[float, float]:
        r = np.corrcoef(v["adj"][i], v["adj_next"][i])[0, 1] - np.corrcoef(v["raw"][i], v["raw_next"][i])[0, 1]
        return r, np.average(gain[i], weights=v["n_next"][i])

    everyone = np.arange(d.height)
    rng = np.random.default_rng(SEED)
    draws = np.array([numbers(np.concatenate([members[t] for t in rng.integers(0, len(members), len(members))])) for _ in range(DRAWS)])
    (r, g), (r_se, g_se) = numbers(everyone), draws.std(axis=0, ddof=1)
    g_low = float(np.average(gain[low], weights=v["n_next"][low]))
    passed = {"G1": bool(r - 2 * r_se > 0), "G2": bool(g + 2 * g_se < 0), "G3": bool(g_low <= 0)}
    return {
        "pairs": d.height, "teams": len(members),
        "stability": {"raw": round(float(np.corrcoef(v["raw"], v["raw_next"])[0, 1]), 4), "adjusted": round(float(np.corrcoef(v["adj"], v["adj_next"])[0, 1]), 4),
                      "gain": round(float(r), 4), "se": round(float(r_se), 4)},
        "prediction": {"raw": round(float(np.average(forecast_errors(d, "raw"), weights=v["n_next"])), 6), "gain": round(float(g), 6), "se": round(float(g_se), 6)},
        "low_samples": {"pairs": int(low.sum()), "most_plays": float(v["n"][low].max()), "gain": round(g_low, 6)},
        "gates": passed, "shown": all(passed.values()),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=Path(__file__).resolve().parent / ".player_opponent_cache")
    ap.add_argument("--counts", action="store_true")
    args = ap.parse_args()
    inputs: dict[str, dict] = {}
    data = {k: pairs(args.cache, k, inputs) for k in CATEGORIES}
    for k, d in data.items():
        print(k, "pairs", d.height, "teams", d["team_id"].n_unique(), "seasons", d["season"].min(), d["season"].max(), "median plays", d["n"].median(), "games", d["games"].median())
    if args.counts:
        return 0
    record = {k: score(d) for k, d in data.items()}
    for k, r in record.items():
        print(k, json.dumps(r))
    OUT.write_text(json.dumps({"script": "python/tools/check_player_opponent_adjustment.py", "seasons": [SEASONS[0], SEASONS[-1]],
                               "record": record, "inputs": inputs}, indent=2) + "\n")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
