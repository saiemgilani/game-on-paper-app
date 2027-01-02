"""The weekly gate on the most needed players (tools/check_most_needed.py), on the file the site ships."""

import copy
import json
from datetime import date
from pathlib import Path

import pytest

from tools.build_most_needed import MULTIPLIER
from tools.check_most_needed import check, compare, season_of

SAVED = json.loads((Path(__file__).parents[2] / "astro/src/static/mbb-most-needed.json").read_text(encoding="utf-8"))
PAST, NOW = sorted(SAVED["seasons"])
TODAY = date.fromisoformat(SAVED["seasons"][NOW]["through"])


def problems(change, today=TODAY, **kwargs) -> str:
    new = copy.deepcopy(SAVED)
    change(new["seasons"])
    return "\n".join(check(new, [SAVED], today, **kwargs)[1])


def scaled(season: str, factor: float):
    """Every loss of a season multiplied: a model or a source file that changed underneath."""

    def change(seasons):
        for team in seasons[season]["teams"].values():
            for row in team["rows"]:
                row[4], row[5], row[6] = row[4] * factor, MULTIPLIER * row[2] / 40 * row[4] * factor, row[6] * factor

    return change


def test_the_file_the_site_ships_passes():
    lines, wrong = check(SAVED, [SAVED], TODAY)
    assert wrong == []
    assert len(lines) == 2


def test_november_starts_a_season():
    assert [season_of(date(2026, 10, 31)), season_of(date(2026, 11, 1)), season_of(date(2027, 4, 6))] == [2026, 2027, 2027]


def first_row(seasons):
    return next(iter(seasons[NOW]["teams"].values()))["rows"][0]


@pytest.mark.parametrize(
    ("change", "says"),
    [
        (lambda s: s.pop(PAST), "should hold"),
        (lambda s: [s[NOW]["teams"].popitem() for _ in range(30)], "there should be 350 or more"),
        (lambda s: s[NOW]["teams"].popitem(), "1 teams of the file that serves are gone"),
        (lambda s: s[PAST]["teams"].update({"999999999": s[PAST]["teams"].popitem()[1]}), "1 teams of the file that serves are gone"),
        (lambda s: s[NOW].update(through=f"{int(NOW) - 1}-12-31"), "the file that serves through"),
        (lambda s: s[NOW].update(through=f"{NOW}-03-30"), "runs through"),
        (lambda s: first_row(s).__setitem__(1, None), "can't be right"),
        (lambda s: first_row(s).__setitem__(2, 14.0), "can't be right"),
        (lambda s: first_row(s).__setitem__(6, 99.0), "can't be right"),
        (lambda s: next(iter(s[NOW]["teams"].values()))["rows"].reverse(), "out of order"),
        (lambda s: first_row(s).__setitem__(0, list(s[NOW]["teams"].values())[1]["rows"][0][0]), "on two teams"),
        (lambda s: [r.__setitem__(0, None) for t in list(s[NOW]["teams"].values())[:20] for r in t["rows"]], "no ESPN id"),
        (scaled(NOW, 1.5), "moved more than"),
        (scaled(PAST, 1.1), "a finished season changed"),
    ],
)
def test_a_bad_file_is_stopped(change, says):
    assert says in problems(change)


def test_stopped_sources_fail_in_season_and_not_after_it():
    same = lambda s: None  # noqa: E731
    assert "stopped" in problems(same, date(int(NOW), 2, 28))
    assert problems(same, date(int(NOW), 4, 27)) == ""


def test_accepting_changes_skips_the_comparisons_only():
    assert problems(scaled(PAST, 1.1), accept_changes=True) == ""
    assert "are gone" in problems(lambda s: s[NOW]["teams"].popitem(), accept_changes=True)


def test_the_latest_of_the_serving_files_counts():
    older = copy.deepcopy(SAVED)
    older["seasons"][NOW]["through"] = f"{int(NOW) - 1}-12-01"
    scaled(NOW, 3)(older["seasons"])
    assert check(SAVED, [older, SAVED], TODAY)[1] == []
    assert compare(SAVED["seasons"][NOW], SAVED["seasons"][NOW]) == (0, 0, 1)


def test_on_a_tie_the_first_file_counts():
    """An accepted correction of a finished season serves beside the build's older numbers, through the same day."""
    corrected = copy.deepcopy(SAVED)
    scaled(PAST, 1.1)(corrected["seasons"])
    assert check(corrected, [corrected, SAVED], TODAY)[1] == []
    assert check(corrected, [SAVED, corrected], TODAY)[1] == [f"{PAST}: a finished season changed"]


@pytest.mark.parametrize(("points", "stopped"), [(0.2, False), (0.3, True)])
def test_a_finished_season_may_move_two_tenths(points, stopped):
    def change(seasons):
        for team in seasons[PAST]["teams"].values():
            team["rows"][0][6] = round(team["rows"][0][6] + points, 1)

    assert ("a finished season changed" in problems(change)) == stopped


def test_a_new_season_has_nothing_to_compare_with_yet():
    later = int(NOW) + 1
    new = {"columns": SAVED["columns"], "seasons": {NOW: SAVED["seasons"][NOW], str(later): {**SAVED["seasons"][NOW], "through": f"{NOW}-12-06"}}}
    lines, wrong = check(new, [SAVED], date(int(NOW), 12, 7))
    assert wrong == []
    assert "first file" in lines[1]
