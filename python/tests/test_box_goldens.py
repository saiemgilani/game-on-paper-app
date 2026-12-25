"""The game page's box functions still give the saved outputs, value for value (ACC-2026-0458).

Covers ``span_box.all_span_boxes`` and ``non_garbage_box``, sportsdataverse-py's
``create_situational_stats`` and ``game_page_frames``, on six committed real finals. This is the
check a faster rewrite of any of them has to pass. ``tools/box_goldens.py`` says how to save again.
"""

from pathlib import Path

import pytest

from tools import box_goldens

IMAGE_SHA = Path(__file__).parents[1] / "sdv_py_sha.txt"  # only the Docker image has it
SAVED_SHA = (box_goldens.GOLDENS / "sdv_py_sha.txt").read_text().strip()


@pytest.mark.skipif(
    IMAGE_SHA.exists() and IMAGE_SHA.read_text().strip() != SAVED_SHA,
    reason="this image carries a newer sportsdataverse-py, whose box may rightly differ; the uv.lock run compares",
)
@pytest.mark.parametrize("league", box_goldens.LEAGUES)
def test_outputs_match_the_saved_ones(league):
    found = box_goldens.differences(box_goldens.saved(league), box_goldens.compute(league))
    assert not found, (
        f"{len(found)} values differ from {box_goldens.golden_path(league).name}, saved with sportsdataverse-py "
        f"{SAVED_SHA[:7]} (installed: {box_goldens.installed_sha()[:7]}). If they are meant to: "
        "python -m tools.box_goldens\n" + "\n".join(found[:20])
    )


def test_the_saved_outputs_are_whole():
    for league in box_goldens.FOOTBALL:
        out = box_goldens.saved(league)
        assert list(out["all_span_boxes"]) == ["q1", "q2", "h1", "q3", "q4", "h2"]
        assert all(out["situational_stats"]["teams"]) and len(out["situational_stats_windows"]) >= 6
    assert box_goldens.saved("nfl")["non_garbage_box"]  # the college final never reached garbage time
    for league in box_goldens.BASKETBALL:
        out = box_goldens.saved(league)
        assert len(out["pbp"]) > 300 and len(out["team_box"]) == 2 and len(out["player_box"]) > 20


def test_a_change_is_named_and_rounding_is_not():
    old = {"team": [{"epa": 0.1 + 0.2, "plays": 3, "name": None}], "gone": 1}
    assert box_goldens.differences(old, {"team": [{"epa": 0.3, "plays": 3, "name": None}], "gone": 1}) == []
    new = {"team": [{"epa": 0.30001, "plays": 3.0, "name": "x"}], "added": 1}
    assert sorted(d.split(":")[0] for d in box_goldens.differences(old, new)) == [
        ".added", ".gone", ".team[0].epa", ".team[0].name", ".team[0].plays",
    ]
    assert box_goldens.differences([1], [1, 2]) == [": 1 rows, now 2"]
