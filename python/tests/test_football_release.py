"""December 27 public Parquet projections. See docs/nfl-usage-monitor.md."""

import gzip
import json
from pathlib import Path

import polars as pl
import pytest
from urllib3.exceptions import ProtocolError

from tools import football_release
from tools.football_release import PASSING, pair_state, passing_report

FIXTURE = Path(__file__).parent / "fixtures" / "football_release.json.gz"


def capture():
    return json.loads(gzip.decompress(FIXTURE.read_bytes()))


def test_both_2013_passing_layouts_have_to_be_repaired_without_losing_rows():
    rows = capture()["passing"]
    report = passing_report(rows)
    assert report["rows"] == 625 and report["games"] == 268
    assert report["unnamed_lines"] == 23 and not report["passed"]
    # Independently reconstruct the expected projection from the original
    # public rows using the NFL rating formula and producer display rule.
    for row in rows:
        if row[PASSING[0]] is None:
            for key, index in zip(PASSING, (1, 2, 4, 5, 7), strict=True):
                row[key] = row[f"stat_{index}"]
        completions, attempts = map(int, row[PASSING[0]].split("/"))
        yards, touchdowns, picks = (int(row[k]) for k in PASSING[1:4])
        terms = ((completions / attempts - .3) * 5, (yards / attempts - 3) / 4,
                 touchdowns / attempts * 20, 2.375 - picks / attempts * 25)
        rating = sum(min(2.375, max(0, term)) for term in terms) / 6 * 100
        if abs(rating - float(row["QBRating"])) >= .11:
            row["QBRating"] = None
    corrected = passing_report(rows[::-1])
    assert corrected["passed"] and corrected["empty_ratings"] == 586
    rows[0]["passingYards"] = rows[1]["passingYards"]
    assert not passing_report(rows)["passed"]


@pytest.mark.parametrize("league", ["nfl", "cfb"])
def test_historical_pair_classifies_missing_release_and_serving_mismatch(league):
    pair = capture()[league]
    game = pair[0]["game_id"]
    teams = {r["pos_team_id"] for r in pair}
    assert pair_state(game, teams, [], []) == "repair-release"
    assert pair_state(game, teams, [], pair) == "check-release-version"
    assert pair_state(game, teams, pair, pair[:1]) == "check-serving-pair"
    assert pair_state(game, teams, pair[:1], []) == "inspect-release-pair"
    assert pair_state(game, teams, pair, pair[::-1]) == "matched"
    stale = [dict(pair[0], EPA_overall_offense=pair[1]["EPA_overall_offense"]), pair[1]]
    assert pair_state(game, teams, pair, stale) == "check-serving-values"


def test_truncated_download_does_not_skip_later_checks(monkeypatch, capsys):
    def check(tag, filename, run):
        if tag == "espn_nfl_player_box":
            raise ProtocolError("private transport details")
        return {"passed": True}

    monkeypatch.setattr(football_release, "check", check)
    assert football_release.main() == 2
    reports = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert reports[0] == {"tag": "espn_nfl_player_box", "passed": False, "unavailable": "ProtocolError"}
    assert [row["tag"] for row in reports[1:]] == ["espn_cfb_adv_team", "espn_nfl_adv_team"]


def schedules():
    return json.loads(gzip.decompress(FIXTURE.with_name("football_schedule.json.gz").read_bytes()))


def test_nfl_passing_coverage_includes_both_sides_and_keeps_the_pro_bowl_separate(monkeypatch):
    schedule = schedules()["nfl2013sched"]
    monkeypatch.setattr(football_release, "season_rows", lambda *args: schedule)
    rows = capture()["passing"]
    archive = pl.DataFrame(rows).with_columns(pl.lit("passing").alias("category"))
    page = {"data": archive.to_dicts(), "count": len(rows), "next": None}
    monkeypatch.setattr(football_release, "api", lambda path: page if "nfl/espn_player_box?" in path else None)
    report = football_release.passing_archive(archive)
    assert report["served"] == passing_report(rows)
    page["next"] = "truncated"
    with pytest.raises(football_release.ContractError, match="incomplete served"):
        football_release.passing_archive(archive)
    assert report["schedule"] == {"finals": 267, "missing_sides": [],
                                  "extra_sides": [(340126035, 3, 35), (340126035, 3, 36)], "passed": True}
    assert not report["passed"]
    game = schedule[0]
    truncated = [row for row in rows if row["game_id"] != game["game_id"] or row["team_id"] != game["away_id"]]
    coverage = football_release.passing_coverage(truncated, schedule)
    assert not coverage["passed"]
    assert coverage["missing_sides"] == [(game["game_id"], game["season_type_id"], game["away_id"])]
    schedule.pop()
    with pytest.raises(football_release.ContractError, match="schedule changed"):
        football_release.finals("nfl", 2013)


def test_invalid_passing_identity_is_not_sorted_or_printed(monkeypatch, capsys):
    schedule = schedules()["nfl2013sched"]
    rows = capture()["passing"]
    original = rows[0]
    for key in ("game_id", "season_type", "team_id"):
        for invalid in ("unexpected payload", None, True, 0, -1):
            rows[0] = {**original, key: invalid}
            with pytest.raises(football_release.ContractError, match="^invalid passing identity$"):
                football_release.passing_coverage(rows, schedule)

    rows[0] = {**original, "game_id": "unexpected payload"}

    def check(tag, filename, run):
        return football_release.passing_coverage(rows, schedule)

    monkeypatch.setattr(football_release, "check", check)
    assert football_release.main() == 2
    output = capsys.readouterr().out
    assert "unexpected payload" not in output
    assert all(json.loads(line)["unavailable"] == "ContractError" for line in output.splitlines())


@pytest.mark.parametrize(("league", "count"), [("cfb", 792), ("nfl", 267)])
def test_full_history_includes_disagreements_beyond_the_original_control_pair(monkeypatch, league, count):
    rows = schedules()
    schedule = rows[league + "sched"]

    def read(path):
        table = "espn_schedule" if league == "nfl" else "schedule"
        data = rows[league + "served"] if path.startswith(league + "/adv_team?") else schedule
        assert data is not schedule or path.startswith(f"{league}/{table}?season=2007&")
        return {"data": data, "count": len(data), "next": None}

    monkeypatch.setattr(football_release, "api", read)
    report = football_release.history_report(league, pl.DataFrame(rows[league + "released"]))
    assert not report["passed"] and report["finals"] == count
    assert set(report["games"].values()) == {"matched", "repair-release"}
    if league == "nfl":
        assert report["failures"]["check-serving-values"] == [270909013]
        assert report["conflicts"] == [{"game": 270909013, "team": 13, "field": "EPA_rushing_overall",
                                        "released": -2.483504340283689, "served": -0.9730574989208254,
                                        "sign_flip": False}]
    schedule.pop()
    with pytest.raises(football_release.ContractError, match="schedule changed"):
        football_release.finals(league, 2007)


def test_original_espn_labels_restore_all_unnamed_lines():
    controls = json.loads(gzip.decompress(FIXTURE.with_name("nfl_archive_controls.json.gz").read_bytes()))
    missing = {(r["game_id"], r["team_id"], r["athlete_id"]): r for r in capture()["passing"] if r[PASSING[0]] is None}
    for line in controls["passing"]:
        row = missing.pop((line["game_id"], line["team_id"], line["athlete_id"]))
        assert len(line["keys"]) == 8 and line["keys"][-2:] == ["adjQBR", "QBRating"]
        assert line["labels"] == ["C/ATT", "YDS", "AVG", "TD", "INT", "SACKS", "RTG"]
        assert line["stats"] == [row[f"stat_{i}"] for i in range(1, 8)]
    assert not missing


def test_2007_play_credits_reproduce_both_versions_of_all_38_conflicts():
    controls = json.loads(gzip.decompress(FIXTURE.with_name("nfl_archive_controls.json.gz").read_bytes()))
    conflicts = controls["epa"]
    assert len(conflicts) == 38 and len({r[0] for r in conflicts}) == 36
    assert sum(r[3] * r[4] < 0 for r in conflicts) == 6
    flags = [any(p[1] != p[2] for p in row[5]) for row in conflicts]
    values = [any(not football_release.same(p[3], p[4]) for p in row[5]) for row in conflicts]
    assert sum(flags) == 36 and sum(values) == 3
    assert all(a or b for a, b in zip(flags, values, strict=True))
    for game, team, field, released, served, plays in conflicts:
        assert len({r[0] for r in plays}) == len(plays)
        assert football_release.same(released, sum(r[3] for r in plays if r[1])), (game, team, field)
        assert football_release.same(served, sum(r[4] for r in plays if r[2])), (game, team, field)
        assert not football_release.same(released, served)
    assert len(controls["unpriced"]) == 28
    assert all(r["game_id"] == 270906011 and r["EPA"] is None for r in controls["unpriced"])

def test_2013_archive_projection_only_keeps_supported_ratings():
    from tools.nfl_archive_replay import passing_projection
    from tools.nfl_usage import ContractError

    lines = capture()["passing"]
    projection = passing_projection(lines)
    assert projection.height == 625 and projection["QBRating"].null_count() == 586
    assert passing_report(projection.to_dicts())["passed"]
    with pytest.raises(ContractError):
        passing_projection(lines[1:])


def test_2007_archive_credits_match_both_teams_without_filling_unpriced_game():
    from tools.nfl_archive_replay import team_projection
    from tools.nfl_usage import ContractError

    plays = pl.read_parquet(FIXTURE.with_name("nfl_2007_credit.parquet"))
    boxes = pl.DataFrame(schedules()["nflreleased"]).filter(pl.col("game_id").is_in([270909013, 270916010]))
    projection = team_projection(plays, boxes)
    assert projection.height == 4 and 270906011 not in projection["game_id"]
    with pytest.raises(ContractError, match="credits"):
        team_projection(plays.filter(~pl.col("scrimmage_play")), boxes)
    with pytest.raises(ContractError, match="duplicate"):
        team_projection(pl.concat([plays, plays.head(1)]), boxes)


def test_independent_2013_passing_totals_and_2007_opener():
    from tools.nfl_archive_replay import model_ledger, opener_crosswalk, passing_projection, verify_weekly
    from tools.nfl_usage import ContractError

    passing = passing_projection(capture()["passing"])
    games = pl.read_parquet(FIXTURE.with_name("nfl_2013_game_ids.parquet"))
    weekly = pl.read_parquet(FIXTURE.with_name("nfl_2013_passing.parquet"))
    verify_weekly(passing, games, weekly.reverse())
    with pytest.raises(ContractError, match="weekly"):
        verify_weekly(passing, games, weekly.slice(1))
    with pytest.raises(ContractError, match="weekly"):
        verify_weekly(passing, games, weekly.with_columns(pl.col("player_id").reverse()))
    # ESPN's exhibition box is the independent source for all six lines.
    controls = json.loads(gzip.decompress(FIXTURE.with_name("nfl_archive_controls.json.gz").read_bytes()))
    expected = {(row["team_id"], row["athlete_id"], *(row["stats"][i] for i in (0, 1, 3, 4, 6)))
                for row in controls["passing"] if row["game_id"] == 340126035}
    exhibition = passing.filter(pl.col("game_id") == 340126035)
    assert len(expected) == 6
    assert set(exhibition.select("team_id", "athlete_id", *PASSING).rows()) == expected

    espn = pl.read_parquet(FIXTURE.with_name("nfl_2007_credit.parquet"))
    independent = pl.read_parquet(FIXTURE.with_name("nfl_2007_opener.parquet"))
    mapped = opener_crosswalk(espn, independent)
    assert mapped["espn_id"].null_count() == 150
    assert mapped.filter(pl.col("espn_id") == 2709060110638)["play_id"].item() == 3525
    damaged = independent.with_columns(
        pl.when(pl.col("play_id") != 3947).then(pl.col("play_id")).alias("play_id")
    )
    with pytest.raises(ContractError, match="incomplete independent opener"):
        opener_crosswalk(espn, damaged)
    for invalid in (float("nan"), -1, 3947.5):
        with pytest.raises(ContractError, match="incomplete independent opener"):
            opener_crosswalk(espn, damaged.with_columns(pl.col("play_id").fill_null(invalid)))
    # The fumble return and the pick-six were defensive scores. The
    # scoreboard and final totals alone cannot validate the credited team.
    for play, field, bad in [(950, "td_team", "IND"), (3925, "td_team", "NO"),
                             (458, "field_goal_result", "made"), (3947, "extra_point_result", None)]:
        changed = independent.with_columns(pl.when(pl.col("play_id") == play).then(pl.lit(bad))
                                          .otherwise(pl.col(field)).alias(field))
        with pytest.raises(ContractError, match=f"opener scoring.*{play}"):
            opener_crosswalk(espn, changed)
    missing_pat = independent.with_columns(pl.when(pl.col("play_id") == 658).then(6)
                                           .otherwise(pl.col("total_home_score")).alias("total_home_score"))
    with pytest.raises(ContractError, match="opener scoring"):
        opener_crosswalk(espn, missing_pat)
    with pytest.raises(ContractError, match="incomplete"):
        opener_crosswalk(espn, independent.slice(1))
    # Substituting the kickoff for the opening pass still produces
    # 28 distinct, ordered matches and preserves the disputed touchdown.
    substituted = espn.with_columns(pl.when(pl.col("id") == 2709060110057)
                                    .then(2709060110035).otherwise(pl.col("id")).alias("id"))
    with pytest.raises(ContractError, match="opener play order"):
        opener_crosswalk(substituted, independent)
    unpadded = espn.with_columns(pl.when(pl.col("id") == 2709060110057)
                                .then(27090601157).otherwise(pl.col("id")).alias("id"))
    with pytest.raises(ContractError, match="ESPN opener identity"):
        opener_crosswalk(unpadded, independent)
    with pytest.raises(ContractError, match="opener kickoff"):
        opener_crosswalk(espn, pl.concat([independent[:2].reverse(), independent[2:]]))
    model = pl.read_parquet(FIXTURE.with_name("nfl_2007_model.parquet"))
    credits = model_ledger(mapped, model)
    for play, field, value in [(3370, "timeout", 0), (1413, "epa", None)]:
        changed = mapped.with_columns(pl.when(pl.col("play_id") == play).then(value).otherwise(pl.col(field)).alias(field))
        with pytest.raises(ContractError, match="opener timeout"):
            model_ledger(changed, model)
    for name in ("qtr", "total_home_score", "total_away_score"):
        changed = mapped.with_columns(pl.when(pl.col("play_id") != 3430).then(pl.col(name)).alias(name))
        with pytest.raises(ContractError, match="timeout position or scoreboard"):
            model_ledger(changed, model)
    # Retained sequence, timeout IDs and team totals all remain identical.
    index = mapped["play_id"].index_of(1413)
    assert index is not None
    misplaced = pl.concat([mapped[:index], mapped.slice(index, 2).reverse(), mapped[index + 2:]])
    with pytest.raises(ContractError, match="timeout position or scoreboard"):
        model_ledger(misplaced, model)
    assert credits.select("posteam", "priced_rows").rows() == [("IND", 79), ("NO", 90)]
    assert credits["model_epa_sum"].to_list() == pytest.approx([5.084179206052795, -26.20208632288268])
    assert credits["opposite_signs"].to_list() == [3, 4]
    assert credits["opposite_sign_play_ids"].to_list() == [[616, 1323, 1772], [278, 674, 3347, 3636]]
    assert credits["largest_gap_play_id"].to_list() == [950, 3370]
    assert credits["largest_abs_gap"].to_list() == pytest.approx([1.358826611904692, 1.1856361073265251])
    with pytest.raises(ContractError, match="classifications"):
        model_ledger(mapped, model.with_columns(pl.col("play_type").reverse()))
    assert credits["nflverse_epa_sum"].diff().drop_nulls().item() == pytest.approx(-28.582744169943606)
    for field in ("total_home_epa", "total_away_pass_epa", "total_home_rush_epa"):
        with pytest.raises(ContractError, match="running"):
            model_ledger(mapped, model.with_columns(pl.col(field).shift(1)))
        with pytest.raises(ContractError, match="running"):
            model_ledger(mapped.with_columns(pl.col(field).shift(1)), model)
    with pytest.raises(ContractError, match="sequence"):
        model_ledger(mapped, model.slice(1))
    with pytest.raises(ContractError, match="pricing"):
        model_ledger(mapped, model.with_columns(pl.col("epa").fill_null(0)))


def test_exhibition_reconciles_both_ends_of_each_completion():
    from tools.nfl_archive_replay import passing_projection
    from tools.nfl_exhibition import replay, replay_details, replay_with_spots, unnamed_attempts
    from tools.nfl_usage import ContractError

    plays = pl.read_parquet(FIXTURE.with_name("nfl_2013_exhibition.parquet"))
    summary = json.loads(gzip.decompress(FIXTURE.with_name("nfl_2013_exhibition.json.gz").read_bytes()))
    passing = passing_projection(capture()["passing"])
    rows, spots, targets = replay_details(plays.reverse(), summary, passing)
    assert replay_with_spots(plays, summary, passing)[1].equals(spots)
    attempts = unnamed_attempts(plays.reverse())
    assert attempts.height == attempts["play_id"].n_unique() == 16
    assert attempts.filter(pl.col("needs_target_review")).height == 16
    brees = attempts.filter(pl.col("play_id") == 3401260350049)
    assert brees.select("drive_team", "yards_to_goal").row(0) == ("RIC", 15)
    assert attempts.filter(pl.col("needs_target_review"))["interception"].sum() == 6
    assert attempts["order"].is_sorted() and attempts["interception"].sum() == 6
    assert attempts.filter(pl.col("play_id") == 3401260350049)["passer"].item() == "D.Brees"
    # The gamebook search needs passer-specific attempt numbers, and the
    # next recorded play need not be the next ID or even the same drive.
    assert brees.select("passer_attempt", "previous_play_id", "following_play_id", "next_same_drive").row(0) == (
        15, 3401260350048, 3401260350052, False)
    assert attempts.filter(pl.col("passer") == "A.Smith")["passer_attempt"].to_list() == [3, 9, 13, 18, 20]
    assert attempts.select("passer", "passer_attempt").n_unique() == 16
    assert targets.height == 20
    assert targets["catches"].sum() == 46
    assert targets["named_incompletions"].sum() == 26
    assert targets.group_by("drive_team_id").agg(
        pl.col("team_unnamed_attempts", "team_attempts_without_box_target").first(),
        pl.col("targets_without_named_play").sum(),
    ).sort("drive_team_id").rows() == [(35, 6, 4, 2), (36, 10, 2, 8)]
    assert targets["targets_without_named_play"].sum() == 10
    assert targets.filter(pl.col("athlete_id") == 15705)["targets_without_named_play"].item() == 2
    assert replay(plays, summary, passing).equals(rows)
    assert spots.select("play_id", "next_id", "spot_gain", "archive_yards", "recap_yards").rows() == [
        (3401260350046, 3401260350047, 8, 8, None),
        (3401260350191, 3401260350193, 24, -8, 24),
        (3401260350194, 3401260350195, 14, 14, 12),
    ]
    # A stale line cannot be silently overwritten by a second copy of the passer.
    duplicate = passing.filter(pl.col("game_id") == 340126035).head(1)
    with pytest.raises(ContractError, match="duplicate exhibition passing line"):
        replay(plays, summary, pl.concat([duplicate, passing]))
    assert rows.height == 6
    smith = rows.filter(pl.col("athlete_id") == 8416).row(0, named=True)
    assert smith == {"game_id": 340126035, "athlete_id": 8416, "box_team_id": 35, "drive_team_id": 36,
                     "completions": 9, "attempts": 22, "touchdowns": 1, "interceptions": 1,
                     "play_yards_before_spot_review": 84, "yards": 116}
    assert rows.filter(pl.col("play_yards_before_spot_review") != pl.col("yards")).height == 1
    assert rows.filter(pl.col("athlete_id") == 2580)["attempts"].item() == 19
    receivers = summary["boxscore"]["players"][0]["statistics"][1]["athletes"]
    # A one-target transfer still satisfies both receivers' named-play floors.
    receivers[0]["stats"][-1], receivers[-1]["stats"][-1] = "11", "5"
    with pytest.raises(ContractError, match="exhibition targets differ"):
        replay(plays, summary, passing)
    # Gordon has six catches and four named incompletions. Moving
    # three targets to Fitzgerald preserves the team total.
    receivers[0]["stats"][-1], receivers[-1]["stats"][-1] = "9", "7"
    with pytest.raises(ContractError, match="exhibition targets"):
        replay(plays, summary, passing)
    # With the ten named targets restored, the team cannot instead
    # assign more targets than passing attempts.
    receivers[0]["stats"][-1] = "12"
    with pytest.raises(ContractError, match="exhibition targets"):
        replay(plays, summary, passing)
    receivers[-1]["stats"][-1] = None
    with pytest.raises(ContractError, match="exhibition targets"):
        replay(plays, summary, passing)
    receivers[-1]["stats"][-1] = "4"
    with pytest.raises(ContractError, match="source"):
        replay(plays.slice(1), summary, passing)
    # Replacing AVG with TD leaves the last TD value intact in a naive dict.
    for stat in summary["boxscore"]["players"][0]["statistics"]:
        labels = stat["labels"]
        average = labels.index("AVG")
        labels[average] = "TD"
        with pytest.raises(ContractError, match="duplicate exhibition stat label"):
            replay(plays, summary, passing)
        labels[average] = "AVG"
        # Keep the total unchanged but copy the wrong player's rate.
        stats = stat["athletes"][0]["stats"]
        saved = stats[average]
        stats[average] = stat["athletes"][1]["stats"][average]
        with pytest.raises(ContractError, match="exhibition average"):
            replay(plays, summary, passing)
        stats[average] = saved
    summary["boxscore"]["players"][0]["statistics"][1]["athletes"][0]["stats"][4] = "16"
    with pytest.raises(ContractError, match="receiving"):
        replay(plays, summary, passing)
    summary["boxscore"]["players"][0]["statistics"][1]["athletes"].pop()
    with pytest.raises(ContractError, match="roster"):
        replay(plays, summary, passing)
