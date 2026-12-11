"""Per-league processor fingerprint for the R2 settled-final copies (deploy.yml, deploy-api).

Run inside the built API image. For each pack league it hashes only the sportsdataverse files that league's /process
can run: the import closure of the modules app.py's /<league>/<id>/process imports (ROOTS), plus the data files
(models, parquet) beside them, plus every installed distribution's version (the image re-locks sportsdataverse, which
can move polars, xgboost, ...). A sportsdataverse-py merge outside that closure (another sport, a shared module football
never imports) leaves the copies fresh. deploy.yml joins each hash with the python/ git tree (which holds
CACHE_GENERATION), `<python tree>-<this hash>`, and the Worker checks a copy's customMetadata.processor against it
(astro/src/resources/python.ts settledProcessor).

Prints {"cfb": "<sha12>", "nfl": "<sha12>"} (resources/python.ts PACK_LEAGUES).

The closure, read with `ast` (never by importing: the package's __init__ imports every league):
- every module-level import, in every module reached, and the packages each import runs first (a.b.c runs a and a.b);
- in the football folders (FOLLOW_ALL), function-level imports too: the processing code imports lazily;
- not sportsdataverse/__init__.py's own imports (it star-imports every league); its file is not hashed either;
- not the lazy imports in KNOWN_OFF_PATH, which /process never runs.
A function-level import in a shared module is not followed: a change it would bring in reaches football only through a
module football calls, whose own file is hashed. python/tests/test_processor_fingerprint.py holds ROOTS to app.py.
"""

from __future__ import annotations

import ast
import hashlib
import json
import sys
from importlib.metadata import distributions
from importlib.util import find_spec
from pathlib import Path

PKG = "sportsdataverse"
# what app.py's football /process imports from sportsdataverse (ESPN path: settled copies never carry a ?source=):
# the league's PlayProcess, the drive and situational boxes (cfb modules, both leagues), span_box's garbage-time flag,
# qa's validate_game and errors; cfb also its roster fetch
_SHARED_ROOTS = [
    f"{PKG}.errors",
    f"{PKG}.cfb.cfb_drive_summary",
    f"{PKG}.cfb.cfb_situational_stats",
    f"{PKG}.cfb.cfb_opponent_adjust",
    f"{PKG}.validation",
]
ROOTS = {
    "cfb": [f"{PKG}.cfb", f"{PKG}.cfb.cfb_game_rosters", *_SHARED_ROOTS],
    "nfl": [f"{PKG}.nfl", *_SHARED_ROOTS],
}
# top-level folders whose function-level imports are followed too
FOLLOW_ALL = {"cfb", "nfl", "football"}
# (importing module prefix, imported module prefix) never run by /process: the NCAA browser transport cfb/ncaa_pbp
# borrows from mbb
KNOWN_OFF_PATH = {(f"{PKG}.cfb.ncaa_pbp", f"{PKG}.mbb")}


def module_file(pkg_root: Path, module: str) -> Path | None:
    """sportsdataverse.a.b -> a/b/__init__.py or a/b.py under pkg_root; None for a name that is not a module."""
    parts = module.split(".")[1:]
    base = pkg_root.joinpath(*parts)
    if (base / "__init__.py").is_file():
        return base / "__init__.py"
    if parts and base.with_suffix(".py").is_file():
        return base.with_suffix(".py")
    return None


def _nodes(tree: ast.Module, everywhere: bool):
    if everywhere:
        yield from ast.walk(tree)
        return
    stack = list(tree.body)
    while stack:
        node = stack.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            continue
        yield node
        stack.extend(ast.iter_child_nodes(node))


def imported_modules(
    source: str, module: str, is_package: bool, everywhere: bool
) -> set[str]:
    """The dotted sportsdataverse names a module imports: absolute, relative (resolved against `module`), each name of
    `from x import a, b` as a possible submodule, and `import_module("sportsdataverse.x")`-style strings. Module-level
    only unless `everywhere`. A docstring is not an import."""
    package = module.split(".") if is_package else module.split(".")[:-1]
    out: set[str] = set()
    for node in _nodes(ast.parse(source), everywhere):
        if isinstance(node, ast.Import):
            out.update(a.name for a in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                if node.level - 1 > len(package):
                    continue
                base = ".".join(
                    [
                        *package[: len(package) - (node.level - 1)],
                        *([node.module] if node.module else []),
                    ]
                )
            else:
                base = node.module or ""
            out.add(base)
            out.update(f"{base}.{a.name}" for a in node.names if a.name != "*")
        elif (
            isinstance(node, ast.Constant)
            and isinstance(node.value, str)
            and node.value.startswith(f"{PKG}.")
        ):
            if all(p.isidentifier() for p in node.value.split(".")):
                out.add(node.value)
    return {m for m in out if m.split(".")[0] == PKG and m != PKG}


def closure(pkg_root: Path, league: str) -> dict[str, Path]:
    """Every sportsdataverse module the league's /process can import, with its file."""
    seen: dict[str, Path] = {}
    todo = list(ROOTS[league])
    while todo:
        parts = todo.pop().split(".")
        for i in range(
            2, len(parts) + 1
        ):  # a.b.c runs a.b first; never the top-level package's __init__
            module = ".".join(parts[:i])
            if module in seen or (f := module_file(pkg_root, module)) is None:
                continue
            seen[module] = f
            names = imported_modules(
                f.read_text(encoding="utf-8"),
                module,
                f.name == "__init__.py",
                parts[1] in FOLLOW_ALL,
            )
            todo.extend(
                n
                for n in names
                if not any(
                    module.startswith(a) and n.startswith(b) for a, b in KNOWN_OFF_PATH
                )
            )
    return seen


def hashed_files(pkg_root: Path, league: str) -> list[str]:
    """The closure's files, plus the data files beside them: every non-.py file under a closure module's folder, down to
    (not into) a subfolder that is a package of its own; none for a top-level module. Paths relative to pkg_root, sorted."""
    files = set()
    for f in closure(pkg_root, league).values():
        files.add(f)
        stack = [f.parent] if f.parent != pkg_root else []  # a top-level module: no folder of its own
        while stack:
            d = stack.pop()
            for p in d.iterdir():
                if (
                    p.is_dir()
                    and p.name != "__pycache__"
                    and not (p / "__init__.py").exists()
                ):
                    stack.append(p)
                elif p.is_file() and p.suffix not in (".py", ".pyc", ".pyo"):
                    files.add(p)
    return sorted(p.relative_to(pkg_root).as_posix() for p in files)


def dependencies() -> str:
    """Every installed distribution but sportsdataverse (its files are hashed), `name==version` a line."""
    pins = {(d.metadata["Name"] or "").lower(): d.version for d in distributions()}
    return "".join(f"{n}=={v}\n" for n, v in sorted(pins.items()) if n and n != PKG)


def fingerprint(pkg_root: Path, league: str, deps: str = "") -> str:
    """sha256 over the league's hashed files (path and content) and deps."""
    h = hashlib.sha256(deps.encode())
    for rel in hashed_files(pkg_root, league):
        h.update(
            f"{rel}\0{hashlib.sha256((pkg_root / rel).read_bytes()).hexdigest()}\n".encode()
        )
    return h.hexdigest()[:12]


def package_root() -> Path:
    # find_spec locates the package without importing it (its __init__ imports every league)
    spec = find_spec(PKG)
    if spec is None or not spec.submodule_search_locations:
        raise SystemExit("sportsdataverse is not installed")
    return Path(next(iter(spec.submodule_search_locations)))


def main(argv: list[str]) -> int:
    root = Path(argv[1]) if len(argv) > 1 else package_root()
    deps = dependencies()
    out = {league: fingerprint(root, league, deps) for league in ROOTS}
    for league in ROOTS:
        files = hashed_files(root, league)
        tops = sorted({f.split("/")[0] for f in files})
        print(f"{league}: {len(files)} files under {', '.join(tops)}", file=sys.stderr)
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
