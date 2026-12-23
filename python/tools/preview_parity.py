"""Compare whole football preview seasons before removing the release fallback.

Run python -m tools.preview_parity with SDV_AUTH_TOKEN. Public digests, counts
and field names only. A missing API route or changed release fails the check.
"""

import json
from collections import Counter

import polars as pl

from tools.nfl_usage import LIMIT, REPO, ContractError, ReleaseChanged, Row, api, download, metadata, same

# Keep these controls after deleting each corresponding processor panel.
PRODUCTS = (
    ("cfb/player_war", "cfb_player_war", "player_id", (2025, 2026)),
    ("nfl/adjusted_breakdowns", "adjusted_breakdowns", "team_id", (1999, 2025, 2026)),
    ("nfl/special_teams_phase", "special_teams_phase", "team_id", (1999, 2025, 2026)),
)


def index(rows: list[Row], key: str, season: int) -> dict[str, Row]:
    result = {}
    for row in rows:
        identity = str(row[key])
        if row["season"] != season or not identity.isdecimal() or int(identity) <= 0 or identity in result:
            raise ContractError("invalid season or identity")
        result[identity] = row
    return result


def compare(release: list[Row], page: Row, key: str, season: int) -> Row:
    data = page["data"]
    if not isinstance(data, list) or page["next"] is not None or page["count"] != len(data):
        raise ContractError("incomplete serving response")
    if not 0 < len(release) < LIMIT or not 0 < len(data) < LIMIT:
        raise ContractError("empty or unbounded season")
    columns = release[0].keys()
    if any(row.keys() != columns for row in [*release, *data]):
        raise ContractError("different schema")
    source = index(release, key, season)
    served = index(data, key, season)
    changes: Counter[str] = Counter()
    for identity in source.keys() & served.keys():
        for field in columns:
            a, b = source[identity][field], served[identity][field]
            # Some integer IDs are serialized as strings to preserve precision.
            if field.endswith("_id") and type(a) is int and str(a) == b:
                continue
            if not same(a, b):
                changes[field] += 1
    missing, extra = len(source.keys() - served.keys()), len(served.keys() - source.keys())
    return {"rows": len(source), "columns": len(columns), "missing": missing, "extra": extra,
            "changes": dict(changes), "passed": not (missing or extra or changes)}


def check(path: str, prefix: str, key: str, season: int) -> Row:
    tag, filename = path.replace("/", "_"), f"{prefix}_{season}.parquet"
    asset = metadata(tag, filename)
    payload = download(f"https://github.com/{REPO}/releases/download/{tag}/{filename}", asset)
    release = pl.read_parquet(payload, n_rows=LIMIT).to_dicts()
    page = api(f"{path}?season={season}&limit={LIMIT}")
    result = compare(release, page, key, season)
    if metadata(tag, filename)["digest"] != asset["digest"]:
        raise ReleaseChanged("asset changed during comparison")
    return {**result, "digest": asset["digest"]}


def main() -> int:
    passed = True
    report: Row
    for path, prefix, key, seasons in PRODUCTS:
        for season in seasons:
            try:
                report = check(path, prefix, key, season)
            except ContractError as exc:
                report = {"passed": False, "error": str(exc)}
            except (OSError, KeyError, TypeError, ValueError, pl.exceptions.PolarsError) as exc:
                report = {"passed": False, "error": type(exc).__name__}
            print(json.dumps({"table": path, "season": season, **report}))
            passed = passed and report["passed"] is True
    return int(not passed)


if __name__ == "__main__":
    raise SystemExit(main())
