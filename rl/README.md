# Seer Fight Lab — RL Pipeline, BP Optimizer & Live Advisor

1v1–6v6 reinforcement learning, game-theoretic distillation, online SM-MCTS flywheel, competitive 12-Ban-3-Pick-6 BP / bag optimization, bilevel build co-evolution, and real-time decision assistance for **Seer Fight Lab**.

Architecture inspired by **Pokémon Showdown (`poke-env` + `Metamon`)**, **AlphaDefect** (engine-computed deterministic action consequences + Entity Token Transformer), **AlphaStar** (MaskablePPO + Permanent PFSP League Self-Play), and **DeepNash / R-NaD** (moving KL regularization toward a periodically refreshed anchor policy).

---

## Pretrained Release Models (V7 R6 800)

The repository does not commit `.pt` / `.onnx` weights to Git history. Latest checkpoints trained via self-play flywheel + `mcts_fast` distillation (from PPO `e800` / `u800` anchors) are published on **[GitHub Releases (`v7-r6-800`)](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v7-r6-800)**:

| Mode | Release Asset | Default Auto-Discovery Path | H2H vs PPO e800/u800 (1024g) | Core Score (Teacher / Teacher-d1 / Heuristic / PeakScript, 256g) |
|---|---|---|---|---|
| `sports` (竞技) | `flywheel_r6_sports_bc_6v6.pt` | `rl/checkpoints_v6_67p/sports/champion_6v6.pt` | **52.98%** (483W/119D/422L) | 54.30% / 53.52% / 87.11% / 94.92% |
| `wild` (狂野) | `flywheel_r6_wild_bc_6v6.pt` | `rl/checkpoints_v6_67p/wild/champion_6v6.pt` | **50.83%** (471W/99D/454L) | 50.00% / 52.73% / 82.03% / 93.75% |

- Model architecture: `SeerEntityTransformer` (`d_model=256`, `layers=4`, `nhead=8`, `dim_feedforward=1024`, `history_len=6`, `history_dim=20`).
- Checkpoint input dims: `global=42, fighter=163, action=34`, `monster_vocab_size=77`, `move_vocab_size=381`. Newer `encoder.mjs` outputs (`46 / 171 / 34`) are automatically sliced and aligned by `adapt_obs_batch()` in `capture_translator.py`.

---

## External Prerequisites for Live Overlay

Running `overlay_advisor.py` (or `启动AI悬浮窗.cmd`) requires three external inputs not bundled inside the source tree:

1. **Local decoded game data (`client-decoded/*.json`)** — Configure via `SEER_DATA_DIR` (any folder name) or place under `./data/` (sibling `../seer-data-lab/` is only a local fallback). Required by `translate.mjs` → `observed-replay.mjs`.
2. **Model checkpoint(s)** — Download `v7-r6-800` from [Releases](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v7-r6-800) into the default paths above, or pass `--ckpt` (and optional `--wild-ckpt`).
3. **Live battle snapshot stream (live mode only)** — Reads NDJSON battle snapshots over TCP from `127.0.0.1:17788` (configurable via `--host` / `--port`). The capture client is not part of this public repository. For offline verification without a capture client, use `--replay battle_*.json`.

---

## Architecture Overview

### 1. Environment Bridge & Observation Encoding
- **[roster.mjs](roster.mjs)** & **[builds.mjs](builds.mjs)** — Loads the **76-monster Peak meta roster** (`simulator/meta-top20.json`: 38 core slots [including 3 ban slots kept in core] + 38 sparring spirits, `#3311`/`#13311` mutually exclusive), dense `monsterVocab` / `moveVocab` indices, and per-monster archetype/build pools.
- **[encoder.mjs](encoder.mjs)** — Entity-Token observation encoder supporting `teamSize = 1..6` and both `oracle` and `live` (fog-of-war) modes (49-round cap):
  - `global [46]` (legacy checkpoint dim `42` supported): round progress, remaining rounds, challenger identity, active HP & speed ratios, team alive counts/HP, forced-switch phase flags, rule/environment/BP context, and turn telemetry.
  - `fighters [2*K, 171]` + `fighter_ids [2*K]` (legacy `163` supported): all self & foe team slots (active flag, HP/maxHP, shields/barriers, panel stats, 6 stat stages, guards/auras, all 39 modeled abnormal status channels, soul/counter states, equipment/resistance features, and BP slot embeddings).
  - `actions [7 or 7+K, 34]` + `move_ids` + `mask`: 4 regular moves + 5th move + HP/PP potions + (in team mode) `K` **slot-bound switch candidates** with pre-computed switch-in type matchup, damage preview, and defensive risk features.
  - `history [H=6, 20]` + `history_ids [H=6, 4]`: rolling 6-turn public combat history (including skill-fail/miss channels).
- **[live-memory.mjs](live-memory.mjs)** — Real-battle fog-of-war tracker for `--obs-mode live`. Persists only legally observable information (revealed opponent slots, last-seen HP/maxHP, revealed moves, equal-priority speed comparisons, and public neutral baseline stats without leaking hidden builds).
- **[bridge.mjs](bridge.mjs)** & **[env.py](env.py)** — High-throughput vectorized headless Node.js NDJSON stdio bridge (`--envs N --team-size K --obs-mode live|oracle`) wrapped by multi-process `SeerVecEnv`.

### 2. Policy Network, Online Search & Training Pipeline
- **[model.py](model.py)** — Pre-Norm `SeerEntityTransformer` (`d_model=256`, `layers=4`, `heads=8`, `4x FFN`) over dynamic fighter, action, and `H=6` history tokens, with slot-bound switch scoring, Candidate Scoring Policy Head, Global Value Head, backward-compatible checkpoint adapter, and ONNX export.
- **[online_search.mjs](online_search.mjs)** / **[online_mcts.mjs](online_mcts.mjs)** / **[search_engine.py](search_engine.py)** — Unified online FOW search engine (`off`, `1ply`, `mcts_fast`, `mcts`, `mcts_deep`, etc.; HUD defaults to `mcts_fast`).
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

# Offline battle JSON replay (no capture client required)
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
