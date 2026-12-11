"""processor_fingerprint.py: the R2 settled-copy key moves with football code and shared code, not with other sports'."""

import json

import processor_fingerprint as fp


def _pkg(root):
    files = {
        "__init__.py": "from sportsdataverse.nba import *\n",
        "_espn_basketball_pbp.py": "x = 1\n",
        "dl_utils.py": "shared\n",
        "_common/util.py": "shared\n",
        "cfb/cfb_pbp.py": "cfb\n",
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
    (root / "cfb" / "renamed.py").write_text("cfb\n")
    (
        root / "cfb" / "cfb_pbp.py"
    ).unlink()  # same content under another name is another processor
    assert _both(root)[0] != before[0]


def test_main_prints_one_fingerprint_per_pack_league(tmp_path, capsys):
    root = _pkg(tmp_path)
    assert fp.main(["processor_fingerprint.py", str(root)]) == 0
    out = json.loads(capsys.readouterr().out)
    assert set(out) == {"cfb", "nfl"}
    assert all(len(v) == 12 and int(v, 16) >= 0 for v in out.values())
