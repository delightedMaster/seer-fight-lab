$ErrorActionPreference = "Stop"
Set-Location "D:\seer-fight-lab\rl"
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"
$py = "D:\conda_envs\academic\python.exe"
$log = "D:\seer-fight-lab\rl\train_30p_6v6_coevolve_long.log"
$ck = "checkpoints_30p_6v6_sports"

"=== [Stage 5] 30-Pet Long Continuation (upd 261 -> 410, build_profile_final) ===" | Out-File -FilePath $log -Encoding utf8
& $py train.py `
  --team-size 6 --rule-mode sports --build-mode random `
  --build-profile "$ck\build_profile_final.json" `
  --resume "$ck\latest_6v6.pt" `
  --workers 24 --envs-per-worker 16 --rollout-steps 64 `
  --updates 410 --d-model 256 --layers 4 --minibatch 512 `
  --lr 2.2e-4 --ent-coef 0.015 `
  --eval-interval 10 --eval-episodes 64 `
  --save-dir $ck 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Stage 5 failed with exit code $LASTEXITCODE" }
Copy-Item "$ck\latest_6v6.pt" "$ck\upd410_6v6.pt" -Force

"=== [Stage 6] Outer Build Co-Evolution Round 3 (1536 full 6v6 RL games) ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py evolve_builds.py `
  --games 1536 --workers 24 --envs-per-worker 16 --rule-mode sports `
  --checkpoint "$ck\latest_6v6.pt" `
  --out "$ck\build_profile_r3.json" --seed 20261208 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Stage 6 failed with exit code $LASTEXITCODE" }

"=== [Stage 7] 30-Pet Long Continuation (upd 411 -> 560, build_profile_r3) ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py train.py `
  --team-size 6 --rule-mode sports --build-mode random `
  --build-profile "$ck\build_profile_r3.json" `
  --resume "$ck\latest_6v6.pt" `
  --workers 24 --envs-per-worker 16 --rollout-steps 64 `
  --updates 560 --d-model 256 --layers 4 --minibatch 512 `
  --lr 1.8e-4 --ent-coef 0.012 `
  --eval-interval 10 --eval-episodes 64 `
  --save-dir $ck 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Stage 7 failed with exit code $LASTEXITCODE" }
Copy-Item "$ck\latest_6v6.pt" "$ck\upd560_6v6.pt" -Force

"=== [Stage 8] Final Large-Sample Build Co-Evolution (2560 full 6v6 RL games) ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py evolve_builds.py `
  --games 2560 --workers 24 --envs-per-worker 16 --rule-mode sports `
  --checkpoint "$ck\latest_6v6.pt" `
  --out "$ck\build_profile_r4_final.json" --seed 20261209 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Stage 8 failed with exit code $LASTEXITCODE" }

"=== LONG CONTINUATION ALL 4 STAGES COMPLETED ===" | Out-File -FilePath $log -Append -Encoding utf8
