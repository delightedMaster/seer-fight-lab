<#
.SYNOPSIS
  Launch the V4 H=6 Teacher->BC->DAgger->PPO(1000 upd) pipeline as a fully detached OS process on C70.
  Uses Win32_Process.Create (WMI/CIM) so the process lives outside the OpenSSH job object
  and safely survives SSH disconnect and local machine shutdown.
#>
param(
  [int]$Updates = 1000,
  [string]$SaveDir = "checkpoints_37p_6v6_v4_h6",
  [int]$CollectWorkers = 40,
  [int]$TrainWorkers = 32,
  [int]$EvalWorkers = 4
)

$ErrorActionPreference = "Stop"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$dstAbs = if ([System.IO.Path]::IsPathRooted($SaveDir)) { $SaveDir } else { Join-Path $rlDir $SaveDir }
New-Item -ItemType Directory -Force -Path $dstAbs | Out-Null

$scriptPath = Join-Path $rlDir "run_c70_v4_h6_pipeline.ps1"
$pidFile = Join-Path $dstAbs "v4_pipeline.pid"
$logFile = Join-Path $dstAbs "v4_h6_pipeline.log"

$cmdLine = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`" -Updates $Updates -SaveDir `"$SaveDir`" -CollectWorkers $CollectWorkers -TrainWorkers $TrainWorkers -EvalWorkers $EvalWorkers"

$launchedPid = $null
try {
  $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine      = $cmdLine
    CurrentDirectory = $rlDir
  }
  if ($res.ReturnValue -eq 0 -and $res.ProcessId) {
    $launchedPid = [int]$res.ProcessId
  } else {
    throw "Win32_Process.Create returned $($res.ReturnValue)"
  }
} catch {
  Write-Warning "CIM Win32_Process.Create failed ($($_.Exception.Message)); falling back to Start-Process..."
  $proc = Start-Process -FilePath "powershell.exe" `
    -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $scriptPath, "-Updates", "$Updates", "-SaveDir", $SaveDir, "-CollectWorkers", "$CollectWorkers", "-TrainWorkers", "$TrainWorkers", "-EvalWorkers", "$EvalWorkers") `
    -WorkingDirectory $rlDir `
    -WindowStyle Hidden `
    -PassThru
  $launchedPid = $proc.Id
}

Set-Content -Path $pidFile -Value $launchedPid -Encoding ASCII
Write-Host "Started detached V4 H=6 pipeline!"
Write-Host "  PID     : $launchedPid (saved to $pidFile)"
Write-Host "  Updates : $Updates"
Write-Host "  SaveDir : $dstAbs"
Write-Host "  Log     : $logFile"
