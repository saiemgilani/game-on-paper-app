"""Read-only upstream controls for archive repairs. No model or publication changes."""

import json
from collections import defaultdict
from collections.abc import Callable

import polars as pl
import requests
from urllib3.exceptions import HTTPError as TransportError

from tools.cfb_coverage import finite, index, read_digest
from tools.nfl_usage import LIMIT, REPO, ContractError, Row, api, download, metadata, same, timestamp

# All 625 2013 passing lines with the seven-field layout restored and only
# inconsistent ratings cleared. See docs/nfl-usage-monitor.md for provenance.
PASSING_EXPECTED = "02f01de47ef4c412c3012af8d447a352d69684ba2166ab8bcc47eb96df0f69e0"
IDENTITY = ["game_id", "team_id", "athlete_id", "season", "season_type"]
PASSING = ["completions/passingAttempts", "passingYards", "passingTouchdowns", "interceptions", "QBRating"]
EPA = ["EPA_overall_offense", "EPA_passing_overall", "EPA_rushing_overall", "EPA_special_teams"]
BOX = ["season", "game_id", "pos_team_id", *EPA]
# Missing final plus a known pair per league, so an empty table cannot be
# mistaken for an isolated game omission.
HISTORY = {"cfb": {273210333: {333, 2433}, 272440333: {333, 2717}},
           "nfl": {270906011: {11, 18}, 270916010: {11, 10}}}


def passing_report(lines: list[Row]) -> Row:
    data = [{key: row[key] for key in IDENTITY + PASSING} for row in lines]
    restored = sum(row["completions/passingAttempts"] is not None for row in data)
    digest = read_digest(data)
    return {"rows": len(data), "games": len({r["game_id"] for r in data}),
            "unnamed_lines": len(data) - restored, "empty_ratings": sum(r["QBRating"] is None for r in data),
            "passing_sha256": digest, "passed": digest == PASSING_EXPECTED}


def pair_state(game: int, teams: set[int], released: list[Row], served: list[Row]) -> str:
    def complete(group: list[Row]) -> bool:
        return (len(group) == 2 and all(type(r["pos_team_id"]) is int and r["season"] == 2007
                                      and r["game_id"] == game and all(finite(r[col]) for col in EPA) for r in group)
                and {r["pos_team_id"] for r in group} == teams)

    if not complete(released):
        if served:
            return "check-release-version"
        return "repair-release" if not released else "inspect-release-pair"
    if not complete(served):
        return "check-serving-pair"
    by_team = index(served, "pos_team_id")
    if any(not same(r[key], by_team[r["pos_team_id"]][key]) for r in released for key in EPA):
        return "check-serving-values"
    return "matched"


# December 27 schedule snapshots. A schedule that drops the same final
# as both box feeds must not silently shrink the denominator.
SCHEDULE_SHA = {
    ("nfl", 2013): "253d91c097c1e0d3621e9142a763c77afc2c5544ff19b88afb2c0e69f96bef4a",
    ("nfl", 2007): "bbe6f5978db9e2fe776e76cc072edfb8a338a696c5583162c814708404e72b63",
    ("cfb", 2007): "106aebfdb12f26a721b5ae61caa76006003c89ea7d7897a1e9d7335543a6a82e",
}
FINAL_FIELDS = "season,game_id,completed,season_type_id,home_id,away_id,home_points,away_points"


def season_rows(league: str, table: str, year: int, columns: str) -> list[Row]:
    page = api(f"{league}/{table}?season={year}&select={columns}&limit=10000")
    data = page["data"]
    if (not isinstance(data, list) or len(data) >= 10000 or page["count"] != len(data)
            or page["next"] is not None or any(r["season"] != year for r in data)):
        raise ContractError("unexpected historical response")
    return data


def finals(league: str, year: int) -> list[Row]:
    table = "espn_schedule" if league == "nfl" else "schedule"
    columns = FINAL_FIELDS + (",fbs_participant" if league == "cfb" else "")
    rows = season_rows(league, table, year, columns)
    if read_digest(rows) != SCHEDULE_SHA[league, year]:
        raise ContractError("historical schedule changed")
    return [row for row in rows if row["completed"] is True and row["season_type_id"] in (2, 3)
            and (league == "nfl" or row["fbs_participant"] is True)]


def passing_coverage(lines: list[Row], schedule: list[Row]) -> Row:
    expected = {(r["game_id"], r["season_type_id"], r[key]) for r in schedule for key in ("home_id", "away_id")}
    # Extra sides appear in the report even when the release digest fails.
    # Never sort or echo unvalidated values from a changed Parquet schema.
    if any(type(r[k]) is not int or r[k] <= 0 for r in lines for k in ("game_id", "season_type", "team_id")):
        raise ContractError("invalid passing identity")
    observed = {(r["game_id"], r["season_type"], r["team_id"]) for r in lines}
    # The separate 2013 Pro Bowl is in the archive, outside the NFL schedule.
    extra = observed - expected
    return {"finals": len(schedule), "missing_sides": sorted(expected - observed),
            "extra_sides": sorted(extra),
            "passed": expected <= observed and extra == {(340126035, 3, 35), (340126035, 3, 36)}}


def passing_archive(release: pl.DataFrame) -> Row:
    lines = release.filter(pl.col("category") == "passing").select(IDENTITY + PASSING).to_dicts()
    report = passing_report(lines)
    coverage = passing_coverage(lines, finals("nfl", 2013))
    # NFL player_box is a different endpoint. Only espn_player_box uses
    # the same identifiers and stat fields as this archive.
    page = api("nfl/espn_player_box?season=2013&category=passing&limit=1000")
    data = page["data"]
    if (not isinstance(data, list) or len(data) >= 1000 or page["count"] != len(data)
            or page["next"] is not None or any(r["category"] != "passing" or r["season"] != 2013 for r in data)):
        raise ContractError("incomplete served passing archive")
    served = passing_report(data)
    return {**report, "schedule": coverage, "served": served,
            "passed": report["passed"] and coverage["passed"] and served["passed"]}


def history_report(league: str, release: pl.DataFrame) -> Row:
    schedule = finals(league, 2007)
    games = {r["game_id"]: {r["home_id"], r["away_id"]} for r in schedule}
    if any(games.get(game) != teams for game, teams in HISTORY[league].items()):
        raise ContractError("historical controls absent from schedule")

    def groups(rows: list[Row]) -> dict[int, list[Row]]:
        result: dict[int, list[Row]] = defaultdict(list)
        for row in rows:
            result[row["game_id"]].append(row)
        return result

    pairs = groups(release.select(BOX).to_dicts())
    served = groups(season_rows(league, "adv_team", 2007, ",".join(BOX)))
    states = {game: pair_state(game, teams, pairs[game], served[game]) for game, teams in games.items()}
    failures: dict[str, list[int]] = defaultdict(list)
    conflicts = []
    for game, state in sorted(states.items()):
        if state != "matched":
            failures[state].append(game)
        if state == "check-serving-values":
            # Both pairs already passed the exact team and finite value
            # checks. Preserve the direction for independent play replay.
            by_team = index(served[game], "pos_team_id")
            for row in sorted(pairs[game], key=lambda r: r["pos_team_id"]):
                team = row["pos_team_id"]
                for field in EPA:
                    source, actual = row[field], by_team[team][field]
                    if not same(source, actual):
                        conflicts.append({"game": game, "team": team, "field": field,
                                          "released": source, "served": actual,
                                          "sign_flip": source * actual < 0})
    return {"conflicts": conflicts, "rows": release.height, "games": {game: states[game] for game in HISTORY[league]},
            "finals": len(games), "failures": failures, "passed": not failures}


def check(tag: str, filename: str, run: Callable[[pl.DataFrame], Row]) -> Row:
    asset = metadata(tag, filename)
    if not timestamp(asset["updated_at"]):
        raise ContractError("invalid release timestamp")
    data = download(f"https://github.com/{REPO}/releases/download/{tag}/{filename}", asset)
    frame = pl.read_parquet(data, n_rows=3 * LIMIT)
    if not 0 < frame.height < 3 * LIMIT:
        raise ContractError("empty or truncated release")
    report = run(frame)
    if metadata(tag, filename)["digest"] != asset["digest"]:
        raise ContractError("release changed during comparison")
    return {"published": asset["updated_at"], "digest": asset["digest"], **report}


def main() -> int:
    checks: dict[str, tuple[str, Callable[[pl.DataFrame], Row]]] = {
        "espn_nfl_player_box": ("player_box_2013.parquet", passing_archive),
        "espn_cfb_adv_team": ("adv_team_2007.parquet", lambda df: history_report("cfb", df)),
        "espn_nfl_adv_team": ("adv_team_2007.parquet", lambda df: history_report("nfl", df)),
    }
    code = 0
    for tag, (filename, run) in checks.items():
        try:
            report = check(tag, filename, run)
            if not report["passed"]:
                code = max(code, 1)
        except (KeyError, ValueError, TypeError, requests.RequestException, TransportError, pl.exceptions.PolarsError) as error:
            report = {"passed": False, "unavailable": type(error).__name__}
            code = 2
        print(json.dumps({"tag": tag, **report}))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
