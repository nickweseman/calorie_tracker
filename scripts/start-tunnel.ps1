# Runs the Cloudflare Tunnel connector for body.nickweseman.com -> localhost:3000.
# Intended to be launched by the BodyTracker-Tunnel Windows Scheduled Task.
# Supports either:
#   - CLOUDFLARED_TUNNEL_TOKEN in .env (Cloudflare Zero Trust dashboard token)
#   - %USERPROFILE%\.cloudflared\config.yml (created by scripts\setup-tunnel.ps1)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$envFile  = Join-Path $repoRoot '.env'
$logsDir  = Join-Path $repoRoot 'logs'
New-Item -ItemType Directory -Path $logsDir -Force | Out-Null

# Prune tunnel logs older than 14 days
Get-ChildItem -Path $logsDir -Filter 'tunnel-*.log' -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } |
    Remove-Item -Force -ErrorAction SilentlyContinue

function Find-Cloudflared {
    $candidates = @(
        (Join-Path $env:LOCALAPPDATA 'cloudflared\cloudflared.exe'),
        'C:\Program Files (x86)\cloudflared\cloudflared.exe',
        'C:\Program Files\cloudflared\cloudflared.exe'
    )
    foreach ($p in $candidates) {
        if (Test-Path $p) { return $p }
    }
    $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    throw "cloudflared.exe not found. Run scripts\setup-tunnel.ps1 first."
}

$cfExe = Find-Cloudflared

$token = $null
if (Test-Path $envFile) {
    foreach ($line in Get-Content -Path $envFile) {
        if ($line -match '^\s*CLOUDFLARED_TUNNEL_TOKEN\s*=\s*(.+?)\s*$') {
            $val = $matches[1].Trim().Trim('"').Trim("'")
            if ($val) { $token = $val }
            break
        }
    }
}

$stamp  = Get-Date -Format 'yyyy-MM-dd'
$outLog = Join-Path $logsDir "tunnel-$stamp.out.log"
$errLog = Join-Path $logsDir "tunnel-$stamp.err.log"

if ($token) {
    # Pass via environment variable so the token never appears in process listings.
    $env:TUNNEL_TOKEN = $token
    $argsList = @('tunnel', '--no-autoupdate', 'run')
} else {
    $configPath = Join-Path $env:USERPROFILE '.cloudflared\config.yml'
    if (-not (Test-Path $configPath)) {
        throw "Neither CLOUDFLARED_TUNNEL_TOKEN in .env nor $configPath found. Run scripts\setup-tunnel.ps1."
    }
    $argsList = @('tunnel', '--no-autoupdate', '--config', $configPath, 'run')
}

$proc = Start-Process -FilePath $cfExe `
    -ArgumentList $argsList `
    -WorkingDirectory $repoRoot `
    -NoNewWindow `
    -RedirectStandardOutput $outLog `
    -RedirectStandardError $errLog `
    -PassThru

try {
    $proc.WaitForExit()
    exit $proc.ExitCode
} finally {
    if ($proc -and -not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    }
}
