"""Pin the Docker build to one SportsDataverse commit and verify the install."""

import json
import re
import sys
import tomllib
from importlib.metadata import distribution
from pathlib import Path

REPO = "https://github.com/sportsdataverse/sportsdataverse-py"


def revision(value: str) -> str:
    if not re.fullmatch("[0-9a-f]{40}", value):
        raise ValueError("expected a full lowercase SportsDataverse commit SHA")
    return value


def locked_sha() -> str:
    packages = tomllib.loads(Path("uv.lock").read_text())["package"]
    (source,) = (p["source"]["git"] for p in packages if p["name"] == "sportsdataverse")
    if source.partition("?")[0] != REPO:
        raise ValueError("unexpected SportsDataverse repository")
    return revision(source.partition("#")[2])


def prepare(requested: str) -> str:
    locked = locked_sha()
    if requested == "locked" or revision(requested) == locked:
        return locked
    # Change only the build context's source. uv lock retains compatible pins.
    path = Path("pyproject.toml")
    project = path.read_text()
    source = f'sportsdataverse = {{ git = "{REPO}", branch = "main" }}'
    if project.count(source) != 1:
        raise ValueError("expected exactly one SportsDataverse main source")
    pinned = source.replace('branch = "main"', f'rev = "{requested}"')
    path.write_text(project.replace(source, pinned))
    return requested


def verify(requested: str) -> None:
    metadata = distribution("sportsdataverse").read_text("direct_url.json")
    if not metadata:
        raise ValueError("missing SportsDataverse installation metadata")
    origin = json.loads(metadata)
    installed = origin["vcs_info"]["commit_id"]
    if origin["url"] != REPO or not revision(requested) == locked_sha() == installed:
        raise ValueError(f"requested {requested}, locked {locked_sha()}, installed {installed}")
    Path("sdv_py_sha.txt").write_text(installed)


if __name__ == "__main__":
    if sys.argv[1:] == ["locked"]:
        print(locked_sha())
    elif len(sys.argv) == 3 and sys.argv[1] == "prepare":
        print(prepare(sys.argv[2]))
    elif len(sys.argv) == 3 and sys.argv[1] == "verify":
        verify(sys.argv[2])
    else:
        sys.exit("usage: processor_pin.py locked | prepare SHA | verify SHA")
