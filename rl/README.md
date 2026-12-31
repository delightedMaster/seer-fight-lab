# Seer Fight Lab — RL Pipeline, BP Optimizer & Live Advisor

1v1–6v6 reinforcement learning, game-theoretic distillation, online SM-MCTS flywheel, competitive 12-Ban-3-Pick-6 BP / bag optimization, bilevel build co-evolution, and real-time decision assistance for **Seer Fight Lab**.

Architecture inspired by **Pokémon Showdown (`poke-env` + `Metamon`)**, **AlphaDefect** (engine-computed deterministic action consequences + Entity Token Transformer), **AlphaStar** (MaskablePPO + Permanent PFSP League Self-Play), and **DeepNash / R-NaD** (moving KL regularization toward a periodically refreshed anchor policy).

---

## Pretrained Release Models (V9-Zero All-Core 24.5M & V8 Champion)

The repository does not commit `.pt` / `.onnx` weights to Git history. Pretrained checkpoints are published on GitHub Releases:

### 1. V9-Zero All-Core 24.5M — Latest ([`v9-zero-allcore-24p5m`](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v9-zero-allcore-24p5m))

Zero-teacher pure game-theoretic self-play (`obs_style=pure`, R-NaD + Permanent PFSP League + Privileged Critic Distillation) trained on all **76/76** READY Peak spirits (`pool_mode=all`, `build_mode=resist_only`, `GLOBAL_DIM=48`, `FIGHTER_DIM=183`, `ACTION_DIM=34`, V8 multi-head architecture):

| Release Asset | Role | Trained Games | Benchmark vs `V9-AllCore-17.0M` | Notes |
|---|---|---|---|---|
| `v9_zero_allcore_ext_24p5m_6v6.pt` | `sports` 最强 24.5M 权重 | 24,470,437 (`SP-Elo=9525`) | **+30.6 BT-Elo** (15k-game 6-model RR 5-0 sweep; 1,000g H2H **55.10%** Pure NN; 64g MCTS `v8_clean` **59.38% / `+65.9 Elo`**) | Unbeaten #1 across `17.0M/20.0M/21.5M/23.0M/24.5M/25.4M` |
| `bp_net_v9_allcore_24p5m_res_sports_6v6.pt` | `sports` 24.5M 残差 BP 网络 | 60,000 games | Held-out val: `BCE=0.6323`, `Brier=0.2050`, **`AUC=0.7095`**, `Acc=65.22%` | Lead-Aware **`AUC=0.7102`** (`Brier=0.2047`), Main-Effect Residual BP SetTransformer |

> Previous V9-Zero milestone release ([`v9-zero-allcore-17m`](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v9-zero-allcore-17m)) remains archived as the V9 benchmark anchor (`17.0M`: **79.50% / `+235.4 Elo`** Pure NN & **59.38% / `+65.9 Elo`** MCTS vs V8 Sports Champ; `15.9M`: **62.50% / `+88.7 Elo`** MCTS vs V8).

### 2. V8 Champion ([`v8-champion`](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v8-champion))

V8 multi-head architecture (WDL + Margin + Uncertainty + MLH + Q-aux, `obs_style=legacy`):

| Release Asset | Mode / Role | Notes |
|---|---|---|
| `v8_r2_sports_ppo_champion_6v6.pt` | `sports` (竞技 R2 PPO Sweetspot 冠军) | V8 sports champion & historical benchmark defender |
| `v8_r1_wild_bc_tuned_6v6.pt` | `wild` (狂野 R1 Flywheel BC) | V8 multi-head wild checkpoint |
| `bp_net_v8_6v6.pt` | 6v6 BP SetTransformer | Trained on 49,372 games |

### 3. Legacy Archive ([`v7-r6-800`](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v7-r6-800))

Earlier V7 R6 800 dual-mode checkpoints (`flywheel_r6_sports_bc_6v6.pt`, `flywheel_r6_wild_bc_6v6.pt`, dims `42 / 163 / 34`) remain archived for reference.

- Model architecture: `SeerEntityTransformer` (`d_model=256`, `layers=4`, `nhead=8`, `dim_feedforward=1024`, `history_len=6`, `history_dim=20`, `use_v8_heads=True` for V8/V9).
- `capture_translator.py` and `benchmark_v9_vs_v8.py` automatically detect checkpoint `obs_style` (`pure` vs `legacy`) and slice/align dimensions cleanly.

### Legacy Versions (V6 / V7 / V8) vs V9-Zero

| Aspect | V6 / V7 (`v7-r6-800`) | V8 (`v8-champion`) | V9-Zero (`v9-zero-allcore-24p5m`) |
|---|---|---|---|
| **Training Paradigm** | Teacher BC + DAgger + PBRS shaping + PPO + MCTS flywheel | V7 warm-start + Blunder Replay + PCR MCTS flywheel + short PPO Sweetspot | **Zero-teacher, zero-shaping (`shaping=0`) pure self-play** (24.5M+ games) with R-NaD (`kl_coef=0, rnad_eta=0.03`), Permanent PFSP League & adaptive target entropy |
| **Observation Style & Dims** | `legacy` (`42/163` → `46/171`), includes hand-crafted damage & switch heuristic scores | `legacy` (`46/171`), keeps hand-crafted heuristic prior channels | **`pure` (`48/183/34`)**: strips heuristic damage/switch priors, keeps exact type effectiveness, STAB, plugin hidden states & legally observable live facts |
| **Value & Auxiliary Heads** | Single policy + scalar value head | KataGo-style **5-head** (`WDL`, `Margin`, `Uncertainty`, `MLH`, `Q-aux`) | V8 multi-head backbone + **Privileged Critic distillation** (`privileged_critic`, `live_val_distill=0.5`) |
| **Spirit Pool** | `core_vs_sparring` (~38 core + 38 sparring) | `core_vs_sparring` (sparring build handicap) | **All-Core 76/76 spirits** (`simulator/sports-all-core-pool.json`, `pool_mode=all`, `build_mode=resist_only`) |
| **BP & Search** | 1v1 matchup matrix + `mcts_fast` | V8 BP SetTransformer + `mcts_v8_parallel` (6-core, belief weighting, Depth-1 eq, piKL-Hedge) | **Main-Effect Residual BP SetTransformer (`AUC=0.7095` / Lead-Aware `0.7102`)** + Pick-6 verify + 1-ply MCTS Lead Nash; compatible with `mcts_v8_parallel` & unpruned `pure_nash` |
| **Measured Strength** | Historical baseline | Best pre-Zero flywheel champion | `17.0M`: **79.50% Pure NN (`+235.4 Elo`)** vs V8; **`24.5M`**: further **`+30.6 BT-Elo` Pure NN** (15k-game RR 5-0) & **`+65.9 Elo` MCTS** over `17.0M` |

See [`docs/design/v8-mcts-first-architecture.md`](../docs/design/v8-mcts-first-architecture.md) and [`docs/design/v9-zero-flywheel-playbook.md`](../docs/design/v9-zero-flywheel-playbook.md) for full design rationale and ablation logs.

---

## External Prerequisites for Live Overlay

Running `overlay_advisor.py` (or `启动AI悬浮窗.cmd`) requires three external inputs not bundled inside the source tree:

1. **Local external data directory (`SEER_DATA_DIR` / `./data/`)** — User-supplied structured JSON files following the expected directory layout (sibling `../seer-data-lab/` is only a local fallback). Required by `translate.mjs` → `observed-replay.mjs`.
2. **Model checkpoint(s)** — Download `v9-zero-allcore-24p5m` (latest sports) and/or `v8-champion` from [Releases](https://github.com/delightedMaster/seer-fight-lab/releases), then pass `--ckpt` (and optional `--wild-ckpt`).
3. **Local battle snapshot stream (live mode only)** — Reads NDJSON battle snapshots over TCP from `127.0.0.1:17788` (configurable via `--host` / `--port`). Any external producer is outside this repository. For offline verification, use `--replay battle_*.json`.

---

## Architecture Overview

### 1. Environment Bridge & Observation Encoding
- **[roster.mjs](roster.mjs)** & **[builds.mjs](builds.mjs)** — Loads the **76-monster Peak meta roster** (`simulator/meta-top20.json`: 38 core slots [including 3 ban slots kept in core] + 38 sparring spirits, `#3311`/`#13311` mutually exclusive), dense `monsterVocab` / `moveVocab` indices, and per-monster archetype/build pools.
- **[encoder.mjs](encoder.mjs)** — Entity-Token observation encoder supporting `teamSize = 1..6`, `oracle` / `live` (fog-of-war) modes, and `pure` (V9-Zero) / `legacy` (V8/V7) observation styles (49-round cap):
  - `global [48]` (legacy checkpoint dims `46` / `42` supported): round progress, remaining rounds, challenger identity, active HP & speed ratios, team alive counts/HP, forced-switch phase flags, rule/environment/BP context, and turn telemetry.
  - `fighters [2*K, 183]` + `fighter_ids [2*K]` (legacy `171` / `163` supported): all self & foe team slots (active flag, HP/maxHP, shields/barriers, panel stats, 6 stat stages, guards/auras, all 39 modeled abnormal status channels, plugin-driven soul/counter states, equipment/resistance features, and BP slot embeddings).
  - `actions [7 or 7+K, 34]` + `move_ids` + `mask`: 4 regular moves + 5th move + HP/PP potions + (in team mode) `K` **slot-bound switch candidates** with pre-computed switch-in type matchup, damage preview, and defensive risk features.
  - `history [H=6, 20]` + `history_ids [H=6, 4]`: rolling 6-turn public combat history (including skill-fail/miss channels).
- **[live-memory.mjs](live-memory.mjs)** — Real-battle fog-of-war tracker for `--obs-mode live`. Persists only legally observable information (revealed opponent slots, last-seen HP/maxHP, revealed moves, equal-priority speed comparisons, and public neutral baseline stats without leaking hidden builds).
- **[bridge.mjs](bridge.mjs)** & **[env.py](env.py)** — High-throughput vectorized headless Node.js NDJSON stdio bridge (`--envs N --team-size K --obs-mode live|oracle`) wrapped by multi-process `SeerVecEnv`.

### 2. Policy Network, Online Search & Training Pipeline
- **[model.py](model.py)** — Pre-Norm `SeerEntityTransformer` (`d_model=256`, `layers=4`, `heads=8`, `4x FFN`) over dynamic fighter, action, and `H=6` history tokens, with slot-bound switch scoring, Candidate Scoring Policy Head, Global Value Head, backward-compatible checkpoint adapter, and ONNX export.
- **[online_search.mjs](online_search.mjs)** / **[online_mcts.mjs](online_mcts.mjs)** / **[search_engine.py](search_engine.py)** — Unified online FOW search engine (`off`, `1ply`, `mcts_fast`, `mcts`, `mcts_deep`, `mcts_parallel`, `mcts_v8`, `mcts_v8_parallel` [6-core / 12-world / 3600-sim with Bayesian belief weighting, Depth-1 equilibrium & piKL-Hedge], and `pure_nash`).
- **[teacher.mjs](teacher.mjs)** & **[teacher-batch-worker.mjs](teacher-batch-worker.mjs)** — Parallel 2-ply Nash game-theoretic teacher bot for 6v6 Peak battles.
- **[collect_teacher_data.py](collect_teacher_data.py)** / **[collect_dagger_data.py](collect_dagger_data.py)** / **[collect_alpha_flywheel.py](collect_alpha_flywheel.py)** / **[train_bc.py](train_bc.py)** — Distillation, DAgger, and iterative MCTS self-play flywheel data collection & BC training.
- **[train.py](train.py)** — MaskablePPO + GAE with Permanent PFSP League Pool, R-NaD Moving KL Regularization, Double-Buffer Rollout Collection, Async Evaluation, and zero-gradient masking on forced-switch wait turns.

### 3. BP Optimization, Build Co-Evolution & Benchmarking
- **[bp_engine.py](bp_engine.py)** & **[recommend_bag.py](recommend_bag.py)** — Competitive **12-Ban-3-Pick-6** optimizer and live BP advisor (`sports` rule: 限2 ≤ 2, 限3 ≤ 3; `wild`: unrestricted), solving simultaneous Ban-3 → Pick-6 → Lead Nash equilibria against `docs/meta-bp-7d.json`.
- **[recommend_team.py](recommend_team.py)** — 6v6 / 3v3 Team, Lead, and Counter-Pick recommender powered by trained RL policy/value checkpoints.
- **[screen_gems_1v1.mjs](screen_gems_1v1.mjs)** & **[evolve_builds.py](evolve_builds.py)** — 1v1 Skill Stone + Gem pre-screener (`loadout-presets-30p.json`) and outer-loop co-evolution optimizer (`build-profile-30p.json`).
- **[eval.py](eval.py)** / **[eval_milestones.py](eval_milestones.py)** / **[eval_monster_meta.py](eval_monster_meta.py)** / **[benchmark_4way.py](benchmark_4way.py)** — Mirrored-team / mirrored-seed evaluations against `random`, `greedy`, `heuristic`, `teacher`, and `peak_script`.

### 4. Real-Time Inference & Read-Only HUD Overlay
- **[advisor_config.py](advisor_config.py)** — Shared checkpoint & runtime path resolution (`sports` / `wild` dual-model auto-discovery).
- **[advise.py](advise.py)** — Low-latency CPU ONNX real-time move & switch advisor (1v1 through 6v6).
- **[translate.mjs](translate.mjs)** & **[capture_translator.py](capture_translator.py)** — Translates real battle JSON snapshots into `live` observation tensors (`LiveAdvisorEngine`, with automatic dimension slicing for legacy checkpoints).
- **[overlay_advisor.py](overlay_advisor.py)** — Non-focus-stealing topmost Windows HUD overlay (`启动AI悬浮窗.cmd`) displaying top move/switch recommendations, win probability, enemy resistances, buffs, and live BP advice.

---

## Quickstart

Requires **Node.js 18+**, **Python 3.11+** (managed with `uv`), and a compatible local data directory (`SEER_DATA_DIR` or `./data/`).

```bash
cd rl
uv sync
```

### 1. Train & Evaluate (Live 6v6 Pipeline)

```bash
# Collect teacher trajectories & train BC warm-start (optional, recommended for 6v6)
uv run python collect_teacher_data.py --obs-mode live --target-samples 100000 --workers 16 --out checkpoints/teacher_6v6.npz
uv run python train_bc.py --data checkpoints/teacher_6v6.npz --out checkpoints/bc_6v6.pt --d-model 256 --layers 4

# MaskablePPO + Permanent PFSP + R-NaD Moving KL + Async Eval
uv run python train.py \
  --team-size 6 --rule-mode sports --build-mode random --obs-mode live \
  --resume checkpoints/bc_6v6.pt \
  --workers 16 --envs-per-worker 8 --updates 200 \
  --d-model 256 --layers 4 --kl-coef 0.01 --kl-refresh-every 100 --async-eval

# Evaluate trained checkpoint
uv run python eval.py --ckpt checkpoints/best_6v6.pt --episodes 96
```

For full end-to-end Windows training orchestration scripts, see `run_c70_v4_h6_pipeline.ps1`, `run_c70_v5_dualpool_pipeline.ps1`, `run_c70_v6_pipeline.ps1`, and `run_c70_v65_breakthrough.ps1` (set `$env:SEER_PYTHON` if using a custom Python/Conda interpreter).

### 2. BP, Bag & Team Recommendations

```bash
# Optimize a legal 12-monster competitive sports bag
uv run python recommend_bag.py --mode optimize

# Live 12v12 Ban-3 -> Pick-6 -> Lead Nash solver
uv run python recommend_bag.py --mode bp --my-bag "精灵1,精灵2,..." --opp-bag "精灵A,精灵B,..."

# 6v6 / 3v3 Team & Counter-Pick recommendation from RL checkpoint
uv run python recommend_team.py --ckpt checkpoints_v6_67p/sports/champion_6v6.pt --team-size 6 --games 28
```

### 3. Real-Time Advisor & HUD Overlay

```bash
# CLI move/switch advice (ONNX)
uv run python advise.py --onnx checkpoints/policy_6v6.onnx \
  --a "柯尔霍德,艾夏拉,圣光灵神,伽玛星魂,乔列尼德,战之狂热·英卡洛斯" \
  --b "圣光灵神,柯尔霍德,艾夏拉,圣甲·盖亚,伽玛星魂,乔列尼德"

# Launch topmost overlay HUD (Windows; requires data + checkpoint + TCP 127.0.0.1:17788 snapshot stream)
uv run python overlay_advisor.py \
  --ckpt checkpoints_v6_67p/sports/champion_6v6.pt \
  --wild-ckpt checkpoints_v6_67p/wild/champion_6v6.pt

# Offline battle JSON replay (no live snapshot stream required)
uv run python overlay_advisor.py \
  --ckpt checkpoints_v6_67p/sports/champion_6v6.pt \
  --replay path/to/battle_*.json
```

### 4. Run RL Unit Tests

```bash
# Node.js RL bridge & encoder test (requires local data directory)
node --test rl/bridge.test.mjs

# Python RL test suite
uv run python -m unittest discover -s rl -p "test_*.py" -v
```
