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
- every import, module-level or inside a function, in every module reached, and the packages each import runs first
  (a.b.c runs a and a.b): fail-closed, a new import is followed until it is listed as off the path;
- not a function-level import listed in KNOWN_OFF_PATH, into another sport's code a football /process never runs (the
  same import at module level is followed);
- sportsdataverse/__init__.py runs on every import: its body without the imports (thread setup, a polars extension
  type) is hashed, and the modules whose names that body uses (`_xgb`) are roots for every league. Its other imports
  only re-export functions for users (a star import per league, analytics, cache helpers) and are not followed: their
  module-level code would have to change shared state to reach /process.
python/tests/test_processor_fingerprint.py checks that the closure reaches every football import in python/*.py.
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
# qa's validate_game and errors; game_story's per-league stories (import_module strings); cfb also its roster fetch
_SHARED_ROOTS = [
    f"{PKG}.errors",
    f"{PKG}.cfb.cfb_drive_summary",
    f"{PKG}.cfb.cfb_situational_stats",
    f"{PKG}.cfb.cfb_opponent_adjust",
    f"{PKG}.validation",
]
ROOTS = {
    "cfb": [
        f"{PKG}.cfb",
        f"{PKG}.cfb.cfb_game_rosters",
        f"{PKG}.cfb.cfb_game_story",
        *_SHARED_ROOTS,
    ],
    "nfl": [f"{PKG}.nfl", f"{PKG}.nfl.nfl_game_story", *_SHARED_ROOTS],
}
# (importing module, imported module), each matched with its submodules: function-level imports into another sport's
# code inside functions a football /process never calls, or calls without changing its output. cfb/ncaa_pbp's NCAA
# browser transport borrows mbb's; dl_utils' ESPN proxy legs load mbb's ProxyBonanza pool (they pick a transport, not
# the payload); the shared ESPN parsers branch to golf's for golf; the crosswalk's basketball sources fetch basketball
# schedules and teams (football imports only its FetchTally and CrosswalkSourceError).
KNOWN_OFF_PATH = {
    (f"{PKG}.cfb.ncaa_pbp", f"{PKG}.mbb"),
    (f"{PKG}.dl_utils", f"{PKG}.mbb.mbb_ncaa_fetch"),
    (f"{PKG}._common_espn_parsers", f"{PKG}.golf"),
    *(
        (f"{PKG}._crosswalk_basketball_sources", f"{PKG}.{lg}")
        for lg in ("mbb", "nba", "wbb", "wnba")
    ),
}


def _under(name: str, prefix: str) -> bool:
    return name == prefix or name.startswith(prefix + ".")


def module_file(pkg_root: Path, module: str) -> Path | None:
    """sportsdataverse.a.b -> a/b/__init__.py or a/b.py under pkg_root; None for a name that is not a module."""
    parts = module.split(".")[1:]
    base = pkg_root.joinpath(*parts)
    if (base / "__init__.py").is_file():
        return base / "__init__.py"
    if parts and base.with_suffix(".py").is_file():
        return base.with_suffix(".py")
    return None


def _module_level(tree: ast.Module):
    """The nodes Python runs at import: everything but function bodies (a function's decorators and defaults run)."""
    stack = list(tree.body)
    while stack:
        node = stack.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            args = node.args
            stack.extend([*getattr(node, "decorator_list", []), *args.defaults, *filter(None, args.kw_defaults)])
            continue
        yield node
        stack.extend(ast.iter_child_nodes(node))


def imported_modules(
    source: str, module: str, is_package: bool, module_level_only: bool = False
) -> set[str]:
    """The dotted sportsdataverse names a module imports: absolute, relative (resolved against `module`), each name of
    `from x import a, b` as a possible submodule, and `import_module("sportsdataverse.x")`-style strings, module-level or
    (unless `module_level_only`) inside a function. A docstring is not an import."""
    package = module.split(".") if is_package else module.split(".")[:-1]
    tree = ast.parse(source)
    out: set[str] = set()
    for node in _module_level(tree) if module_level_only else ast.walk(tree):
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


def _init_bindings(tree: ast.Module) -> dict[str, list[str]]:
    """Name __init__.py binds by a named sportsdataverse import -> the modules it could come from (`from a import b`
    binds b from a, or the submodule a.b; `from . import b` is sportsdataverse.b)."""
    bound: dict[str, list[str]] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            module = ".".join(filter(None, [PKG if node.level == 1 else None, node.module]))
            if module.split(".")[0] == PKG and node.level <= 1:
                bound.update({a.asname or a.name: [module, f"{module}.{a.name}"] for a in node.names if a.name != "*"})
        elif isinstance(node, ast.Import):
            bound.update({a.asname or a.name.split(".")[0]: [a.name] for a in node.names if a.name.startswith(f"{PKG}.")})
    return bound


def _init_used(tree: ast.Module) -> set[str]:
    """The names __init__.py's body (imports aside) reads."""
    return {n.id for n in ast.walk(_NoImports().visit(tree)) if isinstance(n, ast.Name)}


def package_init_roots(pkg_root: Path) -> list[str]:
    """The sportsdataverse modules whose names __init__.py's own body uses (`_apply_thread_env()`): code that runs on
    every import of any league. Its other imports only re-export functions for users."""
    tree = ast.parse((pkg_root / "__init__.py").read_text(encoding="utf-8"))
    bound, used = _init_bindings(tree), _init_used(ast.parse((pkg_root / "__init__.py").read_text(encoding="utf-8")))
    return sorted({m for n in used if n in bound for m in bound[n]} - {PKG})


def closure(pkg_root: Path, league: str) -> dict[str, Path]:
    """Every sportsdataverse module the league's /process can import, with its file."""
    seen: dict[str, Path] = {}
    todo = [*ROOTS[league], *package_init_roots(pkg_root)]
    while todo:
        parts = todo.pop().split(".")
        for i in range(
            2, len(parts) + 1
        ):  # a.b.c runs a.b first; never the top-level package's __init__
            module = ".".join(parts[:i])
            if module in seen or (f := module_file(pkg_root, module)) is None:
                continue
            seen[module] = f
            source, is_package = f.read_text(encoding="utf-8"), f.name == "__init__.py"
            eager = imported_modules(source, module, is_package, module_level_only=True)
            todo.extend(
                n
                for n in imported_modules(source, module, is_package)
                if n in eager
                or not any(
                    _under(module, a) and _under(n, b) for a, b in KNOWN_OFF_PATH
                )
            )
    return seen


def hashed_files(pkg_root: Path, league: str) -> list[str]:
    """The closure's files, plus the data files beside them: every non-.py file under a closure module's folder, down to
    (not into) a subfolder that is a package of its own; none for a top-level module. Paths relative to pkg_root,
    sorted."""
    files = set()
    for f in closure(pkg_root, league).values():
        files.add(f)
        stack = (
            [f.parent] if f.parent != pkg_root else []
        )  # a top-level module: no folder of its own
        while stack:
            for p in stack.pop().iterdir():
                if p.is_dir() and not (p / "__init__.py").exists():
                    stack.append(p)
                elif p.is_file() and p.suffix not in (".py", ".pyc", ".pyo"):
                    files.add(p)
    return sorted(p.relative_to(pkg_root).as_posix() for p in files)


class _NoImports(ast.NodeTransformer):
    """Drops import statements, except those binding a name in `keep`."""

    def __init__(self, keep: frozenset[str] = frozenset()):
        self.keep = keep

    def visit_Import(self, node):
        if any((a.asname or a.name.split(".")[0]) in self.keep for a in node.names):
            return node
        return None  # dropped, not replaced: a new league's import leaves the body as it was

    visit_ImportFrom = visit_Import


def package_init_body(pkg_root: Path) -> str:
    """sportsdataverse/__init__.py without the imports whose names its body never uses: what it runs besides importing
    (package_init_roots follows the modules), including which name the body calls (`import x as f`)."""
    source = (pkg_root / "__init__.py").read_text(encoding="utf-8")
    keep = frozenset(_init_used(ast.parse(source)) & set(_init_bindings(ast.parse(source))))
    return ast.unparse(_NoImports(keep).visit(ast.parse(source)))


def dependencies() -> str:
    """Every installed distribution but sportsdataverse (its files are hashed), `name==version` a line."""
    pins = {(d.metadata["Name"] or "").lower(): d.version for d in distributions()}
    return "".join(f"{n}=={v}\n" for n, v in sorted(pins.items()) if n and n != PKG)


def fingerprint(pkg_root: Path, league: str, deps: str = "") -> str:
    """sha256 over the league's hashed files (path and content), the package __init__'s body, and deps."""
    h = hashlib.sha256(deps.encode())
    h.update(
        f"__init__.py (no imports)\0{hashlib.sha256(package_init_body(pkg_root).encode()).hexdigest()}\n".encode()
    )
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
