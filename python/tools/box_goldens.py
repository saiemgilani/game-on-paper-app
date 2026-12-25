"""Saved outputs of the game-page box functions, to prove a rewrite of them changes nothing.

``tests/test_box_goldens.py`` compares today's output with the saved one, value for value. From ``python/``:

    PYTHON_HTTP_TOKEN=x uv run --locked python -m tools.box_goldens           # save the outputs again
    PYTHON_HTTP_TOKEN=x uv run --locked python -m tools.box_goldens --plays   # and the football plays they read

Save again only when an output is meant to change, and say in the pull request which values moved
and why. A rewrite that is meant to be equal never needs it.

The football functions read a saved plays frame, so a new EPA or win probability model (the NFL's are
downloaded at run time) does not reach them. Basketball starts from the committed ESPN summary, because
``game_page_frames`` is the whole computation.
"""

import argparse
import gzip
import importlib
import json
import math
from importlib.metadata import distribution
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import orjson
import polars as pl
from sportsdataverse.cfb import cfb_situational_stats as situational_stats
from sportsdataverse.nba.nba_game_page import game_page_frames

import span_box
from football_pipeline import _SPAN_KEYS
from tests.test_usage_box_route import GAMES as FOOTBALL
from tests.test_usage_box_route import PROCESSORS

FIXTURES = Path(__file__).parents[1] / "tests" / "fixtures"
GOLDENS = FIXTURES / "box_goldens"
BASKETBALL = {"nba": 401585607, "wnba": 401736325, "mbb": 401820775, "wbb": 401856459}
LEAGUES = (*FOOTBALL, *BASKETBALL)


def _plays_path(league: str) -> Path:
    return GOLDENS / f"{league}_{FOOTBALL[league]}.plays.parquet"


def golden_path(league: str) -> Path:
    return GOLDENS / f"{league}_{({**FOOTBALL, **BASKETBALL})[league]}.json.gz"


def _football_game(league: str):
    """The game as fetched, before any model runs."""
    cls, fetch = PROCESSORS[league]
    game = cls(gameId=FOOTBALL[league])
    getattr(game, fetch)()
    return game


def _football(league: str) -> dict:
    game = _football_game(league)
    game.plays_frame = plays = pl.read_parquet(_plays_path(league))
    home, away = plays["homeTeamId"][0], plays["awayTeamId"][0]
    windows = {key: span_box.parse_span(key)[1] for key in _SPAN_KEYS}
    return {
        "all_span_boxes": span_box.all_span_boxes(game),
        "non_garbage_box": span_box.non_garbage_box(game),
        "situational_stats": situational_stats.create_situational_stats(plays, home, away),
        "situational_stats_windows": {
            key: situational_stats.create_situational_stats(plays, home, away, window_expr=expr)
            for key, expr in windows.items()
        },
    }


def _basketball(league: str) -> dict:
    game_id = BASKETBALL[league]
    module = importlib.import_module(f"sportsdataverse.{league}.{league}_pbp")
    with gzip.open(FIXTURES / f"{league}_summary_{game_id}.json.gz", "rt", encoding="utf-8") as fh:
        response = SimpleNamespace(json=lambda payload=json.load(fh): payload)
    with mock.patch.object(module, "download", return_value=response):
        summary = getattr(module, f"espn_{league}_pbp")(game_id, raw=True)
    frames = game_page_frames(getattr(module, f"helper_{league}_pbp")(game_id, summary), league=league)
    return {k: v.to_dicts() if isinstance(v, pl.DataFrame) else v for k, v in frames.items()}


def _plain(value):
    """What orjson has no type for, as the app's own response encoder writes it."""
    if hasattr(value, "tolist"):
        return value.tolist()
    raise TypeError(type(value).__name__)


def compute(league: str) -> dict:
    """The league's outputs as the page's JSON holds them."""
    out = _football(league) if league in FOOTBALL else _basketball(league)
    return orjson.loads(orjson.dumps(out, default=_plain, option=orjson.OPT_SERIALIZE_NUMPY | orjson.OPT_NON_STR_KEYS))


def saved(league: str) -> dict:
    return orjson.loads(gzip.decompress(golden_path(league).read_bytes()))


def differences(old, new, path: str = "") -> list[str]:
    """Every place the two differ. Floats may differ in the last digits: a sum taken in another order does."""
    if isinstance(old, dict) and isinstance(new, dict):
        out = [f"{path}.{k}: missing" for k in old.keys() - new.keys()]
        out += [f"{path}.{k}: new" for k in new.keys() - old.keys()]
        return out + [d for k in old if k in new for d in differences(old[k], new[k], f"{path}.{k}")]
    if isinstance(old, list) and isinstance(new, list):
        if len(old) != len(new):
            return [f"{path}: {len(old)} rows, now {len(new)}"]
        return [d for i, (a, b) in enumerate(zip(old, new)) for d in differences(a, b, f"{path}[{i}]")]
    if isinstance(old, float) and isinstance(new, float):
        return [] if math.isclose(old, new, rel_tol=1e-9, abs_tol=1e-9) else [f"{path}: {old!r}, now {new!r}"]
    return [] if type(old) is type(new) and old == new else [f"{path}: {old!r}, now {new!r}"]


def installed_sha() -> str:
    return json.loads(distribution("sportsdataverse").read_text("direct_url.json") or "")["vcs_info"]["commit_id"]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--plays", action="store_true", help="also save the football plays frames again")
    args = parser.parse_args()
    GOLDENS.mkdir(exist_ok=True)
    for league in LEAGUES:
        if args.plays and league in FOOTBALL:
            game = _football_game(league)
            game.run_processing_pipeline()
            game.plays_frame.write_parquet(_plays_path(league), compression_level=19)
        golden_path(league).write_bytes(gzip.compress(orjson.dumps(compute(league)), 9, mtime=0))
        print(golden_path(league).name, golden_path(league).stat().st_size)
    (GOLDENS / "sdv_py_sha.txt").write_text(installed_sha() + "\n")


if __name__ == "__main__":
    main()
