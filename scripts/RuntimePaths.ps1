# Shared helper for resolving Body Tracker runtime directories (env -> .env -> repo-relative default).
# Dot-source from hosting scripts in scripts/.

function Get-DotEnvValue {
    param(
        [string]$EnvFile,
        [string]$Name
    )

    $fromEnv = [Environment]::GetEnvironmentVariable($Name)
    if ($fromEnv -and $fromEnv.Trim()) {
        return $fromEnv.Trim()
    }

    if ($EnvFile -and (Test-Path $EnvFile)) {
        $pattern = '^\s*' + [regex]::Escape($Name) + '\s*=\s*(.+?)\s*$'
        foreach ($line in Get-Content -Path $EnvFile) {
            if ($line -match $pattern) {
                $val = $matches[1].Trim()
                if ($val.Length -ge 2 -and (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'")))) {
                    $val = $val.Substring(1, $val.Length - 2)
                }
                if ($val) {
                    return $val
                }
            }
        }
    }

    return $null
}

function Resolve-BodyTrackerPaths {
    param(
        [Parameter(Mandatory = $true)]
        [string]$RepoRoot
    )

    $envFile = Join-Path $RepoRoot '.env'

    $logsDir = Get-DotEnvValue -EnvFile $envFile -Name 'LOGS_DIR'
    if (-not $logsDir) { $logsDir = Join-Path $RepoRoot 'logs' }

    $capturesDir = Get-DotEnvValue -EnvFile $envFile -Name 'CAPTURES_DIR'
    if (-not $capturesDir) { $capturesDir = Join-Path $RepoRoot 'captures' }

    $backupsDir = Get-DotEnvValue -EnvFile $envFile -Name 'BACKUPS_DIR'
    if (-not $backupsDir) { $backupsDir = Join-Path $RepoRoot 'backups' }

    $secondaryDir = Get-DotEnvValue -EnvFile $envFile -Name 'BACKUP_SECONDARY_DIR'
    $publicUrl    = Get-DotEnvValue -EnvFile $envFile -Name 'PUBLIC_URL'
    if ($publicUrl) { $publicUrl = $publicUrl.TrimEnd('/') }

    return @{
        EnvFile            = $envFile
        LogsDir            = $logsDir
        CapturesDir        = $capturesDir
        BackupsDir         = $backupsDir
        BackupSecondaryDir = $secondaryDir
        PublicUrl          = $publicUrl
        HeartbeatFile      = Join-Path $capturesDir 'scale-heartbeat.json'
    }
}
