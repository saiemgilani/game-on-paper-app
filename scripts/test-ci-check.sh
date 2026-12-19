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
