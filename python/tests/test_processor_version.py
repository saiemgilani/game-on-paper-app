"""A sport's version must move with every sportsdataverse-py file its games can run.

The site keeps a processed game until the version moves (deploy.yml, astro/src/resources/python.ts), so a file left out
of it would mean a stale page that nothing reports.
"""

import ast
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

import processor_version as pv

# Not part of a game: dl_utils reads the proxy list for a refused ESPN fetch from the men's stats.ncaa.org module.
_NOT_A_GAME = {("dl_utils.py", "mbb/mbb_ncaa_fetch.py")}


@pytest.fixture(scope="module")
def ran() -> dict[str, list[str]]:
    """Per sport, the files every league's real final ran (tests/processor_files.py), the two sports side by side."""
    started = {
        sport: subprocess.Popen(
            [sys.executable, "-m", "tests.processor_files", sport],
            cwd=pv.HERE,
            env={**os.environ, "PYTHON_HTTP_TOKEN": "secret"},
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        for sport in pv.SPORTS
    }
    out = {}
    for sport, process in started.items():
        stdout, stderr = process.communicate(timeout=300)
        assert process.returncode == 0, stderr[-2000:]
        out[sport] = json.loads(stdout.splitlines()[-1])
    return out


def _imports(path: Path) -> set[Path]:
    """The package's own files `path` names in an import, at any depth: a branch the final never took counts."""
    package = ("sportsdataverse", *path.relative_to(pv.SDV).parts[:-1])
    names: list[tuple[str, ...]] = []
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Import):
            names += [tuple(a.name.split(".")) for a in node.names]
        elif isinstance(node, ast.ImportFrom):
            base = package[: len(package) - node.level + 1] if node.level else ()
            base += tuple(node.module.split(".")) if node.module else ()
            names += [(*base, a.name) for a in node.names]
    found = set()
    for name in names:
        if name[0] != "sportsdataverse":
            continue
        # `from .cfb_pbp import X` names X in a module: the module is the file. A folder is its __init__.py
        for parts in (name[1:], name[1:-1]):
            at = pv.SDV.joinpath(*parts)
            file = next((f for f in (at.with_suffix(".py"), at / "__init__.py") if parts and f.is_file()), None)
            if file or not parts:
                found.add(file or pv.SDV / "__init__.py")
                break
    return found


@pytest.mark.parametrize("sport", pv.SPORTS)
def test_every_file_a_game_runs_is_in_its_version(ran, sport):
    counted = {p.relative_to(pv.SDV).as_posix() for p in pv.sdv_files(sport)}
    assert not set(ran[sport]) - counted
    # every league answered: each one's own play-by-play ran
    assert {f"{lg}/{lg}_pbp.py" for lg in pv.SPORTS[sport]} <= set(ran[sport])


@pytest.mark.parametrize("sport", pv.SPORTS)
def test_no_file_a_game_runs_can_import_a_sport_left_out(ran, sport):
    left_out = pv.NOT_USED[sport]
    own = {Path(f).parts[0] for f in ran[sport] if len(Path(f).parts) > 1}
    root = pv.SDV / "__init__.py"  # exports every sport
    todo = [pv.SDV / f for f in ran[sport] if pv.SDV / f != root]
    seen: set[Path] = set()
    bad = set()
    while todo:
        path = todo.pop()
        if path in seen:
            continue
        seen.add(path)
        for target in _imports(path):
            folder = target.relative_to(pv.SDV).parts[0]
            if folder in left_out:
                bad.add((path.relative_to(pv.SDV).as_posix(), target.relative_to(pv.SDV).as_posix()))
            elif folder in own and target != root:
                todo.append(target)
    assert not bad - _NOT_A_GAME


def test_an_import_of_a_whole_sport_is_seen(tmp_path, monkeypatch):
    for name in ("__init__.py", "nba/__init__.py", "nba/nba_pbp.py", "cfb/__init__.py", "cfb/cfb_pbp.py"):
        (tmp_path / name).parent.mkdir(exist_ok=True)
        (tmp_path / name).write_text("")
    monkeypatch.setattr(pv, "SDV", tmp_path)
    source = tmp_path / "cfb/cfb_pbp.py"
    for line in ("from sportsdataverse import nba", "from .. import nba", "import sportsdataverse.nba", "from ..nba import x"):
        source.write_text(line)
        assert _imports(source) == {tmp_path / "nba/__init__.py"}, line
    source.write_text("from ..nba.nba_pbp import x")
    assert _imports(source) == {tmp_path / "nba/nba_pbp.py"}


def _versions() -> dict[str, str]:
    return {sport: pv.version(sport) for sport in pv.SPORTS}


def test_which_version_an_edit_moves(tmp_path, monkeypatch):
    sdv, here = tmp_path / "sportsdataverse", tmp_path / "code"
    for name in ("cfb/cfb_pbp.py", "cfb/models/ep.ubj", "nba/nba_pbp.py", "nhl/nhl_pbp.py", "dl_utils.py"):
        (sdv / name).parent.mkdir(parents=True, exist_ok=True)
        (sdv / name).write_text("1")
    for name in ("app.py", "CACHE_GENERATION", "assets/font.ttf", "tests/test_app.py", "tools/fit.py", "uv.lock"):
        (here / name).parent.mkdir(parents=True, exist_ok=True)
        (here / name).write_text("1")
    monkeypatch.setattr(pv, "SDV", sdv)
    monkeypatch.setattr(pv, "HERE", here)

    def moved(path: Path) -> set[str]:
        before = _versions()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(path.read_text() + "2" if path.exists() else "new")
        return {sport for sport, version in _versions().items() if version != before[sport]}

    both = {"football", "basketball"}
    assert moved(sdv / "cfb/cfb_pbp.py") == {"football"}
    assert moved(sdv / "cfb/models/ep.ubj") == {"football"}
    assert moved(sdv / "nba/nba_pbp.py") == {"basketball"}
    assert moved(sdv / "nhl/nhl_pbp.py") == set()
    assert moved(sdv / "dl_utils.py") == both
    assert moved(sdv / "a_new_folder/x.py") == both  # unknown folders count until listed
    assert moved(sdv / "cfb/__pycache__/cfb_pbp.cpython-314.pyc") == set()
    for name in ("app.py", "CACHE_GENERATION", "assets/font.ttf"):
        assert moved(here / name) == both, name
    for name in ("tests/test_app.py", "tools/fit.py", "uv.lock"):  # the lock's packages count by installed version
        assert moved(here / name) == set(), name
    before = _versions()
    monkeypatch.setattr(pv, "packages", lambda: ["polars==0.0.1"])
    assert all(_versions()[sport] != before[sport] for sport in both)
