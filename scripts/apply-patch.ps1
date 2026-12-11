# Apply this bundle to a fresh IPTVnator clone
#
#   .\scripts\apply-patch.ps1 -Repo C:\iptvnator -Bundle (Split-Path $PSScriptRoot)
#
param(
    [string]$Repo = 'C:\iptvnator',
    [string]$Bundle = (Split-Path $PSScriptRoot)
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path (Join-Path $Repo '.git'))) {
    throw "$Repo is not a git clone. Clone https://github.com/4gray/iptvnator at tag v0.26.0 first."
}

$patch = Join-Path $Bundle 'patch\iptvnator-v26-port.patch'
if (-not (Test-Path $patch)) { throw "Patch not found: $patch" }

Push-Location $Repo
try {
    git status --porcelain | ForEach-Object { Write-Host "local change: $_" }

    Write-Host "checking the patch still applies..."
    git apply --check $patch
    if ($LASTEXITCODE -ne 0) {
        throw "Patch does not apply cleanly. The upstream tree moved; see patch/files/ for the standalone modules."
    }

    Write-Host "applying..."
    git apply $patch
    if ($LASTEXITCODE -ne 0) { throw "git apply failed" }

    Write-Host "installing dependencies (scripts skipped: not needed for the TV package)..."
    pnpm install --frozen-lockfile --ignore-scripts

    Write-Host "`nPatched. Next:" -ForegroundColor Green
    Write-Host "  pnpm nx build web-backend           # companion backend"
    Write-Host "  `$env:TIZEN_SIGNING_PROFILE='PublicDev'; pnpm nx run tv:package-tizen"
    Write-Host "  → dist/tv-tizen-package/IPTVnator6.TV_<version>.wgt  (app id IPTVnator6.TV)"
}
finally {
    Pop-Location
}
