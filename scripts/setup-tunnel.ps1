# One-time interactive setup for the Cloudflare Tunnel routing
# https://body.nickweseman.com -> http://127.0.0.1:3000.
#
# Stores Cloudflare credentials strictly in %USERPROFILE%\.cloudflared\
# (never inside this git repository) and registers the BodyTracker-Tunnel
# Windows Scheduled Task with Author = _Nick.

param(
    [string]$Hostname   = 'body.nickweseman.com',
    [string]$TunnelName = 'body-tracker',
    [string]$ServiceUrl = 'http://127.0.0.1:3000'
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$cfDir    = Join-Path $env:LOCALAPPDATA 'cloudflared'
$cfExe    = Join-Path $cfDir 'cloudflared.exe'

if (-not (Test-Path $cfExe)) {
    $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cmd) {
        $cfExe = $cmd.Source
    } else {
        Write-Host "Downloading cloudflared to $cfExe..."
        New-Item -ItemType Directory -Path $cfDir -Force | Out-Null
        Invoke-WebRequest `
            -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' `
            -OutFile $cfExe `
            -UseBasicParsing
    }
}

Write-Host "Using $(& $cfExe --version)"

$userCfDir = Join-Path $env:USERPROFILE '.cloudflared'
$certPath  = Join-Path $userCfDir 'cert.pem'

if (-not (Test-Path $certPath)) {
    Write-Host ''
    Write-Host "Opening Cloudflare login in your browser. Pick nickweseman.com and click Authorize."
    & $cfExe tunnel login
    if ($LASTEXITCODE -ne 0) { throw 'cloudflared tunnel login failed.' }
}

# Reuse existing tunnel if already created, otherwise create it.
$existingJson = & $cfExe tunnel list --output json 2>$null
$tunnelId = $null
if ($LASTEXITCODE -eq 0 -and $existingJson) {
    $list = $existingJson | ConvertFrom-Json
    $match = $list | Where-Object { $_.name -eq $TunnelName -and -not $_.deleted_at } | Select-Object -First 1
    if ($match) { $tunnelId = $match.id }
}

if (-not $tunnelId) {
    Write-Host "Creating tunnel '$TunnelName'..."
    & $cfExe tunnel create $TunnelName
    if ($LASTEXITCODE -ne 0) { throw "Failed to create tunnel '$TunnelName'." }
    $existingJson = & $cfExe tunnel list --output json
    $list = $existingJson | ConvertFrom-Json
    $match = $list | Where-Object { $_.name -eq $TunnelName -and -not $_.deleted_at } | Select-Object -First 1
    if (-not $match) { throw "Could not locate newly created tunnel '$TunnelName'." }
    $tunnelId = $match.id
}

$credFile = Join-Path $userCfDir "$tunnelId.json"
if (-not (Test-Path $credFile)) {
    throw "Expected tunnel credentials file at $credFile, but it was not found."
}

Write-Host "Routing DNS $Hostname -> tunnel $TunnelName..."
& $cfExe tunnel route dns --overwrite-dns $TunnelName $Hostname
if ($LASTEXITCODE -ne 0) { throw "Failed to route DNS for $Hostname." }

$configPath = Join-Path $userCfDir 'config.yml'
$configYaml = @"
tunnel: $tunnelId
credentials-file: $credFile

ingress:
  - hostname: $Hostname
    service: $ServiceUrl
  - service: http_status:404
"@
[System.IO.File]::WriteAllText($configPath, $configYaml, [System.Text.UTF8Encoding]::new($false))
Write-Host "Wrote $configPath"

# Register & start BodyTracker-Tunnel scheduled task (Author = _Nick)
& (Join-Path $repoRoot 'scripts\install-tasks.ps1') -IncludeTunnel
Stop-ScheduledTask -TaskName 'BodyTracker-Tunnel' -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName 'BodyTracker-Tunnel'

Write-Host "Waiting for https://$Hostname/api/health ..."
$ok = $false
for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 1
    try {
        $resp = Invoke-RestMethod -Uri "https://$Hostname/api/health" -TimeoutSec 4
        if ($resp.ok -eq $true) { $ok = $true; break }
    } catch {
        # DNS / tunnel still coming up
    }
}

if ($ok) {
    Write-Host "LIVE: https://$Hostname/api/health returned ok=true!"
} else {
    Write-Warning "Tunnel task is running, but https://$Hostname/api/health did not respond within 30s (DNS propagation can take 1-2 minutes). Check logs\tunnel-*.log."
}
