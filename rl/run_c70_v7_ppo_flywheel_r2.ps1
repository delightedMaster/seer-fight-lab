param(
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "all",
    [int]$PpoUpdates = 100,
    [int]$R2Samples = 60000,
    [string]$SearchPreset = "mcts_fast",
    [int]$TrainWorkers = 32,
    [int]$EvalWorkers = 16
)

$ErrorActionPreference = "Stop"
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"
$RepoRoot = "D:\seer-fight-lab"
$RlDir = Join-Path $RepoRoot "rl"
$RootDir = Join-Path $RlDir "checkpoints_v7_flywheel"
New-Item -ItemType Directory -Force -Path $RootDir | Out-Null

function Run-Step([string]$Title, [string[]]$PyArgs) {
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [$Title] ($ts) ==="
    # Windows PowerShell 5.1 treats native stderr lines (e.g. PyTorch TracerWarning)
    # as terminating NativeCommandError when ErrorActionPreference='Stop' and 2>&1 is used.
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $PythonExe @PyArgs 2>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) {
                $_.ToString()
            } else {
                "$_"
            }
        }
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $prevEap
    }
    if ($exitCode -ne 0) {
        throw "Step failed ($Title) with exit code $exitCode"
    }
}

function Run-Branch(
    [string]$RuleMode,
    [string]$ModeTag,
    [string]$R1Anchor,
    [string]$BuildProfile,
    [double]$SparringRate,
    [string]$PpoDir,
    [string]$R2Dir
) {
    New-Item -ItemType Directory -Force -Path $PpoDir | Out-Null
    New-Item -ItemType Directory -Force -Path $R2Dir | Out-Null

    if (-not (Test-Path $R1Anchor)) {
        throw "Missing R1 anchor checkpoint: $R1Anchor"
    }

    # Step 1: 100 super-updates V6.5 Privileged-Critic + Live Value Distill + EMA(0.999) PPO
    $ppoFinal = Join-Path $PpoDir ("upd{0:D4}_6v6.pt" -f $PpoUpdates)
    if (-not (Test-Path $ppoFinal)) {
        $latestCkpt = Join-Path $PpoDir "latest_6v6.pt"
        $resumeArgs = if (Test-Path $latestCkpt) {
            Write-Output "=== [$ModeTag PPO] Auto-resuming from $latestCkpt ==="
            @("--resume", $latestCkpt)
        } else {
            @("--resume", $R1Anchor, "--reset-update")
        }
        $ppoArgs = @(
            "-u", "train.py",
            "--obs-mode", "live",
            "--rule-mode", $RuleMode,
            "--build-mode", "resist_only",
            "--build-profile", $BuildProfile,
            "--pool-mode", "core_vs_sparring",
            "--sparring-rate", "$SparringRate",
            "--sparring-max", "2",
            "--team-size", "6"
        ) + $resumeArgs + @(
            "--workers", "$TrainWorkers",
            "--envs-per-worker", "16",
            "--rollout-steps", "128",
            "--updates", "$PpoUpdates",
            "--d-model", "256",
            "--layers", "4",
            "--nhead", "8",
            "--ff-mult", "4",
            "--minibatch", "2048",
            "--grad-accum", "2",
            "--privileged-critic",
            "--live-val-distill", "0.5",
            "--ema-decay", "0.999",
            "--lr", "8e-5",
            "--clip-eps", "0.15",
            "--ent-coef", "0.005",
            "--kl-coef", "0.003",
            "--kl-refresh-every", "50",
            "--snapshot-interval", "4",
            "--league-pin-every", "20",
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
            "--save-milestone-every", "25",
            "--eval-episodes", "64",
            "--eval-teacher", "64",
            "--eval-sparring", "64",
            "--eval-sparring-bot", "teacher_d1",
            "--save-dir", $PpoDir
        )
        Run-Step "$ModeTag / Step 1: V6.5 Privileged-Critic PPO ($PpoUpdates super-updates from R1)" $ppoArgs
    } else {
        Write-Output "=== [$ModeTag Step 1] Skipped (exists: $ppoFinal) ==="
    }

    # Step 2: 128g Cross-Milestone Bradley-Terry Elo Round-Robin -> champion_6v6.pt
    $ppoEloJson = Join-Path $PpoDir "elo_round_robin_128g.json"
    $ppoChamp = Join-Path $PpoDir "champion_6v6.pt"
    if (-not (Test-Path $ppoEloJson)) {
        Run-Step "$ModeTag / Step 2: 128g Bradley-Terry Elo Round-Robin -> PPO Champion" @(
            "-u", "eval_elo.py",
            "--dir", $PpoDir,
            "--anchor-ckpt", $R1Anchor,
            "--include-teacher",
            "--obs-mode", "live",
            "--rule-mode", $RuleMode,
            "--build-mode", "resist_only",
            "--build-profile", $BuildProfile,
            "--pool-mode", "core_vs_sparring",
            "--games", "128",
            "--workers", "32",
            "--envs-per-worker", "4",
            "--promote-champion",
            "--out", $ppoEloJson
        )
    } else {
        Write-Output "=== [$ModeTag Step 2] Skipped (exists: $ppoEloJson) ==="
    }

    # Step 3: R2 Non-Omniscient Binary MCTS Flywheel Data Collection (60,000 samples)
    $r2Npz = Join-Path $R2Dir "flywheel_r2_${RuleMode}_${SearchPreset}.npz"
    if (-not (Test-Path $r2Npz)) {
        Run-Step "$ModeTag / Step 3: Collect $R2Samples Strict-Live R2 $SearchPreset Samples" @(
            "-u", "collect_alpha_flywheel.py",
            "--ckpt", $ppoChamp,
            "--search-preset", $SearchPreset,
            "--target-samples", "$R2Samples",
            "--save-every", "15000",
            "--workers", "32",
            "--envs-per-worker", "4",
            "--team-size", "6",
            "--rule-mode", $RuleMode,
            "--build-mode", "resist_only",
            "--build-profile", $BuildProfile,
            "--pool-mode", "core_vs_sparring",
            "--sparring-rate", "$SparringRate",
            "--sparring-max", "2",
            "--selfplay-frac", "0.70",
            "--pure-frac", "0.20",
            "--explore-turns", "6",
            "--explore-temp", "1.0",
            "--sample-prob", "0.10",
            "--nn-batch-size", "1024",
            "--out", $r2Npz
        )
    } else {
        Write-Output "=== [$ModeTag Step 3] Skipped (exists: $r2Npz) ==="
    }

    # Step 4: R2 Warm-Start Distillation (PPO Champion -> R2 Pure NN)
    $r2Bc = Join-Path $R2Dir "flywheel_r2_${RuleMode}_bc_6v6.pt"
    if (-not (Test-Path $r2Bc)) {
        Run-Step "$ModeTag / Step 4: R2 Warm-Start Distillation ($ModeTag PPO Champ -> R2 Pure NN)" @(
            "-u", "train_bc.py",
            "--data", $r2Npz,
            "--init-ckpt", $ppoChamp,
            "--out", $r2Bc,
            "--epochs", "24",
            "--warmup-epochs", "2",
            "--early-stop-patience", "6",
            "--batch-size", "512",
            "--lr", "1.0e-4",
            "--weight-decay", "1e-2",
            "--dropout", "0.10",
            "--save-dropout", "0.0",
            "--label-smoothing", "0.015",
            "--target-temp", "1.02",
            "--ent-bonus", "0.005",
            "--obs-noise", "0.015",
            "--vf-coef", "0.5",
            "--value-blend", "0.60"
        )
    } else {
        Write-Output "=== [$ModeTag Step 4] Skipped (exists: $r2Bc) ==="
    }

    # Step 5: 128g True-Mirror 5-Way + Sparring Benchmark (R2 Pure NN vs R1+PPO Champion)
    $r2Bench = Join-Path $R2Dir "benchmark_5way_r2_${RuleMode}_vs_ppo_128g.json"
    if (-not (Test-Path $r2Bench)) {
        Run-Step "$ModeTag / Step 5: 128g Pure-NN 5-Way Benchmark ($ModeTag R2_BC vs R1+PPO Champ)" @(
            "-u", "benchmark_4way.py",
            "--ckpt", $r2Bc,
            "--bc-ckpt", $ppoChamp,
            "--games-full", "128",
            "--games-sparring", "128",
            "--games-overlap", "0",
            "--workers", "32",
            "--envs-per-worker", "4",
            "--rule-mode", $RuleMode,
            "--build-mode", "resist_only",
            "--build-profile", $BuildProfile,
            "--obs-mode", "live",
            "--pool-mode", "core_vs_sparring",
            "--sparring-max", "2",
            "--out", $r2Bench
        )
    } else {
        Write-Output "=== [$ModeTag Step 5] Skipped (exists: $r2Bench) ==="
    }
}

Push-Location $RlDir
try {
    $ts0 = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [V7 Overnight Closed Loop: Privileged-Critic PPO ($PpoUpdates upd) -> Binary MCTS Flywheel R2 ($R2Samples)] ==="
    Write-Output "=== Host=$env:COMPUTERNAME | Branch=$Branch | Preset=$SearchPreset | Start=$ts0 ==="

    if ($Branch -in @("all", "sports")) {
        Run-Branch `
            -RuleMode "sports" `
            -ModeTag "Sports" `
            -R1Anchor (Join-Path $RootDir "r1\flywheel_r1_bc_6v6.pt") `
            -BuildProfile (Join-Path $RlDir "checkpoints_v6_67p\sports\build_profile_sports.json") `
            -SparringRate 0.50 `
            -PpoDir (Join-Path $RootDir "sports_r1_ppo") `
            -R2Dir (Join-Path $RootDir "sports_r2")
    }

    if ($Branch -in @("all", "wild")) {
        Run-Branch `
            -RuleMode "wild" `
            -ModeTag "Wild" `
            -R1Anchor (Join-Path $RootDir "wild_r1\flywheel_r1_wild_bc_6v6.pt") `
            -BuildProfile (Join-Path $RlDir "checkpoints_v6_67p\wild\build_profile_wild.json") `
            -SparringRate 0.55 `
            -PpoDir (Join-Path $RootDir "wild_r1_ppo") `
            -R2Dir (Join-Path $RootDir "wild_r2")
    }

    $tsEnd = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [ALL V7 PPO + FLYWHEEL R2 STEPS COMPLETED ($Branch)] ($tsEnd) ==="
}
finally {
    Pop-Location
}
