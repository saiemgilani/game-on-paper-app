"""A final whose play-by-play sportsdataverse won't model is a clean 404, not a KeyError.

sportsdataverse's corrupt_pbp_check flags a completed game with fewer than 50 (or more than 500)
plays, and run_processing_pipeline then returns the feed's plays without the model columns.
_reshape_records read `clock.minutes` off them and raised KeyError, which /process logged at
error level as "ESPN payload is malformed": Sentry GAMEONPAPER-3, 56 of its 69 events on 2006-2016 CFB
partials between 2026-12-05 and 12-07. A game with no plays at all (pregame, or a final ESPN
never charted) is also "corrupt" to sportsdataverse and keeps its 200 with an empty list.

Fixture: cfb_summary_322450006.json.gz is ESPN's site.api summary for 322450006 (2012, final,
26 rows), captured 2026-12-07 and gzipped unchanged. Eight of its rows are not plays: after the
extra point ESPN files the drive's last four rows again, twice, the rush and the pass word for word
and the touchdown and the kick as blank period-0 rows. sportsdataverse drops them (its #1618 and
#1677), which leaves the 18 plays that happened.
"""

import gzip
import importlib
import json
from pathlib import Path

import pytest
from sportsdataverse.cfb import CFBPlayProcess

from tests.test_usage_box_route import _auth

FIX = Path(__file__).parent / "fixtures" / "cfb_summary_322450006.json.gz"


def _summary():
    with gzip.open(FIX, "rt", encoding="utf-8") as fh:
        return json.load(fh)


class _CapturedPartial(CFBPlayProcess):
    summary = None

    def espn_cfb_pbp(self, summary=None, **kwargs):
        self.join_participants = False  # offline: no roster fetch
        return super().espn_cfb_pbp(summary=self.summary or _summary(), **kwargs)


@pytest.fixture
def app_mod(monkeypatch):
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "secret")
    import app as mod

    importlib.reload(mod)
    monkeypatch.setitem(mod._PROCESSORS, "cfb", (_CapturedPartial, "espn_cfb_pbp"))
    monkeypatch.setattr(mod.TEL, "push", lambda table, row: None)
    monkeypatch.setattr(
        mod.TEL,
        "log_error",
        lambda *a, **k: pytest.fail("a partial final must not log an error"),
    )
    monkeypatch.setattr(_CapturedPartial, "summary", None)
    return mod


def test_partial_final_is_a_clean_404(app_mod):
    r = app_mod.app.test_client().get("/cfb/322450006/process", headers=_auth())
    assert r.status_code == 404, r.get_data(as_text=True)[:300]
    assert r.get_json() == {
        "status": "bad",
        "message": "No data available for this game.",
    }


def test_same_plays_not_final_still_render(app_mod, monkeypatch):
    # the guard is final-only: the same short feed on a game ESPN hasn't finished is not "no data"
    s = _summary()
    s["header"]["competitions"][0]["status"]["type"]["completed"] = False
    monkeypatch.setattr(_CapturedPartial, "summary", s)
    r = app_mod.app.test_client().get("/cfb/322450006/process", headers=_auth())
    assert r.status_code == 200, r.get_data(as_text=True)[:300]
    plays = r.get_json()["plays"]
    # ESPN's own header for the drive the eight refiled rows sit in: "8 plays 75 yards"
    refiled = {f"32245000{n}" for n in range(6012, 6020)}
    kept = {str(p["id"]) for p in plays}
    fed = {str(p["id"]) for d in s["drives"]["previous"] for p in d["plays"]}
    assert len(plays) == 18
    assert fed - kept == refiled


def test_final_with_no_plays_keeps_its_200(app_mod, monkeypatch):
    # sportsdataverse calls zero plays corrupt too; that answer (200, empty list) is unchanged
    s = _summary()
    s["drives"] = {}
    monkeypatch.setattr(_CapturedPartial, "summary", s)
    r = app_mod.app.test_client().get("/cfb/322450006/process", headers=_auth())
    assert r.status_code == 200, r.get_data(as_text=True)[:300]
    assert r.get_json()["plays"] == []


def test_a_full_final_still_renders(app_mod, monkeypatch):
    # the regression that matters: a modelled final (400869270, 2016, full pbp) is not caught
    with gzip.open(FIX.parent / "cfb_summary_400869270.json.gz", "rt", encoding="utf-8") as fh:
        monkeypatch.setattr(_CapturedPartial, "summary", json.load(fh))
    r = app_mod.app.test_client().get("/cfb/400869270/process", headers=_auth())
    assert r.status_code == 200, r.get_data(as_text=True)[:300]
    assert len(r.get_json()["plays"]) >= 50


def test_a_modelled_final_that_ends_under_50_plays_still_renders(app_mod, monkeypatch):
    # drives [2:9] of 400869270: 50 plays at sportsdataverse's check, 49 after the pipeline drops
    # admin rows, fully modelled. Judging the processed count would 404 it (round 2 review).
    with gzip.open(FIX.parent / "cfb_summary_400869270.json.gz", "rt", encoding="utf-8") as fh:
        s = json.load(fh)
    s["drives"]["previous"] = s["drives"]["previous"][2:9]
    monkeypatch.setattr(_CapturedPartial, "summary", s)
    r = app_mod.app.test_client().get("/cfb/400869270/process", headers=_auth())
    assert r.status_code == 200, r.get_data(as_text=True)[:300]
    assert len(r.get_json()["plays"]) < 50
