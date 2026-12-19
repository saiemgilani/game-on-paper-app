#!/usr/bin/env bash
# The telemetry tests need Linux. Run this from Linux or WSL.
set -euo pipefail
cd "$(dirname "$0")/.."

uv sync --locked
uv run --locked ruff check .
uv run --locked ty check --error-on-warning .
PYTHON_HTTP_TOKEN="test" uv run --locked pytest -q
