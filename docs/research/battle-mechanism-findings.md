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

## 2026-11-05：分步取整、暴击抗性与负命中等级

依据 [社区项目差异清单](community-projects-survey.md) “发现的差异” 第 1–3 项，三处引擎改动：

- **分步取整**：`B=(0.4×Lv+2)×威力×攻/防/50+2` 不取整；`T=⌊B×本系×克制⌋`；`V=⌊T×R/255⌋`，R 为 217–255 的整数。此前是一次取整，结果可能差 1。`attackRollRaw` 返回分步后的值，调用方不变；连击的变威力倍率仍在最后乘入、由调用方取整。来源：waterfast/seer-battle 文档，以及 2026 年 B 站低威力实测。
- **暴击抗性**：精灵新增可选字段 `critResist`（整数 0–100，默认 0，其它值报错）。暴击时先按原规则取整得到 ×2（含暴击伤害加成）的结果，再 `⌊伤害×(100−抗性)/100⌋`。例：100 → 200 → 35% 抗性 → 130。非暴击不计。来源：waterfast 与 deepdiver 文档。免疫暴击时的反弹伤害仍按未削减的暴击伤害计算，尚未核对其规则。
- **负命中等级**：命中等级为 −1 至 −6 时分别为 85/70/55/45/35/25%，超出范围截断；正等级仍为 `(2+n)/2`。此前负等级也用 `2/(2−n)`。来源：waterfast、jiangshibiao。

以上改动使部分既有测试的期望伤害与战斗摘要哈希发生变化。逐行比对三组摘要共约 490 场战斗的日志：每次命中的伤害数字只变 1 点，累积后最多差 4 点，胜负全部未变；少数战斗因某次 ±1 跨过了击倒或阈值，后续出手与随机数位置随之不同。新测试见 `simulator/damage-rounding.test.mjs`。

## 时点与顺序修正（2026-11-05，#34 / #35，规则版本 base-lab-0.14）

- **挑战方**：`state.challenger`（0/1）。未指定时取种子奇偶，不消耗战斗随机数。双方都用药时挑战方先结算。
- **同时点顺序**：回合开始时被挑战方先（`turnStart`、回合光环、回合开始类技能效果）；战阶结束（`battlePhaseEnd`）与回合末魂印（`turnEnd`）按先手方先；**通用 `end` 结算节点**（异常跳伤/回合扣减、回合类光环倒计时、护罩计时）已于 2026-12-12 校准为**房主 / 被挑战方优先（`startOrder`）**（见文末校准节）。
- **回合开始类技能效果**（如 39 降 PP）：移到先后手判定之前；被控的一方当回合不生效。
- **攻击方机制**：命中后的同一时点，受击方的受击触发、对手技能后触发和魂印 `afterHit` / `afterDamage` 先结算，攻击方的技能附加效果和魂印 `afterSkill` / `afterAttack` 后结算。
- **4 / 5 / 585**：「使用」包括 miss，未命中时也结算。
- **吸取能力提升**（425、1180）：在命中后、伤害前（`power` 节点）吸取；1180 的必定致命仍在攻击后授予。
- **821**：只有后出手施加时回合数 +1。
- **魂印 #208（2882）**：回合开始时判断对手体力是否低于 25%，本回合中途被打到 25% 以下不会当回合瞬杀。

测试见 `simulator/battle-order.test.mjs`、`simulator/soul-turn-start-execute.test.mjs`。`docs/skill-coverage.json`、`docs/skill-limitations.json` 仍标 0.13，需要在有 seer-data-lab 数据的环境运行 `npm run audit` 重新生成。

## 连击与变威力（2026-11-05，用户确认）

- **连击**（「1 回合做 x~y 次攻击」）：按官方说明 L99《关于暴击对连击的影响》（经 simulation-battle-system 引用），一次伤害公式 ×N。浮动和暴击各判定一次；增减伤、保底、护盾、残留体力、点数减伤、吸血都按整段结算一次。日志只有一行伤害，带「N 段」。
- **变威力**：本技能的命中效果把威力改成了与配置不同的值（例如 118 固定威力、431 条件翻倍；没有触发时不算）。依据 PVE 百科「变威力」、官方说明 L128：
  - 不受烧伤等面板威力减半影响；
  - 结算靠前的增伤无效：攻击方的回合类伤害提升光环（如 53），以及攻击方魂印 / 特性的增伤与威力提升（`modifyOutgoing` 的倍率与威力改动被撤回，致命一击等其他改动保留）；本技能自身的 `outgoing` 效果和受击方的伤害修正仍然有效；
  - 暴击时先破防，再按破防后的防御用同一浮动值重新结算。
- 尚未处理：威力宝石、「部分连击先破防」、具体哪些增伤算「结算靠后」。策略模拟的期望伤害仍按旧近似。

## 双方必先（2026-11-05，用户选定华尔兹）

双方都使用必先、且必先优先级相同时，**被挑战方先出手**，不再比较先制和速度，也不掷随机（华尔兹《出手、出手权、出手流程、攻击方机制》）。PVE 百科写的是挑战方先，不采用。

**必先等级**按 PVE 百科「出手顺序」的必先优先级（华尔兹原文受验证码限制未能读取，用户选定此表）：远古少量 boss 必先 > 魂印必先 > 攻击条件必先 > 少量 boss 受击必先 > 攻击自爆必先 > 属性自爆必先 > 蒂朵自爆必先 > 属性下回合无条件必先 > 攻击下回合无条件必先 > 低于 200 必先 > 低于 250 必先。「现代 boss 小翅膀必先」实际是先制 +300，不算必先。等级不同时高等级先；同一等级由被挑战方先。实现：`FIRST_TIER`（`effects/conditional-crit-priority.mjs`），必先给先制加 `1000 × 等级`，`forcedTierOf` / `bothForcedFirst` 读出等级。

已实现的必先来源（等级数值见 `FIRST_TIER`，12 最高）：

| 效果 | 内容 | 等级 |
|---|---|---|
| 694、666、1552、83（雄性） | 下 N 回合必先（83 所有技能，其余只限攻击） | 按施加技能：属性技能 → 属性下回合无条件必先，攻击技能 → 攻击下回合无条件必先 |
| 777、827、1310、1817、823 | 消除 / 吸取 / 消除回合类成功，或当回合未击败对手，则下 N 回合技能必先 | 同上（这些都是攻击技能 → 攻击下回合无条件必先） |
| 1251、1634 | 自身体力低于 200 / 250 时本技能必先 | 低于 200 必先、低于 250 必先 |
| 1412 | 自身体力低于 300 时本技能必先 | 低于 300 必先（列表没有，假设排在最后） |
| 1630 | 对手当回合选择攻击技能时本技能必先，命中后 X% 附加异常 | 攻击条件必先 |
| 801 | 消除能力提升成功则下 N 回合必先，下 M 回合造成的伤害恢复自身体力（按 100% 伤害，假设） | 攻击下回合无条件必先 |

假设：「消除 / 吸取成功则下 N 回合必先」一类按「下回合无条件必先」计（条件只决定是否获得）；「攻击条件必先」留给当回合按条件必先的攻击技能（如 1630）。同时持有多个必先时取最高等级，只计一次。

尚未实现：作用于下只精灵的 435 / 574 / 754 / 873 / 1275 / 1812（单挑不涉及），以及魂印必先、boss 必先。

## 魂印「使用」类条款的时点（2026-11-05，#34，魂印规则 soul-rules-9）

新增自身「命中前」节点 `beforeSkill`：扣 PP 之后、命中判定之前，受击方 `beforeFoeSkill`（如技能无效）之后；被对手魂印无效、未命中时都会触发。编译器把以下条款从 `afterSkill` / `afterAttack` 改到这里（`souls/compile.mjs` `useTiming`）：

- 「使用技能时 / 每次使用技能 / 所有技能」概率附加异常或能力变化（skill-status-inflict、skill-stage-chance）；
- 「使用攻击技能 / 所有攻击技能」概率附加异常（attack-status），加 `attackMove` 限定为攻击技能；
- 「每回合若自身后出手」降 PP，以及「每次使用攻击技能」降 PP / 消回合（foe-pp-reduce）。

需要命中或伤害的条款（固定伤害、百分比伤害、「每次造成伤害高于 N」、吸血）仍在命中后结算。这是用户确认的规则，不额外记作假设，原为 complete 的魂印保持 complete。测试见 `simulator/soul-use-timing.test.mjs`。

技能侧同理（2026-11-05）：技能被对手魂印无效（狮盔 / 龙威类）时，本技能的 `onUse` 效果（连续使用计数等）照常结算，4 / 5 / 585「技能使用成功时」也结算（`voided` hook）；只在未命中时触发的效果（如 1282 未命中则自身死亡）不结算。魂印重生后「N 回合内」威力提升不再计入重生所在回合的剩余部分（`nextTurns`，#207）。

## 魂印时点词的统一映射（2026-11-05，#34）

按时点表（`docs/battle-timing-nodes.md`，分支 `docs/battle-timing-nodes`）和已确认约定，魂印时点词映射如下：

| 时点词 | 引擎 hook | 说明 |
|---|---|---|
| 登场时 | `onEntry` | 单挑只在第 1 回合前触发一次 |
| 回合开始时 | `turnStart`；只影响先制的用 `priority` | `priority` 在回合开始之后、先后手判定时结算，体力等条件在两者之间不变（#317） |
| 使用技能时 / 所有技能 / 每次使用（攻击）技能 | `beforeSkill`（攻击限定加 `attackMove`） | 「使用」包括 miss 与被魂印无效；需要命中或伤害的条款除外 |
| 自己出手时 | 不限先后手；改伤害的用 `modifyOutgoing`，其余在出招后 | 出手 = 成功使用技能（#367 已去掉「先出手」条件） |
| 先 / 后出手时 | 「先手/后手」（无「出」字，如 `#95`）：`turnOrder + hasFirstPriority`；「先/后出手时」非伤害类（`#156`/`#175`/`#199`/`#209`/`#370` 回血/`#392` 害怕/`#429`/`#436`）：`beforeSkill + movedFirst`；固伤类（`#370`/`#392` 固伤）：`afterSkill + movedFirst` | 2026-12-12 已按《时点一览》§4、§5.1 及华尔兹原文（`opus/524556974477668340`）全部校准并消除旧文案冲突 |
| 攻击时 / 每次攻击 | 改伤害：`modifyOutgoing`；附加异常 / 固伤：`afterAttack` | 按效果内容区分（#70、#136） |
| 受到攻击 | `afterHit` | 命中即触发，伤害为 0 也算 |
| 受到伤害 | `afterDamage` | 必须实际掉血 |
| 战斗阶段结束时 / 回合结束时 / 濒死不败结束 | `battlePhaseEnd` / `turnEnd` / `unbeatenEnd` | 已于 2026-12-12 完整拆分：战斗阶段末（`battlePhaseEnd`）→ 回合结束魂印（`turnEnd`）→ 通用 `end` 节点（房主先）→ 回合末死亡结算 → `unbeatenEnd` |
| 未写时点的条件效果 | 异常 / 恢复：`turnEnd`；固伤：`afterAttack` | #111、#71、#65 与 #93、#62；记作假设 |

## 统一攻击红伤结算管线（2026-11-13，#41；2026-12-12 按《时点一览》校准）

参考《赛尔号怀旧服结算顺序》、本地 [时点一览](../mechanics-reference/timings/时点一览.md) / [术语一览·九：增伤与减伤](../mechanics-reference/glossary/09-增伤与减伤.md) 及 `deepdiver-997/simulation-battle-system`（`DamagePipeline` / `battleFsm.cpp`），攻击伤害在公式（含 `attackRollRaw`、暴击倍率/暴击抗性、`× hitCount` 连击次数）之后，按统一 11 阶段管线（`simulator/damage-pipeline.mjs`）顺序结算：

| 顺序 | 管线阶段 (`DAMAGE_PHASES`) | 语义类别 | 归属来源与核心规则 |
|---|---|---|---|
| 1 | `REDUCE_TRAIT` | `MITIGATE` | 通用特性·坚硬（乘算减伤）与异常易伤 `11 衰弱`（`incomingWeaknessMultiplier`），先于高伤检测结算 |
| 2 | `GUARD_DETECT` | `DETECT` | 受高伤检测（犀牛类魂印 `modifyIncoming` 的 `incomingCompare`）。读取 `AMP` / `AMP_EXTRA` 之前的基础红伤，因此后续增伤可在检测后抬高最终伤害（「693 穿犀牛」） |
| 3 | `AMP` | `AMP` | 通用增伤（**加算** `ampAddPct` 求和后一次乘算取整）：强袭/精神、非「额外」技能增伤（`488/567/999/1021/1086/1152/1198/1357/1360/1439/1472/2003/2183`）、非「额外」回合增伤光环（`53/42/776/827/920/1010/1044`）、魂印与套装 `modifyOutgoing`。**变威力对本阶段中的回合光环与魂印/套装增伤保持无效** |
| 4 | `AMP_EXTRA` | `AMP` | 额外增伤（**乘算**逐项连乘）：带「额外」字样的回合光环（`693/913/1111/1124/1179`）与即时技能效果（`769/842/986/1048/1103`）、技能 `incoming` 钩子（`88` 概率 N 倍伤害）、异常易伤（`23 致命诅咒`）与 `36 狂暴`，以及前置保底 `preReduceFloor`。**本阶段对变威力保持有效** |
| 5 | `REDUCE_FLAT` | `MITIGATE` | 点数减伤（**先于百分比减伤**）：技能固定减伤（`408/463/624/665/969/1153/1171`、次数型 `811/1202`）与受限点数减伤 |
| 6 | `REDUCE_PCT` | `MITIGATE` | 百分比减伤：**加算槽**求和限制在 `[-100, 100]`（`127/491/599/1265/1548/1584`）；**乘算槽**连乘（`44` 特攻减半、`50` 物攻减半、`41` 火系减半、`54` 使对方攻击伤害减半、魂印 `mulIncoming` / `mulIncomingPerMissing`）。**减伤结果（`totalFactor < 1`）按实机口径向上取整（`Math.ceil`，含浮点误差归一）**，易伤（`totalFactor > 1`）向下取整；魂印无条件点数减伤 `traitFlat` 位于本阶段之后 |
| 7 | `FLOOR` | `AMP` | 保底伤害（`447`）：在减伤区之后、锁伤与挡伤之前生效 |
| 8 | `CAP` | `MITIGATE` | 伤害限制（`125/766`）：在保底之后、挡伤之前生效；可被效果 `697`（「无视伤害限制效果」）穿透 |
| 9 | `BLOCK` | `BLOCK` | 挡伤 / 免伤归零与伤转体：攻击免疫、`46` 抵挡 N 次、攻击伤害免疫（`699` 穿透免疫类）、条件免伤（`1034` 免疫全伤害、`576/874` 免疫低于阈值、`741` 免疫高于阈值、`525` 概率免伤）、暴击免疫归零（`traitCritImmunity`）及 `convertAttackDamage`（伤转体） |
| 10 | `DETECT` | `DETECT` | 受击检测 / 反伤：`21` 伤害反弹与暴击免疫反弹判定（实际反伤值仍以护盾结算后的扣血或暴击免疫分支为准） |
| 11 | `FINAL_CORRECT` | `MITIGATE` | 最终修正与护盾吸收（不被「使对手挡伤失效」打断）：`49` 点数抵挡 → 资源护盾 `shield`（`1568/2079` 无视资源护盾但仍受 `49` 吸收），其后再接致死保底（`68` / `8` / `surviveLethal`） |

关键不变量与对局数值变化记录：
- **整段技能无效不进管线**：当命中前被 `beforeFoeSkill`（狮盔 / 龙威等 `skillNegated`）或失明/闪避阻止攻击时，不执行本管线，因此次数型减伤（`811/1202/1265`）与护盾均不被消耗。
- **「使对手挡伤失效」（`damageSuppress`）边界**：仅跳过 `BLOCK`（#9）与 `DETECT`（#10，含反伤），**不跳过** `REDUCE_FLAT` / `REDUCE_PCT` / `CAP` 等 `MITIGATE` 减伤、不跳过 `FLOOR`（#7）与 `FINAL_CORRECT` 护盾（#11）。
- **与旧版结算的数值差异**（见 `simulator/damage-pipeline.test.mjs`、`simulator/effects-defense.test.mjs`、`simulator/soul-batch-damage.test.mjs`）：
  1. **点数减伤先于百分比减伤**：`100` 伤害配合 `flat: 20` 与 `pct: 50`，由旧版 `100 × 0.5 - 20 = 30` 变为 `(100 - 20) × 0.5 = 40`；`44/50/41` 并入 `REDUCE_PCT` 后同样先于 `447` 保底、`125` 锁伤与 `46/576` 挡伤。
  2. **增减伤区移至暴击/连击公式之后**：`53/54` 及魂印 `modifyOutgoing` / `mulIncoming` 从公式内挪至 `AMP` / `REDUCE_PCT` 后，普通命中与旧版等价，暴击命中有 1 点向下取整差异（`soul-batch-damage.test.mjs` 种子 `1` 与 `6` 分别由 `216→217`、`260→261`；150 场回归摘要 `effects-defense` / `effects-crit-priority` / `effects-execute` 随之更新）。
  3. **保底 `447` 与锁伤 `125` + `697` 交互**：高减伤将伤害压低时由 `447` 抬回保底值，随后若无 `697` 则再受 `125` 上限截断；携带 `697` 时跳过 `CAP`，保底与常规输出皆可穿透 `125/766`。
  4. **犀牛阈值 `GUARD_DETECT` 与 `693`**：`693` 与技能增伤处于检测之后，基础伤害未达阈值时不会被增伤连带触发高伤减免。
  5. **变威力与 `693` / 异常增伤**：变威力（如 `118`）在公式后依然保留 `693`（`AMP_EXTRA`）与 `11 衰弱` / `23 致命诅咒`，同时屏蔽公式前/早期的 `53` 等 `AMP` 光环与魂印增伤。

## 必先、连击、变威力后续与期望伤害对齐（2026-11-13，#42）

1. **资料核对与假设确认**
   - **效果 `801` 回血比例**：经 4399 赛尔号技能页（如 `17793 盛世华光`、`32202 超音速俯冲`）核对，描述为「消除成功则下 2 回合必定先出手且造成的伤害恢复自身体力」，`argsNum = 2` 仅为必先回合数与恢复回合数，未写百分比，按 100% 造成伤害恢复与资料一致。
   - **效果 `1412`「低于 300 必先」档位**：核对 PVE 百科「出手顺序」必先表（`低于 200 > 低于 250 > 现代 boss 小翅膀(+300)`），`below300` 未列入原表且触发门槛比 `below250` 更宽，继续排在 `below250` 之后（`FIRST_TIER.below300 = 1`，记作假设）。
   - **作用于下只精灵的必先（`435 / 574 / 754 / 873 / 1275 / 1812`）**：经检查 `simulator/effect-families.mjs` 的 `out-of-scope` 分类已覆盖全部 6 个效果（命中「下只」「己方」「牺牲」「下回合出场的精灵」），单挑不涉及切宠，继续保持不注册并归为 `out-of-scope`。
   - **效果 `694` 日志标签**：修正 `simulator/effects/conditional-crit-priority.mjs` 中 `694` 的注册标签（`'下N回合攻击必定先出手'` → `'攻击必定先出手'`），消除 `announceTurn` 拼接后出现的「下 N 回合下N回合…」重复。

2. **被未实现效果挡住的高频技能效果（共 8 个）**
   - `593`（`simulator/effects/conditional-damage.mjs`）：按己方或对手指定能力实时值（`GAME_STAT_KEYS[a[1]]`）的百分比附加粉伤（含变化类招式，参考 `459` / `943` 与 4399 `16333 圣光创世盾` 等技能描述）。
   - `1252`（`simulator/effects/conditional-damage.mjs`）：体力低于 `1/a[0]` 或更严格阈值 `1/a[2]` 时在 `outgoing` 阶段追加 `AMP` 增伤（较高阈值替代较低阈值，不叠乘）。
   - `985`、`980`、`1030`（`simulator/effects/conditional-triggered.mjs`）：`985` 吸取对手能力提升成功后挂出延迟 `blockStatus` 光环（下 `N` 回合对手属性技能无效）；`980` 先出手时当回合挂 `blockStatus`（`turns: 1`）；`1030` 反馈自身能力下降成功后按客户端异常编号令对手异常。
   - `1179`（`simulator/effects/conditional-round-clear.mjs`、`simulator/effects/registry.mjs`、`simulator/engine.mjs`）：消除对手回合类效果成功后授予次数型（`countBased: true`，不被消回合清除）`AMP_EXTRA` 增伤光环，仅在实际发起攻击命中结算后通过 `consumeOutgoingAuraCharges` 消耗 1 次。
   - `728`（`simulator/effects/conditional-damage.mjs`、`simulator/effects/registry.mjs`、`simulator/engine.mjs`）：命中后在己方挂同回合 `pending` 标记，在回合末按先手优先顺序检查此时仍处于能力强化状态则直接减少对手 `1/a[0]` 最大体力（`direct` 通道）。
   - `562`（`simulator/effects/conditional.mjs`）：施加 6 项自身能力变化向量，对手处于对应异常状态时翻倍。

3. **策略期望伤害对齐（`simulator/strategy.mjs`、`simulator/strategy-search.mjs`）**
   - `expectedDamage` 复用统一 `power` / `outgoing` 钩子求期望威力（`61 / 70 / 118 / 604 / 1129` 取均值/期望并保留 `moveStreak`）；变威力招式不再被烧伤等降低威力、屏蔽魂印与非额外 `AMP` 光环，保留 `AMP_EXTRA`（`693 / 1179` 等）与异常易伤。
   - 连击按「单次公式 × 段数」汇总后走单次 `computeAmpPhase` → `computeAmpExtraPhase` → 单次守卫/减伤/点数护盾/资源护盾管线，并在 `commitCharges` 时同步扣除 `1179` 次数。
   - `strategy-search.mjs` 的 `bestDamagingMove`、`evaluateStateValue`、`isDamagingAction` 改用 `effectiveMovePower`（覆盖 `61/70/118/604` 等零基础威力攻击），`approximateTransition` 向 `expectedDamage` 传入 `movedFirst`。

4. **刻印宝石装备槽与 36 类（245 枚）宝石结算（`simulator/equipment/gems.mjs`、`simulator/app.mjs`、`simulator/engine.mjs`、`simulator/strategy.mjs`）**
   - **配置与界面**：`equipment.gems` 按 `{ [moveId]: gemId }` 绑定至普通技能槽位，**第五技能禁止镶嵌宝石**（前后端均校验并拒绝）。UI 在每个普通技能行提供按家族分组的宝石下拉槽并在对局卡片与记录中显示。
   - **全部 36 类客户端宝石接入**：
     - 状态/能力/固伤/真伤类：冻伤 `14`、烧伤 `12`、中毒 `11`、速度/攻击/特攻/防御/特防+1 `4`、固伤 `29`、疲惫 `22`、麻痹 `10`、失明/失神/冰封/焚烬/感染 `756`、真伤 `1528`。
     - 威力与克制增减伤：威力宝石 `1402..1411`（仅对固定威力攻击技能在 `modifyOutgoingPowerForStatus` 与魂印威力乘区之后追加固定威力，不受威力提升/下降或烧伤减半加成，对变威力/新连击无效）；逆命宝石 `1712..1716`（仅对非变威力微弱攻击 `0 < factor < 1` 概率变为 `1`）；绝命宝石 `1707`（仅限 PVP，克制 `factor > 1` 走 `AMP`，对变威力有效）；强能宝石 `2183`（仅限 PVP）；竭力宝石 `2215`（仅限 PVP，按已消耗 PP 比例每 20% 追加 `AMP`）。
     - 暴击与爆伤：致命一击宝石 `543`（与 32934 等技能共用 `critBonus`）；爆伤宝石 `2216`（仅限 PVP，与 38067/38353 共用 `critDamagePct`）。
     - 先制与命中：疾风宝石 `1912..1916` / 迅雷宝石 `1917..1921`（体力低于阈值时 `priority +1`）；真目宝石 `2184..2188`（仅限 PVP，命中率提高并抵消对应命中等级下降）。
     - PP 与吸血/护盾/异常：活力维持 `1703`（不消耗 PP）、活力消耗 `1704`（仅限 PVP，降对手全 PP 1 点）、活力恢复 `1705`（恢复自身全 PP 1 点）、活力保留 `2517..2521`（仅限 PVP，在场前 `N` 回合被 `583 / 1237 / ppZero` 归零时保留 1–2 PP）；追命 `1706`（仅限 PVP，命中且红伤为 0 时吸取对手最大体力）；秘咒 `2511..2515`（仅限 PVP，下次 >50%..70% 异常概率提高，抗性忽略条款暂未建模并记入限制说明）；失力 `2516`（仅限 PVP，按对手负能力总和减少当回合对手攻击红伤）；护盾/护罩回溯 `2522 / 2523`（仅限 PVP，按上回合损失护盾/护罩回溯至多上限值）。

5. **#42 暂留未实现部分（待后续专题确认或扩展）**
   - **魂印必先（`753 / 1090 / 1129 / 1714`）与 Boss 必先（远古 Boss、Boss 受击、小翅膀先制 `+300`）**：经逐条核对，`753` 圣灵谱尼（轮回/切换）、`1090/1129`（有限次数燃血）、`1714`（全队阵亡计数）均属未支持的多宠/复合魂印框架；Boss 框架亦属单独专题，本次暂不接入。
   - **「部分连击先破防」**：变威力及新连击的暴击破防已由 `earlyBreak` 覆盖；动态连击数技能（如 `484` 每次命中+1 连击）共 30 个技能尚未单独建模，留待后续扩展。

## 2026-12-12：对照《时点一览》的全面时点校准（#39 / #4 / #6）

以本地 [时点一览](../mechanics-reference/timings/时点一览.md)、[简化版时点一览](../mechanics-reference/timings/简化版时点一览.md) 及 [术语一览·一～十](../mechanics-reference/README.md) 为准，对引擎（`simulator/engine.mjs`、`simulator/damage-pipeline.mjs`、`simulator/statuses.mjs`、`simulator/effects/`）完成了两阶段全面校准：

1. **技能效果前置与睡眠解除（Phase 1）**
   - **`skillEffect` 节点（伤害前即时消回合）**：`180` 及同族即时「消除对手回合类效果」在命中后、伤害计算前生效，使对手的回合类减伤/挡伤光环无法抵挡本次攻击。
   - **睡眠解除时点**：受攻击技能命中后、进入盔/挡伤之前解除睡眠（`maybeWakeFromSleep`）。
   - **伤转体与无条件点数减伤**：`convertAttackDamage` 移至 `BLOCK` 阶段；魂印无条件点数减伤 `traitFlat` 移至 `REDUCE_PCT` 之后；支持前置保底 `preReduceFloor`。

2. **伤害管线、异常通道、行动结束扣 PP 与 `end` 通用节点（Phase 2）**
   - **早期红伤管线重排与减伤入算**：`REDUCE_TRAIT`（衰弱 11 + 坚硬）→ `GUARD_DETECT`（犀牛）→ `AMP`（强袭/精神 + 加算增伤）→ `AMP_EXTRA`（693/88/致命诅咒 23/狂暴 36 + `preReduceFloor`）；`REDUCE_PCT` 中减伤结果（`totalFactor < 1`）改用 `Math.ceil` 入算（含 `1e9` 浮点误差归一），易伤仍用 `Math.floor`。
   - **异常状态通道与衍生弱化**：中毒/冻伤/烧伤/流血/混乱/寄生（1/2/3/4/10/12）走 `trueDamage` 通道（对手行动开始时）；束缚结束（14）/ 烈焰诅咒（22）/ 沉默（25）走 `percent` 通道并经 `applyPinkDamage` 受护罩与粉抗结算，22/25 受宙变之殢冻结跳过，25 对手 0 血时不触发；冰封→速-1、焚烬→命中-1、感染→双攻-1 等衍生弱化无视对手免弱；补齐异常 34「神游」结束后转化为 2~3 回合「失神」。
   - **自然 PP 扣减移至行动结束（`finally`）**：出招自然扣 1 PP 移至本次行动 `finally` 块执行，使行动过程中的 PP 判定、回满与 `2151`/`2153` 等返还标记（`slot._ppRefunded`）口径一致。
   - **通用 `end` 节点房主优先**：`tickStatusesOnRoundEnd`、`tickRoundEffects`、`tickGuardTimers`、`tickStatusDurations` 统一按 `startOrder`（房主 / 被挑战方先）结算；`battlePhaseEnd` 与 `turnEnd` 仍按 `firstOrder`（先手方先）。
   - **行动结束致死保底**：`506` / `1068` 使用 `actionEndEndure: true`，保底仅保护至本次行动内致死，避免跨阶段残留异常。

3. **先手权与实际先后出手三态分离（#4）**
   - **弃权 / 换人跳过先手判定**：任一方放弃出招或切换精灵（`anyGaveUp`）时，不执行先后手判定并将本回合 `_roundPriority` 归零。
   - **双轨信号**：引擎将 **先手权（`firstSide` / `hasFirstPriority`）** 与 **实际先后出手（`movedFirst: true | false | null`、`turnIndex: 0 | 1 | null`）** 彻底分离——实际先出手者 `movedFirst === true`，实际后出手者 `movedFirst === false`，未实际出招（被控、弃权、击倒跳过等）为 `null`（既非先出手也非后出手；miss 仍计入已出手）。

4. **延迟死亡结算与三节点 `resolveDeathCheckpoint`（#6）**
   - 将原 `noteKo` 拆分为两步：
     - **`tryImmediateRebirth`（0 血瞬时保命/复活）**：在伤害将 HP 压至 0 的当下立刻结算不屈/复活类机制（`rebirth`、`lingshenRebirth`、`inkalosHolyBlessing`、`maluodisiTryRebirth`、`2610`、盖亚延迟不屈等）。
     - **`finalizeDeath`（延迟死亡终结）**：仅在 3 类标准节点调用 `resolveDeathCheckpoint`（先结算防同归于尽，再统一触发 `onKo`、死亡切宠/终局）：
       1. 回合开始前与行动开始异常跳伤后；
       2. 每次行动结束（① / ②，在自然 PP 扣减之后）；
       3. `battlePhaseEnd` 之后与回合末 `end` 通用节点之后（③，早于 `unbeatenEnd`）。

5. **「N 回合内」与异常回合数口径确认（#39 对齐）**
   - **回合类持续时长按类别区分**（详见 [round-binding.md](../design/round-binding.md)）：
     - **立即释放（「N 回合内」，含施放当回合）**：`grantTurn` / `skillGate` / `turnGate`，当回合立即生效并在当回合 `end` 节点 `-1`；
     - **延迟释放（「下 N 回合」，不含施放当回合）**：`delayedAura`（`delay: 1`）与 `turnAura`（`turns + 1, born: round`），从下回合起完整覆盖 `N` 回合；
     - **后手不空转延长**：`821` / `1432` / `1784` / `2516` 等按技能说明在后出手时额外 `+1` 回合。
   - **异常回合数**：按 [术语一览·十：异常状态](../mechanics-reference/glossary/10-异常状态.md) 与 [时点一览 §7.③](../mechanics-reference/timings/时点一览.md)，战斗阶段附加的异常在施放当回合 `end` 通用节点正常 `-1`；唯有在 `end` 节点之后才衍化生成的异常（冰封→冻伤、焚烬→烧伤、感染→中毒、诅咒→三诅咒、神游→失神、空定→沉默、超频→瘫痪）晚于扣减，次操作时呈现完整 2~3（或 1~2）回合。引擎当前实现与实机一致。

6. **Issue #39 剩余 4 项按《时点一览》与实机专栏终审闭环**
   - **先手权 vs 实际出手与 `#95`**：新增 `hasFirstPriority` 谓词，统一 4 处旧批 assumption 文案；`#95`（「先手时 20% 概率使对手烧伤」）按《时点一览》§4 迁至 `turnOrder + hasFirstPriority`（被控但点击技能仍获先手权触发）。
   - **魂印「先 / 后出手时」命中前分流**：按《时点一览》§5.1 与华尔兹原文（`bilibili.com/opus/524556974477668340`），非伤害类条款（`#392` 害怕、`#370` 回血、`#156`/`#175`/`#199`/`#209`/`#429`/`#436`）前移至 `beforeSkill`（命中前，未命中或被对手魂印无效也触发），固伤类条款（`#392` 150 固伤、`#370` 200 固伤）保留 `afterSkill`；同时核对了华尔兹原文必先等级表（`魂印必先 > 攻击条件必先 > 表姐自爆 > 幻影蝶自爆 > 无条件必先 694 > 低体必先 1251`），与现有 `FIRST_TIER` 一致。
   - **首登窗口计数**：`runEntry` 维护 `entryCount`，将 `首次上场，对手当回合技能失效`（`grammar-engine.mjs` / `grammar-r3.mjs`）从写死全局 `roundIs: 1` 改为 `turnsOnFieldIs: {n: 1, firstEntry: true}`（首发与 6v6 中途首次切宠当回合均算第 1 回合，二次切宠不重复触发），`首回合受致命伤留 1 血` 改为 `turnsOnFieldIs: {n: 1}`。
   - **反弹压至 0 血后的普通回血禁复活**：经希拓Hitto《赛尔号简易回合流程》（`opus/1050409358359265286`）、玛洛迪斯机制解析（`opus/1145764169274884101`）与科罗丽娜机制解析（`opus/633726869906128921`）交叉核对，实机在死亡结算节点①/②前处于「0 血未阵亡」状态，但**普通回血/吸血/续航在体力为 0 时一律不触发**，仅伤转体（`时点一览 L266`）等特例允许 0 血回血；在 `restoreWithTraits` 与 `ctx.heal` 加入 `f.hp <= 0 && !allowZeroHp` 守卫，仅为伤转体（`pipe.convertedToHeal`）放行 `allowZeroHp: true`。

## 2026-12-14：DS-001 通道核验、吸取体力抗性收口与回复量独立结算校准

经 BWIKI《对战机制》（2026-12-11 更新）、2025-08-01 极渊DS-001 首发公告文本、腾讯频道（`星辰万象·天启星魂解析`）、B站机制实测专栏（《粉伤及其引申》《寒吟·龙裳》《魂帝·天循道》）与本地《术语一览·一》《极渊DS-001》《帝录天锋》《混沌地王莱茵哈特》《蓓丽安特》脑图交叉论证，完成以下收口：

1. **极渊DS-001（`4797`）魂印回合末吃 200 月亮通道确认**：
   - 虽然客户端后期文案改写为「附加等量固定伤害」，但 2025-08-01 首发文本原文为「造成等量百分比伤害」，且社区实机测试为 `130粉，百伤`（与吃月亮底层统一走百分比伤害的历史改动一致）。因此 [4797-ds001.mjs](../../simulator/spirits/4797-ds001.mjs) 保持 `'percent'` 通道并补充实机说明注释；其余核心技能（`2303`/`971`/`1679`/`1814`）亦全部按 `percent` 走抗性管线。
2. **统一 `drainFrom` 原语，消除吸取体力绕过抗性与子通道写反**：
   - 将 [ops.mjs](../../simulator/effects/ops.mjs) 的 `drainFrom(ctx, target, amount, channel = 'percent')` 从硬编码 `'direct'` + `heal(removed)` 升级为与 `skillDrain` 对齐的统一原语（走 `applyChanneledDamageResult` 完整粉伤抗性/免疫/护罩管线，并按原始 `amount` 独立回血），同时由 `simulator/kernel/index.mjs` 统一导出供精灵插件复用。
   - 通用魂印原语 `primitives.drain`（整数点数走 `fixed`、比例走 `percent`）、`stateful-ops.counterDrain`（`percent`）、SE `955`（`fixed`）、SE `1226` 奥斯卡 `turnEndNoHitDrain`（`fixed`）全部收口走抗性管线。
   - `engine.mjs` 新增共享模块级粉伤结算器 `resolveStandalonePinkDamage`，供脱离 `stepBattle` 闭包的切宠吸取 **SE `2481`（格劳恩斯王·焚罡九虺）** 与异常免疫吸取 **SE `2059`（净世新生 `immuneStatusDrain`）** 复用，完整经过抗性（含魂印额外抗性、`FULL_PINK_RESIST`）、免粉、减粉、增粉、锁粉、护罩（含破罩事件）与锁血。
   - 修正 5 处 `fixed` / `percent` 子通道写反：SE `1189`/`1362`/`1613`（`conditional.mjs`）、SE `1903`（`meta-batch11b.mjs`）、SE `2477`（`4903-dilu.mjs`）、SE `1752`（`meta-batch1b.mjs`）改走 `fixed`；`emperorDrain`（`registry.mjs`）比例吸取改走 `percent`。
3. **修复 11 处回复量因对手抗性/护罩/免粉减少的问题**：
   - 天启星魂（`4677-starsoul.mjs`）、帝录天锋两处魂印吸血（`4903-dilu.mjs`）、冥王·苍月影（`meta-ops-b13.mjs`）、混沌地王莱茵哈特（`meta-ops-b3a.mjs`，同步修正其无强化回合末护盾按标称 `min(400, amt)` 结算）、魂帝·天循道（`meta-ops-b4a.mjs`）、万霆神律·雷伊（`meta-ops-b3b.mjs`）、SE `1752`（`meta-batch1b.mjs`）以及吐月亮类 SE `2168`（`meta-batch2b.mjs`）、SE `1144`（`conditional-heal.mjs`）、SE `1709`（`conditional.mjs`）统一改为按标称值独立结算回复量。
