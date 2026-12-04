# Runs the save and recovery steps of scripts/admin-accounts.ps1 against a scratch state folder,
# with no Cloudflare call: the functions are lifted from the script's syntax tree, so the test runs
# the script's own code. Used by test/adminAccountsScript.test.ts.
#   -Phase seed     store holds jack (password -OldPassword)
#   -Phase save     reset jack to -NewPassword and save; -StopAt <file name> makes that write fail,
#                   as an interrupted run would
#   -Phase resume   what a re-run does first: load the saved list and resolve leftover invites
#                   (-StopAt node makes the password check fail)
# Prints one JSON line describing the state folder and the invite folder.
param([string]$Dir, [string]$Phase, [string]$StopAt = '', [string]$OldPassword, [string]$NewPassword)
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot '../../scripts/admin-accounts.ps1'
$errs = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($script, [ref]$null, [ref]$errs)
if ($errs.Count) { throw "parse errors in $script" }
foreach ($fn in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -in
            'Write-Private', 'Read-Json', 'Read-Revoke', 'Write-Invites', 'Save-State', 'Resolve-Invites' }, $false)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
function Ok($m) { }
function Die($m) { throw "died: $m" }
# -StopAt node: every node call fails, as when node can't import the site's code
if ($StopAt -eq 'node') { function node { $input | Out-Null; 'Error: cannot import'; $global:LASTEXITCODE = 1 } }
function Warn($m) { [Console]::Error.WriteLine("warning: $m") }
Rename-Item function:Write-Private Write-PrivateReal
function Write-Private([string]$path, [string]$text, [switch]$Backup) {
    if ($StopAt -and (Split-Path $path -Leaf) -eq $StopAt) { throw "interrupted before writing $StopAt" }
    Write-PrivateReal $path $text -Backup:$Backup
}

Set-Location (Join-Path $PSScriptRoot '../..')
$StoreDir = Join-Path $Dir 'state'
$Store = Join-Path $StoreDir 'reviewers.json'
$OwnerFile = Join-Path $StoreDir 'owner.json'
$RevokeFile = Join-Path $StoreDir 'pending-revoke.json'
$InviteDir = Join-Path $Dir 'invites'
$Login = 'https://example.test/admin/login'
$User = 'owner'; $Name = 'Owner'; $Remove = @()
$new = [ordered]@{}
$waiting = [ordered]@{}
$revs = [ordered]@{}
foreach ($e in Read-Json $Store) { $revs[$e.u] = $e }
$revoke = [Collections.Generic.List[string]]::new()
foreach ($u in Read-Revoke) { $revoke.Add($u) }

$interrupted = $null
switch ($Phase) {
    'seed' {
        $revs['jack'] = $OldPassword | node scripts/admin-account.mjs jack Jack reviewer | ConvertFrom-Json
        Save-State
    }
    'save' {
        $revs['jack'] = $NewPassword | node scripts/admin-account.mjs jack Jack reviewer | ConvertFrom-Json
        $new['jack'] = @{ name = 'Jack'; password = $NewPassword }
        if (-not $revoke.Contains('jack')) { $revoke.Add('jack') }
        try { Save-State } catch { $interrupted = "$_" }
    }
    'resume' { try { Resolve-Invites } catch { $interrupted = "$_" } }
    'legacy' { Set-Content -LiteralPath $RevokeFile -Value $NewPassword -NoNewline }   # a file an earlier version wrote
}

$saved = @(Read-Json $Store)
[ordered]@{
    interrupted = $interrupted
    storeUsers  = @($saved | ForEach-Object { $_.u })
    storeHash   = @($saved | Where-Object { $_.u -eq 'jack' } | ForEach-Object { $_.hash })[0]
    revokeFile  = $(if (Test-Path $RevokeFile) { (Get-Content $RevokeFile -Raw) -replace '\s', '' })
    revoke      = @(Read-Revoke)
    waiting     = @($waiting.Keys)
    invites     = @(if (Test-Path $InviteDir) { Get-ChildItem -LiteralPath $InviteDir -File | Sort-Object Name | ForEach-Object { $_.Name } })
    invitePassword = $(if (Test-Path (Join-Path $InviteDir 'jack.txt')) { (Select-String -LiteralPath (Join-Path $InviteDir 'jack.txt') -Pattern '^Password: (.+)$').Matches.Groups[1].Value })
} | ConvertTo-Json -Compress
