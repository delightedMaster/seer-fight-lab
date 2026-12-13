param(
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "all",
    [int]$PpoUpdates = 100,
    [int]$R2Samples = 60000,
    [string]$SearchPreset = "mcts_fast"
)

$ErrorActionPreference = "Stop"
$TaskName = "SeerFightLab_V7_PPO_Flywheel_R2"
$RootDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel"
New-Item -ItemType Directory -Force -Path $RootDir | Out-Null

$LogPath = Join-Path $RootDir "v7_ppo_flywheel_r2.log"
$RunnerScript = "D:\seer-fight-lab\rl\run_c70_v7_ppo_flywheel_r2.ps1"
$WrapperCmd = Join-Path $RootDir "launch_v7_r2.cmd"

$cmdBody = @"
@echo off
cd /d D:\seer-fight-lab\rl
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$RunnerScript" -Branch "$Branch" -PpoUpdates $PpoUpdates -R2Samples $R2Samples -SearchPreset "$SearchPreset" > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 24)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "Seer Fight Lab V7 Overnight Closed Loop (PPO + R2 Flywheel)" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 2
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$((Get-ScheduledTask -TaskName $TaskName).State) LastRun=$($info.LastRunTime) Log=$LogPath"
