param(
    [ValidateSet("sports", "wild")]
    [string]$RuleMode = "wild",
    [string]$SearchPreset = "mcts_fast",
    [int]$TargetSamples = 50000
)

$ErrorActionPreference = "Stop"
$Suffix = if ($RuleMode -eq "wild") { "Wild_R1" } else { "Sports_R1" }
$TaskName = "SeerFightLab_AlphaFlywheel_$Suffix"
$SubDir = if ($RuleMode -eq "wild") { "wild_r1" } else { "r1" }
$SaveDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\$SubDir"
New-Item -ItemType Directory -Force -Path $SaveDir | Out-Null

$LogPath = Join-Path $SaveDir "flywheel_${RuleMode}_r1.log"
$RunnerScript = "D:\seer-fight-lab\rl\run_c70_alpha_flywheel_r1.ps1"
$WrapperCmd = Join-Path $SaveDir "launch_flywheel_${RuleMode}_r1.cmd"

$cmdBody = @"
@echo off
cd /d D:\seer-fight-lab\rl
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$RunnerScript" -RuleMode "$RuleMode" -SearchPreset "$SearchPreset" -TargetSamples $TargetSamples > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 12)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "Seer Fight Lab Alpha Flywheel $Suffix (Non-Omniscient MCTS -> Pure NN)" -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 2
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$((Get-ScheduledTask -TaskName $TaskName).State) LastRun=$($info.LastRunTime) Log=$LogPath"
