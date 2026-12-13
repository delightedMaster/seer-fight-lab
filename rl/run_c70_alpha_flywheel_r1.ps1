param(
    [string]$PythonExe = "D:\conda_envs\academic\python.exe",
    [ValidateSet("sports", "wild")]
    [string]$RuleMode = "sports",
    [string]$SourceCkpt = "",
    [string]$BuildProfile = "",
    [string]$SaveDir = "",
    [string]$SearchPreset = "mcts_fast",
    [int]$TargetSamples = 50000,
    [double]$SparringRate = -1.0,
    [int]$Workers = 32,
    [int]$EnvsPerWorker = 4
)

$ErrorActionPreference = "Stop"
$RepoRoot = "D:\seer-fight-lab"
$RlDir = Join-Path $RepoRoot "rl"

if (-not $SourceCkpt) {
    if ($RuleMode -eq "wild") {
        $SourceCkpt = "D:\seer-fight-lab\rl\checkpoints_v6_67p\wild\champion_6v6.pt"
    } else {
        $SourceCkpt = "D:\seer-fight-lab\rl\checkpoints_v65_breakthrough\sports\champion_6v6.pt"
    }
}
if (-not $BuildProfile) {
    if ($RuleMode -eq "wild") {
        $BuildProfile = "D:\seer-fight-lab\rl\checkpoints_v6_67p\wild\build_profile_wild.json"
    } else {
        $BuildProfile = "D:\seer-fight-lab\rl\checkpoints_v6_67p\sports\build_profile_sports.json"
    }
}
if (-not $SaveDir) {
    if ($RuleMode -eq "wild") {
        $SaveDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\wild_r1"
    } else {
        $SaveDir = "D:\seer-fight-lab\rl\checkpoints_v7_flywheel\r1"
    }
}
if ($SparringRate -lt 0.0) {
    $SparringRate = if ($RuleMode -eq "wild") { 0.55 } else { 0.50 }
}

New-Item -ItemType Directory -Force -Path $SaveDir | Out-Null

function Run-Step([string]$Title, [string[]]$PyArgs) {
    $ts = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [$Title] ($ts) ==="
    & $PythonExe @PyArgs 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -ne 0) {
        throw "Step failed ($Title) with exit code $LASTEXITCODE"
    }
}

Push-Location $RlDir
try {
    $ts0 = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    $ModeTag = if ($RuleMode -eq "wild") { "Wild" } else { "Sports" }
    Write-Output "================================================================================"
    Write-Output "=== [Alpha Flywheel R1 ($ModeTag): Strict-Live Non-Omniscient MCTS -> Pure NN] ==="
    Write-Output "=== Host=$env:COMPUTERNAME | Python=$PythonExe | Rule=$RuleMode | Preset=$SearchPreset | Target=$TargetSamples | SparRate=$SparringRate ==="
    Write-Output "=== Source=$SourceCkpt | Profile=$BuildProfile | SaveDir=$SaveDir | Start=$ts0 ==="

    $DataNpz = Join-Path $SaveDir "flywheel_r1_${RuleMode}_${SearchPreset}.npz"
    $BcOut = Join-Path $SaveDir "flywheel_r1_${RuleMode}_bc_6v6.pt"
    $BenchJson = Join-Path $SaveDir "benchmark_5way_r1_${RuleMode}_vs_anchor_128g.json"

    # Step 1: Collect strict-live non-omniscient MCTS self-play + anti-forgetting dataset
    Run-Step "Step 1: Collect $TargetSamples Strict-Live $ModeTag $SearchPreset Samples" @(
        "-u", "collect_alpha_flywheel.py",
        "--ckpt", $SourceCkpt,
        "--search-preset", $SearchPreset,
        "--target-samples", "$TargetSamples",
        "--save-every", "10000",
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
        "--out", $DataNpz
    )

    # Step 2: Warm-start BC distillation from anchor -> Pure NN R1
    Run-Step "Step 2: Warm-Start Distillation ($ModeTag Anchor -> V7 Flywheel R1 Pure NN)" @(
        "-u", "train_bc.py",
        "--data", $DataNpz,
        "--init-ckpt", $SourceCkpt,
        "--out", $BcOut,
        "--epochs", "24",
        "--warmup-epochs", "2",
        "--early-stop-patience", "6",
        "--batch-size", "512",
        "--lr", "1.5e-4",
        "--weight-decay", "1e-2",
        "--dropout", "0.10",
        "--save-dropout", "0.0",
        "--label-smoothing", "0.02",
        "--target-temp", "1.05",
        "--ent-bonus", "0.01",
        "--obs-noise", "0.015",
        "--vf-coef", "0.5",
        "--value-blend", "0.60"
    )

    # Step 3: 128g True-Mirror Pure-NN Evaluation (R1 Pure NN vs Anchor Pure NN + Teacher/Heur/Peak + Sparring)
    Run-Step "Step 3: 128g Pure-NN 5-Way Benchmark (V7 $ModeTag R1 vs Anchor)" @(
        "-u", "benchmark_4way.py",
        "--ckpt", $BcOut,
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
        "--out", $BenchJson
    )

    $tsEnd = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    Write-Output "================================================================================"
    Write-Output "=== [Alpha Flywheel R1 ($ModeTag) COMPLETE] ($tsEnd) ==="
    Write-Output "=== R1 Pure NN: $BcOut ==="
    Write-Output "=== Benchmark : $BenchJson ==="
}
finally {
    Pop-Location
}
