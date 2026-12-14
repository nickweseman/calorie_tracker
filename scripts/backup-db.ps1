# Nightly PostgreSQL backup for Body Tracker.
# Reads DATABASE_URL from .env, writes a compressed custom-format dump into
# backups/, and keeps at least 14 days (and at least 14 files) of history.

$ErrorActionPreference = 'Stop'

$repoRoot   = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$envFile    = Join-Path $repoRoot '.env'
$backupsDir = Join-Path $repoRoot 'backups'
$logsDir    = Join-Path $repoRoot 'logs'
$logFile    = Join-Path $logsDir 'backup.log'

New-Item -ItemType Directory -Path $backupsDir -Force | Out-Null
New-Item -ItemType Directory -Path $logsDir -Force | Out-Null

function Write-Log([string]$Message) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    Add-Content -Path $logFile -Value $line -Encoding utf8
    Write-Output $line
}

if (-not (Test-Path $envFile)) {
    Write-Log "ERROR: .env not found at $envFile"
    exit 1
}

$databaseUrl = $null
foreach ($line in Get-Content -Path $envFile) {
    if ($line -match '^\s*DATABASE_URL\s*=\s*(.+?)\s*$') {
        $databaseUrl = $matches[1].Trim().Trim('"').Trim("'")
        break
    }
}

if (-not $databaseUrl) {
    Write-Log "ERROR: DATABASE_URL not found in .env"
    exit 1
}

$pgDump = 'C:\Program Files\PostgreSQL\17\bin\pg_dump.exe'
if (-not (Test-Path $pgDump)) {
    $cmd = Get-Command pg_dump -ErrorAction SilentlyContinue
    if ($cmd) {
        $pgDump = $cmd.Source
    } else {
        Write-Log "ERROR: pg_dump not found"
        exit 1
    }
}

$stamp    = Get-Date -Format 'yyyy-MM-dd-HHmmss'
$outFile  = Join-Path $backupsDir "calories-$stamp.dump"
$tmpFile  = "$outFile.tmp"

# Clean up any interrupted previous backup run (e.g. from Task Scheduler StopExisting)
$existingDump = Get-CimInstance Win32_Process -Filter "Name = 'pg_dump.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like "*$backupsDir*" }
foreach ($p in $existingDump) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}
Get-ChildItem -Path $backupsDir -Filter '*.tmp' -ErrorAction SilentlyContinue |
    Remove-Item -Force -ErrorAction SilentlyContinue

try {
    $errFile = Join-Path $logsDir 'backup-pgdump.err.tmp'
    $proc = Start-Process -FilePath $pgDump `
        -ArgumentList @('--format=custom', '--compress=9', '--no-owner', '--no-acl', "--file=$tmpFile", $databaseUrl) `
        -NoNewWindow `
        -RedirectStandardError $errFile `
        -Wait -PassThru

    if ($proc.ExitCode -ne 0) {
        $errText = if (Test-Path $errFile) { (Get-Content -Path $errFile -Raw).Trim() } else { '' }
        Remove-Item -Path $tmpFile, $errFile -Force -ErrorAction SilentlyContinue
        Write-Log "ERROR: pg_dump failed (exit $($proc.ExitCode)): $errText"
        exit $proc.ExitCode
    }
    Remove-Item -Path $errFile -Force -ErrorAction SilentlyContinue

    $item = Get-Item -Path $tmpFile -ErrorAction Stop
    if ($item.Length -le 0) {
        Remove-Item -Path $tmpFile -Force -ErrorAction SilentlyContinue
        Write-Log "ERROR: pg_dump produced an empty file"
        exit 1
    }

    Move-Item -Path $tmpFile -Destination $outFile -Force
    $kb = [math]::Round($item.Length / 1KB, 1)
    Write-Log "OK: created $(Split-Path -Leaf $outFile) ($kb KB)"

    # Prune backups older than 14 days, always keeping at least the 14 newest files.
    $allDumps = Get-ChildItem -Path $backupsDir -Filter 'calories-*.dump' |
        Sort-Object LastWriteTime -Descending
    $cutoff = (Get-Date).AddDays(-14)
    $pruned = 0
    for ($i = 14; $i -lt $allDumps.Count; $i++) {
        if ($allDumps[$i].LastWriteTime -lt $cutoff) {
            Remove-Item -Path $allDumps[$i].FullName -Force -ErrorAction SilentlyContinue
            $pruned++
        }
    }
    if ($pruned -gt 0) {
        Write-Log "Pruned $pruned old backup(s); $($allDumps.Count - $pruned) kept"
    }
} catch {
    Remove-Item -Path $tmpFile -Force -ErrorAction SilentlyContinue
    Write-Log "ERROR: $($_.Exception.Message)"
    exit 1
}
