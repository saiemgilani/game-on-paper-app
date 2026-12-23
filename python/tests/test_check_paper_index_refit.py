"""CFP schedule and releases captured 2026-12-22 and 2026-12-23 (UTC)."""

import hashlib
from pathlib import Path

import polars as pl
import pytest

from tools.check_paper_index_refit import check, play_blockers
from tools.fit_paper_index import SPLITS


# GET /v1/cfb/schedule?season=2025 and sportsdataverse-data release espn_cfb_pbp.
CHAMPIONSHIP = {
    "season": 2025, "fbs_participant": True, "home_id": 84, "away_id": 2390,
    "home_points": 27, "away_points": 21, "game_id": 401769076, "start_date": "2026-01-20T00:30:00.000Z",
    "season_type_id": 3, "completed": True, "status": "STATUS_FINAL",
    "notes": "College Football Playoff National Championship Presented by AT&T",
}
ASSETS = {
    "play_by_play_2025.parquet": {
        "size": 63416102, "updated_at": "2026-12-14T10:44:17Z",
        "digest": "sha256:f0ea7e5b2257ca0bd219a2d5c86292421cfa1f44ed62819e14f5cd276e700405",
    },
    "play_by_play_2026.parquet": {"size": 64739255, "updated_at": "2026-12-22T09:32:37Z"},
}
CONFIRMED = ("play_by_play_2025.parquet:63416102:2026-12-14T10:44:17Z:"
             "sha256:f0ea7e5b2257ca0bd219a2d5c86292421cfa1f44ed62819e14f5cd276e700405")


# 171 projected plays from the 2025 release, with the matching schedule row.
CAPTURE = Path(__file__).parent / "fixtures" / "cfb_2025_championship.parquet"


def test_final_and_confirmed_release_needed(monkeypatch):
    # Replay the December split even after the next refit updates the trainer.
    monkeypatch.setitem(SPLITS, "cfb", (range(2016, 2024), (2024, 2025)))
    reviewed = check(2025, [CHAMPIONSHIP], ASSETS, CONFIRMED)
    assert reviewed["championship_game"] == 401769076
    assert not reviewed["ready_for_review"]
    assert reviewed["blockers"] == ["Supply the released Parquet with --release-file"]
    assert not check(2025, [CHAMPIONSHIP], ASSETS, None)["ready_for_review"]
    assert not check(2025, [CHAMPIONSHIP], {}, CONFIRMED)["ready_for_review"]
    with pytest.raises(ValueError, match="repeated identity"):
        check(2025, [CHAMPIONSHIP] * 2, ASSETS, CONFIRMED)


def test_in_season_publication_cannot_open_refit(monkeypatch):
    monkeypatch.setitem(SPLITS, "cfb", (range(2016, 2024), (2024, 2025)))
    with pytest.raises(ValueError, match="mixed-season"):
        check(2026, [CHAMPIONSHIP], ASSETS, CONFIRMED)
    status = check(2026, [{**CHAMPIONSHIP, "season": 2026, "completed": False}], ASSETS, CONFIRMED)
    assert not status["ready_for_review"]
    assert "Review the trainer split before fitting this season" in status["blockers"]
    assert "No unique completed CFP national championship" in status["blockers"]
    assert "Confirm this exact release with the reprocessing owner" in status["blockers"]


def test_matching_capture_and_release_required(monkeypatch):
    monkeypatch.setitem(SPLITS, "cfb", (range(2016, 2024), (2024, 2025)))
    data = CAPTURE.read_bytes()
    name = "play_by_play_2025.parquet"
    metadata = {**ASSETS[name], "size": len(data), "digest": "sha256:" + hashlib.sha256(data).hexdigest()}
    identity = f"{name}:{len(data)}:{metadata['updated_at']}:{metadata['digest']}"
    assert check(2025, [CHAMPIONSHIP], {name: metadata}, identity, CAPTURE)["ready_for_review"]
    assert not check(2025, [CHAMPIONSHIP], {name: metadata}, None, CAPTURE)["ready_for_review"]
    for digest in (None, "sha256:" + "0" * 64):
        assert not check(2025, [CHAMPIONSHIP], {name: {**metadata, "digest": digest}}, identity,
                         CAPTURE)["ready_for_review"]
    assert not check(2025, [CHAMPIONSHIP], {name: metadata}, CONFIRMED, CAPTURE)["ready_for_review"]
    monkeypatch.setitem(SPLITS, "cfb", (range(2016, 2025), (2024, 2025)))
    assert not check(2025, [CHAMPIONSHIP], {name: metadata}, identity, CAPTURE)["ready_for_review"]


def test_capture_needs_priced_plays_and_every_scheduled_fbs_final():
    plays = pl.read_parquet(CAPTURE).reverse()
    final = CHAMPIONSHIP["game_id"]
    assert isinstance(final, int)
    assert not play_blockers(2025, [CHAMPIONSHIP], final, plays)
    for column, value in (("wpa", None), ("season", 2026), ("homeScore", 26), ("game_play_number", 1)):
        assert play_blockers(2025, [CHAMPIONSHIP], final, plays.with_columns(pl.lit(value).alias(column)))
    # The Rate Bowl is a completed FBS game absent from the December 14 release.
    rate = {"game_id": 401778314, "completed": True, "fbs_participant": True}
    assert play_blockers(2025, [CHAMPIONSHIP, rate], final, plays) == ["Missing required finals: [401778314]"]


def test_replay_rejects_stanford_score_discrepancy_even_with_no_missing_wpa():
    plays = pl.read_parquet(CAPTURE.with_name("cfb_2026_stanford.parquet"))
    final = {"game_id": 401858308, "completed": True, "fbs_participant": True, "home_id": 25, "away_id": 24,
             "home_points": 28, "away_points": 44}
    assert "Terminal teams or scores disagree with the schedule: [401858308]" in play_blockers(
        2026, [final], None, plays,
    )
