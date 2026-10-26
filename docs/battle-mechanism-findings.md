# MW 与 Unity 战斗机制核对（2026-10-09）

## 已修正的属性克制

模拟器 0.4 已用 Unity `core.config.TypeXMLInfo.getRelationsPow` 替换双属性按 1 倍处理的占位规则。单属性基础表仍来自解码的 `typesRelation`，属性组成来自 `skillTypes`，按属性 ID 查询，不按界面名称猜测。

对两个基础倍率 x、y，组合函数 C(x,y) 为：

- x=y=2：x+y，即 4。
- 任一倍率为 0：(x+y)/4。
- 其余：(x+y)/2。

单对单直接查表；单对双、双对单使用 C。双攻击属性 A/B 对双防御属性 C/D，先分别算攻击组合对每个防御属性的倍率，再求平均：`[C(r(A,C),r(B,C))+C(r(A,D),r(B,D))]/2`。不能交换组合顺序。

例如两个 2 倍合并是 4 倍；2 与 0 合并是 0.5 倍；0.5 与 0 合并是 0.125 倍。这里的规则依据代码，不能套用其他游戏的双属性乘法。

交叉证据：

- Unity `getDivisor` IL 偏移 0–37；`getRelationsPow` 偏移 0–238，双对双的两个组合调用在 201、218。
- 扫描整个 GameLogic 的调用后，`module.battle.PetMC.setRelation` 在偏移 79、328 调用该函数；`module.battle.RoundInfo.GetRelPow` 在偏移 8 调用。并非只凭函数名字选择算法。
- MW `TypeRelationTool.lambda$initData$0` 的偏移 450–736 明确区分两个 2、存在 0、其余三种分支；`lambda$initData$3` 与 `TypeRelationActivity` 双属性路径包含同样的组合规则和最后平均。
- 静态反汇编保存于 `Seer/MW/type-calculation.txt`、`Seer/MW/TypeXMLInfo.il.txt`，调用索引保存于 `data/client-code/type-calls.json`。

独立验证程序 `repair/verify-type-mechanics.mjs` 解释执行提取的两个 IL 方法，不运行 DLL；逐一对比 138×138=19,044 组属性组合，差异为 0。结果见 `type-mechanics-validation.json`。这项验证只证明克制实现与客户端函数一致，不能证明整套伤害公式与服务器一致。

本系加成为 1.5，否则为 1。单属性精灵只在技能属性与自身属性相同时享受加成。双属性精灵在使用自身这个双属性，或组成它的任一单属性时，同样为 1.5。单属性精灵使用“包含自己属性”的双属性招式不加成本系。公开规则与客户端克制公式一致的部分继续沿用 `combineRelation`；双属性对双属性仍先按防守方拆开再平均。赛尔号手游资料把攻击方拆开再平均，会把圣灵·超能打电·火算成 2.5 而不是 1.5，因此不采用。伤害取整和随机浮动仍是待校准假设。

## 回合类效果的含义与结算要求

“回合类效果”是可被有关消除、保护、延长等规则操作的效果类别，不能把所有有持续时间的东西都归为一类。客户端 `effectDes` #173 直接解释为“可以被涉及‘回合类效果’相关的各种效果所影响”。异常状态、能力等级、魂印、场地效果要分别建模；持续几回合本身不足以确认它属于哪一类。

具体效果必须保存作用对象、来源、触发事件、起效时点、持续规则、消除规则，以及必要的次数/层数。客户端说明给出了不同情况：

- `buff` #3：几回合内受到特殊攻击伤害减半，影响受击伤害计算。
- `buff` #12：几回合内每次使用技能恢复最大体力的一定比例，按使用技能触发。
- `buff` #4：抵挡下几次攻击，按次数消耗，不能按回合递减。
- `effectDes` #1/#2：中毒/冻伤在每回合对手行动开始时扣最大体力的 1/8，不是统一在回合末扣血。
- `skill_effect` #180：消除对手回合类效果；#821：自身回合类效果在指定时间内无法被消除；#856：消除成功才触发恢复。必须记录“是否成功消除”，不能无条件执行后续奖励。

这些是配置说明证据，不是全部交互已经还原。0.5 回合类容器；0.6–0.7 已结算异常 1–25（含转化型与附属诅咒）。专属异常（111+）、复杂随机施加技能、魂印与场地仍需实战校准。不能因为允许装配技能，就称其效果已完整支持。

## Unity 解包揭示的机制边界

已从本地 GameLogic.dll 静态追踪战斗通知链路：

`SocketEvent.Data → UseSkillInfo → firstAttackInfo / secondAttackInfo → AttackValue → PetFightController → 表现与状态更新`。

`PetFightController.onUseSkill` 偏移 269 的日志是“服务器下发 UseSkillInfo，round=”。`AttackValue.SetData` 使用 `ByteArray.ReadSignedInt` 读取 round、lostHP、gainHP、remainHp、petStatus 等字段，偏移分别包括 35、88、112、124、160。伤害结果已经在通知中存在。另有能力等级、免疫信息、附加效果、场地 ID/回合数和印记等字段。

`BattleBuffInfo.decode` 解出 id、spType、uniqId、sourceType、sourceId、commonNum、extraNum 和可变 data。不能仅凭名字把 commonNum/extraNum 一概解释为剩余回合。`SignBuffView` 有行动开始、攻击结束、受击、回合结束、换精灵等事件处理，但这里首先是客户端表现逻辑，不等于服务器效果计算代码。

选定方法的完整静态结果保存于 `data/client-code/battle-mechanism-evidence.json`。本次没有找到完整的服务器权威战斗结算引擎。结论限于已追踪链路：解包能恢复配置、协议字段、显示机制和部分本地计算，无法据此直接还原所有效果的优先级、叠加、消除及魂印交互。后续需要逐项建立事件机制，并用真实对战记录校准当前回合/下回合、后手施加、吃药、换人和清除效果等边界。

## 模拟器默认面板能力值（2026-10-26）

战斗实验室采用经典赛尔公式（100 级、个体 31、学习力 0；来源：4399 等公开攻略，与当前 `engine.mjs` 旧裸值 `2×种族+常数` 在 plain 模式下等价）：

- **体力**：`⌊(种族×2 + 个体 + ⌊学习力/4⌋) × 等级/100⌋ + 等级 + 10`
- **其余五项**：`⌊(⌊(种族×2 + 个体 + ⌊学习力/4⌋) × 等级/100 + 5⌋ × 性格修正⌋`，提升项 1.1、降低项 0.9，**体力不吃性格**。
- **刻印**：在以上整数结果上 **平加** 刻印总属性（圣战 α 系列以 wiki 刻印页「显示值+隐藏值」核对总 230，见 `simulator/stat-presets.mjs`）。

客户端 `nature.bytes` / `mintmark.bytes` 在本仓库解码包中未随 `/tmp/seer-data-lab` 一并发布时，性格名与刻印数以 wiki 与既有 `docs/client-decoding.md` 描述为准；手游是否与页游公式完全一致尚未用实机对战校准。
