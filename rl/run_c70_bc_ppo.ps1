$ErrorActionPreference = "Stop"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $rlDir
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"
$py = if ($env:SEER_PYTHON) { $env:SEER_PYTHON } elseif (Test-Path (Join-Path $rlDir ".venv\Scripts\python.exe")) { Join-Path $rlDir ".venv\Scripts\python.exe" } else { (Get-Command python).Source }
$src = "checkpoints_30p_6v6_sports"
$dst = "checkpoints_30p_6v6_bc_ppo"
New-Item -ItemType Directory -Force -Path $dst | Out-Null
$log = Join-Path (Resolve-Path $dst).Path "train_bc_ppo.log"

"=== [Stage 1] BC->PPO Fine-Tuning (upd 1 -> 500, 16.38M steps, lr=1e-4, pbrs=0.4->0.0) ===" | Out-File -FilePath $log -Encoding utf8
& $py -u train.py `
  --team-size 6 --rule-mode sports --build-mode random `
  --build-profile "$src\build_profile_final.json" `
  --resume "$src\bc_6v6_200k.pt" `
  --workers 32 --envs-per-worker 16 --rollout-steps 64 `
  --updates 500 --d-model 256 --layers 4 --minibatch 1024 `
  --lr 1.0e-4 --ent-coef 0.015 `
  --shaping 0.4 --shaping-end-frac 0.5 `
  --snapshot-interval 5 --eval-interval 10 --eval-episodes 64 `
  --save-dir $dst 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Stage 1 (1->500) failed with exit code $LASTEXITCODE" }
Copy-Item "$dst\latest_6v6.pt" "$dst\upd500_6v6.pt" -Force
Copy-Item "$dst\best_6v6.pt" "$dst\best_upd500_6v6.pt" -Force

"=== [Mid Benchmark] 5-Way 6v6 Benchmark at upd 500 ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py -u benchmark_4way.py `
  --ckpt "$src\latest_6v6.pt" `
  --bc-ckpt "$dst\best_6v6.pt" `
  --games-full 64 --games-overlap 0 `
  --workers 24 --envs-per-worker 4 `
  --out "$dst\benchmark_5way_upd500.json" 2>&1 | Out-File -FilePath $log -Append -Encoding utf8

"=== [Stage 2] Pure Win/Loss PPO Polish (upd 501 -> 1000, 32.77M steps, lr=6e-5, shaping=0.0) ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py -u train.py `
  --team-size 6 --rule-mode sports --build-mode random `
  --build-profile "$src\build_profile_final.json" `
  --resume "$dst\latest_6v6.pt" `
  --workers 32 --envs-per-worker 16 --rollout-steps 64 `
  --updates 1000 --d-model 256 --layers 4 --minibatch 1024 `
  --lr 6.0e-5 --ent-coef 0.012 `
  --shaping 0.0 --shaping-end-frac 0.0 `
  --snapshot-interval 5 --eval-interval 10 --eval-episodes 64 `
  --save-dir $dst 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Stage 2 (501->1000) failed with exit code $LASTEXITCODE" }
Copy-Item "$dst\latest_6v6.pt" "$dst\upd1000_6v6.pt" -Force

"=== [Final Benchmark] 5-Way 6v6 Benchmark at upd 1000 ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py -u benchmark_4way.py `
  --ckpt "$src\latest_6v6.pt" `
  --bc-ckpt "$dst\best_6v6.pt" `
  --games-full 64 --games-overlap 0 `
  --workers 24 --envs-per-worker 4 `
  --out "$dst\benchmark_5way_upd1000.json" 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Final benchmark failed with exit code $LASTEXITCODE" }

"=== BC->PPO 1000 UPDATES (32.77M STEPS) + BENCHMARKS ALL COMPLETED ===" | Out-File -FilePath $log -Append -Encoding utf8
