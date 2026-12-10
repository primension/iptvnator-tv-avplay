# Package, sign and install the TV app
#
#   .\scripts\build-and-install-tv.ps1 -Repo C:\iptvnator -TvIp 192.168.1.50
#
param(
    [string]$Repo = 'C:\iptvnator',
    [Parameter(Mandatory = $true)][string]$TvIp,
    [string]$Profile = 'PublicDev',
    [string]$BackupDir = "$env:USERPROFILE\IPTVnator-backup"
)

$ErrorActionPreference = 'Stop'
$tizenBin = 'C:\tizen-studio\tools'
$tizenIde = 'C:\tizen-studio\tools\ide\bin'
$env:PATH = "$tizenBin;$tizenIde;$env:PATH"

if (-not (Get-Command tizen -ErrorAction SilentlyContinue)) {
    throw "tizen CLI not found. Install Tizen Studio and check $tizenBin."
}

Push-Location $Repo
try {
    # keep the currently packaged wgt as a rollback point
    $existing = Get-ChildItem 'dist\tv-tizen-package\*.wgt' -ErrorAction SilentlyContinue
    if ($existing) {
        New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
        Copy-Item $existing[0].FullName (Join-Path $BackupDir 'IPTVnatorT.TV_0.1.25.working.wgt') -Force
        Write-Host "backup: $BackupDir\IPTVnatorT.TV_0.1.25.working.wgt"
    }

    $env:TIZEN_SIGNING_PROFILE = $Profile
    Write-Host "packaging with profile $Profile..."
    pnpm nx run tv:package-tizen
    if ($LASTEXITCODE -ne 0) { throw "packaging failed" }

    $wgt = Get-ChildItem 'dist\tv-tizen-package\IPTVnatorT.TV_*.wgt' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $wgt) { throw "no wgt produced" }
    Write-Host "package: $($wgt.Name) ($([math]::Round($wgt.Length/1KB)) KB)"

    Write-Host "connecting to $TvIp..."
    sdb connect "${TvIp}:26101" | Out-Host

    Write-Host "installing..."
    tizen install -s "${TvIp}:26101" -n $wgt.Name -- $wgt.DirectoryName
    if ($LASTEXITCODE -ne 0) { throw "install failed (certificate profile? TV offline?)" }

    Write-Host "launching..."
    tizen run -s "${TvIp}:26101" -p IPTVnatorT.TV | Out-Host
}
finally {
    Pop-Location
}
