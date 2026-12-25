"""Projected Detroit rushing line and the two frozen cuts for 401872923."""

import gzip
import hashlib
import json
from pathlib import Path
import sys
import zlib

import polars as pl
import pytest

from tools import nfl_rebuild
from tools.nfl_credit_review import credit, diagnose, gamebook_review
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


def test_inventory_counts_all_fields_on_shared_keys_only():
    # The two frozen team usage cuts for 401872931, with identity and null mutations as controls.
    key = ("401872931", "12")
    other = ("401872923", "8")
    old: Rows = {key: {"completions": 16, "extra": None}, other: {"completions": 0}}
    new: Rows = {key: {"completions": 15}, ("401872931", "8"): {"completions": 0}}
    result = nfl_rebuild.table_inventory(old, new)
    assert result["changed"] == {"completions": 1, "extra": 1}
    assert result["examples"]["completions"] == {"identity": key, "before": 16, "after": 15}
    assert result["first_removed"] == other and result["added"] == result["removed"] == 1
    with pytest.raises(ContractError, match="identity drift"):
        changes("adv_team_usage", old, new, False, {})


def test_inventory_is_never_a_release_pass(monkeypatch, capsys):
    monkeypatch.setattr(nfl_rebuild, "audit", lambda *args, **kw: {"diagnostic_only": kw["inventory"]})
    monkeypatch.setattr(sys, "argv", ["audit", "2026", "old", "new", "summaries", "--inventory"])
    assert nfl_rebuild.main() == 2
    assert json.loads(capsys.readouterr().out) == {"diagnostic_only": True}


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


def test_frozen_epa_peak_keeps_the_team_and_both_values():
    report = {}
    prior: Rows = {("3",): {"epa": 54.635563429197646}}
    candidate: Rows = {("3",): {"epa": 54.6355629889149}}
    assert changes("usage_teams", prior, candidate, False, report) == []
    table = report["usage_teams"]
    assert table["epa_max_abs"]["epa"] > 0
    assert table["epa_peak_rows"]["epa"] == {
        "identity": ("3",), "before": 54.635563429197646, "after": 54.6355629889149,
    }


def test_frozen_allen_correction_also_moves_marks_on_a_two_player_board():
    allen, marks = ("2", "3918298"), ("34", "4429059")
    prior: Rows = {
        allen: dict(opportunities=88, rush_yards=494, receiving_yards=1, touch_share=0.1372854914196568,
                    epa_per_opportunity=0.46398212593629234),
        marks: dict(opportunities=183, rush_yards=496, receiving_yards=185, touch_share=0.2761437908496732,
                    epa_per_opportunity=-0.13624175473961145),
    }
    candidate = {**prior, allen: dict(prior[allen], rush_yards=499)}
    moved = nfl_rebuild.rank_changes(prior, candidate)
    assert moved["rush_yards"] == [
        {"identity": allen, "before_rank": 2, "after_rank": 1, "before": 494, "after": 499},
        {"identity": marks, "before_rank": 1, "after_rank": 2, "before": 496, "after": 496},
    ]
    assert not moved["epa_per_opportunity"]


def test_frozen_london_correction_keeps_receiving_rank_and_small_epa_drift_visible():
    # Drake London stayed eighth in receiving and 72nd by EPA per opportunity
    # on the full frozen board. His row alone reproduces both stable ranks.
    london = ("1", "4426502")
    before = dict(opportunities=115, rush_yards=4, receiving_yards=1137, touch_share=0.11690363349131122,
                  epa_per_opportunity=0.28939548106560403)
    after = dict(before, receiving_yards=1123, epa_per_opportunity=0.2893954810658571)
    moved = nfl_rebuild.rank_changes({london: before}, {london: after})
    assert moved["receiving_yards"] == [
        {"identity": london, "before_rank": 1, "after_rank": 1, "before": 1137, "after": 1123},
    ]
    assert moved["epa_per_opportunity"] == [
        {"identity": london, "before_rank": 1, "after_rank": 1,
         "before": before["epa_per_opportunity"], "after": after["epa_per_opportunity"]},
    ]
    assert not moved["rush_yards"] and not moved["touch_share"]


def test_all_game_outputs_and_unrelated_completions():
    assert len(nfl_rebuild.GAME_TABLES) == 11
    assert set(nfl_rebuild.GAME_TABLES.values()) == nfl_rebuild.BOARDS.keys()
    # Arizona at Los Angeles, one block in one of two scheduled games.
    block = dict(def_pos_team_id=22, player_id="4360739", blocks=1, game_id=401872926, season=2026)
    board = nfl_rebuild.GAME_TABLES["adv_st_blocks"]
    assert len(game_index([block], board, 2026, {"401872926", "401872931"})) == 1
    with pytest.raises(ContractError, match="game set"):
        game_index([block], board, 2026, {"401872931"})
    # Two frozen 2026 team cuts, same identity and a 16 to 15 completion change.
    table = "adv_team_usage"
    team = dict(pos_team_id=12, completions=16, game_id=401872931, season=2026)
    board = nfl_rebuild.GAME_TABLES[table]
    prior = game_index([team], board, 2026, {"401872931"})
    current = game_index([dict(team, completions=15)], board, 2026, {"401872931"})
    with pytest.raises(ContractError, match="unrelated change in completions"):
        changes(table, prior, current, False, {})
    with pytest.raises(ContractError, match="game set"):
        game_index([team], board, 2026, {"401872926", "401872931"})


def test_disputed_drives_explain_box_deltas_without_changing_credit():
    path = Path(__file__).parent / "fixtures" / "nfl_credit_drives.json.gz"
    taylor, hurts, likely = json.loads(gzip.decompress(path.read_bytes()))
    for case, delta, reason, play in [
        (taylor, [0, 4], "stat-yardage", "4018729512830"),
        (hurts, [-1, -2], "repeated-snap", "401872981497"),
        (likely, [0, 1], "spot-change", "4018731211600"),
    ]:
        result = gamebook_review(case["line"], case["summary"])
        assert result["box_delta"] == delta and result["state"] == "review"
        finding, = result["findings"]
        assert (finding["check"], finding["play"]) == (reason, play)
        assert case["line"]["candidate"] == result["totals"] and case["line"]["state"] == "conflict"

    for play in (taylor["summary"]["plays"][0], hurts["summary"]["drives"]["previous"][0]["plays"][0]):
        identity = play.pop("id")
        case = taylor if "rush" in play else hurts
        assert gamebook_review(case["line"], case["summary"]) == {"state": "missing-play-id"}
        play["id"] = identity
    likely["summary"]["drives"]["previous"].pop()
    assert gamebook_review(likely["line"], likely["summary"]) == {"state": "missing-drive"}
    drives = hurts["summary"]["drives"]["previous"]
    drives.append(drives[0])
    assert gamebook_review(hurts["line"], hurts["summary"]) == {"state": "ambiguous-drive"}
    taylor["summary"]["plays"].pop()
    assert gamebook_review(taylor["line"], taylor["summary"])["state"] == "play-line-mismatch"


def test_credit_review_never_relaxes_yardage_gate():
    summary = {"boxscore": BOX, "plays": []}
    assert credit(PLAYER, "rush_yards", summary)["state"] == "exact"
    assert credit(dict(PLAYER, rush_yards=-11), "rush_yards", summary)["state"] == "conflict"
    assert credit(dict(PLAYER, player_id=None), "rush_yards", summary)["state"] == "no-individual-line"
    with pytest.raises(ContractError):
        check_credit(dict(PLAYER, rush_yards=-11), "rush_yards", BOX)


def test_kneel_difference_has_no_automatic_credit():
    # New England against Miami, 401873034. Three kneels excluded by usage.
    row = dict(PLAYER, game_id=401873034, player_id=4431452, pos_team_id=17, rushes=5, rush_yards=8)
    box = {"players": [{"team": {"id": "17"}, "statistics": [{
        "name": "rushing", "labels": ["CAR", "YDS"],
        "athletes": [{"athlete": {"id": "4431452"}, "stats": ["8", "5"]}]}]}]}
    plays = [{"id": play, "pos_team": 17, "kneel_down": True, "rusher_player_id": 4431452, "yds_rushed": -1}
             for play in (4018730344196, 4018730344218, 4018730344240)]
    assert credit(row, "rush_yards", {"boxscore": box, "plays": plays})["state"] == "kneel-difference"
    assert credit(row, "rush_yards", {"boxscore": box, "plays": [*plays, dict(plays[0], pos_team=15)]})["state"] == "kneel-difference"
    with pytest.raises(ContractError):
        check_credit(row, "rush_yards", box)


def test_diagnostic_checks_both_cuts_even_without_yardage_edits(tmp_path):
    old, new = tmp_path / "old", tmp_path / "new"
    old.mkdir()
    new.mkdir()
    name = "adv_player_usage_2026.parquet"
    row = dict(PLAYER, team_touches=59, receptions=0)
    pl.DataFrame([row]).write_parquet(old / name)
    header = {"id": GAME, "season": {"year": 2026, "type": 2},
              "competitions": [{"status": {"type": {"completed": True}}}]}

    def run(candidate, plays):
        payload = {"header": header, "plays": plays, "boxscore": BOX}
        (tmp_path / f"{GAME}.json.gz").write_bytes(gzip.compress(json.dumps(payload).encode()))
        pl.DataFrame([candidate]).write_parquet(new / name)
        return diagnose(2026, old, new, tmp_path)

    assert run(dict(row, rush_yards=2), [])["type_changes"][0]["fields"] == ["rush_yards"]
    result = run(dict(row, player_id="999", team_touches=60), [])
    assert result["added_keys"] and result["removed_keys"]
    change, = result["team_touch_edits"]
    assert (change["game"], change["team"], change["before"], change["after"]) == (GAME, "8", 59, 60)
    assert change["player_delta"] == 0 and change["unexplained_delta"] == 1
    assert result["touch_fields"] == ["rushes", "receptions", "touches"]
    assert change["players"] == [
        {"identity": (GAME, "8", "3046779"), "before": (2, 0, 2), "after": None},
        {"identity": (GAME, "8", "999"), "before": None, "after": (2, 0, 2)},
    ]
    added, = run(dict(row, receptions=1, touches=3, team_touches=60), [])["team_touch_edits"]
    assert added["unexplained_delta"] == 0 and added["player_delta"] == 1
    assert added["players"] == [{"identity": (GAME, "8", "3046779"), "before": (2, 0, 2), "after": (2, 1, 3)}]
    with pytest.raises(ContractError, match="invalid player touches"):
        run(dict(row, touches=3), [])
    with pytest.raises(ContractError, match="invalid play"):
        run(row, [None])
    header["season"]["type"] = 3
    with pytest.raises(ContractError, match="season phase mismatch"):
        run(row, [])
