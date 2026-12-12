<#
.SYNOPSIS
  V6.5 Route B — PPO Wall-Breakers Continuation Pipeline for C70 (Pure NN Strength Test, No Tree Search):
    Starts directly from V6 True Champions (Sports upd0400 / Wild upd0350) and applies:
      1. Privileged Critic (oracle full obs for GAE + 50% soft distillation into live value_head)
      2. Plateau Super-Batch (rollout=128 -> 65,536 env-steps/upd + minibatch=2048 x grad_accum=2 = 4096)
      3. Plateau Recipe (LR 5e-5 -> 1e-5, clip=0.12, ent=0.008, light KL=0.005, pure terminal reward shp=0.0)
      4. Lower Static Bots (18.75% vs V6's 37.5%; 81.25% SP+PFSP) + boosted sparring_rate (0.50 / 0.55)
      5. Step-level EMA (decay=0.999) saving both raw & EMA milestones
      6. Cross-Milestone 128g Mirrored Bradley-Terry Elo Round-Robin vs V6 Anchor (1500 Elo) & Teacher
#>
param(
  [ValidateSet("all", "sports", "wild")]
  [string]$Branch = "all",
  [int]$SportsUpdates = 200,
  [int]$WildUpdates = 200,
  [string]$V6Root = "checkpoints_v6_67p",
  [string]$SaveRoot = "checkpoints_v65_breakthrough",
  [int]$TrainWorkers = 32,
  [int]$EvalWorkers = 4,
  [int]$DModel = 256,
  [int]$Layers = 4,
  [int]$NHead = 8,
  [int]$FFMult = 4,
  [double]$SportsSparringRate = 0.50,
  [double]$WildSparringRate = 0.55,
  [int]$SparringMax = 2
)

$ErrorActionPreference = "Continue"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $rlDir
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"

if ($env:SEER_PYTHON -and (Test-Path $env:SEER_PYTHON)) {
  $py = $env:SEER_PYTHON
} elseif (Test-Path "D:\conda_envs\academic\python.exe") {
  $py = "D:\conda_envs\academic\python.exe"
} elseif (Test-Path (Join-Path $rlDir ".venv\Scripts\python.exe")) {
  $py = Join-Path $rlDir ".venv\Scripts\python.exe"
} else {
  $py = (Get-Command python).Source
}

$v6Dir     = if ([System.IO.Path]::IsPathRooted($V6Root)) { $V6Root } else { Join-Path $rlDir $V6Root }
$rootDir   = if ([System.IO.Path]::IsPathRooted($SaveRoot)) { $SaveRoot } else { Join-Path $rlDir $SaveRoot }
$sportsDir = Join-Path $rootDir "sports"
$wildDir   = Join-Path $rootDir "wild"
New-Item -ItemType Directory -Force -Path $rootDir, $sportsDir, $wildDir | Out-Null

$log = Join-Path $rootDir "v65_pipeline.log"

function Log-Line([string]$msg) {
  [System.IO.File]::AppendAllText($log, "$msg`r`n", [System.Text.Encoding]::UTF8)
}

function Run-Step([string]$title, [string]$cmdLine) {
  Log-Line "=== $title ($(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')) ==="
  & cmd.exe /c "$cmdLine >> `"$log`" 2>&1"
  $rc = $LASTEXITCODE
  if ($rc -ne 0) {
    Log-Line "!!! FAILED [$title] exit_code=$rc at $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') !!!"
    exit $rc
  }
}

$bcSharedPt    = Join-Path $v6Dir "shared\bc_v6_shared_400k.pt"
$v6SportsChamp = Join-Path $v6Dir "sports\champion_6v6.pt"
$v6WildChamp   = Join-Path $v6Dir "wild\champion_6v6.pt"
$sportsProfile = Join-Path $v6Dir "sports\build_profile_sports.json"
$wildProfile   = Join-Path $v6Dir "wild\build_profile_wild.json"

Log-Line "================================================================================"
Log-Line "=== [V6.5 Route B: Privileged Critic + Live Val Distill + EMA(0.999) + SuperBatch] ==="
Log-Line "=== Host=$env:COMPUTERNAME | Python=$py | Branch=$Branch | SaveRoot=$rootDir ==="
Log-Line "=== V6 Anchors: Sports=$v6SportsChamp | Wild=$v6WildChamp ==="
Log-Line "=== Start Time: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="

# ==============================================================================
# BRANCH A: V6.5-SPORTS (200 super-updates x 65,536 steps = 13.1M steps)
# ==============================================================================
if ($Branch -in @("all", "sports")) {
  $spFinal = Join-Path $sportsDir ("upd{0:D4}_6v6.pt" -f $SportsUpdates)
  if (-not (Test-Path $spFinal)) {
    if (Test-Path (Join-Path $sportsDir "latest_6v6.pt")) {
      $spResume = "--resume `"$(Join-Path $sportsDir 'latest_6v6.pt')`""
      Log-Line "=== [Sports] Auto-resuming V6.5-Sports from $sportsDir\latest_6v6.pt ==="
    } else {
      $spResume = "--resume `"$v6SportsChamp`" --reset-update"
    }
    Run-Step "Branch A / Step 1: V6.5-Sports PPO Breakthrough ($SportsUpdates super-updates, Privileged Critic + EMA)" `
      "`"$py`" -u train.py --obs-mode live --rule-mode sports --build-mode resist_only --build-profile `"$sportsProfile`" --pool-mode core_vs_sparring --sparring-rate $SportsSparringRate --sparring-max $SparringMax --team-size 6 $spResume --workers $TrainWorkers --envs-per-worker 16 --rollout-steps 128 --updates $SportsUpdates --d-model $DModel --layers $Layers --nhead $NHead --ff-mult $FFMult --minibatch 2048 --grad-accum 2 --privileged-critic --live-val-distill 0.5 --ema-decay 0.999 --lr 5e-5 --clip-eps 0.12 --ent-coef 0.008 --kl-coef 0.005 --kl-refresh-every 80 --snapshot-interval 4 --league-pin-every 25 --league-max-recent 32 --league-max-pinned 64 --league-opps 4 --double-buffer --async-eval --eval-workers $EvalWorkers --shaping 0.0 --shaping-end-frac 0.0 --teacher-per-worker 1 --teacher-d1-per-worker 1 --peak-script-per-worker 0 --eval-interval 20 --save-milestone-every 50 --eval-episodes 64 --eval-teacher 64 --eval-sparring 64 --eval-sparring-bot teacher_d1 --save-dir `"$sportsDir`""
  } else {
    Log-Line "=== [Sports Step 1] Skipped (already exists: $spFinal) ==="
  }

  $spSweep = Join-Path $sportsDir "milestone_sweep_128g.json"
  if (-not (Test-Path $spSweep)) {
    Run-Step "Branch A / Step 2: V6.5-Sports 128g Static-Bot + Sparring Sweep" `
      "`"$py`" -u eval_milestones.py --dir `"$sportsDir`" --bc-ckpt `"$v6SportsChamp`" --obs-mode live --rule-mode sports --build-mode resist_only --build-profile `"$sportsProfile`" --pool-mode core_vs_sparring --sparring-max $SparringMax --games 128 --games-sparring 128 --sparring-bot teacher_d1 --workers 32 --envs-per-worker 4 --out `"$spSweep`""
  }

  $spElo = Join-Path $sportsDir "elo_round_robin_128g.json"
  if (-not (Test-Path $spElo)) {
    Run-Step "Branch A / Step 3: V6.5-Sports Cross-Milestone 128g Bradley-Terry Elo Round-Robin -> champion_6v6.pt" `
      "`"$py`" -u eval_elo.py --dir `"$sportsDir`" --anchor-ckpt `"$v6SportsChamp`" --include-teacher --obs-mode live --rule-mode sports --build-mode resist_only --build-profile `"$sportsProfile`" --pool-mode core_vs_sparring --games 128 --workers 32 --envs-per-worker 4 --promote-champion --out `"$spElo`""
  }

  $spBench = Join-Path $sportsDir "benchmark_5way_champion_128g.json"
  if (-not (Test-Path $spBench)) {
    Run-Step "Branch A / Step 4: V6.5-Sports Final 128g Core + 128g Sparring 5-Way Benchmark" `
      "`"$py`" -u benchmark_4way.py --obs-mode live --rule-mode sports --build-mode resist_only --build-profile `"$sportsProfile`" --pool-mode core_vs_sparring --sparring-max $SparringMax --ckpt `"$(Join-Path $sportsDir 'champion_6v6.pt')`" --bc-ckpt `"$v6SportsChamp`" --games-full 128 --games-sparring 128 --games-overlap 0 --workers 32 --envs-per-worker 4 --out `"$spBench`""
  }
}

# ==============================================================================
# BRANCH B: V6.5-WILD (200 super-updates x 65,536 steps = 13.1M steps)
# ==============================================================================
if ($Branch -in @("all", "wild")) {
  $wdFinal = Join-Path $wildDir ("upd{0:D4}_6v6.pt" -f $WildUpdates)
  if (-not (Test-Path $wdFinal)) {
    if (Test-Path (Join-Path $wildDir "latest_6v6.pt")) {
      $wdResume = "--resume `"$(Join-Path $wildDir 'latest_6v6.pt')`""
      Log-Line "=== [Wild] Auto-resuming V6.5-Wild from $wildDir\latest_6v6.pt ==="
    } else {
      $wdResume = "--resume `"$v6WildChamp`" --reset-update"
    }
    Run-Step "Branch B / Step 1: V6.5-Wild PPO Breakthrough ($WildUpdates super-updates, Privileged Critic + EMA)" `
      "`"$py`" -u train.py --obs-mode live --rule-mode wild --build-mode resist_only --build-profile `"$wildProfile`" --pool-mode core_vs_sparring --sparring-rate $WildSparringRate --sparring-max $SparringMax --team-size 6 $wdResume --workers $TrainWorkers --envs-per-worker 16 --rollout-steps 128 --updates $WildUpdates --d-model $DModel --layers $Layers --nhead $NHead --ff-mult $FFMult --minibatch 2048 --grad-accum 2 --privileged-critic --live-val-distill 0.5 --ema-decay 0.999 --lr 5e-5 --clip-eps 0.12 --ent-coef 0.008 --kl-coef 0.005 --kl-refresh-every 80 --snapshot-interval 4 --league-pin-every 25 --league-max-recent 32 --league-max-pinned 64 --league-opps 4 --double-buffer --async-eval --eval-workers $EvalWorkers --shaping 0.0 --shaping-end-frac 0.0 --teacher-per-worker 1 --teacher-d1-per-worker 1 --peak-script-per-worker 0 --eval-interval 20 --save-milestone-every 50 --eval-episodes 64 --eval-teacher 64 --eval-sparring 64 --eval-sparring-bot teacher_d1 --save-dir `"$wildDir`""
  } else {
    Log-Line "=== [Wild Step 1] Skipped (already exists: $wdFinal) ==="
  }

  $wdSweep = Join-Path $wildDir "milestone_sweep_128g.json"
  if (-not (Test-Path $wdSweep)) {
    Run-Step "Branch B / Step 2: V6.5-Wild 128g Static-Bot + Sparring Sweep" `
      "`"$py`" -u eval_milestones.py --dir `"$wildDir`" --bc-ckpt `"$v6WildChamp`" --obs-mode live --rule-mode wild --build-mode resist_only --build-profile `"$wildProfile`" --pool-mode core_vs_sparring --sparring-max $SparringMax --games 128 --games-sparring 128 --sparring-bot teacher_d1 --workers 32 --envs-per-worker 4 --out `"$wdSweep`""
  }

  $wdElo = Join-Path $wildDir "elo_round_robin_128g.json"
  if (-not (Test-Path $wdElo)) {
    Run-Step "Branch B / Step 3: V6.5-Wild Cross-Milestone 128g Bradley-Terry Elo Round-Robin -> champion_6v6.pt" `
      "`"$py`" -u eval_elo.py --dir `"$wildDir`" --anchor-ckpt `"$v6WildChamp`" --include-teacher --obs-mode live --rule-mode wild --build-mode resist_only --build-profile `"$wildProfile`" --pool-mode core_vs_sparring --games 128 --workers 32 --envs-per-worker 4 --promote-champion --out `"$wdElo`""
  }

  $wdBench = Join-Path $wildDir "benchmark_5way_champion_128g.json"
  if (-not (Test-Path $wdBench)) {
    Run-Step "Branch B / Step 4: V6.5-Wild Final 128g Core + 128g Sparring 5-Way Benchmark" `
      "`"$py`" -u benchmark_4way.py --obs-mode live --rule-mode wild --build-mode resist_only --build-profile `"$wildProfile`" --pool-mode core_vs_sparring --sparring-max $SparringMax --ckpt `"$(Join-Path $wildDir 'champion_6v6.pt')`" --bc-ckpt `"$v6WildChamp`" --games-full 128 --games-sparring 128 --games-overlap 0 --workers 32 --envs-per-worker 4 --out `"$wdBench`""
  }
}

Log-Line "=== ALL V6.5 BREAKTHROUGH PIPELINE STEPS COMPLETED ($Branch) AT $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="
