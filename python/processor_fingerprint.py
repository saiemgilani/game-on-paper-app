"""Per-league processor fingerprint for the R2 settled-final copies (deploy.yml, deploy-api).

Run inside the built API image. It hashes the installed sportsdataverse package minus the subpackages of other sports,
plus every installed distribution's version (the image re-locks sportsdataverse, which can move polars, xgboost, ...),
so a sportsdataverse-py merge confined to, say, basketball/ or mbb/ leaves the football copies fresh. deploy.yml joins
each hash with the python/ git tree (which holds CACHE_GENERATION), `<python tree>-<this hash>`, and the Worker checks a
copy's customMetadata.processor against it (astro/src/resources/python.ts settledProcessor).

Prints {"cfb": "<sha12>", "nfl": "<sha12>"} (resources/python.ts PACK_LEAGUES).

Which top-level subpackage belongs to which sport is read off its directory name below. A name not listed counts as
shared and is hashed for every league: a new league's folder can only mark copies stale until it is listed, never
leave a changed processor looking fresh. Top-level modules (`_espn_basketball_pbp.py`, ...) are always hashed: football
code imports some of them. A football file that imports another sport's subpackage puts that subpackage back in the
hash unless the import is listed in KNOWN_CROSS_IMPORTS (off the /process path); deploy logs each one.
"""

from __future__ import annotations

import ast
import hashlib
import json
import re
import sys
from importlib.metadata import distributions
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
# football imports of another sport's subpackage that stay left out: the NCAA browser transport cfb/ncaa_pbp borrows from
# mbb (a lazy import), off the ESPN /process path GoP runs. Any other is hashed (excluded) until it is listed here.
KNOWN_CROSS_IMPORTS = {"cfb/ncaa_pbp/fetch.py -> mbb"}


def sport_of(name: str) -> str | None:
    """The sport a top-level subpackage belongs to, or None when it is shared (or not known yet)."""
    for sport, names in SPORTS.items():
        if name in names:
            return sport
    return next(
        (sport for prefix, sport in PREFIXES.items() if name.startswith(prefix)), None
    )


def other_sports(pkg_root: Path, league: str) -> list[str]:
    """The top-level subpackages of other sports than this league's."""
    own = LEAGUE_SPORT[league]
    return sorted(
        p.name
        for p in pkg_root.iterdir()
        if p.is_dir() and (s := sport_of(p.name)) is not None and s != own
    )


def excluded(pkg_root: Path, league: str) -> list[str]:
    """Other sports' subpackages left out of this league's fingerprint: all but those its own code imports outside
    KNOWN_CROSS_IMPORTS, which are hashed (a change there could reach this league's processing)."""
    reached = {line.rsplit(" -> ", 1)[1] for line in cross_imports(pkg_root, league) if line not in KNOWN_CROSS_IMPORTS}
    return [name for name in other_sports(pkg_root, league) if name not in reached]


def cross_imports(pkg_root: Path, league: str) -> list[str]:
    """`cfb/x.py -> mbb`: a file of this league's sport importing another sport's subpackage."""
    skip = set(other_sports(pkg_root, league))
    own = [
        p
        for p in pkg_root.iterdir()
        if p.is_dir() and sport_of(p.name) == LEAGUE_SPORT[league]
    ]
    found = set()
    for d in own:
        for f in d.rglob("*.py"):
            rel = f.relative_to(pkg_root)
            for name in imported_subpackages(f.read_text(encoding="utf-8"), rel.parts[:-1]) & skip:
                found.add(f"{rel.as_posix()} -> {name}")
    return sorted(found)


def imported_subpackages(source: str, package: tuple[str, ...]) -> set[str]:
    """The top-level sportsdataverse subpackages a module imports: absolute, relative (`from ..mbb import x`, resolved
    against its `package` path), several per statement, and `import_module("sportsdataverse.mbb")`-style strings.
    A docstring's `:mod:` reference or Example is not an import."""
    names: set[str] = set()

    def add(dotted: list[str], aliases: list[str]) -> None:
        # dotted: the full module path under sportsdataverse; empty means `from sportsdataverse import a, b`
        names.update(dotted[:1] or aliases)

    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            for a in node.names:
                parts = a.name.split(".")
                if parts[0] == "sportsdataverse" and len(parts) > 1:
                    add(parts[1:], [])
        elif isinstance(node, ast.ImportFrom):
            aliases = [a.name for a in node.names]
            module = node.module.split(".") if node.module else []
            if node.level == 0:
                if module[:1] == ["sportsdataverse"]:
                    add(module[1:], aliases)
            elif node.level - 1 <= len(package):
                add([*package[: len(package) - (node.level - 1)], *module], aliases)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            if m := re.fullmatch(r"sportsdataverse\.(\w+)(?:\.[\w.]*)?", node.value):
                names.add(m[1])
    return names


def dependencies() -> str:
    """Every installed distribution but sportsdataverse (its files are hashed), `name==version` a line."""
    pins = {(d.metadata["Name"] or "").lower(): d.version for d in distributions()}
    return "".join(
        f"{n}=={v}\n" for n, v in sorted(pins.items()) if n and n != "sportsdataverse"
    )


def fingerprint(pkg_root: Path, league: str, deps: str = "") -> str:
    """sha256 over every installed file's path and content, minus other sports' subpackages and bytecode, and deps."""
    skip = set(excluded(pkg_root, league))
    h = hashlib.sha256(deps.encode())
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
    deps = dependencies()
    out = {league: fingerprint(root, league, deps) for league in LEAGUE_SPORT}
    for league in LEAGUE_SPORT:
        print(
            f"{league}: leaves out {', '.join(excluded(root, league)) or 'nothing'}",
            file=sys.stderr,
        )
        for line in cross_imports(root, league):
            kept = "left out (known)" if line in KNOWN_CROSS_IMPORTS else "hashed: not in KNOWN_CROSS_IMPORTS"
            print(f"{league}: imports another sport: {line}, {kept}", file=sys.stderr)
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
