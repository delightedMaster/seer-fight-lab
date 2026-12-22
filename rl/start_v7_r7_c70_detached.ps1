param(
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "all",
    [int]$Samples = 100000,
    [int]$RrGames = 2048,
    [int]$GateGames = 256,
    [double]$H2hMin = 0.51,
    [double]$T4DeltaMin = -0.005,
    [string]$RepoRoot = "D:\seer-fight-lab",
    [string]$TaskName = "SeerFightLab_V7_Flywheel_R7"
)

$ErrorActionPreference = "Stop"
$RlDir = Join-Path $RepoRoot "rl"
$RootDir = Join-Path $RlDir "checkpoints_v7_flywheel"
New-Item -ItemType Directory -Force -Path $RootDir | Out-Null

$LogPath = Join-Path $RootDir "v7_flywheel_r7.log"
$RunnerScript = Join-Path $RlDir "run_c70_v7_flywheel_r7.ps1"
$WrapperCmd = Join-Path $RootDir "launch_v7_r7.cmd"

$cmdBody = @"
@echo off
cd /d "$RlDir"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$RunnerScript" -Branch "$Branch" -Samples $Samples -RrGames $RrGames -GateGames $GateGames -H2hMin $H2hMin -T4DeltaMin $T4DeltaMin -RepoRoot "$RepoRoot" > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 24)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "Seer Fight Lab V7 Dual-Branch Flywheel R7 (R6 champion -> 100k fresh MCTS -> BC -> 2048g H2H + 256g gate)" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 3
$task = Get-ScheduledTask -TaskName $TaskName
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$($task.State) LastRun=$($info.LastRunTime) Log=$LogPath"
