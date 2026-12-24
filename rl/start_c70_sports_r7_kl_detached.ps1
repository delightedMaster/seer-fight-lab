param(
    [string]$RepoRoot = "D:\seer-fight-lab",
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [string]$TaskName = "SeerFightLab_C70_Sports_R7_KL"
)

$ErrorActionPreference = "Stop"
$RlDir = Join-Path $RepoRoot "rl"
$OutDir = Join-Path $RlDir "checkpoints_v7_flywheel\sports_r7_kl"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$LogPath = Join-Path $OutDir "master.log"
$WrapperCmd = Join-Path $OutDir "launch_sports_r7_kl.cmd"

$cmdBody = @"
@echo off
cd /d "$RlDir"
set PYTHONUTF8=1
set PYTHONUNBUFFERED=1
"$PythonExe" -u run_c70_sports_r7_kl.py --python-exe "$PythonExe" > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 48)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "C70 Sports R7 clean KL-anchored flywheel + 4-way mcts_deep RR vs rescued rk10" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 3
$task = Get-ScheduledTask -TaskName $TaskName
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$($task.State) LastRun=$($info.LastRunTime) Log=$LogPath"
