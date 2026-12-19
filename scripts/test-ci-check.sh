#!/usr/bin/env bash
# Run at the repository root. Exercise the same wrapper used by the PR checks.
set -euo pipefail
summary=$(mktemp)
log=$(mktemp)
trap 'rm -f "$summary" "$log"' EXIT
export GITHUB_STEP_SUMMARY="$summary" RUNNER_OS=Linux RUNNER_ARCH=X64 GITHUB_SHA=local

bash scripts/ci-check.sh true
grep -Fq 'exit 0' "$GITHUB_STEP_SUMMARY"
status=0
bash scripts/ci-check.sh bash -s > "$log" 2>&1 <<'CHECK' || status=$?
echo "python/paper_index.py:244: error" >&2
echo "raw log"
exit 17
CHECK
[[ "$status" == 17 ]]
grep -Fq 'exit 17' "$GITHUB_STEP_SUMMARY"
grep -Fq 'python/paper_index.py' "$GITHUB_STEP_SUMMARY"
grep -Fq 'raw log' "$log"
if grep -Fq 'raw log' "$GITHUB_STEP_SUMMARY"; then
    echo "Unexpected command output in the check summary" >&2
    exit 1
fi

# A failed log sink must not mask a failed check. Linux runners have /dev/full.
if [[ -c /dev/full ]]; then
    : > "$summary"
    status=0
    bash scripts/ci-check.sh bash -c 'echo diagnostic; exit 17' > /dev/full 2> "$log" || status=$?
    [[ "$status" == 17 ]]
    grep -Fq 'exit 17' "$GITHUB_STEP_SUMMARY"
fi

# The summary path is a file, so a child of that path cannot be opened.
status=0
GITHUB_STEP_SUMMARY="$summary/missing" bash scripts/ci-check.sh bash -c 'exit 23' 2> "$log" || status=$?
[[ "$status" == 23 ]]
GITHUB_STEP_SUMMARY="$summary/missing" bash scripts/ci-check.sh true 2> "$log"
