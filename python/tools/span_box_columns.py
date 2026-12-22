"""Which play columns does the per-window code never read?

``create_box_score`` and ``create_situational_stats`` run once per window on the game
page, on a frame of about 600 columns of which they read about a third; carrying the
rest through every filter and ``with_columns`` is half the cost of a window. This writes
``span_box_columns.UNREAD``, the columns ``span_box.window_frame`` drops first.

A column counts as read when the source of either function, or of any sportsdataverse
function, method or module constant it reaches, names it: as a string,
as an f-string with a hole (``f"{role}_player_id"``), or as two strings joined. That
errs towards keeping. The list holds what to DROP, so a column it has never seen (a new
one from sportsdataverse-py, or one only some games carry) is kept.

After a sportsdataverse-py bump, ``tests/test_span_box_columns.py`` says whether the
list is stale. To rewrite it, from ``python/``::

    uv run python -m tools.span_box_columns --write
"""

import argparse
import ast
import importlib
import inspect
import json
import re
import textwrap
from pathlib import Path

from sportsdataverse.cfb.cfb_situational_stats import create_situational_stats

TARGET = Path(__file__).resolve().parent.parent / "span_box_columns.py"
# create_box_score calls it only when the pipeline has not run; it names every column
_SKIP = {"run_processing_pipeline"}


def _strings(value):
    """Every string inside a module constant (nested tuples, dicts, sets)."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for k, v in value.items():
            yield from _strings(k)
            yield from _strings(v)
    elif isinstance(value, (list, tuple, set, frozenset)):
        for v in value:
            yield from _strings(v)


def _methods(value):
    """Every function a sportsdataverse class (or an instance of one) defines: a call on an object
    can't be traced to its method, so a class the builders name counts whole."""
    owner = value if inspect.isclass(value) else type(value)
    if not owner.__module__.startswith("sportsdataverse"):
        return []
    members = [m for base in owner.__mro__ if base is not object for m in vars(base).values()]
    return [m.fget if isinstance(m, property) else getattr(m, "__func__", m) for m in members]


def _reached(cls):
    """The two window builders and every sportsdataverse function they can reach."""
    seen, todo = {}, [cls.create_box_score, create_situational_stats]
    while todo:
        fn = inspect.unwrap(todo.pop())
        if (
            not inspect.isfunction(fn)
            or fn in seen
            or fn.__name__ in _SKIP
            or not fn.__module__.startswith("sportsdataverse")
        ):
            continue
        tree = ast.parse(textwrap.dedent(inspect.getsource(fn)))
        seen[fn] = tree
        for node in ast.walk(tree):
            if isinstance(node, ast.Name):
                value = fn.__globals__.get(node.id)
                todo += [value, *_methods(value)]
            elif isinstance(node, ast.Attribute):
                name = node.attr
                if name.startswith("__") and not name.endswith("__"):
                    name = f"_{cls.__name__.lstrip('_')}{name}"
                # a method, on the class or whichever base defines the mangled name
                for base in cls.__mro__:
                    mangled = f"_{base.__name__.lstrip('_')}{node.attr}"
                    todo.append(base.__dict__.get(name) or base.__dict__.get(mangled))
                owner = fn.__globals__.get(node.value.id) if isinstance(node.value, ast.Name) else None
                if inspect.ismodule(owner):
                    value = getattr(owner, node.attr, None)
                    todo += [value, *_methods(value)]
            elif isinstance(node, ast.ImportFrom) and node.module and node.module.startswith("sportsdataverse"):
                module = importlib.import_module(node.module)
                for alias in node.names:
                    value = getattr(module, alias.name, None)
                    todo += [value, *_methods(value)]
        todo = [getattr(f, "__func__", f) for f in todo if f is not None]
    return seen


def columns_read(cls, columns):
    """The subset of ``columns`` the window builders may read."""
    names, patterns = set(), set()
    for fn, tree in _reached(cls).items():
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                names.add(node.value)
            elif isinstance(node, ast.JoinedStr):
                parts = [re.escape(str(p.value)) if isinstance(p, ast.Constant) else ".+" for p in node.values]
                if sum(len(p) for p in parts if p != ".+") >= 4:
                    patterns.add("".join(parts))
            elif isinstance(node, ast.Name):
                names.update(_strings(fn.__globals__.get(node.id)))
    pattern = re.compile("|".join(sorted(patterns)))

    def read(column):
        return (
            column in names
            or pattern.fullmatch(column) is not None
            or any(column[:i] in names and column[i:] in names for i in range(3, len(column) - 1))
        )

    return {c for c in columns if read(c)}


def unread(games):
    """Columns of the processed ``games`` that neither league's window code reads."""
    columns = {c for game in games for c in game.plays_frame.columns}
    return columns - {c for game in games for c in columns_read(type(game), columns)}


def render(columns):
    lines = "".join(f"    {json.dumps(c)},\n" for c in sorted(columns))
    return (
        '"""Play columns the per-window box and situational code never reads.\n\n'
        "Generated by tools/span_box_columns.py, which explains the rule; do not edit by hand.\n"
        '"""\n\n'
        f"UNREAD = frozenset({{\n{lines}}})\n"
    )


def processed_games():
    """The two committed final games, run through the real processors offline."""
    from tests.test_usage_box_route import GAMES, PROCESSORS

    games = []
    for league, (cls, fetch) in PROCESSORS.items():
        game = cls(gameId=GAMES[league])
        getattr(game, fetch)()
        game.run_processing_pipeline()
        games.append(game)
    return games


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--write", action="store_true", help=f"rewrite {TARGET.name}")
    args = parser.parse_args()
    columns = unread(processed_games())
    if args.write:
        TARGET.write_text(render(columns), encoding="utf-8")
    print(f"{len(columns)} columns never read")


if __name__ == "__main__":
    main()
