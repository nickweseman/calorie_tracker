# Periodic 5-minute watchdog for Body Tracker services (Phase 14 WS7).
# Intended to be launched by the BodyTracker-Watchdog Windows Scheduled Task.
# Checks:
#   1. PostgreSQL service (starts it before restarting server)
#   2. Local http://127.0.0.1:3000/api/health (restarts BodyTracker-Server if down)
#   3. Cloudflare Tunnel service (cloudflared) + public probe of a PIN-bypassed origin path
#   4. BodyTracker-ScaleListener running state + heartbeat freshness (<15 min)
#   5. Newest backup age (>36 hours logged)

$ErrorActionPreference = 'Stop'

$repoRoot      = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$envFile       = Join-Path $repoRoot '.env'
$logsDir       = Join-Path $repoRoot 'logs'
$backupsDir    = Join-Path $repoRoot 'backups'
$heartbeatFile = Join-Path $repoRoot 'captures\scale-heartbeat.json'
$watchdogLog   = Join-Path $logsDir 'watchdog.log'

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

# Read PUBLIC_URL from .env if present
$publicUrl = $null
if (Test-Path $envFile) {
    foreach ($line in Get-Content -Path $envFile) {
        if ($line -match '^\s*PUBLIC_URL\s*=\s*(.+?)\s*$') {
            $publicUrl = $matches[1].Trim().Trim('"').Trim("'").TrimEnd('/')
            break
        }
    }
}

# 1. Ensure PostgreSQL is running BEFORE checking/restarting server
$pg = Get-Service -Name 'postgresql-17' -ErrorAction SilentlyContinue
if ($pg -and $pg.Status -ne 'Running') {
    Write-WatchdogLog "postgresql-17 is $($pg.Status); attempting Start-Service"
    try {
        Start-Service -Name 'postgresql-17'
        Start-Sleep -Seconds 3
    } catch {
        Write-WatchdogLog "Failed to start postgresql-17: $_"
    }
}

# 2. Check BodyTracker-Server via local health endpoint (2 tries, 3s apart)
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
    $pgState = if ($pg) { (Get-Service -Name 'postgresql-17').Status } else { 'Missing' }
    Write-WatchdogLog "Local health check failed (postgresql-17=$pgState); starting BodyTracker-Server"
    try {
        Start-ScheduledTask -TaskName 'BodyTracker-Server'
    } catch {
        Write-WatchdogLog "Failed to start BodyTracker-Server: $_"
    }
}

# 3. Check Cloudflare Tunnel service and public URL reachability
$cf = Get-Service -Name 'cloudflared' -ErrorAction SilentlyContinue
if ($cf -and $cf.Status -ne 'Running') {
    Write-WatchdogLog "cloudflared tunnel service is $($cf.Status); attempting Start-Service"
    try {
        Start-Service -Name 'cloudflared'
        Start-Sleep -Seconds 3
    } catch {
        Write-WatchdogLog "Failed to start cloudflared: $_"
    }
}

# The probe must reach the origin through the tunnel WITHOUT the Cloudflare
# Access PIN. /api/health is PIN-gated (since 2026-12-16 the whole host is), so
# probing it got a 302 to the Access login every time and restarted cloudflared
# every 5 minutes. The OAuth protected-resource metadata is on the AI bypass and
# is served by this app, so a 200 with resource == <PUBLIC_URL>/mcp proves
# edge -> tunnel -> origin. A redirect to Access means the edge answered but
# the path is gated: tunnel state unknown, so warn and do NOT restart.
if ($healthy -and $publicUrl) {
    $probeUrl = "$publicUrl/.well-known/oauth-protected-resource"
    $pubOk = $false
    $gated = $false
    $lastError = ''
    for ($p = 0; $p -lt 2; $p++) {
        # HttpWebRequest with redirects off: PS 5.1's Invoke-WebRequest
        # -MaximumRedirection 0 throws with no response, hiding the 302.
        $resp = $null
        try {
            $req = [System.Net.HttpWebRequest]::Create($probeUrl)
            $req.AllowAutoRedirect = $false
            $req.Timeout = 8000
            try {
                $resp = $req.GetResponse()
            } catch [System.Net.WebException] {
                $resp = $_.Exception.Response
                if (-not $resp) { throw }
            }
            $status = [int]$resp.StatusCode
            $location = [string]$resp.Headers['Location']
            if ($status -eq 200) {
                $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
                $body = $reader.ReadToEnd()
                $reader.Close()
                if (($body | ConvertFrom-Json).resource -eq "$publicUrl/mcp") {
                    $pubOk = $true
                    break
                }
                $lastError = 'HTTP 200 without the expected resource'
            } elseif ($status -ge 300 -and $status -lt 400 -and $location -match 'cloudflareaccess\.com') {
                $gated = $true
                break
            } else {
                $lastError = "HTTP $status"
            }
        } catch {
            $lastError = $_.Exception.Message
        } finally {
            if ($resp) { $resp.Close() }
        }
        if ($p -eq 0) { Start-Sleep -Seconds 3 }
    }
    if ($gated) {
        Write-WatchdogLog "Public probe ($probeUrl) is behind Cloudflare Access (PIN redirect); cannot judge the tunnel, not restarting cloudflared. Restore the AI bypass on /.well-known/oauth-*."
    } elseif (-not $pubOk) {
        Write-WatchdogLog "Public probe ($probeUrl) failed twice ($lastError) while local server is healthy; restarting cloudflared"
        try {
            Restart-Service -Name 'cloudflared' -Force
        } catch {
            Write-WatchdogLog "Failed to restart cloudflared: $_"
        }
    }
}

# 4. Ensure BodyTracker-ScaleListener is running and its heartbeat is fresh
#    (respect stopped_restart_cap so watchdog doesn't defeat the hourly cap)
try {
    $hbStatus = $null
    if (Test-Path $heartbeatFile) {
        try { $hbStatus = (Get-Content $heartbeatFile -Raw | ConvertFrom-Json).status } catch {}
    }
    $scaleTask = Get-ScheduledTask -TaskName 'BodyTracker-ScaleListener' -ErrorAction SilentlyContinue
    if ($hbStatus -eq 'stopped_restart_cap') {
        Write-WatchdogLog "BodyTracker-ScaleListener is halted at restart cap; manual check required (not restarting)"
    } elseif ($scaleTask -and $scaleTask.State -eq 'Ready') {
        Write-WatchdogLog "BodyTracker-ScaleListener is Ready (not running); starting it"
        Start-ScheduledTask -TaskName 'BodyTracker-ScaleListener'
    } elseif ($scaleTask -and $scaleTask.State -eq 'Running' -and (Test-Path $heartbeatFile)) {
        $hbAgeMin = ((Get-Date) - (Get-Item $heartbeatFile).LastWriteTime).TotalMinutes
        if ($hbAgeMin -gt 15) {
            Write-WatchdogLog ("BodyTracker-ScaleListener heartbeat stale ({0:N1} min); restarting task" -f $hbAgeMin)
            Start-ScheduledTask -TaskName 'BodyTracker-ScaleListener'
        }
    }
} catch {
    Write-WatchdogLog "Failed to check/start BodyTracker-ScaleListener: $_"
}

# 5. Surface missing or stale backups (>36 hours) in watchdog log
if (Test-Path $backupsDir) {
    $latestDump = Get-ChildItem -Path $backupsDir -Filter 'calories-*.dump' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $latestDump) {
        Write-WatchdogLog "WARNING: zero backups found in $backupsDir"
    } else {
        $ageHours = ((Get-Date) - $latestDump.LastWriteTime).TotalHours
        if ($ageHours -gt 36) {
            Write-WatchdogLog ("WARNING: newest backup ($($latestDump.Name)) is {0:N1} hours old (>36h)" -f $ageHours)
        }
    }
}
