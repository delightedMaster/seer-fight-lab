$ErrorActionPreference = "Stop"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $rlDir
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"
$py = if ($env:SEER_PYTHON) { $env:SEER_PYTHON } elseif (Test-Path (Join-Path $rlDir ".venv\Scripts\python.exe")) { Join-Path $rlDir ".venv\Scripts\python.exe" } else { (Get-Command python).Source }
$src = "checkpoints_30p_6v6_sports"
$oldBest = "checkpoints_30p_6v6_bc_ppo\best_upd500_6v6.pt"
$dst = "checkpoints_30p_6v6_live_v2"
New-Item -ItemType Directory -Force -Path $dst | Out-Null
$log = Join-Path (Resolve-Path $dst).Path "live_v2_polish.log"

"=== [Live v2 Polish] Warm-start from 63.09% live-capable $oldBest (14->24, 82->90 zero-pad) ===" | Out-File -FilePath $log -Encoding utf8
"=== Config: obs_mode=live, 500 updates, lr=7e-5->1.4e-5, ent=0.008->0.0024, clip=0.15, kl=0.0, pbrs=0.10->0@20%, eval_teacher=64 ===" | Out-File -FilePath $log -Append -Encoding utf8

& $py -u train.py `
  --obs-mode live `
  --team-size 6 --rule-mode sports --build-mode random `
  --build-profile "$src\build_profile_final.json" `
  --resume $oldBest `
  --reset-update `
  --workers 32 --envs-per-worker 16 --rollout-steps 64 `
  --updates 500 --d-model 256 --layers 4 --minibatch 1024 `
  --lr 7e-5 --clip-eps 0.15 --ent-coef 0.008 --kl-coef 0.0 `
  --shaping 0.10 --shaping-end-frac 0.20 `
  --teacher-per-worker 1 --teacher-d1-per-worker 3 --peak-script-per-worker 1 `
  --snapshot-interval 5 --eval-interval 20 --eval-episodes 64 --eval-teacher 64 `
  --save-dir $dst 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Live v2 Polish PPO failed with exit code $LASTEXITCODE" }
Copy-Item "$dst\latest_6v6.pt" "$dst\upd500_live_v2_6v6.pt" -Force

"=== [Final 128-Game Live Benchmark] live_v2 best_6v6.pt vs old best_upd500 / teacher / heuristic / peak_script (obs_mode=live) ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py -u benchmark_4way.py `
  --obs-mode live `
  --ckpt $oldBest `
  --bc-ckpt "$dst\best_6v6.pt" `
  --games-full 128 --games-overlap 0 `
  --workers 24 --envs-per-worker 4 `
  --out "$dst\benchmark_5way_live_v2_128g.json" 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Final 128-game live benchmark failed with exit code $LASTEXITCODE" }

"=== C70 LIVE V2 POLISH (500 UPD) + 128-GAME LIVE BENCHMARK ALL COMPLETED ===" | Out-File -FilePath $log -Append -Encoding utf8
