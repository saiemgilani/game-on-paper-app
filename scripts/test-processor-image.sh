#!/usr/bin/env bash
# Run from the repository root. Nothing is published by this script.
set -euo pipefail
revision=${1-}
if [[ $# == 0 ]]; then
    revision=$(cd python && python3 tools/processor_pin.py locked)
fi
[[ "$revision" =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid processor revision" >&2; exit 1; }

iid=$(mktemp)
trap 'rm -f "$iid"' EXIT
docker build --iidfile "$iid" --build-arg "SDV_PY_MAIN_SHA=$revision" python
image=$(cat "$iid")
[[ "$image" =~ ^sha256:[0-9a-f]{64}$ ]]
installed=$(docker run --rm --network none --entrypoint cat "$image" /code/sdv_py_sha.txt)
if [[ "$installed" != "$revision" ]]; then
    echo "Processor revision mismatch (expected $revision, installed $installed)" >&2
    exit 1
fi
# Exercise the final runtime image, with only the oracle inputs and test code mounted.
docker run --rm --network none -e PYTHON_HTTP_TOKEN=test \
    --mount "type=bind,src=$PWD/python/tests,dst=/code/tests,readonly" \
    --mount "type=bind,src=$PWD/python/tools,dst=/code/tools,readonly" \
    --entrypoint python "$image" -m pytest -q -p no:cacheprovider \
    tests/test_nba_process_parity.py tests/test_usage_box_route.py tests/test_paper_index.py

echo "Verified $image with sportsdataverse-py $installed"
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
    echo "image=$image" >> "$GITHUB_OUTPUT"
    echo "revision=$installed" >> "$GITHUB_OUTPUT"
fi
