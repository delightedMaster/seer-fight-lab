param(
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "all",
    [int]$Samples = 100000,
    [int]$RrGames = 2048,
    [int]$GateGames = 256,
    [double]$H2hMin = 0.51,
    [double]$T4DeltaMin = -0.005,
    [string]$RepoRoot = "D:\seer-fight-lab"
)

$ErrorActionPreference = "Stop"
$RlDir = Join-Path $RepoRoot "rl"
$RootDir = Join-Path $RlDir "checkpoints_v7_flywheel"
New-Item -ItemType Directory -Force -Path $RootDir | Out-Null
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"
Set-Location $RlDir

& $PythonExe -u run_v7_flywheel_r7.py `
    --python-exe $PythonExe `
    --branch $Branch `
    --target-samples $Samples `
    --rr-games $RrGames `
    --gate-games $GateGames `
    --h2h-min $H2hMin `
    --t4-delta-min $T4DeltaMin
exit $LASTEXITCODE
