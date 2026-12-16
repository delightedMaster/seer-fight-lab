param(
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "all",
    [int]$R5Samples = 100000,
    [string]$SearchPreset = "mcts_fast",
    [string]$SportsSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\sports_r4\flywheel_r4_sports_bc_6v6.pt",
    [string]$WildSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\wild_r4\flywheel_r4_wild_bc_6v6.pt",
    [string]$RealDataDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\real_data_r5"
)

$ErrorActionPreference = "Stop"
$TaskName = "SeerFightLab_V7_Flywheel_R5"
$RootDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel"
New-Item -ItemType Directory -Force -Path $RootDir | Out-Null

$LogPath = Join-Path $RootDir "v7_flywheel_r5.log"
$RunnerScript = "D:\seer-fight-lab\rl\run_c70_v7_flywheel_r5.ps1"
$WrapperCmd = Join-Path $RootDir "launch_v7_r5.cmd"

$cmdBody = @"
@echo off
cd /d D:\seer-fight-lab\rl
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$RunnerScript" -Branch "$Branch" -R5Samples $R5Samples -SearchPreset "$SearchPreset" -SportsSource "$SportsSource" -WildSource "$WildSource" -RealDataDir "$RealDataDir" > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 12)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "Seer Fight Lab V7 Pure Alpha Flywheel R5 (75-Pet Sports + Wild, New Search + Fresh Real Data + Sliding Window)" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 2
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$((Get-ScheduledTask -TaskName $TaskName).State) LastRun=$($info.LastRunTime) Log=$LogPath"
