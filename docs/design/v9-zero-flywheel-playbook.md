# V9-Zero 纯博弈路线与 Pure-Nash MCTS 飞轮执行手册

> **制定日期**：2026-12-26  
> **适用范围**：竞技模式（Sports 6v6，`pool_mode=all`，`build_mode=fixed`，`obs_mode=live`，`obs_style=pure`）  
> **核心理念**：彻底抛弃 `teacher.mjs` / 静态 bot / 人类复盘 / 手写伤害与换宠打分先验，仅保留精确属性克制倍率、STAB 与实机合法状态观测量（48/183 维）；先以超大规模纯自博弈 + R-NaD 打出无偏强直觉母体，再以无偏 Pure-Nash MCTS 飞轮注入深算战术并唤醒 5-Head 搜索价值校准。

---

## 1. 为什么 V9 必须做飞轮（实证依据）

在 **500 万局完整 6v6（Stage 0B-2 收官，自博弈 Elo = 3235）** 时，V9-Zero 与 V8 竞技巅峰冠军（`ppo_sweetspot_champion_6v6.pt`）在 V8 主场 40 只核心池上进行双组严格镜像盲测（V9 吃 `pure`，V8 吃 `legacy`）：

- **第一组（纯 NN，200 局镜像）**：V9-Zero 已达 **`53.50%`（W93/D28/L79，+24.4 Elo）** —— 纯从零自博弈在纯直觉层面已反超历代 V8 冠军。
- **第二组（带 MCTS，双方对称 `v8_clean` 预设）**：V9-Zero 阶段性落后（前 32 局 `43.75%`，W14/D0/L18）。

这一“纯 NN 领先、MCTS 落后”的剪刀差直接印证了纯无模型自博弈的两个边界：
1. **缺少 System 2 深算压缩**：PPO + R-NaD 擅长靠千万局试错学出宏观联防、中转和资源节奏，但对 4–6 回合精确斩杀线、控/免控回合交替卡点、复杂魂印残局，纯 1-step 试错效率远不如 MCTS 深算蒸馏。
2. **MCTS 专用 5-Head 尚未激活校准**：V9-Zero 虽已采用 V8 5-Head 架构（`wdl_head` / `margin_head` / `uncertainty_head` / `mlh_head` / `aux_q_head`），但纯 PPO 阶段仅训练了 `policy_head` 与 `wdl_head` 的标量期望 `P_win - P_loss`，其余 4 个搜索副头仍是随机初始化，且 `wdl_head` 尚未经过深度搜索价值与真实胜负的混合校准。

---

## 2. 什么时候启动飞轮（触发判定门槛）

**原则：纯自博弈 R-NaD 还在高速涨点时绝不提前飞轮**（同样 5 小时，高速 R-NaD 可刷 ~230 万局免费涨分，过早蒸馏反而浪费算力并固化未成熟策略）。

**满足以下至少 2 条信号时，开启 V9 飞轮 R1**（预计窗口：5M + 12h 续训完成、累计 ~1,000–1,050 万局 6v6 后）：
1. **纯自博弈进入边际递减平台期**：连续 ~150 万局（约 3 小时 / ~200–300 updates）自博弈 Elo 涨幅收窄至 `< +50 Elo`，或双组擂台中 **纯 NN 对 V8 胜率曲线开始横盘**；
2. **价值头触底**：实时战争迷雾 `vf` 稳定在底部平台（`~0.025–0.035`）不再明显下降；
3. **存在明显的“纯 NN vs MCTS 剪刀差”**：纯 NN 已明显领先对手，但带 MCTS 组的胜率增幅明显落后于纯 NN。

> **必做前置小实验（开启飞轮前先测 1 次，仅需 ~10 分钟）**：  
> 5M 擂台给 V9 沿用了为 V8 低熵模型调的 `v8_clean`（`prior_temp=2.0`）。在正式飞轮前，先用 `benchmark_v9_vs_v8.py` 单独测一组 **V9 配 `prior_temp=1.0` / `pure_nash`** 对比 `v8_clean` 的 MCTS 胜率，确认纯搜索温度错配占了多少分差。

---

## 3. V9 Pure-Nash 飞轮执行规范（5 条铁律）

严格规避 V8 时代“强固定 KL 锁死 + 高先验权重惯性 + 剪枝扼杀妙手 + 混入人类/teacher 噪声”的旧坑：

### 步骤 A：无偏 Pure-Nash PCR 搜索采样
- **搜索预设**：`--search-preset pure_nash`
  - `topA = 13, topB = 13`（**不剪枝**，保留全部合法动作进树，避免按旧先验提前砍掉换宠与冷门妙手）
  - `priorWeight = 0.0`、`labelPriorWeight = 0.0`、`riskWeight = 0.0`、`nashWeight = 1.0`（目标标签 100% 来自深度博弈纳什均衡，零旧策略惯性）
  - **`prior_temp = 1.0`**（绝不用 V8 的 `2.0`，V9 自身熵已在 `1.25`，再除 2 会把树搜索先验压成均匀随机）
  - 根节点加 **Dirichlet 噪声**（`alpha=0.3, eps=0.25`）+ 前 6 回合温度探索（`explore_turns=6, explore_temp=1.0`）
- **对局池与观测**：100% 对称 Search vs Search（`--selfplay-frac 1.0 --pure-frac 0.0`），零人类棋谱、零 teacher、零静态 bot，全 76 宠池 `--pool-mode all`、`--build-mode fixed`、`--obs-style pure`。
- **PCR 混合采样预算**：
  - 25% 满算（`num_worlds=6, simulations=1200, max_depth=6`）+ 75% 快算（`pcr_fast_worlds=2, pcr_fast_sims=48, pcr_fast_depth=4`）
  - 单轮目标样本量：**`200,000 – 300,000` 条**（预计 ~5–7 小时）。

### 步骤 B：5-Head 全开联合蒸馏（唤醒全部副头 + 保持熵绿区）
- **策略头**：蒸馏 MCTS 纳什访问分布 $\pi_{\text{Nash}}$；注意控制蒸馏后策略熵保持在 **`1.05 – 1.25`** 绿区（若 `label_temp=0.05` 导致熵掉破 `0.95`，则温和调高 `label_temp` 至 `0.12–0.18` 再重训 BC，绝不允许策略过尖锁死）。
- **WDL + 4 个副头全开训练**：
  - `wdl_head`：采用搜索价值与真实终局胜负混合校准（如 `0.5 * V_search + 0.5 * Z`）；
  - 同步激活训练 `margin_head`（终局存活+血量差）、`uncertainty_head`（Brier 方差估计）、`mlh_head`（剩余回合数）、`aux_q_head`（逐动作搜索 Q 值）。
- **极轻锚定 KL**：`anchor_kl = 0.01 – 0.02`（仅防蒸馏初期灾难性遗忘，绝不使用重 KL 锁死权重）。

### 步骤 C：双组镜像门禁验收（Pure NN + MCTS）
- 蒸馏完成后立刻运行 [benchmark_v9_vs_v8.py](../../rl/benchmark_v9_vs_v8.py) 做两场对比：
  1. **对比飞轮前 V9 母体**（确认飞轮本身在 Pure NN 与 MCTS 两组是否实现净正向提升）；
  2. **对比 V8 竞技冠军**（确认 Pure NN 与 MCTS 双组胜率与 Elo 差）。

### 步骤 D：飞轮后接中长程“零死 KL 轻量 R-NaD”消化反制
- **绝不重蹈 V8“飞轮后只跑 150 步强 KL PPO”的覆辙**。
- 飞轮验收通过后，立刻接 **`200–300 万` 局** 低学习率轻量 R-NaD 纯自博弈：
  - `--lr 3e-5 --const-lr --clip-eps 0.10`
  - **`--kl-coef 0.0 --rnad-eta 0.03 --kl-refresh-every 60`**
  - `--target-ent 1.20 --sp-frac 0.80 --critic-epochs 1 --async-rollout --fp16-obs`
- 目的：让高速纯自博弈去泛化飞轮学到的深算套路、自动找出反制打法并修复分布偏移。

### 步骤 E：螺旋闭环（R1 → R2 → ...）
- 消化完 200–300 万局后再次跑双组镜像擂台；只要 MCTS / Pure NN 仍有显著涨点且自博弈再次进入平台期，就进入下一轮 **Pure-Nash 飞轮 R2**。

---

## 4. 关键脚本与参考入口

- **从零主线流水线**（已内置 `--with-flywheel` 开关）：[rl/run_v9_zero_sports.py](../../rl/run_v9_zero_sports.py)
- **5M 后双组擂台 + 12 小时自动续训**：[rl/run_v9_zero_post5m_12h.py](../../rl/run_v9_zero_post5m_12h.py)
- **双组异构 `obs_style` 镜像擂台**：[rl/benchmark_v9_vs_v8.py](../../rl/benchmark_v9_vs_v8.py)
- **MCTS 采样脚本**：[rl/collect_alpha_flywheel.py](../../rl/collect_alpha_flywheel.py)
- **5-Head 蒸馏脚本**：[rl/train_bc_v8.py](../../rl/train_bc_v8.py)
- **5M+12h 擂台汇总结果**：`rl/checkpoints_v9_zero/sports/arena_vs_v8/summary_12h.json`
