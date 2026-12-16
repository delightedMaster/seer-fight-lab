param(
    [int]$CoreGames = 1024,
    [int]$BotGames = 256,
    [int]$SparringGames = 256
)

$ErrorActionPreference = "Stop"
$TaskName = "SeerFightLab_R5_Audit"
$RootDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel"
New-Item -ItemType Directory -Force -Path $RootDir, "$RootDir\r5_audit" | Out-Null

$LogPath = Join-Path $RootDir "r5_round_robin_audit.log"
$WrapperCmd = Join-Path $RootDir "launch_r5_audit.cmd"

$cmdBody = @"
@echo off
cd /d D:\seer-fight-lab\rl
D:\conda_envs\academic\python.exe -u audit_r5_round_robin.py --rule-mode all --core-games $CoreGames --bot-games $BotGames --sparring-games $SparringGames > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 6)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "Seer Fight Lab R5 plateau audit: 1024g core round robin + bot/sparring checks" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 2
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$((Get-ScheduledTask -TaskName $TaskName).State) Log=$LogPath"
