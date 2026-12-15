# Registers Windows Scheduled Tasks for Body Tracker with Author = _Nick:
#   1. BodyTracker-Server         (runs at boot, S4U, StopExisting, no time limit)
#   2. BodyTracker-Backup         (runs nightly at 3:15 AM, S4U, StopExisting, StartWhenAvailable)
#   3. BodyTracker-ScaleListener  (runs at boot, S4U, StopExisting, no time limit)
#   4. BodyTracker-Watchdog       (runs every 5 min, S4U, IgnoreNew, restarts Server/Scale if down)
# Server/Backup/Scale tasks are safely rerunnable from Task Scheduler (StopExisting + process cleanup).
# Run in an Administrator PowerShell (required for AtStartup / S4U).

$ErrorActionPreference = 'Stop'

$repoRoot       = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$startScript    = Join-Path $repoRoot 'scripts\start-server.ps1'
$backupScript   = Join-Path $repoRoot 'scripts\backup-db.ps1'
$scaleScript    = Join-Path $repoRoot 'scripts\start-scale-listener.ps1'
$watchdogScript = Join-Path $repoRoot 'scripts\watchdog.ps1'
$psExe        = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$currentUser  = [Security.Principal.WindowsIdentity]::GetCurrent().Name

function Set-TaskAuthorNick {
    param(
        [string]$TaskName,
        [string]$MultipleInstancesPolicy = ''
    )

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

    if ($MultipleInstancesPolicy) {
        $policyNode = $doc.SelectSingleNode('//t:Settings/t:MultipleInstancesPolicy', $ns)
        if ($policyNode) {
            $policyNode.InnerText = $MultipleInstancesPolicy
        } else {
            $settingsNode = $doc.SelectSingleNode('//t:Settings', $ns)
            if ($settingsNode) {
                $policyNode = $doc.CreateElement('MultipleInstancesPolicy', $nsUri)
                $policyNode.InnerText = $MultipleInstancesPolicy
                $settingsNode.PrependChild($policyNode) | Out-Null
            }
        }
    }

    Register-ScheduledTask -TaskName $TaskName -Xml $doc.OuterXml -Force | Out-Null
}

# 1. BodyTracker-Server
$serverAction = New-ScheduledTaskAction `
    -Execute $psExe `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$startScript`"" `
    -WorkingDirectory $repoRoot

$bootTrigger = New-ScheduledTaskTrigger -AtStartup
$bootTrigger.Delay = 'PT30S'

$serverSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -StartWhenAvailable

# S4U = "Run whether user is logged on or not" (no stored password; local disk & localhost Postgres work).
$serverPrincipal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType S4U -RunLevel Limited

Register-ScheduledTask `
    -TaskName 'BodyTracker-Server' `
    -Description 'Body Tracker production API and PWA server on port 3000.' `
    -Action $serverAction `
    -Trigger $bootTrigger `
    -Settings $serverSettings `
    -Principal $serverPrincipal `
    -Force | Out-Null
Set-TaskAuthorNick -TaskName 'BodyTracker-Server' -MultipleInstancesPolicy 'StopExisting'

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
    -StartWhenAvailable

$backupPrincipal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType S4U -RunLevel Limited

Register-ScheduledTask `
    -TaskName 'BodyTracker-Backup' `
    -Description 'Nightly PostgreSQL backup for Body Tracker (retains 14+ days).' `
    -Action $backupAction `
    -Trigger $backupTrigger `
    -Settings $backupSettings `
    -Principal $backupPrincipal `
    -Force | Out-Null
Set-TaskAuthorNick -TaskName 'BodyTracker-Backup' -MultipleInstancesPolicy 'StopExisting'

# 3. BodyTracker-ScaleListener
$scaleAction = New-ScheduledTaskAction `
    -Execute $psExe `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$scaleScript`"" `
    -WorkingDirectory $repoRoot

$scaleBootTrigger = New-ScheduledTaskTrigger -AtStartup
$scaleBootTrigger.Delay = 'PT45S'

$scaleSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
    -RestartCount 999 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -StartWhenAvailable

$scalePrincipal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType S4U -RunLevel Limited

Register-ScheduledTask `
    -TaskName 'BodyTracker-ScaleListener' `
    -Description 'Persistent Bluetooth listener for the Etekcity ESF-551 body scale.' `
    -Action $scaleAction `
    -Trigger $scaleBootTrigger `
    -Settings $scaleSettings `
    -Principal $scalePrincipal `
    -Force | Out-Null
Set-TaskAuthorNick -TaskName 'BodyTracker-ScaleListener' -MultipleInstancesPolicy 'StopExisting'

# 4. BodyTracker-Watchdog (every 5 minutes, independent safety net)
$watchdogAction = New-ScheduledTaskAction `
    -Execute $psExe `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$watchdogScript`"" `
    -WorkingDirectory $repoRoot

$watchdogTrigger = New-ScheduledTaskTrigger `
    -Once `
    -At (Get-Date).AddMinutes(1) `
    -RepetitionInterval (New-TimeSpan -Minutes 5)

$watchdogSettings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 5) `
    -StartWhenAvailable

$watchdogPrincipal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType S4U -RunLevel Limited

Register-ScheduledTask `
    -TaskName 'BodyTracker-Watchdog' `
    -Description 'Checks Body Tracker server health and scale listener every 5 minutes and restarts if down.' `
    -Action $watchdogAction `
    -Trigger $watchdogTrigger `
    -Settings $watchdogSettings `
    -Principal $watchdogPrincipal `
    -Force | Out-Null
Set-TaskAuthorNick -TaskName 'BodyTracker-Watchdog' -MultipleInstancesPolicy 'IgnoreNew'

Get-ScheduledTask -TaskName 'BodyTracker-*' |
    Select-Object TaskName, Author, State |
    Format-Table -AutoSize
