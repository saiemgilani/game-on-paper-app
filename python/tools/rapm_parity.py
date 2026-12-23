"""Read-only parity gate for NCAA league RAPM, including standard errors."""

import argparse
from collections import Counter
import json
import math

import polars as pl
import requests

from tools.nfl_usage import LIMIT, REPO, ContractError, ReleaseChanged, Row, api, download, metadata, same, stamps, timestamp

BASE = {"season", "player_id", "person_id", "player", "team", "estimand", "off_poss", "def_poss", "orapm", "drapm", "rapm_net"}
ERRORS = {"orapm_se", "drapm_se", "rapm_net_se"}


def players(rows: list[Row], season: int, columns: set[str]) -> dict[str, Row]:
    result: dict[str, Row] = {}
    for row in rows:
        if not isinstance(row, dict) or row.keys() != columns:
            raise ContractError("unexpected RAPM schema")
        key = row["player_id"]
        if not isinstance(key, str) or not key.strip() or key in result:
            raise ContractError("missing or duplicate player ID")
        if type(row["season"]) is not int or row["season"] != season or row["estimand"] != "league":
            raise ContractError("wrong season or estimand")
        for name in ("off_poss", "def_poss"):
            if type(row[name]) is not int or row[name] < 0:
                raise ContractError("invalid possession count")
        for name in {"orapm", "drapm", "rapm_net"} | (columns & ERRORS):
            value = row[name]
            if season < 2027 and name in ERRORS and value is None:
                continue
            if type(value) not in (float, int) or not math.isfinite(value) or (name in ERRORS and value < 0):
                raise ContractError("invalid RAPM or standard error")
        result[key] = row
    return result


def compare(release: list[Row], page: Row, season: int) -> Row:
    if not isinstance(page, dict):
        raise ContractError("invalid RAPM response")
    data = page.get("data")
    if not isinstance(data, list) or page.get("next", True) is not None:
        raise ContractError("incomplete RAPM response")
    if type(page.get("count")) is not int or page["count"] != len(data):
        raise ContractError("incomplete RAPM response")
    if not 0 < len(release) < LIMIT or len(data) >= LIMIT:
        raise ContractError("empty release or truncated season")
    if not isinstance(release[0], dict) or (data and not isinstance(data[0], dict)):
        raise ContractError("invalid RAPM row")
    columns = set(release[0])
    if columns != BASE | ERRORS and (season >= 2027 or columns != BASE):
        raise ContractError("missing or unknown release columns")
    expected = players(release, season, columns)
    # Older files predate the three error columns. A unified table may return them as null.
    served_columns = set(data[0]) if data else columns
    if served_columns != columns and not (columns == BASE and served_columns == BASE | ERRORS):
        raise ContractError("served schema differs from release")
    served = players(data, season, served_columns)
    changes: Counter[str] = Counter()
    for key in expected.keys() & served.keys():
        for column in served_columns:
            if not same(expected[key].get(column), served[key][column]):
                changes[column] += 1
    missing = len(expected.keys() - served.keys())
    extra = len(served.keys() - expected.keys())
    return {"season": season, "release": len(expected), "served": len(served), "columns": len(columns),
            "missing": missing, "extra": extra, "differences": dict(sorted(changes.items())),
            "passed": not (changes or missing or extra)}


def check(league: str, season: int) -> Row:
    tag = f"ncaa_{league}_rapm"
    name = f"{tag}_{season}.parquet"
    table = f"{league}.ncaa_rapm"
    before = stamps().get(table)
    if not timestamp(before):
        raise ContractError("missing RAPM ingestion stamp")
    asset = metadata(tag, name)
    payload = download(f"https://github.com/{REPO}/releases/download/{tag}/{name}", asset)
    rows = pl.read_parquet(payload, n_rows=LIMIT).to_dicts()
    result = compare(rows, api(f"{league}/ncaa_rapm?season={season}&estimand=league&limit={LIMIT}"), season)
    if metadata(tag, name)["digest"] != asset["digest"] or stamps().get(table) != before:
        raise ReleaseChanged("release or ingestion changed during comparison")
    return {**result, "table": table, "digest": asset["digest"], "ingested_at": before}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("league", choices=("mbb", "wbb"))
    parser.add_argument("season", type=int)
    args = parser.parse_args()
    try:
        result = check(args.league, args.season)
    except (KeyError, ValueError, TypeError, OSError, ContractError, requests.RequestException, pl.exceptions.PolarsError) as error:
        print(json.dumps({"passed": False, "error": str(error) if isinstance(error, ContractError) else type(error).__name__}))
        return 2
    print(json.dumps(result))
    return int(not result["passed"])


if __name__ == "__main__":
    raise SystemExit(main())
