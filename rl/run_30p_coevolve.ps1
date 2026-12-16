$env:PYTHONUTF8 = "1"
$Log = "D:\seer-fight-lab\rl\train_30p_6v6_coevolve.log"
$Py = "D:\conda_envs\academic\python.exe"
$SaveDir = "checkpoints_30p_6v6_sports"
Set-Location "D:\seer-fight-lab\rl"

"=== [Stage 1] 30-Pet Build-Aware 6v6 RL (upd 1 -> 160, uniform build mixture) ===" | Out-File -FilePath $Log -Encoding utf8
& $Py -u train.py `
  --team-size 6 --rule-mode sports --build-mode random `
  --workers 24 --envs-per-worker 16 --rollout-steps 64 `
  --updates 160 --minibatch 1024 --ppo-epochs 4 `
  --d-model 256 --layers 4 --lr 3e-4 --ent-coef 0.025 --shaping 0.06 `
  --snapshot-interval 10 --eval-interval 10 --eval-episodes 64 `
  --save-dir $SaveDir `
  *>&1 | Out-File -FilePath $Log -Append -Encoding utf8

"=== [Stage 2] Outer Build Co-Evolution Round 1 (384 full 6v6 RL games) ===" | Out-File -FilePath $Log -Append -Encoding utf8
& $Py -u evolve_builds.py `
  --games 384 --workers 16 --envs-per-worker 16 --rule-mode sports `
  --checkpoint "$SaveDir\best_6v6.pt" `
  --out "$SaveDir\build_profile_r1.json" `
  *>&1 | Out-File -FilePath $Log -Append -Encoding utf8

"=== [Stage 3] 30-Pet Build-Aware 6v6 RL (upd 161 -> 260, evolved build profile R1) ===" | Out-File -FilePath $Log -Append -Encoding utf8
& $Py -u train.py `
  --team-size 6 --rule-mode sports --build-mode random `
  --build-profile "$SaveDir\build_profile_r1.json" `
  --workers 24 --envs-per-worker 16 --rollout-steps 64 `
  --updates 260 --minibatch 1024 --ppo-epochs 4 `
  --d-model 256 --layers 4 --lr 2e-4 --ent-coef 0.02 --shaping 0.06 `
  --snapshot-interval 10 --eval-interval 10 --eval-episodes 64 `
  --save-dir $SaveDir `
  --resume "$SaveDir\latest_6v6.pt" `
  *>&1 | Out-File -FilePath $Log -Append -Encoding utf8

"=== [Stage 4] Final Outer Build Co-Evolution (640 full 6v6 RL games) ===" | Out-File -FilePath $Log -Append -Encoding utf8
& $Py -u evolve_builds.py `
  --games 640 --workers 16 --envs-per-worker 16 --rule-mode sports `
  --checkpoint "$SaveDir\best_6v6.pt" `
  --out "$SaveDir\build_profile_final.json" `
  *>&1 | Out-File -FilePath $Log -Append -Encoding utf8

"=== ALL 4 STAGES COMPLETED ===" | Out-File -FilePath $Log -Append -Encoding utf8
