"""processor_fingerprint.py: the R2 settled-copy key moves with what a league's /process can run, nothing else."""

import ast
import json
from pathlib import Path

import processor_fingerprint as fp

PY = Path(__file__).resolve().parents[1]


def _pkg(root):
    files = {
        "__init__.py": "from sportsdataverse.mbb import *\nfrom sportsdataverse._unused import x\n",  # never followed
        "errors.py": "class NoDataError(Exception): ...\n",
        "dl_utils.py": "x = 1\n",
        "_xgb.py": "import json\ndef load():\n    from sportsdataverse.odds import book\n",  # a lazy import in shared code
        "_unused.py": "x = 'shared, never imported by football'\n",
        "odds/__init__.py": "",
        "odds/book.py": "x = 1\n",
        "wexp/__init__.py": "",
        "wexp/elo.py": "x = 1\n",
        "validation/__init__.py": "from .core import validate_game\n",
        "validation/core.py": "def validate_game(): ...\n",
        "football/__init__.py": "",
        "football/model.py": "x = 1\n",
        "cfb/__init__.py": (
            "from sportsdataverse.cfb.cfb_pbp import CFBPlayProcess\n"
            "from sportsdataverse.cfb import ncaa_pbp\n"
            "from . import cfb_drive_summary, cfb_situational_stats, cfb_opponent_adjust, cfb_game_rosters\n"
        ),
        "cfb/cfb_pbp.py": (
            '"""Example:\n    from sportsdataverse.nhl import x\n"""\n'  # a docstring is not an import
            "from sportsdataverse._xgb import load\nfrom ..football import model\n"
            "def run():\n    from sportsdataverse.wexp import elo\n"  # a lazy import in football code
        ),
        "cfb/cfb_drive_summary.py": "x = 1\n",
        "cfb/cfb_situational_stats.py": "x = 1\n",
        "cfb/cfb_opponent_adjust.py": "x = 1\n",
        "cfb/cfb_game_rosters.py": "x = 1\n",
        "cfb/models/ep_model.ubj": "model bytes\n",
        "cfb/ncaa_pbp/__init__.py": "from . import fetch\n",
        "cfb/ncaa_pbp/fetch.py": "def f():\n    from sportsdataverse.mbb.fetch import NcaaFetcher\n",  # KNOWN_OFF_PATH
        "nfl/__init__.py": "from .nfl_pbp import NFLPlayProcess\n",
        "nfl/nfl_pbp.py": "import importlib\ndef f():\n    importlib.import_module('sportsdataverse.dl_utils')\n",
        "nfl/models/wp.ubj": "nfl model\n",
        "parsed/cfb.py": "x = 'a per-league parser /process never imports'\n",
        "mbb/__init__.py": "",
        "mbb/fetch.py": "x = 1\n",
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


def test_hashed_files_are_the_process_closure(tmp_path):
    files = set(fp.hashed_files(_pkg(tmp_path), "cfb"))
    for rel in (
        "cfb/cfb_pbp.py",
        "cfb/models/ep_model.ubj",
        "cfb/ncaa_pbp/fetch.py",
        "football/model.py",
        "_xgb.py",
        "wexp/elo.py",
        "validation/core.py",
        "errors.py",
    ):
        assert rel in files, rel
    for rel in (
        "__init__.py",
        "_unused.py",
        "odds/book.py",
        "mbb/fetch.py",
        "mbb/models/m.ubj",
        "parsed/cfb.py",
        "nfl/nfl_pbp.py",
        "dl_utils.py",
    ):
        assert rel not in files, rel
    nfl = set(fp.hashed_files(tmp_path, "nfl"))
    assert {
        "nfl/nfl_pbp.py",
        "nfl/models/wp.ubj",
        "dl_utils.py",
        "cfb/cfb_drive_summary.py",
    } <= nfl  # import_module


def test_a_shared_or_other_sport_change_keeps_the_keys(tmp_path):
    root = _pkg(tmp_path)
    before = _keys(root)
    for rel in (
        "_unused.py",
        "__init__.py",
        "odds/book.py",
        "mbb/fetch.py",
        "mbb/models/m.ubj",
        "parsed/cfb.py",
    ):
        (root / rel).write_text("changed\n")
    (root / "mbb" / "new.py").write_text("added\n")
    (root / "cfb" / "__pycache__").mkdir()
    (root / "cfb" / "__pycache__" / "cfb_pbp.cpython-314.pyc").write_bytes(b"\x00")
    assert _keys(root) == before


def test_a_change_process_can_run_moves_the_key(tmp_path):
    root = _pkg(tmp_path)
    for rel in (
        "cfb/cfb_pbp.py",
        "cfb/models/ep_model.ubj",
        "football/model.py",
        "_xgb.py",
        "wexp/elo.py",
        "validation/core.py",
        "cfb/ncaa_pbp/fetch.py",
    ):
        before = fp.fingerprint(root, "cfb")
        with (root / rel).open("a") as f:
            f.write("# changed\n")  # appended: the file keeps its imports
        assert fp.fingerprint(root, "cfb") != before, rel
    for rel in ("nfl/nfl_pbp.py", "nfl/models/wp.ubj", "dl_utils.py"):
        before = _keys(root)
        with (root / rel).open("a") as f:
            f.write("# changed\n")
        after = _keys(root)
        assert after["nfl"] != before["nfl"] and after["cfb"] == before["cfb"], rel
    before = fp.fingerprint(root, "cfb")
    (root / "cfb" / "models" / "new_model.ubj").write_text(
        "added\n"
    )  # a new data file beside the code
    assert fp.fingerprint(root, "cfb") != before


def test_a_new_football_import_pulls_its_target_in(tmp_path):
    root = _pkg(tmp_path)
    (root / "cfb" / "cfb_pbp.py").write_text(
        "from sportsdataverse import _unused\nfrom .. import odds\n"
    )
    files = fp.hashed_files(root, "cfb")
    assert "_unused.py" in files and "odds/__init__.py" in files


def test_every_import_form_counts_but_not_a_docstring():
    def names(src, module="sportsdataverse.cfb.x", everywhere=True):
        return fp.imported_modules(src, module, False, everywhere)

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
    assert names('"""Example:\n    from sportsdataverse.nba import x\n"""') == set()
    assert (
        names("def f():\n    import sportsdataverse.nba\n", everywhere=False) == set()
    )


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


# app.py's sportsdataverse imports that a football /process never runs (not ROOTS): basketball, the ?source= dispatch
# (a settled copy never carries one), the playoff simulator, and paper_index's package path (it reads cfb/models)
NOT_PROCESS = (
    "sportsdataverse.nba",
    "sportsdataverse.basketball",
    "sportsdataverse.football.sources.dispatch",
    "sportsdataverse.cfb.cfb_simulations",
    "sportsdataverse.dl_utils",
)


def test_roots_cover_every_football_import_in_the_api():
    imported = set()
    for f in PY.glob("*.py"):
        for node in ast.walk(ast.parse(f.read_text(encoding="utf-8"))):
            if isinstance(node, ast.ImportFrom) and (node.module or "").startswith(
                "sportsdataverse"
            ):
                imported.add(
                    node.module
                    if node.module != "sportsdataverse"
                    else f"sportsdataverse.{node.names[0].name}"
                )
            elif isinstance(node, ast.Import):
                imported.update(
                    a.name for a in node.names if a.name.startswith("sportsdataverse.")
                )
    roots = {r for rs in fp.ROOTS.values() for r in rs}
    missing = {m for m in imported if m not in roots and not m.startswith(NOT_PROCESS)}
    # `from sportsdataverse.cfb import cfb_drive_summary` lands as sportsdataverse.cfb (a root) plus the names
    assert not missing, missing
