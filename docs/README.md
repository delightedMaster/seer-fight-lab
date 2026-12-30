# 文档总目录（`docs/`）

本目录按用途归类整理了赛尔号战斗机制参考手册、模拟器接入与规则设计文档、机制调研记录与机器审计数据。

---

## 目录结构一览

```text
docs/
├── README.md                  # 本目录总索引
├── mechanics-reference/       # 【核心】战斗时点、术语一览、套装与精灵时点文档（社区导图转录 + 公开机制与对战回放交叉核对）
│   ├── README.md
│   ├── timings/               # 完整版 & 简化版回合时点一览（2 篇）
│   ├── glossary/              # 术语一览 一～十（11 篇）
│   ├── suits/                 # 巅峰核心套装机制时点（3 篇）
│   └── monsters/              # 巅峰核心精灵魂印/技能时点详解（77 篇）
├── design/                    # 精灵接入、测试规范与 V8/V9/规则架构设计文档（6 篇）
├── research/                  # 战斗机制核对与社区项目对比调研（2 篇）
├── screenshots/               # 模拟器界面截图（4 张）
└── *.json                     # 社区排行统计与回归基线文件
```

---

## 1. 战斗机制与时点速查手册（`mechanics-reference/`）

由社区机制思维导图整理，并结合公开机制资料与对战回放实测交叉核对补齐，方便引擎开发与规则对齐：
- **总入口**：[战斗机制与时点速查手册索引](mechanics-reference/README.md)
- **核心时点**：[时点一览](mechanics-reference/timings/时点一览.md) · [简化版时点一览](mechanics-reference/timings/简化版时点一览.md)
- **套装机制**：[晨曦之星战甲](mechanics-reference/suits/晨曦之星战甲.md) · [皇御神临战甲](mechanics-reference/suits/皇御神临战甲.md) · [影翼裁决](mechanics-reference/suits/影翼裁决.md)
- **术语体系（11 篇）**：回血续航 / PP 与封印 / 技能无效 / 穿盔 / PVE / 变威力①② / 伤害类型 / 强弱化 / 增减伤 / 异常状态
- **精灵时点（77 只）**：覆盖当前巅峰精锐池全部精灵（详见 [索引](mechanics-reference/README.md)）

---

## 2. 模拟器与策略架构设计（`design/`）

- [V9-Zero 纯博弈路线与 Pure-Nash MCTS 飞轮执行手册](design/v9-zero-flywheel-playbook.md) — V9 从零纯自博弈 5M 实证、飞轮触发门槛、Pure-Nash 无偏采样 + 5-Head 联合蒸馏 + 轻量 R-NaD 闭环规范
- [V8 架构设计：专为 MCTS 适配的神经网络与 5 秒级深搜体系](design/v8-mcts-first-architecture.md) — V8 MCTS-First 路线蓝图、业界论文与开源经验综述、WDL/Uncertainty 模型升级、6–8 核/全核双档方案、三层漏斗评测（L0/L1/L2+SPRT）与前置实证数据
- [新精灵接入技术指南（Batch 15+）](design/adding-new-spirit.md) — 基于内核注册表接入新精灵的端到端流程、代码模板、门禁与踩坑清单
- [项目精简测试规范](design/testing-policy.md) — 保留的最小核心门禁、禁止再编写的冗余测试清单与精简要求
- [回合类效果绑定与消除](design/round-binding.md) — 回合类/次数类绑定归属与消除规则
- [异常状态目录](design/status-catalog.md) — 常见异常状态分类与默认回合

---

## 3. 机制核对、社区调研与审查（`research/`）

- [战斗机制与结算顺序核对](research/battle-mechanism-findings.md)
- [社区项目机制差异调研](research/community-projects-survey.md)

---

## 4. 根目录数据文件（由评测与回放核验脚本读写）

- `live-parity-baseline.json`（`simulator/audit-live.mjs` 回归基线索引）
- `meta-bp-7d.json`、`meta-bp-wild-7d.json`（`rl/bp_engine.py`、`simulator/build-meta-bp-report.mjs` 社区环境统计）
- 注：`npm run audit` / `npm run audit:souls` 生成的本地覆盖快照默认由 `.gitignore` 忽略，不提交至公开仓库。
