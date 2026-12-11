"""Per-league processor fingerprint for the R2 settled-final copies (deploy.yml, deploy-api).

Run inside the built API image. It hashes the installed sportsdataverse package minus the subpackages of other sports,
so a sportsdataverse-py merge confined to, say, basketball/ or mbb/ leaves the football copies fresh. deploy.yml joins
each hash with the python/ git tree (which holds CACHE_GENERATION), `<python tree>-<this hash>`, and the Worker checks a
copy's customMetadata.processor against it (astro/src/resources/python.ts settledProcessor).

Prints {"cfb": "<sha12>", "nfl": "<sha12>"} (resources/python.ts PACK_LEAGUES).

Which top-level subpackage belongs to which sport is read off its directory name below. A name not listed counts as
shared and is hashed for every league: a new league's folder can only mark copies stale until it is listed, never
leave a changed processor looking fresh. Top-level modules (`_espn_basketball_pbp.py`, ...) are always hashed: football
code imports some of them.
"""

from __future__ import annotations

import hashlib
import json
import sys
from importlib.util import find_spec
from pathlib import Path

SPORTS = {
    "football": {"football", "cfb", "nfl"},
    "basketball": {
        "basketball",
        "mbb",
        "wbb",
        "nba",
        "wnba",
        "nbagl",
        "nbl",
        "euroleague",
        "fiba",
    },
    "baseball": {"baseball", "mlb"},
    "hockey": {"hockey", "nhl", "pwhl", "hockeytech"},
    "soccer": {"soccer"},
    "golf": {"golf"},
    "f1": {"f1"},
    "cricket": {"cricket"},
    "lacrosse": {"lacrosse"},
}
# families of league folders: nbasl_ca, nbasl_gs, ...; olympics_mbk, olympics_wbk
PREFIXES = {"nbasl_": "basketball", "olympics_": "basketball"}
LEAGUE_SPORT = {"cfb": "football", "nfl": "football"}


def sport_of(name: str) -> str | None:
    """The sport a top-level subpackage belongs to, or None when it is shared (or not known yet)."""
    for sport, names in SPORTS.items():
        if name in names:
            return sport
    return next(
        (sport for prefix, sport in PREFIXES.items() if name.startswith(prefix)), None
    )


def excluded(pkg_root: Path, league: str) -> list[str]:
    """The top-level subpackages of other sports than this league's: left out of its fingerprint."""
    own = LEAGUE_SPORT[league]
    return sorted(
        p.name
        for p in pkg_root.iterdir()
        if p.is_dir() and (s := sport_of(p.name)) is not None and s != own
    )


def fingerprint(pkg_root: Path, league: str) -> str:
    """sha256 over every installed file's path and content, minus other sports' subpackages and bytecode."""
    skip = set(excluded(pkg_root, league))
    h = hashlib.sha256()
    files = (p for p in pkg_root.rglob("*") if p.is_file())
    for rel, p in sorted((p.relative_to(pkg_root).as_posix(), p) for p in files):
        parts = rel.split("/")
        if parts[0] in skip or "__pycache__" in parts or rel.endswith((".pyc", ".pyo")):
            continue
        h.update(f"{rel}\0{hashlib.sha256(p.read_bytes()).hexdigest()}\n".encode())
    return h.hexdigest()[:12]


def package_root() -> Path:
    # find_spec locates the package without importing it (its __init__ imports every league)
    spec = find_spec("sportsdataverse")
    if spec is None or not spec.submodule_search_locations:
        raise SystemExit("sportsdataverse is not installed")
    return Path(next(iter(spec.submodule_search_locations)))


def main(argv: list[str]) -> int:
    root = Path(argv[1]) if len(argv) > 1 else package_root()
    out = {league: fingerprint(root, league) for league in LEAGUE_SPORT}
    for league in LEAGUE_SPORT:
        print(
            f"{league}: leaves out {', '.join(excluded(root, league)) or 'nothing'}",
            file=sys.stderr,
        )
    shared = sorted(
        p.name
        for p in root.iterdir()
        if p.is_dir() and sport_of(p.name) is None and p.name != "__pycache__"
    )
    print(f"hashed for every league: {', '.join(shared)}", file=sys.stderr)
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
