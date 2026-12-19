#!/usr/bin/env bash
# Keep the full command output in the job log. Summaries contain paths only.
set -euo pipefail
if [[ -z "${GITHUB_STEP_SUMMARY:-}" ]]; then
    exec "$@"
fi

log=$(mktemp)
trap 'rm -f "$log"' EXIT
# Reporting is best effort. pipefail can return tee's error instead of the check's.
status=0
"$@" 2>&1 | tee "$log" || status=${PIPESTATUS[0]}

{
    printf "### \`%s\`\n\n" "$*"
    printf "%s / %s · \`%s\` · exit %d\n\n" "$RUNNER_OS" "$RUNNER_ARCH" "$GITHUB_SHA" "$status"
    if (( status != 0 )); then
        # List local files mentioned by the tool without copying untrusted
        # diagnostics or environment values into the Markdown summary.
        printf 'Files referenced by the check (up to 20). See the step log for diagnostics.\n\n'
        { grep -Eo '[][[:alnum:]_@./-]+\.(astro|svelte|[cm]?[jt]sx?|py|sh|toml|json)\b' "$log" || true; } |
            sort -u | while read -r file; do
                if [[ "$file" == /* || "$file" == *..* ]]; then continue; fi
                if [[ ! -f "$file" && -f "src/$file" ]]; then file="src/$file"; fi
                if [[ -f "$file" ]]; then
                    printf -- "- \`%s\`\n" "$file"
                fi
            done | sed -n '1,20p'
    fi
} >> "$GITHUB_STEP_SUMMARY" || :
exit "$status"
