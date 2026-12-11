#Requires -Version 5.1
<#
.SYNOPSIS
    One-shot installer for IPTVnator TV with the AVPlay playback engine and the
    companion backend (this bundle).

.DESCRIPTION
    Does the whole chain on a Windows machine:
      1. checks / installs the toolchain prerequisites it can (node, git, ffmpeg via winget)
      2. clones or reuses an IPTVnator checkout and applies the AVPlay patch
      3. builds the companion backend and prepares it to run (launcher + autostart)
      4. creates a Tizen signing profile (author certificate + Tizen public distributor)
      5. builds, signs and installs the TV app over sdb, then launches it
      6. verifies backend + TV reachability and prints the exact settings to enter

.PARAMETER Mode
    all (default) | backend | tv

.PARAMETER TvIp
    LAN IP of the TV (required for Mode all/tv). Developer mode + this PC as
    developer IP must already be set on the TV.

.PARAMETER RepoPath
    Where the IPTVnator source lives / will be cloned to. Default C:\iptvnator

.PARAMETER AuthorPfx
    Reuse an existing author certificate (.p12). Omit to generate a fresh one.
    The author certificate does NOT have to be unique for a TV to accept the
    package - the distributor certificate is the part the TV checks - but a
    private key should never be published, so generating one locally is the
    default.

.PARAMETER AuthorPassword
    Password of -AuthorPfx (ignored when generating).

.PARAMETER DryRun
    Print every step and check the tools without changing anything.

.EXAMPLE
    .\install.ps1 -TvIp 192.168.1.50

.EXAMPLE
    .\install.ps1 -Mode backend

.EXAMPLE
    .\install.ps1 -TvIp 192.168.1.50 -DryRun
#>
[CmdletBinding()]
param(
    [ValidateSet('all', 'backend', 'tv')]
    [string]$Mode = 'all',

    [string]$TvIp,

    [string]$RepoPath = 'C:\iptvnator',

    [string]$BundlePath = $PSScriptRoot,

    [string]$AuthorPfx,
    [string]$AuthorPassword,

    [string]$TizenStudioPath,
    [switch]$InstallTizenStudio,
    [string]$DistributorPfx,
    [string]$DistributorPassword,

    [string]$ProfileName = 'PublicDev',
    [string]$AuthorName = 'iptvnator',
    [string]$AuthorPass = 'tizen1234',
    [string]$BackendPort = '3333',
    [string]$BackendHost,

    [switch]$SkipPrereqInstall,
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$script:Step = 0
$script:Problems = @()

# --------------------------------------------------------------------------- helpers
function Write-Step([string]$text) {
    $script:Step++
    Write-Host ""
    Write-Host ("[{0}] {1}" -f $script:Step, $text) -ForegroundColor Cyan
}

function Write-Ok([string]$text) { Write-Host "    ok    $text" -ForegroundColor Green }
function Write-Note([string]$text) { Write-Host "    note  $text" -ForegroundColor Yellow }
function Write-Fail([string]$text) {
    Write-Host "    FAIL  $text" -ForegroundColor Red
    $script:Problems += $text
}

function Invoke-Step([string]$label, [scriptblock]$action) {
    if ($DryRun) { Write-Note "dry run: $label"; return }
    & $action
}

function Test-Command([string]$name) {
    return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}

function Add-ToPath([string]$path) {
    if ((Test-Path $path) -and ($env:PATH -notlike "*$path*")) {
        $env:PATH = "$path;$env:PATH"
    }
}

function Get-LanAddress {
    try {
        $address = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
            Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } |
            Sort-Object -Property { $_.InterfaceAlias -notmatch 'Wi-Fi|Ethernet' } |
            Select-Object -First 1
        if ($address) { return $address.IPAddress }
    } catch { }
    return $null
}

function Resolve-TizenStudio {
    param([string]$Hint)

    $candidates = @()
    if ($Hint) { $candidates += $Hint }
    if ($env:TIZEN_STUDIO) { $candidates += $env:TIZEN_STUDIO }
    $tizenCommand = Get-Command tizen -ErrorAction SilentlyContinue
    if ($tizenCommand) {
        # …\tizen-studio\tools\ide\bin\tizen.bat -> root is three levels up
        $candidates += (Resolve-Path (Join-Path (Split-Path $tizenCommand.Source) '..\..\..') -ErrorAction SilentlyContinue).Path
    }
    $candidates += @(
        'C:\tizen-studio',
        'D:\tizen-studio',
        (Join-Path $env:LOCALAPPDATA 'Tizen'),
        (Join-Path $env:USERPROFILE 'tizen-studio')
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path (Join-Path $candidate 'tools\ide\bin\tizen.bat'))) { return $candidate }
    }
    return $null
}

function Install-TizenStudioCli {
    # web-cli variant: the command line tools only, which is all this installer needs
    $url = 'https://download.tizen.org/sdk/Installer/tizen-studio_6.1/web-cli_Tizen_Studio_6.1_windows-64.exe'
    $target = Join-Path $env:TEMP 'web-cli_Tizen_Studio_windows-64.exe'
    Write-Host "    downloading Tizen Studio CLI (~295 MB) from download.tizen.org"
    Invoke-WebRequest $url -OutFile $target -TimeoutSec 1800
    Write-Host "    launching the Tizen Studio installer (interactive: accept the licence and pick C:\tizen-studio)"
    Start-Process -FilePath $target -Wait
    Write-Host "    afterwards install the TV extension in Tizen Studio:"
    Write-Host "      Package Manager -> install 'TV Extensions-5.5' (or the version matching the TV)"
}

function Find-Distributor {
    param([string]$Root, [string]$Explicit, [string]$ExplicitPassword)

    if ($Explicit) {
        if (-not (Test-Path $Explicit)) { return $null }
        return @{ Path = $Explicit; Pass = $(if ($ExplicitPassword) { $ExplicitPassword } else { 'tizen' }) }
    }

    $candidates = @(
        @{ Path = (Join-Path $Root 'tools\tizen-core\certificates\distributor\tizen_public_signer.p12'); Pass = 'tizenpkcs12passfordsigner' },
        @{ Path = (Join-Path $Root 'tools\certificate-generator\certificates\distributor\public_signer.p12'); Pass = 'tizen' },
        @{ Path = (Join-Path $Root 'tools\certificate-generator\certificates\distributor\sdk-public\tizen-distributor-signer.p12'); Pass = 'tizen' },
        @{ Path = (Join-Path $Root 'tools\certificate-generator\certificates\distributor\tizen-distributor-signer.p12'); Pass = 'tizen' }
    )
    return ($candidates | Where-Object { Test-Path $_.Path } | Select-Object -First 1)
}

function Write-DevModeHelp {
    Write-Host ""
    Write-Host "    Enable developer mode on the TV first:" -ForegroundColor Yellow
    Write-Host "      1. Home -> Apps, then press 1 2 3 4 5 on the remote"
    Write-Host "      2. Developer mode = On"
    Write-Host "      3. enter this PC's IP address"
    Write-Host "      4. restart the TV (dev mode only becomes active after the reboot)"
    Write-Host "      check from the PC:  Invoke-RestMethod http://<TV-IP>:8001/api/v2/   (developerMode = 1)"
    Write-Host "      and:                sdb connect <TV-IP>:26101"
    Write-Host ""
}

function Install-WingetPackage([string]$id) {
    if (-not (Test-Command winget)) { Write-Fail "winget missing, cannot install $id automatically"; return }
    Write-Host "    installing $id via winget"
    winget install --id $id -e --source winget --accept-source-agreements --accept-package-agreements --silent --disable-interactivity | Out-Host
}

# --------------------------------------------------------------------------- banner
Write-Host @"
===========================================================
 IPTVnator TV - AVPlay engine + companion backend install
 Mode: $Mode   DryRun: $DryRun
===========================================================
"@ -ForegroundColor Cyan

# --------------------------------------------------------------------------- 1. prerequisites
Write-Step "Checking prerequisites"

foreach ($path in @('C:\tizen-studio\tools', 'C:\tizen-studio\tools\ide\bin')) { Add-ToPath $path }
Add-ToPath (Split-Path (Get-Command node -ErrorAction SilentlyContinue).Source -ErrorAction SilentlyContinue)

if (-not (Test-Command git)) {
    if ($SkipPrereqInstall) { Write-Fail 'git is missing' }
    else { Invoke-Step 'install git' { Install-WingetPackage 'Git.Git' }; Add-ToPath 'C:\Program Files\Git\cmd' }
}
if (Test-Command git) { Write-Ok "git $((git --version) -replace 'git version ','')" } else { Write-Fail 'git missing' }

if (-not (Test-Command node)) {
    if ($SkipPrereqInstall) { Write-Fail 'node is missing' }
    else { Invoke-Step 'install node LTS' { Install-WingetPackage 'OpenJS.NodeJS.LTS' }; Add-ToPath 'C:\Program Files\nodejs' }
}
if (Test-Command node) { Write-Ok "node $(node --version)" } else { Write-Fail 'node missing' }

if (-not (Test-Command pnpm)) {
    if (Test-Command corepack) { Invoke-Step 'enable pnpm through corepack' { corepack enable | Out-Host } }
    else { Write-Note 'corepack missing; enable it with: npm i -g corepack' }
}
if (Test-Command pnpm) { Write-Ok "pnpm $((pnpm --version))" } else { Write-Note 'pnpm not on PATH yet (npm i -g corepack && corepack enable)' }

if (-not (Test-Command ffmpeg) -and -not $SkipPrereqInstall) {
    Invoke-Step 'install ffmpeg' { Install-WingetPackage 'Gyan.FFmpeg' }
}
if (Test-Command ffmpeg) { Write-Ok "ffmpeg found: $((Get-Command ffmpeg).Source)" } else { Write-Note 'ffmpeg not found - subtitle extraction route will answer 502' }

$TizenRoot = $null
if ($Mode -ne 'backend') {
    $TizenRoot = Resolve-TizenStudio -Hint $TizenStudioPath
    if (-not $TizenRoot -and $InstallTizenStudio -and -not $DryRun) {
        Write-Note 'Tizen Studio not found, installing the CLI variant'
        Install-TizenStudioCli
        $TizenRoot = Resolve-TizenStudio -Hint $TizenStudioPath
    }
    if (-not $TizenRoot) { $TizenRoot = Resolve-TizenStudio -Hint $TizenStudioPath }

    if ($TizenRoot) {
        Add-ToPath (Join-Path $TizenRoot 'tools')
        Add-ToPath (Join-Path $TizenRoot 'tools\ide\bin')
        Write-Ok "Tizen Studio: $TizenRoot"
    } else {
        Write-Fail 'Tizen Studio not found. Install it once (web-cli variant is enough):'
        Write-Host '        https://download.tizen.org/sdk/Installer/tizen-studio_6.1/web-cli_Tizen_Studio_6.1_windows-64.exe'
        Write-Host '      then add the TV extension (Package Manager: "TV Extensions-5.5") and re-run'
        Write-Host '      or pass -InstallTizenStudio to let this script download and start the installer.'
    }

    if (Test-Command tizen) { Write-Ok "tizen CLI: $((Get-Command tizen).Source)" } else { Write-Fail 'tizen CLI still not on PATH' }
    if (Test-Command sdb) { Write-Ok "sdb: $((Get-Command sdb).Source)" } else { Write-Fail 'sdb not found (expected inside Tizen Studio: tools\sdb.exe)' }
}

if (-not $BackendHost) { $BackendHost = Get-LanAddress }
if ($BackendHost) { Write-Ok "backend will advertise http://${BackendHost}:$BackendPort" }
else { Write-Note 'could not detect a LAN address; pass -BackendHost <ip>' }

if ($Mode -ne 'backend' -and -not $TvIp) { Write-Fail 'TvIp is required for Mode all/tv (e.g. -TvIp 192.168.1.50)' }

# --------------------------------------------------------------------------- 2. source
if ($Mode -ne 'backend') {
    Write-Step "Preparing the IPTVnator source in $RepoPath"

    if (-not (Test-Path (Join-Path $RepoPath '.git'))) {
        Invoke-Step "clone into $RepoPath" {
            git clone --depth 1 --branch v0.26.0 https://github.com/4gray/iptvnator.git $RepoPath | Out-Host
            if ($LASTEXITCODE -ne 0) { throw 'git clone failed' }
        }
    } else {
        Write-Ok "existing checkout: $RepoPath"
    }

    if (Test-Path (Join-Path $RepoPath '.git')) {
        $patch = Join-Path $BundlePath 'patch\iptvnator-v26-port.patch'
        Push-Location $RepoPath
        try {
            $already = (git diff --name-only) -join ' '
            if ($already -match 'avplay-engine' -or $already -match 'IPTVnator6') {
                Write-Ok 'patch already applied'
            } elseif (Test-Path $patch) {
                Invoke-Step 'apply the AVPlay patch' {
                    git apply --check $patch
                    if ($LASTEXITCODE -ne 0) { throw "patch does not apply - upstream moved; see patch/files/" }
                    git apply $patch
                    if ($LASTEXITCODE -ne 0) { throw 'git apply failed' }
                }
                if (-not $DryRun) { Write-Ok 'patch applied' }
            } else {
                Write-Fail "patch not found: $patch"
            }

            Invoke-Step 'pnpm install' {
                pnpm install --frozen-lockfile --ignore-scripts | Out-Host
            }
            if (-not $DryRun) { Write-Ok 'dependencies installed' }
        }
        finally { Pop-Location }
    }
}

# --------------------------------------------------------------------------- 3. backend
if ($Mode -ne 'tv') {
    Write-Step 'Building the companion backend'

    Invoke-Step 'pnpm nx build web-backend' {
        Push-Location $RepoPath
        try {
            pnpm nx build web-backend | Out-Host
            if ($LASTEXITCODE -ne 0) { throw 'backend build failed' }
        }
        finally { Pop-Location }
    }
    if (-not $DryRun) {
        if (Test-Path (Join-Path $RepoPath 'dist\apps\web-backend\main.cjs')) { Write-Ok 'dist/apps/web-backend/main.cjs' }
        else { Write-Fail 'backend bundle not produced' }
    }

    $ffmpeg = (Get-Command ffmpeg -ErrorAction SilentlyContinue).Source
    $ffprobe = (Get-Command ffprobe -ErrorAction SilentlyContinue).Source
    $launcher = Join-Path $RepoPath 'run-backend.cmd'
    $launcherBody = @"
@echo off
rem generated by install.ps1 - safe to edit
set REPO=$RepoPath
set FFMPEG_BIN=$(if ($ffmpeg) { Split-Path $ffmpeg } else { 'C:\ffmpeg\bin' })
set LAN_IP=$BackendHost
set PORT=$BackendPort

cd /d %REPO%
set PATH=%FFMPEG_BIN%;%PATH%
set IPTVNATOR_FFMPEG=%FFMPEG_BIN%\ffmpeg.exe
set IPTVNATOR_FFPROBE=%FFMPEG_BIN%\ffprobe.exe
set PORT=%PORT%
set CLIENT_URL=http://%LAN_IP%:%PORT%
set BACKEND_URL=/api
set IPTVNATOR_PROXY_ALLOW_PRIVATE_NETWORKS=1

:loop
"C:\Program Files\nodejs\node.exe" dist\apps\web-backend\main.cjs >> backend.log 2>&1
timeout /t 5 /nobreak >nul
goto loop
"@
    Invoke-Step 'write run-backend.cmd' { [IO.File]::WriteAllText($launcher, $launcherBody) }
    if (-not $DryRun) { Write-Ok "launcher: $launcher" }

    $startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
    Invoke-Step 'register autostart' {
        New-Item -ItemType Directory -Force -Path $startup | Out-Null
        Copy-Item $launcher (Join-Path $startup 'IPTVnator TV backend.cmd') -Force
    }
    if (-not $DryRun) { Write-Ok 'starts with Windows (Startup folder)' }

    Invoke-Step 'open inbound firewall for the port' {
        try {
            if (-not (Get-NetFirewallRule -DisplayName "IPTVnator backend $BackendPort" -ErrorAction SilentlyContinue)) {
                New-NetFirewallRule -DisplayName "IPTVnator backend $BackendPort" -Direction Inbound -Protocol TCP `
                    -LocalPort $BackendPort -Action Allow -Profile Private,Domain | Out-Null
            }
            Write-Ok "firewall rule for TCP $BackendPort"
        } catch { Write-Note 'could not add a firewall rule (needs admin); allow the port manually if the TV cannot connect' }
    }

    Invoke-Step 'start the backend' {
        $listening = Get-NetTCPConnection -LocalPort $BackendPort -State Listen -ErrorAction SilentlyContinue
        if ($listening) { Write-Ok "already listening on $BackendPort" }
        else { Start-Process -FilePath $launcher -WindowStyle Hidden | Out-Null }
    }

    if (-not $DryRun) {
        Start-Sleep -Seconds 6
        try {
            $health = Invoke-RestMethod "http://127.0.0.1:$BackendPort/health" -TimeoutSec 8
            Write-Ok "backend health: $($health.status)"
        } catch { Write-Fail "backend did not answer on port $BackendPort" }
    }
}

# --------------------------------------------------------------------------- 4. certificates
if ($Mode -ne 'backend') {
    Write-Step 'Tizen signing profile'

    if ($DryRun) {
        Write-Note 'would create/reuse an author certificate and pair it with the Tizen public distributor'
    } else {
        $certDir = Join-Path $env:USERPROFILE 'tizencert-public'
        New-Item -ItemType Directory -Force -Path $certDir | Out-Null
        $author = Join-Path $certDir 'author.p12'
        $authorPassToUse = $AuthorPass

        if ($AuthorPfx) {
            if (-not (Test-Path $AuthorPfx)) { Write-Fail "AuthorPfx not found: $AuthorPfx" }
            else {
                Copy-Item $AuthorPfx $author -Force
                if ($AuthorPassword) { $authorPassToUse = $AuthorPassword }
                Write-Ok "reusing author certificate $AuthorPfx"
            }
        } elseif (Test-Path $author) {
            Write-Ok "author certificate already present ($author)"
        } else {
            Write-Host '    generating an author certificate (private key stays on this machine)'
            Push-Location $certDir
            try {
                tizen certificate -a $AuthorName -p $AuthorPass -c SE -n 'IPTVnator' -f author 2>&1 | Out-Host
            }
            finally { Pop-Location }
            if (Test-Path $author) { Write-Ok "author certificate created" } else { Write-Fail 'author certificate was not created' }
        }

        # the distributor the TV actually trusts: the one bundled with Tizen Studio
        $distributor = Find-Distributor -Root $TizenRoot -Explicit $DistributorPfx -ExplicitPassword $DistributorPassword
        if (-not $distributor) {
            Write-Fail 'Tizen public distributor (.p12) not found inside Tizen Studio.'
            Write-Host '      It ships with Tizen Studio - this bundle does not redistribute it:'
            Write-Host '        tools\tizen-core\certificates\distributor\tizen_public_signer.p12'
            Write-Host '      Install/repair Tizen Studio, or pass your own with:'
            Write-Host '        -DistributorPfx <file.p12> -DistributorPassword <password>'
        } else {
            Write-Ok "distributor: $($distributor.Path)"
            $existing = (tizen security-profiles list 2>&1) -join "`n"
            if ($existing -notmatch [regex]::Escape($ProfileName)) {
                tizen security-profiles add -n $ProfileName -a $author -p $authorPassToUse `
                    -d $distributor.Path -dp $distributor.Pass -A 2>&1 | Out-Host
            } else {
                Write-Ok "profile '$ProfileName' already exists"
            }
            tizen security-profiles list 2>&1 | Out-Host
        }
    }
}

# --------------------------------------------------------------------------- 5. TV app
if ($Mode -ne 'backend') {
    Write-Step 'Building, signing and installing the TV app'
    if (-not $TvIp) {
        Write-Fail 'no -TvIp given, skipping the TV app'
    } elseif ($DryRun) {
        Write-Note "would package with profile $ProfileName and install on $TvIp"
    } else {
        Push-Location $RepoPath
        try {
            $env:TIZEN_SIGNING_PROFILE = $ProfileName
            pnpm nx run tv:package-tizen | Out-Host
            if ($LASTEXITCODE -ne 0) { throw 'package-tizen failed' }

            $wgt = Get-ChildItem 'dist\tv-tizen-package\IPTVnator6.TV_*.wgt' |
                Sort-Object LastWriteTime -Descending | Select-Object -First 1
            if (-not $wgt) { throw 'no wgt produced' }
            Write-Ok "package: $($wgt.Name) ($([math]::Round($wgt.Length / 1KB)) KB)"

            $backup = Join-Path $env:USERPROFILE 'IPTVnator-backup'
            New-Item -ItemType Directory -Force -Path $backup | Out-Null
            Copy-Item $wgt.FullName (Join-Path $backup 'IPTVnator6.TV_0.1.25.working.wgt') -Force
            Write-Ok "rollback copy: $backup"

            try {
                $tvApi = Invoke-RestMethod "http://${TvIp}:8001/api/v2/" -TimeoutSec 8
                if ("$($tvApi.device.developerMode)" -ne '1') { Write-Note 'TV reports developer mode = 0' ; Write-DevModeHelp }
                else { Write-Ok "TV $($tvApi.device.modelName) reachable, developer mode on" }
            } catch {
                Write-Note "could not read http://${TvIp}:8001/api/v2/ - is the IP right?"
                Write-DevModeHelp
            }

            $connect = (sdb connect "${TvIp}:26101" 2>&1) -join ' '
            Write-Host "    sdb: $connect"
            if ($connect -notmatch 'connected') {
                Write-DevModeHelp
                throw 'sdb could not connect to the TV'
            }

            tizen install -s "${TvIp}:26101" -n $wgt.Name -- $wgt.DirectoryName | Out-Host
            if ($LASTEXITCODE -ne 0) {
                Write-DevModeHelp
                throw 'install failed (certificate profile, developer mode or TV offline)'
            }
            Write-Ok 'installed'

            tizen run -s "${TvIp}:26101" -p IPTVnator6.TV | Out-Host
            Write-Ok 'launched'
        }
        catch {
            Write-Fail $_.Exception.Message
        }
        finally { Pop-Location }
    }
}

# --------------------------------------------------------------------------- 6. verify + next steps
Write-Step 'Verification'

if ($Mode -ne 'tv' -and -not $DryRun) {
    try {
        $conn = Invoke-RestMethod "http://${BackendHost}:$BackendPort/tv/connection" -TimeoutSec 8
        Write-Ok "TV pairing endpoint: $($conn | ConvertTo-Json -Compress)"
    } catch { Write-Fail "http://${BackendHost}:$BackendPort/tv/connection did not answer" }
}

if ($Mode -ne 'backend' -and -not $DryRun -and $TvIp) {
    try {
        $api = Invoke-RestMethod "http://${TvIp}:8001/api/v2/" -TimeoutSec 8
        Write-Ok "TV reachable: $($api.device.modelName) developerMode=$($api.device.developerMode)"
    } catch { Write-Note "could not read http://${TvIp}:8001/api/v2/ (developer mode off?)" }
}

Write-Host ""
Write-Host '--- enter this on the TV -------------------------------------------' -ForegroundColor Cyan
Write-Host "  Settings > Backend URL : http://${BackendHost}:$BackendPort"
Write-Host '  Settings > Playback > Preferred subtitle language'
Write-Host '  Add source > Stalker portal, or "Add from your phone":'
Write-Host "     http://${BackendHost}:$BackendPort/tv/setup"
Write-Host '------------------------------------------------------------------' -ForegroundColor Cyan

Write-Host ""
Write-Host 'Backend control:' -ForegroundColor Cyan
Write-Host "  start : $RepoPath\run-backend.cmd"
Write-Host "  app   : IPTVnator v26  (app id IPTVnator6.TV)"
Write-Host "  log   : $RepoPath\backend.log"
Write-Host "  stop  : Stop-Process -Id (Get-NetTCPConnection -LocalPort $BackendPort -State Listen).OwningProcess"

if ($script:Problems.Count) {
    Write-Host ""
    Write-Host 'Problems:' -ForegroundColor Red
    $script:Problems | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    exit 1
}

Write-Host ""
Write-Host 'Install finished.' -ForegroundColor Green
