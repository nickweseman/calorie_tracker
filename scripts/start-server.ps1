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

# Prune server logs older than 14 days
Get-ChildItem -Path $logsDir -Filter 'server-*.log' -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } |
    Remove-Item -Force -ErrorAction SilentlyContinue

$stamp  = Get-Date -Format 'yyyy-MM-dd'
$outLog = Join-Path $logsDir "server-$stamp.out.log"
$errLog = Join-Path $logsDir "server-$stamp.err.log"

$env:NODE_ENV = 'production'
$env:WEB_DIST = $webDist

$proc = Start-Process -FilePath $nodeExe `
    -ArgumentList @('--env-file-if-exists=.env', $entry) `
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
