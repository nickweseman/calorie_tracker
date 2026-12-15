# Periodic 5-minute watchdog for Body Tracker services.
# Intended to be launched by the BodyTracker-Watchdog Windows Scheduled Task.
# Verifies http://127.0.0.1:3000/api/health and that BodyTracker-ScaleListener is running;
# restarts the corresponding Scheduled Task if either is down.

$ErrorActionPreference = 'Stop'

$repoRoot    = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$logsDir     = Join-Path $repoRoot 'logs'
$watchdogLog = Join-Path $logsDir 'watchdog.log'

function Write-WatchdogLog {
    param([string]$Message)
    New-Item -ItemType Directory -Path $logsDir -Force | Out-Null
    $ts = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
    Add-Content -Path $watchdogLog -Value "[$ts] $Message" -Encoding UTF8
}

# Keep watchdog.log compact
if ((Test-Path $watchdogLog) -and ((Get-Item $watchdogLog).Length -gt 524288)) {
    $tail = Get-Content -Path $watchdogLog -Tail 200
    Set-Content -Path $watchdogLog -Value $tail -Encoding UTF8
}

# 1. Check BodyTracker-Server via local health endpoint (2 tries, 3s apart)
$healthy = $false
for ($i = 0; $i -lt 2; $i++) {
    try {
        $resp = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 5
        if ($resp.ok -eq $true) {
            $healthy = $true
            break
        }
    } catch {
        if ($i -eq 0) { Start-Sleep -Seconds 3 }
    }
}

if (-not $healthy) {
    $pg = Get-Service -Name 'postgresql-17' -ErrorAction SilentlyContinue
    $cf = Get-Service -Name 'cloudflared' -ErrorAction SilentlyContinue
    $pgState = if ($pg) { $pg.Status } else { 'Missing' }
    $cfState = if ($cf) { $cf.Status } else { 'Missing' }
    Write-WatchdogLog "Health check failed (postgresql-17=$pgState, cloudflared=$cfState); starting BodyTracker-Server"
    try {
        Start-ScheduledTask -TaskName 'BodyTracker-Server'
    } catch {
        Write-WatchdogLog "Failed to start BodyTracker-Server: $_"
    }
}

# 2. Ensure BodyTracker-ScaleListener is running (ignore if Disabled)
try {
    $scaleTask = Get-ScheduledTask -TaskName 'BodyTracker-ScaleListener' -ErrorAction SilentlyContinue
    if ($scaleTask -and $scaleTask.State -eq 'Ready') {
        Write-WatchdogLog "BodyTracker-ScaleListener is Ready (not running); starting it"
        Start-ScheduledTask -TaskName 'BodyTracker-ScaleListener'
    }
} catch {
    Write-WatchdogLog "Failed to check/start BodyTracker-ScaleListener: $_"
}
