param(
    [string]$RepoRoot = "D:\seer-fight-lab",
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [string]$TaskName = "SeerFightLab_C70_Wild_Halving_R7_King"
)

$ErrorActionPreference = "Stop"
$RlDir = Join-Path $RepoRoot "rl"
$OutDir = Join-Path $RlDir "checkpoints_v7_flywheel\wild_r7_king"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$LogPath = Join-Path $OutDir "master.log"
$WrapperCmd = Join-Path $OutDir "launch_wild_halving_r7_king.cmd"

$cmdBody = @"
@echo off
cd /d "$RlDir"
set PYTHONUTF8=1
set PYTHONUNBUFFERED=1
"$PythonExe" -u run_c70_wild_halving_then_r7.py --python-exe "$PythonExe" > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 120)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "C70 Wild 4-stage halving-LR PPO -> champion selection -> KL-anchored R7 King flywheel" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 3
$task = Get-ScheduledTask -TaskName $TaskName
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$($task.State) LastRun=$($info.LastRunTime) Log=$LogPath"
