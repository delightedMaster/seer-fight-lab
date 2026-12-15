# 文档总目录（`docs/`）

本目录按用途归类整理了赛尔号战斗机制参考手册、模拟器架构设计、逆向调研记录、魂印批次文档、巅峰环境统计与机器审计数据。

---

## 目录结构一览

```text
docs/
├── README.md                  # 本目录总索引
├── mechanics-reference/       # 【核心】战斗时点、术语一览、套装与精灵时点文档（90 篇：30 篇 mindmaps 转录 + 60 篇解包/攻略交叉验证精灵）
│   ├── README.md
│   ├── timings/               # 完整版 & 简化版回合时点一览（2 篇）
│   ├── glossary/              # 术语一览 一～十（11 篇）
│   ├── suits/                 # 巅峰核心套装机制时点（2 篇）
│   └── monsters/              # 75 只巅峰核心精灵魂印/技能时点详解（15 篇思维导图转录 + 60 篇解包/攻略补齐）
├── design/                    # 模拟器、回合绑定、魂印框架与策略求解器设计文档（6 篇）
├── research/                  # 客户端逆向、MW 核对、社区项目调研与代码审查（7 篇）
├── soul-batches/              # 历次魂印批次实现与单挑默认约定记录（16 篇）
├── meta/                      # 巅峰竞技/狂野 7 日 BP 梯度报告（2 篇）
├── examples/                  # 对局与策略输出示例 JSON（3 份）
├── mindmaps/                  # 原始高清思维导图 .webp 图片（30 张）
├── screenshots/               # 模拟器界面截图（4 张）
└── *.json                     # 自动化测试与审计脚本读写的结构化数据文件（8 份，请勿随意移动）
```

---

## 1. 战斗机制与时点速查手册（`mechanics-reference/`）

由 [mindmaps/](mindmaps/) 下 30 张高清思维导图逐条转录，并基于公开规则与结构化配置资料与网络最新攻略交叉验证补齐至 75 只巅峰核心精灵，方便引擎开发与规则对齐：
- **总入口**：[战斗机制与时点速查手册索引](mechanics-reference/README.md)
- **核心时点**：[时点一览](mechanics-reference/timings/时点一览.md) · [简化版时点一览](mechanics-reference/timings/简化版时点一览.md)
- **套装机制**：[皇御神临战甲](mechanics-reference/suits/皇御神临战甲.md) · [影翼裁决](mechanics-reference/suits/影翼裁决.md)
- **术语体系（11 篇）**：回血续航 / PP 与封印 / 技能无效 / 穿盔 / PVE / 变威力①② / 伤害类型 / 强弱化 / 增减伤 / 异常状态
- **精灵时点（75 只）**：原有 15 只思维导图转录 + 新增 60 只公开规则与结构化配置与攻略交叉验证精灵（覆盖 `meta-top20.json` #1～#75 全部精灵，详见 [索引](mechanics-reference/README.md)）

---

## 2. 模拟器与策略架构设计（`design/`）

- [新精灵接入技术指南（Batch 15+）](design/adding-new-spirit.md) — 基于内核注册表接入新精灵的端到端流程、代码模板、门禁与踩坑清单
- [项目精简测试规范](design/testing-policy.md) — 保留的最小核心门禁、禁止再编写的冗余测试清单与精简要求
- [基础战斗实验室说明](design/simulator.md) — 规则边界、药品限制与效果覆盖总清单
- [回合类效果绑定与消除](design/round-binding.md) — 回合类/次数类绑定归属与消除规则
- [异常状态目录](design/status-catalog.md) — 49 种异常状态分类与默认回合
- [魂印与专属特性实现指南](design/traits.md) — 特性 AST 原语、谓词与编译管线
- [策略模拟器设计说明](design/strategy-simulator.md) — 收益矩阵、纳什均衡求解与自动对战
- [多回合全局搜索规划器设计](design/strategy-global-design.md) — 期望转移与剪枝架构

---

## 3. 机制逆向、社区调研与审查（`research/`）

- [Unity 与 MW 战斗机制逆向核对](research/battle-mechanism-findings.md)
- [社区项目机制差异调研](research/community-projects-survey.md)
- [客户端数据调查记录](research/client-data-findings.md)
- [客户端配置解码说明](research/client-decoding.md)
- [MW 客户端数据发现](research/mw-data-findings.md)
- [2026-10 架构与规则代码审查记录](research/code-review-2026-10.md)
- [项目开发计划](research/project-plan.md)

---

## 4. 魂印批次实现记录（`soul-batches/`）

- 通用与基础批次：[soul-batch-two.md](soul-batches/soul-batch-two.md) · [soul-batch-engine.md](soul-batches/soul-batch-engine.md) · [soul-batch-damage.md](soul-batches/soul-batch-damage.md) · [soul-batch-timed.md](soul-batches/soul-batch-timed.md) · [soul-batch-windows.md](soul-batches/soul-batch-windows.md) · [soul-batch-stat-bonus.md](soul-batches/soul-batch-stat-bonus.md) · [soul-team-defaults.md](soul-batches/soul-team-defaults.md)
- Batch 29：[damage](soul-batches/soul-batch-29-damage.md) · [timed](soul-batches/soul-batch-29-timed.md) · [new](soul-batches/soul-batch-29-new.md) · [misc](soul-batches/soul-batch-29-misc.md)
- Batch 29r2：[damage](soul-batches/soul-batch-29r2-damage.md) · [immunity](soul-batches/soul-batch-29r2-immunity.md) · [stateful](soul-batches/soul-batch-29r2-stateful.md) · [status](soul-batches/soul-batch-29r2-status.md) · [misc](soul-batches/soul-batch-29r2-misc.md)

---

## 5. 巅峰环境统计与示例（`meta/` & `examples/`）

- [巅峰竞技模式 7 日 BP 梯队报告](meta/meta-bp-ranking.md)（数据源：`meta-bp-7d.json`）
- [巅峰狂野模式 7 日 BP 梯队报告](meta/meta-bp-wild-ranking.md)（数据源：`meta-bp-wild-7d.json`）
- 示例 JSON：[example-battle.json](examples/example-battle.json) · [example-strategy.json](examples/example-strategy.json) · [example-strategy-battle.json](examples/example-strategy-battle.json)

---

## 6. 根目录机器数据文件（由测试与审计脚本直接读写）

以下 8 份 JSON 保留在 `docs/` 根目录以保持所有脚本与单测路径兼容：
- `soul-coverage.json`（`simulator/audit-souls.mjs`、`soul-batch-two.test.mjs`、`soul-families.test.mjs`）
- `skill-coverage.json`、`skill-limitations.json`（`simulator/audit-coverage.mjs`）
- `meta-bp-7d.json`、`meta-bp-wild-7d.json`（`rl/bp_engine.py`、`simulator/build-meta-bp-report.mjs`）
- `status-catalog.json`、`status-inflict-candidates.json`、`type-mechanics-validation.json`（`data/tools/`）
