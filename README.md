# Seer Fight Lab — 赛尔号战斗仿真、博弈求解与强化学习对战实验室

本项目面向赛尔号对战机制研究，构建了一套涵盖 **1v1 至 6v6 团队战斗引擎**、**同时行动博弈求解器（纳什均衡 / 多回合搜索 / SM-MCTS）**、**深度强化学习训练与 BP 决策框架（Entity Transformer + MaskablePPO / PFSP / R-NaD / MCTS 飞轮蒸馏）** 以及 **实时局势辅助悬浮窗** 的全离线对战仿真实验室。

项目基于公开规则资料与机制时点核对，致力于还原赛尔号真实的红/粉/真伤结算、异常状态、装备/宝石/特性与精灵魂印体系，并在此基础上研究同时行动非完全信息博弈（Simultaneous-Move Imperfect-Information Game）下的出招、切宠、BP 与配装最优策略。

> **引擎规则版本**：`base-lab-0.15` · **魂印规则版本**：`soul-rules-11`  
> **巅峰精锐池**：**76 只**全单文件插件（`simulator/spirits/` **76/76**，支持 `sports-all-core-pool.json` 全核 76 宠池与 `core_vs_sparring` 分层池）  
> **预训练模型**：最新全核自博弈权重 **[V9-Zero All-Core 24.5M (`v9-zero-allcore-24p5m`)](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v9-zero-allcore-24p5m)** 与 **[V8 Champion (`v8-champion`)](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v8-champion)** 已发布至 GitHub Releases  
> **运行环境**：战斗引擎与 Web 实验室仅需 **Node.js 18+**（零 npm 外部依赖）；强化学习与实时辅助模块使用 **Python 3.11+（`uv` / PyTorch / ONNX Runtime）**。

---

## 目录

- [最新进展](#最新进展)
- [核心能力一览](#核心能力一览)
- [界面预览](#界面预览)
- [外部前置依赖](#外部前置依赖)
- [快速上手](#快速上手)
  - [1. 准备本地数据目录](#1-准备本地数据目录)
  - [2. 启动本地 Web 战斗实验室与运行测试](#2-启动本地-web-战斗实验室与运行测试)
  - [3. 运行强化学习训练与 BP 推荐](#3-运行强化学习训练与-bp-推荐)
  - [4. 启动实时 AI 悬浮窗](#4-启动实时-ai-悬浮窗)
- [项目结构导览](#项目结构导览)
- [战斗引擎与核心机制](#战斗引擎与核心机制)
- [博弈求解与强化学习架构](#博弈求解与强化学习架构)
- [自动化测试与覆盖审计](#自动化测试与覆盖审计)
- [文档索引](#文档索引)
- [技术声明与免责](#技术声明与免责)
- [开源协议](#开源协议)

---

## 最新进展

- **76 只巅峰精锐池全插件化与全核解锁（Batch 1–15）**：
  - `simulator/spirits/` 已完成全部 **76/76 个独立单文件精灵插件**，覆盖 `simulator/meta-top20.json` 与 `simulator/spirit-loadouts.json` 中的全部 76 只巅峰精锐精灵；新增 `simulator/sports-all-core-pool.json` 将全部 76 只精灵解锁为无陪练让步的全核池（`--pool-mode all --build-mode resist_only`），并对齐实机回合重放与服务端标记映射（`rl/capture/protocol.mjs` + `simulator/observed-engine.mjs`）。
- **V8 多头飞轮 + V9-Zero 纯博弈全核自博弈（`rl/`）**：
  - 观测编码器 `rl/encoder.mjs` 升级至 `GLOBAL_DIM = 48` / `FIGHTER_DIM = 183`（含插件化通用状态与全 39 类建模异常）/ `ACTION_DIM = 34` / `HISTORY_DIM = 20`，支持 `obs_style=pure`（V9-Zero 纯博弈特征）与 `obs_style=legacy`（V8/V7 向后兼容）自动识别与混合对阵。
  - **V8 体系（[Release `v8-champion`](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v8-champion)）**：引入 KataGo 风格多辅助头（WDL / Margin / Uncertainty / MLH / Q-aux）、`mcts_v8` / `mcts_v8_parallel`（6 核 12 世界 3600 模拟 + 贝叶斯信念采样 + Depth-1 联立均衡 + piKL-Hedge），并完成竞技 R2 PPO Sweetspot 冠军、狂野 R1 BC 与 BP SetTransformer。
  - **V9-Zero 全核自博弈（[Release `v9-zero-allcore-24p5m`](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v9-zero-allcore-24p5m)）**：零教师先验纯自博弈 R-NaD + 特权 Critic 蒸馏 + 全核 76 宠训练至 **24.5M 局**（`v9_zero_allcore_ext_24p5m_6v6.pt`）；此前 `17.0M` 已在实机迷雾 6v6 镜像评测中对 V8 竞技冠军达 **79.50%（`+235.4 Elo`）**，续训至 `24.5M` 后在 15,000 局（6 版本全循环）大样本评测中 5 战全胜，进一步相对 `17.0M` 提升 **`+30.6 BT-Elo`**（直面 `55.10%` Pure NN、MCTS `v8_clean` 达 **59.38% / `+65.9 Elo`**）；配套 **24.5M 主效应残差 BP SetTransformer**（`bp_net_v9_allcore_24p5m_res_sports_6v6.pt`，60k 局自博弈，`AUC = 0.7095`，Lead-Aware `AUC = 0.7102`，`Brier = 0.2050`）与 1-ply MCTS 首发纳什求解。
- **模块化测试体系**：
  - 测试套件位于 `simulator/tests/{core,effects,souls,meta,spirits}/`（共 **47 个** JS 测试文件 + `rl/bridge.test.mjs` / `rl/challenger-search.test.mjs`，外加 `rl/` 下 **3 个** Python 单测文件）。

---

## 核心能力一览

1. **高精度 1v1 – 6v6 战斗模拟引擎（`simulator/`）**
   - **同时行动回合状态机**：支持 1v1 单挑与 3v3 / 6v6 团队切宠（主动换人、阵亡强切、首发判定、先制/必先梯度、同速随机与挑战者同节点顺序）。
   - **分层伤害与防御管线**：严格分离**红伤**（攻击伤害）、**粉伤**（固伤/百分比伤害）与**真实伤害**，配备独立护盾（`shield`）、护罩（`barrier`）、免疫、减伤、暴击抗性、分步取整与多段判定。
   - **完整养成与装备模块**：内置巅峰战甲、称号、目镜、全 36 系技能宝石、S 级技能石、主流特性与抗性刷法体系。
   - **插件化精灵与可组合魂印系统**：`RuleCenter` + 单文件精灵插件（`simulator/spirits/`，当前 76/76 全覆盖）结合 AST 原语与谓词编译魂印及条件技能效果。

2. **经典博弈论求解与搜索规划（`simulator/strategy*.mjs`）**
   - **同时行动纳什均衡求解**：基于平均遗憾匹配（Average Regret Matching）求解混合策略纳什均衡，输出各技能/药品的推荐概率与抗反制下界。
   - **多回合前向搜索规划器 & SM-MCTS**：结合闭式期望转移、剪枝搜索与同时行动蒙特卡洛树搜索（Simultaneous-Move MCTS），支持一键自动对战与固定种子 Monte Carlo 置信区间评估。

3. **深度强化学习、BP 优化与配置演化（`rl/`）**
   - **Entity Transformer 架构**：支持 `global [48]` + `fighters [2K, 183]` + `actions [7+K, 34]` + `H=6 × 20` 回合历史记忆、V8 多辅助头（WDL / Margin / Uncertainty / MLH / Q-aux）、特权 Critic 蒸馏、槽位绑定切宠、`pure` / `legacy` 双观测风格与严格对齐实机协议的迷雾视角观测（`live-memory.mjs`）。
   - **完整训练闭环**：支持 V8 飞轮蒸馏 + PPO Sweetspot，以及 V9-Zero 零教师纯博弈自博弈（MaskablePPO + 永久 PFSP 联赛池 + R-NaD 移动 KL + 全核 76 宠池），详见 [rl/README.md](rl/README.md)。
   - **巅峰 12-Ban-3-Pick-6 背包与 BP 推荐**：支持竞技（限 2 ≤ 2、限 3 ≤ 3）/ 狂野模式下的 12 宠背包演化优化、残差 BP SetTransformer + Pick-6 实机校验 + 1-ply MCTS 首发纳什求解，以及配置双层协同演化。

4. **低延迟实时军师与辅助悬浮窗（`rl/advise.py`、`rl/overlay_advisor.py`）**
   - 支持 `.pt` / ONNX 双模式（`sports` + `wild`）推理，并可叠加 `mcts_v8_parallel`（6 核 12 世界 3600 模拟 + 信念/piKL-Hedge）/ `mcts_parallel` / `mcts_fast` 在线树搜索与 OOV 1-ply 重排。
   - 提供 Windows 置顶不抢焦点的只读实时参考悬浮窗（`启动AI悬浮窗.cmd`），消费本地 `127.0.0.1:17788` NDJSON 战局快照流，展示推荐招式、换人建议、敌方抗性与回合状态（纯只读信息展示，不含任何自动点击或模拟输入功能）。

---

## 界面预览

| 基础对局与逐回合结算 | 策略矩阵与纳什均衡推演 |
|---|---|
| ![战斗实验室主界面](docs/screenshots/simulator.jpg) | ![策略模拟与行动分布](docs/screenshots/simulator-strategy.jpg) |

---

## 外部前置依赖

由于版权与职责边界，本公开仓库**不包含**以下三类外部内容：

| 依赖项 | 是否必需 | 说明 |
|---|---|---|
| **本地外部数据目录** | 绝大多数功能必需 | Web 实验室、RL 训练/桥接、悬浮窗及审计脚本均需要用户自行准备符合目录约定的本地结构化配置 JSON（见下文约定）；仅少数合成数据核心单测可脱离数据运行。 |
| **预训练模型权重（`.pt` / `.onnx`）** | 悬浮窗 / 推理必需 | 仓库源码不含权重文件，已将 **[V9-Zero All-Core 24.5M (`v9-zero-allcore-24p5m`)](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v9-zero-allcore-24p5m)**、**[V9-Zero 17.0M (`v9-zero-allcore-17m`)](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v9-zero-allcore-17m)**、**[V8 Champion (`v8-champion`)](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v8-champion)** 及历史 `v7-r6-800` 权重发布到 GitHub Releases，下载即用。 |
| **本地战局状态快照流** | 仅悬浮窗实时模式必需 | `overlay_advisor.py` 默认连接 `127.0.0.1:17788` 读取标准 NDJSON 战局快照流；数据采集端不属于本公开仓库，需自行提供（离线回放可直接用 `--replay battle_*.json`）。 |

---

## 快速上手

### 1. 准备本地数据目录

数据加载器 [simulator/data.mjs](simulator/data.mjs) 按以下优先级自动查找数据目录（**文件夹名可任意，无需改名**）：

1. 环境变量 `SEER_DATA_DIR`（推荐）
2. 仓库根目录下的 `./data/`
3. 同级目录 `../seer-data-lab/`（仅作本地默认回退）

目录中需要包含以下 JSON 结构（`data` 根节点按标准表结构组织）：

```text
<SEER_DATA_DIR>/
├── client-decoded/
│   ├── monsters.json          # 必需
│   ├── moves.json             # 必需
│   ├── skillTypes.json        # 必需
│   ├── typesRelation.json     # 必需
│   ├── skill_effect.json      # 必需
│   ├── effectIcon.json        # 必需（魂印目录）
│   ├── petEffectIcon.json     # 必需（魂印绑定）
│   ├── gems.json              # 可选（宝石与配招指南）
│   └── awakendetail.json      # 可选（觉醒详情）
└── mw-effects/
    └── supplemental-effects.json  # 可选（补充副作用）
```

> 说明：本仓库不提供任何数据提取或转换工具，上述外部数据需用户按目录约定自行准备。

### 2. 启动本地 Web 战斗实验室与运行测试

```bash
# 启动本地零依赖 HTTP 服务（默认 http://127.0.0.1:4173）
# 若数据不在 ./data/，可先设置 SEER_DATA_DIR
npm start

# 运行核心与领域测试 / 全量回归 / 审计
npm run test:unit
npm test
npm run bench
npm run audit
npm run audit:souls
npm run audit:meta
```

Windows 用户也可直接双击根目录下的 [`启动战斗模拟器.cmd`](启动战斗模拟器.cmd)。

> 若**未准备 `data/`**，仅部分使用合成数据的单测可独立运行（如 `node --test simulator/tests/core/battle-mechanics.test.mjs simulator/tests/core/strategy.test.mjs`）；`npm run test:unit` 中的部分测试（如 `builds-moves`、`kernel-rules-events`、`souls-core`、`static-audit` 等）以及 `rl/bridge.test.mjs` 均会读取 `loadData()`。

### 3. 运行强化学习训练与 BP 推荐

RL 与推理模块使用 `uv` 管理 Python 3.11+ 环境（详细参数与训练流水线见 [rl/README.md](rl/README.md)）：

```bash
cd rl
uv sync

# 1) 训练 6v6 Entity Transformer（支持 --obs-mode live 迷雾视角与 R-NaD / PFSP）
uv run python train.py --team-size 6 --rule-mode sports --obs-mode live --updates 80

# 2) 12-Ban-3-Pick-6 背包优化与实时 BP 建议
uv run python recommend_bag.py --mode optimize
uv run python recommend_bag.py --mode bp --my-bag "..." --opp-bag "..."

# 3) ONNX 低延迟出招/换人建议
uv run python advise.py --onnx checkpoints/policy_6v6.onnx --a "..." --b "..."
```

### 4. 启动实时 AI 悬浮窗

悬浮窗**需要同时具备**：① 本地数据目录（`./data/` 或 `SEER_DATA_DIR`）、② 模型权重（`.pt`）、③ 实时模式下的本地战局快照流（`127.0.0.1:17788` NDJSON；无外部数据流时可用 `--replay` 离线回放）。

从 [GitHub Releases (`v9-zero-allcore-24p5m`)](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v9-zero-allcore-24p5m)（竞技最新 V9-Zero 24.5M + 残差 BP 网）及 [GitHub Releases (`v8-champion`)](https://github.com/delightedMaster/seer-fight-lab/releases/tag/v8-champion)（V8 竞技/狂野权重）下载模型文件，推荐通过参数显式指定路径（或将竞技/狂野模型放入 `rl/checkpoints_v6_67p/{sports,wild}/champion_6v6.pt` 供默认自动发现）：

```bash
cd rl
# 实时模式（连接本地战局快照流 127.0.0.1:17788，支持自动识别 V9 pure / V8 legacy 观测风格）
uv run python overlay_advisor.py \
  --ckpt checkpoints_v9_zero/sports/v9_zero_allcore_ext_24p5m_6v6.pt \
  --wild-ckpt checkpoints_v8/r1_wild/v8_r1_wild_bc_tuned_6v6.pt

# 离线回放验证（无需外部快照流）
uv run python overlay_advisor.py \
  --ckpt checkpoints_v9_zero/sports/v9_zero_allcore_ext_24p5m_6v6.pt \
  --replay path/to/battle_*.json
```

Windows 下放好默认路径后，可直接双击根目录 [`启动AI悬浮窗.cmd`](启动AI悬浮窗.cmd)。

---

## 项目结构导览

```text
seer-fight-lab/
├── simulator/                  # 核心战斗引擎、经典博弈求解器与 Web 界面（零 npm 依赖）
│   ├── engine.mjs              # 1v1–6v6 同时行动回合状态机与结算主流程
│   ├── observed-engine.mjs     # 观测态回放引擎（供实时翻译与在线搜索复用）
│   ├── damage-pipeline.mjs     # 分层红/粉/真伤管线、护盾/护罩、暴击与取整
│   ├── statuses.mjs            # 异常状态目录与核心状态机
│   ├── resistance.mjs          # 伤害/暴击/异常抗性计算
│   ├── stat-presets.mjs        # 种族值、性格、刻印、特化刷法与面板生成
│   ├── default-moves.mjs       # 智能 4+1 配招自动预选算法
│   ├── catalog.mjs / data.mjs  # 图鉴检索与本地数据加载器（支持 SEER_DATA_DIR / ./data/）
│   ├── meta-top20.json         # 76 只巅峰精锐池名录、限池与互斥组定义
│   ├── sports-all-core-pool.json  # 全核 76 宠池配置（零陪练让步）
│   ├── spirit-loadouts.json    # 76 只巅峰精灵默认配置单一事实来源
│   ├── spirits/                # 76 个单文件精灵机制插件（全覆盖）
│   ├── equipment/              # 套装、称号、目镜、36 系技能宝石、技能石、特性
│   ├── effects/                # 技能副作用注册表、条件分支与 Meta Batch 实现
│   ├── traits/                 # 专属特性底层原语、谓词与状态操作器
│   ├── souls/                  # 精灵魂印语法编译器与版本目录（soul-rules-11）
│   ├── strategy*.mjs           # 纳什均衡求解、多回合期望搜索与 SM-MCTS
│   ├── autoplay.mjs            # 自动对战主线推进与 Monte Carlo 变招分析
│   ├── server.mjs / index.html / app.mjs  # 本地 Web 实验室前端与 HTTP 服务
│   └── tests/                  # 47 个自动化测试文件（core / effects / souls / meta / spirits）
├── rl/                         # 强化学习、BP/配队推荐、配置演化与实时辅助（Python + Node 桥接）
│   ├── README.md               # RL 架构、特征维度、Release 模型与完整训练指南
│   ├── bridge.mjs / encoder.mjs / live-memory.mjs  # 向量化桥接、观测编码与迷雾记忆
│   ├── roster.mjs / builds.mjs / teacher.mjs       # 76 宠词表、默认配置与 2-ply 博弈教师
│   ├── env.py / model.py / train.py / train_bc.py  # SeerVecEnv、Entity Transformer 与 PPO/BC 训练
│   ├── online_search.mjs / online_mcts.mjs / search_engine.py  # 在线前向搜索与 SM-MCTS
│   ├── collect_teacher_data.py / collect_dagger_data.py / collect_alpha_flywheel.py  # 数据采集与飞轮
│   ├── bp_engine.py / recommend_team.py / recommend_bag.py  # 6v6/3v3 选人、BP 与 12 宠背包优化
│   ├── evolve_builds.py / screen_gems_1v1.mjs      # 套装/称号/抗性/宝石双层协同演化
│   ├── advisor_config.py / capture_translator.py / translate.mjs / overlay_advisor.py  # 实时推理与悬浮窗
│   └── advise.py / eval*.py / benchmark_4way.py / test_*.py  # 推理、评测与 Python 单测
├── docs/                       # 机制参考手册、设计文档、规则核对与社区调研
│   ├── README.md               # 文档总目录导航
│   ├── moveset-guide.md        # 76 只巅峰精灵配招与养成速查（自动生成）
│   ├── mechanics-reference/    # 时点一览、术语详解、套装与精灵时点文档
│   ├── design/                 # 精灵接入、测试规范与规则设计文档
│   ├── research/               # 战斗机制核对与社区项目对比调研
│   └── screenshots/            # 模拟器界面预览截图
├── 启动战斗模拟器.cmd            # Windows 一键启动 Web 实验室
├── 启动AI悬浮窗.cmd              # Windows 一键启动实时 AI 决策悬浮窗
└── package.json                # Node.js 脚本与测试套件定义
```

---

## 战斗引擎与核心机制

### 对局模式与基本规则

- **1v1 单挑模式**：双方同时提交行动（4 普通技能 + 1 第五技能 + 体力药/PP 药），按先制/必先梯度与最终速度决定先后手；默认上限 10 回合，超时存活或同归于尽判平。
- **3v3 / 6v6 团队模式**：支持主动换人（高优先级结算）、击倒后强制切宠阶段（`switch` 阶段独立于常规战斗回合）、场下联动魂印/装备、防双死机制与竞技/狂野限用规则（如竞技模式限 2 ≤ 2、限 3 ≤ 3，并跳过 ban 位）。
- **完整装备与养成**：支持 100 级个体 31、性格修正、圣战刻印与特化压防/卡血线配置、巅峰战甲、称号、目镜、全 36 系技能宝石、S 级技能石、精灵特性及 6 维控制抗性。

### 分层伤害与防御结算管线

```mermaid
flowchart TD
    Action[行动结算开始] --> CategoryCheck{伤害类型?}

    CategoryCheck -- 攻击伤害(红伤) --> RedPipe[红伤管线: 威力 × 攻防比 × 克制 × 本系 × 浮动 × 增减伤]
    RedPipe --> CritCheck{致命一击?}
    CritCheck -- 触发 --> CritApply[暴击倍率与暴击抗性结算 + 破除防御正强化]
    CritCheck -- 未触发 --> RedShield[扣除攻击护盾 shield 与抵挡次数]
    CritApply --> RedShield
    RedShield --> ImmuneCheck{攻击免疫 / 狮盔?}
    ImmuneCheck -- 是 --> RedZero[伤害归零]
    ImmuneCheck -- 否 --> RedApply[扣减剩余体力]

    CategoryCheck -- 固定/百分比伤害(粉伤) --> PinkPipe[粉伤管线: 技能/状态/魂印固伤与百分比结算]
    PinkPipe --> PinkShield[扣除粉伤护罩 barrier]
    PinkShield --> PinkApply[扣减剩余体力]

    CategoryCheck -- 真实伤害 --> TruePipe[穿透护盾/护罩与常规免疫直接扣血]

    RedApply --> PostDamage[吸血 / 反伤 / 濒死与阵亡换人结算]
    PinkApply --> PostDamage
    TruePipe --> PostDamage
```

---

## 博弈求解与强化学习架构

本项目同时探索了**显式博弈搜索**与**神经强化学习**两条互补路线：

| 路线 | 核心模块 | 适用场景 |
|---|---|---|
| **单回合矩阵纳什求解** | [simulator/strategy.mjs](simulator/strategy.mjs) | 1v1 单回合混合策略均衡与反制下界 |
| **多回合期望搜索 / SM-MCTS** | [simulator/strategy-search.mjs](simulator/strategy-search.mjs)、[simulator/strategy-mcts.mjs](simulator/strategy-mcts.mjs) | 1v1 深度主线规划、变招分支分析 |
| **2-ply 巅峰博弈教师** | [rl/teacher.mjs](rl/teacher.mjs) | 6v6 团队战术基准与历史蒸馏数据源 |
| **Entity Transformer + PPO / R-NaD / MCTS** | [rl/model.py](rl/model.py)、[rl/train.py](rl/train.py)、[rl/online_mcts.mjs](rl/online_mcts.mjs) | 1v1–6v6 迷雾实战决策、全核纯自博弈与多核在线搜索增强 |
| **BP 与配置协同演化** | [rl/bp_engine.py](rl/bp_engine.py)、[rl/recommend_bag.py](rl/recommend_bag.py)、[rl/evolve_builds.py](rl/evolve_builds.py) | 12-Ban-3-Pick-6 残差 BP 求解、首发纳什与套装/抗性演化 |

### 历史版本（V6 / V7 / V8）与 V9-Zero 的核心差异

| 维度 | 历史版本（V6 / V7） | V8（MCTS-First 飞轮体系） | V9-Zero（纯博弈全核自博弈） |
|---|---|---|---|
| **冷启动与先验** | 依赖 `teacher.mjs` BC 冷启动 + DAgger + PBRS 塑形奖励 | 继承 V7 权重 + 实机失误复盘（Blunder Replay）+ PCR MCTS 飞轮 + 短程 PPO Sweetspot | **零教师 / 零人类棋谱 / 零静态 bot / 零 PBRS 塑形（`shaping=0`）**，完全从零自博弈 |
| **观测编码（`obs_style`）** | `legacy`（`42/163` → `46/171`），含手写伤害估算与换宠启发打分 | `legacy`（`46/171`），沿用历史启发特征 | **`pure`（`48/183/34`）**：剥离手写启发打分先验，仅保留精确克制倍率、STAB、插件化隐状态与实机合法观测量 |
| **网络头与价值训练** | 单 Policy + 单标量 Value Head | 引入 KataGo 风格 **5 辅助头**（`WDL` / `Margin` / `Uncertainty` / `MLH` / `Q-aux`） | 沿用 V8 多头主干，新增 **特权 Critic 蒸馏（`privileged_critic` + `live_val_distill=0.5`）** 与全视野价值校准 |
| **自博弈与探索机制** | 常规 MaskablePPO + 固定/轻量 KL 锚定 | 飞轮后强 KL 约束的短程 PPO（易受旧策略惯性限制） | **千万局级高速纯自博弈**（24.5M+ 局）：永久 PFSP 联赛池 + **零死 KL 移动 R-NaD（`kl_coef=0, rnad_eta=0.03`）** + 自适应目标熵 |
| **精灵池与配装** | `core_vs_sparring` 分层池（~38 核心 + 38 陪练） | `core_vs_sparring` 分层池（陪练宠带配装限制） | **全核 76/76 精灵池**（`sports-all-core-pool.json`，`pool_mode=all` + `build_mode=resist_only`），零陪练让步 |
| **在线搜索与 BP** | `mcts_fast` / `mcts` 基础树搜索 + 1v1 胜率矩阵 BP | `mcts_v8_parallel`（6 核 12 世界 3600 模拟 + 信念采样 + Depth-1 均衡 + piKL-Hedge）+ V8 BP SetTransformer | 兼容 `mcts_v8_parallel` & 无剪枝 `pure_nash`；升级 **主效应残差 BP SetTransformer（AUC 0.7095 / Lead-Aware 0.7102）** + Pick-6 校验 + 1-ply MCTS 首发纳什 |
| **镜像实测定位** | 历史基线（`v7-r6-800`） | 历史最强飞轮冠军（`v8-champion`） | `17.0M` 已对 V8 达 **79.50% Pure NN（`+235.4 Elo`）**；**`24.5M`** 相对 `17.0M` 再涨 **`+30.6 BT-Elo` Pure NN（15,000 局全循环 5 战全胜）** 与 **`+65.9 Elo` MCTS** |

> 说明：V8 与 V9 权重格式互相兼容，推理端（`capture_translator.py`）和评测端（`benchmark_v9_vs_v8.py`）会自动根据 checkpoint 元数据识别 `obs_style`（`pure` / `legacy`）并对齐维度。

关于神经网络特征维度、Release 模型评测指标、训练脚本与悬浮窗依赖，请参阅 **[rl/README.md](rl/README.md)**；演进细节见 [V8 架构设计](docs/design/v8-mcts-first-architecture.md) 与 [V9-Zero 纯博弈执行手册](docs/design/v9-zero-flywheel-playbook.md)。

---

## 自动化测试与覆盖审计

| 命令 | 说明 | 当前规模 |
|---|---|---|
| `npm run test:unit` | 核心 / 副作用 / 魂印 / Meta / RL 桥接测试集合 | **22 个测试文件**（含部分调用 `loadData()` 的测试） |
| `npm test` | 全量回归测试（含 24 个单精灵专项套件） | **49 个测试文件**（47 个 `simulator/tests/` + `rl/bridge.test.mjs` + `rl/challenger-search.test.mjs`） |
| `npm run audit` | 全图鉴技能覆盖审计（依赖本地 `data/`） | 按当前挂载的本地数据实时统计（结果仅输出至本地忽略文件） |
| `npm run audit:souls` | 全图鉴魂印匹配与覆盖统计（依赖本地 `data/`） | 按当前挂载的 `effectIcon` / `petEffectIcon` 统计 |
| `npm run audit:meta` | 巅峰精锐池（76 只）技能与魂印完整性核查（依赖本地 `data/`） | Batch 1–15 深度覆盖 |
| `npm run bench` | 策略求解器矩阵与多回合搜索性能基准 | 正常运行 |
| `python -m unittest discover -s rl -p "test_*.py"` | RL 编码、BP 引擎、配置演化与翻译器单测 | **3 个 Python 测试文件** |

---

## 文档索引

- **[文档总目录 (docs/README.md)](docs/README.md)** — 全仓库文档分类导航
- **[强化学习与实时决策指南 (rl/README.md)](rl/README.md)** — 最新特征维度、V9-Zero / V8 Release 模型、训练流水线与悬浮窗前置依赖
- **[巅峰精灵配招与养成速查（自动生成）(docs/moveset-guide.md)](docs/moveset-guide.md)** — 单一事实来源 `simulator/spirit-loadouts.json`
- **[战斗机制与时点速查手册 (docs/mechanics-reference/README.md)](docs/mechanics-reference/README.md)** — 回合时点一览、术语详解、套装与精灵时点文档
- **架构与设计**：[V9-Zero 纯博弈路线手册](docs/design/v9-zero-flywheel-playbook.md) · [V8 MCTS-First 架构设计](docs/design/v8-mcts-first-architecture.md) · [新精灵接入指南](docs/design/adding-new-spirit.md) · [测试规范](docs/design/testing-policy.md) · [回合类绑定](docs/design/round-binding.md) · [异常状态目录](docs/design/status-catalog.md)
- **机制核对与调研**：[战斗机制核对](docs/research/battle-mechanism-findings.md) · [社区项目对比](docs/research/community-projects-survey.md)

---

## 技术声明与免责

1. 本项目仅用于游戏战斗机制研究、博弈论与强化学习算法实验，**不提供任何游戏私服、公开规则与结构化配置/修改、内存读写、网络协议绕过或自动点击/外挂功能**。
2. 实时参考悬浮窗（`rl/overlay_advisor.py`）为**纯只读**信息展示与策略参考工具，不向游戏窗口发送任何模拟键鼠输入，仅供个人学习与离线复盘研究。
3. 本仓库不包含任何受版权保护的游戏原始资源或静态数据表；所引用的机制名称、技能概念及相关素材版权均归上海淘米网络科技有限公司所有。
4. 实验室内的伤害公式、时点先后与效果结算基于公开社区资料与测试校准，不保证与官方正式服 100% 一致；欢迎通过 Issue 反馈规则差异与测试案例。

---

## 开源协议

本项目基于 **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)** 协议开源：

- 你可以自由地学习、复制、修改与再分发本项目代码；
- 若基于本项目进行修改并对外分发，或将修改后的版本部署为网络服务 / API 对外提供交互，**必须同样以 AGPL-3.0 协议公开修改后的完整源代码**，不得闭源分发或闭源托管；
- 本协议仅适用于本仓库的原创代码与文档，不涵盖第三方依赖及游戏官方商标、设定与名称的相关权利。
