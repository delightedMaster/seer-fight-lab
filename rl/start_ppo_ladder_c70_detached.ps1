param(
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "all",
    [string]$WaitForTask = "SeerFightLab_V7_R5_PPO_Breakthrough_All",
    [int]$AnchorUpdate = 400,
    [int]$StartUpdate = 600,
    [string]$InitialLogName = "v7_r5_ppo_all_600.log",
    [int]$MaxPpoUpdates = 1200,
    [int]$MaxAnnealStages = 4,
    [switch]$NoFlywheel,
    [switch]$ResetState,
    [string]$TaskName = "SeerFightLab_Auto_PPO_Ladder",
    [string]$LogName = "auto_ppo_ladder.log"
)

$ErrorActionPreference = "Stop"
$RootDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\r5_ppo_audit"
New-Item -ItemType Directory -Force -Path $RootDir | Out-Null

$LogPath = Join-Path $RootDir $LogName
$WrapperCmd = Join-Path $RootDir "launch_auto_ppo_ladder.cmd"

$extraFlags = ""
if ($WaitForTask) { $extraFlags += " --wait-for-task `"$WaitForTask`"" }
if ($NoFlywheel) { $extraFlags += " --no-flywheel" }
if ($ResetState) { $extraFlags += " --reset-state" }

$cmdBody = @"
@echo off
cd /d D:\seer-fight-lab\rl
set PYTHONUTF8=1
set PYTHONUNBUFFERED=1
D:\conda_envs\academic\python.exe -u auto_ppo_ladder.py --branch $Branch --anchor-update $AnchorUpdate --start-update $StartUpdate --initial-log-name "$InitialLogName" --max-ppo-updates $MaxPpoUpdates --max-anneal-stages $MaxAnnealStages$extraFlags > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 72)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "Auto PPO Ladder: 200-upd eval -> high-ent jitter low-LR anneal (+100) -> R6 Flywheel" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 2
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$((Get-ScheduledTask -TaskName $TaskName).State) LastRun=$($info.LastRunTime) Log=$LogPath"
