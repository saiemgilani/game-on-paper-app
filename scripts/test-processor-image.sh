#!/usr/bin/env bash
# Run from the repository root. Nothing is published by this script.
#   test-processor-image.sh           the sportsdataverse-py that python/uv.lock names
#   test-processor-image.sh main      the newest one, which is what a deploy installs (test.yml's processor-image job)
#   test-processor-image.sh <sha>     that commit (deploy.yml)
set -euo pipefail
locked=$(cd python && python3 tools/processor_pin.py locked)
revision=${1-}
if [[ $# == 0 ]]; then
    revision=$locked
elif [[ "$revision" == main ]]; then
    revision=$(git ls-remote https://github.com/sportsdataverse/sportsdataverse-py.git refs/heads/main | cut -f1)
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
echo "Testing $image with sportsdataverse-py $installed"
# Run the whole suite in the final runtime image, offline. /code holds the image's own modules and its resolved uv.lock.
# Only what the tests read beside them is mounted, at the path it has relative to python/ in the checkout.
docker run --rm --network none -e PYTHON_HTTP_TOKEN=test \
    --mount "type=bind,src=$PWD/python/tests,dst=/code/tests,readonly" \
    --mount "type=bind,src=$PWD/python/tools,dst=/code/tools,readonly" \
    --mount "type=bind,src=$PWD/python/pyproject.toml,dst=/code/pyproject.toml,readonly" \
    --mount "type=bind,src=$PWD/astro,dst=/astro,readonly" \
    --mount "type=bind,src=$PWD/docker-compose.yml,dst=/docker-compose.yml,readonly" \
    --mount "type=bind,src=$PWD/docker-compose.do.yml,dst=/docker-compose.do.yml,readonly" \
    --entrypoint python "$image" -m pytest -q -p no:cacheprovider tests

echo "Verified $image with sportsdataverse-py $installed"
# The SDK can change transitive packages. Fingerprint the actual lock from
# the runtime without exposing its contents, which include registry URLs.
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    resolved=$(docker run --rm --network none --entrypoint cat "$image" /code/uv.lock | sha256sum | cut -d' ' -f1)
    source_lock=$(sha256sum python/uv.lock | cut -d' ' -f1)
    {
        echo '### Tested processor'
        printf '\n| Input | Revision or SHA-256 |\n|---|---|\n'
        printf '| SDK in checkout | %s |\n' "$locked"
        printf '| Installed and tested SDK | %s |\n' "$installed"
        printf '| Checkout lock | %s |\n| Image lock | %s |\n' "$source_lock" "$resolved"
        printf '| Tested image ID | %s |\n' "$image"
        awk '/^FROM / { print "| Declared base | " $2 " |" }' python/Dockerfile
        if [[ "$source_lock" != "$resolved" ]]; then
            echo
            echo 'The image resolved a different dependency lock. Compare it with the checkout before reproducing a failure.'
        fi
    } >> "$GITHUB_STEP_SUMMARY"
fi
if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
    echo "image=$image" >> "$GITHUB_OUTPUT"
    echo "revision=$installed" >> "$GITHUB_OUTPUT"
fi
