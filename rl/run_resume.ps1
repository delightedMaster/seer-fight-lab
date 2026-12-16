$env:PYTHONUTF8 = "1"
Set-Location "D:\seer-fight-lab\rl"
& "D:\conda_envs\academic\python.exe" -u train.py `
  --team-size 6 --rule-mode sports `
  --workers 24 --envs-per-worker 16 --rollout-steps 64 `
  --updates 200 --minibatch 1024 --ppo-epochs 4 `
  --d-model 192 --layers 4 --lr 3e-4 --ent-coef 0.025 --shaping 0.06 `
  --snapshot-interval 10 --eval-interval 10 --eval-episodes 64 `
  --save-dir checkpoints_20p_6v6_sports `
  --resume checkpoints_20p_6v6_sports/latest_6v6.pt `
  *>&1 | Out-File -FilePath "D:\seer-fight-lab\rl\train_20p_6v6_resume.log" -Encoding utf8
