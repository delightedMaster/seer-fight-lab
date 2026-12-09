$ErrorActionPreference = "Continue"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $rlDir
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"
$py = if ($env:SEER_PYTHON) { $env:SEER_PYTHON } elseif (Test-Path (Join-Path $rlDir ".venv\Scripts\python.exe")) { Join-Path $rlDir ".venv\Scripts\python.exe" } else { (Get-Command python).Source }
$src = "checkpoints_30p_6v6_sports"
$dst = "checkpoints_30p_6v6_v3_live"
New-Item -ItemType Directory -Force -Path $dst | Out-Null
$log = Join-Path (Resolve-Path $dst).Path "v3_engine_full.log"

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
Log-Line "=== [V3 Calibrated Engine Full Pipeline (Resumable & Stderr-Safe) | 34/122 + H6 + 4xFFN] ==="
Log-Line "=== Start Time: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="

if (-not (Test-Path "$dst\teacher_live_100k.npz")) {
  Run-Step "Step 1/6: Collect 100k LIVE Teacher samples" `
    "`"$py`" -u collect_teacher_data.py --obs-mode live --target-samples 100000 --workers 40 --envs-per-worker 4 --team-size 6 --rule-mode sports --build-mode random --build-profile `"$src\build_profile_final.json`" --sample-prob 0.22 --out `"$dst\teacher_live_100k.npz`""
} else {
  Log-Line "=== [Step 1/6] Skipped (already exists: $dst\teacher_live_100k.npz) ==="
}

if (-not (Test-Path "$dst\bc_live_100k.pt")) {
  Run-Step "Step 2/6: Train Intermediate LIVE BC (bc_live_100k.pt)" `
    "`"$py`" -u train_bc.py --data `"$dst\teacher_live_100k.npz`" --out `"$dst\bc_live_100k.pt`" --d-model 256 --layers 4 --nhead 8 --ff-mult 4 --epochs 40 --batch-size 512 --lr 5e-4 --dropout 0.15 --weight-decay 1e-2 --label-smoothing 0.05 --target-temp 1.15 --ent-bonus 0.03 --obs-noise 0.02 --early-stop-patience 10"
} else {
  Log-Line "=== [Step 2/6] Skipped (already exists: $dst\bc_live_100k.pt) ==="
}

Remove-Item -Force -ErrorAction SilentlyContinue "$dst\test_repro.npz", "$dst\dagger_live_100k.tmp.npz"

if (-not (Test-Path "$dst\bc_live_200k.pt")) {
  Run-Step "Step 3/6: Collect 100k LIVE DAgger R1 samples" `
    "`"$py`" -u collect_dagger_data.py --obs-mode live --student-ckpt `"$dst\bc_live_100k.pt`" --target-samples 100000 --save-every 25000 --workers 40 --envs-per-worker 4 --team-size 6 --rule-mode sports --build-mode random --build-profile `"$src\build_profile_final.json`" --dagger-beta 0.18 --student-sample-prob 0.20 --seed 20261213 --out `"$dst\dagger_live_100k.npz`""

  Run-Step "Step 4/6: Train 200k LIVE BC Student (bc_live_200k.pt)" `
    "`"$py`" -u train_bc.py --data `"$dst\teacher_live_100k.npz`" `"$dst\dagger_live_100k.npz`" --out `"$dst\bc_live_200k.pt`" --d-model 256 --layers 4 --nhead 8 --ff-mult 4 --epochs 45 --batch-size 512 --lr 5e-4 --dropout 0.15 --weight-decay 1e-2 --label-smoothing 0.05 --target-temp 1.15 --ent-bonus 0.03 --obs-noise 0.02 --early-stop-patience 10"
} else {
  Log-Line "=== [Step 3-4/6] Skipped (already exists: $dst\bc_live_200k.pt) ==="
}

Run-Step "Step 5/6: LIVE-Mode PPO (1000 updates, milestone snapshots every 100 upd)" `
  "`"$py`" -u train.py --obs-mode live --team-size 6 --rule-mode sports --build-mode random --build-profile `"$src\build_profile_final.json`" --resume `"$dst\bc_live_200k.pt`" --reset-update --workers 32 --envs-per-worker 16 --rollout-steps 64 --updates 1000 --d-model 256 --layers 4 --nhead 8 --ff-mult 4 --minibatch 1024 --lr 1e-4 --clip-eps 0.15 --ent-coef 0.010 --kl-coef 0.0 --shaping 0.25 --shaping-end-frac 0.25 --teacher-per-worker 1 --teacher-d1-per-worker 3 --peak-script-per-worker 1 --snapshot-interval 5 --eval-interval 25 --save-milestone-every 100 --eval-episodes 64 --eval-teacher 64 --save-dir `"$dst`""

Run-Step "Step 6a/6: Milestone Sweep (64 mirrored games each)" `
  "`"$py`" -u eval_milestones.py --dir `"$dst`" --obs-mode live --build-mode random --build-profile `"$src\build_profile_final.json`" --games 64 --workers 24 --envs-per-worker 4 --out `"$dst\milestone_sweep_64g.json`""

Run-Step "Step 6b/6: Final 128-Game 5-Way Live Tournament (champion_6v6)" `
  "`"$py`" -u benchmark_4way.py --obs-mode live --ckpt `"$dst\bc_live_200k.pt`" --bc-ckpt `"$dst\champion_6v6.pt`" --games-full 128 --games-overlap 0 --workers 24 --envs-per-worker 4 --out `"$dst\benchmark_5way_champion_128g.json`""

Log-Line "=== ALL 6 STEPS COMPLETED AT $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="
