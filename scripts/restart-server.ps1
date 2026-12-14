# Cleanly restarts the BodyTracker-Server scheduled task and waits for /api/health.
# Run this after every `npm run build` so @fastify/static picks up new hashed assets.

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path

Stop-ScheduledTask -TaskName 'BodyTracker-Server' -ErrorAction SilentlyContinue

# Ensure any lingering node process for this server is stopped cleanly
$targets = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine -like '*calorie_tracker*apps*api*src*index.ts*' }
foreach ($p in $targets) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}

# Wait briefly for port 3000 on localhost/wildcard to be released (ignore Tailscale IP)
for ($i = 0; $i -lt 10; $i++) {
    $conn = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue |
        Where-Object { $_.LocalAddress -in @('127.0.0.1', '0.0.0.0', '::', '::1') }
    if (-not $conn) { break }
    Start-Sleep -Milliseconds 300
}

Start-ScheduledTask -TaskName 'BodyTracker-Server'

$healthy = $false
for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 500
    try {
        $resp = Invoke-RestMethod -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 2
        if ($resp.ok -eq $true) {
            $healthy = $true
            break
        }
    } catch {
        # Still booting
    }
}

if (-not $healthy) {
    Write-Error 'BodyTracker-Server did not become healthy on http://127.0.0.1:3000/api/health within 15s. Check logs/.'
    exit 1
}

Write-Output 'BodyTracker-Server is healthy on http://127.0.0.1:3000'
