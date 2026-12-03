<#
  Set up and manage the named admin accounts (README "Admin accounts") in one run, for the owner.
  Needs PowerShell 7 (pwsh) and a wrangler login with Workers write on the site's account.

    pwsh astro/scripts/admin-accounts.ps1 -User <you> -Name "<Your Name>"     # first run
    pwsh astro/scripts/admin-accounts.ps1 -AddReviewers jack:Jack,akshay:Akshay

  Sets ADMIN_SESSION_SECRET if it is missing (never rotates it), rebuilds ADMIN_ACCOUNTS, checks
  the live login page is in named-account mode, and signs each new reviewer in once (then out)
  through the real form, so a password is known to work before it is sent.

  The only thing you type is your own admin password (twice, hidden). Reviewer passwords are
  generated here, never printed to the terminal, and written to one ready-to-send invite file per
  person (Desktop/gop-admin-invites, opened for you): send each as a direct message, then delete
  the folder. The Worker only ever gets salted PBKDF2 hashes (scripts/admin-account.mjs).

  ADMIN_ACCOUNTS can't be read back, so every run rebuilds it from this machine: your username
  and name, and the reviewers' entries (hashes only, never a password), are kept in
  <AppData>/gop-admin/{owner,reviewers}.json and reused, and you retype your own password (the
  same one, or a new one). A second owner machine starts without them, so run it from one place.

    -User / -Name           the owner's account (only needed on the first run)
    -AddReviewers u:Name    create reviewers with generated passwords (an existing one keeps its own)
    -ResetPassword u        give an existing reviewer a new generated password
    -Reviewers <file>       add entries reviewers made themselves (one JSON line each, printed by
                            `node scripts/admin-account.mjs <user> "<Name>" reviewer`)
    -Remove u               drop a reviewer (their sessions stop verifying once the secret is live)
    -Site <url>             the deployment to check (default https://gameonpaper.com)
    -Account <name>         the Cloudflare account that owns the Worker (default "Game on Paper")
    -DryRun                 run every check and build every entry, upload nothing
#>
param(
    [string]$User,
    [string]$Name,
    [string[]]$AddReviewers = @(),
    [string[]]$ResetPassword = @(),
    [string[]]$Remove = @(),
    [string]$Reviewers,
    [string]$Site = 'https://gameonpaper.com',
    [string]$Account = 'Game on Paper',
    [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
# accept 'a,b', a,b or "'a','b'" alike (pwsh -File passes a list as one quoted string)
function Split-List([string[]]$xs) { @($xs | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().Trim("'", '"').Trim() } | Where-Object { $_ }) }
$AddReviewers = Split-List $AddReviewers; $ResetPassword = Split-List $ResetPassword; $Remove = Split-List $Remove
function Step($m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Ok($m) { Write-Host "    ok: $m" -ForegroundColor Green }
function Warn($m) { Write-Host "    warning: $m" -ForegroundColor Yellow }
function Die($m) { Write-Host "    FAILED: $m" -ForegroundColor Red; exit 1 }
if ($PSVersionTable.PSVersion.Major -lt 7) { Die 'needs PowerShell 7 (pwsh), not Windows PowerShell' }

$Astro = Split-Path $PSScriptRoot -Parent
$Wrangler = Join-Path $Astro (Join-Path 'node_modules' (Join-Path '.bin' $(if ($IsWindows) { 'wrangler.cmd' } else { 'wrangler' })))
$Site = $Site.TrimEnd('/')
$Login = "$Site/admin/login"
$StoreDir = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'gop-admin'
$Store = Join-Path $StoreDir 'reviewers.json'
$OwnerFile = Join-Path $StoreDir 'owner.json'
$Tmp = [IO.Path]::GetTempPath()
$Desktop = [Environment]::GetFolderPath('Desktop'); if (-not $Desktop) { $Desktop = $HOME }
$InviteDir = if ($DryRun) { Join-Path $Tmp "gop-admin-invites-dryrun-$([guid]::NewGuid().ToString('N'))" } else { Join-Path $Desktop 'gop-admin-invites' }
# owner-only on macOS/Linux; on Windows these live in your own profile folders
function Lock-File($p) { if (-not $IsWindows) { chmod 600 $p } }

if (-not $User -and (Test-Path $OwnerFile)) { $o = Get-Content $OwnerFile -Raw | ConvertFrom-Json; $User = $o.u; if (-not $Name) { $Name = $o.name } }
if (-not $User -or -not $Name) { Die 'first run: pass -User <username> -Name "<Display Name>" for your own (owner) account' }

# 20 characters without look-alikes (0/O, 1/l/I), in groups of 5: ~115 bits
$Alpha = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function New-Password {
    $s = -join (1..20 | ForEach-Object { $Alpha[[Security.Cryptography.RandomNumberGenerator]::GetInt32($Alpha.Length)] })
    $s -replace '(.{5})(?!$)', '$1-'
}

# Sign in through the real form; true if the site issued a session. The session is then signed out.
function Test-AdminLogin([string]$u, [string]$p) {
    $h = [Net.Http.HttpClientHandler]::new(); $h.AllowAutoRedirect = $false; $h.UseCookies = $false
    $c = [Net.Http.HttpClient]::new($h)
    try {
        $form = [Collections.Generic.Dictionary[string, string]]::new(); $form['username'] = $u; $form['password'] = $p
        $req = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, "$Site/admin/api/login")
        $req.Headers.Add('Origin', $Site); $req.Content = [Net.Http.FormUrlEncodedContent]::new($form)
        $r = $c.SendAsync($req).GetAwaiter().GetResult()
        $loc = "$($r.Headers.Location)"
        $set = $null; [void]$r.Headers.TryGetValues('Set-Cookie', [ref]$set)
        $cookie = if ($set) { ($set -join ';' | Select-String 'gop_admin=([^;]+)').Matches | Select-Object -First 1 | ForEach-Object { $_.Groups[1].Value } }
        if ([int]$r.StatusCode -ne 303 -or $loc -ne '/admin' -or -not $cookie) { return $loc }
        $out = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, "$Site/admin/api/logout")
        $out.Headers.Add('Origin', $Site); $out.Headers.Add('Cookie', "gop_admin=$cookie")
        [void]$c.SendAsync($out).GetAwaiter().GetResult()
        return $true
    } finally { $c.Dispose() }
}

Set-Location $Astro

Step 'Tools'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Die 'node is not on PATH' }
if (-not (Test-Path $Wrangler)) { Write-Host '    installing astro dependencies (npm ci)...'; npm ci --no-audit --no-fund | Out-Null }
if (-not (Test-Path 'scripts/admin-account.mjs')) { Die "scripts/admin-account.mjs is missing in $Astro (pull main)" }
Ok "node $(node --version), wrangler $((& $Wrangler --version 2>$null | Select-Object -Last 1).Trim())"

Step 'Cloudflare login'
# A login that sees several accounts makes every wrangler call fail non-interactively, so the
# script pins the account by name for the rest of the run.
function Find-Account([string]$w) { ([regex]::Match($w, "(?m)^\W*$([regex]::Escape($Account))\s*\W\s*([0-9a-f]{32})")).Groups[1].Value }
$who = (& $Wrangler whoami 2>&1) -join "`n"
if (-not (Find-Account $who)) {
    Write-Host "    not signed in to the '$Account' Cloudflare account; opening the Cloudflare login in your browser..."
    & $Wrangler login
    $who = (& $Wrangler whoami 2>&1) -join "`n"
    if (-not (Find-Account $who)) { Die "still not signed in to the '$Account' account" }
}
if ($who -notmatch 'workers \(write\)') { Die 'this login lacks Workers write access; run: npx wrangler login' }
$env:CLOUDFLARE_ACCOUNT_ID = Find-Account $who
Ok "signed in to $Account, Workers write"

Step 'Current secrets'
$listed = (& $Wrangler secret list 2>&1) -join "`n"
if ($LASTEXITCODE -ne 0) { Die "wrangler secret list failed: $((($listed -replace '\x1b\[[0-9;]*m', '') -split "`n" | Where-Object { $_ -match '\S' } | Select-Object -First 2) -join ' ')" }
$names = [regex]::Matches($listed, '"name":\s*"([^"]+)"') | ForEach-Object { $_.Groups[1].Value }
foreach ($n in 'ADMIN_USER', 'ADMIN_PASS') { if ($names -notcontains $n) { Die "$n is not set; the service account and preview links need it" } }
$haveSecret = $names -contains 'ADMIN_SESSION_SECRET'
Ok "ADMIN_USER/ADMIN_PASS present; ADMIN_SESSION_SECRET $(if ($haveSecret) {'already set (kept)'} else {'not set yet'}); ADMIN_ACCOUNTS $(if ($names -contains 'ADMIN_ACCOUNTS') {'set (will be rebuilt)'} else {'not set yet'})"

Step 'Reviewers'
$revs = [ordered]@{}
if (Test-Path $Store) { foreach ($e in @(Get-Content $Store -Raw | ConvertFrom-Json)) { $revs[$e.u] = $e } }
Ok "$($revs.Count) kept from earlier runs$(if ($revs.Count) { ': ' + ($revs.Keys -join ', ') })"
if ($Reviewers) {
    foreach ($line in Get-Content $Reviewers) {
        if (-not $line.Trim()) { continue }
        $e = $line | ConvertFrom-Json
        if ($e.role -ne 'reviewer') { Die "entry for '$($e.u)' in $Reviewers is not a reviewer" }
        $revs[$e.u] = $e; Ok "$($e.u): entry from $Reviewers (their own password)"
    }
}
foreach ($r in $Remove) { if ($revs.Contains($r)) { $revs.Remove($r); Ok "$r removed" } else { Warn "$r was not a reviewer" } }
$new = [ordered]@{}   # user -> @{ name; password } for the invites
foreach ($spec in $AddReviewers + ($ResetPassword | ForEach-Object { $_ })) {
    $u, $disp = $spec -split ':', 2
    $reset = $ResetPassword -contains $u
    if (-not $disp) { $disp = if ($revs.Contains($u)) { $revs[$u].name } else { (Get-Culture).TextInfo.ToTitleCase($u) } }
    if ($u -eq $User) { Die "$u is the owner" }
    if ($revs.Contains($u) -and -not $reset) { Ok "$u already exists; keeps its password (use -ResetPassword $u for a new one)"; continue }
    if ($new.Contains($u)) { continue }
    $pw = New-Password
    $line = $pw | node scripts/admin-account.mjs $u $disp reviewer
    if ($LASTEXITCODE -ne 0) { Die "the entry for $u was not created" }
    $revs[$u] = $line | ConvertFrom-Json
    $new[$u] = @{ name = $disp; password = $pw }
    Ok "$u ($disp): new generated password"
}

$file = Join-Path $Tmp "gop-admin-accounts-$([guid]::NewGuid().ToString('N')).json"
try {
    Step "Your account: $User ($Name, owner)"
    if ($DryRun) {
        (New-Password) | node scripts/admin-account.mjs $User $Name owner --file $file
    } else {
        Write-Host '    type your admin password (the one you use now, or a new one; 12+ characters, hidden):'
        node scripts/admin-account.mjs $User $Name owner --file $file
    }
    if ($LASTEXITCODE -ne 0) { Die 'your account entry was not created' }

    $list = @(Get-Content $file -Raw | ConvertFrom-Json) + @($revs.Values)
    $owners = @($list | Where-Object { $_.role -eq 'owner' }).Count
    if ($owners -ne 1) { Die "$owners owners; exactly one is required" }
    foreach ($e in $list) {
        if ($e.u -notmatch '^[a-z0-9-]{2,24}$' -or -not $e.salt -or -not $e.hash -or $e.iter -ne 100000) { Die "entry '$($e.u)' is malformed" }
    }
    ConvertTo-Json -InputObject @($list) -Compress -Depth 3 | Set-Content $file -NoNewline -Encoding utf8NoBOM
    Ok "$($list.Count) account(s): $(($list | ForEach-Object { "$($_.u) ($($_.role))" }) -join ', ')"

    if (-not $DryRun) {
        if (-not $haveSecret) {
            Step 'Setting ADMIN_SESSION_SECRET (random, never shown)'
            $s = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
            $s | & $Wrangler secret put ADMIN_SESSION_SECRET | Out-Null
            Remove-Variable s
            if ($LASTEXITCODE -ne 0) { Die 'wrangler secret put ADMIN_SESSION_SECRET failed' }
            Ok 'set'
        }
        Step 'Setting ADMIN_ACCOUNTS'
        Get-Content $file -Raw | & $Wrangler secret put ADMIN_ACCOUNTS | Out-Null
        if ($LASTEXITCODE -ne 0) { Die 'wrangler secret put ADMIN_ACCOUNTS failed' }
        Ok 'set'
        New-Item -ItemType Directory -Force $StoreDir | Out-Null
        ConvertTo-Json -InputObject @($revs.Values) -Depth 3 | Set-Content $Store -Encoding utf8NoBOM
        ConvertTo-Json -InputObject @{ u = $User; name = $Name } | Set-Content $OwnerFile -Encoding utf8NoBOM
        Lock-File $Store; Lock-File $OwnerFile
        Ok "your username and the reviewer entries (hashes only) kept in $StoreDir for the next run"
    }
}
finally {
    if (Test-Path $file) { Remove-Item $file -Force; Write-Host '    (temp accounts file deleted)' }
}

if ($new.Count) {
    Step 'Invites'
    New-Item -ItemType Directory -Force $InviteDir | Out-Null
    foreach ($u in $new.Keys) {
        $n = $new[$u]
        $f = Join-Path $InviteDir "$u.txt"
        @"
Hi $($n.name), you have a Game on Paper admin account.

Sign in:  $Login
Username: $u
Password: $($n.password)

Sessions last 12 hours; signing out ends your sessions on every device.

To pick your own password: in the game-on-paper-app repo, from the astro folder, run
    node scripts/admin-account.mjs $u "$($n.name)" reviewer
type the new password (12+ characters) and send $Name the one line it prints. That line
holds only a salted hash, never the password.
"@ | Set-Content $f -Encoding utf8NoBOM
        Lock-File $f
        Ok "$u -> $f"
    }
}

if ($DryRun) {
    if (Test-Path $InviteDir) { Remove-Item $InviteDir -Recurse -Force }
    Step 'Dry run: nothing uploaded, no invites kept'; Ok 'every check passed'; return
}

Step 'Checking the live site'
$deadline = (Get-Date).AddSeconds(120)
do {
    try { $html = (Invoke-WebRequest "$($Login)?t=$([guid]::NewGuid().ToString('N'))" -UseBasicParsing).Content } catch { $html = '' }
    if ($html -match 'Sign in with your own account') { Ok 'the login page is in named-account mode'; break }
    Start-Sleep -Seconds 5
} while ((Get-Date) -lt $deadline)
if ($html -notmatch 'Sign in with your own account') {
    Die 'after 2 minutes the login page still shows the shared login, so the Worker rejected a value. Check: npx wrangler tail (it logs which field, never the value)'
}

if ($new.Count) {
    # Each failed try counts toward the per-IP lock (10 per 15 min), so: wait for the new version
    # to roll out, then at most two tries per new account.
    Write-Host '    waiting 30 s for the new accounts to reach every location...'
    Start-Sleep -Seconds 30
    $bad = @()
    foreach ($u in $new.Keys) {
        $res = Test-AdminLogin $u $new[$u].password
        if ($res -ne $true -and $res -match 'err=1') { Start-Sleep -Seconds 30; $res = Test-AdminLogin $u $new[$u].password }
        if ($res -eq $true) { Ok "$u can sign in (test session signed out)" } else { Warn "$u could not sign in yet ($res)"; $bad += $u }
    }
    if ($bad) { Warn "try signing in as $($bad -join ', ') in a few minutes before sending those invites" }
}

Step 'Done'
if ($new.Count) {
    Write-Host "    Send each invite in $InviteDir as a private message (a DM, not a channel), then delete the folder."
    foreach ($u in $new.Keys) {
        $f = Join-Path $InviteDir "$u.txt"
        if ($IsWindows) { Start-Process notepad.exe $f } else { Invoke-Item $f }
    }
}
Write-Host "    Your own session stays signed in. The purge workflow and preview links keep using ADMIN_USER / ADMIN_PASS."
