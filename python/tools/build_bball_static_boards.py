"""Build the saved copies behind three basketball pages, from public sportsdataverse-data releases (astro/src/static/*.json).

    stretches   /nba/players/stretches (ACC-2026-0471)      nba-best-stretches.json
    pros        /mbb/pros (ACC-2026-0465)                   mbb-college-pros.json
    defense     /nba/players/shot-defense (ACC-2026-0257)   nba-shot-defense.json

Each covers finished seasons only, so rerun it once a year, after the release has the season's last game. `--last` is that season's END year.

    base=https://github.com/sportsdataverse/sportsdataverse-data/releases/download
    curl -LO $base/<tag>/<file>.parquet   # the tag and files are in SOURCES
    uv run python tools/build_bball_static_boards.py stretches --files <dir> --last 2026 --out ../astro/src/static
"""

import argparse
import json
from pathlib import Path

import polars as pl

RELEASES = "https://github.com/sportsdataverse/sportsdataverse-data/releases/tag"
SOURCES = {
    "stretches": "nba_best_stretches",  # nba_best_stretches.parquet
    "pros": "nba_college_to_pro",  # nba_players_from_college.parquet, mens_college_seasons_to_nba.parquet
    "defense": "nba_stats_shooting",  # player_shot_defense_{2014..last}.parquet
}
OUT = {
    "stretches": "nba-best-stretches.json",
    "pros": "mbb-college-pros.json",
    "defense": "nba-shot-defense.json",
}

#: players a decade and length on the stretches page. A player's best stretch of all is also the best of its decade, so the
#: first TOP of every decade hold the first TOP overall too.
TOP = 50
#: shots defended within six feet of the rim that a season needs to be listed
RIM_FLOOR = 150

#: NBA ids whose college seasons in the release belong to someone else of the same name; their school is right
WRONG_SEASONS = {
    "1630639": "A.J. Lawson",  # South Carolina, not McNeese
    "201274": "Ivan Johnson",  # Cal State San Bernardino, not Alabama State
}
#: ESPN ids of the Division I schools whose name can't be read off a player with a college season in the release: none has one,
#: or, for "Miami", the only one finished somewhere else (Baylor)
SCHOOL_IDS = {
    "American University": 44,
    "Ball State": 2050,
    "Cal State Northridge": 2463,
    "California State-Fullerton": 2239,
    "Central Michigan": 2117,
    "Detroit": 2174,
    "Holy Cross": 107,
    "Kent State": 2309,
    "Manhattan": 2363,
    "Miami": 2390,
    "North Carolina Central": 2428,
    "North Dakota": 155,
    "Portland": 2501,
    "Portland State": 2502,
    "Western Carolina": 2717,
    "Wisc.-Green Bay": 2739,
}
#: colleges below Division I that a linked college season names
BELOW_DIVISION_1 = [2369, 2404, 2654]


def stretches(files: Path, last: int) -> dict:
    table = pl.read_parquet(files / "nba_best_stretches.parquet").filter(
        pl.col("n_seasons") > 1, pl.col("last_season") <= last
    )
    best = (
        table.sort("rating", descending=True)
        .unique(["n_seasons", "decade", "player_id"], keep="first", maintain_order=True)
        .group_by("n_seasons", "decade", maintain_order=True)
        .head(TOP)
        .sort("n_seasons", "rating", descending=[False, True])
    )
    rows = best.select(
        years="n_seasons",
        decade="decade",
        last="last_season",
        id="player_id",
        name="player_name",
        rating=pl.col("rating").round(2),
        off=pl.col("o_rating").round(2),
        def_=pl.col("d_rating").round(2),
        error=pl.col("rating_se").round(2),
        poss="off_poss",
    ).rename({"def_": "def"})
    return {"columns": rows.columns, "rows": rows.rows()}


def pros(files: Path, last: int) -> dict:
    players = pl.read_parquet(files / "nba_players_from_college.parquet").filter(
        pl.col("nba_games") > 0
    )
    if players["last_nba_season"].max() != last:
        raise SystemExit(
            f"the release runs through {players['last_nba_season'].max()}, not {last}"
        )
    named = dict(players.select("nba_id", "player_name").iter_rows())
    if any(named.get(k) != v for k, v in WRONG_SEASONS.items()):
        raise SystemExit("WRONG_SEASONS names an id that is someone else's")
    # the last Division I season says which school a transfer finished at; the draft's school name fills in the rest
    seasons = (
        pl.read_parquet(files / "mens_college_seasons_to_nba.parquet")
        .filter(
            pl.col("nba_id").is_not_null(),
            ~pl.col("nba_id").is_in(list(WRONG_SEASONS)),
            ~pl.col("team_id").cast(pl.Int64).is_in(BELOW_DIVISION_1),
        )
        .sort("season")
        .group_by("nba_id")
        .agg(pl.col("team_id").last().cast(pl.Int64).alias("finished"))
    )
    players = players.join(seasons, on="nba_id", how="left")
    known = (
        players.drop_nulls(["school", "finished"])
        .group_by("school", "finished")
        .len()
        .sort("len", "finished", descending=[True, False])
        .unique("school", keep="first", maintain_order=True)
        .select("school", pl.col("finished").alias("usual"))
    )
    by_hand = pl.DataFrame(
        {"school": list(SCHOOL_IDS), "hand": list(SCHOOL_IDS.values())}
    )
    players = (
        players.join(known, on="school", how="left")
        .join(by_hand, on="school", how="left")
        .with_columns(espn=pl.coalesce("finished", "hand", "usual"))
    )
    left = players.filter(pl.col("espn").is_null(), pl.col("school").is_not_null())
    print(f"{left.height} left out, no Division I school:", *left["school"], sep="\n  ")
    rows = (
        players.drop_nulls("espn")
        .sort("nba_war", descending=True)
        .select(
            school="espn",
            id=pl.col("nba_id").cast(pl.Int64),
            name="player_name",
            # an undrafted player's class is the year they reached the NBA
            entered=pl.when(pl.col("overall_pick").is_null())
            .then(pl.col("first_nba_season") - 1)
            .otherwise(pl.col("class_year"))
            .cast(pl.Int64),
            pick="overall_pick",
            round="draft_round",
            first="first_nba_season",
            last="last_nba_season",
            games="nba_games",
            minutes=pl.col("nba_minutes").round(0).cast(pl.Int64),
            war=pl.col("nba_war").round(1),
        )
    )
    return {"through": last, "columns": rows.columns, "rows": rows.rows()}


def defense(files: Path, last: int) -> dict:
    kinds = {"less-than-6ft": "rim", "2-pointers": "two", "3-pointers": "three"}
    table = pl.concat(
        [
            pl.read_parquet(files / f"player_shot_defense_{y}.parquet")
            for y in range(2014, last + 1)
        ],
        how="diagonal_relaxed",
    ).filter(
        pl.col("season_type") == "regular-season",
        pl.col("per_mode") == "totals",
        pl.col("defense_category").is_in(list(kinds)),
    )
    # a few traded players have one row a team, each with its own share of the shots: add them up. `normal` is what the same
    # shooters usually make from there, so it is averaged over the shots.
    one = table.group_by("season", "player_id", "defense_category").agg(
        pl.col("player_name").first(),
        pl.col("player_last_team_id").first(),
        pl.col("player_last_team_abbreviation").first(),
        pl.col("player_position").sort_by("gp").last(),
        pl.col("gp").sum(),
        pl.col("d_fgm").sum(),
        pl.col("d_fga").sum(),
        normal=(pl.col("normal_fg_pct") * pl.col("d_fga")).sum()
        / pl.col("d_fga").sum(),
    )
    parts = {
        kind: one.filter(pl.col("defense_category") == name)
        for name, kind in kinds.items()
    }
    key = ["season", "player_id"]
    rows = parts["rim"].filter(pl.col("d_fga") >= RIM_FLOOR)
    for kind in ("two", "three"):
        rows = rows.join(
            parts[kind].select(
                *key,
                pl.col("d_fgm").alias(f"{kind}_m"),
                pl.col("d_fga").alias(f"{kind}_a"),
                pl.col("normal").alias(f"{kind}_n"),
            ),
            on=key,
            how="left",
        )
    rows = rows.sort("season", "player_id").select(
        "season",
        id="player_id",
        name="player_name",
        team="player_last_team_id",
        tricode="player_last_team_abbreviation",
        pos="player_position",
        games="gp",
        rim=pl.col("d_fga").cast(pl.Int64),
        rimPct=(pl.col("d_fgm") / pl.col("d_fga")).round(3),
        rimDiff=(pl.col("d_fgm") / pl.col("d_fga") - pl.col("normal")).round(3),
        two=pl.col("two_a").cast(pl.Int64),
        twoDiff=(pl.col("two_m") / pl.col("two_a") - pl.col("two_n")).round(3),
        three=pl.col("three_a").fill_null(0).cast(pl.Int64),
    )
    by_season = {
        str(s): rows.filter(pl.col("season") == s).drop("season").rows()
        for s in rows["season"].unique().sort()
    }
    # everybody's shots in the season, listed or not: made of shot, and against what the shooters usually make
    whole = one.group_by("season", "defense_category").agg(
        pct=pl.col("d_fgm").sum() / pl.col("d_fga").sum(),
        normal=(pl.col("normal") * pl.col("d_fga")).sum() / pl.col("d_fga").sum(),
    )
    pooled = {(s, kinds[c]): (pct, n) for s, c, pct, n in whole.iter_rows()}
    average = {}
    for season in range(2014, last + 1):
        (rim, rim_n), (two, two_n) = pooled[season, "rim"], pooled[season, "two"]
        average[str(season)] = {
            "rimPct": round(rim, 3),
            "rimDiff": round(rim - rim_n, 3) + 0.0,
            "twoDiff": round(two - two_n, 3) + 0.0,
        }
    return {
        "floor": RIM_FLOOR,
        "average": average,
        "columns": rows.columns[1:],
        "seasons": by_season,
    }


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("board", choices=list(OUT))
    ap.add_argument("--files", type=Path, required=True)
    ap.add_argument("--last", type=int, required=True)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    body = {"stretches": stretches, "pros": pros, "defense": defense}[args.board](
        args.files, args.last
    )
    file = {
        "source": f"{RELEASES}/{SOURCES[args.board]}",
        "license": "CC BY 4.0, https://creativecommons.org/licenses/by/4.0/",
        **body,
    }
    text = json.dumps(
        file, ensure_ascii=False, separators=(",", ":"), allow_nan=False
    ).replace("],[", "],\n[")
    (args.out / OUT[args.board]).write_text(text + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
