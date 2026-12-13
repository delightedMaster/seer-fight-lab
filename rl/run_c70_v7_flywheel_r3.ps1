param(
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "all",
    [int]$R3Samples = 80000,
    [int]$R2ReplaySamples = 0,
    [int]$BlunderMixCap = 12000,
    [double]$RealTeamsRate = 0.30,
    [int]$BlunderReplaysPerSeed = 6,
    [string]$SearchPreset = "mcts_fast",
    [string]$BlunderSearchPreset = "mcts",
    [string]$SportsSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\sports_r2\flywheel_r2_sports_bc_6v6.pt",
    [string]$WildSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\wild_r2\flywheel_r2_wild_bc_6v6.pt",
    [string]$RealDataDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\real_data",
    [int]$Workers = 32,
    [int]$EnvsPerWorker = 4
)

$ErrorActionPreference = "Stop"
$RepoRoot = "D:\seer-fight-lab"
$RlDir = Join-Path $RepoRoot "rl"
$RootDir = Join-Path $RlDir "checkpoints_v7_flywheel"
New-Item -ItemType Directory -Force -Path $RootDir | Out-Null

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

function Run-R3Branch(
    [string]$RuleMode,
    [string]$ModeTag,
    [string]$SourceCkpt,
    [string]$R2NpzPath,
    [string]$BuildProfile,
    [double]$SparringRate,
    [string]$R3Dir
) {
    New-Item -ItemType Directory -Force -Path $R3Dir | Out-Null
    if (-not (Test-Path $SourceCkpt)) {
        throw "Missing R2 source checkpoint: $SourceCkpt"
    }

    $realTeamsJson = Join-Path $RealDataDir "real_teams_${RuleMode}.json"
    $blunderSeedsJson = Join-Path $RealDataDir "blunder_seeds_${RuleMode}.json"
    $blunderNpz = Join-Path $R3Dir "blunder_replay_${RuleMode}_${BlunderSearchPreset}.npz"
    $r3Npz = Join-Path $R3Dir "flywheel_r3_${RuleMode}_${SearchPreset}.npz"
    $r3Bc = Join-Path $R3Dir "flywheel_r3_${RuleMode}_bc_6v6.pt"
    $r3Bench = Join-Path $R3Dir "benchmark_5way_r3_${RuleMode}_vs_r2_128g.json"

    # Step 0 (Optional): Replay real-battle blunder turning points with high-budget non-omniscient MCTS
    if ((Test-Path $blunderSeedsJson) -and (-not (Test-Path $blunderNpz))) {
        Run-Step "$ModeTag / Step 0: Blunder Turning-Point Replay ($BlunderSearchPreset x $BlunderReplaysPerSeed/seed)" @(
            "-u", "replay_blunder_flywheel.py",
            "--seeds-file", $blunderSeedsJson,
            "--ckpt", $SourceCkpt,
            "--search-preset", $BlunderSearchPreset,
            "--opp-preset", "mcts_fast",
            "--replays-per-seed", "$BlunderReplaysPerSeed",
            "--workers", "$Workers",
            "--envs-per-worker", "$EnvsPerWorker",
            "--rule-mode", $RuleMode,
            "--build-mode", "resist_only",
            "--build-profile", $BuildProfile,
            "--pool-mode", "core_vs_sparring",
            "--nn-batch-size", "1024",
            "--out", $blunderNpz
        )
    } elseif (Test-Path $blunderNpz) {
        Write-Output "=== [$ModeTag Step 0] Skipped (exists: $blunderNpz) ==="
    } else {
        Write-Output "=== [$ModeTag Step 0] Skipped (no blunder seeds at $blunderSeedsJson) ==="
    }

    # Step 1: Collect 80,000 strict-live binary MCTS samples on 70-pet engine (+ 30% real-ladder opponent team pool)
    if (-not (Test-Path $r3Npz)) {
        $collectArgs = @(
            "-u", "collect_alpha_flywheel.py",
            "--ckpt", $SourceCkpt,
            "--search-preset", $SearchPreset,
            "--target-samples", "$R3Samples",
            "--save-every", "20000",
            "--workers", "$Workers",
            "--envs-per-worker", "$EnvsPerWorker",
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
            "--out", $r3Npz
        )
        if ((Test-Path $realTeamsJson) -and $RealTeamsRate -gt 0.0) {
            $collectArgs += @("--real-teams-file", $realTeamsJson, "--real-teams-rate", "$RealTeamsRate")
        }
        Run-Step "$ModeTag / Step 1: Collect $R3Samples Strict-Live R3 $SearchPreset Samples (70-pet + Real Ladder Pool)" $collectArgs
    } else {
        Write-Output "=== [$ModeTag Step 1] Skipped (exists: $r3Npz) ==="
    }

    # Step 2: Sliding-window sharpened warm-start distillation (R3 + R2@25k + Blunder@12k -> 70-pet R3 Pure NN)
    if (-not (Test-Path $r3Bc)) {
        $dataArgs = @($r3Npz)
        if ($R2ReplaySamples -gt 0 -and $R2NpzPath -and (Test-Path $R2NpzPath)) {
            $dataArgs += "${R2NpzPath}@${R2ReplaySamples}"
        }
        if ($BlunderMixCap -gt 0 -and (Test-Path $blunderNpz)) {
            $dataArgs += "${blunderNpz}@${BlunderMixCap}"
        }
        $bcArgs = @(
            "-u", "train_bc.py",
            "--data"
        ) + $dataArgs + @(
            "--init-ckpt", $SourceCkpt,
            "--out", $r3Bc,
            "--epochs", "24",
            "--warmup-epochs", "2",
            "--early-stop-patience", "6",
            "--batch-size", "512",
            "--lr", "1.5e-4",
            "--weight-decay", "1e-2",
            "--dropout", "0.10",
            "--save-dropout", "0.0",
            "--label-smoothing", "0.0",
            "--target-temp", "0.90",
            "--ent-bonus", "0.0",
            "--obs-noise", "0.015",
            "--vf-coef", "0.8",
            "--value-blend", "0.80",
            "--symmetric-value-only"
        )
        Run-Step "$ModeTag / Step 2: R3 Sharpened Sliding-Window Distillation (temp=0.85, Real-Ladder + Blunder Mix)" $bcArgs
    } else {
        Write-Output "=== [$ModeTag Step 2] Skipped (exists: $r3Bc) ==="
    }

    # Step 3: 128g True-Mirror Pure-NN 5-Way + Sparring Benchmark (R3 Pure NN vs R2 Anchor)
    if (-not (Test-Path $r3Bench)) {
        Run-Step "$ModeTag / Step 3: 128g Pure-NN 5-Way Benchmark ($ModeTag R3_BC vs R2 Anchor)" @(
            "-u", "benchmark_4way.py",
            "--ckpt", $r3Bc,
            "--bc-ckpt", $SourceCkpt,
            "--games-full", "128",
            "--games-sparring", "128",
            "--games-overlap", "0",
            "--workers", "$Workers",
            "--envs-per-worker", "$EnvsPerWorker",
            "--rule-mode", $RuleMode,
            "--build-mode", "resist_only",
            "--build-profile", $BuildProfile,
            "--obs-mode", "live",
            "--pool-mode", "core_vs_sparring",
            "--sparring-max", "2",
            "--out", $r3Bench
        )
    } else {
        Write-Output "=== [$ModeTag Step 3] Skipped (exists: $r3Bench) ==="
    }
}

Push-Location $RlDir
try {
    $ts0 = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [V7 Pure Alpha Flywheel R3 (No PPO): 70-Pet Binary MCTS + Real-Ladder Teams + Blunder Replay] ==="
    Write-Output "=== Host=$env:COMPUTERNAME | Branch=$Branch | Preset=$SearchPreset | RealTeamsRate=$RealTeamsRate | Start=$ts0 ==="

    if ($Branch -in @("all", "sports")) {
        Run-R3Branch `
            -RuleMode "sports" `
            -ModeTag "Sports" `
            -SourceCkpt $SportsSource `
            -R2NpzPath (Join-Path $RootDir "sports_r2\flywheel_r2_sports_mcts_fast.npz") `
            -BuildProfile (Join-Path $RlDir "checkpoints_v6_67p\sports\build_profile_sports.json") `
            -SparringRate 0.50 `
            -R3Dir (Join-Path $RootDir "sports_r3")
    }

    if ($Branch -in @("all", "wild")) {
        Run-R3Branch `
            -RuleMode "wild" `
            -ModeTag "Wild" `
            -SourceCkpt $WildSource `
            -R2NpzPath (Join-Path $RootDir "wild_r2\flywheel_r2_wild_mcts_fast.npz") `
            -BuildProfile (Join-Path $RlDir "checkpoints_v6_67p\wild\build_profile_wild.json") `
            -SparringRate 0.55 `
            -R3Dir (Join-Path $RootDir "wild_r3")
    }

    $tsEnd = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [ALL V7 PURE FLYWHEEL R3 STEPS COMPLETED ($Branch)] ($tsEnd) ==="
}
finally {
    Pop-Location
}
