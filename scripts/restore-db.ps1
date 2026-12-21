# Safe PostgreSQL restore script for Body Tracker (Phase 14 WS7).
# Defaults to restoring into a scratch database (`calories_restore_test`) so
# testing a backup can never accidentally overwrite production.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\restore-db.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\restore-db.ps1 -DumpFile .\backups\calories-2026-12-16-031500.dump -TargetDb calories_restore_test
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\restore-db.ps1 -DumpFile <file> -TargetDb calories -AllowProd

param(
    [string]$DumpFile = '',
    [string]$TargetDb = 'calories_restore_test',
    [switch]$AllowProd
)

$ErrorActionPreference = 'Stop'

if ($TargetDb -eq 'calories' -and -not $AllowProd) {
    throw "Refusing to overwrite production database 'calories' without -AllowProd."
}

$repoRoot   = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
. (Join-Path $PSScriptRoot 'RuntimePaths.ps1')
$paths      = Resolve-BodyTrackerPaths -RepoRoot $repoRoot
$envFile    = $paths.EnvFile
$backupsDir = $paths.BackupsDir

if (-not $DumpFile) {
    $latest = Get-ChildItem -Path $backupsDir -Filter 'calories-*.dump' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $latest) { throw "No backup dump found in $backupsDir" }
    $DumpFile = $latest.FullName
}
if (-not (Test-Path $DumpFile)) { throw "Dump file not found: $DumpFile" }

$pgSuperPass = $null
foreach ($line in Get-Content -Path $envFile) {
    if ($line -match '^\s*PG_SUPERUSER_PASSWORD\s*=\s*(.+?)\s*$') {
        $pgSuperPass = $matches[1].Trim().Trim('"').Trim("'")
        break
    }
}
if (-not $pgSuperPass) { throw "PG_SUPERUSER_PASSWORD not found in .env" }

$pgBin     = 'C:\Program Files\PostgreSQL\17\bin'
$psql      = Join-Path $pgBin 'psql.exe'
$pgRestore = Join-Path $pgBin 'pg_restore.exe'

$env:PGPASSWORD = $pgSuperPass
try {
    Write-Output "Verifying archive: $DumpFile"
    & $pgRestore --list $DumpFile | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Archive verification failed." }

    Write-Output "Recreating target database '$TargetDb'..."
    & $psql -U postgres -h 127.0.0.1 -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$TargetDb' AND pid <> pg_backend_pid();" | Out-Null
    & $psql -U postgres -h 127.0.0.1 -d postgres -c "DROP DATABASE IF EXISTS `"$TargetDb`";" | Out-Null
    & $psql -U postgres -h 127.0.0.1 -d postgres -c "CREATE DATABASE `"$TargetDb`" OWNER calories;" | Out-Null

    Write-Output "Restoring into '$TargetDb'..."
    & $pgRestore --no-owner --no-acl -U postgres -h 127.0.0.1 -d $TargetDb $DumpFile
    if ($LASTEXITCODE -ne 0) { throw "pg_restore exited with code $LASTEXITCODE" }

    $counts = & $psql -U postgres -h 127.0.0.1 -d $TargetDb -t -A -c "SELECT 'users=' || (SELECT count(*) FROM users) || ', foods=' || (SELECT count(*) FROM foods) || ', entries=' || (SELECT count(*) FROM log_entries) || ', weights=' || (SELECT count(*) FROM weights);"
    Write-Output "OK: Restored '$TargetDb' ($($counts.Trim()))"
} finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}
