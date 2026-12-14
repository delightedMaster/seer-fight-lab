# 项目精简测试规范（Testing Policy）

为消除手写单精灵测试“与代码共享主观误解、改一次精灵要改一堆旧单测”的高维护成本，本项目采用「**实机对拍为主力真值 + 自动化不变量门禁 + 极简核心引擎/契约测试**」的三层精简测试体系。

## 一、必须保留的三层最小防线

1. **第 1 层：实机对拍门禁（主力，替代单精灵手写测试）**
   - 命令：`npm run audit:live`（源码：[simulator/audit-live.mjs](../../simulator/audit-live.mjs)，基线：[docs/live-parity-baseline.json](../live-parity-baseline.json)）。
   - 自动扫描 `../seer-fight-record/captures`（或 `SEER_CAPTURES_DIR`）下全部真实巅峰录像，逐回合校验：
     - **0 崩溃 / 0 状态不变量错误**；
     - **确定性先制先后手（`orderPrio`）**、**5 项能力等级（`stages`）**、**系别变换（`type`）**；
   - **基线防回归规则**：改完精灵跑 `npm run audit:live`，既有已对齐回合出现新分歧直接报红，目标分歧修复则报 `fixed`；新增实机录像自动纳入崩溃检查，确认后用 `node simulator/audit-live.mjs --update-baseline` 吸收进基线。排查单精灵时可加 `--spirit <id> --verbose`。

2. **第 2 层：静态 & 6v6 Fuzz 不变量门禁（零维护成本）**
   - `npm run audit:static` / `engine-static-invariants.test.mjs`：死 `spec.op`、裸字段泄漏、`.ts` 别名、`meta-top20.json` 结构合法性。
   - `npm run audit:meta`：动态校验所有登记精灵的魂印编译、核心技能支持度与单精灵插件 `SideEffect` 归属。
   - `roster-fuzz-invariants.test.mjs`：全量 READY 精灵 6v6 随机对局不变量、`cloneBattleState === structuredClone` 与 `{ silent: true }` 一致性。

3. **第 3 层：纯引擎核心 & RL 协议契约**
   - `simulator/tests/core/`：伤害管线、时点顺序、装备/抗性/特性、6v6 换人与生命周期、`RuleCenter` / `EventCenter` / `defineSpirit` 等公共机制。
   - `simulator/tests/effects/` & `simulator/tests/souls/souls-core.test.mjs`：通用技能效果原语与魂印编译核心。
   - `rl/`：`bridge.test.mjs`（观测维度、FOW 掩码、池子切分机制本身）、`test_translate.py`、`test_online_search.py`、`test_bp.py`。

## 二、禁止再编写的冗余测试（Do NOT Write）

后续开发一律**不再编写**以下测试：

1. **单精灵回归测试 / 批次手写测试**：
   - **修改精灵或修复精灵 bug 时，不再手写单精灵回归单测**，不再新建 `meta-batch*`、`souls-meta-*`、`effects-meta-*`、`matchXX-regressions`、`live-audit-regressions`、`spirit-audit-fixes` 等文件；统一通过 `npm run audit:live`（实机对拍）+ `audit:static` + `audit:meta` + `roster-fuzz` 验证。
   - 仅当修改**公共引擎公式 / 内核通道 / 通用原语**且实机对拍无法直接隔离覆盖时，才在 `simulator/tests/core/` 补 1 条短小精炼的机制测试。
2. **池子数量与名单硬编码测试**：
   - 禁止断言 `roster.length === N` / `>= N`（除极小下限如 `>= 12` 以保证能组 6v6 外）。
   - 禁止断言核心池（`core`）与陪练池（`sparring`）包含哪些具体精灵 ID、名称、限池标签（`ban`/`限2`/`限3`）或默认固定配装/抗性/特性表。
3. **与动态审计重复的静态清单断言**：
   - 禁止在单测里重复校验 `meta-top20.json` 名录、魂印 `model`、核心技能 `support.ok`、`defaultRegularMoveIds`（已由 `audit:meta` / `audit:static` 全量覆盖）。
4. **旧版通用魂印文法批量测试**：
   - 不再编写面向非巅峰/冷门精灵的 `souls-generic-*` 批量测试。
5. **RL 历史训练版本与离线工具测试**：
   - 不再为一次性/阶段性训练脚本或离线分析/辅助工具编写单测（如 `test_train_v*`、`test_analyze_chongju`、`test_evolve_builds`、`test_real_ladder_flywheel`、`test_auto_clicker`）。
