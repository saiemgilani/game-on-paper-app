"""Real captures and replay provenance are documented in docs/cfb-rebuild-controls.md."""

import gzip
import hashlib
import io
import json
from pathlib import Path

import polars as pl
import pytest
import requests

from tools import cfb_coverage
from tools.cfb_coverage import live_control, stories, story_source
from tools.cfb_play_controls import STANFORD, play_control
from tools.cfb_rebuild import _conditional, _query_pin, _rankings, _served, _require_unchanged, _verify_repair, candidate, rehearse, scenario, story_controls
from tools.cfb_shootouts import COLUMNS, CONTROLS, check_sequence, shootout
from tools.nfl_usage import ContractError, Row, ServingHTTPError

FIXTURE = Path(__file__).parent / "fixtures" / "cfb_rebuild.json.gz"
REPLAY = FIXTURE.with_name("cfb_2026_stanford_replay.parquet")
UCLA = FIXTURE.with_name("cfb_2026_ucla_replay.parquet")


def capture():
    return json.loads(gzip.decompress(FIXTURE.read_bytes()))


@pytest.mark.parametrize("game", [401858528, 401866418])
def test_final_sequence_needs_complete_probabilities_and_correct_teams(game):
    frame = pl.DataFrame(capture()[str(game)])
    assert shootout(game, frame.reverse())["passed"]
    assert not shootout(game, frame.tail(6))["passed"]
    assert not shootout(game, frame.with_columns(pl.col("id") + 1))["passed"]
    for key, value in (("wpa", None), ("game_play_number", 1), ("homeScore", 0), ("season", 2025)):
        with pytest.raises(ValueError):
            check_sequence(game, frame.with_columns(pl.lit(value).alias(key)))


def test_hidden_probability_jump_between_two_correctly_priced_plays_is_rejected():
    plays = capture()["401858528"]
    # The away attempt's WPA, both perspectives and the score still agree within the play.
    plays[-2]["home_wp_after"] += 0.01
    plays[-2]["wp_after"] -= 0.01
    plays[-2]["wpa"] -= 0.01
    with pytest.raises(ValueError, match="broken probability chain"):
        check_sequence(401858528, pl.DataFrame(plays))


def test_partial_and_full_story_controls_match_the_schedule():
    rows = capture()
    summary = rows["summary"]
    schedule = rows["schedule"]
    periods = rows["periods"]
    assert story_controls(schedule, summary, periods)["passed"]
    with pytest.raises(ContractError):
        story_controls(schedule, summary[:-1], periods)
    with pytest.raises(ContractError):
        story_controls(schedule, [*summary, summary[0]], periods)
    for row in summary:
        row["pbp_partial"] = not row["pbp_partial"]
    result = story_controls(schedule, summary, periods)
    assert not result["passed"] and len(result["failed_controls"]) == 50
    summary = capture()["summary"]
    summary[0]["home_score"] += 1
    result = story_controls(schedule, summary, periods)
    assert not result["passed"] and result["failed_controls"] == [summary[0]["game_id"]]


def test_decided_story_rejects_a_tie_even_when_winner_fields_agree():
    from tools.cfb_rebuild import story_final_matches

    rows = capture()
    game = rows["schedule"][0]
    story = next(s for s in rows["summary"] if s["game_id"] == game["game_id"])
    tied = dict(game, away_points=game["home_points"])
    wrong = dict(story, away_score=game["home_points"], margin=0,
                 winner_team_id=game["away_id"], loser_team_id=game["home_id"])
    assert not story_final_matches(game["game_id"], tied, wrong)


def test_matching_markers_cannot_hide_incorrect_stories_or_periods():
    rows = capture()
    schedule, periods = rows["schedule"], rows["periods"]
    for key in ("n_periods", "margin", "winner_team_id", "loser_team_id", "decided", "overtime", "periods_agree"):
        summary = capture()["summary"]
        summary[0][key] = None
        result = story_controls(schedule, summary, periods)
        assert not result["passed"] and result["failed_controls"] == [summary[0]["game_id"]]
    assert story_controls(schedule, rows["summary"], periods[::-1])["passed"]
    for changed in (periods[:-1], [*periods, periods[0]], [{**periods[0], "away_cum": 1}, *periods[1:]]):
        assert not story_controls(schedule, rows["summary"], changed)["passed"]


def captured_2024(rows):
    ids = {401628324, 401628333, 401634301}
    return [[row for row in rows[key] if row["game_id"] in ids] for key in ("schedule", "summary")]


def test_historical_story_controls_cannot_disappear_from_both_tables():
    rows = capture()
    ids = [game for games in cfb_coverage.STORY_CONTROLS.values() for game in games]
    assert sorted(ids) == sorted(row["game_id"] for row in rows["schedule"])
    finals, summaries = captured_2024(rows)

    def read(path):
        return finals if path.startswith("schedule?") else summaries

    assert stories(2024, read)["passed"]
    def displaced(path):
        key = "schedule" if path.startswith("schedule?") else "summary"
        return [*read(path), next(row for row in rows[key] if row["game_id"] == 333332117)]

    misplaced = stories(2013, displaced)
    assert not misplaced["missing_control_finals"] and not misplaced["failed_controls"]
    assert not misplaced["passed"] and not misplaced["controls_passed"]
    assert misplaced["misplaced_controls"] == [401628324, 401628333, 401634301]
    finals[-1]["completed"] = False
    unfinished = stories(2024, read)
    assert unfinished["missing_control_finals"] == [finals[-1]["game_id"]]
    assert not unfinished["team_conflicts"] and not unfinished["failed_controls"]
    assert not unfinished["controls_passed"] and not unfinished["passed"]
    finals[-1]["completed"] = True
    for table in (finals, summaries):
        table.remove(next(row for row in table if row["game_id"] == 401634301))
    result = stories(2024, read)
    assert not result["without_story"] and not result["passed"] and not result["controls_passed"]
    assert result["missing_control_finals"] == result["missing_control_stories"] == [401634301]


def test_schedule_inventory_detects_extra_rows_outside_audited_seasons():
    # 52 season/game IDs from the Dec 26 served schedule.
    source = json.loads((FIXTURE.parent / "cfb_control_seasons.json").read_bytes())

    def read(path):
        lower = int(path.split("__gte=")[1].split("&")[0])
        upper = int(path.split("__lte=")[1].split("&")[0])
        assert "season=" not in path
        return [row for row in source if lower <= row["game_id"] <= upper]

    assert cfb_coverage.control_inventory(read) == {"schedule_controls": 52, "season_conflicts": [], "passed": True}
    source.append({"season": 2023, "game_id": 401634301})
    result = cfb_coverage.control_inventory(read)
    assert not result["passed"]
    assert result["season_conflicts"] == [{"game": 401634301, "expected": 2024, "observed": [2023, 2024]}]
    source.remove({"season": 2024, "game_id": 401634301})
    assert not cfb_coverage.control_inventory(read)["passed"]
    source.pop()
    assert not cfb_coverage.control_inventory(read)["passed"]


def test_whole_game_also_needs_final_score_and_correct_periods():
    rows = capture()
    game = 401628333
    finals, summaries = captured_2024(rows)
    story = next(row for row in rows["summary"] if row["game_id"] == game)

    def read(path):
        return finals if path.startswith("schedule?") else summaries

    assert stories(2024, read)["passed"]
    story["n_periods"] = 4
    result = stories(2024, read)
    assert not result["passed"] and result["failed_controls"] == [game]
    story["n_periods"] = 5
    story["home_score"] = 27
    result = stories(2024, read)
    assert not result["passed"] and result["score_conflicts"] == [game]


def test_served_period_fields_distinguish_absent_rows_columns_and_invalid_values():
    # The Dec 25 API omitted pbp_partial from 401628333. The 2010 summary
    # for 302450005 was entirely absent. Both need independent repairs.
    rows = capture()
    game = 401628333
    finals, summaries = captured_2024(rows)
    story = next(row for row in rows["summary"] if row["game_id"] == game)
    del story["pbp_partial"]

    def read(path):
        return finals if path.startswith("schedule?") else summaries

    result = stories(2024, read)
    assert not result["passed"] and result["missing_control_stories"] == []
    assert result["control_repairs"] == {"check-served-schema": [game]}
    assert result["period_fields"]["absent"]["pbp_partial"] == 1
    assert result["period_fields"]["invalid"]["pbp_partial"] == 0
    story["pbp_partial"] = None
    assert stories(2024, read)["control_repairs"] == {"check-period-values": [game]}
    assert stories(2024, read)["period_fields"]["invalid"]["pbp_partial"] == 1
    empty = stories(2024, lambda path: finals if path.startswith("schedule?") else [])
    assert empty["missing_control_stories"] == [401628324, game, 401634301]
    assert empty["control_repairs"] == {"check-source-and-summary": empty["missing_control_stories"]}
    assert not empty["period_fields"]["passed"] and not any(empty["period_fields"]["absent"].values())


def test_missing_controls_have_source_checks_even_when_fbs_flags_are_absent():
    # The 2007 capture has 18 controls and no FBS metadata. Replay the
    # absent partial stories with no source plays available.
    rows = capture()
    controls = cfb_coverage.STORY_CONTROLS[2007]
    finals = [r for r in rows["schedule"] if r["game_id"] in controls]
    whole = [r for r in rows["summary"] if r["game_id"] in controls and not r["pbp_partial"]]
    queries = []

    def read(path):
        if path.startswith("schedule?"):
            return finals
        if path.startswith("game_story_summary?"):
            return whole
        queries.append(int(path.split("game_id=")[1].split("&")[0]))
        return []

    result = stories(2007, read)
    expected = sorted(set(controls) - {r["game_id"] for r in whole})
    assert len(expected) > 5 and queries == result["missing_control_stories"] == expected
    assert not result["passed"] and all(s["finding"] == "no plays" for s in result["source_samples"])


def test_2025_missing_feeds_cannot_disappear_from_the_schedule_check():
    # SDV schedule, stories and empty play feeds, Dec 25. Set the missing
    # partial marker on the FSU control to isolate the schedule check.
    known = {"game_id": 401752665, "completed": True, "home_id": 52, "away_id": 333,
             "home_points": 31, "away_points": 17}
    story = {"game_id": 401752665, "home_team_id": 52, "away_team_id": 333,
             "home_score": 31, "away_score": 17, "pbp_partial": False}
    finals = [known, {"game_id": 401754622, "completed": True, "home_id": 59,
                      "away_id": 2241, "home_points": 59, "away_points": 12}]

    def read(path):
        if path.startswith("schedule?"):
            return finals
        return [] if path.startswith("pbp?") else [story]

    result = stories(2025, read)
    assert result["missing_control_finals"] == [401778314]
    assert result["source_samples"][0]["finding"] == "no plays"
    assert result["source_samples"][0]["story"] is None
    assert result["source_samples"][1]["game"] == 401778314
    assert result["source_samples"][1]["schedule"] is None
    assert result["source_samples"][1]["finding"] == "no plays"
    finals.pop()
    result = stories(2025, read)
    assert result["missing_control_finals"] == [401754622, 401778314]
    assert not result["passed"] and not result["without_story"]


def test_full_inspection_checks_the_sixth_feed_and_honors_the_remaining_budget():
    # Empty SDV feeds and corresponding 2007 schedule rows, captured Dec 26.
    finals = [{"game_id": game, "home_id": home, "away_id": away, "completed": True, "fbs_participant": True}
              for game, home, away in [(272440195, 195, 2241), (272440238, 238, 257), (272440242, 242, 2447),
                                       (272440245, 245, 147), (272442226, 2226, 2393), (272442348, 2348, 2110)]]

    def read(path):
        return finals if path.startswith("schedule?") else []

    assert stories(2007, read)["fbs_story_repairs"]["inspect_feed"] == [272442348]
    report = stories(2007, read, remaining_gaps=6)
    assert report["fbs_participant"]["unsampled_gaps"] == 0
    assert report["fbs_story_repairs"]["verify_source"] == [row["game_id"] for row in finals]
    assert not report["passed"]
    with pytest.raises(ContractError, match="gap limit"):
        stories(2007, read, remaining_gaps=5)


def test_fbs_cohort_includes_mixed_divisions_without_narrowing_the_schedule():
    # SDV Dec 25. Mixed FBS/FCS game 401754622 and FBS/FBS game 401778314
    # both lacked stories. A missing marker must never be read as false.
    finals = [
        {"game_id": 401752665, "completed": True, "home_id": 52, "away_id": 333,
         "home_points": 31, "away_points": 17, "fbs_participant": True},
        {"game_id": 401754622, "completed": True, "home_id": 59, "away_id": 2241, "fbs_participant": True},
        {"game_id": 401778314, "completed": True, "home_id": 135, "away_id": 167, "fbs_participant": True},
    ]
    story = {"game_id": 401752665, "home_team_id": 52, "away_team_id": 333,
             "home_score": 31, "away_score": 17, "pbp_partial": False}

    def read(path):
        if path.startswith("schedule?"):
            assert "fbs_participant" in path
            return finals
        return [] if path.startswith("pbp?") else [story]

    empty = stories(2025, lambda path: finals if path.startswith("schedule?") else [])
    assert {row["game"] for row in empty["source_samples"]} == {401752665, 401754622, 401778314}
    assert empty["without_story"] == empty["fbs_participant"]["without_story"] == 3
    assert empty["fbs_story_repairs"] == {
        "inspect_feed": [], "review_summary": [], "verify_source": [401752665, 401754622, 401778314],
    }
    assert empty["partial"] is None and not empty["controls_passed"] and not empty["passed"]
    with pytest.raises(ContractError, match="empty season"):
        stories(2025, lambda _path: [])
    cohort = stories(2025, read)["fbs_participant"]
    assert cohort == {"finals": 3, "without_story": 2, "missing_story_sample": [401754622, 401778314],
                      "unknown_finals": 0, "unknown_without_story": 0, "unsampled_gaps": 0}
    finals[1]["fbs_participant"] = False
    del finals[2]["fbs_participant"]
    report = stories(2025, read)
    assert report["fbs_participant"]["without_story"] == 0
    assert report["fbs_participant"]["unknown_without_story"] == 1
    assert not any(report["fbs_story_repairs"].values())
    assert report["without_story"] == 2 and not report["passed"]


def test_feed_controls_need_priced_plays_even_after_stories_return():
    # Observed schedule, simulating the two possible stages of a producer repair.
    finals = [{"game_id": game, "completed": True, "home_id": home, "away_id": away,
               "home_points": a, "away_points": b}
              for game, home, away, a, b in [(401754622, 59, 2241, 59, 12), (401778314, 135, 167, 20, 17)]]
    summaries = [{"game_id": r["game_id"], "home_team_id": r["home_id"], "away_team_id": r["away_id"],
                  "home_score": r["home_points"], "away_score": r["away_points"], "pbp_partial": False,
                  "n_periods": 4, "periods_agree": True, "overtime": False} for r in finals]
    plays: dict[int, list[Row]] = {}

    def read(path):
        if path.startswith("schedule?"):
            return finals
        if path.startswith("game_story_summary?"):
            return summaries
        return next(plays.get(r["game_id"], []) for r in finals if f"game_id={r['game_id']}&" in path)

    missing = stories(2025, read)
    assert not missing["controls_passed"] and not missing["passed"] and not missing["without_story"]
    for row in finals:
        plays[row["game_id"]] = [
            {"game_id": row["game_id"], "id": str(i), "homeTeamId": row["home_id"],
             "awayTeamId": row["away_id"], "EPA": value, "wpa": value}
            for i, value in enumerate([0.1, -0.1], start=1)
        ]
    recovered = stories(2025, read)
    assert recovered["controls_passed"] and recovered["passed"]
    assert recovered["source_samples"][0]["priced_epa"] == 2
    assert recovered["source_samples"][0]["priced_both"] == 2
    # Dec 25 Data API, FSU vs Alabama. Restore only the omitted partial
    # marker. This ordinary row is neither a replay nor a feed control.
    ordinary = {"game_id": 401752665, "home_team_id": 52, "away_team_id": 333,
                "home_score": 31, "away_score": 17, "n_periods": 4, "periods_agree": True,
                "overtime": False, "pbp_partial": False}
    assert ordinary["game_id"] not in cfb_coverage.FEED_CONTROLS[2025]
    assert ordinary["game_id"] not in cfb_coverage.CONTROLS
    summaries.append(ordinary)
    finals.append({"game_id": 401752665, "completed": True, "home_id": 52, "away_id": 333,
                   "home_points": 31, "away_points": 17, "fbs_participant": True})
    assert stories(2025, read)["passed"]
    for field in ("pbp_partial", "periods_agree", "overtime", "n_periods"):
        value = ordinary.pop(field)
        report = stories(2025, read)
        assert report["period_fields"]["absent"][field] == 1
        assert not report["period_fields"]["passed"] and not report["passed"]
        assert not report["failed_controls"] and report["source_samples"] == recovered["source_samples"]
        ordinary[field] = value
    plays[401754622][0]["wpa"] = None
    plays[401754622][1]["EPA"] = None
    disjoint = stories(2025, read)
    assert disjoint["source_samples"][0]["priced_both"] == 0
    assert not disjoint["controls_passed"] and not disjoint["passed"]


def test_reversed_2024_bowl_teams_are_distinct_from_score_errors():
    # /v1/cfb/schedule and game_story_summary for the Myrtle Beach Bowl.
    game = 401677085
    final = {"game_id": game, "completed": True, "home_id": 2636, "away_id": 324,
             "home_points": 44, "away_points": 15}
    story = {"game_id": game, "home_team_id": 324, "away_team_id": 2636, "home_score": 15, "away_score": 44}

    def read(path):
        if path.startswith("pbp?"):
            return [{"game_id": game, "id": "401677085101849902", "homeTeamId": 324,
                     "awayTeamId": 2636, "EPA": 0.0, "wpa": 0.0}]
        return [final] if path.startswith("schedule?") else [story]

    story["pbp_partial"] = False
    report = stories(2024, read)
    assert not report["passed"] and report["team_conflicts"] == [game]
    assert report["score_conflicts"] == []
    assert report["source_samples"][0]["finding"] == "plays and story reverse schedule"
    assert report["source_samples"][0]["priced_wpa"] == 1
    story["away_score"] = 43
    report = stories(2024, read)
    assert not report["passed"] and report["score_conflicts"] == report["team_conflicts"] == [game]


def test_serving_http_error_is_distinct_from_an_incomplete_page(monkeypatch):
    response = requests.Response()
    response.status_code = 503
    monkeypatch.setenv("SDV_AUTH_TOKEN", "unused")
    monkeypatch.setattr(requests, "get", lambda *_args, **_kwargs: response)
    with pytest.raises(ServingHTTPError, match="HTTP 503"):
        cfb_coverage.rows("pbp?season=2024&game_id=401677085")


@pytest.mark.parametrize("outage", [
    requests.Timeout, requests.ConnectionError, requests.exceptions.ChunkedEncodingError, ServingHTTPError,
])
def test_outage_keeps_both_bowl_conflicts_and_next_sample_without_certifying_cut(monkeypatch, outage):
    # Schedule, stories and first play from the 2024 Myrtle Beach and Las Vegas bowls.
    def read(path):
        if path.startswith("schedule?game_id__gte="):
            return []
        if path.startswith("schedule?"):
            return [
                dict(game_id=401677085, completed=True, home_id=2636, away_id=324, home_points=44, away_points=15),
                dict(game_id=401677093, completed=True, home_id=30, away_id=245, home_points=35, away_points=31),
            ]
        if path.startswith("game_story_summary?"):
            return [
                dict(game_id=401677085, home_team_id=324, away_team_id=2636, home_score=15, away_score=44),
                dict(game_id=401677093, home_team_id=245, away_team_id=30, home_score=31, away_score=35),
            ]
        if "game_id=401677085" in path:
            raise outage("private transport details")
        assert "game_id=401677093" in path
        return [dict(game_id=401677093, id="401677093101849902", homeTeamId=245, awayTeamId=30,
                     EPA=0.101540207862854, wpa=0.010082602500915527)]

    monkeypatch.setattr(cfb_coverage, "SEASONS", [2024])
    monkeypatch.setattr(cfb_coverage, "GAMES", [])
    monkeypatch.setattr(cfb_coverage, "ranking", lambda *_: {"passed": True})
    monkeypatch.setattr(cfb_coverage, "revisions", lambda: {})
    monkeypatch.setattr(cfb_coverage, "rows", read)
    reports = cfb_coverage.probe(expected="a" * 64)
    assert len(reports) == 3 and "private transport details" not in json.dumps(reports)
    assert all(row["cut_sha256"] is None and not row["snapshot_matched"] for row in reports)
    report = reports[1]
    assert not report["passed"] and report["team_conflicts"] == [401677085, 401677093]
    missing, available = report["source_samples"]
    assert missing == {"game": 401677085, "finding": "source unavailable", "error": outage.__name__}
    assert available["game"] == 401677093 and available["finding"] == "plays and story reverse schedule"

    def failed_read(path):
        raise outage("required schedule unavailable")

    with pytest.raises(outage, match="required schedule"):
        stories(2024, failed_read)


def test_source_diagnostics_separate_missing_plays_from_stale_story():
    story = {"home_team_id": None, "away_team_id": None}
    missing = {"game_id": 272510098, "id": "272510098008", "homeTeamId": None,
               "awayTeamId": None, "EPA": None, "wpa": None}
    result = story_source(272510098, {"home_id": 98, "away_id": 2706}, story, [missing])
    assert result["finding"] == "missing play identities" and result["priced_epa"] == 0
    priced = {"game_id": 312602572, "id": "312602572002", "homeTeamId": 2572,
              "awayTeamId": 2545, "EPA": -0.749509334564209, "wpa": -0.02569308876991272}
    schedule = {"home_id": 2572, "away_id": 2545}
    assert story_source(312602572, schedule, story, [priced])["finding"] == "plays match schedule"
    with pytest.raises(ContractError, match="unexpected story source game"):
        story_source(312602572, schedule, story, [missing])


def test_stanford_checks_the_whole_score_path_even_when_the_final_matches():
    corrected = pl.read_parquet(REPLAY).reverse()
    assert play_control(STANFORD, corrected)["passed"]
    served = pl.read_parquet(FIXTURE.with_name("cfb_2026_stanford.parquet"))
    original = play_control(STANFORD, served.reverse())
    assert not original["passed"]
    changed = served.join(corrected.select("id", "awayScore"), on="id").filter(
        pl.col("awayScore_right") != pl.col("awayScore")
    ).sort("game_play_number")
    assert changed.height == 93 and (changed["awayScore_right"] - changed["awayScore"]).to_list() == [1] * 93
    assert original["away_point_deficit"] == {
        "first_play": 401858308407, "last_play": changed["id"][-1], "plays": 93,
    }
    # The earlier SDK replay briefly dropped from 23 points to 22, then recovered to 30.
    stale = corrected.with_columns(pl.when(pl.col("game_play_number").is_between(91, 100))
                                  .then(22).otherwise(pl.col("awayScore")).alias("awayScore"))
    failure = play_control(STANFORD, stale)
    assert "scoring sequence" in failure["failure"]
    assert not failure["passed"] and failure["away_point_deficit"] == {
        "first_play": 401858308407, "last_play": 401858308445, "plays": 10,
    }
    # A second discrepancy must not be hidden by the ten familiar scores.
    other = stale.with_columns(pl.when(pl.col("game_play_number") == 101)
                               .then(22).otherwise(pl.col("awayScore")).alias("awayScore"))
    assert play_control(STANFORD, other)["away_point_deficit"] is None
    assert failure["score_differences"] == [
        {"play": play, "away_home": [22, 14]}
        for play in (401858308407, 401858308410, 401858308415, 401858308419, 401858308423,
                     401858308427, 401858308433, 401858308436, 401858308440, 401858308445)
    ]
    served = corrected.with_columns(pl.col("id").cast(pl.String)).rename({"period": "period.number"})
    assert live_control(STANFORD, lambda _: served.to_dicts())["passed"]


def test_correct_shootout_cannot_hide_a_declined_penalty_credit():
    earlier = pl.DataFrame(capture()["401858528"]).sort("game_play_number")
    replay = pl.read_parquet(UCLA).sort("game_play_number")
    assert shootout(401858528, earlier)["passed"]
    assert "declined offside" in play_control(401858528, earlier)["failure"]
    assert play_control(401858528, replay)["passed"]
    assert earlier.filter(pl.col("id") != 40185852876).equals(replay.filter(pl.col("id") != 40185852876))
    changed = replay.filter(pl.col("id") == 40185852876)
    assert changed.select("type.text", "EPA").rows() == [("Pass Reception", 1.3149855136871338)]


def test_offline_gate_checks_all_three_games_and_the_historical_stories(tmp_path):
    rows = capture()
    for name, output in (("401866418", "401866418"),
                         ("periods", "story-periods"), ("summary", "story-summary"), ("schedule", "schedule")):
        pl.DataFrame(rows[name]).write_parquet(tmp_path / f"{output}.parquet")
    pl.read_parquet(REPLAY).write_parquet(tmp_path / f"{STANFORD}.parquet")
    pl.read_parquet(UCLA).write_parquet(tmp_path / "401858528.parquet")
    assert all(report["passed"] for report in candidate(tmp_path))
    with pytest.raises(ContractError, match="December 27"):
        candidate(tmp_path, extended_season=REPLAY)
    with pytest.raises(ContractError, match="requires --season-file"):
        candidate(tmp_path, extended_season=REPLAY, verify_repair=(str(REPLAY), "0" * 64))
    rows["401866418"][-1]["wpa"] = None
    pl.DataFrame(rows["401866418"]).write_parquet(tmp_path / "401866418.parquet")
    assert [r["passed"] for r in candidate(tmp_path)] == [True, False, True, True]


def test_scenario_requires_the_original_retained_plays():
    # Stanford and the target row projected from the Dec 23 season Parquet.
    target = pl.DataFrame([{
        "game_id": 401874295, "id": 401874295199, "period": 1, "type.text": "Interception Return Touchdown",
        "homeTeamId": 252, "awayTeamId": 84, "start.pos_team.id": 84, "home_wp_before": 0.40166008472442627,
        "home_wp_after": 0.7252836227416992, "wp_before": 0.5983399152755737, "wp_after": 0.27471640706062317,
        "wpa": -0.32362350821495056, "EPA": -11.74246597290039, "season": 2026,
        "game_play_number": 18, "homeScore": 7, "awayScore": 0,
    }])
    original = pl.read_parquet(FIXTURE.with_name("cfb_2026_stanford.parquet"))
    corrected = pl.read_parquet(REPLAY)
    with pytest.raises(ContractError, match="three game controls"):
        _rankings(pl.concat([original, target]), corrected)
    rows = capture()
    shootouts = [pl.DataFrame(rows[str(game)]).select(COLUMNS) for game in CONTROLS]
    baseline = pl.concat([original, target, *shootouts], how="vertical_relaxed")
    changes = pl.concat([corrected, pl.read_parquet(UCLA), pl.DataFrame(rows["401866418"]).select(COLUMNS)],
                        how="vertical_relaxed")
    # This projection keeps every checked play and Indiana's interception.
    # It can exercise the ranking logic, but cannot stand in for a season.
    partial = io.BytesIO()
    baseline.write_parquet(partial)
    with pytest.raises(ContractError, match="frozen 2026 baseline"):
        scenario(partial.getvalue(), changes)
    rankings = _rankings(baseline, changes)
    # Exercise the release path on these captured projections, including an
    # untouched non-control. Only the CLI's pinned baseline can certify a season.
    def verify(frame, reference=baseline):
        stream = io.BytesIO()
        frame.write_parquet(stream)
        raw = stream.getvalue()
        return _verify_repair(raw, hashlib.sha256(raw).hexdigest(), reference, changes)

    sample = changes.filter(pl.col("game_id") == STANFORD).head(2)
    assert sample.height == 2
    for field in ("EPA", "game_id"):
        with pytest.raises(ContractError, match=f"repair controls: incompatible column types.*{field}"):
            _require_unchanged(sample, sample.with_columns(pl.col(field).cast(pl.String)), "repair controls")
    release = pl.concat([changes, target], how="vertical_relaxed").reverse()
    verified = verify(release)
    for field in ("game_id", "id"):
        with pytest.raises(ContractError, match=f"frozen play identity types.*{field}"):
            verify(release.with_columns(pl.col(field).cast(pl.String)))
    assert verified["matched_plays"] == 546 and verified["additional_plays"] == 0
    assert verified["release_rankings"]["wpa"]["rank"] == rankings["wpa"]["rank"]
    with pytest.raises(ContractError, match="expected release digest"):
        _verify_repair(partial.getvalue(), "0" * 64, baseline, changes)
    with pytest.raises(ContractError, match="match all replay controls"):
        verify(baseline)
    with pytest.raises(ContractError, match="lost 1 frozen.*401874295199"):
        verify(changes)
    # A real new game from the December 24 season file.
    extra = pl.DataFrame([{
        "game_id": 401874412, "id": 4018744123, "period": 1, "type.text": "Kickoff",
        "homeTeamId": 55, "awayTeamId": 309, "start.pos_team.id": 55, "home_wp_before": 0.3133261501789093,
        "home_wp_after": 0.31771403551101685, "wp_before": 0.3133261501789093, "wp_after": 0.31771403551101685,
        "wpa": 0.004387885332107544, "EPA": 0.08579671382904053, "season": 2026,
        "game_play_number": 1, "homeScore": 0, "awayScore": 0,
    }])
    expanded = pl.concat([release, extra], how="vertical_relaxed")
    assert verify(expanded)["additional_plays"] == 1
    # Copy a retained play ID into an added game. The pair is still unique.
    moved = extra.with_columns(pl.lit(401874295199).alias("id"))
    with pytest.raises(ContractError, match="added play ID.*401874412, 401874295199"):
        verify(pl.concat([release, moved], how="vertical_relaxed"))
    truncated = release.filter(pl.col("id") == 401866418733).with_columns(pl.lit(40186641).alias("game_id"))
    with pytest.raises(ContractError, match="added play ID.*40186641, 401866418733"):
        verify(pl.concat([release, truncated], how="vertical_relaxed"))
    with pytest.raises(ContractError, match="invalid game play order"):
        verify(expanded.with_columns(pl.when(pl.col("game_id") == 401874412)
                                     .then(None).otherwise(pl.col("game_play_number")).alias("game_play_number")))
    trial = rehearse(baseline, pl.concat([baseline, extra], how="vertical_relaxed"), changes)
    assert trial["scenario_only"] and trial["additional_plays"] == [1, 0]
    bowl = pl.read_parquet(FIXTURE.with_name("cfb_2026_extension.parquet"))
    trial = rehearse(baseline, pl.concat([baseline, bowl], how="vertical_relaxed"), changes)
    verified = verify(pl.concat([release, bowl], how="vertical_relaxed"))
    assert trial["additional_scoreboards"] == verified["additional_scoreboards"]
    assert verified["additional_scoreboards"][0]["awayScore"] == 31
    for home in (31, 32):
        contradicted = bowl.with_columns(pl.when(pl.col("game_play_number") == 163)
                                         .then(home).otherwise(pl.col("homeScore")).alias("homeScore"))
        with pytest.raises(ContractError, match="score contradicts terminal.*401874412"):
            verify(pl.concat([release, contradicted], how="vertical_relaxed"))
    # This new loss changes Indiana's rank. Its prices can still be
    # valid when the scoreboard projection drops one side of the play.
    for field, value in (("homeScore", None), ("awayScore", -1)):
        incomplete = bowl.with_columns(pl.when(pl.col("id") == 401874412619)
                                       .then(value).otherwise(pl.col(field)).alias(field))
        with pytest.raises(ContractError, match=f"added play.*{field}.*401874412619"):
            verify(pl.concat([release, incomplete], how="vertical_relaxed"))
    fractional = bowl.with_columns(pl.when(pl.col("id") == 401874412619).then(0.5)
                                   .otherwise(pl.col("homeScore")).alias("homeScore"))
    with pytest.raises(ContractError, match="added plays require integer homeScore"):
        verify(pl.concat([release, fractional], how="vertical_relaxed"))
    for field in ("EPA", "wpa"):
        assert verified["release_rankings"][field]["rank_without_additions"] == rankings[field]["rank"]
    assert trial["rankings"] == verified["release_rankings"]
    cutoff = verified["release_rankings"]["EPA"]
    assert cutoff["tied_plays"] == 1
    assert cutoff["nearest_worse"]["id"] == 401874412619
    assert cutoff["nearest_better"]["EPA"] > cutoff["target"]
    assert verified["additional_games"] == trial["additional_games"] == 1
    assert verified["additional_losses_above_target"] == trial["additional_losses_above_target"]
    assert trial["additional_losses_above_target"] == {
        "wpa": [], "EPA": [{"game_id": 401874412, "id": 401874412619, "EPA": -12.230924606323242}]
    }
    with pytest.raises(ContractError, match="lost 1 frozen"):
        rehearse(baseline, changes, changes)
    with pytest.raises(ContractError, match="duplicate game/play"):
        verify(pl.concat([expanded, extra], how="vertical_relaxed"))
    with pytest.raises(ContractError, match="outside the replay controls.*401874295199.*EPA"):
        verify(release.with_columns(pl.when(pl.col("id") == 401874295199)
                                    .then(0.0).otherwise(pl.col("EPA")).alias("EPA")))
    assert rankings["EPA"]["target"] == target["EPA"][0]
    assert rankings["wpa"]["baseline_missing"] == 0
    play_ids = [r["play"] for r in rankings["control_changes"]]
    assert len(play_ids) == len(set(play_ids))
    edits = {r["play"]: r["changes"] for r in rankings["control_changes"]}
    assert edits[40185852876]["type.text"][1] == "Pass Reception"
    assert edits[40185852876]["EPA"][1] == 1.3149855136871338
    assert 401874295199 not in edits
    missing = baseline.with_columns(pl.when(pl.col("id") != 401858528819).then(pl.col("wpa")).alias("wpa"))
    replay = _rankings(missing.reverse(), changes.reverse())
    assert replay["wpa"]["baseline_missing"] == 1
    assert replay["wpa"]["rank_crossings"] == []
    # In the December 27 archive, the tying field goal was incorrectly
    # scored as a large loss. The restored attempts alone do not move rank.
    ohio = pl.read_parquet(FIXTURE.with_name("cfb_2026_ohio.parquet"), columns=COLUMNS)
    published = pl.concat([baseline.filter(pl.col("game_id") != 401866418), ohio], how="vertical_relaxed")
    reranked = _rankings(published, changes)
    assert reranked["wpa"]["baseline_missing"] == 4
    assert reranked["wpa"]["rank_crossings"] == [{"game": 401866418, "play": 401866418846, "rank_delta": -1}]
    assert reranked["EPA"]["rank_crossings"] == []
    restored, = [r for r in replay["control_changes"] if r["play"] == 401858528819]
    assert restored["changes"]["wpa"][0] is None and restored["changes"]["wpa"][1] < 0
    with pytest.raises(ContractError, match="Indiana"):
        _rankings(baseline.filter(pl.col("game_id") != 401874295), changes)
    with pytest.raises(ContractError, match="play order"):
        _rankings(baseline, changes.slice(1))


def test_current_rank_requires_a_stable_serving_cut(monkeypatch, tmp_path):
    # Replay captured games and the same target through the serving API shapes.
    frozen = pl.read_parquet(FIXTURE.with_name("cfb_2026_stanford.parquet"))
    corrected = pl.read_parquet(REPLAY)
    rows = capture()
    other = [pl.read_parquet(UCLA), pl.DataFrame(rows["401866418"]).select(COLUMNS)]
    before = pl.concat([frozen, *other], how="vertical_relaxed")
    after = pl.concat([corrected, *other], how="vertical_relaxed")
    # Served overtime tail on Dec 24, including the FG, then six null WPA rows.
    tail = {p["id"]: p for p in json.loads(FIXTURE.with_name("cfb_unpriced_tail.json").read_text())}
    plays = [tail.get(p["id"], p) for p in before.to_dicts()]
    before = pl.DataFrame(plays, infer_schema_length=None)
    target = next(r for r in json.loads(FIXTURE.with_name("cfb_extreme_plays.json").read_bytes())
                  if int(r["id"]) == 401874295199)
    target["season"] = 2026
    source = tmp_path / "release.parquet"
    pl.concat([before, pl.DataFrame([target])], how="diagonal_relaxed").write_parquet(source)
    with pytest.raises(ContractError, match="expected release digest"):
        _query_pin(source, "0" * 64)
    expected = _query_pin(source, hashlib.sha256(source.read_bytes()).hexdigest())
    reads = []

    def project(row):
        return {k: str(row[k]) if k == "id" else row[k] for k in cfb_coverage.RANK_COLUMNS}

    def read(path):
        reads.append(path)
        if "&id=" in path:
            return [project(target)]
        if "&game_id=" in path:
            game = int(path.split("&game_id=")[1].split("&")[0])
            result = [dict(r, id=str(r["id"])) for r in plays if r["game_id"] == game]
            for r in result:
                r["period.number"] = r.pop("period")
            return result
        field = "wpa" if "&wpa__" in path else "EPA"
        if "__isnull" in path:
            return [project(r) for r in plays if r[field] is None]
        return [project(r) for r in plays if r[field] is not None and r[field] < target[field]]

    monkeypatch.setattr(cfb_coverage, "revisions", lambda: {})
    monkeypatch.setattr(cfb_coverage, "rows", read)
    result = _served(before, after, expected)
    with pytest.raises(ContractError, match="independently pinned"):
        _served(before, after, "0" * 64)
    assert result["plays_checked"] == 546
    assert result["rankings"]["wpa"]["conditional"] == 1 + (after["wpa"] < target["wpa"]).sum()
    assert result["rankings"]["wpa"]["removed_below"] == 1
    assert result["rankings"]["wpa"]["restored"] == 6
    assert all(reads.count(p) >= 2 for p in reads)
    survey = cfb_coverage.ranking(2026, 401874295, 401874295199, read)
    survey["wpa"]["missing_plays"].append({"game": 401856634, "play": 401856634101889101})
    survey["wpa"]["missing"] += 1
    conditional = _conditional(survey, plays, after)["wpa"]
    assert conditional["remaining_missing"] == 1 and conditional["restored"] == 6
    assert conditional["worst_rank_if_missing_lower"] == conditional["conditional"] + 1
    plays[0]["awayScore"] += 1
    with pytest.raises(ContractError, match="serving controls differ"):
        _served(before, after, expected)
    plays[0]["awayScore"] -= 1

    reads.clear()

    def unstable(path):
        page = read(path)
        return [] if "&id=" in path and reads.count(path) > 1 else page

    monkeypatch.setattr(cfb_coverage, "rows", unstable)
    with pytest.raises(ContractError, match="serving data changed"):
        _served(before, after, expected)


def test_pinned_story_and_drive_outputs_require_each_credit_and_all_six_tables():
    from tools.cfb_source import drive_check, story_check

    data = json.loads(gzip.decompress(FIXTURE.with_name("cfb_source.json.gz").read_bytes()))
    plays = pl.DataFrame(data["drive"], infer_schema_length=None)
    assert drive_check(plays.reverse())["passed"]
    assert not drive_check(pl.concat([plays.slice(1), plays.tail(1)]))["passed"]
    for game, frames in data["stories"].items():
        assert story_check(int(game), frames)["passed"]
        frames["moment"] = []
        missing = story_check(int(game), frames)
        assert missing["missing_frames"] == ["moment"]
        assert missing["different_frames"] == [] and not missing["passed"]
        del frames["summary"][0]["pbp_partial"]
        mixed = story_check(int(game), frames)
        assert mixed["missing_frames"] == ["moment"]
        assert mixed["different_frames"] == ["summary"] and not mixed["passed"]


def test_independent_raw_drive_and_season_story_controls():
    from tools.cfb_source import drive_check, drive_differences, score_replay, served_check

    data = json.loads(gzip.decompress(FIXTURE.with_name("cfb_source.json.gz").read_bytes()))
    season = pl.DataFrame(data["drive"], infer_schema_length=None)
    raw = pl.read_parquet(FIXTURE.with_name("cfb_raw_drives.parquet"))
    assert drive_differences(raw.reverse(), season) == [
        {"game_id": 302450005, "changes": {"homeScore": 2, "awayScore": 16}}
    ]
    scoring = json.loads(FIXTURE.with_name("cfb_2010_scoring.json").read_bytes())
    windows = score_replay(raw.reverse(), season, scoring)
    # A repeat run can legitimately see a partially or fully aligned raw export.
    assert score_replay(season.reverse(), season, scoring) == []
    updated = pl.concat([raw.filter(pl.col("id") > 302450005067),
                         season.filter(pl.col("id") <= 302450005067)], how="vertical_relaxed")
    assert score_replay(updated, season, scoring) == windows[1:]
    # Both values occur in the two exports, but patching just the middle
    # of the drive would add and remove the same touchdown.
    middle = pl.col("id") == 302450005060
    mixed = pl.concat([raw.filter(~middle), season.filter(middle)], how="vertical_relaxed")
    with pytest.raises(ContractError, match="awayScore reverses before scoring play 302450005068"):
        score_replay(mixed, season, scoring)
    assert not drive_check(updated)["passed"]
    assert [(w["rows"], w["before"], w["after"]) for w in windows] == [(16, 6, 12), (1, 14, 21), (1, 21, 28)]
    with pytest.raises(ContractError, match="unexplained"):
        score_replay(raw.slice(1), season, scoring)
    with pytest.raises(ContractError, match="unexpected scoring"):
        score_replay(raw, season, {"scoringPlays": scoring["scoringPlays"][:3]})
    events = scoring["scoringPlays"]
    damaged = events.copy()
    damaged[8] = dict(events[8], id=int(events[8]["id"]) + 0.5)
    with pytest.raises(ContractError, match="scoring play ID"):
        score_replay(raw, season, {"scoringPlays": damaged})
    with pytest.raises(ContractError, match="unexpected scoring play before 302450005094"):
        score_replay(raw, season, {"scoringPlays": events[:5] + events[6:]})
    wrong_start = [*events[:2], dict(events[2], awayScore=7), *events[3:]]
    with pytest.raises(ContractError, match="scoring total disagrees before 302450005052"):
        score_replay(season, season, {"scoringPlays": wrong_start})
    # The defensive score on play 108 belongs to FAU despite UAB possession.
    credited_to_offense = events.copy()
    credited_to_offense[8] = dict(events[8], team=events[7]["team"])
    for damaged in (credited_to_offense, events[:-1], events[::-1]):
        with pytest.raises(ContractError, match="scoring sequence"):
            score_replay(raw, season, {"scoringPlays": damaged})
    # The PAT repeats the touchdown total. A different team's event at
    # the same score or a time copied from the next quarter is not proof.
    for key in ("team", "period", "clock"):
        altered = events.copy()
        altered[5] = dict(events[5], **{key: events[3 if key == "team" else 6][key]})
        with pytest.raises(ContractError, match="scoring team or clock.*302450005079"):
            score_replay(raw, season, {"scoringPlays": altered})
    for index, clock in ((8, "12:00"), (7, "11:49"), (9, "2:60"), (8, "6:18"), (0, "4:59")):
        altered = events.copy()
        altered[index] = dict(events[index], clock={"displayValue": clock})
        with pytest.raises(ContractError, match="scoring clock"):
            score_replay(raw, season, {"scoringPlays": altered})
    scoring["scoringPlays"][3]["clock"] = scoring["scoringPlays"][2]["clock"]
    with pytest.raises(ContractError, match="scoring team or clock"):
        score_replay(raw, season, scoring)
    assert drive_differences(raw.slice(1), season)[0]["different_play_ids"]

    plays = pl.read_parquet(FIXTURE.parent / "game_story" / "cfb_story_controls.parquet")
    for game, frames in data["stories"].items():
        rows = plays.filter(pl.col("game_id") == int(game)).to_dicts()
        assert served_check(int(game), frames, rows)["passed"]
        assert not served_check(int(game), frames, rows[1:])["play_revision_matches"]
        moment = frames["moment"][0]
        # UAB led when the feed stopped but lost the game. Preserve the
        # correct home value and corrupt only the winner's perspective.
        if game == "302450005":
            assert moment["winner_wpa"] == -moment["wpa"]
        flipped = dict(frames, moment=[dict(moment, winner_wpa=-moment["winner_wpa"])])
        wrong = served_check(int(game), flipped, rows)
        assert wrong["moment_matches_play"] and wrong["moment_is_leader"]
        assert not wrong["moment_matches_winner"] and not wrong["passed"]
        play = next(p for p in rows if str(p["id"]) == str(moment["play_id"]))
        side = "homeTeamId" if play["pos_team_id"] == play["homeTeamId"] else "awayTeamId"
        other = "awayTeamId" if side == "homeTeamId" else "homeTeamId"
        for changes in (
            {"pos_team_id": None, side: None},
            {other: play[side]},
            {"homeTeamId": play["awayTeamId"], "awayTeamId": play["homeTeamId"]},
            {"pos_team_id": play[other]},
            {"game_play_number": play["game_play_number"] + 1},
            {"homeScore": None},
            {"awayScore": play["awayScore"] + 1},
        ):
            changed = [p | changes if p is play else p for p in rows]
            report = served_check(int(game), frames, changed)
            assert report["play_revision_matches"]
            assert not report["moment_matches_play"] and not report["passed"]
        other_play = next(p for p in rows if p is not play)
        for field in ("period.number", "clock.displayValue", "text"):
            swapped = [p | {field: other_play[field]} if p is play else p for p in rows]
            result = served_check(int(game), frames, swapped)
            assert result["play_revision_matches"] and result["moment_matches_play"]
            assert not result["moment_details_match"] and not result["passed"]
        other_play["homeScore"] = None
        changed_report = served_check(int(game), frames, rows)
        assert changed_report["moment_matches_play"]
        assert not changed_report["play_context_matches"] and not changed_report["passed"]
    stale = json.loads(FIXTURE.with_name("cfb_served_moment.json").read_text())
    frames = dict(data["stories"]["401628333"], moment=stale)
    actual = plays.filter(pl.col("game_id") == 401628333).to_dicts()
    report = served_check(401628333, frames, actual)
    assert report["play_revision_matches"] and not report["moment_matches_play"]
    comparison = report["moment_comparison"]
    repriced = dict(frames, moment=[dict(stale[0], wpa=comparison["play_home_wpa"],
                                         winner_wpa=comparison["play_winner_wpa"])])
    checked = served_check(401628333, repriced, actual)
    assert checked["moment_matches_play"] and checked["moment_matches_winner"]
    assert not checked["moment_is_leader"] and not checked["passed"]
    duplicate = next(p for p in actual if str(p["id"]) == str(stale[0]["play_id"]))
    ambiguous = served_check(401628333, repriced, [*actual, dict(duplicate, wpa=None)])
    assert not ambiguous["moment_matches_play"]
    assert report["moment_comparison"] == {
        "served_id": "401628333104957801", "served_home_wpa": -0.28762805461883545,
        "play_home_wpa": -0.2833290100097656, "largest_abs_wpa": 0.2872188985347748,
        "candidate_ids": ["401628333104999901"],
        "served_winner_wpa": -0.28762805461883545, "play_winner_wpa": -0.2833290100097656,
    }


def test_story_refresh_rejects_a_mixed_read_even_with_unchanged_metadata(monkeypatch):
    from tools import cfb_source

    fresh = json.loads(gzip.decompress(FIXTURE.with_name("cfb_source.json.gz").read_bytes()))["stories"]
    stale = json.loads(gzip.decompress(FIXTURE.with_name("cfb_served_stories.json.gz").read_bytes()))
    plays = pl.read_parquet(FIXTURE.parent / "game_story" / "cfb_story_controls.parquet")
    schedule = capture()["schedule"]
    reads = []
    def read(path):
        reads.append(path)
        game = path.split("game_id=")[1].split("&")[0]
        if path.startswith("schedule?"):
            return [row for row in schedule if row["game_id"] == int(game)]
        if path.startswith("pbp?"):
            fields = path.split("&select=")[1].split(",")
            return plays.filter(pl.col("game_id") == int(game)).select(fields).to_dicts()
        source = stale if len(reads) > switch else fresh
        return source[game][path.split("?")[0].removeprefix("game_story_")]

    monkeypatch.setattr(cfb_source, "rows", read)
    monkeypatch.setattr(cfb_source, "revisions", lambda: {})
    switch = 0
    failed = cfb_source.verify_refresh()
    assert [len(report["missing_frames"]) for report in failed] == [6, 6, 0]
    assert [len(report["different_frames"]) for report in failed] == [0, 0, 4]
    assert not any(report["coverage_matches"] or report["passed"] for report in failed)
    assert failed[0]["moment_comparison"]["candidate_ids"] == ["272580024097"]
    assert failed[0]["moment_comparison"]["served_id"] is None
    for report, game in zip(failed, cfb_source.SEASONS, strict=True):
        moment = fresh[str(game)]["moment"][0]
        assert report["expected_moment"] == dict(moment, play_id=str(moment["play_id"]))
    # No summary was served for FAU-UAB. A changed schedule cannot substitute
    # for the reviewed final just because it still names the same winner.
    fau = next(row for row in schedule if row["game_id"] == 302450005)
    reads.clear()
    fau["away_points"] += 1
    assert cfb_source.verify_refresh()[1]["expected_moment"] is None
    fau["away_points"] -= 1
    switch = len(reads)
    reads.clear()
    with pytest.raises(ContractError, match="changed during.*game_story_summary.*272580024"):
        cfb_source.verify_refresh()
    reads.clear()
    switch *= 2
    assert all(report["passed"] for report in cfb_source.verify_refresh())
    # UAB led at the last captured snap but lost the game.
    final = next(row for row in schedule if row["game_id"] == 302450005)
    final.update(away_points=33)  # Wrong score, same winner.
    reads.clear()
    assert cfb_source.verify_refresh()[1]["expected_moment"] is None
    final.update(home_points=28, away_points=26)
    reads.clear()
    wrong = cfb_source.verify_refresh()[1]
    assert wrong["expected_moment"] is None
    assert wrong["moment_matches_play"] and not wrong["schedule_matches"] and not wrong["passed"]


def test_proposed_scoreboard_matches_independent_espn_schedule():
    from tools.cfb_rebuild import schedule_parity

    # espn_cfb_schedules/cfb_schedule_2026.parquet, December 27 cut.
    row = {"game_id": 401874412, "season": 2026, "status": "STATUS_FINAL",
           "home_id": 55, "away_id": 309, "home_score": 25, "away_score": 31}
    bowl = pl.read_parquet(FIXTURE.with_name("cfb_2026_extension.parquet"))

    def check(*records: Row, plays: pl.DataFrame = bowl) -> Row:
        stream = io.BytesIO()
        pl.DataFrame(records).write_parquet(stream)
        raw = stream.getvalue()
        return schedule_parity(plays.reverse(), raw, hashlib.sha256(raw).hexdigest())

    assert check(row)["matched_finals"] == 1
    assert check(row)["negative_running_scores"] == []
    first = bowl["game_play_number"].min()
    early = pl.col("game_play_number") == first
    # An impossible first-quarter score is a separate producer issue even
    # if all four quarters are present and the last score agrees.
    negative = bowl.with_columns(pl.when(early).then(-7).otherwise(pl.col("awayScore")).alias("awayScore"))
    assert check(row, plays=negative)["negative_running_scores"] == [
        {"game_id": row["game_id"], "plays": 1, "first_play": first}]
    with pytest.raises(ContractError, match="play order"):
        check(row, plays=pl.concat([bowl, bowl.head(1)]))
    with pytest.raises(ContractError, match="play season"):
        check(row, plays=bowl.with_columns(pl.when(early).then(2025).otherwise(pl.col("season")).alias("season")))
    with pytest.raises(ContractError, match="complete integer"):
        check(row, plays=bowl.with_columns(pl.when(early).then(None).otherwise(pl.col("homeScore")).alias("homeScore")))
    with pytest.raises(ContractError, match="final teams"):
        check(dict(row, away_id=row["home_id"]), plays=bowl.with_columns(pl.col("homeTeamId").alias("awayTeamId")))
    # A mismatched early play is invisible in the last scoreboard.
    changed = bowl.with_columns(pl.when(pl.col("period") == 1).then(pl.col("awayTeamId"))
                                .otherwise(pl.col("homeTeamId")).alias("homeTeamId"))
    with pytest.raises(ContractError, match="team identity"):
        check(row, plays=changed)
    # Losing an entire quarter can leave the last score unchanged.
    for period in range(1, 5):
        with pytest.raises(ContractError, match="regulation"):
            check(row, plays=bowl.filter(pl.col("period") != period))
    for change in ({"home_score": 24}, {"home_id": 56}, {"game_id": 401874413}):
        with pytest.raises(ContractError, match="401874412"):
            check({**row, **change})
    for bad in ((row, row), (dict(row, status="STATUS_IN_PROGRESS"),)):
        with pytest.raises(ContractError, match="unique completed"):
            check(*bad)
    with pytest.raises(ContractError, match="digest"):
        schedule_parity(bowl, b"", "")
    with pytest.raises(ContractError, match="requires --verify-repair"):
        candidate(FIXTURE.parent, repair_schedule=("schedule.parquet", ""))
