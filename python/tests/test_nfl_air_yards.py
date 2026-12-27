"""An NFL final's page carries air yards on every charted throw (nfl_air_yards.py).

Real data throughout: JAX at CLE (401872922) through ``/nfl/<id>/process``, and the season file's rows for it
(``fixtures/nfl_air_yards_2026.parquet``, see the README there).
"""

import importlib
import io
import json
import urllib.error
from datetime import datetime, timedelta, timezone
from email.message import Message

import polars as pl
import pytest

import nfl_air_yards as ay
from tests.test_usage_box_route import FIX, GAMES, PROCESSORS, _auth

READ = ay._get  # the real one: conftest.py replaces it once the tests start
GAME = GAMES["nfl"]
FILE = (FIX / "nfl_air_yards_2026.parquet").read_bytes()
ROWS = pl.read_parquet(io.BytesIO(FILE))
THROWS = {r["id"]: r for r in ROWS.filter(game_id=GAME, air_yards_source="nfl").to_dicts()}
# the passing and receiving box columns worked out from air yards: the only ones that may move
BOX_MOVES = {(box, c) for box in ("pass", "receiver") for c in ("AirYds", "AirYdsPct", "CompAirYds", "YAC", "aDOT")}
# target depth in the usage boxes, which sportsdataverse-py fills for the NFL from 7f7b0d95 on (#2086). No page prints it
USAGE_MOVES = {(box, c) for box in ("player_usage", "position_group_usage") for c in ("adot", "air_yards", "air_yards_targets")}


def _file(frame):
    out = io.BytesIO()
    frame.write_parquet(out)
    return out.getvalue()


def _raise(error):
    raise error


def _process(monkeypatch, get, league="nfl"):
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "secret")
    import app as app_mod

    importlib.reload(app_mod)  # the token is read on import
    monkeypatch.setattr(ay, "_cache", {})
    monkeypatch.setattr(ay, "_get", get)
    monkeypatch.setitem(app_mod._PROCESSORS, league, PROCESSORS[league])
    monkeypatch.setattr(app_mod.TEL, "push", lambda *a, **k: None)
    monkeypatch.setattr(app_mod, "_emit_dq", lambda *a, **k: None)
    r = app_mod.app.test_client().get(f"/{league}/{GAMES[league]}/process", headers=_auth())
    return r.status_code, r.get_json()


@pytest.fixture(scope="module")
def before(processed):
    """The page as it was: the season file has no row of this game (conftest)."""
    return processed("nfl")


@pytest.fixture(scope="module")
def filled():
    asked = []
    with pytest.MonkeyPatch.context() as patch:
        status, body = _process(patch, lambda url: asked.append(url) or FILE)
    return status, body, asked


def test_every_charted_throw_has_the_nfls_number(filled, before):
    status, body, asked = filled
    assert status == 200 and body["airYardsSource"] == "nfl"
    assert asked == [ay.URL.format(season=2026)]
    plays = {p["id"]: p for p in body["plays"]}
    assert set(THROWS) <= set(plays)
    for play_id, throw in THROWS.items():
        assert {c: plays[play_id][c] for c in ay.VALUES} == {c: throw[c] for c in ay.VALUES}
    # and nothing else has any: ESPN's own number is worked out from the catch
    assert {i for i, p in plays.items() if p["air_yards"] is not None} == set(THROWS)
    was = [p["id"] for p in before["plays"] if p["air_yards"] is not None]
    assert before["airYardsSource"] == "espn" and 0 < len(was) < len(THROWS)


def test_the_passing_box_counts_incompletions_too(filled):
    _, body, _ = filled
    attempts = [p for p in body["plays"] if p["id"] in THROWS]
    for row in body["advBoxScore"]["pass"]:
        mine = [p["air_yards"] for p in attempts if p.get("passer_player_name") == row["passer_player_name"]]
        if mine:
            assert row["AirYds"] == sum(mine), row["passer_player_name"]
    assert any(p["air_yards"] is not None and not p["completion"] for p in attempts)


def test_charted_targets_update_receiver_depth_without_changing_the_text_estimate(filled):
    box = filled[1]["advBoxScore"]
    receiver = next(r for r in box["receiver"] if r["receiver_player_name"] == "Parker Washington")
    # Six NFL depths from the season file. The 23-yard target was incomplete.
    assert (receiver["Tar"], receiver["Rec"]) == (6, 5)
    assert (receiver["AirYds"], receiver["CompAirYds"], receiver["YAC"]) == (102, 79, 4)
    assert receiver["aDOT"] == pytest.approx(102 / 6)
    passer = next(r for r in box["pass"] if r["passer_player_name"] == "Trevor Lawrence")
    assert (passer["CPOE_est"], passer["CPOE_est_att"]) == (0.1369, 23)


def _moved(was, now, path=()):
    """Every path whose value differs; floats to 1e-9, since the paper index sums in no fixed order."""
    if isinstance(was, dict) and isinstance(now, dict):
        for key in was.keys() | now.keys():
            yield from _moved(was.get(key, "absent"), now.get(key, "absent"), (*path, key))
    elif isinstance(was, list) and isinstance(now, list) and len(was) == len(now):
        for a, b in zip(was, now, strict=True):
            yield from _moved(a, b, path)
    elif was != now and not (isinstance(was, float) and isinstance(now, float) and was == pytest.approx(now, abs=1e-9)):
        yield path


def test_nothing_else_on_the_page_moves(filled, before):
    moved = set(_moved(before, filled[1]))
    boxes = {p for p in moved if p[0] in ("advBoxScore", "advBoxScoreSpans")}
    columns = {p[-2:] for p in boxes}
    assert columns - USAGE_MOVES == BOX_MOVES
    assert columns & USAGE_MOVES in (set(), USAGE_MOVES)
    assert {p for p in moved if p[0] == "plays"} == {("plays", c) for c in ay.VALUES}
    situational = {p for p in moved if p[0] in ("situationalStats", "situationalStatsSpans")}
    assert situational and all("passing_profile" in p for p in situational)
    assert {p[0] for p in moved - boxes - situational} == {"plays", "airYardsSource", "updatedAt"}


def test_the_first_half_box_is_cut_from_the_filled_plays(filled, before):
    span = "h1"
    now, was = filled[1]["advBoxScoreSpans"][span]["pass"], before["advBoxScoreSpans"][span]["pass"]
    assert sum(r["AirYds"] or 0 for r in now) != sum(r["AirYds"] or 0 for r in was)


@pytest.mark.parametrize(
    "error",
    [urllib.error.HTTPError(ay.URL, 404, "Not Found", Message(), None), TimeoutError("slow"), OSError("reset")],
    ids=["replaced", "slow", "reset"],
)
def test_a_failed_read_waits_and_says_so(monkeypatch, before, error):
    status, body = _process(monkeypatch, lambda url: _raise(error))
    assert status == 203 and body["airYardsSource"] == "waiting"
    assert body["advBoxScore"] == before["advBoxScore"]


def test_a_file_from_before_the_rebuild_waits(monkeypatch):
    status, body = _process(monkeypatch, lambda url: _file(ROWS.drop("air_yards_source")))
    assert (status, body["airYardsSource"]) == (203, "waiting")


def test_a_file_that_does_not_fit_the_game_leaves_the_page_alone(monkeypatch, before):
    """Play ids of another game log: nothing is put on, and asking again would not help."""
    status, body = _process(monkeypatch, lambda url: _file(ROWS.with_columns(pl.col("id") + 7)))
    assert (status, body["airYardsSource"]) == (200, "espn")
    assert body["advBoxScore"] == before["advBoxScore"] and body["plays"] == before["plays"]


def test_college_never_asks(monkeypatch):
    status, body = _process(monkeypatch, lambda url: _raise(AssertionError(url)), "cfb")
    assert status == 200 and "airYardsSource" not in body and ay._cache == {}


class _Processor:
    plays_frame: pl.DataFrame | None = pl.DataFrame({"id": [1]})


NOW = datetime(2026, 12, 26, tzinfo=timezone.utc)


def _payload(year=2026, kind=2, completed=True, age=timedelta(days=30)):
    comp = {"status": {"type": {"completed": completed}}, "date": (NOW - age).strftime("%Y-%m-%dT%H:%MZ")}
    return {"header": {"season": {"year": year, "type": kind}, "competitions": [comp]}, "plays": [{"id": 1}]}


@pytest.fixture
def served(monkeypatch):
    asked = []
    monkeypatch.setattr(ay, "_cache", {})
    monkeypatch.setattr(ay, "_get", lambda url: asked.append(url) or FILE)
    return asked


@pytest.mark.parametrize("payload", [_payload(completed=False), _payload(year=2005), _payload(kind=1)],
                         ids=["live", "before the charting", "preseason"])
def test_games_that_never_get_them_ask_for_nothing(served, payload):
    assert ay.apply(_Processor(), payload, 1, NOW.timestamp()) is None
    assert served == []


def test_a_final_with_no_modelled_plays_asks_for_nothing(served):
    processor = _Processor()
    processor.plays_frame = None
    assert ay.apply(processor, _payload(), 1, NOW.timestamp()) is None
    assert served == []


@pytest.mark.parametrize(("age", "source"), [(timedelta(hours=4), "waiting"), (timedelta(days=6), "waiting"), (timedelta(days=8), "espn")])
def test_a_game_not_in_the_file_waits_a_week(served, age, source):
    assert ay.apply(_Processor(), _payload(age=age), 1, NOW.timestamp()) == source


def test_the_preseason_rows_are_not_the_nfls():
    kept = ay.charted_throws(FILE)
    assert set(kept["game_id"]) == {GAME, 401872656}
    assert kept.filter(game_id=GAME).height == len(THROWS) == 45


def test_a_season_is_read_once_an_hour(served):
    assert ay.season_throws(2026, 1000.0) is ay.season_throws(2026, 1000.0 + ay.CACHE_SECONDS - 1)
    assert len(served) == 1
    ay.season_throws(2026, 1000.0 + ay.CACHE_SECONDS)
    assert len(served) == 2


def test_a_failed_read_is_tried_again_after_five_minutes(monkeypatch, served):
    monkeypatch.setattr(ay, "_get", lambda url: served.append(url) or _raise(OSError("down")))
    assert ay.season_throws(2026, 1000.0) is None
    assert ay.season_throws(2026, 1000.0 + ay.RETRY_SECONDS - 1) is None
    assert len(served) == 1
    monkeypatch.setattr(ay, "_get", lambda url: FILE)
    throws = ay.season_throws(2026, 1000.0 + ay.RETRY_SECONDS)
    assert throws is not None and throws.height


def test_a_download_that_trickles_is_given_up(monkeypatch):
    clock = iter([0.0, 5.0, ay.BUDGET_SECONDS + 1.0])
    monkeypatch.setattr(ay.time, "monotonic", lambda: next(clock))
    monkeypatch.setattr(ay.urllib.request, "urlopen", lambda url, timeout: _Trickle())
    with pytest.raises(TimeoutError):
        READ("https://example.invalid")


class _Trickle:
    def __enter__(self):
        return self

    def __exit__(self, *_):
        return None

    def read1(self, _):
        return b"x"


def test_the_payload_is_valid_json_without_nan(filled):
    json.dumps(filled[1], allow_nan=False)
