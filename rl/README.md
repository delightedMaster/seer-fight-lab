# Seer Fight Lab — 1v1 强化学习原型管线（6v6 就绪）

参考 **Pokémon Showdown AI（`poke-env` + `Metamon`）** 与 **AlphaDefect（Entity Transformer + 引擎预计算特征 + MaskablePPO）** 设计的离线强化学习训练与推理框架。

## 架构概览

1. **多进程无头 Node 仿真桥接（[bridge.mjs](bridge.mjs) + [env.py](env.py)）**
   - 每个 Node 进程同时维护 `N` 场战斗，Python 通过多进程并行管道一次性批量推进 `W × N` 局对局，避免逐局 HTTP 开销。
   - 精灵池由 [roster.mjs](roster.mjs) 自动从 [meta-top20.json](../simulator/meta-top20.json) 中加载所有 `READY` 满配精灵（当前首批 7 只；后续补完第 2、3 批后自动扩容至 20/100 只，无需改训练代码）。
2. **实体注意力编码（[encoder.mjs](encoder.mjs) + [model.py](model.py)）**
   - **Global Token (`12` 维)** + **Fighter Entity Tokens (`2 × 64` 维，6v6 时扩为 `12 × 64`)** + **Action Candidate Tokens (`7 × 32` 维，6v6 时扩为 `12 × 32`)**。
   - 每个动作 Token 注入引擎确定性预计算结果（属性克制、STAB、预计伤害占对手剩余血量比、能否斩杀、先手优势与技能语义标签）。
   - **Entity Transformer**（4 层 Pre-Norm Transformer，`d_model=128`，4 头，约 90 万参数）+ 候选动作打分头（严格 Action Masking）+ 胜率 Value 头。
3. **训练算法（[train.py](train.py)）**
   - **MaskablePPO + GAE**。
   - **PFSP 历史对手池自博弈（50% 对称自博弈 + 30% 历史快照池按胜率反比采样 + 20% 启发式课程对手）**，解决赛尔号同时行动博弈的策略循环问题。
   - 自动导出 ONNX（`checkpoints/policy.onnx`），CPU 单步推理 `< 5 ms`。

## 快速上手

```powershell
cd rl
uv sync

# 1. 启动 1v1 训练（自动使用 RTX CUDA GPU，也支持 --cpu）
uv run python train.py --workers 4 --envs-per-worker 16 --updates 60

# 2. 评估对抗 Random / Greedy / Heuristic / 现有纳什求解器 (strategy.mjs)
uv run python eval.py --ckpt checkpoints/best.pt --episodes 196 --vs-strategy 14

# 3. 毫秒级 ONNX 出招建议
uv run python advise.py --a 柯尔霍德 --b 伽玛星魂
```
