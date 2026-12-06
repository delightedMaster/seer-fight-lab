# Seer Fight Lab — RL Pipeline (1v1 through 6v6 + Team Recommender)

Reference architecture inspired by **Pokémon Showdown (`poke-env` + `Metamon`)**, **AlphaDefect** (engine-computed deterministic action consequences + Entity Token Transformer), and **AlphaStar / Shadowverse RL** (MaskablePPO + PFSP League Self-Play).

## Architecture

- **[roster.mjs](roster.mjs)** — Automatically loads every `READY` full-build monster from `simulator/meta-top20.json` and builds dense `monsterVocab` / `moveVocab` indices.
- **[encoder.mjs](encoder.mjs)** — Entity-Token observation encoder supporting `teamSize = 1..6`:
  - `global [14]`: round progress, remaining rounds, challenger flag, active HP diff, speed ratio, team alive ratios, team average HP, forced-switch phase flag, status flags.
  - `fighters [2*K, 64]` + `fighter_ids [2*K]`: all self & foe team slots (`is_active`, HP, shields, panel stats, 6 stages, 10 guards/auras, 28 statuses, 8 soul/counter features).
  - `actions [7 or 7+K, 34]` + `move_ids` + `mask`: 4 regular moves + fifth + HP/PP potions + (in team mode) `K` switch-to-slot candidates with pre-computed switch-in type matchup, OHKO, and defensive risk features.
- **[bridge.mjs](bridge.mjs)** — High-throughput vectorized headless Node.js NDJSON stdio bridge (`--envs N --team-size K`).
- **[env.py](env.py)** — Multi-process `SeerVecEnv` driving parallel Node workers.
- **[model.py](model.py)** — 4-layer Pre-Norm `SeerEntityTransformer` with dynamic `num_fighters` and `num_actions` axes + Candidate Scoring Policy Head + Global Value Head + ONNX export.
- **[train.py](train.py)** — MaskablePPO + GAE + PFSP League Pool (50% symmetric self-play + 30% PFSP snapshots + 20% curriculum bots; zero-gradient masking on forced-switch wait turns).
- **[eval.py](eval.py)** — Evaluates checkpoints against `random`, `greedy`, `heuristic` (and 1v1 `strategy.mjs` Regret-Matching Nash solver).
- **[advise.py](advise.py)** — Sub-5ms ONNX CPU real-time move & switch advisor (1v1 and 6v6).
- **[recommend_team.py](recommend_team.py)** — 6v6 / 3v3 **Team, Lead, and Counter-Pick Recommender** powered by the trained RL policy & value network (exact enumeration for small pools like 7-pick-6 / 7-pick-3, automatic 2-stage evolutionary search for 20–100 monsters).

## Quickstart

```powershell
cd rl
uv sync

# 1. Train 6v6 Entity Transformer (or --team-size 1 for 1v1)
.\.venv\Scripts\python.exe train.py --team-size 6 --workers 8 --envs-per-worker 16 --updates 80

# 2. Evaluate trained 6v6 model
.\.venv\Scripts\python.exe eval.py --ckpt checkpoints/best_6v6.pt --episodes 96

# 3. Real-time ONNX move/switch advice (6v6 or 1v1)
.\.venv\Scripts\python.exe advise.py --onnx checkpoints/policy_6v6.onnx --a "柯尔霍德,艾夏拉,圣光灵神,伽玛星魂,乔列尼德,战之狂热·英卡洛斯" --b "圣光灵神,柯尔霍德,艾夏拉,圣甲·盖亚,伽玛星魂,乔列尼德"

# 4. 6v6 / 3v3 Team & Lead Recommendation (and Counter-Pick BP mode)
.\.venv\Scripts\python.exe recommend_team.py --ckpt checkpoints/best_6v6.pt --team-size 6 --games 28
.\.venv\Scripts\python.exe recommend_team.py --ckpt checkpoints/best_6v6.pt --foe-team "柯尔霍德,圣光灵神,艾夏拉,伽玛星魂,乔列尼德,战之狂热·英卡洛斯"
```
