"""Check all NFL season usage Parquets against their public serving contract.

Run from python/ with SDV_AUTH_TOKEN set: uv run --locked tools/nfl_usage.py YEAR.
Only counts, field names, timestamps and public digests leave this process.
"""

import argparse
import hashlib
import json
import math
import os
import time
from collections import Counter
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import polars as pl
import requests

REPO = "sportsdataverse/sportsdataverse-data"
LIMIT = 10_000
DOWNLOAD_DEADLINE_S = 120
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


class ServingHTTPError(ContractError):
    """A non-success HTTP response from the serving API."""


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
        raise ServingHTTPError(f"serving API HTTP {response.status_code}")
    return response.json()


# Mirror the default usage page request. The API accepts one order key,
# so a tie can appear in either order, including across the page boundary.
BOARD_COLUMNS = (
    "season,pos_team_id,pos_team,player_id,player_name,position_group,games,"
    "touch_share,target_share,first_down_share,opportunities,touches,rz_touches,"
    "epa_per_opportunity,success_rate"
)
MIN_OPPORTUNITIES = 30
BOARD_LIMIT = 150


def reader_views(season: int, release: list[Row]) -> Row:
    """Compare ranked data and bounded individual profile reads with the same published cut."""
    base = f"nfl/usage_players?season={season}"
    page = api(
        f"{base}&opportunities__gte={MIN_OPPORTUNITIES}&order=-touch_share"
        f"&select={BOARD_COLUMNS}&limit={BOARD_LIMIT}"
    )
    rows = page["data"]
    qualified = [row for row in release if row["opportunities"] >= MIN_OPPORTUNITIES]
    for row in qualified:
        share = row["touch_share"]
        if type(share) not in (int, float) or not 0 <= share <= 1:
            raise ContractError("invalid qualified touch share")
    ordered = sorted(qualified, key=lambda row: row["touch_share"], reverse=True)
    expected = ordered[:BOARD_LIMIT]
    if not isinstance(rows, list) or page["count"] != len(rows) or len(rows) > BOARD_LIMIT or page["next"] is not None:
        raise ContractError("invalid leaderboard response")
    if not rows and not expected:
        return {"qualified": 0, "displayed": 0, "profiles": 0, "passed": True}
    # The default board intentionally stops after the first page. Every
    # displayed row must be a distinct qualifier at the correct share.
    eligible = index(qualified, "usage_players", season) if qualified else {}
    actual = index(rows, "usage_players", season) if rows else {}
    columns = BOARD_COLUMNS.split(",")
    wrong_rows = sum(
        key not in eligible or any(not same(eligible[key][col], row[col]) for col in columns)
        for key, row in actual.items()
    )
    wrong_ranks = abs(len(expected) - len(rows)) + sum(
        not same(want["touch_share"], got["touch_share"])
        for want, got in zip(expected, rows, strict=False)
    )
    # Sample the first player, both sides of the cutoff, and a multi-team
    # player when possible. Profile reads include non-qualifying stints.
    appearances = Counter(row["player_id"] for row in release if row["player_id"] is not None)
    sample = [*expected[:1], *expected[-1:], *ordered[BOARD_LIMIT:BOARD_LIMIT + 1]]
    multi = next((row for row in ordered if appearances[row["player_id"]] > 1), None)
    if multi is not None:
        sample.append(multi)
    ids = list(dict.fromkeys(row["player_id"] for row in sample if row["player_id"] is not None))[:4]
    wrong_profiles = 0
    for player in ids:
        profile = api(f"{base}&player_id={player}&limit={LIMIT}")
        stints = [row for row in release if row["player_id"] == player]
        if not compare("usage_players", season, stints, profile)["passed"]:
            wrong_profiles += 1
    return {
        "qualified": len(ordered), "displayed": len(rows), "wrong_rows": wrong_rows,
        "wrong_ranks": wrong_ranks, "profiles": len(ids), "wrong_profiles": wrong_profiles,
        "passed": not (wrong_ranks or wrong_rows or wrong_profiles),
    }


def add_views(result: Row, season: int, release: list[Row]) -> None:
    """Keep the board comparison and digest check even on a failed profile request."""
    try:
        views = reader_views(season, release)
    except ContractError as error:
        views = {"passed": False, "error": str(error)}
    except (KeyError, TypeError, ValueError, requests.RequestException) as error:
        views = {"passed": False, "error": type(error).__name__}
    result.update(views=views, passed=result["passed"] and views["passed"])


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
    deadline = time.monotonic() + DOWNLOAD_DEADLINE_S
    with requests.get(url, headers={"Accept-Encoding": "identity"}, timeout=45, stream=True) as response:
        if response.status_code == 404:
            # Metadata advertised this exact asset immediately before the GET.
            raise ReleaseChanged("release disappeared during download")
        if response.status_code != 200:
            raise ContractError(f"download HTTP {response.status_code}")
        # read1 returns after a single underlying read. Waiting for a full
        # iter_content buffer can hide a trickle below the inactivity timeout.
        while True:
            if time.monotonic() >= deadline:
                raise ContractError("release download deadline exceeded")
            chunk = response.raw.read1(64 * 1024, decode_content=True)
            if time.monotonic() >= deadline:
                raise ContractError("release download deadline exceeded")
            if not chunk:
                break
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
    if table == "usage_players" and season >= 2005:
        add_views(result, season, release)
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
