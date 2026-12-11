"""processor_fingerprint.py: the R2 settled-copy key moves with football code and shared code, not with other sports'."""

import json
from importlib.util import find_spec

import pytest

import processor_fingerprint as fp


def _pkg(root):
    files = {
        "__init__.py": "from sportsdataverse.nba import *\n",
        "_espn_basketball_pbp.py": "x = 1\n",
        "dl_utils.py": "shared\n",
        "_common/util.py": "shared\n",
        "cfb/cfb_pbp.py": '"""see :mod:`sportsdataverse.nba.x`"""\nfrom sportsdataverse.football import model\n',
        "nfl/nfl_pbp.py": "nfl\n",
        "football/model.py": "fb\n",
        "mbb/mbb_pbp.py": "mbb\n",
        "nba/nba_pbp.py": "nba\n",
        "nbasl_ca/x.py": "summer\n",
        "olympics_mbk/x.py": "olympics\n",
        "nhl/nhl_pbp.py": "nhl\n",
        "mlb/mlb_pbp.py": "mlb\n",
        "soccer/x.py": "soccer\n",
        "brand_new_dir/x.py": "unknown\n",
    }
    for rel, text in files.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text)
    return root


def _both(root):
    return fp.fingerprint(root, "cfb"), fp.fingerprint(root, "nfl")


def test_other_sports_are_left_out(tmp_path):
    root = _pkg(tmp_path)
    # a docstring's :mod: reference to nba is not an import
    assert fp.excluded(root, "cfb") == [
        "mbb",
        "mlb",
        "nba",
        "nbasl_ca",
        "nhl",
        "olympics_mbk",
        "soccer",
    ]
    assert fp.excluded(root, "nfl") == fp.excluded(root, "cfb")


def test_a_non_football_change_keeps_the_football_fingerprint(tmp_path):
    root = _pkg(tmp_path)
    before = _both(root)
    for rel in (
        "mbb/mbb_pbp.py",
        "nba/nba_pbp.py",
        "nbasl_ca/x.py",
        "nhl/nhl_pbp.py",
        "mlb/mlb_pbp.py",
    ):
        (root / rel).write_text("changed\n")
    (root / "mbb" / "new_module.py").write_text("added\n")
    (root / "cfb" / "__pycache__").mkdir()
    (root / "cfb" / "__pycache__" / "cfb_pbp.cpython-314.pyc").write_bytes(b"\x00")
    assert _both(root) == before


def test_a_football_change_moves_it(tmp_path):
    root = _pkg(tmp_path)
    for rel in ("cfb/cfb_pbp.py", "nfl/nfl_pbp.py", "football/model.py"):
        before = _both(root)
        (root / rel).write_text("changed\n")
        after = _both(root)
        assert after[0] != before[0] and after[1] != before[1], rel


def test_shared_and_unknown_code_moves_it(tmp_path):
    root = _pkg(tmp_path)
    for rel in (
        "_common/util.py",
        "dl_utils.py",
        "_espn_basketball_pbp.py",
        "__init__.py",
        "brand_new_dir/x.py",
    ):
        before = _both(root)
        (root / rel).write_text("changed\n")
        assert _both(root)[0] != before[0], rel
    before = _both(root)
    (root / "cfb" / "renamed.py").write_text("x\n")
    (
        root / "cfb" / "cfb_pbp.py"
    ).unlink()  # same content under another name is another processor
    assert _both(root)[0] != before[0]


def test_another_sport_football_imports_is_hashed_unless_known(tmp_path, monkeypatch):
    root = _pkg(tmp_path)
    (root / "cfb" / "ncaa.py").write_text(
        "def f():\n    from sportsdataverse.mbb.fetch import F\nfrom sportsdataverse import nhl\n"
    )
    assert fp.cross_imports(root, "cfb") == ["cfb/ncaa.py -> mbb", "cfb/ncaa.py -> nhl"]
    assert "mbb" not in fp.excluded(root, "cfb") and "nhl" not in fp.excluded(
        root, "cfb"
    )
    before = fp.fingerprint(root, "cfb")
    (root / "mbb" / "mbb_pbp.py").write_text("changed\n")
    assert (
        fp.fingerprint(root, "cfb") != before
    )  # an mbb change can reach cfb: it moves the key
    monkeypatch.setattr(fp, "KNOWN_CROSS_IMPORTS", {"cfb/ncaa.py -> mbb"})
    assert "mbb" in fp.excluded(root, "cfb") and "nhl" not in fp.excluded(root, "cfb")



def test_every_import_form_counts_but_not_a_docstring():
    cases = {
        "import sportsdataverse.mbb as x": {"mbb"},
        "import sportsdataverse.cfb, sportsdataverse.nhl": {"cfb", "nhl"},
        "from sportsdataverse import cfb, mbb": {"cfb", "mbb"},
        "from sportsdataverse import (\n    nba,\n)": {"nba"},
        "from sportsdataverse.wbb.x import y": {"wbb"},
        "from ..mbb import x": {"mbb"},
        "from .. import mlb": {"mlb"},
        "from . import helper": {"cfb"},
        "import importlib\nimportlib.import_module('sportsdataverse.nhl.pbp')": {"nhl"},
        '"""Example:\n    from sportsdataverse.nba import x\n:mod:`sportsdataverse.mbb`"""': set(),
    }
    for source, want in cases.items():
        assert fp.imported_subpackages(source, ("cfb",)) - {"cfb"} == want - {"cfb"}, source
    # one level deeper, ..mbb is cfb.mbb, not another sport
    assert fp.imported_subpackages("from ..mbb import x", ("cfb", "ncaa_pbp")) == {"cfb"}


def test_a_dependency_version_moves_it(tmp_path, monkeypatch, capsys):
    root = _pkg(tmp_path)
    assert fp.fingerprint(root, "cfb", "polars==2.0.0\n") != fp.fingerprint(
        root, "cfb", "polars==2.1.0\n"
    )
    assert "sportsdataverse==" not in fp.dependencies()
    assert "pytest==" in fp.dependencies()
    # main hashes the installed versions
    outs = []
    for pins in ("polars==2.0.0\n", "polars==2.1.0\n"):
        monkeypatch.setattr(fp, "dependencies", lambda pins=pins: pins)
        fp.main(["processor_fingerprint.py", str(root)])
        outs.append(json.loads(capsys.readouterr().out))
    assert outs[0]["cfb"] != outs[1]["cfb"]


def test_main_prints_one_fingerprint_per_pack_league(tmp_path, capsys):
    root = _pkg(tmp_path)
    assert fp.main(["processor_fingerprint.py", str(root)]) == 0
    out = json.loads(capsys.readouterr().out)
    assert set(out) == {"cfb", "nfl"}
    assert (
        out["cfb"] == out["nfl"]
    )  # both football: one league's change marks the other's copies stale too, by design
    assert all(len(v) == 12 and int(v, 16) >= 0 for v in out.values())


@pytest.mark.skipif(
    find_spec("sportsdataverse") is None, reason="sportsdataverse not installed"
)
def test_installed_football_imports_only_known_other_sports():
    # a new one is already hashed (fail-safe), but it stops leaving that subpackage out: check whether it is on the
    # /process path, and list it in KNOWN_CROSS_IMPORTS if not
    root = fp.package_root()
    for league in fp.LEAGUE_SPORT:
        assert set(fp.cross_imports(root, league)) <= fp.KNOWN_CROSS_IMPORTS
