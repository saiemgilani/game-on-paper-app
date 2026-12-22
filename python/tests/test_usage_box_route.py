"""The processed box score of a final game carries the usage / situational /
special-teams sections the game page renders (UsageBoxScore, SituationalSplits),
for both leagues.

Drives the real processors through ``/<league>/<id>/process`` offline, from
fixtures sportsdataverse-py's own tests use, vendored gzipped under
``tests/fixtures``:

- nfl: the ESPN summary and the core play items for 401872922 (JAX at CLE,
  2026, final). Play items become the per-play participants, so the tackle and
  position-group sections are populated too.
- cfb: the ESPN summary for 400869270 (OKST at CMU, 2016, final). No
  participants, so those sections are legitimately empty; the ball-carrier,
  team, drive-scripting and special-teams sections still come from the plays.

A supplied ``summary=`` is each processor's documented no-network path.
"""

import base64
import gzip
import importlib
import json
import math
from pathlib import Path

import pytest
from sportsdataverse.cfb import CFBPlayProcess
from sportsdataverse.football.play_participants import (
    athlete_lookup_from_summary,
    play_participants_from_items,
)
from sportsdataverse.football.usage_box import SECTIONS
from sportsdataverse.nfl import NFLPlayProcess

FIX = Path(__file__).parent / "fixtures"
GAMES = {"nfl": 401872922, "cfb": 400869270}
# sections that need ESPN's per-play participants (only the NFL fixture carries them)
PARTICIPANT_SECTIONS = ("position_group_usage", "tackles", "position_group_tackles")


def _load(name):
    with gzip.open(FIX / name, "rt", encoding="utf-8") as fh:
        return json.load(fh)


class _OfflineNFL(NFLPlayProcess):
    """NFLPlayProcess fed from the committed fixtures instead of ESPN."""

    def __init__(self, gameId=GAMES["nfl"], **kwargs):
        self._summary = _load(f"nfl_summary_{gameId}.json.gz")
        items = _load(f"nfl_plays_{gameId}.json.gz")["items"]
        parts = play_participants_from_items(items, gameId, athlete_lookup=athlete_lookup_from_summary(self._summary))
        super().__init__(gameId=gameId, participants=parts, **kwargs)

    def espn_nfl_pbp(self, summary=None, **kwargs):
        return super().espn_nfl_pbp(summary=self._summary, **kwargs)


class _OfflineCFB(CFBPlayProcess):
    """CFBPlayProcess fed from the committed summary; never fetches participants."""

    def __init__(self, gameId=GAMES["cfb"], **kwargs):
        self._summary = _load(f"cfb_summary_{gameId}.json.gz")
        super().__init__(gameId=gameId, **kwargs)

    def espn_cfb_pbp(self, summary=None, **kwargs):
        self.join_participants = False  # the route sets True; offline must not reach ESPN
        return super().espn_cfb_pbp(summary=self._summary, **kwargs)


PROCESSORS = {
    "nfl": (_OfflineNFL, "espn_nfl_pbp"),
    "cfb": (_OfflineCFB, "espn_cfb_pbp"),
}


def _auth(tok="secret"):
    return {"Authorization": "Bearer " + base64.b64encode(tok.encode()).decode()}


@pytest.fixture(scope="module", params=sorted(GAMES))
def league(request):
    return request.param


def process_capture(league, push):
    """Run a captured response with scoped overrides, including in session fixtures."""
    with pytest.MonkeyPatch.context() as patch:
        patch.setenv("PYTHON_HTTP_TOKEN", "secret")
        import app as app_mod

        importlib.reload(app_mod)
        patch.setitem(app_mod._PROCESSORS, league, PROCESSORS[league])
        patch.setattr(app_mod.TEL, "push", push)
        patch.setattr(app_mod, "_emit_dq", lambda *a, **k: None)
        r = app_mod.app.test_client().get(f"/{league}/{GAMES[league]}/process", headers=_auth())
        assert r.status_code == 200, r.get_data(as_text=True)[:300]
        return r.get_json()


@pytest.fixture(scope="module")
def body(league):
    return process_capture(league, lambda kind, row: _ROWS.setdefault(league, []).append((kind, row)))


_ROWS = {}  # league -> the (table, row) telemetry pushes of its one /process


def test_the_request_row_carries_the_football_stages(body, league):
    row = [row for kind, row in _ROWS[league] if kind == "request_log"][-1]
    assert {"espn_fetch", "pipeline", "serialize"} <= set(json.loads(row["stage_ms"]))


def test_final_game_is_final(body):
    assert body["header"]["competitions"][0]["status"]["type"]["completed"] is True


def test_box_score_carries_every_usage_section(body):
    box = body["advBoxScore"]
    for section in SECTIONS:
        assert section in box, section
    # the classic sections are still there alongside the new ones
    assert {"pass", "rush", "receiver", "team", "defensive"} <= set(box)


def test_player_usage_and_st_team_have_rows_for_both_teams(body, league):
    box = body["advBoxScore"]
    teams = {str(c["team"]["id"]) for c in body["header"]["competitions"][0]["competitors"]}
    assert len(teams) == 2

    assert {str(r["pos_team"]) for r in box["player_usage"]} == teams
    assert {str(r["pos_team"]) for r in box["st_team"]} == teams

    # the sections the page tables read all have real rows
    for section in ("team_usage", "drive_scripting", "st_kickers", "st_punters"):
        assert box[section], section
    if league == "nfl":
        for section in PARTICIPANT_SECTIONS:
            assert box[section], section


# the columns UsageBoxScore.astro / SituationalSplits.astro read from each section
PAGE_COLUMNS = {
    "player_usage": (
        "player_id",
        "player_name",
        "position_group",
        "opportunities",
        "rushes",
        "targets",
        "target_epa",  # the target share tree colours by it (target-tree-epa; sportsdataverse-py #1486)
        "receptions",
        "target_share",
        "first_down_share",
        "fd_td_rate",
        "explosive_rate",
        "rz_touches",
        "rz_touchdowns",
        "so_touches",
        "so_touchdowns",
        "third_down_opportunities",
        "third_down_over_expected",
    ),
    "position_group_usage": (
        "position_group",
        "opportunities",
        "target_share",
        "first_down_share",
        "fd_td_rate",
        "explosive_rate",
        "rz_touches",
        "rz_touchdowns",
        "so_touches",
        "so_touchdowns",
        "third_down_opportunities",
        "third_down_over_expected",
    ),
    "tackles": ("def_pos_team", "player_id", "player_name", "position_group", "tackles", "assists", "tackle_share"),
    "position_group_tackles": ("def_pos_team", "position_group", "tackles", "assists", "tackle_share"),
    "team_usage": (
        "third_down_conversions",
        "third_down_opportunities",
        "third_down_expected",
        "third_down_over_expected",
        "rz_trips",
        "rz_touchdown_rate",
        "rz_points_per_trip",
        "rz_success_rate",
        "rz_epa_per_play",
        "so_trips",
        "so_touchdown_rate",
        "so_points_per_trip",
        "so_success_rate",
        "so_epa_per_play",
    ),
    "drive_scripting": ("script", "drives", "epa_per_play", "success_rate", "points_per_drive"),
    "st_kickers": (
        "player_name",
        "fg_attempts",
        "fg_made",
        "fg_long",
        "fg_blocked",
        "fg_0_39_attempts",
        "fg_0_39_made",
        "fg_40_49_attempts",
        "fg_40_49_made",
        "fg_50_plus_attempts",
        "fg_50_plus_made",
        "xp_attempts",
        "xp_made",
        "kickoffs",
        "kickoff_avg",
        "kickoff_touchback_rate",
        "kickoff_returns_allowed",
        "kickoff_return_avg_allowed",
        "kickoff_return_tds_allowed",
        "fg_epa",
        "kickoff_epa",
    ),
    "st_punters": (
        "player_name",
        "punts",
        "punt_avg",
        "punt_net_avg",
        "punt_long",
        "punt_inside_20",
        "punt_touchbacks",
        "punt_fair_catches",
        "punt_returns_allowed",
        "punt_return_avg_allowed",
        "punt_blocked",
        "punt_epa",
    ),
    "st_returners": (
        "player_name",
        "kick_returns",
        "kick_return_yards",
        "kick_return_avg",
        "kick_return_long",
        "kick_return_tds",
        "punt_returns",
        "punt_return_yards",
        "punt_return_avg",
        "punt_return_long",
        "punt_return_tds",
        "kick_return_epa",
        "punt_return_epa",
    ),
    "st_blocks": ("def_pos_team", "player_name", "punt_blocks", "fg_blocks"),
    "st_team": (
        "fg_made",
        "fg_attempts",
        "fgs_blocked",
        "kickoff_touchback_rate",
        "kickoff_return_avg_allowed",
        "kickoff_return_tds_allowed",
        "punt_net_avg",
        "punt_return_avg_allowed",
        "punt_return_tds_allowed",
        "kick_returns",
        "kick_return_avg",
        "kick_return_tds",
        "punt_returns",
        "punt_return_avg",
        "punt_return_tds",
    ),
}


def test_every_section_carries_the_columns_the_page_reads(body):
    box = body["advBoxScore"]
    assert set(PAGE_COLUMNS) == set(SECTIONS)
    checked = []
    for section, cols in PAGE_COLUMNS.items():
        rows = box[section]
        if not rows:  # e.g. st_blocks in a game with no blocked kick, tackles without participants
            continue
        checked.append(section)
        for col in cols:
            assert all(col in r for r in rows), f"{section}.{col}"
    assert {"player_usage", "team_usage", "drive_scripting", "st_kickers", "st_punters", "st_team"} <= set(checked)


def test_targeted_receivers_carry_a_numeric_target_epa(body):
    """The game page's target share tree colours a receiver by target_epa
    ('target-tree-epa'): the key alone is not enough, a targeted receiver's
    value must be a finite number. Every row with a target carries one, and
    they are not all zero: the column is a sum that skips nulls, so a feed
    whose pass plays lost their EPA would read 0.0 everywhere, not null."""
    rows = [r for r in body["advBoxScore"]["player_usage"] if (r.get("targets") or 0) > 0]
    assert rows

    def finite(v):
        return type(v) in (int, float) and math.isfinite(v)

    assert all(finite(r["target_epa"]) for r in rows), [
        (r.get("player_name"), r.get("target_epa")) for r in rows if not finite(r.get("target_epa"))
    ]
    assert any(r["target_epa"] != 0 for r in rows)


def test_drive_start_ep_is_the_paper_index_value(body):
    """The Drives table's EP row is the number the Paper Index field-position
    margin is built from, for the whole game (both from paper_index)."""
    teams = body["paperIndex"]["teams"]
    rows = body["advBoxScore"]["drives"]
    assert len(rows) == 2
    for row in rows:
        assert abs(row["avg_start_ep"] - teams[str(row["pos_team"])]["avgStartEp"]) < 1e-9


_IN_WINDOW = {
    "q1": lambda p: p == 1,
    "q2": lambda p: p == 2,
    "q3": lambda p: p == 3,
    "q4": lambda p: p == 4,
    "h1": lambda p: p in (1, 2),
    "h2": lambda p: p in (3, 4),
    "ot": lambda p: p > 4,
}


def test_every_window_carries_drive_start_ep(body, league):
    """Each window's row, recomputed from the response's own plays: the team's
    drives with a snap in the window, each valued at its first snap of the game
    (a drive carried over from the previous quarter keeps its real start)."""
    import paper_index

    ep = dict(paper_index._ep_table(league).iter_rows())
    snaps = [p for p in body["plays"] if p.get("scrimmage_play") is True and p.get("drive.id") is not None]
    start: dict[tuple[str, str], float] = {}
    for p in snaps:
        start.setdefault((str(p["pos_team"]), p["drive.id"]), p["start"]["yardsToEndzone"])
    spans = body["advBoxScoreSpans"]
    assert {"q1", "q2", "q3", "q4", "h1", "h2"} <= set(spans)
    for key, box in spans.items():
        assert box["drives"], key
        for row in box["drives"]:
            team = str(row["pos_team"])
            drives = {p["drive.id"] for p in snaps if str(p["pos_team"]) == team and _IN_WINDOW[key](p["period"])}
            assert drives, (key, team)
            want = sum(ep[min(99, max(1, int(100 - start[(team, d)])))] for d in drives) / len(drives)
            assert row["avg_start_ep"] == pytest.approx(want, abs=1e-9), (key, team)


def test_one_failed_window_keeps_the_other_sections(monkeypatch, caplog):
    """Replay the captured CFB final without Flask and fail only its second-quarter situational summary."""
    from contextlib import nullcontext
    import football_pipeline as pipeline

    processor = _OfflineCFB()
    processor.espn_cfb_pbp()
    payload = processor.run_processing_pipeline()
    game = pipeline.FootballGame("cfb", GAMES["cfb"], processor, payload, nullcontext)
    game.normalize()
    original = pipeline.situational_stats.create_situational_stats
    second_quarter = str(pipeline.span_box.parse_span("q2")[1])

    def fail_second_quarter(*args, **kwargs):
        if str(kwargs.get("window_expr")) == second_quarter:
            raise ValueError("quarter unavailable")
        return original(*args, **kwargs)

    monkeypatch.setattr(pipeline.situational_stats, "create_situational_stats", fail_second_quarter)
    game.enrich()

    assert "span summaries window q2 failed: quarter unavailable" in caplog.text
    assert set(payload["situationalStatsSpans"]) == {"q1", "q3", "q4", "h1", "h2"}
    assert payload["advBoxScoreSpans"]["q2"]
    # the whole game's drive summary is served; the per-window copies nothing read are not (NM-0460)
    assert "driveSummarySpans" not in payload
    assert payload["driveSummary"] and payload["gameStory"] and payload["paperIndex"]
