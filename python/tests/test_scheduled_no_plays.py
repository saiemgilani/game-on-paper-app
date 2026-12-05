"""A scheduled football game with real teams processes to a 200 with no plays, not an error.

The game page (astro/src/routes/game.ts) reads that answer as "no plays yet" and renders the pregame page under the
game's cache policy. This pins the processor's side of that contract: if it ever answered 404 or 500 here instead,
the page's reading of it would change (a 500 is a 503 page).

Fixtures: ESPN's site.api summaries, captured 2026-12-05 and gzipped unchanged.
- cfb_summary_401862844.json.gz: Army vs Navy 2026 (ids 349 / 2426), STATUS_SCHEDULED, kickoff 2026-12-12T20:00Z.
- nfl_summary_401873109.json.gz: MIN at NE 2026 (ids 16 / 17), STATUS_SCHEDULED, kickoff 2026-12-11T01:15Z.
"""

import gzip
import importlib
import json
from pathlib import Path

import pytest
from sportsdataverse.cfb import CFBPlayProcess
from sportsdataverse.nfl import NFLPlayProcess

from tests.test_usage_box_route import _auth

FIXTURES = Path(__file__).parent / "fixtures"
GAMES = {
    "cfb": (CFBPlayProcess, "espn_cfb_pbp", 401862844, "cfb_summary_401862844.json.gz"),
    "nfl": (NFLPlayProcess, "espn_nfl_pbp", 401873109, "nfl_summary_401873109.json.gz"),
}


def _captured(base, fetch, fixture):
    def offline(self, summary=None, **kwargs):
        self.join_participants = False  # offline: no roster fetch
        with gzip.open(FIXTURES / fixture, "rt", encoding="utf-8") as fh:
            return getattr(base, fetch)(self, summary=json.load(fh), **kwargs)

    return type(f"_Captured{base.__name__}", (base,), {fetch: offline})


@pytest.mark.parametrize("league", sorted(GAMES))
def test_scheduled_game_is_a_200_with_no_plays(league, monkeypatch):
    base, fetch, game_id, fixture = GAMES[league]
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "secret")
    import app as mod

    importlib.reload(mod)
    monkeypatch.setitem(
        mod._PROCESSORS, league, (_captured(base, fetch, fixture), fetch)
    )
    monkeypatch.setattr(mod.TEL, "push", lambda *a, **k: None)
    monkeypatch.setattr(
        mod.TEL,
        "log_error",
        lambda *a, **k: pytest.fail("a scheduled game must not log an error"),
    )

    r = mod.app.test_client().get(f"/{league}/{game_id}/process", headers=_auth())
    assert r.status_code == 200, r.get_data(as_text=True)[:300]
    body = r.get_json()
    assert body["plays"] == []
    assert (
        body["header"]["competitions"][0]["status"]["type"]["name"]
        == "STATUS_SCHEDULED"
    )
