param(
    [int]$Games = 1024,
    [int]$Workers = 32,
    [int]$EnvsPerWorker = 4
)

$ErrorActionPreference = "Stop"
$TaskName = "SeerFightLab_R5_PPO_Milestone_Audit"
$RootDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\r5_ppo_audit"
New-Item -ItemType Directory -Force -Path $RootDir | Out-Null

$LogPath = Join-Path $RootDir "audit.log"
$WrapperCmd = Join-Path $RootDir "launch_audit.cmd"

$cmdBody = @"
@echo off
cd /d D:\seer-fight-lab\rl
D:\conda_envs\academic\python.exe -u audit_r5_ppo_milestones.py --games $Games --workers $Workers --envs-per-worker $EnvsPerWorker > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 4)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "R5 PPO milestone 1024g pure-NN round robin" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 2
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$((Get-ScheduledTask -TaskName $TaskName).State) Log=$LogPath"
