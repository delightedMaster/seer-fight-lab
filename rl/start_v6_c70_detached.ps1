<#
.SYNOPSIS
  Launch the V6 Shared-Trunk + Dual-Branch (Sports 400 upd & Wild 400 upd) pipeline as a detached Task Scheduler job on C70.
#>
param(
  [ValidateSet("all", "shared", "sports", "wild")]
  [string]$Branch = "all",
  [int]$SportsUpdates = 400,
  [int]$WildUpdates = 400,
  [string]$SaveRoot = "checkpoints_v6_67p",
  [string]$WarmStartCkpt = "",
  [int]$TeacherPerMode = 100000,
  [int]$DaggerPerMode = 100000,
  [int]$EvolveGames = 640,
  [int]$CollectWorkers = 40,
  [int]$TrainWorkers = 32,
  [int]$EvalWorkers = 4,
  [int]$DModel = 256,
  [int]$Layers = 4,
  [int]$NHead = 8,
  [int]$FFMult = 4,
  [double]$CollectSparringRate = 0.45,
  [double]$SportsRlSparringRate = 0.40,
  [double]$WildRlSparringRate = 0.45,
  [int]$SparringMax = 2,
  [string]$TaskName = "SeerFightLab_V6_67p_Sports_Wild"
)

$ErrorActionPreference = "Stop"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$dstAbs = if ([System.IO.Path]::IsPathRooted($SaveRoot)) { $SaveRoot } else { Join-Path $rlDir $SaveRoot }
New-Item -ItemType Directory -Force -Path $dstAbs | Out-Null

$scriptPath = Join-Path $rlDir "run_c70_v6_pipeline.ps1"
$pidFile = Join-Path $dstAbs "v6_pipeline.pid"
$logFile = Join-Path $dstAbs "v6_pipeline.log"

$warmArg = if ($WarmStartCkpt) { " -WarmStartCkpt `"$WarmStartCkpt`"" } else { "" }
$psArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`" -Branch $Branch -SportsUpdates $SportsUpdates -WildUpdates $WildUpdates -SaveRoot `"$SaveRoot`"$warmArg -TeacherPerMode $TeacherPerMode -DaggerPerMode $DaggerPerMode -EvolveGames $EvolveGames -CollectWorkers $CollectWorkers -TrainWorkers $TrainWorkers -EvalWorkers $EvalWorkers -DModel $DModel -Layers $Layers -NHead $NHead -FFMult $FFMult -CollectSparringRate $CollectSparringRate -SportsRlSparringRate $SportsRlSparringRate -WildRlSparringRate $WildRlSparringRate -SparringMax $SparringMax"

$launchedPid = $null
try {
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $psArgs -WorkingDirectory $rlDir
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddYears(10)
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName $TaskName
  Start-Sleep -Seconds 2
  $p = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq "powershell.exe" -and $_.CommandLine -match "run_c70_v6_pipeline\.ps1" } | Sort-Object CreationDate -Descending | Select-Object -First 1
  if ($p) {
    $launchedPid = [int]$p.ProcessId
  }
} catch {
  Write-Warning "ScheduledTask launch failed ($($_.Exception.Message)); falling back to Start-Process..."
  $argList = @(
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $scriptPath,
    "-Branch", $Branch, "-SportsUpdates", "$SportsUpdates", "-WildUpdates", "$WildUpdates",
    "-SaveRoot", $SaveRoot, "-TeacherPerMode", "$TeacherPerMode", "-DaggerPerMode", "$DaggerPerMode",
    "-EvolveGames", "$EvolveGames", "-CollectWorkers", "$CollectWorkers",
    "-TrainWorkers", "$TrainWorkers", "-EvalWorkers", "$EvalWorkers",
    "-DModel", "$DModel", "-Layers", "$Layers", "-NHead", "$NHead", "-FFMult", "$FFMult",
    "-CollectSparringRate", "$CollectSparringRate", "-SportsRlSparringRate", "$SportsRlSparringRate",
    "-WildRlSparringRate", "$WildRlSparringRate", "-SparringMax", "$SparringMax"
  )
  if ($WarmStartCkpt) { $argList += @("-WarmStartCkpt", $WarmStartCkpt) }
  $proc = Start-Process -FilePath "powershell.exe" `
    -ArgumentList $argList `
    -WorkingDirectory $rlDir `
    -WindowStyle Hidden `
    -PassThru
  $launchedPid = $proc.Id
}

if ($launchedPid) {
  Set-Content -Path $pidFile -Value $launchedPid -Encoding ASCII
}
Write-Host "Started detached V6 (67p Shared resist_only Trunk -> Sports + Wild) pipeline!"
Write-Host "  Task    : $TaskName"
Write-Host "  PID     : $launchedPid (saved to $pidFile)"
Write-Host "  Branch  : $Branch (Sports=$SportsUpdates upd, Wild=$WildUpdates upd)"
Write-Host "  Data    : Teacher(${TeacherPerMode}x2) + DAgger(${DaggerPerMode}x2) = $(($TeacherPerMode+$DaggerPerMode)*2)"
Write-Host "  Arch    : d=$DModel L=$Layers h=$NHead ff=${FFMult}x | build_mode=resist_only"
Write-Host "  SaveRoot: $dstAbs"
Write-Host "  Log     : $logFile"
