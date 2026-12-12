# 社区同类项目战斗机制调研（2026-12-12 复核更新）

在 GitHub 检索“赛尔号”“仿赛尔号”“自制赛尔号”“seer battle”等关键词，并按语言分别检索。下面记录与战斗结算相关、已拉取源码或本地实测对撞过的项目。这些都不是官方服务器代码，只能作为对照与线索，不能代替实战校准。

## 项目一览

| 项目 | 语言 / 许可 | 最近更新 | 价值与现状（2026-12 复核） |
| --- | --- | --- | --- |
| [deepdiver-997/simulation-battle-system](https://github.com/deepdiver-997/simulation-battle-system) | C++20 / Apache-2.0（含禁止用途声明） | 2026-12-03 | **最高（架构与时点参考）**。41 时点 FSM、11 阶段红伤管线、10 阶段粉伤管线，支持 `LocalBattleControl` 克隆与随机分支。**2026-11 起已开源效果插件与回归测试**（529 技能效果文件 / 308 魂印文件 / 6 套装 / 980+ 场景测试）。缺点：双属性克制用算术平均（1,655/19,321 组错误）、`CritRate=0` 误作 0/16、缺 36 系宝石/称号/目镜、部分主力魂印仅最小切片；且声明禁止用于官方客户端辅助或相关模型训练。 |
| [villagehead2007/seer-battle-lab](https://github.com/villagehead2007/seer-battle-lab) | JS (Node 24) / **无许可证** | 2026-11-22 | **高（数值/规则交叉验证）**。纯 Node.js 现代巅峰对战实验台，收录 436 只精灵快照、955 枚全能刻印、41 条对齐 SeerAPI/BWIKI 修订 391713 的状态库；19,321 组属性克制与本系规则与本项目 **100% 零差异**。无开源协议且面向人工 UI 调试，不适合替换或复用代码。 |
| [xuruiyu7/seer_battle](https://github.com/xuruiyu7/seer_battle) | Python + NumPy | 2026-12-12 | 中（搜索算法参考）。**怀旧服** 6v6 引擎 + 不完全信息信念追踪（`seer/belief`）+ Open-Loop `DUCT-600` MCTS + PSRO 配队。规则不适用于现代巅峰，但搜索与信念更新思路可供 `rl/online_search.mjs` 借鉴。 |
| [waterfast/seer-battle](https://github.com/waterfast/seer-battle) | Lua / LGPL-2.1 | 2026-11-02 | 中高。文档写明分步取整、暴击抗性、命中弱化表，并附依据和来源；目前仅单精灵终端演示。 |
| [72wo/Seer-golang](https://github.com/72wo/Seer-golang) | Go / 未声明 | 2026-01-31 | 中。旧 Flash 端私服复刻，老规则（暴击 1.5 倍、速度等级加暴击），适合查历史技能字段。 |
| [449020805/simple-seer](https://github.com/449020805/simple-seer) | Java | 2025-10 | 低。用的是宝可梦公式（随机 0.85–1.0、暴击 1/16×2），不是赛尔号口径。 |
| [arcadia-eternity/arcadia-eternity](https://github.com/arcadia-eternity/arcadia-eternity) | TypeScript / MIT | 2026-12-12 | 针对赛尔号 2（约瑟传说），规则不同；工程架构（全量原生 TS 效果、确定性回放、MCP 工具链）值得参考。 |
| hex3f/Reseer、Starlitnightly/AlphaSeer、BaiSugar/kose_seer | — | — | 偏资源/怀旧私服/简化 DQN，不适用于现代巅峰对撞。 |

两个项目引用的民间机制总结：[赛尔号机制汇总（jiangshibiao）](https://jiangshibiao.github.io/Summary-of-Game-Mechanism-in-Seer/index.html)（最后更新 2023-07，部分内容可能已过时）、[BWIKI 赛尔号PVE概论](https://wiki.biligame.com/seer/赛尔号PVE概论)，以及 waterfast 引用的 [2026 年低威力取整实测](https://www.bilibili.com/opus/1173979935440633860)。

## 2026-12-12 三引擎交叉实测结论（本项目 vs `seer-battle-lab` vs `simulation-battle-system`）

### 1. 已验证完全一致 / 本项目更准确的部分
- **属性克制（19,321 组全量对撞）**：本项目与 `seer-battle-lab` 139×139 全量组合 **0 差异**；`deepdiver-997` 在 2026-11-05 改为算术平均后在双 2×（应为 4.0）和含 0× 免疫（应为 `(x+y)/4`）上共有 **1,655 组误差**，不采纳。
- **本系加成（STAB）**：本项目与 `seer-battle-lab`（BWIKI 388558）完全一致；`deepdiver-997` 放宽为组件相交即 ×1.5，不采纳。
- **暴击基础率与暴击抗性**：官方 27,468 条技能中 17,753 条常规攻击技 `CritRate = 0`（0 条为 1），代表基础 `1/16`（`deepdiver-997` `scenario_040` C1 误作 `0/16` 永不暴击）；暴击 ×2 后再乘 `(1 - critResist/100)` 取整三引擎完全一致。
- **基础红伤分步取整与负命中等级**：本项目已于 2026-11 完成校准（`attackRollRaw` 分步取整、负命中 `85/70/55/45/35/25%`、同档必先被挑战方先）。

### 2. 已落地修复的差异（2026-12-12 P0–P2）
1. **【P0-1】粉伤管线顺序收口**：统一收口至 `engine.mjs` `damage()` 内，严格执行 **`抗性免减 → 免疫/反弹 → 百分比免减 → 增粉(星哲/pinkOutgoingAmp) → 锁粉(沧岚/魂印上限) → 护罩吸收(barrier)`**，修复此前调用方先扣护罩再算 35% 抗性导致单次粉伤偏差 35–105 HP 的问题。
2. **【P0-2】异常抗性触发赋予「异常免疫」回合窗口**：`applyStatus` / `addWeaknessLayer` 触发异常抗性后赋予 `resistImmuneTurns`（显式时长或默认 2 回合；不入 `effects` 故抗断回合、下场清零、英雄之诫除外），接入 `hasStatusImmunity` 同步对 RL 编码器可见。
3. **【P1-1】回合末异常到期衍化早于回合效果扣减**：按官方 idx=59，将 `tickStatusDurations` 移至 `tickRoundEffects` / `tickGuardTimers` 之前，确保剩余 1 回合的免粉/护罩/状态结束秒杀光环能正确响应同回合结束的异常。
4. **【P1-2】打盔（技能无效）照样暴击破防**：攻击技能被狮盔/技能无效拦截时，若目标防御/特防存在正强化，照常判定暴击并执行 `applyCritDefenseBreak`。
5. **【P1-3】多段连击 (`hitCount > 1`) 视为变威力先破防**：`earlyBreak` 与 `strike.variablePower` 覆盖 `hitCount > 1`（官方 L453/L99/L101），连击暴击先破防再按归零防御重算 ×N。
6. **【P2】流血 DoT 改 `fixed` 通道 & `渐冻` 归附属类 (`tab: 3`)**：与 `seer-battle-lab`、`deepdiver-997` 及 BWIKI 修订 391713 对齐。

### 3. 仍存社区分歧、留待实机录屏确认的点
- **通用特性·坚硬在红伤管线的位置**：本项目放链首（犀牛前，据时点一览 §5.1 第 5 步）；`deepdiver-997` 放 `AMP_EXTRA` 后、`REDUCE_FLAT` 前（引 L254）。
- **粉伤抗性取整方向**：本项目与 `seer-battle-lab` 用 `floor(x*(100-pct)/100)`；`deepdiver-997` 用 `x - floor(x*pct/100)`（等价 ceil，逐段差 0~1 点）。
- **雷解 (42) 60% 真伤基数**：本项目与 `seer-battle-lab` 按实际红伤 `dealt × 0.6`；`deepdiver-997` 按管线前裸伤 `raw × 0.6`。
