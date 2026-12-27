"""Read-only comparison of published game identities with the Data API.

Run from python/ with python -m tools.source_trace. Includes preseason rows
to trace the whole upload. This does not certify games against a schedule.
"""

import json
import math
from collections import Counter

import polars as pl
import requests
from urllib3.exceptions import HTTPError as TransportError

from tools.nfl_usage import (
    LIMIT, REPO, ContractError, Row, ServingHTTPError, api, download, metadata, stamps, timestamp,
)

# Explicit public controls only. No credentials follow the release download.
CREDITS = "nfl/adv_player_usage"
COLUMNS = {
    CREDITS: ("season_type", "pos_team_id", "player_id", "opportunities", "touches"),
    "cfb/game_locations": (
        "team_id", "opponent_id", "is_home", "neutral_site", "dist_from_home_km",
        "tz_shift_from_home", "rest_days", "travel_km", "tz_shift",
    ),
    "mbb/ncaa_tournament_games": ("winner_score", "loser_score"),
    "wbb/ncaa_tournament_games": ("winner_score", "loser_score"),
}
CONTROLS = (
    (CREDITS, 2026, "espn_nfl_adv_player_usage", "adv_player_usage_2026.parquet"),
    *(("cfb/game_locations", year, "game_locations", f"cfb_game_locations_{year}.parquet")
      for year in (2025, 2026)),
    *((f"{lg}/ncaa_tournament_games", 2026, "ncaa_tournament_games", f"{lg}_ncaa_tournament_games.parquet")
      for lg in ("mbb", "wbb")),
)


def signatures(rows: list[Row], source: str, season: int) -> Counter[tuple]:
    result: Counter[tuple] = Counter()
    for row in rows:
        if row["season"] != season or type(row["season"]) is not int:
            raise ContractError("unexpected season")
        fields = []
        for name in ("game_id", *COLUMNS[source]):
            value = row[name]
            if name in ("is_home", "neutral_site"):
                if type(value) is not bool:
                    raise ContractError("invalid home or neutral designation")
                fields.append(value)
                continue
            if name in ("dist_from_home_km", "tz_shift_from_home", "travel_km", "tz_shift"):
                # Missing geocodes are not zero miles. Time-zone shifts can be negative.
                if value is not None and (
                    type(value) not in (float, int) or not math.isfinite(value)
                    or (name.endswith("_km") and value < 0)
                ):
                    raise ContractError("invalid travel measurement")
                fields.append(value)
                continue
            if name in ("player_id", "rest_days") and value is None:
                fields.append(None)  # retain unassigned credits, including their multiplicity
                continue
            if name.endswith("_id"):
                if not str(value).isascii() or not str(value).isdigit() or int(value) <= 0:
                    raise ContractError("invalid identity")
                value = int(value)
            if type(value) is not int or value < 0:
                raise ContractError("invalid count")
            fields.append(value)
        result[tuple(fields)] += 1
    return result


def compare(release: Counter[tuple], page: Row, source: str, season: int) -> Row:
    rows = page["data"]
    if (not isinstance(rows, list) or len(rows) >= LIMIT or type(page["count"]) is not int
            or page["count"] != len(rows) or page["next"] is not None):
        raise ContractError("incomplete serving response")
    served = signatures(rows, source, season)
    released, visible = {key[0] for key in release}, {key[0] for key in served}
    missing = sorted(released - visible)
    changed = sorted({key[0] for key in release.keys() | served.keys() if release[key] != served[key]}
                     & released & visible)
    return {
        "servedRows": len(rows), "releaseOnlyRows": (release - served).total(),
        "servedOnlyRows": (served - release).total(), "missingGames": len(missing),
        "firstMissingGames": missing[:16], "changedGames": len(changed),
        "firstChangedGames": changed[:16], "passed": bool(release) and release == served,
    }


def trace(source: str, season: int, tag: str, filename: str) -> Row:
    asset = metadata(tag, filename)
    if not timestamp(asset["updated_at"]):
        raise ContractError("invalid release timestamp")
    payload = download(f"https://github.com/{REPO}/releases/download/{tag}/{filename}", asset)
    columns = ["season", "game_id", *COLUMNS[source]]
    frame = pl.read_parquet(payload, columns=columns, n_rows=LIMIT)
    if not 0 < frame.height < LIMIT:
        raise ContractError("empty or unbounded release")
    if tag == "ncaa_tournament_games":  # one multi-season asset per league
        frame = frame.filter(pl.col("season") == season)
    release = signatures(frame.to_dicts(), source, season)
    if not release:
        raise ContractError("release lacks requested season")

    dataset = source.replace("/", ".")
    before = stamps().get(dataset)
    result: Row
    try:
        page = api(f"{source}?season={season}&select={','.join(columns)}&limit={LIMIT}")
        result = compare(release, page, source, season)
    except ServingHTTPError as exc:
        result = {"passed": False, "error": str(exc)}
    except (KeyError, TypeError, ValueError, requests.RequestException, TransportError) as exc:
        # The release is still useful evidence after a failed serving read.
        # Avoid returning the exception string, which can contain request details.
        result = {"passed": False, "error": type(exc).__name__}
    after = stamps().get(dataset)
    if metadata(tag, filename)["digest"] != asset["digest"] or before != after:
        raise ContractError("source changed during comparison")
    if not timestamp(after):
        result.update(passed=False, ingested=None, metadata="unverified")
    else:
        result["ingested"] = after
    return dict(result, releaseRows=frame.height, digest=asset["digest"], published=asset["updated_at"])


def main() -> int:
    passed = True
    for source, season, tag, filename in CONTROLS:
        try:
            result = trace(source, season, tag, filename)
        except ContractError as exc:
            result = {"passed": False, "error": str(exc)}
        # A raw read can raise urllib3 errors outside the requests wrapper.
        except (KeyError, TypeError, ValueError, requests.RequestException, TransportError, pl.exceptions.PolarsError) as exc:
            result = {"passed": False, "error": type(exc).__name__}
        print(json.dumps({"source": source, "season": season, **result}))
        passed = passed and result["passed"]
    return int(not passed)


if __name__ == "__main__":
    raise SystemExit(main())
