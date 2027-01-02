"""Synthetic recount reviews. No templates, external inputs or writes outside tmp_path."""

import json
from datetime import date

import pytest

from tools.review_needed_refresh import COLUMNS, review


@pytest.fixture
def build(tmp_path):
    current = {
        "columns": COLUMNS,
        "seasons": {
            "2030": {
                "through": "2030-02-02",
                "teams": {
                    "4": {
                        "games": 5,
                        "rows": [
                            [1, "Sample", 9, 4, 8, 1.35, 1.2],
                            [None, "Other", 7, 3, 4, 0.53, 0.5],
                        ],
                    }
                },
            }
        },
    }
    receipt = {
        "recount_complete": True,
        "season": 2030,
        "through": "2030-02-02",
        "team_ids": [4],
    }
    old = tmp_path / "old"
    old.write_text(json.dumps(current))

    def run():
        value = tmp_path / "new"
        value.write_text(json.dumps(current))
        record = tmp_path / "receipt"
        record.write_text(json.dumps(receipt))
        return review(old, value, record, date(2030, 2, 3))

    return current, receipt, run


def test_same_cutoff_correction_only_requests_review(build):
    current, _, run = build
    assert run()["action"] == "unchanged"
    current["seasons"]["2030"]["teams"]["4"]["rows"][0][-1] = 1.3
    assert run() == {
        "action": "review",
        "season": 2030,
        "teams": 1,
        "through": "2030-02-02",
    }
    assert run()["action"] == "review"


@pytest.mark.parametrize(
    "change",
    [
        {"recount_complete": False},
        {"recount_complete": 1},
        {"team_ids": []},
        {"team_ids": [4, 5]},
        {"team_ids": [4, 4]},
        {"team_ids": [True]},
        {"through": "2030-02-03"},
    ],
)
def test_receipt_must_be_complete_and_match_coverage(build, change):
    _, receipt, run = build
    receipt.update(change)
    with pytest.raises(ValueError):
        run()


@pytest.mark.parametrize("day", ["2030-02-01", "2030-02-04"])
def test_hold_stale_or_future_results(build, day):
    current, receipt, run = build
    current["seasons"]["2030"]["through"] = receipt["through"] = day
    with pytest.raises(ValueError):
        run()


@pytest.mark.parametrize(
    "column,value",
    [
        (0, 1),
        (1, " "),
        (2, 0),
        (3, 6),
        (4, float("nan")),
        (5, float("inf")),
        (6, 1.4),
    ],
)
def test_hold_bad_or_misordered_rows(build, column, value):
    current, _, run = build
    current["seasons"]["2030"]["teams"]["4"]["rows"][1][column] = value
    with pytest.raises(ValueError):
        run()


def test_an_unrelated_season_cannot_be_replaced(build):
    current, _, run = build
    current["seasons"]["2029"] = current["seasons"]["2030"]
    with pytest.raises(ValueError):
        run()


def test_numeric_player_id_cannot_become_a_boolean_in_another_season(build, tmp_path):
    current, _, run = build
    older = json.loads(json.dumps(current["seasons"]["2030"]))
    older["through"] = "2029-02-02"
    current["seasons"]["2029"] = older
    (tmp_path / "old").write_text(json.dumps(current, sort_keys=True))
    assert run()["action"] == "unchanged"
    older["teams"]["4"]["rows"][0][0] = True
    with pytest.raises(ValueError, match="unrelated seasons changed"):
        run()


def test_numeric_type_change_in_the_selected_season_requires_review(build):
    current, _, run = build
    current["seasons"]["2030"]["teams"]["4"]["rows"][0][2] = 9.0
    assert run()["action"] == "review"
