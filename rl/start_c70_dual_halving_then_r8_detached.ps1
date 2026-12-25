param(
    [string]$RepoRoot = "D:\seer-fight-lab",
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [string]$TaskName = "SeerFightLab_C70_Dual_Halving_R8_King"
)

$ErrorActionPreference = "Stop"
$RlDir = Join-Path $RepoRoot "rl"
$OutDir = Join-Path $RlDir "checkpoints_v7_flywheel\r7_halving_r8_audit"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$LogPath = Join-Path $OutDir "master.log"
$WrapperCmd = Join-Path $OutDir "launch_dual_halving_r8.cmd"

$cmdBody = @"
@echo off
cd /d "$RlDir"
set PYTHONUTF8=1
set PYTHONUNBUFFERED=1
"$PythonExe" -u run_c70_dual_halving_then_r8.py --python-exe "$PythonExe" --branches sports,wild > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 168)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "C70 Dual Serial High-Entropy R7 -> 4-stage Halving PPO -> KL-Anchored R8 Flywheel (Sports then Wild)" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 4
$task = Get-ScheduledTask -TaskName $TaskName
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$($task.State) LastRun=$($info.LastRunTime) Log=$LogPath"
