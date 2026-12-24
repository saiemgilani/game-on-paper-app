"""Three-row windows from sportsdataverse-data, nfl_model_pbp/model_pbp_2024.parquet.

Release sha256:977d150455096743fec2d63c82953ebdbf5360d93c4993ec38789c45da543085.
Project nfl_halftime.COLUMNS in file order around each selected END QUARTER 2.
"""

import hashlib
import json
from pathlib import Path
import sys

import polars as pl
import pytest

from tools.nfl_halftime import compare, main


RELEASE = Path(__file__).parent / "fixtures" / "nfl_halftime.parquet"
DIGEST = "sha256:" + hashlib.sha256(RELEASE.read_bytes()).hexdigest()


def replay(tmp_path, plays):
    path = tmp_path / "candidate.parquet"
    plays.write_parquet(path)
    return compare(2024, RELEASE, DIGEST, path)


def test_release_label_mismatch_does_not_prove_a_wpa_error(tmp_path):
    report = replay(tmp_path, pl.read_parquet(RELEASE))
    assert report["passed"] and report["changed_boundaries"] == []
    stats = report["release"]
    assert stats["games"] == stats["verified"] == 4
    assert stats["uncredited_kneels"] == 1
    assert stats["named_markers"] == 3
    assert stats["label_mismatches"] == 2
    assert stats["unsafe_posteam_joins"] == [
        {"game": "2024_01_DAL_CLE", "marker": 2415, "posteam": "DAL", "wp_team": "CLE"},
        {"game": "2024_01_TEN_CHI", "marker": 2058, "posteam": "TEN", "wp_team": "CHI"},
    ]


def test_marker_correction_allowed_but_new_mismatch_fails(tmp_path):
    df = pl.read_parquet(RELEASE)
    df[10, "posteam"] = "CHI"
    assert replay(tmp_path, df)["passed"]
    df[1, "posteam"] = "BAL"
    report = replay(tmp_path, df)
    assert not report["passed"]
    assert report["new_label_mismatches"] == ["2024_01_BAL_KC"]


@pytest.mark.parametrize(("row", "field", "value"), [
    (0, "wpa", 0.0), (9, "home_wp_post", None), (9, "wpa", -0.006013438105583191),
    (10, "desc", None), (10, "wpa", 0.001), (10, "wp", 0.8526039570569992),
    (10, "away_wp", None), (10, "home_wp_post", None),
    (11, "home_wp", float("nan")), (11, "posteam", "TEN"), (11, "qtr", 2),
    (11, "play_type", "pass"), (11, "home_team", "TEN"),
])
def test_corrupted_halftime_rejected(tmp_path, row, field, value):
    df = pl.read_parquet(RELEASE)
    df[row, field] = value
    report = replay(tmp_path, df)
    assert not report["passed"] and len(report["candidate"]["failures"]) == 1


def test_internally_consistent_change_still_needs_review(tmp_path):
    df = pl.read_parquet(RELEASE)
    df[9, "wp"] = df[9, "away_wp"] = df[9, "away_wp_post"]
    df[9, "home_wp"] = df[9, "home_wp_post"]
    df[9, "wpa"] = 0.0
    report = replay(tmp_path, df)
    assert not report["passed"] and report["candidate"]["failures"] == []
    assert report["changed_boundaries"] == ["2024_01_TEN_CHI"]


def test_candidate_must_retain_order_and_entire_game_and_play_inventory(tmp_path):
    df = pl.read_parquet(RELEASE)
    for broken in (df.slice(3), df.reverse(), df.head(11)):
        with pytest.raises(ValueError, match="ordered play inventory"):
            replay(tmp_path, broken)
    with pytest.raises(ValueError, match="duplicate"):
        replay(tmp_path, pl.concat([df, df.head(1)]))
    with pytest.raises(ValueError, match="mixed-season"):
        compare(2026, RELEASE, DIGEST)


def test_cli_identifies_unverified_release(monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["nfl_halftime", "2024", str(RELEASE), "--digest", DIGEST + "0"])
    assert main() == 2
    assert "SHA-256" in json.loads(capsys.readouterr().out)["error"]
