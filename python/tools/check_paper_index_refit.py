"""Read-only CFB refit preflight for #574. Run from python/ with SDV_AUTH_TOKEN.

uv run --locked python -m tools.check_paper_index_refit --season 2026

Exit 1 means wait, exit 2 means unavailable evidence. Once the producer confirms
the final republish, repeat with --confirmed-release <the reviewed identity>.
This tool does not run the trainer, download play-by-play or move any pins.
"""

import argparse
from datetime import datetime
import json
import os
import urllib.error
import urllib.parse
import urllib.request

from tools.fit_paper_index import SPLITS, _release_assets

LIMIT = 10000


def schedule(season: int) -> list[dict]:
    params = urllib.parse.urlencode({
        "season": season,
        "select": "game_id,notes,completed,start_date,season_type_id,status",
        "limit": LIMIT,
    })
    request = urllib.request.Request(
        "https://data.sportsdataverse.org/v1/cfb/schedule?" + params,
        headers={"Authorization": "Bearer " + os.environ["SDV_AUTH_TOKEN"]},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        rows = json.load(response)["data"]
    if not isinstance(rows, list) or not rows or len(rows) >= LIMIT or not all(isinstance(row, dict) for row in rows):
        raise ValueError("Missing or truncated CFB schedule")
    return rows


def check(season: int, games: list[dict], assets: dict[str, dict], confirmed: str | None) -> dict:
    """A tag or a new timestamp alone cannot prove the last batch was published."""
    finals = [
        g for g in games
        if g.get("season_type_id") == 3
        and str(g.get("notes")).startswith("College Football Playoff National Championship")
    ]
    blockers = []
    final = finals[0] if len(finals) == 1 else {}
    if final.get("completed") is not True or final.get("status") != "STATUS_FINAL":
        blockers.append("No unique completed CFP national championship")
    name = f"play_by_play_{season}.parquet"
    asset = assets.get(name)
    identity = None
    if not asset or not asset.get("updated_at") or asset.get("size", 0) <= 0:
        blockers.append(f"Missing release asset {name}")
    else:
        published = datetime.fromisoformat(asset["updated_at"])
        identity = f"{name}:{asset['size']}:{asset['updated_at']}"
        if final and published <= datetime.fromisoformat(final["start_date"]):
            blockers.append("Release predates the championship")
        if confirmed != identity:
            blockers.append("Confirm this exact release with the reprocessing owner")
    train, holdout = SPLITS["cfb"]
    if season not in holdout:
        blockers.append("Review the trainer split before fitting this season")
    return {
        "season": season, "championship_game": final.get("game_id"),
        "release": identity, "train": list(train), "holdout": list(holdout),
        "blockers": blockers, "ready_for_review": not blockers,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--season", type=int, required=True)
    parser.add_argument("--confirmed-release")
    args = parser.parse_args()
    try:
        result = check(args.season, schedule(args.season), _release_assets("cfb"), args.confirmed_release)
    except (KeyError, TypeError, ValueError, OSError) as exc:
        parser.exit(2, f"Refit evidence unavailable ({type(exc).__name__}). Check SDV_AUTH_TOKEN and the release.\n")
    print(json.dumps(result, indent=2))
    return int(not result["ready_for_review"])


if __name__ == "__main__":
    raise SystemExit(main())
