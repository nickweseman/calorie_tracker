# Starts Body Tracker (API + built PWA) in production mode on port 3000.
# Intended to be launched by the BodyTracker-Server Windows Scheduled Task.

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repoRoot

$nodeDir = 'C:\Program Files\nodejs'
if (Test-Path $nodeDir) {
    $env:Path = "$nodeDir;$env:Path"
}

$nodeExe = (Get-Command node -ErrorAction Stop).Source
$webDist = Join-Path $repoRoot 'apps\web\dist'
$entry   = Join-Path $repoRoot 'apps\api\src\index.ts'

if (-not (Test-Path $webDist)) {
    throw "Built web app not found at $webDist. Run 'npm run build' first."
}

$logsDir = Join-Path $repoRoot 'logs'
New-Item -ItemType Directory -Path $logsDir -Force | Out-Null

$supervisorLog = Join-Path $logsDir 'supervisor.log'

function Write-SupervisorLog {
    param([string]$Message)
    $ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    Add-Content -Path $supervisorLog -Value "[$ts] $Message" -Encoding UTF8
}

function Save-ExistingLog {
    param([string]$SourcePath, [string]$HistoryPath)
    if ((Test-Path $SourcePath) -and ((Get-Item $SourcePath).Length -gt 0)) {
        $bytes = [System.IO.File]::ReadAllBytes($SourcePath)
        $stream = [System.IO.File]::Open($HistoryPath, [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write)
        try {
            $stream.Write($bytes, 0, $bytes.Length)
        } finally {
            $stream.Dispose()
        }
    }
}

$env:NODE_ENV = 'production'
$env:WEB_DIST = $webDist

# Stop any previous instance cleanly (e.g. when re-run manually or via restart-server.ps1)
$existing = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like '*calorie_tracker*apps*api*src*index.ts*' }
foreach ($p in $existing) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}
for ($i = 0; $i -lt 10; $i++) {
    $conn = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue |
        Where-Object { $_.LocalAddress -in @('127.0.0.1', '0.0.0.0', '::', '::1') }
    if (-not $conn) { break }
    Start-Sleep -Milliseconds 300
}

$proc = $null
$consecutiveFailures = 0

try {
    while ($true) {
        # Prune server logs older than 14 days
        Get-ChildItem -Path $logsDir -Filter 'server-*.log' -ErrorAction SilentlyContinue |
            Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } |
            Remove-Item -Force -ErrorAction SilentlyContinue

        $stamp      = Get-Date -Format 'yyyy-MM-dd'
        $outLog     = Join-Path $logsDir "server-$stamp.out.log"
        $errLog     = Join-Path $logsDir "server-$stamp.err.log"
        $outHistory = Join-Path $logsDir "server-$stamp.history.out.log"
        $errHistory = Join-Path $logsDir "server-$stamp.history.err.log"

        # Preserve prior output from today before Start-Process truncates the active log files
        Save-ExistingLog -SourcePath $outLog -HistoryPath $outHistory
        Save-ExistingLog -SourcePath $errLog -HistoryPath $errHistory

        $startedAt = Get-Date
        $proc = Start-Process -FilePath $nodeExe `
            -ArgumentList @('--env-file-if-exists=.env', $entry) `
            -WorkingDirectory $repoRoot `
            -NoNewWindow `
            -RedirectStandardOutput $outLog `
            -RedirectStandardError $errLog `
            -PassThru

        Write-SupervisorLog "Started node.exe (pid=$($proc.Id))"
        $proc.WaitForExit()
        $exitCode = $proc.ExitCode
        $uptimeSec = [int]((Get-Date) - $startedAt).TotalSeconds
        $proc = $null

        if ($uptimeSec -ge 30) {
            $consecutiveFailures = 0
        } else {
            $consecutiveFailures++
        }

        $delaySec = [Math]::Min(30, 3 * [Math]::Pow(2, [Math]::Max(0, $consecutiveFailures - 1)))
        Write-SupervisorLog "node.exe exited with code $exitCode after ${uptimeSec}s; restarting in ${delaySec}s"
        Start-Sleep -Seconds $delaySec
    }
} finally {
    if ($proc -and -not $proc.HasExited) {
        Write-SupervisorLog "Supervisor stopping; terminating node.exe (pid=$($proc.Id))"
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }
}
