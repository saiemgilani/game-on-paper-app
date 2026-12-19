"""A bowl whose two teams are not set yet is a pregame preview, not a processor failure.

ESPN lists such a game with placeholder competitors (team id -1 / -2, "TBD", no logos), and
sportsdataverse-py's CFBPlayProcess raises NoDataError for it before building anything. /process
answered that with a 500, which the game page turns into a 503 (routes/game.ts), so every TBD-vs-TBD
bowl preview was a 503 in bowl season (401874403-401874405, 2026-12-05).

Fixture: cfb_summary_401874403.json.gz is ESPN's site.api summary for 401874403 (IS4S Salute to
Veterans Bowl 2026, TBD vs TBD, STATUS_SCHEDULED), captured 2026-12-05 and gzipped unchanged.
"""

import gzip
import importlib
import json
from pathlib import Path

import pytest
from sportsdataverse.cfb import CFBPlayProcess
from sportsdataverse.errors import NoDataError

from tests.test_usage_box_route import _auth

FIX = Path(__file__).parent / "fixtures" / "cfb_summary_401874403.json.gz"


class _CapturedTBD(CFBPlayProcess):
    def espn_cfb_pbp(self, summary=None, **kwargs):
        self.join_participants = False  # offline: no roster fetch
        with gzip.open(FIX, "rt", encoding="utf-8") as fh:
            return super().espn_cfb_pbp(summary=json.load(fh), **kwargs)


@pytest.fixture
def app_mod(monkeypatch):
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "secret")
    import app as mod

    importlib.reload(mod)
    monkeypatch.setitem(mod._PROCESSORS, "cfb", (_CapturedTBD, "espn_cfb_pbp"))
    pushed = []
    monkeypatch.setattr(mod.TEL, "push", lambda table, row: pushed.append((table, row)))
    monkeypatch.setattr(mod, "_pushed", pushed, raising=False)
    monkeypatch.setattr(mod.TEL, "log_error", lambda *a, **k: pytest.fail("a TBD game must not log an error"))
    return mod


def test_tbd_vs_tbd_bowl_is_a_404_not_a_500(app_mod):
    r = app_mod.app.test_client().get("/cfb/401874403/process", headers=_auth())
    assert r.status_code == 404, r.get_data(as_text=True)[:300]
    assert r.get_json()["status"] == "bad"
    # ESPN answered (the processor, not the fetch, found nothing to build): one upstream row, never a second
    upstream = [row for table, row in app_mod._pushed if table == "upstream_log"]
    assert [(u["status"], u["ok"]) for u in upstream] == [(200, True)]


def test_espn_having_no_game_is_a_404_with_one_upstream_row(app_mod, monkeypatch):
    # NoDataError from the fetch itself (before the success row): the 404, and the row that says ESPN answered
    def no_game(self, summary=None, **kwargs):
        raise NoDataError("ESPN 404")

    monkeypatch.setattr(_CapturedTBD, "espn_cfb_pbp", no_game)
    r = app_mod.app.test_client().get("/cfb/401874403/process", headers=_auth())
    assert r.status_code == 404, r.get_data(as_text=True)[:300]
    upstream = [row for table, row in app_mod._pushed if table == "upstream_log"]
    assert [(u["status"], u["ok"]) for u in upstream] == [(404, True)]
