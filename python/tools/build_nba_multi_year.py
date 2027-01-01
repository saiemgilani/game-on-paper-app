"""Build the saved copy behind /nba/players/multi-year: NBA RAPM over several seasons at once (astro/src/static/nba-multi-year.json).

    uv run --with scipy --with pyarrow python tools/build_nba_multi_year.py --last 2027 --out ../astro/src/static

`--last` is the END year of the newest season. Everything is read from public sportsdataverse-data releases (nba_stats_possessions,
nba_stats_schedules, nba_stats_player_season_stats). About three minutes and 6 GB of memory; rerun it whenever the page should move
forward: the file says the day it covers (`through`).

Four windows: three, five and all seasons with every possession counting the same, and `recent`, where a possession loses half its
weight every HALF_LIFE_DAYS. The ratings come from sportsdataverse-py (`nba_multiseason_rapm`, `nba_decay_rapm`), so the penalty is
that package's. It gives no standard errors, so those are worked out here from the same fit, and the run stops if this file's own
ratings and the package's differ at all.
"""

import argparse
import datetime as dt
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import polars as pl
from scipy import linalg
from sportsdataverse.nba.nba_loaders import (
    load_nba_stats_player_season_stats,
    load_nba_stats_possessions,
    load_nba_stats_schedules,
)
from sportsdataverse.nba.nba_rapm import build_rapm_design, rapm_penalty
from sportsdataverse.nba.nba_rapm_variants import (
    decay_weights,
    nba_decay_rapm,
    nba_multiseason_rapm,
)

RELEASE = "https://github.com/sportsdataverse/sportsdataverse-data/releases/tag/nba_stats_possessions"
#: END year of the first season with play-by-play
FIRST = 1997
#: preseason and All-Star games are left out; the league's cup games count
TYPES = ["regular-season", "play-in", "playoffs", "nba-cup"]
LINEUPS = [f"{side}_player_{i}" for side in ("off", "def") for i in range(1, 6)]
HALF_LIFE_DAYS = 550
#: seasons each window covers (None: all of them) and the possessions on offense a player needs to be listed
WINDOWS = {
    "three": (3, 3000),
    "five": (5, 5000),
    "recent": (9, 3000),
    "all": (None, 5000),
}
COLUMNS = [
    "window",
    "id",
    "name",
    "first",
    "last",
    "rating",
    "error",
    "offense",
    "offenseError",
    "defense",
    "defenseError",
    "possessions",
]


def season(end: int) -> pl.DataFrame:
    """One season's possessions with the day each game was played. The loaders take the START year."""
    game = pl.col("game_id").cast(pl.Utf8).str.zfill(10)
    games = (
        load_nba_stats_schedules(end - 1)
        .filter(pl.col("season_type").is_in(TYPES))
        .select(
            game,
            pl.col("game_date").cast(pl.Utf8).str.slice(0, 10).str.to_date(),
        )
        .unique("game_id")
    )
    return (
        load_nba_stats_possessions(end - 1)
        .select(game, pl.col("points").cast(pl.Float64), pl.col(LINEUPS).cast(pl.Int64))
        .drop_nulls()
        .join(games, on="game_id")
        .with_columns(season=pl.lit(end))
    )


def with_errors(p: pl.DataFrame, weights: np.ndarray) -> pl.DataFrame:
    """The ridge fit the package makes, with one standard error for offense, defense and their sum, in points per 100 possessions."""
    x, points, ids = build_rapm_design(p)
    n, total = len(ids), weights.sum()
    centre = np.asarray(x.T @ weights).ravel() / total
    gram = (x.T @ x.multiply(weights[:, None]).tocsr()).toarray()
    gram -= total * np.outer(centre, centre)
    gram[np.diag_indices_from(gram)] += rapm_penalty(p, "00")
    mean = weights @ points / total
    factor = linalg.cho_factor(gram, lower=True, overwrite_a=True)
    b = linalg.cho_solve(
        factor,
        np.asarray(x.T @ (weights * (points - mean))).ravel(),
        check_finite=False,
    )
    # what the fit leaves unexplained sets the size of the errors; a defender's coefficient is points allowed, so it is turned round
    left = points - mean - (x @ b - centre @ b)
    v = linalg.cho_solve(factor, np.eye(2 * n), overwrite_b=True)
    v *= 1e4 * (weights @ left**2) / total
    off, dfn = np.arange(n), np.arange(n, 2 * n)
    d = np.diag(v)
    return pl.DataFrame(
        {
            "player_id": ids,
            "o": 100 * b[off],
            "d": -100 * b[dfn],
            "offenseError": np.sqrt(d[off]),
            "defenseError": np.sqrt(d[dfn]),
            "error": np.sqrt(d[off] + d[dfn] - 2 * v[off, dfn]),
        }
    )


def window(p: pl.DataFrame, name: str, last: int, through: dt.date) -> pl.DataFrame:
    seasons, floor = WINDOWS[name]
    if seasons:
        p = p.filter(pl.col("season") > last - seasons)
    if name == "recent":
        rated = nba_decay_rapm(
            p, asof=through, half_life_days=float(HALF_LIFE_DAYS), league_id="00"
        ).rename({"o_decay_rapm": "offense", "d_decay_rapm": "defense"})
        weights = np.asarray(
            decay_weights(p["game_date"], through, float(HALF_LIFE_DAYS))
        )
    else:
        rated = nba_multiseason_rapm(p, league_id="00").rename(
            {"o_multiseason_rapm": "offense", "d_multiseason_rapm": "defense"}
        )
        weights = np.ones(p.height)
    # a frame, not the pandas one the package's return type also allows
    both = pl.DataFrame(rated).join(
        with_errors(p, weights), on="player_id", validate="1:1"
    )
    worst = max(
        float(np.abs((both["o"] - both["offense"]).to_numpy()).max()),
        float(np.abs((both["d"] - both["defense"]).to_numpy()).max()),
    )
    if both.height != rated.height or not worst <= 1e-6:
        raise SystemExit(f"{name}: this fit is not the package's ({worst})")
    played = (
        p.select("season", *LINEUPS)
        .unpivot(index="season", value_name="player_id")
        .group_by("player_id")
        .agg(first=pl.min("season"), last=pl.max("season"))
    )
    # ridge leaves the zero point loose, so 0 is set to the average player on the floor
    return (
        both.with_columns(
            pl.col("offense")
            - (pl.col("offense") * pl.col("off_poss")).sum() / pl.sum("off_poss"),
            pl.col("defense")
            - (pl.col("defense") * pl.col("def_poss")).sum() / pl.sum("def_poss"),
        )
        .with_columns(rating=pl.col("offense") + pl.col("defense"))
        .filter(pl.col("off_poss") >= floor)
        .join(played, on="player_id")
        .sort("rating", "player_id", descending=[True, False])
        .with_columns(window=pl.lit(name))
        # the two package functions return different columns
        .rename({"player_id": "id", "off_poss": "possessions"})
        .select(c for c in COLUMNS if c != "name")
    )


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("--last", type=int, required=True)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    ends = range(FIRST, args.last + 1)
    with ThreadPoolExecutor(6) as pool:
        p = pl.concat(pool.map(season, ends))
    if missing := set(ends) - set(p["season"].unique()):
        raise SystemExit(f"no possessions for {sorted(missing)}")
    through = p["game_date"].max()
    if not isinstance(through, dt.date):
        raise SystemExit("the schedules gave no game dates")
    names = (
        load_nba_stats_player_season_stats([e - 1 for e in ends])
        .select(
            pl.col("player_id").cast(pl.Int64),
            pl.col("player_name").alias("name"),
            pl.col("season").cast(pl.Int64),
        )
        .drop_nulls()
        .sort("season", "name")
        .unique("player_id", keep="last")
        .drop("season")
    )
    rows = pl.concat(window(p, name, args.last, through) for name in WINDOWS)
    rows = rows.join(names, left_on="id", right_on="player_id", how="left")
    if rows["name"].null_count():
        raise SystemExit(f"no name for {rows.filter(pl.col('name').is_null())['id']}")
    rows = rows.select(
        pl.col(c).round(2) if rows.schema[c].is_float() else pl.col(c) for c in COLUMNS
    )
    file = {
        "source": RELEASE,
        "license": "CC BY 4.0, https://creativecommons.org/licenses/by/4.0/",
        "through": through.isoformat(),
        "season": args.last,
        "halfLifeDays": HALF_LIFE_DAYS,
        "windows": {
            name: {"first": args.last - n + 1 if n else FIRST, "floor": floor}
            for name, (n, floor) in WINDOWS.items()
        },
        "columns": COLUMNS,
        "rows": [list(r) for r in rows.rows()],
    }
    text = json.dumps(
        file, ensure_ascii=False, separators=(",", ":"), allow_nan=False
    ).replace("],[", "],\n[")
    (args.out / "nba-multi-year.json").write_text(
        text + "\n", encoding="utf-8", newline="\n"
    )
    print(rows.group_by("window", maintain_order=True).len(), through)


if __name__ == "__main__":
    main()
