"""Exercise the monitor with the app's captured season rows."""

import json
from pathlib import Path

import pytest

from tools.nfl_usage import BOARDS, compare

FIXTURE = Path(__file__).resolve().parents[2] / "astro/test/fixtures/nfl-season-usage.json"
SEASONS = json.loads(FIXTURE.read_text(encoding="utf-8"))
CLEAN = SEASONS["2025"]["usage_players"]
STALE = SEASONS["2026"]["usage_players"]
CORRECTED = SEASONS["2026"]["corrected"]


def page(rows):
    return {"count": len(rows), "data": rows, "next": None}


def test_credits_with_two_null_ids_and_an_assigned_player():
    assert len(BOARDS) == 11
    assert compare("usage_players", 2025, CLEAN, page(CLEAN[::-1]))["passed"]


def test_preseason_only_player_and_mixed_credits():
    result = compare("usage_players", 2026, CORRECTED, page(STALE))
    assert not result["passed"]
    assert (result["extra"], result["missing"], result["changed"]) == (1, 0, 1)
    assert result["fields"]["games"] == result["fields"]["touch_share"] == 1
    assert "Bennett" not in json.dumps(result)
    assert compare("usage_players", 2026, STALE, page(CORRECTED))["missing"] == 1


def test_matching_game_counts_are_insufficient():
    first, *rest = CLEAN
    for bad in (True, None, "1", 0):
        changed = [dict(first, touches=bad), *rest]
        result = compare("usage_players", 2025, CLEAN, page(changed))
        assert not result["passed"]
        assert result["fields"] == {"touches": 1}


def test_identity_schema_and_paging_errors_fail_closed():
    first, *rest = CLEAN
    for invalid in (
        page([]), page([first, *CLEAN]), page([dict(first, player_name=""), *rest]),
        page([dict(first, season=2026), *rest]), page([{}, *rest]),
        dict(page(CLEAN), next="more"), dict(page(CLEAN), count=1),
    ):
        with pytest.raises(ValueError):
            compare("usage_players", 2025, CLEAN, invalid)
