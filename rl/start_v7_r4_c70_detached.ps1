param(
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "all",
    [int]$R4Samples = 80000,
    [string]$SearchPreset = "mcts_fast",
    [string]$SportsSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\sports_r3\flywheel_r3_1_sports_cal_6v6.pt",
    [string]$WildSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\wild_r3\flywheel_r3_1_wild_cal_6v6.pt"
)

$ErrorActionPreference = "Stop"
$TaskName = "SeerFightLab_V7_Flywheel_R4"
$RootDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel"
New-Item -ItemType Directory -Force -Path $RootDir | Out-Null

$LogPath = Join-Path $RootDir "v7_flywheel_r4.log"
$RunnerScript = "D:\seer-fight-lab\rl\run_c70_v7_flywheel_r4.ps1"
$WrapperCmd = Join-Path $RootDir "launch_v7_r4.cmd"

$cmdBody = @"
@echo off
cd /d D:\seer-fight-lab\rl
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$RunnerScript" -Branch "$Branch" -R4Samples $R4Samples -SearchPreset "$SearchPreset" -SportsSource "$SportsSource" -WildSource "$WildSource" > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 12)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "Seer Fight Lab V7 Pure Alpha Flywheel R4 (75-Pet Sports + Wild, Zero-Sum Value)" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 2
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$((Get-ScheduledTask -TaskName $TaskName).State) LastRun=$($info.LastRunTime) Log=$LogPath"
