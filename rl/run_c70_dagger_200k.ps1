$ErrorActionPreference = "Stop"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $rlDir
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"
$py = if ($env:SEER_PYTHON) { $env:SEER_PYTHON } elseif (Test-Path (Join-Path $rlDir ".venv\Scripts\python.exe")) { Join-Path $rlDir ".venv\Scripts\python.exe" } else { (Get-Command python).Source }
$ck = "checkpoints_30p_6v6_sports"
$log = Join-Path $rlDir "$ck\c70_dagger_200k.log"

"=== [Step 1] C70 DAgger R2 Collection (80,000 samples, 40w x 4e, student=bc_6v6_dagger1.pt) ===" | Out-File -FilePath $log -Encoding utf8
& $py -u collect_dagger_data.py `
  --student-ckpt "$ck/bc_6v6_dagger1.pt" `
  --target-samples 80000 `
  --save-every 20000 `
  --workers 40 `
  --envs-per-worker 4 `
  --dagger-beta 0.15 `
  --student-sample-prob 0.20 `
  --seed 20261209 `
  --out "$ck/dagger_r2_c70_6v6.npz" 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "DAgger R2 collection failed with exit code $LASTEXITCODE" }

"=== [Step 2] C70 Regularized & Entropy-Preserved 200k BC Training (bc_6v6_200k.pt) ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py -u train_bc.py `
  --data "$ck/teacher_dataset_6v6.npz" "$ck/dagger_r1_6v6.npz" "$ck/dagger_r2_c70_6v6.npz" `
  --out "$ck/bc_6v6_200k.pt" `
  --epochs 45 `
  --batch-size 512 `
  --lr 5e-4 `
  --dropout 0.15 `
  --weight-decay 1e-2 `
  --label-smoothing 0.05 `
  --target-temp 1.15 `
  --ent-bonus 0.03 `
  --obs-noise 0.02 `
  --early-stop-patience 10 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "200k BC training failed with exit code $LASTEXITCODE" }

"=== [Step 3] C70 5-Way 6v6 Benchmark (bc_6v6_200k.pt vs teacher / rl_260 / heuristic / peak_script) ===" | Out-File -FilePath $log -Append -Encoding utf8
& $py -u benchmark_4way.py `
  --bc-ckpt "$ck/bc_6v6_200k.pt" `
  --games-full 64 `
  --games-overlap 0 `
  --workers 24 `
  --envs-per-worker 4 `
  --out "$ck/benchmark_5way_200k.json" 2>&1 | Out-File -FilePath $log -Append -Encoding utf8
if ($LASTEXITCODE -ne 0) { throw "Benchmark failed with exit code $LASTEXITCODE" }

"=== C70 200K DAGGER + ENTROPY-PRESERVED BC + BENCHMARK ALL COMPLETED ===" | Out-File -FilePath $log -Append -Encoding utf8
