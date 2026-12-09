# Seer Fight Lab — RL Pipeline, BP Optimizer & Live Advisor

1v1–6v6 reinforcement learning, game-theoretic distillation, competitive 12-Ban-3-Pick-6 BP / bag optimization, bilevel build co-evolution, and sub-5ms ONNX real-time decision assistance for **Seer Fight Lab**.

Architecture inspired by **Pokémon Showdown (`poke-env` + `Metamon`)**, **AlphaDefect** (engine-computed deterministic action consequences + Entity Token Transformer), **AlphaStar** (MaskablePPO + Permanent PFSP League Self-Play), and **DeepNash / R-NaD** (moving KL regularization toward a periodically refreshed anchor policy).

---

## Architecture Overview (V4)

### 1. Environment Bridge & Observation Encoding
- **[roster.mjs](roster.mjs)** & **[builds.mjs](builds.mjs)** — Loads the **37-monster Peak meta roster** (`simulator/meta-top20.json`, 36 unique spirits + `#13311` SP mutually exclusive with `#3311`), dense `monsterVocab` / `moveVocab` indices, and per-monster archetype/build pools (`atk_spd`, `atk_hp`, `hp_spd`, `bulk`, `press_def`, `star_bulk`, etc.).
- **[encoder.mjs](encoder.mjs)** — V4 Entity-Token observation encoder supporting `teamSize = 1..6` and both `oracle` and `live` (fog-of-war) modes:
  - `global [34]`: round progress, remaining rounds, challenger identity, active HP & speed ratios, team alive counts/HP, forced-switch phase flags, environment/BP context, and turn telemetry.
  - `fighters [2*K, 122]` + `fighter_ids [2*K]`: all self & foe team slots (active flag, HP/maxHP, shields/barriers, panel stats, 6 stat stages, guards/auras, 28 status channels, soul/counter states, equipment/resistance features, and BP slot embeddings).
  - `actions [7 or 7+K, 34]` + `move_ids` + `mask`: 4 regular moves + 5th move + HP/PP potions + (in team mode) `K` **slot-bound switch candidates** with pre-computed switch-in type matchup, damage preview, and defensive risk features.
  - `history [H=6, 18]` + `history_ids [H=6, 4]`: rolling 6-turn public combat history (self/foe monster & move IDs, action kinds, turn order, equal-priority speed race outcomes, damage ratios, and switch events).
- **[live-memory.mjs](live-memory.mjs)** — Real-battle fog-of-war tracker for `--obs-mode live`. Persists only legally observable information (revealed opponent slots, last-seen HP/maxHP, revealed moves, equal-priority speed comparisons, and public neutral baseline stats without leaking hidden builds).
- **[bridge.mjs](bridge.mjs)** & **[env.py](env.py)** — High-throughput vectorized headless Node.js NDJSON stdio bridge (`--envs N --team-size K --obs-mode live|oracle`) wrapped by multi-process `SeerVecEnv`.

### 2. Policy Network & Training Pipeline
- **[model.py](model.py)** — Pre-Norm `SeerEntityTransformer` (`d_model=256`, `layers=4`, `heads=8`, `4x FFN`) over dynamic fighter, action, and `H=6` history tokens, with slot-bound switch scoring, Candidate Scoring Policy Head, Global Value Head, backward-compatible checkpoint adapter, and ONNX export.
- **[teacher.mjs](teacher.mjs)** & **[teacher-batch-worker.mjs](teacher-batch-worker.mjs)** — Parallel 2-ply Nash game-theoretic teacher bot for 6v6 Peak battles.
- **[collect_teacher_data.py](collect_teacher_data.py)** / **[train_bc.py](train_bc.py)** / **[collect_dagger_data.py](collect_dagger_data.py)** — Asymmetric distillation pipeline: collect `live` fog-of-war observations paired with `teacher` expert targets → train BC student → iterative DAgger dataset aggregation.
- **[train.py](train.py)** — MaskablePPO + GAE with:
  - **Permanent PFSP League Pool** (symmetric self-play + prioritized fictitious self-play snapshots + curriculum bots),
  - **R-NaD Moving KL Regularization** (`--kl-coef`, `--kl-refresh-every`),
  - **Double-Buffer Rollout Collection & Async Evaluation** (`--async-eval`),
  - Zero-gradient masking on forced-switch wait turns.

### 3. BP Optimization, Build Co-Evolution & Benchmarking
- **[bp_engine.py](bp_engine.py)** & **[recommend_bag.py](recommend_bag.py)** — Competitive **12-Ban-3-Pick-6** optimizer and live BP advisor (`sports` rule: 限2 ≤ 2, 限3 ≤ 3; `wild`: unrestricted), solving simultaneous Ban-3 → Pick-6 → Lead Nash equilibria against real 7-day meta weightings (`docs/meta-bp-7d.json`).
- **[recommend_team.py](recommend_team.py)** — 6v6 / 3v3 Team, Lead, and Counter-Pick recommender powered by trained RL policy/value checkpoints.
- **[screen_gems_1v1.mjs](screen_gems_1v1.mjs)** & **[evolve_builds.py](evolve_builds.py)** — 1v1 Skill Stone + Gem pre-screener (`loadout-presets-30p.json`) and outer-loop co-evolution optimizer for Suits (`晨曦之星战甲` / `影翼裁决`), Titles (`神话` / `星光之旅` / `星光铸就者`), per-monster EV archetypes, and primary/secondary control resistances (`build-profile-30p.json`).
- **[eval.py](eval.py)** / **[eval_milestones.py](eval_milestones.py)** / **[eval_monster_meta.py](eval_monster_meta.py)** / **[benchmark_4way.py](benchmark_4way.py)** — Mirrored-team / mirrored-seed evaluations against `random`, `greedy`, `heuristic`, `teacher`, and optional local Peak scripts.

### 4. Real-Time Inference & Read-Only HUD Overlay
- **[advise.py](advise.py)** — Sub-5ms CPU ONNX real-time move & switch advisor (1v1 through 6v6).
- **[translate.mjs](translate.mjs)** & **[capture_translator.py](capture_translator.py)** — Translates real battle JSON snapshots into `live` V4 observation tensors (`LiveAdvisorEngine`).
- **[overlay_advisor.py](overlay_advisor.py)** — Non-focus-stealing topmost Windows HUD overlay (`启动AI悬浮窗.cmd`) connecting to a localhost read-only TCP snapshot stream (`127.0.0.1:17788`) to display top move/switch recommendations, win probability, enemy resistances, and buffs.

---

## Quickstart

Requires **Node.js 18+** and **Python 3.11+** (managed with `uv`).

```bash
cd rl
uv sync
```

### 1. Train & Evaluate (V4 Live 6v6 Pipeline)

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

For full end-to-end Windows training orchestration scripts, see `run_c70_v4_h6_pipeline.ps1` and `start_v4_c70_detached.ps1` (set `$env:SEER_PYTHON` if using a custom Python/Conda interpreter).

### 2. BP, Bag & Team Recommendations

```bash
# Optimize a legal 12-monster competitive sports bag
uv run python recommend_bag.py --mode optimize

# Live 12v12 Ban-3 -> Pick-6 -> Lead Nash solver
uv run python recommend_bag.py --mode bp --my-bag "精灵1,精灵2,..." --opp-bag "精灵A,精灵B,..."

# 6v6 / 3v3 Team & Counter-Pick recommendation from RL checkpoint
uv run python recommend_team.py --ckpt checkpoints/best_6v6.pt --team-size 6 --games 28
```

### 3. Real-Time ONNX Advisor & Read-Only HUD

```bash
# CLI move/switch advice
uv run python advise.py --onnx checkpoints/policy_6v6.onnx \
  --a "柯尔霍德,艾夏拉,圣光灵神,伽玛星魂,乔列尼德,战之狂热·英卡洛斯" \
  --b "圣光灵神,柯尔霍德,艾夏拉,圣甲·盖亚,伽玛星魂,乔列尼德"

# Launch read-only topmost overlay HUD (Windows)
uv run python overlay_advisor.py --ckpt checkpoints/best_6v6.pt
```

### 4. Run RL Unit Tests

```bash
# Node.js RL bridge & encoder test
node --test rl/bridge.test.mjs

# Python RL test suite (BP, build evolution, translator, V4 training, replay parser)
uv run python -m unittest discover -s rl -p "test_*.py" -v
```
