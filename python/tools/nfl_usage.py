"""Check all NFL season usage Parquets against their public serving contract.

Run from python/ with SDV_AUTH_TOKEN set: uv run --locked tools/nfl_usage.py YEAR.
Only counts, field names, timestamps and public digests leave this process.
"""

import argparse
import hashlib
import json
import math
import os
from collections import Counter
from typing import Any

import polars as pl
import requests

REPO = "sportsdataverse/sportsdataverse-data"
LIMIT = 10_000
# Explicit dimensions make a missing key column a hard failure. A player's
# position group can change and is a value, not part of the player key.
BOARDS = {
    "usage_drive_scripting": ("pos_team_id", "script"),
    "usage_players": ("pos_team_id", "player_id"),
    "usage_position_group_tackles": ("def_pos_team_id", "position_group"),
    "usage_position_groups": ("pos_team_id", "position_group"),
    "usage_st_blocks": ("def_pos_team_id", "player_id"),
    "usage_st_kickers": ("pos_team_id", "player_id"),
    "usage_st_punters": ("pos_team_id", "player_id"),
    "usage_st_returners": ("pos_team_id", "player_id"),
    "usage_st_team": ("pos_team_id",),
    "usage_tackles": ("def_pos_team_id", "player_id"),
    "usage_teams": ("pos_team_id",),
}
type Row = dict[str, Any]


class ContractError(ValueError):
    """Safe diagnostic without upstream response content."""


def index(rows: list[Row], table: str, season: int) -> dict[tuple[str, ...], Row]:
    result = {}
    for row in rows:
        if row["season"] != season or type(row["games"]) is not int or row["games"] < 1:
            raise ContractError("invalid season or game count")
        key = []
        for column in BOARDS[table]:
            value = row[column]
            if column == "player_id" and value is None:
                # Two unassigned kickers can share a team, e.g. Tampa Bay in 2026.
                if not isinstance(row["player_name"], str) or not row["player_name"].strip():
                    raise ContractError("missing player identity")
                value = "name:" + row["player_name"]
            elif column.endswith("_id"):
                if not str(value).isdecimal() or int(value) <= 0:
                    raise ContractError("invalid ID")
            elif not isinstance(value, str) or not value.strip():
                raise ContractError("missing dimension")
            key.append(str(value))
        identity = tuple(key)
        if identity in result:
            raise ContractError("duplicate identity")
        result[identity] = row
    return result


def same(expected: Any, actual: Any) -> bool:
    # JSON numbers may arrive as ints for whole-valued rates. Never coerce
    # nulls, booleans or numeric strings into a matching statistic.
    if type(expected) is float and type(actual) in (int, float):
        return math.isfinite(expected) and math.isclose(expected, actual, abs_tol=1e-12, rel_tol=1e-12)
    return type(expected) is type(actual) and expected == actual


def compare(table: str, season: int, release: list[Row], page: Row) -> Row:
    rows = page["data"]
    if (not isinstance(rows, list) or not release or not 0 < len(rows) < LIMIT
            or page["count"] != len(rows) or page["next"] is not None):
        raise ContractError("empty or truncated response")
    columns = release[0].keys()
    if any(not isinstance(row, dict) or row.keys() != columns for row in [*release, *rows]):
        raise ContractError("release and API schemas differ")
    expected, served = index(release, table, season), index(rows, table, season)
    missing = len(expected.keys() - served.keys())
    extra = len(served.keys() - expected.keys())
    changed = 0
    fields: Counter[str] = Counter()
    for key in expected.keys() & served.keys():
        differences = [k for k in columns if not same(expected[key][k], served[key][k])]
        if differences:
            changed += 1
            fields.update(differences)
    return {
        "release": len(expected), "served": len(served), "missing": missing, "extra": extra,
        "changed": changed, "fields": dict(sorted(fields.items())),
        "passed": not (missing or extra or changed),
    }


def api(path: str) -> Row:
    response = requests.get(
        f"https://data.sportsdataverse.org/v1/{path}", timeout=30, allow_redirects=False,
        headers={"Authorization": "Bearer " + os.environ["SDV_AUTH_TOKEN"]},
    )
    if response.status_code != 200:
        raise ContractError(f"serving API HTTP {response.status_code}")
    return response.json()


def check(table: str, season: int) -> Row:
    tag = f"espn_nfl_{table}"
    filename = f"{table}_{season}.parquet"
    token = os.getenv("GH_TOKEN")
    meta = requests.get(
        f"https://api.github.com/repos/{REPO}/releases/tags/{tag}",
        headers={"Authorization": f"Bearer {token}"} if token else {},
        timeout=30, allow_redirects=False,
    )
    if meta.status_code != 200:
        raise ContractError(f"release API HTTP {meta.status_code}")
    assets = [a for a in meta.json()["assets"] if a["name"] == filename]
    if len(assets) != 1:
        raise ContractError("expected one season asset")
    asset = assets[0]
    # Download only from the fixed public repo. No bearer token follows redirects.
    data = requests.get(f"https://github.com/{REPO}/releases/download/{tag}/{filename}", timeout=45)
    if data.status_code != 200 or "sha256:" + hashlib.sha256(data.content).hexdigest() != asset["digest"]:
        raise ContractError("release unavailable or digest mismatch")
    release = pl.read_parquet(data.content).to_dicts()
    served = api(f"nfl/{table}?season={season}&limit={LIMIT}")
    return {"published": asset["updated_at"], "digest": asset["digest"], **compare(table, season, release, served)}


def main(season: int) -> int:
    failed = False
    try:
        stamps = api("meta")["datasets"]
        if not isinstance(stamps, dict):
            stamps = {}
    except (KeyError, ValueError, requests.RequestException):
        stamps = {}
    for table in BOARDS:
        try:
            result = check(table, season)
            stamp = stamps.get("nfl." + table)
            if not stamp:
                result.update(passed=False, error="missing ingestion metadata")
            result["ingested"] = stamp
        except ContractError as error:
            result = {"passed": False, "error": str(error)}
        except (KeyError, TypeError, ValueError, requests.RequestException, pl.exceptions.PolarsError) as error:
            # Network/decoder errors may include URLs or input data.
            result = {"passed": False, "error": type(error).__name__}
        print(json.dumps({"season": season, "table": table, **result}), flush=True)
        failed |= not result["passed"]
    return int(failed)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("season", type=int)
    raise SystemExit(main(parser.parse_args().season))
