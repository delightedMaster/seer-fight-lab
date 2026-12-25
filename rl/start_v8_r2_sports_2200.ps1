param(
    [string]$RepoRoot = "D:\seer-fight-lab",
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [string]$TaskName = "SeerFightLab_V8_R2_Sports_2200",
    [string]$StartAt = "2026-12-25 22:00:00",
    [switch]$StartNow
)

$ErrorActionPreference = "Stop"
$RlDir = Join-Path $RepoRoot "rl"
$OutDir = Join-Path $RlDir "checkpoints_v8\r2_sports"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$LogPath = Join-Path $OutDir "master.log"
$WrapperCmd = Join-Path $OutDir "launch_v8_r2_sports.cmd"

$cmdBody = @"
@echo off
cd /d "$RlDir"
set KMP_DUPLICATE_LIB_OK=TRUE
set PYTHONUTF8=1
set PYTHONUNBUFFERED=1
"$PythonExe" -u run_v8_r2_sports_pipeline.py --python-exe "$PythonExe" > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$TriggerAt = [datetime]::Parse($StartAt)
$Trigger = New-ScheduledTaskTrigger -Once -At $TriggerAt
$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -WakeToRun `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Hours 168)

Register-ScheduledTask `
    -TaskName $TaskName `
    -Action $Action `
    -Trigger $Trigger `
    -Settings $Settings `
    -Description "V8-R2 Sports-Only Pipeline (Today Captures Merge -> Sweet-Spot Medium-Entropy PPO -> L0 Select -> 160k PCR Flywheel -> 5-Head BC -> 64g H2H)" `
    -Force | Out-Null

if ($StartNow) {
    Start-ScheduledTask -TaskName $TaskName
    Start-Sleep -Seconds 3
}

$task = Get-ScheduledTask -TaskName $TaskName
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "SCHEDULED task=$TaskName State=$($task.State) NextRun=$($info.NextRunTime) Wrapper=$WrapperCmd Log=$LogPath"
