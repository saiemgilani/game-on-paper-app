"""Every finished College Football Playoff (astro/src/static/cfp-brackets.json), for /playoff/history.

One row a game: season, round, ESPN game id, the Eastern date, the bowl, and for each team its id, name,
conference that season, seed and points. A playoff never changes once it is over, so the page keeps these
in the repository and reads only later seasons from the Data API.

Two releases, nothing typed in:
- the game, its score and each team's conference: espn_cfb_schedules;
- the seed, 2014 to 2023: the committee's final ranking (cfb_poll_analytics, poll `cfp`), which was the
  seed of the four-team field. The schedule's own ranks are blank in 2018 to 2020 and agree wherever they
  are not (checked here). From 2024 the seed is not the ranking (the byes went to conference champions in
  2024) and the schedule carries the seed itself.

Run (from python/), after downloading both releases' parquets into one directory:
    uv run python tools/build_cfp_history.py --dir <dir> --end 2025
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import polars as pl

OUT = Path(__file__).resolve().parents[2] / "astro/src/static/cfp-brackets.json"
#: Semifinals the schedule does not name: 2015's and 2016's notes are blank.
FOUR_TEAM = range(2014, 2024)


def round_of(note: str) -> str | None:
    """The round a schedule note names, or None for any other postseason game."""
    low = note.lower()
    if any(d in low for d in ("fcs", "division")):
        return None
    if "first round" in low:
        return "first"
    if "quarterfinal" in low:
        return "quarterfinal"
    if "semifinal" in low:
        return "semifinal"
    if "national championship" in low:
        return "final"
    return None


def seeds(directory: Path, season: int) -> dict[int, int]:
    """The committee's last ranking of a season, by team id."""
    polls = pl.read_parquet(directory / f"cfb_poll_analytics_{season}.parquet").filter(
        (pl.col("poll") == "cfp") & pl.col("rank").is_not_null()
    )
    # the 2014 and 2020 finals are filed under the postseason, whose weeks restart at 1
    last = polls.sort("season_type", "week").select("season_type", "week").tail(1)
    last = polls.join(last, on=["season_type", "week"], how="semi")
    return {int(t): int(r) for t, r in last.select("team_id", "rank").rows()}


def season_games(directory: Path, season: int) -> list[dict]:
    games = (
        pl.read_parquet(directory / f"cfb_schedules_{season}.parquet")
        .filter((pl.col("season_type_id") == 3) & pl.col("completed"))
        .unique("game_id")
        .sort("start_date", "game_id")
    )
    ranking = seeds(directory, season) if season in FOUR_TEAM else {}
    out = []
    for g in games.iter_rows(named=True):
        sides = [int(g["away_id"]), int(g["home_id"])]
        stage = round_of(g["notes"] or "")
        if stage is None and season in FOUR_TEAM and not g["notes"] and all(ranking.get(t, 99) <= 4 for t in sides):
            stage = "semifinal"
        if stage is None:
            continue
        teams = []
        for side, team in zip(("away", "home"), sides):
            seed = ranking[team] if ranking else g[f"{side}_rank"]
            shown = g[f"{side}_rank"]
            if seed is None or (shown is not None and int(shown) != int(seed)):
                raise ValueError(f"{season} {g['game_id']}: seed of {team} is {seed}, the schedule says {shown}")
            teams.append(
                {
                    "id": str(team),
                    "name": g[f"{side}_team"],
                    "conference": g[f"{side}_conference"],
                    "seed": int(seed),
                    "points": int(g[f"{side}_points"]),
                }
            )
        eastern = pl.Series([str(g["start_date"])]).str.to_datetime(time_zone="UTC", strict=True)
        out.append(
            {
                "season": season,
                "round": stage,
                "gameId": str(g["game_id"]),
                "date": eastern.dt.convert_time_zone("America/New_York").dt.strftime("%Y-%m-%d")[0],
                "note": g["notes"],
                "teams": sorted(teams, key=lambda t: t["seed"]),
            }
        )
    want = {"semifinal": 2, "final": 1} | ({} if season in FOUR_TEAM else {"first": 4, "quarterfinal": 4})
    got = {r: sum(x["round"] == r for x in out) for r in want}
    if got != want or len(out) != sum(want.values()):
        raise ValueError(f"{season}: found {got}, expected {want}")
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dir", type=Path, required=True)
    parser.add_argument("--end", type=int, required=True)
    parser.add_argument("--out", type=Path, default=OUT)
    args = parser.parse_args()
    rows = [g for season in range(2014, args.end + 1) for g in season_games(args.dir, season)]
    args.out.write_text("[\n" + ",\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n]\n")
    print(f"{len(rows)} games, 2014 to {args.end}")


if __name__ == "__main__":
    main()
