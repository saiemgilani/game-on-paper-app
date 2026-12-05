<#
  Set up and manage the named admin accounts (README "Admin accounts") in one run, for the owner.
  Needs PowerShell 7 (pwsh), node and a wrangler login with Workers write on the site's account.

    pwsh astro/scripts/admin-accounts.ps1 -User <you> -Name "<Your Name>"     # first run
    pwsh astro/scripts/admin-accounts.ps1 -AddReviewers jack:Jack,akshay:Akshay

  Sets ADMIN_SESSION_SECRET if it is missing (never rotates it), rebuilds ADMIN_ACCOUNTS after
  checking it with the Worker's own parser (src/utils/adminSession.ts parseAdminAccounts, so a list
  the site would reject, and fall back to the shared login over, is never uploaded), ends every
  session of a removed or reset reviewer (KV admin:sessver:<user>), checks the live login page is
  in named-account mode, and signs each new reviewer in once (then out) through the real form, so a
  password is known to work before it is sent.

  You type your own admin password (twice, hidden), and confirm before a -Reviewers line replaces
  an existing reviewer's password; a missing Cloudflare login opens one. Reviewer passwords are
  generated here, never printed to the terminal, and written to one ready-to-send invite file per
  person (gop-admin-invites in your local app data, never a synced folder; each opens for you when
  the run finishes): send each as a direct message, then delete
  the folder. The Worker only ever gets salted PBKDF2 hashes (scripts/admin-account.mjs).

  ADMIN_ACCOUNTS can't be read back, so this machine keeps the list: your username and name, and
  the reviewers' entries (hashes only, never a password), in <AppData>/gop-admin/. They are written
  (atomically, owner-only) BEFORE the upload, the reviewer list last, so an interrupted run loses
  nothing: run it again with no arguments to finish (it signs in and opens any invite still waiting
  in the folder). Only one run at a time. On a machine without that folder while the site
  already has accounts, the script stops rather than drop reviewers it doesn't know about; -Rebuild
  overrides that when you re-add everyone in the same run.

    -User / -Name           the owner's account (only needed on the first run)
    -AddReviewers u:Name    create reviewers with generated passwords (an existing one keeps its own)
    -ResetPassword u        give an existing reviewer a new generated password and end their sessions
    -Reviewers <file>       add entries reviewers made themselves (one JSON line each, printed by
                            `node scripts/admin-account.mjs <user> "<Name>" reviewer`)
    -Remove u               drop a reviewer and end their sessions
    -Rebuild                allow replacing the live list without this machine's saved list, or
                            with a different owner (see above); a saved list is still kept
    -Site <url>             the HTTPS deployment to check (default https://gameonpaper.com)
    -Account <name>         the Cloudflare account that owns the Worker (default "Game on Paper")
    -DryRun                 build and validate every entry; upload, revoke and sign in to nothing
#>
param(
    [string]$User,
    [string]$Name,
    [string[]]$AddReviewers = @(),
    [string[]]$ResetPassword = @(),
    [string[]]$Remove = @(),
    [string]$Reviewers,
    [switch]$Rebuild,
    [string]$Site = 'https://gameonpaper.com',
    [string]$Account = 'Game on Paper',
    [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
function Step($m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Ok($m) { Write-Host "    ok: $m" -ForegroundColor Green }
function Warn($m) { Write-Host "    warning: $m" -ForegroundColor Yellow }
function Die($m) { Write-Host "    FAILED: $m" -ForegroundColor Red; exit 1 }
# 7.3+: owner-only file creation (FileStreamOptions.UnixCreateMode) and stderr redirection that
# doesn't throw under ErrorActionPreference Stop
if ($PSVersionTable.PSVersion -lt [version]'7.3') { Die "needs PowerShell 7.3 or later (pwsh); this is $($PSVersionTable.PSVersion)" }

# accept 'a,b', a,b or "'a','b'" alike (pwsh -File passes a list as one quoted string)
function Split-List([string[]]$xs) { @($xs | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().Trim("'", '"').Trim() } | Where-Object { $_ }) }
$AddReviewers = Split-List $AddReviewers; $ResetPassword = Split-List $ResetPassword; $Remove = Split-List $Remove
# relative to where you ran it, before the script moves into astro/
if ($Reviewers) { $Reviewers = (Resolve-Path -LiteralPath $Reviewers).Path }

# Reviewer passwords are posted to $Site/admin/api/login by the sign-in check, so only over HTTPS
# (or to this machine, for a local preview).
$siteUri = $null
if (-not [Uri]::TryCreate($Site.TrimEnd('/'), [UriKind]::Absolute, [ref]$siteUri) -or
    -not ($siteUri.Scheme -eq 'https' -or ($siteUri.Scheme -eq 'http' -and $siteUri.IsLoopback))) {
    Die "-Site must be an https:// URL (or http://localhost): $Site"
}
$Site = $siteUri.GetLeftPart([UriPartial]::Authority)
$Login = "$Site/admin/login"

$Astro = Split-Path $PSScriptRoot -Parent
$Wrangler = Join-Path $Astro (Join-Path 'node_modules' (Join-Path '.bin' $(if ($IsWindows) { 'wrangler.cmd' } else { 'wrangler' })))
$StoreDir = if ($env:GOP_ADMIN_STATE_DIR) { $env:GOP_ADMIN_STATE_DIR } else { Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'gop-admin' }
$Store = Join-Path $StoreDir 'reviewers.json'
$OwnerFile = Join-Path $StoreDir 'owner.json'
$RevokeFile = Join-Path $StoreDir 'pending-revoke.json'
# Invites hold plaintext passwords, so they go in local (never roaming or synced) app data, not
# the Desktop, which OneDrive or iCloud often syncs; the run opens each one for you.
$LocalData = [Environment]::GetFolderPath('LocalApplicationData'); if (-not $LocalData) { $LocalData = $StoreDir }
$InviteDir = if ($DryRun) { Join-Path ([IO.Path]::GetTempPath()) "gop-admin-invites-dryrun-$([guid]::NewGuid().ToString('N'))" } else { Join-Path $LocalData 'gop-admin-invites' }

# A file that holds hashes or a password: created owner-only (0600 on macOS/Linux; on Windows it
# sits in your own profile folders), written whole to a temp name and renamed over the old one, so
# an interrupted write never leaves a half file. With -Backup the previous version is kept as <file>.bak.
function Write-Private([string]$path, [string]$text, [switch]$Backup) {
    $dir = Split-Path $path -Parent
    if (-not (Test-Path $dir)) {
        if ($IsWindows) { New-Item -ItemType Directory -Force $dir | Out-Null }
        else { [void][IO.Directory]::CreateDirectory($dir, [IO.UnixFileMode]'UserRead, UserWrite, UserExecute') }
    }
    $tmp = "$path.tmp-$([guid]::NewGuid().ToString('N'))"
    $o = [IO.FileStreamOptions]::new(); $o.Mode = 'CreateNew'; $o.Access = 'Write'
    if (-not $IsWindows) { $o.UnixCreateMode = [IO.UnixFileMode]'UserRead, UserWrite' }
    $fs = [IO.FileStream]::new($tmp, $o)
    try { $b = [Text.UTF8Encoding]::new($false).GetBytes($text); $fs.Write($b, 0, $b.Length); $fs.Flush($true) } finally { $fs.Dispose() }
    if ($Backup -and (Test-Path $path)) { Write-Private "$path.bak" (Get-Content $path -Raw) }
    [IO.File]::Move($tmp, $path, $true)
}
function Read-Json([string]$path) { if (Test-Path $path) { @(Get-Content $path -Raw | ConvertFrom-Json) } else { @() } }
# The users whose sessions still have to end. Earlier versions wrote this list nested ([["jack"]]),
# so one level of nesting is flattened, and anything that isn't a username is dropped.
function Read-Revoke { @(Read-Json $RevokeFile | ForEach-Object { $_ } | Where-Object { $_ -is [string] -and $_ -cmatch '^[a-z0-9-]{2,24}$' }) }

# Invites are written as <user>.txt.pending and renamed to <user>.txt only once the reviewer list
# holding their hashes is saved (Save-State), so a .txt invite always matches a saved account.
function Write-Invites {
    New-Item -ItemType Directory -Force $InviteDir | Out-Null
    foreach ($u in $new.Keys) {
        $n = $new[$u]
        $f = Join-Path $InviteDir "$u.txt.pending"
        Write-Private $f @"
Hi $($n.name), you have a Game on Paper admin account.

Sign in:  $Login
Username: $u
Password: $($n.password)

Sessions last 12 hours; signing out ends your sessions on every device.

To pick your own password: in the game-on-paper-app repo, from the astro folder, run
    node scripts/admin-account.mjs $u "$($n.name)" reviewer
type the new password (12+ characters) and send $Name the one line it prints. That line
holds only a salted hash, never the password.
"@
    }
}

# Everything a retry needs, saved before the upload. The reviewer list is the last write and the
# commit point: an interruption before it leaves the old list, so a retry neither uploads a hash
# whose invite or session revocation was never saved, nor keeps an invite for a password that
# isn't. Order: invites (pending), sessions to end, owner, then the list; then the invites go live.
function Save-State {
    if ($new.Count) { Write-Invites }
    Write-Private $RevokeFile (ConvertTo-Json -InputObject ([string[]]@($revoke)))
    Write-Private $OwnerFile (ConvertTo-Json -InputObject @{ u = $User; name = $Name })
    Write-Private $Store (ConvertTo-Json -InputObject @($revs.Values) -Depth 3) -Backup
    foreach ($u in $new.Keys) { [IO.File]::Move((Join-Path $InviteDir "$u.txt.pending"), (Join-Path $InviteDir "$u.txt"), $true) }
    foreach ($u in $Remove) { Remove-Item -LiteralPath (Join-Path $InviteDir "$u.txt") -Force -ErrorAction SilentlyContinue }
}

# Invites left in the folder by an earlier run. A <user>.txt.pending one is left only by a run
# interrupted around the commit point: kept if its password matches the saved list (only the rename
# was missed), otherwise deleted (the list never held it; run that command again). A <user>.txt one
# that still matches is an invite not yet sent and deleted, so this run signs it in and opens it
# again; one that no longer matches (the password was since replaced) is deleted. Only a definite
# answer decides: if the check itself fails, the invite may hold the only copy of a saved password,
# so it is kept and the run stops before uploading anything.
function Resolve-Invites {
    if (-not (Test-Path $InviteDir)) { return }
    foreach ($p in @(Get-ChildItem -LiteralPath $InviteDir -File | Where-Object { $_.Name -cmatch '^[a-z0-9-]{2,24}\.txt(\.pending)?$' })) {
        $u = $p.Name -replace '\.txt(\.pending)?$', ''
        $pending = $p.Name.EndsWith('.pending')
        $text = Get-Content -LiteralPath $p.FullName -Raw
        $pw = [regex]::Match($text, '(?m)^Password: (\S+)\s*$').Groups[1].Value
        if (-not $pw) { Die "$($p.FullName) has no password line; delete it yourself if it is not a real invite, then re-run" }
        $verdict = 'no'   # a user the saved list doesn't hold: the list never had this password
        if ($revs.Contains($u)) {
            $e = $revs[$u]
            $verdict = "$((ConvertTo-Json -Compress @{ password = $pw; salt = $e.salt; iter = $e.iter; hash = $e.hash }) | node --no-warnings --input-type=module -e @'
const { pbkdf2 } = await import('./src/utils/adminSession.ts');
let s = ''; for await (const c of process.stdin) s += c;
const e = JSON.parse(s);
console.log(typeof e.hash === 'string' && (await pbkdf2(e.password, e.salt, e.iter)) === e.hash ? 'match' : 'no');
'@ 2>&1)".Trim()
            if ($LASTEXITCODE -ne 0 -or $verdict -notin 'match', 'no') { Die "could not check $($p.FullName) against the saved list ($verdict); it is kept. Fix node and re-run." }
        }
        $txt = Join-Path $InviteDir "$u.txt"
        if ($verdict -eq 'match') {
            if ($pending) { [IO.File]::Move($p.FullName, $txt, $true) }
            $script:waiting[$u] = @{ name = [regex]::Match($text, '^Hi (.+?), you have').Groups[1].Value; password = $pw }
            Warn "$u`: an invite from an earlier run is still in $InviteDir and matches; this run checks it and opens it again (delete the folder once it is sent)"
        } elseif ($pending) {
            Remove-Item -LiteralPath $p.FullName -Force
            Warn "$u`: an earlier run stopped before saving, so its invite was never valid and is deleted; run that command again"
        } else {
            Remove-Item -LiteralPath $p.FullName -Force
            Warn "$u`: an old invite whose password has since been replaced was deleted"
        }
    }
}

if (Test-Path $OwnerFile) {
    $o = Get-Content $OwnerFile -Raw | ConvertFrom-Json
    if (-not $User) { $User = $o.u }
    if (-not $Name -and $User -ceq $o.u) { $Name = $o.name }
}
# (from PowerShell, a comma list holding a display name with a space can spill into -User)
if ($User -and $User -cnotmatch '^[a-z0-9-]{2,24}$') { Die "-User '$User' is not a username (2-24 of a-z, 0-9, -); quote a reviewer list whose display names have spaces: -AddReviewers 'jack:Jack Smith,akshay:Akshay'" }
if (-not $User -or -not $Name) { Die 'first run: pass -User <username> -Name "<Display Name>" for your own (owner) account' }

# 20 characters without look-alikes (0/O, 1/l/I), in groups of 5: ~115 bits
$Alpha = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function New-Password {
    $s = -join (1..20 | ForEach-Object { $Alpha[[Security.Cryptography.RandomNumberGenerator]::GetInt32($Alpha.Length)] })
    $s -replace '(.{5})(?!$)', '$1-'
}

# Sign in through the real form; $true if the site issued a session, which is then signed out.
# Otherwise the Location it answered with (e.g. /admin/login?err=1).
function Test-AdminLogin([string]$u, [string]$p) {
    $h = [Net.Http.HttpClientHandler]::new(); $h.AllowAutoRedirect = $false; $h.UseCookies = $false
    $c = [Net.Http.HttpClient]::new($h)
    try {
        $form = [Collections.Generic.Dictionary[string, string]]::new(); $form['username'] = $u; $form['password'] = $p
        $req = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, "$Site/admin/api/login")
        $c.DefaultRequestHeaders.UserAgent.ParseAdd('gop-admin-accounts/1.0')
        $req.Headers.Add('Origin', $Site); $req.Content = [Net.Http.FormUrlEncodedContent]::new($form)
        try { $r = $c.SendAsync($req).GetAwaiter().GetResult() } catch { return "no answer ($($_.Exception.GetBaseException().Message))" }
        $loc = "$($r.Headers.Location)"
        $set = $null; [void]$r.Headers.TryGetValues('Set-Cookie', [ref]$set)
        $cookie = if ($set) { ($set -join ';' | Select-String 'gop_admin=([^;]+)').Matches | Select-Object -First 1 | ForEach-Object { $_.Groups[1].Value } }
        if ([int]$r.StatusCode -ne 303 -or $loc -ne '/admin' -or -not $cookie) { return $(if ($loc) { $loc } else { "HTTP $([int]$r.StatusCode)" }) }
        $out = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, "$Site/admin/api/logout")
        $out.Headers.Add('Origin', $Site); $out.Headers.Add('Cookie', "gop_admin=$cookie")
        try { $o = $c.SendAsync($out).GetAwaiter().GetResult() } catch { return "signed in, but the test sign-out got no answer; sign in as $u and sign out to end it" }
        if ([int]$o.StatusCode -ne 303 -or "$($o.Headers.Location)" -ne '/admin/login') { return "signed in, but the test sign-out answered $([int]$o.StatusCode) $($o.Headers.Location)" }
        return $true
    } finally { $c.Dispose() }
}

# End every session of a user, on every device: a new random session version (as sign-out does,
# src/utils/adminAuth.ts bumpSessVer; other locations can take about a minute to see it). A name
# removed with -Remove and re-added later can't revive an old cookie.
function Revoke-Sessions([string]$u) {
    $v = 1 + [Security.Cryptography.RandomNumberGenerator]::GetInt32(999999999)
    & $Wrangler kv key put "admin:sessver:$u" "$v" --binding GOP_ADMIN --remote 2>&1 | Out-Null
    $LASTEXITCODE -eq 0
}

# Run from astro/ (node and wrangler read its config) and put your shell back afterwards, even
# when the script is invoked with & or stops early.
$OrigAccount = $env:CLOUDFLARE_ACCOUNT_ID
Push-Location $Astro
try {

Step 'Tools'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Die 'node is not on PATH' }
if (-not (Test-Path $Wrangler)) {
    Write-Host '    installing astro dependencies (npm ci)...'; npm ci --no-audit --no-fund | Out-Null
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $Wrangler)) { Die 'npm ci failed in astro/' }
}
if (-not (Test-Path 'scripts/admin-account.mjs')) { Die "scripts/admin-account.mjs is missing in $Astro (pull main)" }
$nodeV = [version]((node --version) -replace '^v', '')
# the parser check imports the site's TypeScript directly, which needs type stripping (22.18+)
if ($nodeV -lt [version]'22.18') { Die "node $nodeV is too old to load the site's code; install 22.18 or later" }
Ok "node $(node --version), wrangler $((& $Wrangler --version 2>$null | Select-Object -Last 1).Trim())"

# One run at a time: two overlapping runs would each upload their own list over the other's.
if (-not $DryRun) {
    Write-Private (Join-Path $StoreDir '.probe') ''; Remove-Item (Join-Path $StoreDir '.probe')
    try { $script:RunLock = [IO.File]::Open((Join-Path $StoreDir 'run.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
    catch { Die "another run of this script is in progress (lock: $(Join-Path $StoreDir 'run.lock'))" }
}

Step 'Cloudflare login'
# A login that sees several accounts makes every wrangler call fail non-interactively, so the
# script pins the account (exactly one with this name) for the rest of the run. whoami --json,
# not the table, whose box-drawing border depends on the console's code page.
function Get-Who {
    $raw = (& $Wrangler whoami --json 2>$null) -join "`n"
    try { $raw | ConvertFrom-Json } catch { [pscustomobject]@{ loggedIn = $false; accounts = @(); tokenPermissions = @() } }
}
$who = Get-Who
$ids = @($who.accounts | Where-Object { $_.name -ceq $Account } | ForEach-Object { $_.id } | Select-Object -Unique)
if (-not $who.loggedIn -or -not $ids) {
    if ($DryRun) { Die "not signed in to the '$Account' Cloudflare account; run: npx wrangler login (in astro/), then re-run" }
    Write-Host "    not signed in to the '$Account' Cloudflare account; opening the Cloudflare login in your browser..."
    & $Wrangler login
    $who = Get-Who
    $ids = @($who.accounts | Where-Object { $_.name -ceq $Account } | ForEach-Object { $_.id } | Select-Object -Unique)
    if (-not $ids) { Die "still not signed in to the '$Account' account" }
}
if ($ids.Count -ne 1) {
    if ($OrigAccount -and $ids -contains $OrigAccount) { $ids = @($OrigAccount) }
    else { Die "$($ids.Count) Cloudflare accounts are named '$Account'; set CLOUDFLARE_ACCOUNT_ID to the right one ($($ids -join ' or ')) and re-run" }
}
foreach ($p in 'workers_scripts:write', 'workers_kv:write') {
    if ($who.tokenPermissions -notcontains $p) { Die "this login lacks $p; run: npx wrangler login (in astro/)" }
}
$env:CLOUDFLARE_ACCOUNT_ID = $ids[0]
Ok "signed in to $Account, Workers scripts + KV write"

Step 'Current secrets'
$listed = (& $Wrangler secret list 2>&1) -join "`n"
if ($LASTEXITCODE -ne 0) { Die "wrangler secret list failed: $((($listed -replace '\x1b\[[0-9;]*m', '') -split "`n" | Where-Object { $_ -match '\S' } | Select-Object -First 2) -join ' ')" }
$names = [regex]::Matches($listed, '"name":\s*"([^"]+)"') | ForEach-Object { $_.Groups[1].Value }
foreach ($n in 'ADMIN_USER', 'ADMIN_PASS') { if ($names -notcontains $n) { Die "$n is not set; the service account and preview links need it" } }
$haveSecret = $names -contains 'ADMIN_SESSION_SECRET'
$haveAccounts = $names -contains 'ADMIN_ACCOUNTS'
Ok "ADMIN_USER/ADMIN_PASS present; ADMIN_SESSION_SECRET $(if ($haveSecret) {'already set (kept)'} else {'not set yet'}); ADMIN_ACCOUNTS $(if ($haveAccounts) {'set (will be rebuilt)'} else {'not set yet'})"

Step 'Reviewers'
if ($haveAccounts -and -not (Test-Path $Store) -and -not $Rebuild) {
    Die "the site already has accounts but this machine has no reviewer list ($Store), so this run would drop every reviewer. Run it where you set them up, or re-add them all here with -Rebuild."
}
if (Test-Path $OwnerFile) {
    $savedOwner = (Get-Content $OwnerFile -Raw | ConvertFrom-Json).u
    if ($savedOwner -and $savedOwner -cne $User -and -not $Rebuild) { Die "this machine's owner is '$savedOwner', not '$User'; a run here would replace the site's owner. Pass -Rebuild if that is what you mean." }
}
# names: user[:Display Name]; a display name can't hold a comma (commas separate entries)
$AddReviewers = @($AddReviewers | Where-Object { $_ }); $ResetPassword = @($ResetPassword | Where-Object { $_ } | ForEach-Object { ($_ -split ':', 2)[0] })
foreach ($spec in $AddReviewers + $ResetPassword + $Remove) {
    if ((($spec -split ':', 2)[0]) -cnotmatch '^[a-z0-9-]{2,24}$') { Die "'$spec' is not a username (2-24 of a-z, 0-9, -); display names can't contain commas" }
}
$clash = @($Remove | Where-Object { $_ -in (@($AddReviewers | ForEach-Object { ($_ -split ':', 2)[0] }) + $ResetPassword) })
if ($clash) { Die "$($clash -join ', ') is both removed and added/reset in one run; pick one" }
$revs = [ordered]@{}
foreach ($e in Read-Json $Store) { $revs[$e.u] = $e }
Ok "$($revs.Count) kept from earlier runs$(if ($revs.Count) { ': ' + ($revs.Keys -join ', ') })"
$revoke = [Collections.Generic.List[string]]::new()
foreach ($u in Read-Revoke) { if (-not $revoke.Contains($u)) { $revoke.Add($u) } }   # left by an interrupted run
$waiting = [ordered]@{}   # user -> @{ name; password }: invites from earlier runs, still unsent
Resolve-Invites
if ($Reviewers) {
    foreach ($line in Get-Content -LiteralPath $Reviewers) {
        if (-not $line.Trim()) { continue }
        $e = $line | ConvertFrom-Json
        if ($e.role -cne 'reviewer') { Die "entry for '$($e.u)' in $Reviewers is not a reviewer" }
        if ($e.u -ceq $User) { Die "entry in $Reviewers uses the owner's name '$User'" }
        if ($e.u -in $Remove -or $e.u -in $ResetPassword -or $e.u -in @($AddReviewers | ForEach-Object { ($_ -split ':', 2)[0] })) { Die "$($e.u) has an entry in $Reviewers and is also removed, reset or added in this run; pick one" }
        if ($revs.Contains($e.u)) {
            # anyone can make a line for any name, so replacing an existing account's password
            # is only for a line that person sent you
            if ($DryRun) { Warn "$($e.u): the entry in $Reviewers would replace their password (a real run asks first)"; if (-not $revoke.Contains($e.u)) { $revoke.Add($e.u) } }
            else {
                $ans = Read-Host "    replace $($e.u)'s password with the entry in $(Split-Path $Reviewers -Leaf)? Only if $($e.u) sent it to you. [y/N]"
                if ($ans -notmatch '^(y|yes)$') { Die "kept $($e.u)'s password; nothing changed" }
                if (-not $revoke.Contains($e.u)) { $revoke.Add($e.u) }
            }
        }
        $revs[$e.u] = $e; Ok "$($e.u): entry from $Reviewers (their own password)"
    }
}
foreach ($r in $Remove) {
    if ($revs.Contains($r)) { $revs.Remove($r); if (-not $revoke.Contains($r)) { $revoke.Add($r) }; Ok "$r removed (sessions end once the list is live)" }
    else { Warn "$r was not a reviewer" }
}
foreach ($r in $ResetPassword) {
    if ($r -eq $User) { Die "$r is the owner: change your own password by just re-running" }
    if (-not $revs.Contains($r)) { Die "-ResetPassword $r`: no such reviewer (have: $(if ($revs.Count) { $revs.Keys -join ', ' } else { 'none' }))" }
}
$new = [ordered]@{}   # user -> @{ name; password } for the invites
foreach ($spec in $AddReviewers + $ResetPassword) {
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
    if ($reset -and -not $revoke.Contains($u)) { $revoke.Add($u) }
    Ok "$u ($disp): new generated password$(if ($reset) { '; old sessions end once the list is live' })"
}

Step "Your account: $User ($Name, owner)"
if ($DryRun) { $ownerLine = (New-Password) | node scripts/admin-account.mjs $User $Name owner }
else {
    Write-Host '    type your admin password (the one you use now, or a new one; 12+ characters, hidden):'
    $ownerLine = node scripts/admin-account.mjs $User $Name owner
}
if ($LASTEXITCODE -ne 0 -or -not $ownerLine) { Die 'your account entry was not created' }
$list = @($ownerLine | ConvertFrom-Json) + @($revs.Values)
$json = ConvertTo-Json -InputObject @($list) -Compress -Depth 3

# The Worker's own parser, so anything it would reject (a duplicate or reserved name, a bad role,
# salt or hash) stops here instead of silently putting the site back on the shared login.
$verdict = $json | node --no-warnings --input-type=module -e @'
const { parseAdminAccounts } = await import('./src/utils/adminSession.ts');
let s = ''; for await (const c of process.stdin) s += c;
const r = parseAdminAccounts(s);
console.log(r && 'accounts' in r ? 'ok' : (r ? r.error : 'empty'));
'@
if ($LASTEXITCODE -ne 0 -or "$verdict".Trim() -ne 'ok') { Die "the site would reject this account list ($("$verdict".Trim())); nothing uploaded" }
Ok "$($list.Count) account(s), valid for the site: $(($list | ForEach-Object { "$($_.u) ($($_.role))" }) -join ', ')"


if ($DryRun) {
    if ($new.Count) { Step 'Invites (dry run, deleted again)'; Write-Invites; Remove-Item $InviteDir -Recurse -Force }
    Step 'Dry run'
    Ok "built and validated $($list.Count) account(s)$(if ($revoke.Count) { "; would end the sessions of $($revoke -join ', ')" })"
    Warn 'not done in a dry run: the upload, ending sessions, the live login-page check and the reviewer sign-ins'
    return
}

# Saved before the upload: if anything below fails or is interrupted, re-running with no arguments
# finishes the job from this state (an invite stays valid; its account exists once the upload lands).
Step 'Saving the account list on this machine'
Save-State
Ok "your username and the reviewer entries (hashes only) are in $StoreDir"
foreach ($u in $new.Keys) { Ok "invite: $u -> $(Join-Path $InviteDir "$u.txt") (send it only once this run finishes)" }

if (-not $haveSecret) {
    Step 'Setting ADMIN_SESSION_SECRET (random, never shown)'
    $s = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    $s | & $Wrangler secret put ADMIN_SESSION_SECRET | Out-Null
    Remove-Variable s
    if ($LASTEXITCODE -ne 0) { Die 'wrangler secret put ADMIN_SESSION_SECRET failed; nothing else changed. Re-run to try again.' }
    Ok 'set'
}
Step 'Setting ADMIN_ACCOUNTS'
$json | & $Wrangler secret put ADMIN_ACCOUNTS | Out-Null
if ($LASTEXITCODE -ne 0) { Die 'wrangler secret put ADMIN_ACCOUNTS failed. Don''t send any invite yet; re-run with no arguments to retry.' }
Ok 'set'

if ($revoke.Count) {
    Step 'Ending sessions'
    $left = @($revoke | Where-Object { if (Revoke-Sessions $_) { Ok "$_`: every session ended (everywhere within about a minute)"; $false } else { Warn "$_`: could not end sessions (KV write failed); re-run to retry"; $true } })
    Write-Private $RevokeFile (ConvertTo-Json -InputObject ([string[]]@($left)))
}

Step 'Checking the live site'
# Only the first upload switches the login page; after that it already shows named accounts, and
# the parser check above is what vouches for the new list.
$deadline = (Get-Date).AddSeconds(120)
do {
    try { $html = (Invoke-WebRequest "$($Login)?t=$([guid]::NewGuid().ToString('N'))" -UseBasicParsing).Content } catch { $html = '' }
    if ($html -match 'Sign in with your own account') { Ok "the login page is in named-account mode$(if ($haveAccounts) { ' (it was already)' })"; break }
    Start-Sleep -Seconds 5
} while ((Get-Date) -lt $deadline)
if ($html -notmatch 'Sign in with your own account') {
    Die 'after 2 minutes the login page still shows the shared login, so the Worker rejected a value. Check: npx wrangler tail (it logs which field, never the value)'
}

$send = [ordered]@{}   # every invite to check and open: still waiting from earlier runs, then new
foreach ($u in $waiting.Keys) { if (-not $new.Contains($u) -and $revs.Contains($u)) { $send[$u] = $waiting[$u] } }
foreach ($u in $new.Keys) { $send[$u] = $new[$u] }
if ($send.Count) {
    # Every failed sign-in counts toward this IP's lock (10 per 15 min, shared with your own
    # sign-ins), so: wait for the new version to reach every location, then spend at most 4
    # failures on the whole batch.
    Write-Host '    waiting 30 s for the new accounts to reach every location...'
    Start-Sleep -Seconds 30
    $budget = 4; $bad = @()
    foreach ($u in $send.Keys) {
        if ($budget -le 0) { $bad += $u; continue }
        $res = Test-AdminLogin $u $send[$u].password
        if ($res -ne $true -and "$res" -match 'err=1') { $budget--; if ($budget -gt 0) { Start-Sleep -Seconds 30; $res = Test-AdminLogin $u $send[$u].password; if ($res -ne $true -and "$res" -match 'err=1') { $budget-- } } }
        if ($res -eq $true) { Ok "$u can sign in (test session signed out)" } else { Warn "$u not confirmed ($res)"; $bad += $u }
    }
    if ($bad) { Warn "sign in as $($bad -join ', ') yourself in a few minutes before sending those invites" }
}

Step 'Done'
if ($send.Count) {
    Write-Host "    Send each invite in $InviteDir as a private message (a DM, not a channel), then delete the folder."
    foreach ($u in $send.Keys) {
        $f = Join-Path $InviteDir "$u.txt"
        if ($IsWindows) { Start-Process notepad.exe $f } else { Invoke-Item $f }
    }
}
if ($haveAccounts) { Write-Host '    Your own session stays signed in.' }
else { Write-Host "    Named accounts are live: sign in again at $Login as '$User' (the old shared-login session no longer works)." }
Write-Host '    The purge workflow and preview links keep using ADMIN_USER / ADMIN_PASS.'

} finally {
    if ($script:RunLock) { $script:RunLock.Dispose(); $script:RunLock = $null }
    Pop-Location
    $env:CLOUDFLARE_ACCOUNT_ID = $OrigAccount
}
