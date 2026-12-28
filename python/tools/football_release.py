"""Read-only upstream controls for archive repairs. No model or publication changes."""

import json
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


def history_report(league: str, release: pl.DataFrame) -> Row:
    games = HISTORY[league]
    states = {}
    for game, teams in games.items():
        page = api(f"{league}/adv_team?season=2007&game_id={game}&select={','.join(BOX)}&limit=3")
        data = page["data"]
        if (not isinstance(data, list) or len(data) > 2 or page["count"] != len(data) or page["next"] is not None
                or any(r["game_id"] != game for r in data)):
            raise ContractError("unexpected historical response")
        pair = release.filter(pl.col("game_id") == game).select(BOX).to_dicts()
        states[game] = pair_state(game, teams, pair, data)
    return {"rows": release.height, "games": states, "passed": all(v == "matched" for v in states.values())}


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
        "espn_nfl_player_box": ("player_box_2013.parquet", lambda df: passing_report(
            df.filter(pl.col("category") == "passing").select(IDENTITY + PASSING).to_dicts())),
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
