<#
.SYNOPSIS
  Launch the V5 Dual-Pool 400k BC/DAgger -> Dual-Pool PPO (core_vs_sparring) pipeline as a fully detached OS process on C70.
  Uses a one-shot Windows Task Scheduler task so the process runs under svchost.exe outside the SSH session/job object
  and safely survives SSH disconnect and local PC shutdown.
#>
param(
  [int]$Updates = 1000,
  [string]$SaveDir = "checkpoints_45p_6v6_v5_dualpool",
  [int]$TeacherSamples = 200000,
  [int]$DaggerSamples = 200000,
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
  [string]$TaskName = "SeerFightLab_V5_DualPool_Pipeline"
)

$ErrorActionPreference = "Stop"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$dstAbs = if ([System.IO.Path]::IsPathRooted($SaveDir)) { $SaveDir } else { Join-Path $rlDir $SaveDir }
New-Item -ItemType Directory -Force -Path $dstAbs | Out-Null

$scriptPath = Join-Path $rlDir "run_c70_v5_dualpool_pipeline.ps1"
$pidFile = Join-Path $dstAbs "v5_pipeline.pid"
$logFile = Join-Path $dstAbs "v5_dualpool_pipeline.log"

$psArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`" -Updates $Updates -SaveDir `"$SaveDir`" -TeacherSamples $TeacherSamples -DaggerSamples $DaggerSamples -CollectWorkers $CollectWorkers -TrainWorkers $TrainWorkers -EvalWorkers $EvalWorkers -DModel $DModel -Layers $Layers -NHead $NHead -FFMult $FFMult -CollectSparringRate $CollectSparringRate -RlSparringRate $RlSparringRate -SparringMax $SparringMax"

$launchedPid = $null
try {
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $psArgs -WorkingDirectory $rlDir
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddYears(10)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $TaskName
  Start-Sleep -Seconds 2
  $p = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "powershell.exe" -and $_.CommandLine -match "run_c70_v5_dualpool_pipeline\.ps1" } | Sort-Object CreationDate -Descending | Select-Object -First 1
  if ($p) {
    $launchedPid = [int]$p.ProcessId
  }
} catch {
  Write-Warning "ScheduledTask launch failed ($($_.Exception.Message)); falling back to Start-Process..."
  $proc = Start-Process -FilePath "powershell.exe" `
    -ArgumentList @(
      "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $scriptPath,
      "-Updates", "$Updates", "-SaveDir", $SaveDir,
      "-TeacherSamples", "$TeacherSamples", "-DaggerSamples", "$DaggerSamples",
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
Write-Host "Started detached V5 Dual-Pool pipeline!"
Write-Host "  Task    : $TaskName"
Write-Host "  PID     : $launchedPid (saved to $pidFile)"
Write-Host "  Data    : $TeacherSamples Teacher + $DaggerSamples DAgger = $($TeacherSamples + $DaggerSamples) total"
Write-Host "  Arch    : d=$DModel L=$Layers h=$NHead ff=${FFMult}x"
Write-Host "  Pool    : core_vs_sparring (collect_spar=$CollectSparringRate, rl_spar=$RlSparringRate, max=$SparringMax)"
Write-Host "  Updates : $Updates"
Write-Host "  SaveDir : $dstAbs"
Write-Host "  Log     : $logFile"
