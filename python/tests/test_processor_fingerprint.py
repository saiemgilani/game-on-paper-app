"""processor_fingerprint.py: the R2 settled-copy key moves with what a league's /process can run, nothing else."""

import json
from pathlib import Path

import processor_fingerprint as fp

PY = Path(__file__).resolve().parents[1]


def _pkg(root):
    files = {
        "__init__.py": (
            "from sportsdataverse.mbb import *\nfrom sportsdataverse._threads import setup\n"
            "from sportsdataverse._unused import x  # a re-export, not followed\nsetup()\nTHREADS = 1\n"
        ),
        "_threads.py": "def setup(): ...\n",  # run on every import: a root for every league
        "py.typed": "",
        "scrape/__init__.py": "x = 1\n",
        "scrape/deep.py": "x = 1\n",
        "cfb/unused_pkg/__init__.py": "",
        "cfb/unused_pkg/table.json": "{}\n",  # a sub-package's data, the sub-package never imported
        "errors.py": "class NoDataError(Exception): ...\n",
        "dl_utils.py": "def ncaa():\n    from sportsdataverse.mbb.mbb_ncaa_fetch import f\n",  # KNOWN_OFF_PATH
        "_xgb.py": "def load():\n    from sportsdataverse.odds import book\n",  # a lazy import in shared code
        "_unused.py": "x = 'shared, never imported by football'\n",
        "odds/__init__.py": "",
        "odds/book.py": "x = 1\n",
        "wexp/__init__.py": "",
        "wexp/elo.py": "x = 1\n",
        "validation/__init__.py": "from .core import validate_game\n",
        "validation/core.py": "def validate_game(): ...\n",
        "football/__init__.py": "",
        "football/model.py": "import sportsdataverse.scrape.deep\n",  # runs scrape/__init__.py first
        "cfb/__init__.py": (
            "from sportsdataverse.cfb.cfb_pbp import CFBPlayProcess\n"
            "from sportsdataverse.cfb import ncaa_pbp\n"
            "from . import cfb_drive_summary, cfb_situational_stats, cfb_opponent_adjust, cfb_game_rosters\n"
        ),
        "cfb/cfb_pbp.py": (
            '"""Example:\n    from sportsdataverse.nhl import x\n"""\n'  # a docstring is not an import
            "from sportsdataverse._xgb import load\nfrom ..football import model\n"
            "def run():\n    from sportsdataverse.wexp import elo\n"
        ),
        "cfb/cfb_drive_summary.py": "x = 1\n",
        "cfb/cfb_situational_stats.py": "x = 1\n",
        "cfb/cfb_opponent_adjust.py": "x = 1\n",
        "cfb/cfb_game_rosters.py": "x = 1\n",
        "cfb/cfb_game_story.py": "x = 1\n",
        "cfb/models/ep_model.ubj": "model bytes\n",
        "cfb/ncaa_pbp/__init__.py": "from . import fetch\n",
        "cfb/ncaa_pbp/fetch.py": "def f():\n    from sportsdataverse.mbb.fetch import NcaaFetcher\n",  # KNOWN_OFF_PATH
        "nfl/__init__.py": "from .nfl_pbp import NFLPlayProcess\n",
        "nfl/nfl_pbp.py": "import importlib\ndef f():\n    importlib.import_module('sportsdataverse.dl_utils')\n",
        "nfl/nfl_game_story.py": "x = 1\n",
        "nfl/models/wp.ubj": "nfl model\n",
        "parsed/cfb.py": "x = 'a per-league parser /process never imports'\n",
        "mbb/__init__.py": "",
        "mbb/fetch.py": "x = 1\n",
        "mbb/mbb_ncaa_fetch.py": "x = 1\n",
        "mbb/models/m.ubj": "mbb model\n",
        "nhl/__init__.py": "",
    }
    for rel, text in files.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)
    return root


def _keys(root):
    return {league: fp.fingerprint(root, league) for league in fp.ROOTS}


def _touch(root, rel):
    with (root / rel).open("a") as f:
        f.write("# changed\n")  # appended: the file keeps its imports


def test_hashed_files_are_the_process_closure(tmp_path):
    files = set(fp.hashed_files(_pkg(tmp_path), "cfb"))
    for rel in (
        "cfb/cfb_pbp.py",
        "cfb/models/ep_model.ubj",
        "cfb/ncaa_pbp/fetch.py",
        "football/model.py",
        "_xgb.py",
        "odds/book.py",
        "wexp/elo.py",
        "validation/core.py",
        "errors.py",
        "cfb/cfb_game_story.py",
    ):
        assert rel in files, rel
    for rel in (
        "__init__.py",
        "py.typed",
        "_unused.py",
        "mbb/fetch.py",
        "mbb/models/m.ubj",
        "parsed/cfb.py",
        "nfl/nfl_pbp.py",
        "dl_utils.py",
        "mbb/mbb_ncaa_fetch.py",
    ):
        assert rel not in files, rel
    nfl = set(fp.hashed_files(tmp_path, "nfl"))
    assert {
        "nfl/nfl_pbp.py",
        "nfl/models/wp.ubj",
        "dl_utils.py",
        "cfb/cfb_drive_summary.py",
    } <= nfl  # import_module
    assert "mbb/mbb_ncaa_fetch.py" not in nfl


def test_a_shared_or_other_sport_change_keeps_the_keys(tmp_path):
    root = _pkg(tmp_path)
    before = _keys(root)
    for rel in (
        "_unused.py",
        "py.typed",
        "mbb/fetch.py",
        "mbb/mbb_ncaa_fetch.py",
        "mbb/models/m.ubj",
        "parsed/cfb.py",
    ):
        _touch(root, rel)
    (root / "mbb" / "new.py").write_text("added\n")
    (root / "cfb" / "__pycache__").mkdir()
    (root / "cfb" / "__pycache__" / "cfb_pbp.cpython-314.pyc").write_bytes(b"\x00")
    init = root / "__init__.py"
    init.write_text(
        "from sportsdataverse.nhl import *\n" + init.read_text()
    )  # a new league's star import
    assert _keys(root) == before


def test_a_change_process_can_run_moves_the_key(tmp_path):
    root = _pkg(tmp_path)
    for rel in (
        "cfb/cfb_pbp.py",
        "cfb/models/ep_model.ubj",
        "football/model.py",
        "_xgb.py",
        "odds/book.py",
        "wexp/elo.py",
        "validation/core.py",
        "cfb/ncaa_pbp/fetch.py",
        "cfb/cfb_game_story.py",
    ):
        before = fp.fingerprint(root, "cfb")
        _touch(root, rel)
        assert fp.fingerprint(root, "cfb") != before, rel
    for rel in (
        "nfl/nfl_pbp.py",
        "nfl/models/wp.ubj",
        "dl_utils.py",
        "nfl/nfl_game_story.py",
    ):
        before = _keys(root)
        _touch(root, rel)
        after = _keys(root)
        assert after["nfl"] != before["nfl"] and after["cfb"] == before["cfb"], rel
    before = fp.fingerprint(root, "cfb")
    (root / "cfb" / "models" / "new_model.ubj").write_text(
        "added\n"
    )  # a new data file beside the code
    assert fp.fingerprint(root, "cfb") != before
    before = _keys(root)
    init = root / "__init__.py"
    init.write_text(
        init.read_text().replace("THREADS = 1", "THREADS = 2")
    )  # code the package runs on import
    assert all(_keys(root)[lg] != before[lg] for lg in before)


def test_a_new_football_import_pulls_its_target_in(tmp_path):
    root = _pkg(tmp_path)
    (root / "cfb" / "cfb_pbp.py").write_text(
        "from sportsdataverse import _unused\nfrom .. import mbb\n"
    )
    files = fp.hashed_files(root, "cfb")
    assert "_unused.py" in files and "mbb/__init__.py" in files


def test_every_import_form_counts_but_not_a_docstring():
    def names(src, module="sportsdataverse.cfb.x"):
        return fp.imported_modules(src, module, False)

    assert "sportsdataverse.mbb" in names("import sportsdataverse.mbb as x")
    assert {"sportsdataverse.cfb", "sportsdataverse.nhl"} <= names(
        "import sportsdataverse.cfb, sportsdataverse.nhl"
    )
    assert {"sportsdataverse.a", "sportsdataverse.b"} <= names(
        "from sportsdataverse import (\n    a,\n    b,\n)"
    )
    assert "sportsdataverse.mbb.x" in names("from ..mbb import x")
    assert "sportsdataverse.cfb.mbb" in names(
        "from .mbb import x"
    )  # one level: a sibling in cfb
    assert "sportsdataverse.nhl.pbp" in names(
        "import importlib\nimportlib.import_module('sportsdataverse.nhl.pbp')"
    )
    assert "sportsdataverse.nba" in names("def f():\n    import sportsdataverse.nba\n")
    assert names('"""Example:\n    from sportsdataverse.nba import x\n"""') == set()


def test_off_path_matches_whole_module_names():
    assert fp._under("sportsdataverse.mbb.fetch", "sportsdataverse.mbb")
    assert fp._under("sportsdataverse.mbb", "sportsdataverse.mbb")
    assert not fp._under("sportsdataverse.mbbx", "sportsdataverse.mbb")


def test_dependency_versions_move_the_key(tmp_path, monkeypatch, capsys):
    root = _pkg(tmp_path)
    assert fp.fingerprint(root, "cfb", "polars==2.0.0\n") != fp.fingerprint(
        root, "cfb", "polars==2.1.0\n"
    )
    assert (
        "sportsdataverse==" not in fp.dependencies() and "pytest==" in fp.dependencies()
    )
    outs = []
    for pins in ("polars==2.0.0\n", "polars==2.1.0\n"):
        monkeypatch.setattr(fp, "dependencies", lambda pins=pins: pins)
        assert fp.main(["processor_fingerprint.py", str(root)]) == 0
        outs.append(json.loads(capsys.readouterr().out))
    assert set(outs[0]) == {"cfb", "nfl"} and all(
        len(v) == 12 for v in outs[0].values()
    )
    assert outs[0]["cfb"] != outs[1]["cfb"]


# app.py's sportsdataverse names a football /process never runs (not ROOTS): basketball (the nba/wnba/mbb/wbb pbp
# strings, nba_game_story), the ?source= dispatch (a settled copy never carries one) and the playoff simulator
NOT_PROCESS = (
    "sportsdataverse.nba",
    "sportsdataverse.wnba",
    "sportsdataverse.mbb",
    "sportsdataverse.wbb",
    "sportsdataverse.basketball",
    "sportsdataverse.football.sources",
    "sportsdataverse.cfb.cfb_simulations",
)


def _longest_module(root, name):
    """`from x import Name` also reads as x.Name: the longest prefix that is a module."""
    parts = name.split(".")
    return next((m for i in range(len(parts), 1, -1) if fp.module_file(root, m := ".".join(parts[:i]))), name)


def test_the_closure_covers_every_football_import_in_the_api():
    root = fp.package_root()
    imported = {
        _longest_module(root, name)
        for f in PY.glob("*.py")
        for name in fp.imported_modules(f.read_text(encoding="utf-8"), "gop", False)
    }
    reached = set(fp.closure(root, "cfb")) | set(fp.closure(root, "nfl"))
    missing = {m for m in imported if m not in reached and not m.startswith(NOT_PROCESS)}
    assert not missing, missing


def test_init_imports_ancestors_and_sub_packages(tmp_path):
    root = _pkg(tmp_path)
    files = fp.hashed_files(root, "cfb")
    assert files == sorted(files)
    assert "_threads.py" in files and "_threads.py" in fp.hashed_files(root, "nfl")
    assert "scrape/__init__.py" in files and "scrape/deep.py" in files
    assert "cfb/unused_pkg/table.json" not in files
    before = _keys(root)
    _touch(root, "_threads.py")
    assert all(_keys(root)[lg] != before[lg] for lg in before)


def test_off_path_holds_only_for_a_function_level_import(tmp_path):
    root = _pkg(tmp_path)
    assert "mbb/mbb_ncaa_fetch.py" not in fp.hashed_files(root, "nfl")
    (root / "dl_utils.py").write_text("from sportsdataverse.mbb.mbb_ncaa_fetch import f\n")
    assert "mbb/mbb_ncaa_fetch.py" in fp.hashed_files(root, "nfl")


def test_a_relative_import_past_the_top_is_ignored():
    assert fp.imported_modules("from ..... import x", "sportsdataverse.cfb.x", False) == set()


def test_init_relative_imports_and_bindings_count(tmp_path):
    root = _pkg(tmp_path)
    (root / "_helper.py").write_text("def other(): ...\n")
    init = root / "__init__.py"
    init.write_text(init.read_text() + "from . import _helper\n_helper.other()\n")
    assert "_helper.py" in fp.hashed_files(root, "cfb")
    init.write_text(init.read_text().replace("import setup\n", "import setup as run\n").replace("setup()", "run()"))
    before = _keys(root)
    init.write_text(init.read_text().replace("import setup as run", "import teardown as run"))  # same body text
    assert all(_keys(root)[lg] != before[lg] for lg in before)


def test_a_decorator_import_in_an_off_path_module_is_eager(tmp_path):
    root = _pkg(tmp_path)
    (root / "dl_utils.py").write_text(
        "import importlib\n@importlib.import_module('sportsdataverse.mbb.mbb_ncaa_fetch').wrap\ndef f(): ...\n"
    )
    assert "mbb/mbb_ncaa_fetch.py" in fp.hashed_files(root, "nfl")
