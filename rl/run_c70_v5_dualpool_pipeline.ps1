<#
.SYNOPSIS
  V5 End-to-End LIVE 6v6 Dual-Pool (Core vs Sparring) Training Workflow for C70 (Resumable & Stderr-Safe):
    Step 0/6: Preflight check (45p roster split, HISTORY_DIM=20, strict live FOW)
    Step 1/6: Collect 200k LIVE FOW Teacher samples (Core vs Core 2x + Core vs Sparring 1x)
    Step 2/6: Train Intermediate 200k LIVE BC (bc_live_200k.pt)
    Step 3/6: Collect 200k LIVE FOW DAgger R1 samples (Core vs Core 2x + Core vs Sparring 1x)
    Step 4/6: Train 400k LIVE BC Student (bc_live_400k.pt)
    Step 5/6: Dual-Pool LIVE PPO (core_vs_sparring: SP strictly Core vs Core; non-SP injects 1..2 sparring pets)
              Permanent PFSP + R-NaD Moving KL + Double-Buffer + Async Eval (incl. vsSparring) + Milestones every 100 upd
    Step 6a/6: Dual-Pool Milestone Sweep (64 mirrored Core + 64 Core-vs-Sparring games each -> champion_6v6.pt)
    Step 6b/6: Final 128-Game Core + 64-Game Sparring Live Tournament Benchmark
#>
param(
  [int]$Updates = 1000,
  [string]$SaveDir = "checkpoints_45p_6v6_v5_dualpool",
  [int]$TeacherSamples = 200000,
  [int]$DaggerSamples = 200000,
  [int]$CollectWorkers = 40,
  [int]$TrainWorkers = 32,
  [int]$EvalWorkers = 4,
  [int]$DModel = 256,
  [int]$Layers = 4,
  [int]$NHead = 8,
  [int]$FFMult = 4,
  [double]$CollectSparringRate = 0.45,
  [double]$RlSparringRate = 0.40,
  [int]$SparringMax = 2
)

$ErrorActionPreference = "Continue"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $rlDir
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"

if ($env:SEER_PYTHON -and (Test-Path $env:SEER_PYTHON)) {
  $py = $env:SEER_PYTHON
} elseif (Test-Path (Join-Path $rlDir ".venv\Scripts\python.exe")) {
  $py = Join-Path $rlDir ".venv\Scripts\python.exe"
} else {
  $py = (Get-Command python).Source
}

$dst = $SaveDir
New-Item -ItemType Directory -Force -Path $dst | Out-Null
$log = Join-Path (Resolve-Path $dst).Path "v5_dualpool_pipeline.log"

$profileCandidate = Join-Path $rlDir "checkpoints_30p_6v6_sports\build_profile_final.json"
$profileArg = if (Test-Path $profileCandidate) { "--build-profile `"$profileCandidate`"" } else { "" }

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

function Test-DatasetComplete([string]$npzPath, [int]$minSamples) {
  if (-not (Test-Path $npzPath)) { return $false }
  $checkCode = "import json, numpy as np, sys; d=np.load(sys.argv[1], allow_pickle=False); m=json.loads(str(d['meta_json'])); n=int(m.get('num_samples', d['global_feat'].shape[0])); h=int(m.get('dims',{}).get('history',0)); sys.exit(0 if (n >= int(sys.argv[2]) and h == 20) else 1)"
  & $py -c $checkCode $npzPath $minSamples 2>$null
  return ($LASTEXITCODE -eq 0)
}

$totalBcSamples = $TeacherSamples + $DaggerSamples
$teacherTag = "{0}k" -f [int]([Math]::Round($TeacherSamples / 1000.0))
$daggerTag = "{0}k" -f [int]([Math]::Round($DaggerSamples / 1000.0))
$totalTag = "{0}k" -f [int]([Math]::Round($totalBcSamples / 1000.0))

$teacherNpz = Join-Path $dst "teacher_live_$teacherTag.npz"
$bcMidPt = Join-Path $dst "bc_live_$teacherTag.pt"
$daggerNpz = Join-Path $dst "dagger_live_$daggerTag.npz"
$bcFullPt = Join-Path $dst "bc_live_$totalTag.pt"

Log-Line "================================================================================"
Log-Line "=== [V5 Dual-Pool (Core vs Sparring) + 400k BC/DAgger + FOW H=6(20d) Pipeline] ==="
Log-Line "=== Host=$env:COMPUTERNAME | Python=$py | Updates=$Updates | SaveDir=$dst ==="
Log-Line "=== Arch: d=$DModel L=$Layers h=$NHead ff=${FFMult}x | Data: $TeacherSamples Teacher + $DaggerSamples DAgger = $totalBcSamples ==="
Log-Line "=== DualPool: collect_spar=$CollectSparringRate rl_spar=$RlSparringRate spar_max=$SparringMax ==="
Log-Line "=== Start Time: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="

# Step 0/6: Fast preflight check (verifies 45p roster split & HISTORY_DIM=20 before long run)
$preflightCode = "from env import SeerVecEnv; e=SeerVecEnv(num_workers=1, envs_per_worker=1, team_size=6, rule_mode='sports', build_mode='random', obs_mode='live', pool_mode='core_vs_sparring'); print(f'[preflight] READY={len(e.roster)} (core={len(e.core_indices)}, sparring={len(e.sparring_indices)}) | moves={e.move_vocab_size-1} | dims={e.dims}'); ok=(e.dims.get('history')==20 and len(e.sparring_indices)>0); e.close(); import sys; sys.exit(0 if ok else 2)"
Run-Step "Step 0/6: Preflight Roster & Dims Check" "`"$py`" -u -c `"$preflightCode`""

Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $dst "teacher_live_$teacherTag.tmp.npz")
if (-not (Test-DatasetComplete $teacherNpz $TeacherSamples)) {
  Run-Step "Step 1/6: Collect $teacherTag LIVE FOW Teacher samples (core_vs_sparring, rate=$CollectSparringRate)" `
    "`"$py`" -u collect_teacher_data.py --obs-mode live --pool-mode core_vs_sparring --sparring-rate $CollectSparringRate --sparring-max $SparringMax --target-samples $TeacherSamples --save-every 50000 --workers $CollectWorkers --envs-per-worker 4 --team-size 6 --rule-mode sports --build-mode random $profileArg --sample-prob 0.22 --out `"$teacherNpz`""
} else {
  Log-Line "=== [Step 1/6] Skipped (complete dataset already exists: $teacherNpz) ==="
}

if (-not (Test-Path $bcMidPt)) {
  Run-Step "Step 2/6: Train Intermediate $teacherTag LIVE BC ($bcMidPt)" `
    "`"$py`" -u train_bc.py --data `"$teacherNpz`" --out `"$bcMidPt`" --d-model $DModel --layers $Layers --nhead $NHead --ff-mult $FFMult --epochs 40 --batch-size 512 --lr 5e-4 --dropout 0.15 --weight-decay 1e-2 --label-smoothing 0.05 --target-temp 1.15 --ent-bonus 0.03 --obs-noise 0.02 --early-stop-patience 10"
} else {
  Log-Line "=== [Step 2/6] Skipped (already exists: $bcMidPt) ==="
}

Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $dst "dagger_live_$daggerTag.tmp.npz")
if (-not (Test-DatasetComplete $daggerNpz $DaggerSamples)) {
  Run-Step "Step 3/6: Collect $daggerTag LIVE FOW DAgger R1 samples (core_vs_sparring, rate=$CollectSparringRate)" `
    "`"$py`" -u collect_dagger_data.py --obs-mode live --pool-mode core_vs_sparring --sparring-rate $CollectSparringRate --sparring-max $SparringMax --student-ckpt `"$bcMidPt`" --target-samples $DaggerSamples --save-every 50000 --workers $CollectWorkers --envs-per-worker 4 --team-size 6 --rule-mode sports --build-mode random $profileArg --dagger-beta 0.18 --student-sample-prob 0.20 --seed 20261221 --out `"$daggerNpz`""
} else {
  Log-Line "=== [Step 3/6] Skipped (complete dataset already exists: $daggerNpz) ==="
}

if (-not (Test-Path $bcFullPt)) {
  Run-Step "Step 4/6: Train $totalTag LIVE BC Student ($bcFullPt)" `
    "`"$py`" -u train_bc.py --data `"$teacherNpz`" `"$daggerNpz`" --out `"$bcFullPt`" --d-model $DModel --layers $Layers --nhead $NHead --ff-mult $FFMult --epochs 45 --batch-size 512 --lr 5e-4 --dropout 0.15 --weight-decay 1e-2 --label-smoothing 0.05 --target-temp 1.15 --ent-bonus 0.03 --obs-noise 0.02 --early-stop-patience 10"
} else {
  Log-Line "=== [Step 4/6] Skipped (already exists: $bcFullPt) ==="
}

$finalMilestone = Join-Path $dst ("upd{0:D4}_6v6.pt" -f $Updates)
if (-not (Test-Path $finalMilestone)) {
  if (Test-Path (Join-Path $dst "latest_6v6.pt")) {
    $resumeArgs = "--resume `"$(Join-Path $dst 'latest_6v6.pt')`""
    Log-Line "=== [Step 5/6] Auto-resuming Dual-Pool PPO from $dst\latest_6v6.pt ==="
  } else {
    $resumeArgs = "--resume `"$bcFullPt`" --reset-update"
  }
  Run-Step "Step 5/6: Dual-Pool LIVE PPO ($Updates updates, core_vs_sparring rate=$RlSparringRate, PFSP + Moving KL + DoubleBuf + AsyncEval)" `
    "`"$py`" -u train.py --obs-mode live --pool-mode core_vs_sparring --sparring-rate $RlSparringRate --sparring-max $SparringMax --team-size 6 --rule-mode sports --build-mode random $profileArg $resumeArgs --workers $TrainWorkers --envs-per-worker 16 --rollout-steps 64 --updates $Updates --d-model $DModel --layers $Layers --nhead $NHead --ff-mult $FFMult --minibatch 2048 --lr 1e-4 --clip-eps 0.15 --ent-coef 0.012 --kl-coef 0.015 --kl-refresh-every 100 --snapshot-interval 5 --league-pin-every 50 --league-max-recent 32 --league-max-pinned 64 --league-opps 4 --double-buffer --async-eval --eval-workers $EvalWorkers --shaping 0.25 --shaping-end-frac 0.25 --teacher-per-worker 1 --teacher-d1-per-worker 3 --peak-script-per-worker 1 --eval-interval 25 --save-milestone-every 100 --eval-episodes 64 --eval-teacher 64 --eval-sparring 64 --eval-sparring-bot teacher_d1 --save-dir `"$dst`""
} else {
  Log-Line "=== [Step 5/6] Skipped (already exists: $finalMilestone) ==="
}

if (-not (Test-Path (Join-Path $dst "champion_6v6.pt"))) {
  Run-Step "Step 6a/6: Dual-Pool Milestone Sweep (64 mirrored Core + 64 Core-vs-Sparring games each)" `
    "`"$py`" -u eval_milestones.py --dir `"$dst`" --bc-ckpt `"$bcFullPt`" --obs-mode live --pool-mode core_vs_sparring --sparring-max $SparringMax --build-mode random $profileArg --games 64 --games-sparring 64 --sparring-bot teacher_d1 --workers 24 --envs-per-worker 4 --out `"$(Join-Path $dst 'milestone_sweep_64g.json')`""
} else {
  Log-Line "=== [Step 6a/6] Skipped (already exists: $dst\champion_6v6.pt) ==="
}

if (-not (Test-Path (Join-Path $dst "benchmark_5way_champion_128g.json"))) {
  Run-Step "Step 6b/6: Final 128-Game Core + 64-Game Sparring Live Tournament (champion_6v6 vs $bcFullPt)" `
    "`"$py`" -u benchmark_4way.py --obs-mode live --pool-mode core_vs_sparring --sparring-max $SparringMax --build-mode random $profileArg --ckpt `"$(Join-Path $dst 'champion_6v6.pt')`" --bc-ckpt `"$bcFullPt`" --games-full 128 --games-sparring 64 --games-overlap 0 --workers 24 --envs-per-worker 4 --out `"$(Join-Path $dst 'benchmark_5way_champion_128g.json')`""
} else {
  Log-Line "=== [Step 6b/6] Skipped (already exists: $dst\benchmark_5way_champion_128g.json) ==="
}

Log-Line "=== ALL V5 DUAL-POOL PIPELINE STEPS COMPLETED AT $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="
