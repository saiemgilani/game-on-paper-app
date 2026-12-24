"""Projected ESPN header from /cfb/400869270/process, SHA-256 of the capture
2f2f4133b69f6274fc823436acafbeaeeaa914488cf2c73150a1343dd1ceeb7f.
"""

from copy import deepcopy
from types import SimpleNamespace

import pytest

GAME = 400869270
HEADER: dict = {
    "id": "400869270",
    "season": {"year": 2016},
    "week": 2,
    "competitions": [{
        "id": "400869270",
        "date": "2016-09-10T16:00Z",
        "status": {"type": {"name": "STATUS_FINAL", "completed": True}},
        "competitors": [
            {"homeAway": "home", "team": {"abbreviation": "OKST"}, "score": "27"},
            {"homeAway": "away", "team": {"abbreviation": "CMU"}, "score": "30"},
        ],
    }],
}


def emit(monkeypatch, raw, processed):
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "test")
    import app

    pushed = []
    monkeypatch.setattr(app.TEL, "push", lambda table, row: pushed.append((table, row)))
    with app.app.test_request_context():
        app._emit_dq(GAME, SimpleNamespace(json={"header": raw}), {"header": processed})
    return pushed


def test_verified_source_and_header_fallback_keep_metadata(monkeypatch):
    for raw in (HEADER, None):
        pushed = emit(monkeypatch, raw, HEADER)
        table, row = pushed[0]
        assert any(name == "dq_boxscore" and r["game_id"] == GAME for name, r in pushed)
        assert table == "game_meta"
        assert (row["game_id"], row["away_abbr"], row["home_abbr"]) == (GAME, "CMU", "OKST")


@pytest.mark.parametrize("field", ["header", "competition", "missing"])
def test_unverified_game_never_writes_either_table(monkeypatch, field):
    invalid = deepcopy(HEADER)
    if field == "header":
        invalid["id"] = "401856682"
    elif field == "competition":
        invalid["competitions"][0]["id"] = "401856682"
    else:
        del invalid["competitions"][0]["id"]
    for raw, processed in ((invalid, HEADER), (HEADER, invalid), (None, invalid)):
        assert emit(monkeypatch, raw, processed) == []
