param(
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [ValidateSet("all", "sports", "wild")]
    [string]$Branch = "all",
    [int]$R5Samples = 100000,
    [int]$R4ReplaySamples = 20000,
    [int]$BlunderMixCap = 12000,
    [double]$RealTeamsRate = 0.30,
    [int]$BlunderReplaysPerSeed = 6,
    [string]$SearchPreset = "mcts_fast",
    [string]$BlunderSearchPreset = "mcts",
    [string]$SportsSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\sports_r4\flywheel_r4_sports_bc_6v6.pt",
    [string]$WildSource = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\wild_r4\flywheel_r4_wild_bc_6v6.pt",
    [string]$RealDataDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\real_data_r5",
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

function Run-R5Branch(
    [string]$RuleMode,
    [string]$ModeTag,
    [string]$SourceCkpt,
    [string]$BuildProfile,
    [double]$SparringRate,
    [string]$R5Dir
) {
    New-Item -ItemType Directory -Force -Path $R5Dir | Out-Null
    if (-not (Test-Path $SourceCkpt)) {
        throw "Missing R4 source checkpoint: $SourceCkpt"
    }

    $R4ReplayNpz = Join-Path $RootDir "${RuleMode}_r4\flywheel_r4_${RuleMode}_mcts_fast.npz"
    $realTeamsJson = Join-Path $RealDataDir "real_teams_${RuleMode}.json"
    $blunderSeedsJson = Join-Path $RealDataDir "blunder_seeds_${RuleMode}.json"
    $blunderNpz = Join-Path $R5Dir "blunder_replay_${RuleMode}_${BlunderSearchPreset}.npz"
    $r5Npz = Join-Path $R5Dir "flywheel_r5_${RuleMode}_${SearchPreset}.npz"
    $r5Bc = Join-Path $R5Dir "flywheel_r5_${RuleMode}_bc_6v6.pt"
    $r5Bench = Join-Path $R5Dir "benchmark_5way_r5_${RuleMode}_vs_r4_128g.json"

    # Step 0: Replay refreshed pure-human S-grade blunder turning points with upgraded strict-live MCTS
    # (new kernel mcts = 288 sims / 3 worlds / depth 6 + forced-switch resolution + action dedup)
    if ((Test-Path $blunderSeedsJson) -and (-not (Test-Path $blunderNpz))) {
        Run-Step "$ModeTag / Step 0: R5 Fresh 75-Pet Blunder Turning-Point Replay ($BlunderSearchPreset x $BlunderReplaysPerSeed/seed)" @(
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

    # Step 1: Collect 100,000 fresh 75-pet strict-live binary MCTS samples on upgraded 4fc1130 kernel/search
    if (-not (Test-Path $r5Npz)) {
        $collectArgs = @(
            "-u", "collect_alpha_flywheel.py",
            "--ckpt", $SourceCkpt,
            "--search-preset", $SearchPreset,
            "--target-samples", "$R5Samples",
            "--save-every", "25000",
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
            "--out", $r5Npz
        )
        if ((Test-Path $realTeamsJson) -and $RealTeamsRate -gt 0.0) {
            $collectArgs += @("--real-teams-file", $realTeamsJson, "--real-teams-rate", "$RealTeamsRate")
        }
        Run-Step "$ModeTag / Step 1: Collect $R5Samples Strict-Live R5 $SearchPreset Samples (75-pet 42/163 + Fresh Real Pool)" $collectArgs
    } else {
        Write-Output "=== [$ModeTag Step 1] Skipped (exists: $r5Npz) ==="
    }

    # Step 2: Sliding-window distillation from R4_cal anchor: R4@20k replay + R5 + Blunder@12k, lower LR=1e-4
    if (-not (Test-Path $r5Bc)) {
        $dataArgs = @()
        if ($R4ReplaySamples -gt 0 -and (Test-Path $R4ReplayNpz)) {
            $dataArgs += "${R4ReplayNpz}@${R4ReplaySamples}"
        }
        $dataArgs += $r5Npz
        if ($BlunderMixCap -gt 0 -and (Test-Path $blunderNpz)) {
            $dataArgs += "${blunderNpz}@${BlunderMixCap}"
        }
        $bcArgs = @(
            "-u", "train_bc.py",
            "--data"
        ) + $dataArgs + @(
            "--init-ckpt", $SourceCkpt,
            "--out", $r5Bc,
            "--epochs", "24",
            "--warmup-epochs", "2",
            "--early-stop-patience", "6",
            "--batch-size", "512",
            "--lr", "1.0e-4",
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
        Run-Step "$ModeTag / Step 2: R5 Sliding-Window Distillation (100k + R4@20k + Blunder@12k, temp=0.90, lr=1e-4)" $bcArgs
    } else {
        Write-Output "=== [$ModeTag Step 2] Skipped (exists: $r5Bc) ==="
    }

    # Step 3: 128g True-Mirror Pure-NN 5-Way + Sparring Benchmark (R5 75-pet vs R4 Anchor)
    if (-not (Test-Path $r5Bench)) {
        Run-Step "$ModeTag / Step 3: 128g Pure-NN 5-Way Benchmark ($ModeTag R5_BC vs R4 Anchor)" @(
            "-u", "benchmark_4way.py",
            "--ckpt", $r5Bc,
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
            "--out", $r5Bench
        )
    } else {
        Write-Output "=== [$ModeTag Step 3] Skipped (exists: $r5Bench) ==="
    }

    $tsDone = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [BRANCH READY FOR PULL: $ModeTag R5] ckpt=$r5Bc ($tsDone) ==="
}

Push-Location $RlDir
try {
    $ts0 = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [V7 Pure Alpha Flywheel R5 (No PPO): New Kernel/Search + Fresh 220-Capture Real Pool + Sliding Window] ==="
    Write-Output "=== Host=$env:COMPUTERNAME | Branch=$Branch | Preset=$SearchPreset | Samples=$R5Samples | RealTeamsRate=$RealTeamsRate | Start=$ts0 ==="

    if ($Branch -in @("all", "sports")) {
        Run-R5Branch `
            -RuleMode "sports" `
            -ModeTag "Sports" `
            -SourceCkpt $SportsSource `
            -BuildProfile (Join-Path $RlDir "checkpoints_v6_67p\sports\build_profile_sports.json") `
            -SparringRate 0.50 `
            -R5Dir (Join-Path $RootDir "sports_r5")
    }

    if ($Branch -in @("all", "wild")) {
        Run-R5Branch `
            -RuleMode "wild" `
            -ModeTag "Wild" `
            -SourceCkpt $WildSource `
            -BuildProfile (Join-Path $RlDir "checkpoints_v6_67p\wild\build_profile_wild.json") `
            -SparringRate 0.55 `
            -R5Dir (Join-Path $RootDir "wild_r5")
    }

    $tsEnd = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [ALL V7 PURE FLYWHEEL R5 STEPS COMPLETED ($Branch)] ($tsEnd) ==="
}
finally {
    Pop-Location
}
