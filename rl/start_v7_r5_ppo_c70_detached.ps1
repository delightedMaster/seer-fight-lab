param(
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "sports",
    [int]$SportsUpdates = 200,
    [int]$WildUpdates = 200,
    [string]$SportsSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\sports_r5\flywheel_r5_sports_bc_6v6.pt",
    [string]$WildSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\wild_r5\flywheel_r5_wild_bc_6v6.pt",
    [string]$SaveRoot = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\r5_ppo",
    [string]$TaskName = "",
    [string]$LogName = ""
)

$ErrorActionPreference = "Stop"
if (-not $TaskName) {
    $TaskName = if ($Branch -eq "sports") { "SeerFightLab_V7_R5_PPO_Breakthrough" }
                elseif ($Branch -eq "wild") { "SeerFightLab_V7_R5_PPO_Breakthrough_Wild" }
                else { "SeerFightLab_V7_R5_PPO_Breakthrough_All" }
}
if (-not $LogName) {
    $LogName = if ($Branch -eq "sports") { "v7_r5_ppo.log" }
               elseif ($Branch -eq "wild") { "v7_r5_ppo_wild.log" }
               else { "v7_r5_ppo_all.log" }
}
$LogPath = Join-Path $SaveRoot $LogName
New-Item -ItemType Directory -Force -Path $SaveRoot | Out-Null

$RunnerScript = "D:\seer-fight-lab\rl\run_c70_v7_r5_ppo_breakthrough.ps1"
$WrapperCmd = Join-Path $SaveRoot "launch_v7_r5_ppo.cmd"

$cmdBody = @"
@echo off
cd /d D:\seer-fight-lab\rl
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$RunnerScript" -Branch "$Branch" -SportsUpdates $SportsUpdates -WildUpdates $WildUpdates -SportsSource "$SportsSource" -WildSource "$WildSource" -SaveRoot "$SaveRoot" > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 24)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "Seer Fight Lab V7 R5 PPO Wall-Breakers (Sports pilot, Privileged Critic + EMA + SuperBatch)" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 2
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$((Get-ScheduledTask -TaskName $TaskName).State) LastRun=$($info.LastRunTime) Log=$LogPath"
