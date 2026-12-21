# Nightly PostgreSQL backup for Body Tracker (Phase 14 WS7).
# Reads DATABASE_URL (and optional BACKUP_SECONDARY_DIR) from .env, writes a
# compressed custom-format dump into backups/, verifies it with pg_restore --list,
# logs size + SHA256, copies to secondary off-machine dir if configured, and
# retains >=14 days (and >=14 files) in each location.

$ErrorActionPreference = 'Stop'

$repoRoot   = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
. (Join-Path $PSScriptRoot 'RuntimePaths.ps1')
$paths      = Resolve-BodyTrackerPaths -RepoRoot $repoRoot
$envFile    = $paths.EnvFile
$backupsDir = $paths.BackupsDir
$logsDir    = $paths.LogsDir
$logFile    = Join-Path $logsDir 'backup.log'

New-Item -ItemType Directory -Path $backupsDir -Force | Out-Null
New-Item -ItemType Directory -Path $logsDir -Force | Out-Null

# Keep backup.log compact
if ((Test-Path $logFile) -and ((Get-Item $logFile).Length -gt 524288)) {
    $tail = Get-Content -Path $logFile -Tail 200
    Set-Content -Path $logFile -Value $tail -Encoding utf8
}

function Write-Log([string]$Message) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
    Add-Content -Path $logFile -Value $line -Encoding utf8
    Write-Output $line
}

if (-not (Test-Path $envFile)) {
    Write-Log "ERROR: .env not found at $envFile"
    exit 1
}

$databaseUrl  = Get-DotEnvValue -EnvFile $envFile -Name 'DATABASE_URL'
$secondaryDir = $paths.BackupSecondaryDir

if (-not $databaseUrl) {
    Write-Log "ERROR: DATABASE_URL not found in .env"
    exit 1
}

$pgBin     = 'C:\Program Files\PostgreSQL\17\bin'
$pgDump    = Join-Path $pgBin 'pg_dump.exe'
$pgRestore = Join-Path $pgBin 'pg_restore.exe'
if (-not (Test-Path $pgDump)) {
    $cmd = Get-Command pg_dump -ErrorAction SilentlyContinue
    if ($cmd) { $pgDump = $cmd.Source } else { Write-Log "ERROR: pg_dump not found"; exit 1 }
}
if (-not (Test-Path $pgRestore)) {
    $cmd = Get-Command pg_restore -ErrorAction SilentlyContinue
    if ($cmd) { $pgRestore = $cmd.Source } else { Write-Log "ERROR: pg_restore not found; cannot verify backup archive"; exit 1 }
}

$stamp    = Get-Date -Format 'yyyy-MM-dd-HHmmss'
$outFile  = Join-Path $backupsDir "calories-$stamp.dump"
$tmpFile  = "$outFile.tmp"

# Clean up any interrupted previous backup run
$existingDump = Get-CimInstance Win32_Process -Filter "Name = 'pg_dump.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like "*$backupsDir*" }
foreach ($p in $existingDump) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}
Get-ChildItem -Path $backupsDir -Filter '*.tmp' -ErrorAction SilentlyContinue |
    Remove-Item -Force -ErrorAction SilentlyContinue

function Prune-Dumps([string]$Dir) {
    $allDumps = Get-ChildItem -Path $Dir -Filter 'calories-*.dump' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending
    $cutoff = (Get-Date).AddDays(-14)
    $pruned = 0
    for ($i = 14; $i -lt $allDumps.Count; $i++) {
        if ($allDumps[$i].LastWriteTime -lt $cutoff) {
            Remove-Item -Path $allDumps[$i].FullName -Force -ErrorAction SilentlyContinue
            $pruned++
        }
    }
    return $pruned
}

try {
    $errFile = Join-Path $logsDir 'backup-pgdump.err.tmp'
    $proc = Start-Process -FilePath $pgDump `
        -ArgumentList @('--format=custom', '--compress=9', '--no-owner', '--no-acl', "--file=$tmpFile", $databaseUrl) `
        -NoNewWindow -RedirectStandardError $errFile -Wait -PassThru

    if ($proc.ExitCode -ne 0) {
        $rawErr = if (Test-Path $errFile) { Get-Content -Path $errFile -Raw } else { '' }
        $errText = if ($rawErr) { $rawErr.Trim() } else { '' }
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

    # Verify archive integrity via pg_restore --list
    if ($pgRestore) {
        $vErr = Join-Path $logsDir 'backup-verify.err.tmp'
        $vOut = Join-Path $logsDir 'backup-verify.out.tmp'
        $vProc = Start-Process -FilePath $pgRestore `
            -ArgumentList @('--list', $tmpFile) `
            -NoNewWindow -RedirectStandardOutput $vOut -RedirectStandardError $vErr -Wait -PassThru
        $tocLines = if (Test-Path $vOut) { (Get-Content -Path $vOut).Count } else { 0 }
        $rawVErr = if (Test-Path $vErr) { Get-Content -Path $vErr -Raw } else { '' }
        $vErrText = if ($rawVErr) { $rawVErr.Trim() } else { '' }
        Remove-Item -Path $vOut, $vErr -Force -ErrorAction SilentlyContinue
        if ($vProc.ExitCode -ne 0 -or $tocLines -lt 5) {
            Remove-Item -Path $tmpFile -Force -ErrorAction SilentlyContinue
            Write-Log "ERROR: pg_restore --list verification failed (exit $($vProc.ExitCode), toc=$tocLines): $vErrText"
            exit 1
        }
    }

    Move-Item -Path $tmpFile -Destination $outFile -Force
    $hash = (Get-FileHash -Path $outFile -Algorithm SHA256).Hash.Substring(0, 16)
    $kb = [math]::Round($item.Length / 1KB, 1)
    Write-Log "OK: verified $(Split-Path -Leaf $outFile) ($kb KB, sha256=$hash...)"

    $pruned = Prune-Dumps $backupsDir
    if ($pruned -gt 0) {
        Write-Log "Pruned $pruned old local backup(s)"
    }

    # Copy (never move) verified dump to secondary off-machine location if configured.
    # Unlink + System.IO.File.Copy ensures NTFS inherits the destination folder's ACL
    # (critical when copying from C:\ProgramData into OneDrive) and retries brief read locks.
    if ($secondaryDir) {
        try {
            New-Item -ItemType Directory -Path $secondaryDir -Force | Out-Null
            $dest = Join-Path $secondaryDir (Split-Path -Leaf $outFile)
            $copied = $false
            $lastCopyErr = $null
            for ($attempt = 1; $attempt -le 5; $attempt++) {
                try {
                    if (Test-Path $dest) {
                        Remove-Item -Path $dest -Force
                    }
                    [System.IO.File]::Copy($outFile, $dest, $true)
                    $copied = $true
                    break
                } catch {
                    $lastCopyErr = $_
                    if ($attempt -lt 5) {
                        Start-Sleep -Seconds 1
                    }
                }
            }
            if (-not $copied) {
                throw $lastCopyErr
            }
            $secPruned = Prune-Dumps $secondaryDir
            Write-Log "OK: copied to secondary backup dir ($secondaryDir; pruned=$secPruned)"
        } catch {
            Write-Log "ERROR: secondary backup copy failed ($secondaryDir): $($_.Exception.Message)"
            exit 1
        }
    }
} catch {
    Remove-Item -Path $tmpFile -Force -ErrorAction SilentlyContinue
    Write-Log "ERROR: $($_.Exception.Message)"
    exit 1
}
