<#
.SYNOPSIS
  Launch 6v6 DAgger dataset collection as a fully detached OS background process
  (survives SSH disconnect, terminal close, and session logout on Windows).
#>
param(
  [string]$StudentCkpt = "checkpoints_30p_6v6_sports/bc_6v6.pt",
  [int]$TargetSamples = 80000,
  [int]$SaveEvery = 20000,
  [int]$Workers = 24,
  [int]$EnvsPerWorker = 4,
  [double]$DaggerBeta = 0.20,
  [string]$Out = "checkpoints_30p_6v6_sports/dagger_r1_6v6.npz",
  [string]$LogFile = "checkpoints_30p_6v6_sports/dagger_r1.log",
  [string]$PidFile = "checkpoints_30p_6v6_sports/dagger_r1.pid"
)

$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$pyExe = Join-Path $rlDir ".venv\Scripts\python.exe"
$script = Join-Path $rlDir "collect_dagger_data.py"
$logAbs = if ([System.IO.Path]::IsPathRooted($LogFile)) { $LogFile } else { Join-Path $rlDir $LogFile }
$errAbs = $logAbs + ".err"
$pidAbs = if ([System.IO.Path]::IsPathRooted($PidFile)) { $PidFile } else { Join-Path $rlDir $PidFile }

New-Item -ItemType Directory -Force -Path (Split-Path -Parent $logAbs) | Out-Null

$argList = @(
  "-u", $script,
  "--student-ckpt", $StudentCkpt,
  "--target-samples", $TargetSamples,
  "--save-every", $SaveEvery,
  "--workers", $Workers,
  "--envs-per-worker", $EnvsPerWorker,
  "--dagger-beta", $DaggerBeta,
  "--out", $Out
)

$proc = Start-Process -FilePath $pyExe `
  -ArgumentList $argList `
  -WorkingDirectory $rlDir `
  -WindowStyle Hidden `
  -RedirectStandardOutput $logAbs `
  -RedirectStandardError $errAbs `
  -PassThru

Set-Content -Path $pidAbs -Value $proc.Id -Encoding ASCII
Write-Host "Started detached DAgger collector!"
Write-Host "  PID : $($proc.Id) (saved to $pidAbs)"
Write-Host "  Out : $Out"
Write-Host "  Log : $logAbs"
Write-Host "  Err : $errAbs"
Write-Host "  Check progress: Get-Content -Path `"$logAbs`" -Tail 20 -Wait"
