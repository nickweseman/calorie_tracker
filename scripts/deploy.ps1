# One-command deploy script for Body Tracker (Phase 14 WS7):
#   1. Runs npm run build FIRST (aborts before touching DB if build fails)
#   2. Takes a pre-migration DB dump (unless -SkipBackup)
#   3. Runs npm run db:migrate
#   4. Restarts BodyTracker-Server
#   5. Verifies http://127.0.0.1:3000/api/health and prints live server version

param(
    [switch]$SkipBackup
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repoRoot
$env:Path = "C:\Program Files\nodejs;$env:Path"

Write-Output "Step 1/5: Building workspaces..."
& npm run build
if ($LASTEXITCODE -ne 0) { throw "Build failed; aborting deploy before touching DB." }

if (-not $SkipBackup) {
    Write-Output "Step 2/5: Pre-migration database backup..."
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'backup-db.ps1')
    if ($LASTEXITCODE -ne 0) { throw "Pre-migration backup failed; aborting deploy." }
}

Write-Output "Step 3/5: Applying database migrations..."
& npm run db:migrate
if ($LASTEXITCODE -ne 0) { throw "db:migrate failed; aborting deploy." }

Write-Output "Step 4/5: Restarting BodyTracker-Server..."
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'restart-server.ps1')
if ($LASTEXITCODE -ne 0) { throw "Server restart failed." }

Write-Output "Step 5/5: Checking health & version..."
$healthy = $false
for ($i = 0; $i -lt 15; $i++) {
    try {
        $h = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 3
        if ($h.ok -eq $true) {
            $healthy = $true
            break
        }
    } catch {
        Start-Sleep -Seconds 1
    }
}
if (-not $healthy) { throw "Server failed health check after restart." }

$expectedCommit = (& git rev-parse --short HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or -not $expectedCommit) {
    throw "Could not determine git HEAD commit."
}

$ver = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/version' -TimeoutSec 3
if ($ver.commit -ne $expectedCommit) {
    throw "Live server commit mismatch: expected $expectedCommit, got '$($ver.commit)' (version=$($ver.version))."
}
Write-Output "DEPLOY OK: version=$($ver.version) commit=$($ver.commit) health=ok"
