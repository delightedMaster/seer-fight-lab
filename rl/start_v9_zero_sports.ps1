param(
    [string]$RepoRoot = "D:\seer-fight-lab",
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [string]$TaskName = "SeerFightLab_V9_Zero_Sports",
    [switch]$WithFlywheel
)

$ErrorActionPreference = "Stop"
$RlDir = Join-Path $RepoRoot "rl"
$OutDir = Join-Path $RlDir "checkpoints_v9_zero\sports"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$LogPath = Join-Path $OutDir "master.log"
$WrapperCmd = Join-Path $OutDir "launch_v9_zero_sports.cmd"
$ExtraArgs = if ($WithFlywheel) { "--with-flywheel" } else { "" }

$cmdBody = @"
@echo off
cd /d "$RlDir"
set KMP_DUPLICATE_LIB_OK=TRUE
set PYTHONUTF8=1
set PYTHONUNBUFFERED=1
"$PythonExe" -u run_v9_zero_sports.py --python-exe "$PythonExe" $ExtraArgs >> "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Hours 168)
Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $Action `
    -Settings $Settings `
    -Description "V9-Zero Pure Game-Theoretic Sports 6v6 (3M Lead-1v1 Warmup -> 5M Full 6v6 Zero-KL + R-NaD)" `
    -Force | Out-Null

Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 4
$task = Get-ScheduledTask -TaskName $TaskName
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$($task.State) LastRun=$($info.LastRunTime) Log=$LogPath"
