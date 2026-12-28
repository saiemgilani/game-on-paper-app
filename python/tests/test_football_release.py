"""December 27 public Parquet projections. See docs/nfl-usage-monitor.md."""

import gzip
import json
from pathlib import Path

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
