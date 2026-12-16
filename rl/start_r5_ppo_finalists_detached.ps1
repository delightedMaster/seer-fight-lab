param(
    [int]$Games = 256,
    [int]$SparringGames = 256
)

$ErrorActionPreference = "Stop"
$TaskName = "SeerFightLab_R5_PPO_Finalist_Gate"
$RootDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\r5_ppo_audit"
New-Item -ItemType Directory -Force -Path $RootDir | Out-Null

$LogPath = Join-Path $RootDir "finalists.log"
$WrapperCmd = Join-Path $RootDir "launch_finalists.cmd"

$cmdBody = @"
@echo off
cd /d D:\seer-fight-lab\rl
D:\conda_envs\academic\python.exe -u audit_r5_ppo_finalists.py --games $Games --sparring-games $SparringGames > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 3)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "R5 PPO finalist 256g bot/Sparring gate" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 2
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$((Get-ScheduledTask -TaskName $TaskName).State) Log=$LogPath"
