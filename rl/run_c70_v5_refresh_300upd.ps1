<#
.SYNOPSIS
  V5.1 Incremental Dual-Pool Refresh Workflow for C70 (50% Reused Old Data + 50% New Pool Data + 300 upd RL):
    Step 0/6: Preflight check (new roster READY/ban/core/sparring split, HISTORY_DIM=20, old .npz presence)
    Step 1/6: Collect 100k NEW-pool LIVE FOW Teacher samples (core_vs_sparring, ban excluded)
    Step 2/6: Train Intermediate 200k BC (100k old Teacher [auto vocab-remapped] + 100k new Teacher)
    Step 3/6: Collect 100k NEW-pool LIVE FOW DAgger R1 samples
    Step 4/6: Train 400k BC Student (100k old Teacher + 100k old DAgger + 100k new Teacher + 100k new DAgger)
    Step 5/6: Dual-Pool LIVE PPO 300 updates (full linear LR annealing 1e-4->2e-5, PFSP + Moving KL + DoubleBuf + AsyncEval)
    Step 6a/6: Dual-Pool Milestone Sweep (upd0050..0300 + best + bc_400k -> champion_6v6.pt)
    Step 6b/6: Final 128-Game Core + 64-Game Sparring Live Tournament Benchmark
#>
param(
  [int]$Updates = 300,
  [string]$BaseDataDir = "checkpoints_45p_6v6_v5_dualpool",
  [string]$SaveDir = "checkpoints_v5_refresh_300upd",
  [int]$OldTeacherKeep = 100000,
  [int]$OldDaggerKeep = 100000,
  [int]$NewTeacherSamples = 100000,
  [int]$NewDaggerSamples = 100000,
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
$log = Join-Path (Resolve-Path $dst).Path "v5_refresh_300upd.log"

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
  $checkCode = "import json, numpy as np, sys; d=np.load(sys.argv[1], allow_pickle=False); m=json.loads(str(d['meta_json'])); n=int(m.get('num_samples', d['global_feat'].shape[0])); h=int(m.get('dims',{}).get('history',0)); d.close(); sys.exit(0 if (n >= int(sys.argv[2]) and h == 20) else 1)"
  & $py -c $checkCode $npzPath $minSamples 2>$null
  return ($LASTEXITCODE -eq 0)
}

$oldTeacherNpz = Join-Path $BaseDataDir "teacher_live_200k.npz"
$oldDaggerNpz = Join-Path $BaseDataDir "dagger_live_200k.npz"
$newTeacherNpz = Join-Path $dst "teacher_live_100k.npz"
$bcMidPt = Join-Path $dst "bc_live_200k_mid.pt"
$newDaggerNpz = Join-Path $dst "dagger_live_100k.npz"
$bcFullPt = Join-Path $dst "bc_live_400k.pt"
$totalSamples = $OldTeacherKeep + $OldDaggerKeep + $NewTeacherSamples + $NewDaggerSamples

Log-Line "================================================================================"
Log-Line "=== [V5.1 Incremental Refresh: 50% Old + 50% New (400k BC) -> 300 upd Dual-Pool RL] ==="
Log-Line "=== Host=$env:COMPUTERNAME | Python=$py | Updates=$Updates | SaveDir=$dst ==="
Log-Line "=== BaseData=$BaseDataDir | Old=${OldTeacherKeep}+${OldDaggerKeep} | New=${NewTeacherSamples}+${NewDaggerSamples} | Total=$totalSamples ==="
Log-Line "=== Arch: d=$DModel L=$Layers h=$NHead ff=${FFMult}x | DualPool: collect=$CollectSparringRate rl=$RlSparringRate max=$SparringMax ==="
Log-Line "=== Start Time: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="

if (-not (Test-Path $oldTeacherNpz) -or -not (Test-Path $oldDaggerNpz)) {
  Log-Line "!!! MISSING BaseData datasets: $oldTeacherNpz or $oldDaggerNpz !!!"
  exit 2
}

# Step 0/6: Preflight check (prints active sports Core/Sparring excluding ban + verifies HISTORY_DIM=20)
$preflightCode = "from env import SeerVecEnv; e=SeerVecEnv(num_workers=1, envs_per_worker=1, team_size=6, rule_mode='sports', build_mode='random', obs_mode='live', pool_mode='core_vs_sparring'); banned=[r['id'] for r in e.roster if r.get('limit')=='ban']; act_c=[i for i in e.core_indices if e.roster[i].get('limit')!='ban']; act_s=[i for i in e.sparring_indices if e.roster[i].get('limit')!='ban']; print(f'[preflight] READY={len(e.roster)} (sports_core={len(act_c)}, sports_spar={len(act_s)}, ban={len(banned)}:{banned}) | moves={e.move_vocab_size-1} | dims={e.dims}'); ok=(e.dims.get('history')==20 and len(act_s)>0); e.close(); import sys; sys.exit(0 if ok else 2)"
Run-Step "Step 0/6: Preflight Roster, Banlist & Dims Check" "`"$py`" -u -c `"$preflightCode`""

Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $dst "teacher_live_100k.tmp.npz")
if (-not (Test-DatasetComplete $newTeacherNpz $NewTeacherSamples)) {
  Run-Step "Step 1/6: Collect $NewTeacherSamples NEW-pool LIVE FOW Teacher samples (core_vs_sparring, rate=$CollectSparringRate)" `
    "`"$py`" -u collect_teacher_data.py --obs-mode live --pool-mode core_vs_sparring --sparring-rate $CollectSparringRate --sparring-max $SparringMax --target-samples $NewTeacherSamples --save-every 25000 --workers $CollectWorkers --envs-per-worker 4 --team-size 6 --rule-mode sports --build-mode random $profileArg --sample-prob 0.22 --out `"$newTeacherNpz`""
} else {
  Log-Line "=== [Step 1/6] Skipped (complete dataset already exists: $newTeacherNpz) ==="
}

if (-not (Test-Path $bcMidPt)) {
  Run-Step "Step 2/6: Train Intermediate 200k LIVE BC (100k old Teacher remapped + 100k new Teacher)" `
    "`"$py`" -u train_bc.py --data `"$oldTeacherNpz@$OldTeacherKeep`" `"$newTeacherNpz`" --out `"$bcMidPt`" --d-model $DModel --layers $Layers --nhead $NHead --ff-mult $FFMult --epochs 40 --batch-size 512 --lr 5e-4 --dropout 0.15 --weight-decay 1e-2 --label-smoothing 0.05 --target-temp 1.15 --ent-bonus 0.03 --obs-noise 0.02 --early-stop-patience 10"
} else {
  Log-Line "=== [Step 2/6] Skipped (already exists: $bcMidPt) ==="
}

Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $dst "dagger_live_100k.tmp.npz")
if (-not (Test-DatasetComplete $newDaggerNpz $NewDaggerSamples)) {
  Run-Step "Step 3/6: Collect $NewDaggerSamples NEW-pool LIVE FOW DAgger R1 samples (core_vs_sparring, rate=$CollectSparringRate)" `
    "`"$py`" -u collect_dagger_data.py --obs-mode live --pool-mode core_vs_sparring --sparring-rate $CollectSparringRate --sparring-max $SparringMax --student-ckpt `"$bcMidPt`" --target-samples $NewDaggerSamples --save-every 25000 --workers $CollectWorkers --envs-per-worker 4 --team-size 6 --rule-mode sports --build-mode random $profileArg --dagger-beta 0.18 --student-sample-prob 0.20 --seed 20261225 --out `"$newDaggerNpz`""
} else {
  Log-Line "=== [Step 3/6] Skipped (complete dataset already exists: $newDaggerNpz) ==="
}

if (-not (Test-Path $bcFullPt)) {
  Run-Step "Step 4/6: Train 400k LIVE BC Student (200k old remapped + 200k new pool)" `
    "`"$py`" -u train_bc.py --data `"$oldTeacherNpz@$OldTeacherKeep`" `"$oldDaggerNpz@$OldDaggerKeep`" `"$newTeacherNpz`" `"$newDaggerNpz`" --out `"$bcFullPt`" --d-model $DModel --layers $Layers --nhead $NHead --ff-mult $FFMult --epochs 45 --batch-size 512 --lr 5e-4 --dropout 0.15 --weight-decay 1e-2 --label-smoothing 0.05 --target-temp 1.15 --ent-bonus 0.03 --obs-noise 0.02 --early-stop-patience 10"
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
  Run-Step "Step 5/6: Dual-Pool LIVE PPO ($Updates updates, full LR annealing 1e-4->2e-5, core_vs_sparring rate=$RlSparringRate)" `
    "`"$py`" -u train.py --obs-mode live --pool-mode core_vs_sparring --sparring-rate $RlSparringRate --sparring-max $SparringMax --team-size 6 --rule-mode sports --build-mode random $profileArg $resumeArgs --workers $TrainWorkers --envs-per-worker 16 --rollout-steps 64 --updates $Updates --d-model $DModel --layers $Layers --nhead $NHead --ff-mult $FFMult --minibatch 2048 --lr 1e-4 --clip-eps 0.15 --ent-coef 0.012 --kl-coef 0.015 --kl-refresh-every 75 --snapshot-interval 5 --league-pin-every 30 --league-max-recent 32 --league-max-pinned 64 --league-opps 4 --double-buffer --async-eval --eval-workers $EvalWorkers --shaping 0.25 --shaping-end-frac 0.35 --teacher-per-worker 1 --teacher-d1-per-worker 3 --peak-script-per-worker 1 --eval-interval 25 --save-milestone-every 50 --eval-episodes 64 --eval-teacher 64 --eval-sparring 64 --eval-sparring-bot teacher_d1 --save-dir `"$dst`""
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

Log-Line "=== ALL V5.1 REFRESH (300 UPD) PIPELINE STEPS COMPLETED AT $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="
