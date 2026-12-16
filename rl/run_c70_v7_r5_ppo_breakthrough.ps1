param(
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "sports",
    [int]$SportsUpdates = 200,
    [int]$WildUpdates = 200,
    [string]$SportsSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\sports_r5\flywheel_r5_sports_bc_6v6.pt",
    [string]$WildSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\wild_r5\flywheel_r5_wild_bc_6v6.pt",
    [string]$SaveRoot = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\r5_ppo",
    [int]$TrainWorkers = 32,
    [int]$EnvsPerWorker = 16,
    [int]$EvalWorkers = 4,
    [int]$DModel = 256,
    [int]$Layers = 4,
    [int]$NHead = 8,
    [int]$FFMult = 4,
    [double]$SportsSparringRate = 0.50,
    [double]$WildSparringRate = 0.55,
    [int]$SparringMax = 2
)

$ErrorActionPreference = "Stop"
$RepoRoot = "D:\seer-fight-lab"
$RlDir = Join-Path $RepoRoot "rl"
$RootDir = $SaveRoot
New-Item -ItemType Directory -Force -Path $RootDir | Out-Null
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"

function Run-Step([string]$Title, [string[]]$PyArgs) {
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [$Title] ($ts) ==="
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $PythonExe @PyArgs 2>&1 | ForEach-Object { "$_" }
        $rc = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }
    if ($rc -ne 0) {
        throw "Step failed ($Title) with exit code $rc"
    }
}

function Run-PpoBranch(
    [string]$RuleMode,
    [string]$SourceCkpt,
    [string]$BuildProfile,
    [double]$SparringRate,
    [int]$Updates,
    [string]$SaveDir
) {
    New-Item -ItemType Directory -Force -Path $SaveDir | Out-Null
    if (-not (Test-Path $SourceCkpt)) {
        throw "Missing R5 source checkpoint: $SourceCkpt"
    }
    $final = Join-Path $SaveDir ("upd{0:D4}_6v6.pt" -f $Updates)
    if (Test-Path $final) {
        Write-Output "=== [$RuleMode PPO] Skipped (already exists: $final) ==="
        return
    }

    $resume = if (Test-Path (Join-Path $SaveDir "latest_6v6.pt")) {
        @("--resume", (Join-Path $SaveDir "latest_6v6.pt"))
    } else {
        @("--resume", $SourceCkpt, "--reset-update")
    }

    $trainArgs = @(
        "-u", "train.py",
        "--obs-mode", "live",
        "--rule-mode", $RuleMode,
        "--build-mode", "resist_only",
        "--build-profile", $BuildProfile,
        "--pool-mode", "core_vs_sparring",
        "--sparring-rate", "$SparringRate",
        "--sparring-max", "$SparringMax",
        "--team-size", "6"
    ) + $resume + @(
        "--workers", "$TrainWorkers",
        "--envs-per-worker", "$EnvsPerWorker",
        "--rollout-steps", "128",
        "--updates", "$Updates",
        "--d-model", "$DModel",
        "--layers", "$Layers",
        "--nhead", "$NHead",
        "--ff-mult", "$FFMult",
        "--minibatch", "2048",
        "--grad-accum", "2",
        "--privileged-critic",
        "--live-val-distill", "0.5",
        "--ema-decay", "0.999",
        "--lr", "5e-5",
        "--clip-eps", "0.12",
        "--ent-coef", "0.008",
        "--kl-coef", "0.005",
        "--kl-refresh-every", "80",
        "--snapshot-interval", "4",
        "--league-pin-every", "25",
        "--league-max-recent", "32",
        "--league-max-pinned", "64",
        "--league-opps", "4",
        "--double-buffer",
        "--async-eval",
        "--eval-workers", "$EvalWorkers",
        "--shaping", "0.0",
        "--shaping-end-frac", "0.0",
        "--teacher-per-worker", "1",
        "--teacher-d1-per-worker", "1",
        "--peak-script-per-worker", "0",
        "--eval-interval", "20",
        "--save-milestone-every", "50",
        "--eval-episodes", "64",
        "--eval-teacher", "64",
        "--eval-sparring", "64",
        "--eval-sparring-bot", "teacher_d1",
        "--save-dir", $SaveDir
    )

    Run-Step "$RuleMode PPO Breakthrough ($Updates super-updates, Privileged Critic + EMA + SuperBatch)" $trainArgs
}

Push-Location $RlDir
try {
    $ts0 = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [V7 R5 PPO WALL-BREAKERS: Privileged Critic + SuperBatch/EMA + Plateau Recipe] ==="
    Write-Output "=== Host=$env:COMPUTERNAME | Branch=$Branch | SportsUpdates=$SportsUpdates | WildUpdates=$WildUpdates | Start=$ts0 ==="

    if ($Branch -in @("all", "sports")) {
        Run-PpoBranch `
            -RuleMode "sports" `
            -SourceCkpt $SportsSource `
            -BuildProfile (Join-Path $RlDir "checkpoints_v6_67p\sports\build_profile_sports.json") `
            -SparringRate $SportsSparringRate `
            -Updates $SportsUpdates `
            -SaveDir (Join-Path $RootDir "sports")
    }

    if ($Branch -in @("all", "wild")) {
        Run-PpoBranch `
            -RuleMode "wild" `
            -SourceCkpt $WildSource `
            -BuildProfile (Join-Path $RlDir "checkpoints_v6_67p\wild\build_profile_wild.json") `
            -SparringRate $WildSparringRate `
            -Updates $WildUpdates `
            -SaveDir (Join-Path $RootDir "wild")
    }

    $tsEnd = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [V7 R5 PPO BREAKTHROUGH COMPLETED ($Branch)] ($tsEnd) ==="
}
finally {
    Pop-Location
}
