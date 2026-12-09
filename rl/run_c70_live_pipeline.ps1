$ErrorActionPreference = "Stop"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $rlDir
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"
$py = if ($env:SEER_PYTHON) { $env:SEER_PYTHON } elseif (Test-Path (Join-Path $rlDir ".venv\Scripts\python.exe")) { Join-Path $rlDir ".venv\Scripts\python.exe" } else { (Get-Command python).Source }
$src = "checkpoints_30p_6v6_sports"
$oldBest = "checkpoints_30p_6v6_bc_ppo\best_upd500_6v6.pt"
$dst = "checkpoints_30p_6v6_live"
New-Item -ItemType Directory -Force -Path $dst | Out-Null
$log = Join-Path (Resolve-Path $dst).Path "live_pipeline.log"

"=== [Step 1/5] Asymmetric Distillation: Collect 100k LIVE Fog-of-War Teacher samples (40w x 4e) ===" | Out-File -FilePath $log -Encoding utf8
& $py -u collect_teacher_data.py `
  --obs-mode live `
  --target-samples 100000 `
  --workers 40 `
  --envs-per-worker 4 `
  --team-size 6 --rule-mode sports --build-mode random `
  --build-profile "$src\build_profile_final.json" `
  --sample-prob 0.22 `
  --out "$dst\teacher_live_100k.npz" 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Step 1 (teacher_live_100k) failed with exit code $LASTEXITCODE" }

"=== [Step 2/5] Train Intermediate LIVE BC Student (bc_live_100k.pt) ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py -u train_bc.py `
  --data "$dst\teacher_live_100k.npz" `
  --out "$dst\bc_live_100k.pt" `
  --d-model 256 --layers 4 --nhead 8 --ff-mult 4 `
  --epochs 40 --batch-size 512 --lr 5e-4 `
  --dropout 0.15 --weight-decay 1e-2 `
  --label-smoothing 0.05 --target-temp 1.15 --ent-bonus 0.03 --obs-noise 0.02 `
  --early-stop-patience 10 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Step 2 (bc_live_100k) failed with exit code $LASTEXITCODE" }

"=== [Step 3/5] Collect 100k LIVE Fog-of-War DAgger R1 samples (40w x 4e, student=bc_live_100k.pt) ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py -u collect_dagger_data.py `
  --obs-mode live `
  --student-ckpt "$dst\bc_live_100k.pt" `
  --target-samples 100000 `
  --save-every 25000 `
  --workers 40 --envs-per-worker 4 `
  --team-size 6 --rule-mode sports --build-mode random `
  --build-profile "$src\build_profile_final.json" `
  --dagger-beta 0.18 --student-sample-prob 0.20 `
  --seed 20261210 `
  --out "$dst\dagger_live_100k.npz" 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Step 3 (dagger_live_100k) failed with exit code $LASTEXITCODE" }

"=== [Step 4/5] Train 200k LIVE BC Student (bc_live_200k.pt) + Pre-PPO LIVE Benchmark ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py -u train_bc.py `
  --data "$dst\teacher_live_100k.npz" "$dst\dagger_live_100k.npz" `
  --out "$dst\bc_live_200k.pt" `
  --d-model 256 --layers 4 --nhead 8 --ff-mult 4 `
  --epochs 45 --batch-size 512 --lr 5e-4 `
  --dropout 0.15 --weight-decay 1e-2 `
  --label-smoothing 0.05 --target-temp 1.15 --ent-bonus 0.03 --obs-noise 0.02 `
  --early-stop-patience 10 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Step 4a (bc_live_200k) failed with exit code $LASTEXITCODE" }

& $py -u benchmark_4way.py `
  --obs-mode live `
  --ckpt $oldBest `
  --bc-ckpt "$dst\bc_live_200k.pt" `
  --games-full 64 --games-overlap 0 `
  --workers 24 --envs-per-worker 4 `
  --out "$dst\benchmark_5way_bc_live_200k.json" 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Step 4b (BC live benchmark) failed with exit code $LASTEXITCODE" }

"=== [Step 5/5] LIVE-Mode PPO Fine-tuning (500 updates, SP + PFSP + Striped Teacher/PeakScript, KL=0.015) ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py -u train.py `
  --obs-mode live `
  --team-size 6 --rule-mode sports --build-mode random `
  --build-profile "$src\build_profile_final.json" `
  --resume "$dst\bc_live_200k.pt" `
  --reset-update `
  --workers 32 --envs-per-worker 16 --rollout-steps 64 `
  --updates 500 --d-model 256 --layers 4 --nhead 8 --ff-mult 4 --minibatch 1024 `
  --lr 1e-4 --ent-coef 0.015 --kl-coef 0.015 `
  --shaping 0.25 --shaping-end-frac 0.30 `
  --teacher-per-worker 1 --teacher-d1-per-worker 2 --peak-script-per-worker 1 `
  --snapshot-interval 5 --eval-interval 20 --eval-episodes 64 --eval-teacher 32 `
  --save-dir $dst 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Step 5a (LIVE PPO) failed with exit code $LASTEXITCODE" }
Copy-Item "$dst\latest_6v6.pt" "$dst\upd500_live_6v6.pt" -Force

"=== [Final Benchmark] LIVE PPO best_6v6.pt vs teacher / old_fullinfo_best / heuristic / peak_script (64 games, obs_mode=live) ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py -u benchmark_4way.py `
  --obs-mode live `
  --ckpt $oldBest `
  --bc-ckpt "$dst\best_6v6.pt" `
  --games-full 64 --games-overlap 0 `
  --workers 24 --envs-per-worker 4 `
  --out "$dst\benchmark_5way_ppo_live_500.json" 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Step 5b (Final LIVE benchmark) failed with exit code $LASTEXITCODE" }

"=== C70 LIVE FOG-OF-WAR ASYMMETRIC DISTILLATION (200K) + PPO (500 UPD) + BENCHMARK ALL COMPLETED ===" | Out-File -FilePath $log -Append -Encoding utf8
