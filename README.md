# Seer Fight Lab — 赛尔号战斗仿真、博弈求解与强化学习对战实验室

本项目面向赛尔号对战机制研究，构建了一套涵盖 **1v1 至 6v6 团队战斗引擎**、**同时行动博弈求解器（纳什均衡 / 多回合搜索 / SM-MCTS）**、**深度强化学习训练与 BP 决策框架（Entity Transformer V4 + MaskablePPO / PFSP / R-NaD）** 以及 **实时局势辅助悬浮窗** 的全离线对战仿真实验室。

项目基于静态配置解码与机制时点核对，致力于还原赛尔号真实的红/粉/真伤结算、异常状态、装备/宝石/特性与精灵魂印体系，并在此基础上研究同时行动非完全信息博弈（Simultaneous-Move Imperfect-Information Game）下的出招、切宠、BP 与配装最优策略。

> **引擎规则版本**：`base-lab-0.15` · **魂印规则版本**：`soul-rules-11`  
> **精灵图鉴范围**：#1 – #5000（含 **45 只巅峰精锐池** 深度实装：37 只核心主力 + 8 只分层陪练池，**45/45 READY**）  
> **运行环境**：战斗引擎与 Web 实验室仅需 **Node.js 18+**（零 npm 外部依赖）；强化学习与实时辅助模块使用 **Python 3.11+（`uv` / PyTorch / ONNX Runtime）**。

---

## 目录

- [最新进展](#最新进展)
- [核心能力一览](#核心能力一览)
- [界面预览](#界面预览)
- [快速上手](#快速上手)
  - [1. 零外部数据运行离线单测](#1-零外部数据运行离线单测)
  - [2. 启动本地 Web 战斗实验室](#2-启动本地-web-战斗实验室)
  - [3. 运行强化学习训练、BP 推荐与实时悬浮窗](#3-运行强化学习训练bp-推荐与实时悬浮窗)
- [项目结构导览](#项目结构导览)
- [战斗引擎与核心机制](#战斗引擎与核心机制)
- [博弈求解与强化学习架构](#博弈求解与强化学习架构)
- [自动化测试与覆盖审计](#自动化测试与覆盖审计)
- [文档索引](#文档索引)
- [技术声明与免责](#技术声明与免责)
- [开源协议](#开源协议)

---

## 最新进展

- **核心主力 + 陪练对手分层架构（45/45 READY）**：
  - 在原有 **37 只 Core 核心主力训练池** 基础上，新增 **8 只 Sparring 分层陪练精灵池**（支持 `--pool-mode core_vs_sparring` 非对称陪练注入与独立陪练评测）：
    - **Batch 8**：`#4947 不灭战魂·盖亚`、`#4661 无为觉者`
    - **Batch 9**：`#4599 灵巢之主·索杰德尔`、`#3414 混沌魔君索伦森`（含专属全能刻印 `40988`）、`#3613 芳馨·茉蕊儿（觉醒）`、`#4421 赤胆游龙·赵云`、`#4354 狂沙之主·萨特（进阶）`（恒定奇数体刷法）、`#4554 圣谕邪魇`
  - 全部 8 只陪练精灵均完成**魂印精确判定节点**、**核心 4+1 配招效果**以及**固定最强刷法 / 性格 / 刻印 / 特性 / 三伤抗与主副控抗**固化配置。
- **迷雾观测对齐与 V5 双池训练管线（`rl/`）**：
  - 历史特征扩展至 `HISTORY_DIM = 20`（新增己方/敌方技能失效与未命中观测通道），并在 `live` 迷雾模式中严格屏蔽实机协议不可见的回合光环（仅保留免疫异常状态），消除训练与实机部署的特征偏移。
  - 新增双池协同训练与评测管线（`run_c70_v5_dualpool_pipeline.ps1`）、OOV 1-ply 模拟器重排与悬浮窗实时 BP 建议。
- **实机时点校准与全量回归通过**：
  - 校准了 `1005`（吃月亮按已损体力封顶）、`2067`（净世新生 3 回合 100% 闪避与自然到期满血满 PP 复苏）等实机细节，并将原 92 个平铺测试文件按领域归档合并为 `simulator/tests/{core,effects,souls,meta}/` 下 **33 个模块化测试套件**（+ `rl/bridge.test.mjs` 共 34 份），全量 **1,000 项 JS 用例** 与 **33 项 Python RL 单测** 100% 通过。

---

## 核心能力一览

1. **高精度 1v1 – 6v6 战斗模拟引擎（`simulator/`）**
   - **同时行动回合状态机**：支持 1v1 单挑与 3v3 / 6v6 团队切宠（主动换人、阵亡强切、首发判定、先制/必先梯度、同速随机与挑战者同节点顺序）。
   - **分层伤害与防御管线**：严格分离**红伤**（攻击伤害）、**粉伤**（固伤/百分比伤害）与**真实伤害**，配备独立护盾（`shield`）、护罩（`barrier`）、免疫、减伤、暴击抗性、分步取整与多段判定。
   - **完整养成与装备模块**：内置 3 套巅峰战甲（皇御神临战甲 / 晨曦之星战甲 / 影翼裁决）、3 种称号（神话 / 星光之旅 / 星光铸就者）、目镜（漫游者-AH）、全 **36 系技能宝石**、S 级技能石、8 种主流特性与抗性刷法体系。
   - **可组合魂印与副作用系统**：基于 AST 原语与谓词编译魂印与条件技能效果；全图鉴 31,716 项独立技能完成审计（**25,021 项严格支持**），魂印已支持 **113+ 只精灵 / 156+ 个变体**，并对 **45 只巅峰精锐精灵**（37 只核心主力含 `#13311` 圣光灵神 SP 双形态互斥 + 8 只 Batch 8–9 陪练池）完成深度实装（`45/45 READY`）。

2. **经典博弈论求解与搜索规划（`simulator/strategy*.mjs`）**
   - **同时行动纳什均衡求解**：基于平均遗憾匹配（Average Regret Matching）求解混合策略纳什均衡，输出各技能/药品的推荐概率与抗反制下界。
   - **多回合前向搜索规划器 & SM-MCTS**：结合闭式期望转移、剪枝搜索与同时行动蒙特卡洛树搜索（Simultaneous-Move MCTS），并支持一键自动对战、关键变招分支提取与固定种子 Monte Carlo 置信区间评估。

3. **深度强化学习、BP 优化与配置演化（`rl/`）**
   - **Entity Transformer V4/V5 架构**：支持 `global [34]` + `fighters [2K, 122]` + `actions [7+K, 34]` + `H=6 × 20` 回合历史记忆、槽位绑定切宠、Core vs Sparring 分层陪练注入与严格对齐实机协议的迷雾视角观测（`live-memory.mjs`）。
   - **完整训练闭环**：支持 2-ply 博弈教师（`teacher.mjs`）→ 行为克隆（BC）→ DAgger → MaskablePPO（永久 PFSP 联赛池 + R-NaD 移动 KL + 双缓冲异步评测），详见 [rl/README.md](rl/README.md)。
   - **巅峰 12-Ban-3-Pick-6 背包与 BP 推荐**：支持竞技（限 2 ≤ 2、限 3 ≤ 3）/ 狂野模式下的 12 宠背包演化优化、Ban-3 / Pick-6 / 首发纳什求解，以及内层策略与外层套装/称号/刷法/抗性的双层协同演化（`evolve_builds.py`、`screen_gems_1v1.mjs`）。

4. **低延迟 ONNX 实时军师与辅助悬浮窗（`rl/advise.py`、`rl/overlay_advisor.py`）**
   - 支持导出 ONNX 模型并在 CPU 上完成毫秒级出招/切宠推荐与胜率估计。
   - 提供 Windows 置顶不抢焦点的实时辅助悬浮窗（`启动AI悬浮窗.cmd`），消费本地战局快照流，显示推荐招式、换人建议、敌方抗性与回合状态（默认只读展示，支持可选的本地点击辅助）。

---

## 界面预览

| 基础对局与逐回合结算 | 策略矩阵与纳什均衡推演 |
|---|---|
| ![战斗实验室主界面](docs/screenshots/simulator.jpg) | ![策略模拟与行动分布](docs/screenshots/simulator-strategy.jpg) |

---

## 快速上手

### 1. 零外部数据运行离线单测

本公开仓库**不包含**任何游戏公开规则与结构化配置资料文件。无需准备外部数据，克隆后即可直接运行轻量单元测试套件（32 个模块化测试套件）与 Python 单测：

```bash
# 运行不依赖外部完整客户端数据的核心单元测试（Node.js 18+）
npm run test:unit

# 运行策略求解器性能基准
npm run bench
```

### 2. 启动本地 Web 战斗实验室

完整图鉴检索（#1–#5000）与全量数据审计需要配套的本地解码数据目录（默认读取仓库根目录下 `./data/` 或同级目录 `../seer-data-lab/`，也可通过环境变量 `SEER_DATA_DIR` 指定路径）：

```bash
# 启动本地零依赖 HTTP 服务（默认 http://127.0.0.1:4173）
npm start
```

Windows 用户也可直接双击根目录下的 [`启动战斗模拟器.cmd`](启动战斗模拟器.cmd)。

```bash
# 接入本地数据后，可运行全量测试与覆盖率审计
npm test
npm run audit
npm run audit:souls
npm run audit:meta
```

### 3. 运行强化学习训练、BP 推荐与实时悬浮窗

RL 与推理模块使用 `uv` 管理 Python 3.11+ 环境（详细参数与完整训练流水线见 [rl/README.md](rl/README.md)）：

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

Windows 下启动实时 AI 悬浮窗可直接运行根目录 [`启动AI悬浮窗.cmd`](启动AI悬浮窗.cmd)（默认连接本地 `127.0.0.1:17788` 快照流）。

---

## 项目结构导览

```text
seer-fight-lab/
├── simulator/                  # 核心战斗引擎、经典博弈求解器与 Web 界面（零 npm 依赖）
│   ├── engine.mjs              # 1v1–6v6 同时行动回合状态机与结算主流程
│   ├── damage-pipeline.mjs     # 分层红/粉/真伤管线、护盾/护罩、暴击与取整
│   ├── statuses.mjs            # 49 类客户端异常状态目录与核心状态机
│   ├── resistance.mjs          # 伤害/暴击/异常抗性计算
│   ├── stat-presets.mjs        # 种族值、性格、刻印、特化刷法与面板生成
│   ├── default-moves.mjs       # 智能 4+1 配招自动预选算法
│   ├── catalog.mjs / data.mjs  # 图鉴检索与本地数据加载器（支持 SEER_DATA_DIR）
│   ├── meta-top20.json         # 45 只巅峰精锐池（37 核心 + 8 陪练）配置与互斥组定义
│   ├── equipment/              # 套装、称号、目镜、36 系技能宝石、技能石、特性
│   ├── effects/                # 技能副作用注册表、条件分支与 Meta Batch 1–9 实现
│   ├── traits/                 # 专属特性底层原语、谓词与状态操作器
│   ├── souls/                  # 精灵魂印语法编译器与版本目录（soul-rules-11）
│   ├── strategy.mjs            # 单回合收益矩阵与 Regret Matching 纳什均衡求解
│   ├── strategy-search.mjs     # 多回合期望状态搜索规划器
│   ├── strategy-mcts.mjs       # 同时行动蒙特卡洛树搜索（SM-MCTS）
│   ├── autoplay.mjs            # 自动对战主线推进与 Monte Carlo 变招分析
│   ├── server.mjs / index.html / app.mjs  # 本地 Web 实验室前端与 HTTP 服务
│   └── tests/                  # 按领域归档的 33 份自动化测试套件（core / effects / souls / meta）
├── rl/                         # 强化学习、BP/配队推荐、配置演化与实时辅助（Python + Node 桥接）
│   ├── README.md               # RL 架构、V4 特征维度与完整训练指南
│   ├── bridge.mjs / encoder.mjs / live-memory.mjs  # 向量化无头桥接、V4/V5 编码与迷雾记忆
│   ├── roster.mjs / builds.mjs / teacher.mjs       # 45 宠词表（37 核心 + 8 陪练）、固定配置与 2-ply 博弈教师
│   ├── env.py / model.py / train.py / train_bc.py  # SeerVecEnv、Entity Transformer 与 PPO/BC 训练
│   ├── collect_teacher_data.py / collect_dagger_data.py  # 蒸馏与 DAgger 数据采集
│   ├── bp_engine.py / recommend_team.py / recommend_bag.py  # 6v6/3v3 选人、BP 与 12 宠背包优化
│   ├── evolve_builds.py / screen_gems_1v1.mjs      # 套装/称号/抗性/宝石双层协同演化
│   ├── advise.py / capture_translator.py / translate.mjs / overlay_advisor.py  # 实时推理与悬浮窗
│   └── eval*.py / benchmark_4way.py / test_*.py    # 里程碑评测、四方循环赛与 Python 单测
├── docs/                       # 机制参考手册、设计文档、逆向笔记与覆盖审计 JSON
│   ├── README.md               # 文档总目录导航
│   ├── 36-spirits-best-movesets.md  # 36+1 只已实装巅峰精灵配招与养成解析手册
│   ├── mechanics-reference/    # 时点一览、11 篇术语详解、套装与 15 只精灵时点文档
│   ├── design/                 # 引擎、回合绑定、魂印框架与搜索策略设计文档
│   ├── research/               # 客户端机制逆向、MW 核对与社区项目对比调研
│   ├── soul-batches/           # 各批次魂印实现与测试记录
│   ├── meta/                   # 巅峰竞技/狂野 7 日 BP 梯度报告
│   └── screenshots/            # 模拟器界面预览截图
├── repair/                     # 本地客户端配置静态提取、解码与校验工具脚本
├── 启动战斗模拟器.cmd            # Windows 一键启动 Web 实验室
├── 启动AI悬浮窗.cmd              # Windows 一键启动实时 AI 决策悬浮窗
└── package.json                # Node.js 脚本与测试套件定义
```

---

## 战斗引擎与核心机制

### 对局模式与基本规则

- **1v1 单挑模式**：双方同时提交行动（4 普通技能 + 1 第五技能 + 体力药/PP 药），按先制/必先梯度与最终速度决定先后手；默认上限 10 回合，超时存活或同归于尽判平。
- **3v3 / 6v6 团队模式**：支持主动换人（高优先级结算）、击倒后强制切宠阶段（`switch` 阶段独立于常规战斗回合）、场下联动魂印/装备、防双死机制与竞技/狂野限用规则（如竞技模式限 2 ≤ 2、限 3 ≤ 3）。
- **完整装备与养成**：支持 100 级个体 31、性格修正、圣战刻印与特化压防/卡血线配置、3 套巅峰战甲、3 种称号、目镜、全 36 系技能宝石、S 级技能石、精灵特性及 6 维控制抗性。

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
| **2-ply 巅峰博弈教师** | [rl/teacher.mjs](rl/teacher.mjs) | 6v6 团队战术基准与蒸馏数据源 |
| **Entity Transformer V4 + PPO** | [rl/model.py](rl/model.py)、[rl/train.py](rl/train.py) | 1v1–6v6 迷雾实战决策、PFSP 联赛自博弈与毫秒级 ONNX 推理 |
| **BP 与配置协同演化** | [rl/recommend_bag.py](rl/recommend_bag.py)、[rl/evolve_builds.py](rl/evolve_builds.py) | 12-Ban-3-Pick-6 阵容优化、首发选择与套装/抗性演化 |

关于神经网络特征维度、V4 历史记忆、训练脚本与评测基准，请参阅 **[rl/README.md](rl/README.md)**。

---

## 自动化测试与覆盖审计

| 命令 | 说明 | 当前规模 / 状态 |
|---|---|---|
| `npm run test:unit` | 脱离外部完整数据依赖的核心单元测试（推荐开源环境直接运行） | **32 个模块化测试套件 / 968 项用例全通过**（覆盖 core / effects / souls / meta / RL 桥接） |
| `npm test` | 依赖本地完整客户端数据的全量回归测试 | **34 个模块化测试套件 / 1,000 项用例全通过** |
| `npm run audit` | 全图鉴技能覆盖审计（`#1–#2999` 与 `#3000–#5000`） | 31,716 独立技能审计，**25,021 项严格支持**（`1–2999` 达 92.3%） |
| `npm run audit:souls` | 全图鉴魂印匹配与覆盖统计 | **113+ 只精灵 / 156+ 个已支持变体** |
| `npm run audit:meta` | 巅峰精锐池（37 核心 + 8 陪练 = 45 只）技能与魂印完整性核查 | **45/45 READY**（Batch 1–9 深度覆盖） |
| `npm run bench` | 策略求解器矩阵与多回合搜索性能基准 | 正常运行 |
| `python -m unittest discover -s rl -p "test_*.py"` | RL 编码、BP 引擎、配置演化、翻译器与 V4/V5 训练单测 | **6 个 Python 测试套件 / 33 项用例通过** |

---

## 文档索引

- **[文档总目录 (docs/README.md)](docs/README.md)** — 全仓库文档分类导航
- **[强化学习与实时决策指南 (rl/README.md)](rl/README.md)** — V4 特征、训练流水线、BP 推荐与 ONNX 推理
- **[36+1 只巅峰精灵最强配招与解析手册 (docs/36-spirits-best-movesets.md)](docs/36-spirits-best-movesets.md)** — 已实装主力精灵配招、刷法、宝石与抗性参考
- **[战斗机制与时点速查手册 (docs/mechanics-reference/README.md)](docs/mechanics-reference/README.md)** — 回合时点一览、11 篇术语详解、套装与 15 只精灵时点文档
- **架构与设计**：[基础实验室](docs/design/simulator.md) · [回合类绑定](docs/design/round-binding.md) · [异常状态目录](docs/design/status-catalog.md) · [魂印 AST 框架](docs/design/traits.md) · [策略模拟器](docs/design/strategy-simulator.md) · [多回合搜索](docs/design/strategy-global-design.md)
- **逆向与调研**：[战斗机制核对](docs/research/battle-mechanism-findings.md) · [社区项目对比](docs/research/community-projects-survey.md) · [客户端解码记录](docs/research/client-decoding.md) · [巅峰 7 日 BP 梯队报告](docs/meta/meta-bp-ranking.md)

---

## 技术声明与免责

1. 本项目仅用于游戏战斗机制研究、博弈论与强化学习算法实验，**不提供任何游戏私服、内存读写/修改或网络协议绕过功能**。
2. 实时辅助悬浮窗（`rl/overlay_advisor.py`）默认以只读信息展示与策略参考为主，同时包含可选的本地界面点击辅助模块（`rl/auto_clicker.py`），仅供个人学习与测试，使用产生的一切后果由使用者自行承担。
3. 本仓库不包含任何受版权保护的游戏原始资源或静态数据表；所引用的机制名称、技能概念及相关素材版权均归上海淘米网络科技有限公司所有。
4. 实验室内的伤害公式、时点先后与效果结算基于静态分析、社区资料与测试校准，不保证与官方正式服 100% 一致；欢迎通过 Issue 反馈规则差异与测试案例。

---

## 开源协议

本项目基于 **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)** 协议开源：

- 你可以自由地学习、复制、修改与再分发本项目代码；
- 若基于本项目进行修改并对外分发，或将修改后的版本部署为网络服务 / API 对外提供交互，**必须同样以 AGPL-3.0 协议公开修改后的完整源代码**，不得闭源分发或闭源托管；
- 本协议仅适用于本仓库的原创代码与文档，不涵盖第三方依赖及游戏官方商标、设定与名称的相关权利。
