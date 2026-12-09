<#
.SYNOPSIS
  V4 End-to-End LIVE 6v6 Training Workflow for C70 (Resumable & Stderr-Safe):
    Step 1/6: Collect 100k LIVE Teacher samples (34/122 + H=6 + BP slot_emb)
    Step 2/6: Train Intermediate LIVE BC (d256 L4 h8 4xFFN)
    Step 3/6: Collect 100k LIVE DAgger R1 samples
    Step 4/6: Train 200k LIVE BC Student
    Step 5/6: LIVE PPO 1000 updates (Permanent PFSP + Moving KL + Constant LR + Double-Buffer + Async Eval + Milestone Snapshots every 100 upd)
    Step 6a/6: Milestone Sweep (64 mirrored games each -> champion_6v6.pt)
    Step 6b/6: 128-Game 5-Way Live Tournament Benchmark
#>
param(
  [int]$Updates = 1000,
  [string]$SaveDir = "checkpoints_37p_6v6_v4_h6",
  [int]$CollectWorkers = 40,
  [int]$TrainWorkers = 32,
  [int]$EvalWorkers = 4
)

$ErrorActionPreference = "Continue"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $rlDir
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"

if (Test-Path "D:\conda_envs\academic\python.exe") {
  $py = "D:\conda_envs\academic\python.exe"
} elseif (Test-Path (Join-Path $rlDir ".venv\Scripts\python.exe")) {
  $py = Join-Path $rlDir ".venv\Scripts\python.exe"
} else {
  $py = (Get-Command python).Source
}

$dst = $SaveDir
New-Item -ItemType Directory -Force -Path $dst | Out-Null
$log = Join-Path (Resolve-Path $dst).Path "v4_h6_pipeline.log"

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

Log-Line "================================================================================"
Log-Line "=== [V4 H=6 + SlotEmb + 4xFFN Full Pipeline | Resumable & Detached] ==="
Log-Line "=== Host=$env:COMPUTERNAME | Python=$py | Updates=$Updates | SaveDir=$dst ==="
Log-Line "=== Start Time: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="

if (-not (Test-Path "$dst\teacher_live_100k.npz")) {
  Run-Step "Step 1/6: Collect 100k LIVE Teacher samples" `
    "`"$py`" -u collect_teacher_data.py --obs-mode live --target-samples 100000 --workers $CollectWorkers --envs-per-worker 4 --team-size 6 --rule-mode sports --build-mode random $profileArg --sample-prob 0.22 --out `"$dst\teacher_live_100k.npz`""
} else {
  Log-Line "=== [Step 1/6] Skipped (already exists: $dst\teacher_live_100k.npz) ==="
}

if (-not (Test-Path "$dst\bc_live_100k.pt")) {
  Run-Step "Step 2/6: Train Intermediate LIVE BC (bc_live_100k.pt)" `
    "`"$py`" -u train_bc.py --data `"$dst\teacher_live_100k.npz`" --out `"$dst\bc_live_100k.pt`" --d-model 256 --layers 4 --nhead 8 --ff-mult 4 --epochs 40 --batch-size 512 --lr 5e-4 --dropout 0.15 --weight-decay 1e-2 --label-smoothing 0.05 --target-temp 1.15 --ent-bonus 0.03 --obs-noise 0.02 --early-stop-patience 10"
} else {
  Log-Line "=== [Step 2/6] Skipped (already exists: $dst\bc_live_100k.pt) ==="
}

Remove-Item -Force -ErrorAction SilentlyContinue "$dst\dagger_live_100k.tmp.npz"

if (-not (Test-Path "$dst\dagger_live_100k.npz")) {
  Run-Step "Step 3/6: Collect 100k LIVE DAgger R1 samples" `
    "`"$py`" -u collect_dagger_data.py --obs-mode live --student-ckpt `"$dst\bc_live_100k.pt`" --target-samples 100000 --save-every 25000 --workers $CollectWorkers --envs-per-worker 4 --team-size 6 --rule-mode sports --build-mode random $profileArg --dagger-beta 0.18 --student-sample-prob 0.20 --seed 20261220 --out `"$dst\dagger_live_100k.npz`""
} else {
  Log-Line "=== [Step 3/6] Skipped (already exists: $dst\dagger_live_100k.npz) ==="
}

if (-not (Test-Path "$dst\bc_live_200k.pt")) {
  Run-Step "Step 4/6: Train 200k LIVE BC Student (bc_live_200k.pt)" `
    "`"$py`" -u train_bc.py --data `"$dst\teacher_live_100k.npz`" `"$dst\dagger_live_100k.npz`" --out `"$dst\bc_live_200k.pt`" --d-model 256 --layers 4 --nhead 8 --ff-mult 4 --epochs 45 --batch-size 512 --lr 5e-4 --dropout 0.15 --weight-decay 1e-2 --label-smoothing 0.05 --target-temp 1.15 --ent-bonus 0.03 --obs-noise 0.02 --early-stop-patience 10"
} else {
  Log-Line "=== [Step 4/6] Skipped (already exists: $dst\bc_live_200k.pt) ==="
}

$finalMilestone = Join-Path $dst ("upd{0:D4}_6v6.pt" -f $Updates)
if (-not (Test-Path $finalMilestone)) {
  if (Test-Path "$dst\latest_6v6.pt") {
    $resumeArgs = "--resume `"$dst\latest_6v6.pt`""
    Log-Line "=== [Step 5/6] Auto-resuming PPO from $dst\latest_6v6.pt ==="
  } else {
    $resumeArgs = "--resume `"$dst\bc_live_200k.pt`" --reset-update"
  }
  Run-Step "Step 5/6: LIVE PPO ($Updates updates, Permanent PFSP + Moving KL + Const LR + DoubleBuf + AsyncEval)" `
    "`"$py`" -u train.py --obs-mode live --team-size 6 --rule-mode sports --build-mode random $profileArg $resumeArgs --workers $TrainWorkers --envs-per-worker 16 --rollout-steps 64 --updates $Updates --d-model 256 --layers 4 --nhead 8 --ff-mult 4 --minibatch 2048 --lr 1e-4 --lr-schedule constant --clip-eps 0.15 --ent-coef 0.012 --kl-coef 0.015 --kl-refresh-every 100 --snapshot-interval 5 --league-pin-every 50 --league-max-recent 32 --league-max-pinned 64 --league-opps 4 --double-buffer --async-eval --eval-workers $EvalWorkers --shaping 0.25 --shaping-end-frac 0.25 --teacher-per-worker 1 --teacher-d1-per-worker 3 --peak-script-per-worker 1 --eval-interval 25 --save-milestone-every 100 --eval-episodes 64 --eval-teacher 64 --save-dir `"$dst`""
} else {
  Log-Line "=== [Step 5/6] Skipped (already exists: $finalMilestone) ==="
}

if (-not (Test-Path "$dst\champion_6v6.pt")) {
  Run-Step "Step 6a/6: Milestone Sweep (64 mirrored games each)" `
    "`"$py`" -u eval_milestones.py --dir `"$dst`" --obs-mode live --build-mode random $profileArg --games 64 --workers 24 --envs-per-worker 4 --out `"$dst\milestone_sweep_64g.json`""
} else {
  Log-Line "=== [Step 6a/6] Skipped (already exists: $dst\champion_6v6.pt) ==="
}

if (-not (Test-Path "$dst\benchmark_5way_champion_128g.json")) {
  Run-Step "Step 6b/6: Final 128-Game 5-Way Live Tournament (champion_6v6 vs bc_live_200k)" `
    "`"$py`" -u benchmark_4way.py --obs-mode live --build-mode random $profileArg --ckpt `"$dst\champion_6v6.pt`" --bc-ckpt `"$dst\bc_live_200k.pt`" --games-full 128 --games-overlap 0 --workers 24 --envs-per-worker 4 --out `"$dst\benchmark_5way_champion_128g.json`""
} else {
  Log-Line "=== [Step 6b/6] Skipped (already exists: $dst\benchmark_5way_champion_128g.json) ==="
}

Log-Line "=== ALL 6 STEPS COMPLETED AT $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="
