<#
.SYNOPSIS
  V6 Shared-Trunk + Dual-Branch (Sports 400 upd & Wild 400 upd) LIVE 6v6 Pipeline for C70 (Resumable & Stderr-Safe):
    Stage 1 (Shared 67-Pet resist_only Trunk):
      Step 0:   Preflight check (67p sports & wild-pool.json splits, resist_only, HISTORY_DIM=20)
      Step 1a:  Collect 100k LIVE Teacher samples (sports, resist_only, core_vs_sparring)
      Step 1b:  Collect 100k LIVE Teacher samples (wild,   resist_only, core_vs_sparring)
      Step 2:   Train 200k Shared BC-Mid (warm-started from V5.1/V5 champion if present)
      Step 3a:  Collect 100k LIVE DAgger samples (sports, resist_only, core_vs_sparring)
      Step 3b:  Collect 100k LIVE DAgger samples (wild,   resist_only, core_vs_sparring)
      Step 4:   Train 400k Shared V6 Trunk (shared/bc_v6_shared_400k.pt)

    Stage 2A (Branch A — V6-Sports, 400 upd):
      Step 5a:  Outer resist_only build/resistance co-evolution (sports, 640g, using shared BC trunk)
      Step 5b:  Dual-Pool LIVE PPO 400 updates (sports, resist_only, PFSP + Moving KL + DoubleBuf + AsyncEval)
      Step 5c:  Milestone Sweep -> sports/champion_6v6.pt
      Step 5d:  Final 128g Core + 64g Sparring Benchmark (sports)

    Stage 2B (Branch B — V6-Wild, 400 upd):
      Step 6a:  Outer resist_only build/resistance co-evolution (wild, 640g, using shared BC trunk)
      Step 6b:  Dual-Pool LIVE PPO 400 updates (wild, resist_only, boosted peak_script sparring)
      Step 6c:  Milestone Sweep -> wild/champion_6v6.pt
      Step 6d:  Final 128g Core + 64g Sparring Benchmark (wild)
#>
param(
  [ValidateSet("all", "shared", "sports", "wild")]
  [string]$Branch = "all",
  [int]$SportsUpdates = 400,
  [int]$WildUpdates = 400,
  [string]$SaveRoot = "checkpoints_v6_67p",
  [string]$WarmStartCkpt = "",
  [int]$TeacherPerMode = 100000,
  [int]$DaggerPerMode = 100000,
  [int]$EvolveGames = 640,
  [int]$CollectWorkers = 40,
  [int]$TrainWorkers = 32,
  [int]$EvalWorkers = 4,
  [int]$DModel = 256,
  [int]$Layers = 4,
  [int]$NHead = 8,
  [int]$FFMult = 4,
  [double]$CollectSparringRate = 0.45,
  [double]$SportsRlSparringRate = 0.40,
  [double]$WildRlSparringRate = 0.45,
  [int]$SparringMax = 2
)

$ErrorActionPreference = "Continue"
$rlDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $rlDir
$env:PYTHONUTF8 = "1"
$env:PYTHONUNBUFFERED = "1"

if ($env:SEER_PYTHON -and (Test-Path $env:SEER_PYTHON)) {
  $py = $env:SEER_PYTHON
} elseif (Test-Path (Join-Path $rlDir ".venv\Scripts\python.exe")) {
  $py = Join-Path $rlDir ".venv\Scripts\python.exe"
} else {
  $py = (Get-Command python).Source
}

$rootDir = if ([System.IO.Path]::IsPathRooted($SaveRoot)) { $SaveRoot } else { Join-Path $rlDir $SaveRoot }
$sharedDir = Join-Path $rootDir "shared"
$sportsDir = Join-Path $rootDir "sports"
$wildDir = Join-Path $rootDir "wild"
New-Item -ItemType Directory -Force -Path $rootDir, $sharedDir, $sportsDir, $wildDir | Out-Null

$log = Join-Path $rootDir "v6_pipeline.log"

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

function Test-DatasetComplete([string]$npzPath, [int]$minSamples) {
  if (-not (Test-Path $npzPath)) { return $false }
  $checkCode = "import json, numpy as np, sys; d=np.load(sys.argv[1], allow_pickle=False); m=json.loads(str(d['meta_json'])); n=int(m.get('num_samples', d['global_feat'].shape[0])); h=int(m.get('dims',{}).get('history',0)); bm=m.get('build_mode',''); d.close(); sys.exit(0 if (n >= int(sys.argv[2]) and h == 20 and bm == 'resist_only') else 1)"
  & $py -c $checkCode $npzPath $minSamples 2>$null
  return ($LASTEXITCODE -eq 0)
}

# Resolve optional warm-start checkpoint for BC trunk (V5.1 -> V5 fallback)
$initCkptArg = ""
$initCkptResolved = ""
if ($WarmStartCkpt -and (Test-Path $WarmStartCkpt)) {
  $initCkptResolved = $WarmStartCkpt
} else {
  foreach ($cand in @(
    (Join-Path $rlDir "checkpoints_v5_refresh_300upd\champion_6v6.pt"),
    (Join-Path $rlDir "checkpoints_45p_6v6_v5_dualpool\champion_6v6.pt")
  )) {
    if (Test-Path $cand) {
      $initCkptResolved = $cand
      break
    }
  }
}
if ($initCkptResolved) {
  $initCkptArg = "--init-ckpt `"$initCkptResolved`""
}

$tTag = "{0}k" -f [int]([Math]::Round($TeacherPerMode / 1000.0))
$dTag = "{0}k" -f [int]([Math]::Round($DaggerPerMode / 1000.0))
$midTag = "{0}k" -f [int]([Math]::Round(($TeacherPerMode * 2) / 1000.0))
$fullTag = "{0}k" -f [int]([Math]::Round((($TeacherPerMode + $DaggerPerMode) * 2) / 1000.0))

$tSportsNpz = Join-Path $sharedDir "teacher_sports_$tTag.npz"
$tWildNpz   = Join-Path $sharedDir "teacher_wild_$tTag.npz"
$bcMidPt    = Join-Path $sharedDir "bc_v6_shared_${midTag}_mid.pt"
$dSportsNpz = Join-Path $sharedDir "dagger_sports_$dTag.npz"
$dWildNpz   = Join-Path $sharedDir "dagger_wild_$dTag.npz"
$bcFullPt   = Join-Path $sharedDir "bc_v6_shared_$fullTag.pt"

$sportsProfile = Join-Path $sportsDir "build_profile_sports.json"
$wildProfile   = Join-Path $wildDir "build_profile_wild.json"

Log-Line "================================================================================"
Log-Line "=== [V6 Shared 67-Pet resist_only Trunk -> Forked Sports($SportsUpdates) & Wild($WildUpdates)] ==="
Log-Line "=== Host=$env:COMPUTERNAME | Python=$py | Branch=$Branch | SaveRoot=$rootDir ==="
Log-Line "=== Arch: d=$DModel L=$Layers h=$NHead ff=${FFMult}x | BuildMode=resist_only ==="
Log-Line "=== Data: Teacher(${TeacherPerMode}x2) + DAgger(${DaggerPerMode}x2) = $(($TeacherPerMode+$DaggerPerMode)*2) ==="
Log-Line "=== WarmStart: $(if ($initCkptResolved) { $initCkptResolved } else { 'none (from scratch)' }) ==="
Log-Line "=== Start Time: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="

# Step 0: Preflight check for BOTH sports and wild (verifies 67p, wild-pool.json 30+37, resist_only, HISTORY_DIM=20)
$preflightOneLine = "import sys; from env import SeerVecEnv; es=SeerVecEnv(num_workers=1,envs_per_worker=1,team_size=6,rule_mode='sports',build_mode='resist_only',obs_mode='live',pool_mode='core_vs_sparring'); ew=SeerVecEnv(num_workers=1,envs_per_worker=1,team_size=6,rule_mode='wild',build_mode='resist_only',obs_mode='live',pool_mode='core_vs_sparring'); sb=[r['id'] for r in es.roster if r.get('limit')=='ban']; sc=[i for i in es.core_indices if es.roster[i].get('limit')!='ban']; print('[preflight/sports] READY=%d core=%d(active=%d,ban=%d) spar=%d build=%s moves=%d dims=%s' % (len(es.roster),len(es.core_indices),len(sc),len(sb),len(es.sparring_indices),es.info.get('build_mode'),es.move_vocab_size-1,es.dims)); print('[preflight/wild]   READY=%d core=%d spar=%d pool_file=%s build=%s moves=%d' % (len(ew.roster),len(ew.core_indices),len(ew.sparring_indices),ew.info.get('pool_file'),ew.info.get('build_mode'),ew.move_vocab_size-1)); ok=(es.dims.get('history')==20 and es.info.get('build_mode')=='resist_only' and ew.info.get('build_mode')=='resist_only' and len(es.roster)==len(ew.roster) and es.monster_vocab_size==ew.monster_vocab_size and es.move_vocab_size==ew.move_vocab_size and len(ew.core_indices)==30 and len(ew.sparring_indices)>0); es.close(); ew.close(); sys.exit(0 if ok else 2)"
Run-Step "Step 0: Preflight Sports + Wild (67p, resist_only, wild-pool.json)" "`"$py`" -u -c `"$preflightOneLine`""

# ==============================================================================
# STAGE 1: SHARED 67-PET RESIST_ONLY TRUNK
# ==============================================================================
if ($Branch -in @("all", "shared") -or -not (Test-Path $bcFullPt)) {
  Remove-Item -Force -ErrorAction SilentlyContinue ($tSportsNpz -replace '\.npz$', '.tmp.npz')
  if (-not (Test-DatasetComplete $tSportsNpz $TeacherPerMode)) {
    Run-Step "Stage 1 / Step 1a: Collect $tTag SPORTS Teacher samples (resist_only)" `
      "`"$py`" -u collect_teacher_data.py --obs-mode live --rule-mode sports --build-mode resist_only --build-profile `"`" --pool-mode core_vs_sparring --sparring-rate $CollectSparringRate --sparring-max $SparringMax --target-samples $TeacherPerMode --save-every 25000 --workers $CollectWorkers --envs-per-worker 4 --team-size 6 --sample-prob 0.22 --out `"$tSportsNpz`""
  } else {
    Log-Line "=== [Step 1a] Skipped (complete dataset exists: $tSportsNpz) ==="
  }

  Remove-Item -Force -ErrorAction SilentlyContinue ($tWildNpz -replace '\.npz$', '.tmp.npz')
  if (-not (Test-DatasetComplete $tWildNpz $TeacherPerMode)) {
    Run-Step "Stage 1 / Step 1b: Collect $tTag WILD Teacher samples (resist_only, wild-pool.json)" `
      "`"$py`" -u collect_teacher_data.py --obs-mode live --rule-mode wild --build-mode resist_only --build-profile `"`" --pool-mode core_vs_sparring --sparring-rate $CollectSparringRate --sparring-max $SparringMax --target-samples $TeacherPerMode --save-every 25000 --workers $CollectWorkers --envs-per-worker 4 --team-size 6 --sample-prob 0.22 --out `"$tWildNpz`""
  } else {
    Log-Line "=== [Step 1b] Skipped (complete dataset exists: $tWildNpz) ==="
  }

  if (-not (Test-Path $bcMidPt)) {
    Run-Step "Stage 1 / Step 2: Train $midTag Shared BC-Mid ($bcMidPt)" `
      "`"$py`" -u train_bc.py --data `"$tSportsNpz`" `"$tWildNpz`" $initCkptArg --out `"$bcMidPt`" --d-model $DModel --layers $Layers --nhead $NHead --ff-mult $FFMult --epochs 40 --batch-size 512 --lr 4e-4 --dropout 0.15 --weight-decay 1e-2 --label-smoothing 0.05 --target-temp 1.15 --ent-bonus 0.03 --obs-noise 0.02 --early-stop-patience 10"
  } else {
    Log-Line "=== [Step 2] Skipped (already exists: $bcMidPt) ==="
  }

  Remove-Item -Force -ErrorAction SilentlyContinue ($dSportsNpz -replace '\.npz$', '.tmp.npz')
  if (-not (Test-DatasetComplete $dSportsNpz $DaggerPerMode)) {
    Run-Step "Stage 1 / Step 3a: Collect $dTag SPORTS DAgger samples (resist_only)" `
      "`"$py`" -u collect_dagger_data.py --obs-mode live --rule-mode sports --build-mode resist_only --build-profile `"`" --pool-mode core_vs_sparring --sparring-rate $CollectSparringRate --sparring-max $SparringMax --student-ckpt `"$bcMidPt`" --target-samples $DaggerPerMode --save-every 25000 --workers $CollectWorkers --envs-per-worker 4 --team-size 6 --dagger-beta 0.18 --student-sample-prob 0.20 --seed 20261231 --out `"$dSportsNpz`""
  } else {
    Log-Line "=== [Step 3a] Skipped (complete dataset exists: $dSportsNpz) ==="
  }

  Remove-Item -Force -ErrorAction SilentlyContinue ($dWildNpz -replace '\.npz$', '.tmp.npz')
  if (-not (Test-DatasetComplete $dWildNpz $DaggerPerMode)) {
    Run-Step "Stage 1 / Step 3b: Collect $dTag WILD DAgger samples (resist_only, wild-pool.json)" `
      "`"$py`" -u collect_dagger_data.py --obs-mode live --rule-mode wild --build-mode resist_only --build-profile `"`" --pool-mode core_vs_sparring --sparring-rate $CollectSparringRate --sparring-max $SparringMax --student-ckpt `"$bcMidPt`" --target-samples $DaggerPerMode --save-every 25000 --workers $CollectWorkers --envs-per-worker 4 --team-size 6 --dagger-beta 0.18 --student-sample-prob 0.20 --seed 20261232 --out `"$dWildNpz`""
  } else {
    Log-Line "=== [Step 3b] Skipped (complete dataset exists: $dWildNpz) ==="
  }

  if (-not (Test-Path $bcFullPt)) {
    Run-Step "Stage 1 / Step 4: Train $fullTag Shared V6 BC Trunk ($bcFullPt)" `
      "`"$py`" -u train_bc.py --data `"$tSportsNpz`" `"$tWildNpz`" `"$dSportsNpz`" `"$dWildNpz`" $initCkptArg --out `"$bcFullPt`" --d-model $DModel --layers $Layers --nhead $NHead --ff-mult $FFMult --epochs 45 --batch-size 512 --lr 4e-4 --dropout 0.15 --weight-decay 1e-2 --label-smoothing 0.05 --target-temp 1.15 --ent-bonus 0.03 --obs-noise 0.02 --early-stop-patience 10"
  } else {
    Log-Line "=== [Step 4] Skipped (already exists: $bcFullPt) ==="
  }
}

# ==============================================================================
# STAGE 2A: BRANCH A — V6-SPORTS (400 UPD)
# ==============================================================================
if ($Branch -in @("all", "sports")) {
  if (-not (Test-Path $sportsProfile)) {
    Run-Step "Branch A / Step 5a: Evolve SPORTS resistance/suit/title profile (resist_only, $EvolveGames games)" `
      "`"$py`" -u evolve_builds.py --rule-mode sports --build-mode resist_only --pool-mode core --games $EvolveGames --workers 16 --envs-per-worker 8 --checkpoint `"$bcFullPt`" --seed 20261241 --out `"$sportsProfile`""
  } else {
    Log-Line "=== [Step 5a] Skipped (already exists: $sportsProfile) ==="
  }

  $sportsFinal = Join-Path $sportsDir ("upd{0:D4}_6v6.pt" -f $SportsUpdates)
  if (-not (Test-Path $sportsFinal)) {
    if (Test-Path (Join-Path $sportsDir "latest_6v6.pt")) {
      $spResume = "--resume `"$(Join-Path $sportsDir 'latest_6v6.pt')`""
      Log-Line "=== [Step 5b] Auto-resuming SPORTS PPO from $sportsDir\latest_6v6.pt ==="
    } else {
      $spResume = "--resume `"$bcFullPt`" --reset-update"
    }
    Run-Step "Branch A / Step 5b: V6-Sports LIVE PPO ($SportsUpdates updates, resist_only)" `
      "`"$py`" -u train.py --obs-mode live --rule-mode sports --build-mode resist_only --build-profile `"$sportsProfile`" --pool-mode core_vs_sparring --sparring-rate $SportsRlSparringRate --sparring-max $SparringMax --team-size 6 $spResume --workers $TrainWorkers --envs-per-worker 16 --rollout-steps 64 --updates $SportsUpdates --d-model $DModel --layers $Layers --nhead $NHead --ff-mult $FFMult --minibatch 2048 --lr 1e-4 --clip-eps 0.15 --ent-coef 0.012 --kl-coef 0.015 --kl-refresh-every 80 --snapshot-interval 5 --league-pin-every 40 --league-max-recent 32 --league-max-pinned 64 --league-opps 4 --double-buffer --async-eval --eval-workers $EvalWorkers --shaping 0.25 --shaping-end-frac 0.30 --teacher-per-worker 1 --teacher-d1-per-worker 3 --peak-script-per-worker 1 --eval-interval 25 --save-milestone-every 50 --eval-episodes 64 --eval-teacher 64 --eval-sparring 64 --eval-sparring-bot teacher_d1 --save-dir `"$sportsDir`""
  } else {
    Log-Line "=== [Step 5b] Skipped (already exists: $sportsFinal) ==="
  }

  if (-not (Test-Path (Join-Path $sportsDir "champion_6v6.pt"))) {
    Run-Step "Branch A / Step 5c: V6-Sports Milestone Sweep -> sports/champion_6v6.pt" `
      "`"$py`" -u eval_milestones.py --dir `"$sportsDir`" --bc-ckpt `"$bcFullPt`" --obs-mode live --rule-mode sports --build-mode resist_only --build-profile `"$sportsProfile`" --pool-mode core_vs_sparring --sparring-max $SparringMax --games 128 --games-sparring 128 --sparring-bot teacher_d1 --workers 32 --envs-per-worker 4 --out `"$(Join-Path $sportsDir 'milestone_sweep_128g.json')`""
  } else {
    Log-Line "=== [Step 5c] Skipped (already exists: $sportsDir\champion_6v6.pt) ==="
  }

  if (-not (Test-Path (Join-Path $sportsDir "benchmark_5way_champion_128g.json"))) {
    Run-Step "Branch A / Step 5d: V6-Sports Final 128g Core + 128g Sparring Benchmark" `
      "`"$py`" -u benchmark_4way.py --obs-mode live --rule-mode sports --build-mode resist_only --build-profile `"$sportsProfile`" --pool-mode core_vs_sparring --sparring-max $SparringMax --ckpt `"$(Join-Path $sportsDir 'champion_6v6.pt')`" --bc-ckpt `"$bcFullPt`" --games-full 128 --games-sparring 128 --games-overlap 0 --workers 32 --envs-per-worker 4 --out `"$(Join-Path $sportsDir 'benchmark_5way_champion_128g.json')`""
  } else {
    Log-Line "=== [Step 5d] Skipped (already exists: $sportsDir\benchmark_5way_champion_128g.json) ==="
  }
}

# ==============================================================================
# STAGE 2B: BRANCH B — V6-WILD (400 UPD)
# ==============================================================================
if ($Branch -in @("all", "wild")) {
  if (-not (Test-Path $wildProfile)) {
    Run-Step "Branch B / Step 6a: Evolve WILD resistance/suit/title profile (resist_only, $EvolveGames games)" `
      "`"$py`" -u evolve_builds.py --rule-mode wild --build-mode resist_only --pool-mode core --games $EvolveGames --workers 16 --envs-per-worker 8 --checkpoint `"$bcFullPt`" --seed 20261251 --out `"$wildProfile`""
  } else {
    Log-Line "=== [Step 6a] Skipped (already exists: $wildProfile) ==="
  }

  $wildFinal = Join-Path $wildDir ("upd{0:D4}_6v6.pt" -f $WildUpdates)
  if (-not (Test-Path $wildFinal)) {
    if (Test-Path (Join-Path $wildDir "latest_6v6.pt")) {
      $wdResume = "--resume `"$(Join-Path $wildDir 'latest_6v6.pt')`""
      Log-Line "=== [Step 6b] Auto-resuming WILD PPO from $wildDir\latest_6v6.pt ==="
    } else {
      $wdResume = "--resume `"$bcFullPt`" --reset-update"
    }
    Run-Step "Branch B / Step 6b: V6-Wild LIVE PPO ($WildUpdates updates, resist_only, boosted peak_script)" `
      "`"$py`" -u train.py --obs-mode live --rule-mode wild --build-mode resist_only --build-profile `"$wildProfile`" --pool-mode core_vs_sparring --sparring-rate $WildRlSparringRate --sparring-max $SparringMax --team-size 6 $wdResume --workers $TrainWorkers --envs-per-worker 16 --rollout-steps 64 --updates $WildUpdates --d-model $DModel --layers $Layers --nhead $NHead --ff-mult $FFMult --minibatch 2048 --lr 1e-4 --clip-eps 0.15 --ent-coef 0.012 --kl-coef 0.015 --kl-refresh-every 80 --snapshot-interval 5 --league-pin-every 40 --league-max-recent 32 --league-max-pinned 64 --league-opps 4 --double-buffer --async-eval --eval-workers $EvalWorkers --shaping 0.25 --shaping-end-frac 0.30 --teacher-per-worker 1 --teacher-d1-per-worker 2 --peak-script-per-worker 2 --eval-interval 25 --save-milestone-every 50 --eval-episodes 64 --eval-teacher 64 --eval-sparring 64 --eval-sparring-bot teacher_d1 --save-dir `"$wildDir`""
  } else {
    Log-Line "=== [Step 6b] Skipped (already exists: $wildFinal) ==="
  }

  if (-not (Test-Path (Join-Path $wildDir "champion_6v6.pt"))) {
    Run-Step "Branch B / Step 6c: V6-Wild Milestone Sweep -> wild/champion_6v6.pt" `
      "`"$py`" -u eval_milestones.py --dir `"$wildDir`" --bc-ckpt `"$bcFullPt`" --obs-mode live --rule-mode wild --build-mode resist_only --build-profile `"$wildProfile`" --pool-mode core_vs_sparring --sparring-max $SparringMax --games 128 --games-sparring 128 --sparring-bot teacher_d1 --workers 32 --envs-per-worker 4 --out `"$(Join-Path $wildDir 'milestone_sweep_128g.json')`""
  } else {
    Log-Line "=== [Step 6c] Skipped (already exists: $wildDir\champion_6v6.pt) ==="
  }

  if (-not (Test-Path (Join-Path $wildDir "benchmark_5way_champion_128g.json"))) {
    Run-Step "Branch B / Step 6d: V6-Wild Final 128g Core + 128g Sparring Benchmark" `
      "`"$py`" -u benchmark_4way.py --obs-mode live --rule-mode wild --build-mode resist_only --build-profile `"$wildProfile`" --pool-mode core_vs_sparring --sparring-max $SparringMax --ckpt `"$(Join-Path $wildDir 'champion_6v6.pt')`" --bc-ckpt `"$bcFullPt`" --games-full 128 --games-sparring 128 --games-overlap 0 --workers 32 --envs-per-worker 4 --out `"$(Join-Path $wildDir 'benchmark_5way_champion_128g.json')`""
  } else {
    Log-Line "=== [Step 6d] Skipped (already exists: $wildDir\benchmark_5way_champion_128g.json) ==="
  }
}

Log-Line "=== ALL V6 PIPELINE STEPS COMPLETED ($Branch) AT $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ==="
