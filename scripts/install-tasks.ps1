# Registers Windows Scheduled Tasks for Body Tracker with Author = _Nick:
#   1. BodyTracker-Server  (runs at logon, restarts on failure, no time limit)
#   2. BodyTracker-Backup  (runs nightly at 3:15 AM, StartWhenAvailable)
# Optional: if -IncludeTunnel is passed (or cloudflared is configured), also
# registers BodyTracker-Tunnel.

param(
    [switch]$IncludeTunnel
)

$ErrorActionPreference = 'Stop'

$repoRoot     = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$startScript  = Join-Path $repoRoot 'scripts\start-server.ps1'
$backupScript = Join-Path $repoRoot 'scripts\backup-db.ps1'
$tunnelScript = Join-Path $repoRoot 'scripts\start-tunnel.ps1'
$psExe        = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$currentUser  = [Security.Principal.WindowsIdentity]::GetCurrent().Name

function Set-TaskAuthorNick {
    param([string]$TaskName)

    $xmlText = Export-ScheduledTask -TaskName $TaskName
    [xml]$doc = $xmlText
    $nsUri = $doc.DocumentElement.NamespaceURI
    $ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
    $ns.AddNamespace('t', $nsUri)

    $regInfo = $doc.SelectSingleNode('//t:RegistrationInfo', $ns)
    if (-not $regInfo) {
        $regInfo = $doc.CreateElement('RegistrationInfo', $nsUri)
        $doc.DocumentElement.PrependChild($regInfo) | Out-Null
    }

    $authorNode = $regInfo.SelectSingleNode('t:Author', $ns)
    if (-not $authorNode) {
        $authorNode = $doc.CreateElement('Author', $nsUri)
        $dateNode = $regInfo.SelectSingleNode('t:Date', $ns)
        if ($dateNode) {
            $regInfo.InsertAfter($authorNode, $dateNode) | Out-Null
        } else {
            $regInfo.PrependChild($authorNode) | Out-Null
        }
    }
    $authorNode.InnerText = '_Nick'

    Register-ScheduledTask -TaskName $TaskName -Xml $doc.OuterXml -Force | Out-Null
}

# 1. BodyTracker-Server
$serverAction = New-ScheduledTaskAction `
    -Execute $psExe `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$startScript`"" `
    -WorkingDirectory $repoRoot

$serverTrigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$serverTrigger.Delay = 'PT15S'

$serverSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
    -MultipleInstances IgnoreNew `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -StartWhenAvailable

$serverPrincipal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited

Register-ScheduledTask `
    -TaskName 'BodyTracker-Server' `
    -Description 'Body Tracker production API and PWA server on port 3000.' `
    -Action $serverAction `
    -Trigger $serverTrigger `
    -Settings $serverSettings `
    -Principal $serverPrincipal `
    -Force | Out-Null
Set-TaskAuthorNick -TaskName 'BodyTracker-Server'

# 2. BodyTracker-Backup
$backupAction = New-ScheduledTaskAction `
    -Execute $psExe `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$backupScript`"" `
    -WorkingDirectory $repoRoot

$backupTrigger = New-ScheduledTaskTrigger -Daily -At '03:15'

$backupSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 30) `
    -MultipleInstances IgnoreNew `
    -StartWhenAvailable

$backupPrincipal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited

Register-ScheduledTask `
    -TaskName 'BodyTracker-Backup' `
    -Description 'Nightly PostgreSQL backup for Body Tracker (retains 14+ days).' `
    -Action $backupAction `
    -Trigger $backupTrigger `
    -Settings $backupSettings `
    -Principal $backupPrincipal `
    -Force | Out-Null
Set-TaskAuthorNick -TaskName 'BodyTracker-Backup'

# 3. Optional BodyTracker-Tunnel (when running cloudflared as a user task)
if ($IncludeTunnel -and (Test-Path $tunnelScript)) {
    $tunnelAction = New-ScheduledTaskAction `
        -Execute $psExe `
        -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$tunnelScript`"" `
        -WorkingDirectory $repoRoot

    $tunnelTrigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
    $tunnelTrigger.Delay = 'PT20S'

    $tunnelSettings = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
        -MultipleInstances IgnoreNew `
        -RestartCount 999 `
        -RestartInterval (New-TimeSpan -Minutes 1) `
        -StartWhenAvailable

    $tunnelPrincipal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited

    Register-ScheduledTask `
        -TaskName 'BodyTracker-Tunnel' `
        -Description 'Cloudflare Tunnel connector for body.nickweseman.com -> localhost:3000.' `
        -Action $tunnelAction `
        -Trigger $tunnelTrigger `
        -Settings $tunnelSettings `
        -Principal $tunnelPrincipal `
        -Force | Out-Null
    Set-TaskAuthorNick -TaskName 'BodyTracker-Tunnel'
}

Get-ScheduledTask -TaskName 'BodyTracker-*' |
    Select-Object TaskName, Author, State |
    Format-Table -AutoSize
