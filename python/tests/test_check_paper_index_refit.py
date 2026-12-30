"""CFP schedule and releases captured 2026-12-22 and 2026-12-23 (UTC)."""

import hashlib
from pathlib import Path

import polars as pl
import pytest

from tools import check_paper_index_refit as refit, fit_paper_index as trainer
from tools.check_paper_index_refit import check, play_blockers, play_inventory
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
    plays = pl.read_parquet(CAPTURE)
    inventory = play_inventory(plays.reverse())
    args = (2025, [CHAMPIONSHIP], {name: metadata})
    assert check(*args, identity, CAPTURE, inventory)["ready_for_review"]
    # A complete title-game release cannot make an unresolved FBS game disappear.
    for changes in ({"completed": False, "status": "STATUS_SCHEDULED"}, {"status": "STATUS_POSTPONED"},
                    {"home_id": CHAMPIONSHIP["away_id"]}, {"home_points": CHAMPIONSHIP["away_points"]},
                    {"fbs_participant": None}):
        revised = {**CHAMPIONSHIP, **changes}
        report = check(2025, [revised], {name: metadata}, identity, CAPTURE, inventory)
        assert not report["ready_for_review"]
        assert "Unsettled FBS schedule rows: [401769076]" in report["blockers"]
    # Another 2025 game (astro/test/fixtures/paper-index-refit.json), with its status regressed.
    other = {"season": 2025, "game_id": 401752789, "completed": False, "status": "STATUS_SCHEDULED",
             "fbs_participant": True}
    assert not check(2025, [CHAMPIONSHIP, other], {name: metadata}, identity, CAPTURE, inventory)["ready_for_review"]
    cancelled = {**other, "status": "STATUS_CANCELED"}
    assert check(2025, [CHAMPIONSHIP, cancelled], {name: metadata}, identity, CAPTURE, inventory)["ready_for_review"]
    assert not check(*args, None, CAPTURE, inventory)["ready_for_review"]
    assert not check(*args, CONFIRMED, CAPTURE, inventory)["ready_for_review"]
    assert not check(*args, identity, CAPTURE)["ready_for_review"]
    changed = play_inventory(plays.filter(pl.col("id") != plays["id"][42]))
    assert check(*args, identity, CAPTURE, changed)["blockers"] == ["Missing or mismatched independent play inventory"]
    digest = "sha256:" + "0" * 64
    altered = f"{name}:{len(data)}:{metadata['updated_at']}:{digest}"
    report = check(2025, [CHAMPIONSHIP], {name: {**metadata, "digest": digest}}, altered, CAPTURE, inventory)
    assert report["blockers"] == ["Local Parquet does not match the release size and SHA-256"]
    missing = check(2025, [CHAMPIONSHIP], {name: {**metadata, "digest": None}}, None, CAPTURE, inventory)
    assert "Missing release SHA-256" in missing["blockers"]
    reads = iter([[CHAMPIONSHIP], [{**CHAMPIONSHIP, "completed": False}]])
    monkeypatch.setattr(refit, "schedule", lambda season: next(reads))
    monkeypatch.setattr(refit, "fetch_release_assets", lambda league: {name: metadata})
    rechecked = refit.preflight(2025, identity, CAPTURE, inventory)
    assert not rechecked["ready_for_review"] and rechecked["blockers"] == ["Schedule changed during preflight"]
    monkeypatch.setattr(refit, "schedule", lambda season: [CHAMPIONSHIP])
    assert refit.preflight(2025, identity, CAPTURE, inventory)["ready_for_review"]
    for replacement in ({}, {name: {**metadata, "digest": digest}}):
        manifests = iter([{name: metadata}, replacement])
        monkeypatch.setattr(refit, "fetch_release_assets", lambda league: next(manifests))
        report = refit.preflight(2025, identity, CAPTURE, inventory)
        assert not report["ready_for_review"] and report["blockers"] == ["Season release changed during preflight"]
    for train, holdout in ((range(2023, 2015, -1), (2024, 2025)), (range(2016, 2024, 2), (2024, 2025)),
                           (range(2016, 2025), (2024, 2025)), (range(2016, 2024), (2025, 2026)),
                           (range(2016, 2024), (2025, 2025)), (range(2016, 2024), (2026, 2025))):
        monkeypatch.setitem(SPLITS, "cfb", (train, holdout))
        assert not check(*args, identity, CAPTURE, inventory)["ready_for_review"]


def test_direct_trainer_cannot_skip_split_validation(monkeypatch):
    monkeypatch.setattr(trainer, "LEAGUE", "cfb")
    monkeypatch.setattr(trainer, "HOLDOUT_SEASONS", (2025, 2024))
    with pytest.raises(SystemExit, match="trainer split"):
        trainer.verify_refit_input(None)


def test_trainer_checks_the_same_local_bytes_and_keys_the_remote_cache_by_digest(monkeypatch, tmp_path):
    local = tmp_path / "play_by_play_2025.parquet"
    local.write_bytes(CAPTURE.read_bytes())
    monkeypatch.setattr(trainer, "LEAGUE", "cfb")
    monkeypatch.setattr(trainer, "HOLDOUT_SEASONS", (2024, 2025))
    monkeypatch.setattr(trainer, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(trainer, "PBP_URL", str(tmp_path / "play_by_play_{season}.parquet"))
    monkeypatch.setattr(trainer, "_INPUTS", {})
    reviewed = "sha256:" + hashlib.sha256(local.read_bytes()).hexdigest()
    trainer.verify_refit_input(reviewed)
    assert trainer._read_pbp(2025, ["game_id"]).height == 171
    local.write_bytes(CAPTURE.with_name("cfb_2026_stanford.parquet").read_bytes())
    with pytest.raises(SystemExit, match="bytes changed"):
        trainer._read_pbp(2025, ["game_id"])
    monkeypatch.setattr(trainer, "PBP_URL", trainer._RELEASE.format(league="cfb"))
    asset = ASSETS[local.name].copy()
    monkeypatch.setattr(trainer, "_release_assets", lambda league: {local.name: asset})
    trainer._INPUTS.clear()
    before = trainer._cache_path("games", 2025)
    with pytest.raises(SystemExit, match="reviewed"):
        trainer.verify_refit_input(reviewed)
    asset["digest"] = reviewed
    trainer._INPUTS.clear()
    assert trainer._cache_path("games", 2025) != before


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



def test_refit_requires_the_trainer_features_even_with_identical_play_ids():
    plays = pl.read_parquet(CAPTURE)
    assert not refit.trainer_blockers(plays)
    assert not refit.trainer_blockers(plays.with_columns(pl.col("scrimmage_play", "havoc").cast(pl.Int8)))
    assert not refit.trainer_blockers(plays.with_columns(pl.col("EPA_success").cast(pl.Int8)))
    padded = plays.with_columns(
        pl.when(pl.col("game_play_number") == 3).then(pl.col("drive.id") + " ")
        .otherwise(pl.col("drive.id")).alias("drive.id")
    )
    assert any("drive IDs" in issue for issue in refit.trainer_blockers(padded))
    issues = refit.trainer_blockers(padded.with_columns(pl.col("drive.isScore").cast(pl.Int8)))
    assert any("drive IDs" in issue for issue in issues)
    assert any("drive.isScore" in issue for issue in issues)
    for value in (None, float("nan"), float("inf")):
        changed = plays.with_columns(
            pl.when(pl.col("scrimmage_play").cast(pl.Boolean)).then(pl.lit(value)).otherwise(pl.col("EPA")).alias("EPA")
        )
        assert "Missing or non-finite scrimmage EPA" in refit.trainer_blockers(changed)
    # Real near-boundary pass (2.355) and rush (1.871) have opposite labels.
    for play_id in (40176907684, 401769076315):
        altered = plays.with_columns(pl.when(pl.col("id") == play_id).then(~pl.col("EPA_explosive"))
                                     .otherwise(pl.col("EPA_explosive")).alias("EPA_explosive"))
        assert any("EPA_explosive disagrees" in issue for issue in refit.trainer_blockers(altered))
    for altered, reason in (
        (plays.with_columns((pl.col("rush") | pl.col("pass")).alias("rush")), "Ambiguous pass and rush"),
        (plays.drop("drive.id"), "Missing trainer columns"),
        (plays.with_columns(pl.lit(None).alias("drive.id")), "Missing scrimmage drive IDs"),
        (plays.with_columns(pl.lit(" ").alias("drive.id")), "Missing scrimmage drive IDs"),
        (plays.with_columns(pl.lit(None).alias("drive.isScore")), "Invalid scrimmage drive flag"),
        (plays.with_columns(pl.col("scoring_opp").cast(pl.Int8)), "Invalid scrimmage drive flag"),
        (plays.with_columns(pl.when(pl.col("scrimmage_play").cum_sum() == 1)
                            .then(~pl.col("drive.isScore")).otherwise(pl.col("drive.isScore")).alias("drive.isScore")),
         "Conflicting drive.isScore in 1 drives, first game/drive (401769076, '4017690762')"),
        (plays.with_columns(pl.when(pl.col("pos_score_pts") != 7).then(pl.col("pos_score_pts")).alias("pos_score_pts")),
         "Invalid scoring opportunity points"),
        (plays.with_columns(pl.lit(float("nan")).alias("pos_score_pts")), "Invalid scoring opportunity points"),
        (plays.with_columns(pl.lit(None).alias("start.yardsToEndzone")), "Invalid scrimmage drive starting"),
        (plays.reverse(), "Out-of-order drive starts in games: [401769076]"),
        (plays.with_columns(pl.lit(None).cast(pl.Boolean).alias("EPA_success")), "Invalid scrimmage indicators"),
        (plays.with_columns(pl.when(pl.col("id") == 40176907614).then(False)
                            .otherwise(pl.col("EPA_success")).alias("EPA_success")),
         "EPA_success disagrees with EPA (1 affected), first game/order (401769076, 2)"),
        (plays.with_columns(pl.col("pos_team_id").reverse()), "Trainer possession"),
        (plays.with_columns(pl.col("homeTeamId").alias("pos_team_id")), "Missing or unexpected scrimmage team"),
    ):
        assert play_inventory(altered) == play_inventory(plays)
        assert any(reason in problem for problem in refit.trainer_blockers(altered))


def test_refit_reports_each_game_below_the_fit_floor_without_changing_the_floor():
    plays = pl.read_parquet(CAPTURE)
    selected = plays.filter(pl.col("scrimmage_play"))
    short = pl.concat([selected.filter(pl.col("pos_team_id") == side).head(n)
                       for side, n in [(84, 19), (2390, 20)]])
    excluded = []
    assert not refit.trainer_blockers(short, exclusions=excluded)
    assert excluded == [{"game_id": 401769076, "home": 19, "away": 20, "total": 39}]
    float_ids = plays.with_columns(pl.col("pos_team_id").cast(pl.Float64))
    assert "401769076" in refit.trainer_blockers(float_ids)[0]
    # Both IDs are present, but the trainer cannot join one to this game.
    bad = plays.with_columns(pl.when(pl.col("pos_team_id") == 2390)
                             .then(25).otherwise(pl.col("pos_team_id")).alias("pos_team_id"))
    assert "401769076" in refit.trainer_blockers(bad)[0]
