# Starts the Body Tracker Bluetooth body-scale listener in the background.
# Intended to be launched by the BodyTracker-ScaleListener Windows Scheduled Task.

$ErrorActionPreference = 'Stop'

$repoRoot  = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repoRoot

$pythonExe = Join-Path $repoRoot '.venv\Scripts\python.exe'
$script    = Join-Path $repoRoot 'listener\body_scale_service.py'

if (-not (Test-Path $pythonExe)) {
    throw "Python venv not found at $pythonExe. Create the venv and install listener\requirements.txt first."
}

. (Join-Path $PSScriptRoot 'RuntimePaths.ps1')
$paths   = Resolve-BodyTrackerPaths -RepoRoot $repoRoot
$logsDir = $paths.LogsDir
New-Item -ItemType Directory -Path $logsDir -Force | Out-Null

. (Join-Path $PSScriptRoot 'JobObject.ps1')
$jobHandle = [BodyTracker.ProcessJob]::CreateKillOnCloseJob()

$supervisorLog = Join-Path $logsDir 'scale-supervisor.log'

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

# Stop any previous listener instance cleanly
$existing = Get-CimInstance Win32_Process -Filter "Name = 'python.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like '*body_scale_service.py*' }
foreach ($p in $existing) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}

$proc = $null
$consecutiveFailures = 0
$restartTimestamps = New-Object System.Collections.Generic.List[datetime]
$maxRestartsPerHour = 10
$heartbeatFile = $paths.HeartbeatFile

try {
    while ($true) {
        # Prune scale logs older than 14 days
        Get-ChildItem -Path $logsDir -Filter 'scale-*.log' -ErrorAction SilentlyContinue |
            Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } |
            Remove-Item -Force -ErrorAction SilentlyContinue

        # Enforce restart-rate cap (Phase 14 WS7) so a broken setup doesn't storm forever
        $oneHourAgo = (Get-Date).AddHours(-1)
        for ($i = $restartTimestamps.Count - 1; $i -ge 0; $i--) {
            if ($restartTimestamps[$i] -lt $oneHourAgo) {
                $restartTimestamps.RemoveAt($i)
            }
        }
        if ($restartTimestamps.Count -ge $maxRestartsPerHour) {
            $msg = "Scale listener hit restart cap ($maxRestartsPerHour restarts/hour). Stopping supervisor to prevent crash loop; check logs\scale-*.err.log."
            Write-SupervisorLog $msg
            New-Item -ItemType Directory -Path (Split-Path $heartbeatFile) -Force | Out-Null
            @{ updatedAt = (Get-Date).ToString('o'); status = 'stopped_restart_cap'; lastError = $msg } |
                ConvertTo-Json | Set-Content -Path $heartbeatFile -Encoding UTF8
            break
        }
        $restartTimestamps.Add((Get-Date))

        $stamp      = Get-Date -Format 'yyyy-MM-dd'
        $outLog     = Join-Path $logsDir "scale-$stamp.out.log"
        $errLog     = Join-Path $logsDir "scale-$stamp.err.log"
        $outHistory = Join-Path $logsDir "scale-$stamp.history.out.log"
        $errHistory = Join-Path $logsDir "scale-$stamp.history.err.log"

        Save-ExistingLog -SourcePath $outLog -HistoryPath $outHistory
        Save-ExistingLog -SourcePath $errLog -HistoryPath $errHistory

        $startedAt = Get-Date
        $proc = Start-Process -FilePath $pythonExe `
            -ArgumentList @('-u', $script) `
            -WorkingDirectory $repoRoot `
            -NoNewWindow `
            -RedirectStandardOutput $outLog `
            -RedirectStandardError $errLog `
            -PassThru

        $null = $proc.Handle
        if ($jobHandle -ne [IntPtr]::Zero) {
            [void][BodyTracker.ProcessJob]::Assign($jobHandle, $proc.Handle)
        }
        Write-SupervisorLog "Started body_scale_service.py (pid=$($proc.Id))"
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
        Write-SupervisorLog "body_scale_service.py exited with code $exitCode after ${uptimeSec}s; restarting in ${delaySec}s"
        Start-Sleep -Seconds $delaySec
    }
} finally {
    if ($proc -and -not $proc.HasExited) {
        Write-SupervisorLog "Supervisor stopping; terminating body_scale_service.py (pid=$($proc.Id))"
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }
    [BodyTracker.ProcessJob]::Close($jobHandle)
}
