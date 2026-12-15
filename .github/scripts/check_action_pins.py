"""Fail when a workflow or composite action `uses:` is not pinned to a full commit SHA.

Lane G12 (ACC-2026-0183). Parses the YAML, so quoted keys and flow-style mappings are checked too. A ref passes
only as `./local/path` or `owner/repo[/path]@<40 lowercase hex>` with exactly one `@`. Run from the repo root:
`uv run --no-project --with pyyaml==6.0.3 python .github/scripts/check_action_pins.py [root]` (as in audit.yml).
"""

import os
import pathlib
import re
import sys

import yaml

PINNED = re.compile(r"[\w.-]+/[\w.-]+(/[^@\s]*)?@[0-9a-f]{40}")
SKIP_DIRS = {".git", "node_modules", ".venv", ".worktrees"}


def uses(node):
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "uses":
                yield value
            yield from uses(value)
    elif isinstance(node, list):
        for value in node:
            yield from uses(value)


root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ".")
workflows = sorted(root.glob(".github/workflows/*.y*ml"))
# wrong working directory or root: fail closed rather than pass on nothing
if not workflows:
    sys.exit(f"no workflow files under {root.resolve()}/.github/workflows")
# composite actions can live anywhere a `uses: ./path` points, so walk the tree (followlinks off by default)
actions = []
for d, subdirs, names in os.walk(root):
    subdirs[:] = [s for s in subdirs if s not in SKIP_DIRS]
    actions += [
        pathlib.Path(d) / f for f in names if f in ("action.yml", "action.yaml")
    ]
files = workflows + sorted(actions)
bad = [
    f"{path}: {ref!r}"
    for path in files
    for ref in uses(yaml.safe_load(path.read_text(encoding="utf-8")))
    if not (isinstance(ref, str) and (ref.startswith("./") or PINNED.fullmatch(ref)))
]
if bad:
    print("Not pinned to a full commit SHA (add a '# vX.Y.Z' comment):", *bad, sep="\n")
    sys.exit(1)
print(f"{len(files)} files: every uses: is pinned or local")
