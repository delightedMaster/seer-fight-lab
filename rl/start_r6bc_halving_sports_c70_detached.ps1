param(
    [string]$RepoRoot = "D:\seer-fight-lab",
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [int]$Workers = 32,
    [int]$EnvsPerWorker = 16,
    [int]$StageUpdates = 200,
    [string]$Lrs = "2e-5,1e-5,5e-6,2.5e-6",
    [string]$EntCoefs = "0.006,0.004,0.003,0.002",
    [string]$ClipEpsList = "0.10,0.10,0.08,0.08",
    [string]$TaskName = "SeerFightLab_R6BC_Halving_Sports",
    [string]$SaveDirName = "r6_bc_halving_sports"
)

$ErrorActionPreference = "Stop"
$RlDir = Join-Path $RepoRoot "rl"
$SeedCkpt = Join-Path $RlDir "checkpoints_v7_flywheel\sports_r6\flywheel_r6_sports_bc_6v6.pt"
$BuildProfile = Join-Path $RlDir "checkpoints_v6_67p\sports\build_profile_sports.json"
$SaveDir = Join-Path $RlDir "checkpoints_v7_flywheel\$SaveDirName"
New-Item -ItemType Directory -Force -Path $SaveDir | Out-Null

$LogPath = Join-Path $SaveDir "halving_sports.log"
$WrapperCmd = Join-Path $SaveDir "launch_halving_sports.cmd"

$cmdBody = @"
@echo off
cd /d "$RlDir"
set PYTHONUTF8=1
set PYTHONUNBUFFERED=1
"$PythonExe" -u run_r6bc_halving_ladder.py --python-exe "$PythonExe" --mode sports --seed-ckpt "$SeedCkpt" --build-profile "$BuildProfile" --save-dir "$SaveDir" --stage-updates $StageUpdates --lrs "$Lrs" --ent-coefs "$EntCoefs" --clip-eps-list "$ClipEpsList" --kl-coef 0.01 --kl-refresh-every 80 --workers $Workers --envs-per-worker $EnvsPerWorker --eval-workers 4 --eval-interval 20 --save-milestone-every 50 --eval-episodes 64 --eval-teacher 64 --eval-sparring 64 > "$LogPath" 2>&1
"@
Set-Content -Path $WrapperCmd -Value $cmdBody -Encoding ASCII

Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$WrapperCmd`""
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 72)
Register-ScheduledTask -TaskName $TaskName -Action $Action -Settings $Settings -Description "SPORTS ONLY: R6 BC -> 4-stage fixed-LR halving PPO (2e-5 -> 1e-5 -> 5e-6 -> 2.5e-6, 200 upd each). NEVER launches wild." -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Start-Sleep -Seconds 3
$task = Get-ScheduledTask -TaskName $TaskName
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output "STARTED task=$TaskName State=$($task.State) LastRun=$($info.LastRunTime) SaveDir=$SaveDir Log=$LogPath"
