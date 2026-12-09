$ErrorActionPreference = "Stop"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $rlDir
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"
$py = if ($env:SEER_PYTHON) { $env:SEER_PYTHON } elseif (Test-Path (Join-Path $rlDir ".venv\Scripts\python.exe")) { Join-Path $rlDir ".venv\Scripts\python.exe" } else { (Get-Command python).Source }
$src = "checkpoints_30p_6v6_sports"
$base = "checkpoints_30p_6v6_bc_ppo"
$dst = "checkpoints_30p_6v6_beat_teacher"
New-Item -ItemType Directory -Force -Path $dst | Out-Null
$log = Join-Path (Resolve-Path $dst).Path "train_beat_teacher.log"

"=== [Stage 1: Beat Teacher] Resuming from $base/best_upd500_6v6.pt (350 updates, striped teacher+teacher_d1+PFSP+SP, lr=7.5e-5, kl=0.01) ===" | Out-File -FilePath $log -Encoding utf8
& $py -u train.py `
  --team-size 6 --rule-mode sports --build-mode random `
  --build-profile "$src\build_profile_final.json" `
  --resume "$base\best_upd500_6v6.pt" `
  --reset-update `
  --workers 32 --envs-per-worker 16 --rollout-steps 64 `
  --updates 350 --d-model 256 --layers 4 --minibatch 1024 `
  --lr 7.5e-5 --ent-coef 0.015 --kl-coef 0.01 `
  --shaping 0.15 --shaping-end-frac 0.30 `
  --teacher-per-worker 1 --teacher-d1-per-worker 2 --peak-script-per-worker 1 `
  --snapshot-interval 5 --eval-interval 10 --eval-episodes 64 --eval-teacher 32 `
  --save-dir $dst 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Beat-Teacher PPO failed with exit code $LASTEXITCODE" }
Copy-Item "$dst\latest_6v6.pt" "$dst\upd350_6v6.pt" -Force

"=== [Final 5-Way Benchmark] beat_teacher best_6v6.pt vs teacher / rl_370 / heuristic / peak_script (64 mirrored games) ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py -u benchmark_4way.py `
  --ckpt "$src\latest_6v6.pt" `
  --bc-ckpt "$dst\best_6v6.pt" `
  --games-full 64 --games-overlap 0 `
  --workers 24 --envs-per-worker 4 `
  --out "$dst\benchmark_5way_beat_teacher.json" 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Final benchmark failed with exit code $LASTEXITCODE" }

"=== BEAT-TEACHER 350 UPDATES + 5-WAY BENCHMARK COMPLETED ===" | Out-File -FilePath $log -Append -Encoding utf8
