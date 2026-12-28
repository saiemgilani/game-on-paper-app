"""December 27 public Parquet projections. See docs/nfl-usage-monitor.md."""

import gzip
import json
from pathlib import Path

import polars as pl
import pytest
from urllib3.exceptions import ProtocolError

from tools import football_release
from tools.football_release import PASSING, pair_state, passing_report

FIXTURE = Path(__file__).parent / "fixtures" / "football_release.json.gz"


def capture():
    return json.loads(gzip.decompress(FIXTURE.read_bytes()))


def test_both_2013_passing_layouts_have_to_be_repaired_without_losing_rows():
    rows = capture()["passing"]
    report = passing_report(rows)
    assert report["rows"] == 625 and report["games"] == 268
    assert report["unnamed_lines"] == 23 and not report["passed"]
    # Independently reconstruct the expected projection from the original
    # public rows using the NFL rating formula and producer display rule.
    for row in rows:
        if row[PASSING[0]] is None:
            for key, index in zip(PASSING, (1, 2, 4, 5, 7), strict=True):
                row[key] = row[f"stat_{index}"]
        completions, attempts = map(int, row[PASSING[0]].split("/"))
        yards, touchdowns, picks = (int(row[k]) for k in PASSING[1:4])
        terms = ((completions / attempts - .3) * 5, (yards / attempts - 3) / 4,
                 touchdowns / attempts * 20, 2.375 - picks / attempts * 25)
        rating = sum(min(2.375, max(0, term)) for term in terms) / 6 * 100
        if abs(rating - float(row["QBRating"])) >= .11:
            row["QBRating"] = None
    corrected = passing_report(rows[::-1])
    assert corrected["passed"] and corrected["empty_ratings"] == 586
    rows[0]["passingYards"] = rows[1]["passingYards"]
    assert not passing_report(rows)["passed"]


@pytest.mark.parametrize("league", ["nfl", "cfb"])
def test_historical_pair_classifies_missing_release_and_serving_mismatch(league):
    pair = capture()[league]
    game = pair[0]["game_id"]
    teams = {r["pos_team_id"] for r in pair}
    assert pair_state(game, teams, [], []) == "repair-release"
    assert pair_state(game, teams, [], pair) == "check-release-version"
    assert pair_state(game, teams, pair, pair[:1]) == "check-serving-pair"
    assert pair_state(game, teams, pair[:1], []) == "inspect-release-pair"
    assert pair_state(game, teams, pair, pair[::-1]) == "matched"
    stale = [dict(pair[0], EPA_overall_offense=pair[1]["EPA_overall_offense"]), pair[1]]
    assert pair_state(game, teams, pair, stale) == "check-serving-values"


def test_truncated_download_does_not_skip_later_checks(monkeypatch, capsys):
    def check(tag, filename, run):
        if tag == "espn_nfl_player_box":
            raise ProtocolError("private transport details")
        return {"passed": True}

    monkeypatch.setattr(football_release, "check", check)
    assert football_release.main() == 2
    reports = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert reports[0] == {"tag": "espn_nfl_player_box", "passed": False, "unavailable": "ProtocolError"}
    assert [row["tag"] for row in reports[1:]] == ["espn_cfb_adv_team", "espn_nfl_adv_team"]


def schedules():
    return json.loads(gzip.decompress(FIXTURE.with_name("football_schedule.json.gz").read_bytes()))


def test_nfl_passing_coverage_includes_both_sides_and_keeps_the_pro_bowl_separate(monkeypatch):
    schedule = schedules()["nfl2013sched"]
    monkeypatch.setattr(football_release, "season_rows", lambda *args: schedule)
    rows = capture()["passing"]
    report = football_release.passing_archive(pl.DataFrame(rows).with_columns(pl.lit("passing").alias("category")))
    assert report["schedule"] == {"finals": 267, "missing_sides": [],
                                  "extra_sides": [(340126035, 3, 35), (340126035, 3, 36)], "passed": True}
    assert not report["passed"]
    game = schedule[0]
    truncated = [row for row in rows if row["game_id"] != game["game_id"] or row["team_id"] != game["away_id"]]
    coverage = football_release.passing_coverage(truncated, schedule)
    assert not coverage["passed"]
    assert coverage["missing_sides"] == [(game["game_id"], game["season_type_id"], game["away_id"])]
    schedule.pop()
    with pytest.raises(football_release.ContractError, match="schedule changed"):
        football_release.finals("nfl", 2013)


def test_invalid_passing_identity_is_not_sorted_or_printed(monkeypatch, capsys):
    schedule = schedules()["nfl2013sched"]
    rows = capture()["passing"]
    original = rows[0]
    for key in ("game_id", "season_type", "team_id"):
        for invalid in ("unexpected payload", None, True, 0, -1):
            rows[0] = {**original, key: invalid}
            with pytest.raises(football_release.ContractError, match="^invalid passing identity$"):
                football_release.passing_coverage(rows, schedule)

    rows[0] = {**original, "game_id": "unexpected payload"}

    def check(tag, filename, run):
        return football_release.passing_coverage(rows, schedule)

    monkeypatch.setattr(football_release, "check", check)
    assert football_release.main() == 2
    output = capsys.readouterr().out
    assert "unexpected payload" not in output
    assert all(json.loads(line)["unavailable"] == "ContractError" for line in output.splitlines())


@pytest.mark.parametrize(("league", "count"), [("cfb", 792), ("nfl", 267)])
def test_full_history_includes_disagreements_beyond_the_original_control_pair(monkeypatch, league, count):
    rows = schedules()
    schedule = rows[league + "sched"]

    def read(path):
        table = "espn_schedule" if league == "nfl" else "schedule"
        data = rows[league + "served"] if path.startswith(league + "/adv_team?") else schedule
        assert data is not schedule or path.startswith(f"{league}/{table}?season=2007&")
        return {"data": data, "count": len(data), "next": None}

    monkeypatch.setattr(football_release, "api", read)
    report = football_release.history_report(league, pl.DataFrame(rows[league + "released"]))
    assert not report["passed"] and report["finals"] == count
    assert set(report["games"].values()) == {"matched", "repair-release"}
    if league == "nfl":
        assert report["failures"]["check-serving-values"] == [270909013]
    schedule.pop()
    with pytest.raises(football_release.ContractError, match="schedule changed"):
        football_release.finals(league, 2007)
