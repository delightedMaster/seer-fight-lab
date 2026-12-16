param(
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "all",
    [int]$R4Samples = 80000,
    [int]$BlunderMixCap = 12000,
    [double]$RealTeamsRate = 0.30,
    [int]$BlunderReplaysPerSeed = 6,
    [string]$SearchPreset = "mcts_fast",
    [string]$BlunderSearchPreset = "mcts",
    [string]$SportsSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\sports_r3\flywheel_r3_1_sports_cal_6v6.pt",
    [string]$WildSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\wild_r3\flywheel_r3_1_wild_cal_6v6.pt",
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

function Run-R4Branch(
    [string]$RuleMode,
    [string]$ModeTag,
    [string]$SourceCkpt,
    [string]$BuildProfile,
    [double]$SparringRate,
    [string]$R4Dir
) {
    New-Item -ItemType Directory -Force -Path $R4Dir | Out-Null
    if (-not (Test-Path $SourceCkpt)) {
        throw "Missing R3.1 source checkpoint: $SourceCkpt"
    }

    $realTeamsJson = Join-Path $RealDataDir "real_teams_${RuleMode}.json"
    $blunderSeedsJson = Join-Path $RealDataDir "blunder_seeds_${RuleMode}.json"
    $blunderNpz = Join-Path $R4Dir "blunder_replay_${RuleMode}_${BlunderSearchPreset}.npz"
    $r4Npz = Join-Path $R4Dir "flywheel_r4_${RuleMode}_${SearchPreset}.npz"
    $r4Bc = Join-Path $R4Dir "flywheel_r4_${RuleMode}_bc_6v6.pt"
    $r4Bench = Join-Path $R4Dir "benchmark_5way_r4_${RuleMode}_vs_r3_1_128g.json"

    # Step 0: Replay curated pure-human S-grade blunder turning points with high-budget strict-live MCTS (policy-only, value_weight=0)
    if ((Test-Path $blunderSeedsJson) -and (-not (Test-Path $blunderNpz))) {
        Run-Step "$ModeTag / Step 0: 75-Pet Blunder Turning-Point Replay ($BlunderSearchPreset x $BlunderReplaysPerSeed/seed)" @(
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

    # Step 1: Collect 80,000 fresh native 75-pet (42/163) strict-live binary MCTS samples (+ 30% pure-human ladder teams)
    if (-not (Test-Path $r4Npz)) {
        $collectArgs = @(
            "-u", "collect_alpha_flywheel.py",
            "--ckpt", $SourceCkpt,
            "--search-preset", $SearchPreset,
            "--target-samples", "$R4Samples",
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
            "--out", $r4Npz
        )
        if ((Test-Path $realTeamsJson) -and $RealTeamsRate -gt 0.0) {
            $collectArgs += @("--real-teams-file", $realTeamsJson, "--real-teams-rate", "$RealTeamsRate")
        }
        Run-Step "$ModeTag / Step 1: Collect $R4Samples Strict-Live R4 $SearchPreset Samples (75-pet 42/163 + Pure-Human Pool)" $collectArgs
    } else {
        Write-Output "=== [$ModeTag Step 1] Skipped (exists: $r4Npz) ==="
    }

    # Step 2: Native 75-pet warm-start distillation from R3.1_cal with zero-sum antisymmetric value calibration
    if (-not (Test-Path $r4Bc)) {
        $dataArgs = @($r4Npz)
        if ($BlunderMixCap -gt 0 -and (Test-Path $blunderNpz)) {
            $dataArgs += "${blunderNpz}@${BlunderMixCap}"
        }
        $bcArgs = @(
            "-u", "train_bc.py",
            "--data"
        ) + $dataArgs + @(
            "--init-ckpt", $SourceCkpt,
            "--out", $r4Bc,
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
        Run-Step "$ModeTag / Step 2: R4 Zero-Sum Warm-Start Distillation (75-pet 42/163, temp=0.90, Blunder Mix)" $bcArgs
    } else {
        Write-Output "=== [$ModeTag Step 2] Skipped (exists: $r4Bc) ==="
    }

    # Step 3: 128g True-Mirror Pure-NN 5-Way + Sparring Benchmark (R4 75-pet vs R3.1_cal Anchor)
    if (-not (Test-Path $r4Bench)) {
        Run-Step "$ModeTag / Step 3: 128g Pure-NN 5-Way Benchmark ($ModeTag R4_BC vs R3.1_cal Anchor)" @(
            "-u", "benchmark_4way.py",
            "--ckpt", $r4Bc,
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
            "--out", $r4Bench
        )
    } else {
        Write-Output "=== [$ModeTag Step 3] Skipped (exists: $r4Bench) ==="
    }

    $tsDone = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [BRANCH READY FOR PULL: $ModeTag R4] ckpt=$r4Bc ($tsDone) ==="
}

Push-Location $RlDir
try {
    $ts0 = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [V7 Pure Alpha Flywheel R4 (No PPO): 75-Pet 42/163 Binary MCTS + Script-Free Real Pool + Zero-Sum Value] ==="
    Write-Output "=== Host=$env:COMPUTERNAME | Branch=$Branch | Preset=$SearchPreset | Samples=$R4Samples | RealTeamsRate=$RealTeamsRate | Start=$ts0 ==="

    if ($Branch -in @("all", "sports")) {
        Run-R4Branch `
            -RuleMode "sports" `
            -ModeTag "Sports" `
            -SourceCkpt $SportsSource `
            -BuildProfile (Join-Path $RlDir "checkpoints_v6_67p\sports\build_profile_sports.json") `
            -SparringRate 0.50 `
            -R4Dir (Join-Path $RootDir "sports_r4")
    }

    if ($Branch -in @("all", "wild")) {
        Run-R4Branch `
            -RuleMode "wild" `
            -ModeTag "Wild" `
            -SourceCkpt $WildSource `
            -BuildProfile (Join-Path $RlDir "checkpoints_v6_67p\wild\build_profile_wild.json") `
            -SparringRate 0.55 `
            -R4Dir (Join-Path $RootDir "wild_r4")
    }

    $tsEnd = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [ALL V7 PURE FLYWHEEL R4 STEPS COMPLETED ($Branch)] ($tsEnd) ==="
}
finally {
    Pop-Location
}
