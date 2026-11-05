# 社区同类项目战斗机制调研（2026-11-05）

在 GitHub 检索“赛尔号”“仿赛尔号”“自制赛尔号”“seer battle”等关键词，并按语言分别检索。“仿赛尔号”“自制赛尔号”在 GitHub 上没有对应仓库；Gitee 未能检索（gh 只能搜 GitHub，网络搜索也没有返回 Gitee 仓库）。下面只记录与战斗结算相关、已克隆并读过源码的项目。这些都不是官方服务器代码，只能作为对照和线索，不能代替实战校准。

## 项目一览

| 项目 | 语言 / 许可 | 最近更新 | 价值 |
| --- | --- | --- | --- |
| [deepdiver-997/simulation-battle-system](https://github.com/deepdiver-997/simulation-battle-system) | C++20 / Apache-2.0 | 2026-10-25 | **最高**。41 个时点的 FSM、11 阶段伤害管线，注释记录了大量口径和来源（B 站“新萌小山东”、官方说明编号 L99/L128/L254/L345/L402）。效果插件和测试未公开。 |
| [waterfast/seer-battle](https://github.com/waterfast/seer-battle) | Lua / LGPL-2.1 | 2026-11-02 | **高**。文档写明分步取整、暴击抗性、命中弱化表，并附依据和来源。 |
| [72wo/Seer-golang](https://github.com/72wo/Seer-golang) | Go / 未声明 | 2026-01-31 | 中。旧 Flash 端私服的复刻，写的是老规则（暴击 1.5 倍、速度等级加暴击），适合查历史技能字段（CritAtkFirst、PwrDouble、DmgBindLv 等）。 |
| [449020805/simple-seer](https://github.com/449020805/simple-seer) | Java | 2025-10 | 低。用的是宝可梦公式（随机 0.85–1.0、暴击 1/16×2），不是赛尔号口径。 |
| [arcadia-eternity/arcadia-eternity](https://github.com/arcadia-eternity/arcadia-eternity) | TypeScript | 活跃 | 针对赛尔号2（约瑟传说），规则不同，只能参考架构。 |
| hex3f/Reseer、Starlitnightly/AlphaSeer、2809458-afk/New-Seer | — | — | 已发现，未深入阅读（Reseer 主要是资源，AlphaSeer 偏 RL）。 |

两个项目引用的民间机制总结：[赛尔号机制汇总（jiangshibiao）](https://jiangshibiao.github.io/Summary-of-Game-Mechanism-in-Seer/index.html)（最后更新 2023-07，部分内容可能已过时）、[BWIKI 赛尔号PVE概论](https://wiki.biligame.com/seer/赛尔号PVE概论)，以及 waterfast 引用的 [2026 年低威力取整实测](https://www.bilibili.com/opus/1173979935440633860)。

## 与本项目一致的部分

- 基础公式 `((0.4×Lv+2)×威力×攻/防/50+2)×本系×克制×(217..255)/255`：deepdiver、waterfast、Seer-golang 与 `simulator/engine.mjs` `attackRollRaw` 一致。
- 能力等级 `(2+n)/2` / `2/(2-n)`，范围 ±6。
- 暴击基础率 1/16，红伤 ×2；普通技能**先结算伤害再破防**（物理清防御等级、特殊清特防等级）。
- 双属性合成：waterfast 与本项目相同（两个 2 得 4、含 0 和除以 4、其余平均；双打双拆防守方后平均）。**deepdiver 用的是乘法，与本项目用 Unity IL 验证的 19,044 组结果冲突，不要采用。**
- 中毒/冻伤在对手行动开始时扣 1/8（waterfast 同样依据 effectDes）。jiangshibiao 写的是“回合结束 / 出手流程前”，属于旧版说法。

## 发现的差异（建议逐项核对）

1. **分步取整**（waterfast + B 站实测）：
   `T=floor(B×本系×克制)`，`V=floor(T×R/255)`，暴击时 `A=floor(V×(1-抗性))`，`D=A×2`。
   本项目是 `floor(B×克制×本系×R/255)` 一次取整，结果可能差 ±1。deepdiver 也写明“暴击系数计算后取整、抗性计算后取整”。
2. **暴击抗性**：两个项目都实现了，本项目目前未建模（`critChance` 注释“抗性未建模”）。乘的是整段暴击伤害，100→×2=200→35% 抗性→130，不是只削减加成部分。
3. **命中负等级**：waterfast 与 jiangshibiao 给出 -1..-6 = 85%、70%、55%、45%、35%、25%，正等级仍为 `(2+n)/2`。本项目对负等级也用 `2/(2-n)`（-1 约 66.7%）。Seer-golang 的“每级 ±25 个百分点”是旧规则。
4. **连击**：deepdiver 引用官方说明 L99《关于暴击对连击的影响》，认为连击是**一次公式 ×N**，暴击和浮动只掷一次；本项目每段独立掷浮动和暴击（`engine.mjs` 的多段循环）。jiangshibiao 补充：变威力技能和部分连击会**先破防再结算**。
5. **伤害修正顺序**（deepdiver `include/effects/damage_pipeline.h`，依据官方说明 L345/L402/L254）：
   受高伤检测（犀牛类）→ 通用增伤（加算）→ 额外增伤（乘算，693 类）→ 坚硬 → 点数减伤 → 百分比减伤（加算槽求和后限制在 ±100，乘算槽连乘）→ 保底 → 锁伤 → 挡伤/免伤 → 受击检测（反伤）→ 最终修正。
   打盔（技能无效）时整条管线不运行，次数型减伤不会被消耗。“使对手挡伤失效”只废归零类，不废减伤。
6. **变威力重算**（deepdiver，官方说明 L128）：命中效果修改威力后，以当前状态重算伤害并覆盖第一次结果；结算靠前的增伤（紫火、伤害加成特性、“下 n 回合伤害翻倍”）对变威力无效。
7. **先手权**（jiangshibiao，2022-09 改版后）：一方放弃出手则另一方获得；都不出手则挑战方获得；必先技能按必先优先级比较，同级挑战方获得；然后依次比较先制和速度，全部相同才随机。本项目平局是 50% 随机，没有“挑战方”概念。
8. **换宠清除能力等级**：deepdiver 和 waterfast 都在下场时清除。本项目不换宠，暂不涉及。

## 建议

优先实施第 1–3 项：改动小、来源明确，并且能用固定随机种子写数值测试。第 4–6 项影响较大，需要先找到原始说明或实战录像再改。deepdiver 是 Apache-2.0，可以借鉴结构；waterfast 是 LGPL-2.1，只参考规则，不复制代码。
