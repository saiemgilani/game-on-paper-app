"""Box totals and board projections from the two frozen 2026 NFL cuts."""

import gzip
import json
from pathlib import Path

import pytest

from tools.nfl_completion_review import box_completions, completion_inventory, receiver_review
from tools.nfl_credit_replay import credit_replay
from tools.nfl_rebuild import Rows, summary_hash
from tools.nfl_usage import ContractError


def capture(game, lines):
    # Keep only the ESPN team and passing/receiving totals used by the audit.
    return {
        "header": {"id": game, "season": {"year": 2026, "type": 2}, "competitions": [{
            "id": game, "status": {"type": {"completed": True}}, "competitors": [{"team": {"id": team}} for team in lines],
        }]},
        "boxscore": {
            "teams": [{"team": {"id": team}, "statistics": [{"name": "completionAttempts", "displayValue": record}]}
                      for team, record in lines.items()],
            "players": [{"team": {"id": team}, "statistics": [
                {"name": "passing", "labels": ["C/ATT"], "totals": [record]},
                {"name": "receiving", "labels": ["REC"], "totals": [record.split("/")[0]]},
            ]} for team, record in lines.items()],
        },
    }


def test_unchanged_completion_errors_are_visible_alongside_candidate_repairs(tmp_path):
    files = {}
    before: Rows = {}
    for game, lines, counts in [
        ("401872931", {"7": "17/28", "12": "15/27"}, {"7": 17, "12": 16}),
        ("401872955", {"26": "32/46", "28": "19/31"}, {"26": 31, "28": 19}),
    ]:
        files[game] = tmp_path / f"{game}.json.gz"
        files[game].write_bytes(gzip.compress(json.dumps(capture(game, lines)).encode()))
        for team, count in counts.items():
            before[game, team] = {"completions": count, "season_type": 2}
    after = {**before, ("401872931", "12"): {"completions": 15, "season_type": 2}}
    digest = summary_hash(files)
    result = completion_inventory(2026, files, digest, before, after)
    assert result["by_phase"]["regular"] == {"both_match": 2, "candidate_only": 1, "neither_matches": 1}
    assert [(r["game"], r["team"], r["state"], r["before"], r["after"], r["box"]) for r in result["review"]] == [
        ("401872931", "12", "candidate_only", 16, 15, 15),
        ("401872955", "26", "neither_matches", 31, 31, 32),
    ]
    after["401872931", "12"]["season_type"] = 1
    assert completion_inventory(2026, files, digest, before, after)["review"][0]["state"] == "unavailable"
    files["401872931"].write_bytes(b"changed")
    with pytest.raises(ContractError, match="summaries changed"):
        completion_inventory(2026, files, digest, before, after)
    unstable = completion_inventory(2026, files, summary_hash(files), before, after)
    assert unstable["by_phase"]["unknown"]["unavailable"] == 2


def test_summary_counts_a_participant_missing_from_both_cuts(tmp_path):
    game = "401872931"
    path = tmp_path / f"{game}.json.gz"
    files = {game: path}
    path.write_bytes(gzip.compress(json.dumps(capture(game, {"7": "17/28", "12": "15/27"})).encode()))
    rows: Rows = {(game, "7"): {"completions": 17, "season_type": 2}}
    report = completion_inventory(2026, files, summary_hash(files), rows, rows)
    assert report["by_phase"]["regular"] == {"both_match": 1, "unavailable": 1}
    assert report["review"] == [{"game": game, "team": "12", "phase": "regular", "state": "unavailable",
                                 "before": None, "after": None, "box": 15}]


def test_ambiguous_or_disagreeing_totals_are_not_used_as_evidence():
    box = capture("401872931", {"7": "17/28", "12": "15/27"})["boxscore"]
    assert box_completions(box, "12") == 15
    assert box_completions(box, "13") is None
    assert box_completions(dict(box, teams=box["teams"] * 2), "12") is None
    receiving = box["players"][1]["statistics"][1]
    for value in [["16"], [], "15", None]:
        receiving["totals"] = value
        assert box_completions(box, "12") is None


def test_receiver_disputes_from_frozen_2026_summaries(tmp_path):
    # Projection of the actual ESPN receiver credits and target plays. No player names needed.
    rows = json.loads(Path(__file__).with_name("fixtures").joinpath("nfl_completion_credits.json").read_text())
    disputes = []
    for row in rows:
        team = row["team"]
        participants = {team, row["opponent"]}
        athletes = [{"athlete": {"id": pid}, "stats": [rec]} for pid, rec in row["receptions"]]
        players = {"team": {"id": team}, "statistics": [{"name": "receiving", "athletes": athletes}]}
        plays = [{"id": event, "start.team.id": int(team), "receiver_player_id": pid, "completion": complete}
                 for event, pid, complete in row["targets"]]
        summary = {"plays": plays, "boxscore": {"players": [players]}}
        result = receiver_review(summary, team, participants, *row["totals"])
        assert result and result["agrees_with_candidate"]
        diff, = result["differences"]
        disputes.append((row["game"], diff["player_id"], diff["box_receptions"], len(diff["completion_ids"])))
        if team == "26":
            assert 4018729553001 in diff["other_target_ids"]
            completed = next(play for play in plays if play["completion"])
            opponent = {**completed, "start.team.id": 28}
            untargeted = {**completed, "receiver_player_id": None, "completion": False}
            for duplicate in (opponent, untargeted):
                for broken_order in ([duplicate, *plays], [*plays, duplicate]):
                    broken_summary = {**summary, "plays": broken_order}
                    assert receiver_review(broken_summary, team, participants, *row["totals"]) is None
            assert receiver_review({**summary, "plays": [opponent]}, team, participants, *row["totals"]) is None
            game = row["game"]
            frozen = capture(game, {"26": "32/46", "28": "19/31"})
            frozen["plays"] = plays
            frozen["boxscore"]["players"][0]["statistics"][1]["athletes"] = athletes
            path = tmp_path / f"{game}.json.gz"
            path.write_bytes(gzip.compress(json.dumps(frozen).encode()))
            files = {game: path}
            cuts: Rows = {(game, team): {"completions": 31, "season_type": 2},
                          (game, "28"): {"completions": 19, "season_type": 2}}
            report = completion_inventory(2026, files, summary_hash(files), cuts, cuts)
            review, = report["review"]
            assert review["state"] == "neither_matches"
            assert review["receivers"] == result
            assert review["hypothesis"] is None
        if team == "13":
            assert 4018730753980 in diff["completion_ids"]
        assert receiver_review({**summary, "plays": plays * 2}, team, participants, *row["totals"]) is None
        assert receiver_review({**summary, "plays": []}, team, participants, *row["totals"]) is None
        for invalid in (None, 0, True, "unknown", 35):
            broken = [*plays[:-1], {**plays[-1], "start.team.id": invalid}]
            assert receiver_review({**summary, "plays": broken}, team, participants, *row["totals"]) is None
        athletes.append(athletes[0])
        assert receiver_review(summary, team, participants, *row["totals"]) is None
    assert disputes == [("401872955", "2975863", 1, 0), ("401872958", "4870808", 5, 6), ("401873075", "4382466", 1, 2)]


@pytest.mark.parametrize("yards", [0, -2])
def test_repeated_down_can_nullify_a_catch_without_a_gain(yards):
    # Mutate the frozen Arizona snap while preserving the official box and the repeated down.
    data = Path(__file__).with_name("fixtures").joinpath("nfl_credit_replay.json.gz").read_bytes()
    summary = json.loads(gzip.decompress(data))["401872958"]
    snap = next(p for p in summary["plays"] if p["id"] == 4018729583351)
    snap["yds_receiving"] = yards
    snap["end.yardsToEndzone"] = snap["start.yardsToEndzone"] - yards
    review = receiver_review(summary, "22", {"22", "25"}, 38, 39)
    assert review
    result = credit_replay(summary, "22", review)
    assert result and result["play"] == snap["id"] and result["receiving_yards_delta"] == -yards
    assert result["completions_delta"] == -1
    snap["end.yardsToEndzone"] += 1
    assert credit_replay(summary, "22", review) is None


def test_proposed_credits_reconcile_both_team_lines_and_individuals():
    # ESPN 2026 captures projected to the count, yardage and disputed-snap fields.
    data = Path(__file__).with_name("fixtures").joinpath("nfl_credit_replay.json.gz").read_bytes()
    summaries = json.loads(gzip.decompress(data))
    for game, team, opp, expected, actual, event, yards in [
        ("401872955", "26", "28", 32, 31, 4018729553001, 13),
        ("401872958", "22", "25", 38, 39, 4018729583351, -4),
        ("401873075", "13", "7", 18, 19, 4018730753980, -1),
    ]:
        summary = summaries[game]
        review = receiver_review(summary, team, {team, opp}, expected, actual)
        assert review and review["agrees_with_candidate"]
        result = credit_replay(summary, team, review)
        assert result and result["play"] == event and result["receiving_yards_delta"] == yards
        assert result["attempts_delta"] == result["completions_delta"] == expected - actual
        assert result["carries_delta"] == result["rush_yards_delta"] == int(team == "13")
        summary["plays"].reverse()
        assert credit_replay(summary, team, review) == result
        assert credit_replay(summary, team, {**review, "agrees_with_candidate": False}) is None
        sections = summary["boxscore"]["players"][0]["statistics"]
        for section in sections:
            totals = section["totals"]
            section["totals"] = ["0", "0"]
            assert credit_replay(summary, team, review) is None
            section["totals"] = totals
        plays = {p["id"]: p for p in summary["plays"]}
        assert result["passer"] == plays[event]["passer_player_id"]
        passing, = [s for s in sections if s["name"] == "passing"]
        passer, = [a for a in passing["athletes"] if a["athlete"]["id"] == str(result["passer"])]
        # Preserve the team total while perturbing each individual count separately.
        line = passer["stats"][0]
        made, thrown = map(int, line.split("/"))
        for invalid in (f"{made - 1}/{thrown}", f"{made}/{thrown + 1}"):
            passer["stats"][0] = invalid
            assert credit_replay(summary, team, review) is None
        passer["stats"][0] = line
        if team == "22":
            # Both 1791 and 3351 gained four yards. Yardage alone is insufficient.
            assert result["following_play"] == 4018729583396
            plays[result["following_play"]]["start.down"] = 3
        elif team == "13":
            assert result["rusher"] == 4837248
            text = plays[event]["text"]
            plays[event]["text"] += " - No Play."
            assert credit_replay(summary, team, review) is None
            plays[event]["text"] = text
            plays[event]["yds_penalty"] = 0
        else:
            plays[event]["scoringPlay"] = False
        assert credit_replay(summary, team, review) is None
