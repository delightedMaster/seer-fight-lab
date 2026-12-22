param(
    [string]$RepoRoot = "D:\seer-fight-lab",
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [string]$TaskName = "SeerFightLab_C70_Serial_R7_All",
    [switch]$SportsOnly
)

$ErrorActionPreference = "Stop"
$RlDir = Join-Path $RepoRoot "rl"
$AuditDir = Join-Path $RlDir "checkpoints_v7_flywheel\r6_halving_r7_audit"
New-Item -ItemType Directory -Force -Path $AuditDir | Out-Null

$LogPath = Join-Path $AuditDir "c70_serial_r7.log"
$WrapperCmd = Join-Path $AuditDir "launch_c70_serial_r7.cmd"
$WildFlag = if ($SportsOnly) { "" } else { " --include-wild" }

$cmdBody = @"
@echo off
cd /d "$RlDir"
set PYTHONUTF8=1
set PYTHONUNBUFFERED=1
"$PythonExe" -u run_c70_dual_halving_then_r7.py --python-exe "$PythonExe"$WildFlag > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 120)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "C70 serial continuation: wait sports halving -> select champ -> sports_r7_halving (-> wild halving -> select champ -> wild_r7_halving)" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 3
$task = Get-ScheduledTask -TaskName $TaskName
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$($task.State) LastRun=$($info.LastRunTime) WildIncluded=$(-not $SportsOnly) Log=$LogPath"
