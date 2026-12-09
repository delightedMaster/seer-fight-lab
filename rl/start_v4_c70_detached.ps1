<#
.SYNOPSIS
  Launch the V4 H=6 Teacher->BC->DAgger->PPO(1000 upd) pipeline as a fully detached OS process on C70.
  Uses a one-shot Windows Task Scheduler task (schtasks) so the process runs under svchost.exe
  completely outside the OpenSSH session/job object and safely survives SSH disconnect and local PC shutdown.
#>
param(
  [int]$Updates = 1000,
  [string]$SaveDir = "checkpoints_37p_6v6_v4_h6",
  [int]$CollectWorkers = 32,
  [int]$TrainWorkers = 32,
  [int]$EvalWorkers = 4,
  [string]$TaskName = "SeerFightLab_V4_H6_Pipeline"
)

$ErrorActionPreference = "Stop"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$dstAbs = if ([System.IO.Path]::IsPathRooted($SaveDir)) { $SaveDir } else { Join-Path $rlDir $SaveDir }
New-Item -ItemType Directory -Force -Path $dstAbs | Out-Null

$scriptPath = Join-Path $rlDir "run_c70_v4_h6_pipeline.ps1"
$pidFile = Join-Path $dstAbs "v4_pipeline.pid"
$logFile = Join-Path $dstAbs "v4_h6_pipeline.log"

$psArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`" -Updates $Updates -SaveDir `"$SaveDir`" -CollectWorkers $CollectWorkers -TrainWorkers $TrainWorkers -EvalWorkers $EvalWorkers"

$launchedPid = $null
try {
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $psArgs -WorkingDirectory $rlDir
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddYears(10)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $TaskName
  Start-Sleep -Seconds 2
  $p = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "powershell.exe" -and $_.CommandLine -match "run_c70_v4_h6_pipeline\.ps1" } | Sort-Object CreationDate -Descending | Select-Object -First 1
  if ($p) {
    $launchedPid = [int]$p.ProcessId
  }
} catch {
  Write-Warning "ScheduledTask launch failed ($($_.Exception.Message)); falling back to Start-Process..."
  $proc = Start-Process -FilePath "powershell.exe" `
    -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $scriptPath, "-Updates", "$Updates", "-SaveDir", $SaveDir, "-CollectWorkers", "$CollectWorkers", "-TrainWorkers", "$TrainWorkers", "-EvalWorkers", "$EvalWorkers") `
    -WorkingDirectory $rlDir `
    -WindowStyle Hidden `
    -PassThru
  $launchedPid = $proc.Id
}

if ($launchedPid) {
  Set-Content -Path $pidFile -Value $launchedPid -Encoding ASCII
}
Write-Host "Started detached V4 H=6 pipeline!"
Write-Host "  Task    : $TaskName"
Write-Host "  PID     : $launchedPid (saved to $pidFile)"
Write-Host "  Updates : $Updates"
Write-Host "  SaveDir : $dstAbs"
Write-Host "  Log     : $logFile"
