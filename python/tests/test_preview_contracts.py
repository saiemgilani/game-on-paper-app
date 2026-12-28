"""Regression checks using Game on Paper's captured play and season rows."""

import gzip
import json
from pathlib import Path

import pytest

from tools import cfb_coverage
from tools.cfb_coverage import ranking, stories
from tools.nfl_usage import ContractError, Row
from tools.preview_parity import compare

HERE = Path(__file__).parent
ASTRO = HERE.parents[1] / "astro" / "test" / "fixtures"


def capture(name):
    return json.loads((ASTRO / f"{name}.json").read_bytes())


@pytest.mark.parametrize("file,field,key", [
    ("nfl-adjusted-breakdowns", "rows", "team_id"),
    ("nfl-special-teams-phase", "rows", "team_id"),
    ("cfb-player-war", "data", "player_id"),
])
def test_preview_season_contract(file, field, key):
    rows = [r for r in capture(file)[field] if r["season"] == 2025]
    page = {"data": rows[::-1], "next": None, "count": len(rows)}
    assert compare(rows, page, key, 2025)["passed"]
    changed = [{**rows[0], key: str(rows[0][key])}, *rows[1:]]
    assert compare(rows, {**page, "data": changed}, key, 2025)["passed"]
    metric = next(k for k, v in rows[0].items() if type(v) is float)
    changed[0][metric] = str(rows[0][metric])
    assert compare(rows, {**page, "data": changed}, key, 2025)["changes"] == {metric: 1}
    for bad in ({"count": 0}, {"next": "page"}, {"data": rows + rows, "count": 2 * len(rows)}):
        with pytest.raises(ContractError):
            compare(rows, {**page, **bad}, key, 2025)


def test_historical_controls_need_an_explicit_marker_and_the_schedule_final():
    story = capture("game-story-cfb-partial-302450005")["summary"]
    # Retain the app's partial-game fixture among the full captured 2010 controls.
    replay = json.loads(gzip.decompress((HERE / "fixtures" / "cfb_rebuild.json.gz").read_bytes()))
    ids = {302450005, 302540202, 302680062, 302750235, 302890021, 303240005, 303242572}
    finals = [row for row in replay["schedule"] if row["game_id"] in ids]
    summaries = [story if row["game_id"] == story["game_id"] else row
                 for row in replay["summary"] if row["game_id"] in ids]

    def read(path):
        return finals if path.startswith("schedule?") else summaries

    assert stories(2010, read)["passed"]

    def incomplete(path):
        if path.startswith("pbp?"):
            assert "game_id=302450005" in path
            return []
        return finals if path.startswith("schedule?") else [row for row in summaries if row is not story]

    missing = stories(2010, incomplete)
    assert not missing["passed"] and missing["missing_control_stories"] == [302450005]
    score = story["away_score"]
    story["away_score"] = 31
    assert stories(2010, read)["score_conflicts"] == [302450005]
    story["away_score"] = score
    del story["pbp_partial"]
    result = stories(2010, read)
    assert not result["passed"] and result["partial"] is None


def test_live_rank_is_independent_of_page_order_and_rejects_missing_values():
    plays: list[Row] = json.loads((HERE / "fixtures" / "cfb_extreme_plays.json").read_bytes())
    for row in plays:
        row["season"] = 2026
    target = next(r for r in plays if int(r["id"]) == 401874295199)

    def read(path):
        if "&id=" in path:
            return [target]
        metric = "wpa" if "&wpa__" in path else "EPA"
        if "__isnull" in path:
            return [r for r in plays if r[metric] is None]
        return [r for r in plays if r[metric] is not None and r[metric] < target[metric]]

    result = ranking(2026, 401874295, 401874295199, read)
    assert result["passed"] and result["wpa"]["rank_among_scored"] == 37
    assert result["EPA"]["rank_among_scored"] == 7
    reversed_rows = ranking(2026, 401874295, 401874295199, lambda path: read(path)[::-1])
    for metric in ("wpa", "EPA"):
        lowest = min(plays, key=lambda row: (row[metric], row["id"]))
        assert result[metric]["lowest_play"] == int(lowest["id"])
        assert result[metric]["lowest_game"] == lowest["game_id"]
        assert result[metric]["lowest_value"] == lowest[metric]
        assert result[metric]["lower_sha256"] == reversed_rows[metric]["lower_sha256"]

    # A consistent omission in the second query is detectable if the
    # first query returned the same play below both thresholds.
    original = target
    target = next(r for r in plays if int(r["id"]) == 401856634101889101)
    both = next(r for r in read("&wpa__lt") if r["EPA"] < target["EPA"])

    def omit(path):
        data = read(path)
        return [r for r in data if r != both] if "EPA__lt" in path else data

    with pytest.raises(ContractError, match="omitted a known play"):
        ranking(2026, 401856634, 401856634101889101, omit)
    target = original

    def rekey(path):
        rows = read(path)
        if "EPA__lt" in path:
            return [dict(rows[0], id=read("&wpa__lt")[0]["id"]), *rows[1:]]
        return rows

    with pytest.raises(ContractError, match="queries disagree"):
        ranking(2026, 401874295, 401874295199, rekey)
    # A lower-ranked comparison can corrupt the rank even with a valid target.
    lower = next(r for r in plays if r["wpa"] is not None and r["wpa"] < target["wpa"])
    before = lower["wp_before"]
    for invalid in (None, 1.5, before / 2):
        lower["wp_before"] = invalid
        with pytest.raises(ContractError, match="invalid WPA comparison delta"):
            ranking(2026, 401874295, 401874295199, read)
    lower["wp_before"] = before
    # The delta is unchanged, but switching the starting offense reverses its meaning.
    offense = lower["start.pos_team.id"]
    lower["start.pos_team.id"] = lower["awayTeamId"] if offense == lower["homeTeamId"] else lower["homeTeamId"]
    with pytest.raises(ContractError, match="invalid WPA comparison delta"):
        ranking(2026, 401874295, 401874295199, read)
    lower["start.pos_team.id"] = offense
    after = lower["home_wp_after"]
    lower["home_wp_after"] = lower["home_wp_before"]
    with pytest.raises(ContractError, match="invalid WPA comparison delta"):
        ranking(2026, 401874295, 401874295199, read)
    lower["home_wp_after"] = after
    next(r for r in plays if r is not target)["wpa"] = None
    incomplete = ranking(2026, 401874295, 401874295199, read)
    assert not incomplete["passed"]
    assert incomplete["wpa"]["rank_among_scored"] == 37
    assert incomplete["wpa"]["worst_rank_if_missing_lower"] == 38
    assert incomplete["wpa"]["missing_plays"] == [
        {"game": 401856634, "play": 401856634101889101, "missing_fields": ["wpa"]},
    ]
    assert incomplete["EPA"]["worst_rank_if_missing_lower"] == 7

    def backfill(path):
        result = read(path)
        if "wpa__lt" in path:
            next(r for r in plays if r["wpa"] is None)["wpa"] = -0.9
        return result

    with pytest.raises(ContractError, match="missing plays changed"):
        ranking(2026, 401874295, 401874295199, backfill)


def captured_inventory(path):
    rows = json.loads((HERE / "fixtures" / "cfb_control_seasons.json").read_bytes())
    lower = int(path.split("__gte=")[1].split("&")[0])
    upper = int(path.split("__lte=")[1].split("&")[0])
    return [row for row in rows if lower <= row["game_id"] <= upper]


@pytest.mark.parametrize("changed", [None, "game_story_summary?", "schedule?season=", "schedule?game_id__gte="])
def test_story_scan_rechecks_each_page_once_under_stable_metadata(monkeypatch, changed):
    replay = json.loads(gzip.decompress((HERE / "fixtures" / "cfb_rebuild.json.gz").read_bytes()))
    ids = cfb_coverage.STORY_CONTROLS[2010]
    reads: dict[str, int] = {}

    def read(path):
        reads[path] = reads.get(path, 0) + 1
        if path.startswith("schedule?game_id__gte="):
            page = captured_inventory(path)
        else:
            table = "schedule" if path.startswith("schedule?season=") else "summary"
            page = [row for row in replay[table] if row["game_id"] in ids]
        if reads[path] == 1:
            return page
        return page[1:] if changed and path.startswith(changed) else page[::-1]

    monkeypatch.setattr(cfb_coverage, "SEASONS", [2010])
    monkeypatch.setattr(cfb_coverage, "GAMES", [])
    monkeypatch.setattr(cfb_coverage, "ranking", lambda *_: {"passed": True})
    monkeypatch.setattr(cfb_coverage, "revisions", lambda: {})
    monkeypatch.setattr(cfb_coverage, "rows", read)
    if changed:
        with pytest.raises(ContractError, match="serving data changed"):
            cfb_coverage.probe()
    else:
        assert all(r["passed"] for r in cfb_coverage.probe())
        assert len(reads) == 6 and set(reads.values()) == {2}


def test_full_inspection_cannot_certify_a_slow_second_pass(monkeypatch, capsys):
    # Advance only the repeat read of the captured rank sample past the deadline.
    plays = json.loads((HERE / "fixtures" / "cfb_extreme_plays.json").read_bytes())
    reads = 0

    def read(path):
        nonlocal reads
        if not path.startswith("pbp?"):
            return captured_inventory(path)
        reads += 1
        return plays

    monkeypatch.setattr(cfb_coverage, "monotonic", lambda: cfb_coverage.FULL_AUDIT_SECONDS if reads == 2 else 0)
    monkeypatch.setattr(cfb_coverage, "revisions", lambda: {})
    monkeypatch.setattr(cfb_coverage, "rows", read)
    monkeypatch.setattr(cfb_coverage, "ranking", lambda *args: {"passed": bool(args[-1]("pbp?season=2026"))})
    monkeypatch.setattr(cfb_coverage, "SEASONS", ())
    monkeypatch.setattr(cfb_coverage, "GAMES", ())
    assert cfb_coverage.main(inspect_fbs=True) == 1
    assert reads == 2
    assert json.loads(capsys.readouterr().out) == {
        "error": "incomplete FBS inspection: time budget exhausted", "passed": False,
    }


def test_moving_cut_discards_the_entire_report(monkeypatch, capsys):
    monkeypatch.setattr(cfb_coverage, "rows", captured_inventory)
    first = {"cfb.pbp": "2026-12-22T15:02:21.130598+00:00"}
    versions = iter([first, {**first, "cfb.pbp": "2026-12-22T15:03:29.175923+00:00"}])
    monkeypatch.setattr(cfb_coverage, "revisions", lambda: next(versions))
    monkeypatch.setattr(cfb_coverage, "ranking", lambda *_: {"passed": True, "play": 401874295199})
    monkeypatch.setattr(cfb_coverage, "stories", lambda *_, **__: {"passed": True})
    monkeypatch.setattr(cfb_coverage, "live_control", lambda *_: {"passed": True})
    assert cfb_coverage.main() == 1
    assert json.loads(capsys.readouterr().out) == {
        "error": "feed changed during coverage check", "passed": False,
    }


def test_same_timestamp_different_cut_cannot_be_certified(monkeypatch, capsys):
    plays = json.loads((HERE / "fixtures" / "cfb_extreme_plays.json").read_bytes())
    monkeypatch.setattr(cfb_coverage, "revisions", lambda: {"cfb.pbp": "2026-12-22T15:02:21.130598+00:00"})
    monkeypatch.setattr(cfb_coverage, "rows", lambda path: plays if path.startswith("pbp?") else captured_inventory(path))
    monkeypatch.setattr(cfb_coverage, "ranking", lambda *args: {"passed": bool(args[-1]("pbp?season=2026"))})
    monkeypatch.setattr(cfb_coverage, "stories", lambda *_, **__: {"passed": True, "controls": list(cfb_coverage.CONTROLS)})
    monkeypatch.setattr(cfb_coverage, "live_control", lambda *_: {"passed": True})
    monkeypatch.delenv("CFB_COVERAGE_SHA256", raising=False)
    assert cfb_coverage.main() == 1
    first = json.loads(capsys.readouterr().out.splitlines()[0])
    assert not first["snapshot_matched"]
    monkeypatch.setenv("CFB_COVERAGE_SHA256", first["cut_sha256"])
    plays.reverse()
    assert cfb_coverage.main() == 0
    capsys.readouterr()
    plays[0]["EPA"] = None
    assert cfb_coverage.main() == 1
    assert json.loads(capsys.readouterr().out) == {
        "error": "content differs from frozen coverage cut", "passed": False,
    }

    # A mid-run change can leave /meta untouched. A repeated target or
    # comparison query must still reject the mixed cut without a digest.
    monkeypatch.delenv("CFB_COVERAGE_SHA256")
    pages = iter([plays, plays[1:]])
    monkeypatch.setattr(cfb_coverage, "rows", lambda path: next(pages) if path.startswith("pbp?") else captured_inventory(path))
    assert cfb_coverage.main() == 1
    assert json.loads(capsys.readouterr().out) == {
        "error": "serving data changed during coverage check", "passed": False,
    }
