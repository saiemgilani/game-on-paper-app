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
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import polars as pl
import requests

REPO = "sportsdataverse/sportsdataverse-data"
LIMIT = 10_000
MAX_BYTES = 16 * 1024 * 1024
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


class ReleaseChanged(ContractError):
    """The downloaded bytes no longer match the observed release."""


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


def timestamp(value: Any) -> bool:
    try:
        return isinstance(value, str) and datetime.fromisoformat(value).tzinfo is not None
    except ValueError:
        return False


def download(url: str, asset: Row) -> bytes:
    size = asset["size"]
    if type(size) is not int or not 0 < size <= MAX_BYTES:
        raise ContractError("invalid release size")
    content = bytearray()
    with requests.get(url, timeout=45, stream=True) as response:
        if response.status_code == 404:
            # Metadata advertised this exact asset immediately before the GET.
            raise ReleaseChanged("release disappeared during download")
        if response.status_code != 200:
            raise ContractError(f"download HTTP {response.status_code}")
        for chunk in response.iter_content(64 * 1024):
            if len(content) + len(chunk) > size:
                raise ReleaseChanged("oversized download")
            content.extend(chunk)
    if len(content) != size or "sha256:" + hashlib.sha256(content).hexdigest() != asset["digest"]:
        raise ReleaseChanged("release size or digest mismatch")
    return bytes(content)


def metadata(tag: str, filename: str) -> Row:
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
    return assets[0]


def check(table: str, season: int) -> Row:
    tag = f"espn_nfl_{table}"
    filename = f"{table}_{season}.parquet"
    asset = metadata(tag, filename)
    # Download only from the fixed public repo. No bearer token follows redirects.
    if not timestamp(asset["updated_at"]):
        raise ContractError("invalid release timestamp")
    data = download(f"https://github.com/{REPO}/releases/download/{tag}/{filename}", asset)
    release = pl.read_parquet(data, n_rows=LIMIT).to_dicts()
    served = api(f"nfl/{table}?season={season}&limit={LIMIT}")
    result = compare(table, season, release, served)
    if metadata(tag, filename)["digest"] != asset["digest"]:
        raise ReleaseChanged("release changed during comparison")
    return {"published": asset["updated_at"], "digest": asset["digest"], **result}


def stamps() -> Row:
    try:
        datasets = api("meta")["datasets"]
        return datasets if isinstance(datasets, dict) else {}
    except (ContractError, KeyError, TypeError, ValueError, requests.RequestException):
        return {}


def inspect_board(table: str, season: int) -> Row:
    try:
        return check(table, season)
    except ReleaseChanged as error:
        return {"passed": False, "retry": True, "error": str(error)}
    except ContractError as error:
        return {"passed": False, "error": str(error)}
    except (KeyError, TypeError, ValueError, requests.RequestException, pl.exceptions.PolarsError) as error:
        # Network/decoder errors may include URLs or input data.
        return {"passed": False, "error": type(error).__name__}


def main(season: int) -> int:
    results: dict[str, Row] = {}
    pending = list(BOARDS)
    with ThreadPoolExecutor(max_workers=3) as pool:
        for _ in range(2):
            before = stamps()
            batch = list(pool.map(lambda table: inspect_board(table, season), pending))
            after = stamps()
            for table, result in zip(pending, batch, strict=True):
                name = "nfl." + table
                stamp = after.get(name)
                if not timestamp(stamp) or not timestamp(before.get(name)):
                    result.update(passed=False, error="missing or invalid ingestion timestamp")
                elif before[name] != stamp:
                    result = {"passed": False, "retry": True, "error": "ingest changed during comparison"}
                else:
                    result["ingested"] = stamp
                results[table] = result
            pending = [table for table in pending if results[table].get("retry")]
            if not pending:
                break
    for table, result in results.items():
        result.pop("retry", None)
        print(json.dumps({"season": season, "table": table, **result}))
    return int(any(not result["passed"] for result in results.values()))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("season", type=int)
    raise SystemExit(main(parser.parse_args().season))
