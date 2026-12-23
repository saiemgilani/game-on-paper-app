"""Projected Detroit rushing line and the two frozen cuts for 401872923."""

import hashlib
from pathlib import Path
import sys
import zlib

import pytest

from tools import nfl_rebuild

from tools.nfl_rebuild import Rows, changes, check_credit, game_index, reconcile
from tools.nfl_usage import ContractError

PLAYER = {
    "season": 2026, "season_type": 2, "game_id": 401872923, "pos_team_id": 8,
    "player_id": "3046779", "position_group": "QB", "player_name": "Jared Goff",
    "rushes": 2, "rush_yards": 2.0, "receiving_yards": 0.0, "touches": 2, "opportunities": 2,
}
BOX = {
    "players": [{"team": {"id": "8"}, "statistics": [{
        "name": "rushing", "labels": ["CAR", "YDS", "AVG", "TD", "LONG"],
        "athletes": [{"athlete": {"id": "3046779"}, "stats": ["2", "2", "1.0", "0", "2"]}],
    }]}],
}
GAME = str(PLAYER["game_id"])
BOARD = "usage_players"


def test_replay_credit_and_detect_bad_box_join():
    prior = dict(PLAYER, rush_yards=-11.0)
    old = game_index([prior], BOARD, 2026, {GAME})
    new = game_index([PLAYER], BOARD, 2026, {GAME})
    changed = changes("adv_player_usage", old, new, True, {})
    [(row, field, delta)] = changed
    assert (field, delta) == ("rush_yards", 13)
    check_credit(row, field, BOX)
    check_credit(dict(row, player_id=3046779), field, BOX)
    for wrong in [prior, dict(row, rushes=1), dict(row, player_id=None)]:
        with pytest.raises(ContractError):
            check_credit(wrong, field, BOX)
    with pytest.raises(ContractError):
        check_credit(row, field, {"players": BOX["players"] * 2})


def test_require_same_schedule_dimensions_and_unchanged_opportunities():
    with pytest.raises(ContractError, match="game set"):
        game_index([PLAYER], BOARD, 2026, set())
    with pytest.raises(ContractError, match="duplicate"):
        game_index([PLAYER, PLAYER], BOARD, 2026, {GAME})
    with pytest.raises(ContractError, match="per-game"):
        game_index([dict(PLAYER, games=2)], BOARD, 2026, {GAME})
    old = game_index([PLAYER], BOARD, 2026, {GAME})
    new = game_index([dict(PLAYER, touches=1)], BOARD, 2026, {GAME})
    with pytest.raises(ContractError, match="unrelated"):
        changes("adv_player_usage", old, new, True, {})


def test_exclude_preseason_and_reconcile_corrected_yards():
    games = game_index([dict(PLAYER, team_touches=59)], BOARD, 2026, {GAME})
    key = ("8", "3046779")
    board: Rows = {key: dict(PLAYER, games=1, team_touches=59, touch_share=2 / 59)}
    reconcile(games, board, {GAME: 2})
    with pytest.raises(ContractError, match="season totals"):
        reconcile(games, {key: dict(board[key], rush_yards=-11)}, {GAME: 2})
    with pytest.raises(ContractError, match="touch_share"):
        reconcile(games, {key: dict(board[key], touch_share=0.0)}, {GAME: 2})
    with pytest.raises(ContractError, match="rushes"):
        reconcile(games, {key: dict(board[key], rushes=1)}, {GAME: 2})
    with pytest.raises(ContractError, match="season type"):
        reconcile(games, board, {GAME: 1})
    preseason = game_index([dict(PLAYER, season_type=1)], BOARD, 2026, {GAME})
    reconcile(preseason, {}, {GAME: 1})
    with pytest.raises(ContractError, match="season totals"):
        reconcile(preseason, board, {GAME: 1})


def test_changed_bytes_rejected_before_parsing(tmp_path: Path):
    source = tmp_path / "usage_players_2026.parquet"
    source.write_bytes(b"changed")
    with pytest.raises(ContractError, match="input changed"):
        nfl_rebuild.read_table(tmp_path, BOARD, 2026, {BOARD: hashlib.sha256(b"original").hexdigest()})


def test_corrupt_stream_is_a_controlled_failure(monkeypatch, capsys):
    def corrupt(*args):
        raise zlib.error("do not print raw details")

    monkeypatch.setattr(nfl_rebuild, "audit", corrupt)
    monkeypatch.setattr(sys, "argv", ["audit", "2026", "old", "new", "summaries"])
    assert nfl_rebuild.main() == 1
    assert capsys.readouterr().err.strip() == "invalid frozen input"
