<#
.SYNOPSIS
  Launch the V6.5 Route B PPO Wall-Breakers pipeline (Sports + Wild) as a detached Task Scheduler job on C70.
#>
param(
  [ValidateSet("all", "sports", "wild")]
  [string]$Branch = "all",
  [int]$SportsUpdates = 200,
  [int]$WildUpdates = 200,
  [string]$V6Root = "checkpoints_v6_67p",
  [string]$SaveRoot = "checkpoints_v65_breakthrough",
  [string]$TaskName = "SeerFightLab_V65_PPO_Breakthrough"
)

$ErrorActionPreference = "Stop"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$dstAbs = if ([System.IO.Path]::IsPathRooted($SaveRoot)) { $SaveRoot } else { Join-Path $rlDir $SaveRoot }
New-Item -ItemType Directory -Force -Path $dstAbs | Out-Null

$scriptPath = Join-Path $rlDir "run_c70_v65_breakthrough.ps1"
$pidFile = Join-Path $dstAbs "v65_pipeline.pid"
$logFile = Join-Path $dstAbs "v65_pipeline.log"

$psArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`" -Branch $Branch -SportsUpdates $SportsUpdates -WildUpdates $WildUpdates -V6Root `"$V6Root`" -SaveRoot `"$SaveRoot`""

$launchedPid = $null
try {
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $psArgs -WorkingDirectory $rlDir
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddYears(10)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $TaskName
  Start-Sleep -Seconds 2
  $p = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "powershell.exe" -and $_.CommandLine -match "run_c70_v65_breakthrough\.ps1" } | Sort-Object CreationDate -Descending | Select-Object -First 1
  if ($p) {
    $launchedPid = [int]$p.ProcessId
  }
} catch {
  Write-Warning "ScheduledTask launch failed ($($_.Exception.Message)); falling back to Start-Process..."
  $proc = Start-Process -FilePath "powershell.exe" `
    -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $scriptPath, "-Branch", $Branch, "-SportsUpdates", "$SportsUpdates", "-WildUpdates", "$WildUpdates", "-V6Root", $V6Root, "-SaveRoot", $SaveRoot) `
    -WorkingDirectory $rlDir `
    -WindowStyle Hidden `
    -PassThru
  $launchedPid = $proc.Id
}

if ($launchedPid) {
  Set-Content -Path $pidFile -Value $launchedPid -Encoding ASCII
}
Write-Host "Started detached V6.5 Route B (Privileged Critic + EMA + SuperBatch + Elo) pipeline!"
Write-Host "  Task    : $TaskName"
Write-Host "  PID     : $launchedPid (saved to $pidFile)"
Write-Host "  Branch  : $Branch (Sports=$SportsUpdates super-upd, Wild=$WildUpdates super-upd)"
Write-Host "  SaveRoot: $dstAbs"
Write-Host "  Log     : $logFile"
