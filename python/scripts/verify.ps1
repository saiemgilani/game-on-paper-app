# Run the unchanged Linux processor gates, even when the checkout has a Windows .venv.
[CmdletBinding()]
param([string] $Distribution)

$ErrorActionPreference = 'Stop'
$arguments = @()
if ($Distribution) { $arguments = @('--distribution', $Distribution) }
Push-Location -LiteralPath (Join-Path $PSScriptRoot '..')
try {
    $verify = @'
set -eu
export PATH="$HOME/.local/bin:$PATH"
command -v uv >/dev/null || { echo "Install uv inside this WSL distribution first." >&2; exit 127; }
test -f scripts/verify.sh || { echo "WSL cannot see the processor checkout." >&2; exit 1; }
key=$(pwd -P | sha256sum | cut -c1-16)
export UV_PROJECT_ENVIRONMENT="$HOME/.cache/game-on-paper/processor-${key:?missing worktree hash}"
exec bash scripts/verify.sh
'@
    # --exec preserves the script as a single argument. A second shell would
    # expand $key before bash runs the assignment and share a venv across trees.
    & wsl.exe @arguments --exec bash -lc ($verify.Replace("`r", ''))
    if ($LASTEXITCODE) { throw "Processor verification failed with status $LASTEXITCODE" }
} finally {
    Pop-Location
}
