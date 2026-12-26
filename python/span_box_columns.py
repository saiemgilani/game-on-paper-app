"""Which play columns can the per-window code read?

``create_box_score`` and ``create_situational_stats`` run once per window on the game
page, on a frame of about 600 columns of which they read about half; carrying the
rest through every filter and ``with_columns`` is about a quarter of the cost of a window.
``span_box.window_frame`` keeps the columns this module names.

``create_situational_stats`` alone reads about a sixth of the frame, so it gets its own,
narrower answer (``SITUATIONAL``).

The answer comes from the installed sportsdataverse's own source, read once per process
(about 0.3 s), and never from a stored list: the image and the evidence job build with a
newer sportsdataverse than ``uv.lock``, and a list written for the locked one dropped
``text`` once a later version read it, which failed every window.

A column counts as read when the source of the builder, or of any sportsdataverse
function, method or module constant it reaches, names it: as a string,
as an f-string with a hole (``f"{role}_player_id"``), or as two strings joined. That
errs towards keeping.
"""

import ast
import functools
import importlib
import inspect
import re
import textwrap

from sportsdataverse.cfb.cfb_situational_stats import create_situational_stats

# create_box_score calls it only when the pipeline has not run; it names every column
_SKIP = {"run_processing_pipeline"}

SITUATIONAL = (create_situational_stats,)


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


def _reached(cls, builders):
    """The ``builders`` and every sportsdataverse function they can reach."""
    seen, todo = {}, list(builders)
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


@functools.lru_cache(maxsize=None)
def _named(cls, builders):
    """Every string the ``builders`` name, and the pattern of their f-strings."""
    names, patterns = set(), set()
    for fn, tree in _reached(cls, builders).items():
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                names.add(node.value)
            elif isinstance(node, ast.JoinedStr):
                parts = [re.escape(str(p.value)) if isinstance(p, ast.Constant) else ".+" for p in node.values]
                if sum(len(p) for p in parts if p != ".+") >= 4:
                    patterns.add("".join(parts))
            elif isinstance(node, ast.Name):
                names.update(_strings(fn.__globals__.get(node.id)))
    return frozenset(names), re.compile("|".join(sorted(patterns)) or r"(?!)")


def columns_read(cls, columns, builders=None):
    """The ``columns`` that ``builders`` may read for the processor class ``cls``, in order. By default
    both window builders, ``create_box_score`` and ``create_situational_stats``."""
    names, pattern = _named(cls, builders or (cls.create_box_score, create_situational_stats))
    return [
        c
        for c in columns
        if c in names
        or pattern.fullmatch(c) is not None
        or any(c[:i] in names and c[i:] in names for i in range(3, len(c) - 1))
    ]
