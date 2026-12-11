<#
.SYNOPSIS
  Launch the V5.1 Incremental Refresh (50% Old + 50% New 400k BC -> 300 upd Dual-Pool PPO) as a detached Task Scheduler job on C70.
#>
param(
  [int]$Updates = 300,
  [string]$BaseDataDir = "checkpoints_45p_6v6_v5_dualpool",
  [string]$SaveDir = "checkpoints_v5_refresh_300upd",
  [int]$OldTeacherKeep = 100000,
  [int]$OldDaggerKeep = 100000,
  [int]$NewTeacherSamples = 100000,
  [int]$NewDaggerSamples = 100000,
  [int]$CollectWorkers = 40,
  [int]$TrainWorkers = 32,
  [int]$EvalWorkers = 4,
  [int]$DModel = 256,
  [int]$Layers = 4,
  [int]$NHead = 8,
  [int]$FFMult = 4,
  [double]$CollectSparringRate = 0.45,
  [double]$RlSparringRate = 0.40,
  [int]$SparringMax = 2,
  [string]$TaskName = "SeerFightLab_V5_Refresh_300upd"
)

$ErrorActionPreference = "Stop"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$dstAbs = if ([System.IO.Path]::IsPathRooted($SaveDir)) { $SaveDir } else { Join-Path $rlDir $SaveDir }
New-Item -ItemType Directory -Force -Path $dstAbs | Out-Null

$scriptPath = Join-Path $rlDir "run_c70_v5_refresh_300upd.ps1"
$pidFile = Join-Path $dstAbs "v5_refresh.pid"
$logFile = Join-Path $dstAbs "v5_refresh_300upd.log"

$psArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`" -Updates $Updates -BaseDataDir `"$BaseDataDir`" -SaveDir `"$SaveDir`" -OldTeacherKeep $OldTeacherKeep -OldDaggerKeep $OldDaggerKeep -NewTeacherSamples $NewTeacherSamples -NewDaggerSamples $NewDaggerSamples -CollectWorkers $CollectWorkers -TrainWorkers $TrainWorkers -EvalWorkers $EvalWorkers -DModel $DModel -Layers $Layers -NHead $NHead -FFMult $FFMult -CollectSparringRate $CollectSparringRate -RlSparringRate $RlSparringRate -SparringMax $SparringMax"

$launchedPid = $null
try {
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $psArgs -WorkingDirectory $rlDir
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddYears(10)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $TaskName
  Start-Sleep -Seconds 2
  $p = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "powershell.exe" -and $_.CommandLine -match "run_c70_v5_refresh_300upd\.ps1" } | Sort-Object CreationDate -Descending | Select-Object -First 1
  if ($p) {
    $launchedPid = [int]$p.ProcessId
  }
} catch {
  Write-Warning "ScheduledTask launch failed ($($_.Exception.Message)); falling back to Start-Process..."
  $proc = Start-Process -FilePath "powershell.exe" `
    -ArgumentList @(
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $scriptPath,
      "-Updates", "$Updates", "-BaseDataDir", $BaseDataDir, "-SaveDir", $SaveDir,
      "-OldTeacherKeep", "$OldTeacherKeep", "-OldDaggerKeep", "$OldDaggerKeep",
      "-NewTeacherSamples", "$NewTeacherSamples", "-NewDaggerSamples", "$NewDaggerSamples",
      "-CollectWorkers", "$CollectWorkers", "-TrainWorkers", "$TrainWorkers", "-EvalWorkers", "$EvalWorkers",
      "-DModel", "$DModel", "-Layers", "$Layers", "-NHead", "$NHead", "-FFMult", "$FFMult",
      "-CollectSparringRate", "$CollectSparringRate", "-RlSparringRate", "$RlSparringRate", "-SparringMax", "$SparringMax"
    ) `
    -WorkingDirectory $rlDir `
    -WindowStyle Hidden `
    -PassThru
  $launchedPid = $proc.Id
}

if ($launchedPid) {
  Set-Content -Path $pidFile -Value $launchedPid -Encoding ASCII
}
Write-Host "Started detached V5.1 Refresh (300 upd) pipeline!"
Write-Host "  Task    : $TaskName"
Write-Host "  PID     : $launchedPid (saved to $pidFile)"
Write-Host "  Data    : Old($OldTeacherKeep+$OldDaggerKeep) + New($NewTeacherSamples+$NewDaggerSamples) = $($OldTeacherKeep+$OldDaggerKeep+$NewTeacherSamples+$NewDaggerSamples)"
Write-Host "  Arch    : d=$DModel L=$Layers h=$NHead ff=${FFMult}x"
Write-Host "  Pool    : core_vs_sparring (collect_spar=$CollectSparringRate, rl_spar=$RlSparringRate, max=$SparringMax)"
Write-Host "  Updates : $Updates"
Write-Host "  SaveDir : $dstAbs"
Write-Host "  Log     : $logFile"
