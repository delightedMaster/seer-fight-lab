param(
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "all",
    [int]$MaxPpoUpdates = 1000,
    [int]$MaxAnnealStages = 4,
    [int]$FlywheelSamples = 100000,
    [int]$FlywheelRrGames = 2048,
    [double]$FlywheelTargetTemp = 0.85,
    [double]$FlywheelH2hMin = 0.51,
    [double]$FlywheelT4DeltaMin = -0.005,
    [switch]$NoFlywheel,
    [switch]$ResetState,
    [string]$TaskName = "SeerFightLab_R6_PPO_Ladder",
    [string]$LogName = "r6_ppo_ladder.log"
)

$ErrorActionPreference = "Stop"
$RootDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\r6_ppo_audit"
New-Item -ItemType Directory -Force -Path $RootDir | Out-Null

$LogPath = Join-Path $RootDir $LogName
$WrapperCmd = Join-Path $RootDir "launch_r6_ppo_ladder.cmd"

$extraFlags = ""
if ($NoFlywheel) { $extraFlags += " --no-flywheel" }
if ($ResetState) { $extraFlags += " --reset-state" }

$cmdBody = @"
@echo off
cd /d D:\seer-fight-lab\rl
set PYTHONUTF8=1
set PYTHONUNBUFFERED=1
D:\conda_envs\academic\python.exe -u auto_ppo_ladder.py --branch $Branch --ppo-dir-name r6_ppo --audit-dir-name r6_ppo_audit --seed-ppo-dir-name r5_ppo --real-data-dir-name real_data_r7 --flywheel-tag r7_ppo --flywheel-samples $FlywheelSamples --flywheel-rr-games $FlywheelRrGames --flywheel-target-temp $FlywheelTargetTemp --flywheel-h2h-min $FlywheelH2hMin --flywheel-t4-delta-min $FlywheelT4DeltaMin --anchor-update 0 --start-update 200 --max-ppo-updates $MaxPpoUpdates --max-anneal-stages $MaxAnnealStages$extraFlags > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 72)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "Route A: R6_BC -> R6_PPO + Low-LR Anneal -> R7 MCTS Flywheel (real_data_r7, sports/wild isolated)" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 3
$task = Get-ScheduledTask -TaskName $TaskName
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$($task.State) LastRun=$($info.LastRunTime) Log=$LogPath"
