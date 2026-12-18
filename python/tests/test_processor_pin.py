"""Exercise the Docker pin against the committed source and installed package."""

import shutil
import tomllib
from pathlib import Path

import pytest

from tools import processor_pin as pin


@pytest.fixture
def build(tmp_path, monkeypatch):
    for name in ("pyproject.toml", "uv.lock"):
        shutil.copyfile(Path(__file__).parents[1] / name, tmp_path / name)
    monkeypatch.chdir(tmp_path)
    return tmp_path


def test_default_uses_the_locked_install(build):
    project = (build / "pyproject.toml").read_bytes()
    sha = pin.prepare("locked")
    assert pin.prepare(sha) == pin.locked_sha()
    assert (build / "pyproject.toml").read_bytes() == project
    pin.verify(sha)
    assert (build / "sdv_py_sha.txt").read_text() == sha


def test_override_replaces_main_and_rejects_an_old_install(build):
    other = "0" * 40
    assert pin.prepare(other) == other
    config = tomllib.loads((build / "pyproject.toml").read_text())
    assert config["tool"]["uv"]["sources"]["sportsdataverse"] == {"git": pin.REPO, "rev": other}
    with pytest.raises(ValueError, match="installed"):
        pin.verify(other)
    assert not (build / "sdv_py_sha.txt").exists()


@pytest.mark.parametrize("value", ["", "main", "abc123", "0" * 40 + "\n", "a" * 41])
def test_reject_invalid_revisions_before_editing(build, value):
    project = (build / "pyproject.toml").read_bytes()
    with pytest.raises(ValueError, match="SHA"):
        pin.prepare(value)
    assert (build / "pyproject.toml").read_bytes() == project
