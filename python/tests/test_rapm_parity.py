"""First two player IDs in the December 22, 2026 ncaa_wbb_rapm_2027.parquet,
sha256 27bdc797dc2e8766cfba22ffc552a56deaa9cfa89d9f6b7977905149e94e3871.
"""
import json
from pathlib import Path

import pytest

from tools.rapm_parity import ContractError, compare

ROWS = json.loads((Path(__file__).parent / "fixtures" / "wbb-rapm-2027.json").read_text())


def page(rows):
    return {"data": rows, "count": len(rows), "next": None}


def test_full_league_product():
    result = compare(ROWS, page(ROWS[::-1]), 2027)
    assert result["passed"] and result["columns"] == 14
    missing = compare(ROWS, page([]), 2027)
    assert not missing["passed"] and missing["missing"] == 2
    changed = compare(ROWS, page([dict(ROWS[0], orapm_se=123.0), ROWS[1]]), 2027)
    assert not changed["passed"] and changed["differences"] == {"orapm_se": 1}


@pytest.mark.parametrize("change", [
    {"season": 2026}, {"estimand": "within_team"}, {"off_poss": False},
    {"player_id": ROWS[1]["player_id"]}, {"orapm_se": None}, {"rapm_net_se": -0.1}, {"rapm_net": float("nan")},
])
def test_bad_rows(change):
    with pytest.raises(ContractError):
        compare(ROWS, page([{**ROWS[0], **change}, ROWS[1]]), 2027)


def test_missing_or_truncated_fields():
    for change in ({"count": 3}, {"next": "more"}, {"data": [None, ROWS[1]]}):
        with pytest.raises(ContractError):
            compare(ROWS, {**page(ROWS), **change}, 2027)
    incomplete = [{k: v for k, v in row.items() if not k.endswith("_se")} for row in ROWS]
    with pytest.raises(ContractError):
        compare(ROWS, page(incomplete), 2027)
    with pytest.raises(ContractError):
        compare(incomplete, page(incomplete), 2027)


def test_older_control_accepts_only_null_padded_errors():
    row = {"season": 2026, "player_id": "9341835", "person_id": "pedde933d1164",
           "player": "SARAH.STRONG", "team": "UConn", "orapm": 11.228265811383153,
           "drapm": 8.443112040888314, "rapm_net": 19.67137785227147,
           "off_poss": 1954, "def_poss": 1954, "estimand": "league"}
    padded = dict(row, orapm_se=None, drapm_se=None, rapm_net_se=None)
    assert compare([row], page([padded]), 2026)["passed"]
    assert not compare([row], page([dict(padded, orapm_se=0)]), 2026)["passed"]


def test_malformed_api_body():
    for body in json.loads('[null, [], "error"]'):
        with pytest.raises(ContractError, match="invalid RAPM response"):
            compare(ROWS, body, 2027)
