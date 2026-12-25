"""Which processor made a game's payload: one version for football, one for basketball.

The site keys its copies of the API's answers on these (``PROCESSOR_VERSION_FOOTBALL`` and ``PROCESSOR_VERSION_BASKETBALL``,
astro/src/resources/python.ts), so a deploy keeps every processed football game when only basketball, hockey or a test
changed. ``.github/workflows/deploy.yml`` asks the image it just tested: ``python -m processor_version``.

A version is a hash of what runs, read where it is installed: every sportsdataverse-py file except the sports in
``NOT_USED``, this folder's modules, assets and named queries, ``CACHE_GENERATION``, and the versions of Python and of
the installed packages. A new sportsdataverse-py folder counts until it is listed, so forgetting one costs a
re-process, never a stale page. ``tests/test_processor_version.py`` processes a real final in every league and fails if
one ran a file, or could import one, that its sport's version leaves out.

Not covered: models sportsdataverse-py downloads when it runs, and the Dockerfile itself. After republishing a model, bump
``CACHE_GENERATION``.
"""

import hashlib
import json
import platform
import re
from collections.abc import Iterator
from importlib.metadata import distributions
from pathlib import Path

import sportsdataverse

SDV = Path(sportsdataverse.__file__).parent
HERE = Path(__file__).parent
SPORTS = {"football": ("cfb", "nfl"), "basketball": ("nba", "wnba", "mbb", "wbb")}
_NEITHER = frozenset(
    "australian_football baseball boxing cricket f1 field_hockey golf hockey hockeytech lacrosse mlb mma nhl pwhl racing "
    "rugby rugby_league soccer tennis volleyball water_polo".split()
)
# sportsdataverse-py folders a sport's games never run
NOT_USED = {
    "football": _NEITHER | {"basketball", "mbb", "nba", "nbagl", "wbb", "wnba"},
    "basketball": _NEITHER | {"cfb", "football", "nfl"},
}


def sdv_files(sport: str) -> Iterator[Path]:
    for path in SDV.rglob("*"):
        parts = path.relative_to(SDV).parts
        if path.is_file() and parts[0] not in NOT_USED[sport] and "__pycache__" not in parts and path.suffix != ".pyc":
            yield path


def own_files() -> Iterator[Path]:
    yield from HERE.glob("*.py")
    yield HERE / "CACHE_GENERATION"
    for folder in ("assets", "sql/queries"):
        yield from (p for p in (HERE / folder).rglob("*") if p.is_file())


def packages() -> list[str]:
    """Installed packages by version. sportsdataverse-py is hashed file by file instead."""
    names = ((re.sub(r"[-_.]+", "-", d.metadata["Name"]).lower(), d.version) for d in distributions())
    return sorted({f"{name}=={version}" for name, version in names if name != "sportsdataverse"})


def version(sport: str) -> str:
    lines = [f"python=={platform.python_version()}", *packages()]
    for root, files in ((SDV, sdv_files(sport)), (HERE, own_files())):
        lines += sorted(
            f"{root.name if root is SDV else '.'}/{p.relative_to(root).as_posix()} {hashlib.sha256(p.read_bytes()).hexdigest()}"
            for p in files
        )
    return hashlib.sha256("\n".join(lines).encode()).hexdigest()[:12]


if __name__ == "__main__":
    print(json.dumps({sport: version(sport) for sport in SPORTS}))
