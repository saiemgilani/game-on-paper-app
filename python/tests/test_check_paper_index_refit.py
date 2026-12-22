"""CFP championship row and release identities captured 2026-12-22 (UTC)."""

from tools.check_paper_index_refit import check
from tools.fit_paper_index import SPLITS


# GET /v1/cfb/schedule?season=2025 and sportsdataverse-data release espn_cfb_pbp.
CHAMPIONSHIP = {
    "game_id": 401769076, "start_date": "2026-01-20T00:30:00.000Z",
    "season_type_id": 3, "completed": True, "status": "STATUS_FINAL",
    "notes": "College Football Playoff National Championship Presented by AT&T",
}
ASSETS = {
    "play_by_play_2025.parquet": {"size": 63416102, "updated_at": "2026-12-14T10:44:17Z"},
    "play_by_play_2026.parquet": {"size": 64739255, "updated_at": "2026-12-22T09:32:37Z"},
}
CONFIRMED = "play_by_play_2025.parquet:63416102:2026-12-14T10:44:17Z"


def test_final_and_confirmed_release_needed(monkeypatch):
    # Replay the December split even after the next refit updates the trainer.
    monkeypatch.setitem(SPLITS, "cfb", (range(2016, 2024), (2024, 2025)))
    reviewed = check(2025, [CHAMPIONSHIP], ASSETS, CONFIRMED)
    assert reviewed["championship_game"] == 401769076
    assert reviewed["ready_for_review"] is True
    assert not check(2025, [CHAMPIONSHIP], ASSETS, None)["ready_for_review"]
    assert not check(2025, [CHAMPIONSHIP], {}, CONFIRMED)["ready_for_review"]
    assert not check(2025, [CHAMPIONSHIP] * 2, ASSETS, CONFIRMED)["ready_for_review"]


def test_in_season_publication_cannot_open_refit(monkeypatch):
    monkeypatch.setitem(SPLITS, "cfb", (range(2016, 2024), (2024, 2025)))
    status = check(2026, [], ASSETS, CONFIRMED)
    assert not status["ready_for_review"]
    assert "Review the trainer split before fitting this season" in status["blockers"]
    assert "No unique completed CFP national championship" in status["blockers"]
    assert "Confirm this exact release with the reprocessing owner" in status["blockers"]
