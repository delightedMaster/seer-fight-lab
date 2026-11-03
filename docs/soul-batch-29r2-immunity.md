# 魂印批次 29 第二轮 B 组：免疫类机制

本组覆盖 issue #29 第二轮中的免疫类条目。新写法在 `simulator/souls/grammar-immunity.mjs`，由 `compile.mjs` 的 `atom()` 在 `engineAtom` 之后调用。概率免疫在引擎已有的施加与能力下降判定点掷骰，不另造第二套免疫。

## 新写法

| 写法 | 编译结果 | 族 |
| --- | --- | --- |
| `N%免疫对手致命一击造成的伤害`（可带 `圣皇 有`；无百分比为 100%） | `immuneFoeCrit`（`chancePercent`） | crit-damage-immunity |
| `N%概率免疫异常状态`（N<100） | `immuneStatus`（`chancePercent`） | status-immunity-chance |
| `N%概率免疫能力下降状态`（N<100） | `immuneStatus`（`kind: statDown`，`chancePercent`） | stage-immunity-chance |
| `对方使用先制时我方不会出现异常状态` / `对手使用先手技能时，自身免疫异常状态` | `if movePriorityAbove 0` 后 `immuneStatus` | priority-status-immunity |
| `若对方先出手则本回合免疫异常状态` | `if movedFirst false` 后 `immuneStatus` | order-status-immunity |
| `若对手使用带有先手效果的技能，则受到伤害减少N%` | `modifyIncoming`，`if movePriorityAbove 0` 后 `mulIncoming` | priority-incoming-reduction |
| `先出手时N回合内免疫异常状态` | 先出手时起算的 N 回合窗口（`afterSkill` 时点） | timed-status-immunity |
| `立即恢复1/N体力`（`afterSkill`，经 `后出手时` 条件） | `heal fraction N` | timed-heal |
| `得到一块护盾，免疫一次异常状态` | `onEntry` 的 `nTimes` 1 次窗口，内含 `immuneStatus` | status-immunity-charge |
| `所有自身受到的异常状态只持续一回合` | `onEntry` 的 `statusTurnCap`（turns 1） | status-duration-cap |
| `回合类效果无法被消除` | `onEntry` 的 `protectRoundEffects` | round-effect-protect |
| `免疫并反弹对手造成的致命一击` | `immuneFoeCrit`（`reflect: true`） | crit-reflect-immunity |
| `死亡时对手有N%概率瘫痪` | `onKo` 的 `inflict`（对手，瘫痪，概率 N） | ko-status |

`100%概率免疫异常状态` 等确定性写法仍走原有路径，编译结果不变。

## 新原语与标记

- `immuneFoeCrit`（被动）：防守方的致命一击免疫。`chancePercent` 缺省为 100；`reflect: true` 时反弹。
- `immuneStatus` 新增可选 `chancePercent`（0<N<100）：每次施加或能力下降判定时独立掷一次。
- `statusTurnCap`（`onEntry`）：在 `traitState['cap:status']` 写入标记，`applyStatus` 读取后持续回合固定为 1。
- `protectRoundEffects`（`onEntry`）：在 `traitState['guard:round']` 写入标记，`hasRoundProtect` 读取。
- 次数类窗口（`nTimes`）：被挡住一次时扣减一次次数，次数用尽后窗口结束。

## 判定接入点

- 异常施加：`blocksStatus`（`inflict` 与技能效果路径）。概率免疫在此掷骰。
- 能力下降：`canStage`。概率免疫只在 `canStage` 掷骰，`blocksStatDown` 仅做确定性判断，因此每次下降只掷一次。
- 致命一击：`engine.mjs` 中致命一击成立且造成伤害后，`traitCritImmunity` 掷骰（单段与多段各自判定）。
- 招式与先后手上下文：`stepBattle` 将本回合两方招式与行动顺序记入 `WeakMap`（按 state 对象），`turnInfoFor` 为免疫查询提供 `move`（对方本回合招式）与 `movedFirst`（持有者是否先出手）。WeakMap 不进入 state，clone 与重放不受影响。
- 战斗规划：`strategy.mjs` 的 `modifyIncoming` 估算现在传入攻击招式，与结算一致。

## 约定（均为 model）

- **致命一击免疫**：免疫的是该段伤害（置 0），不只是去掉 2 倍加成。选择理由：原文写“免疫…造成的伤害”，且既有的 662（`critImmune`）已经覆盖“免疫致命一击的伤害加成”。致命一击的防御强化清除因未造成伤害而不结算。见 `CRIT_IMMUNITY_ASSUMPTION`。
- **概率免疫**：每次施加或能力下降前独立掷一次；不掷骰的转化类异常不受影响。见 `STATUS_CHANCE_ASSUMPTION`、`STAT_CHANCE_ASSUMPTION`。
- **先制 / 先手技能**：与既有“先制技能”相同，为招式先制值大于 0；判定的是对手本回合招式。见 `PRIORITY_ASSUMPTION`。
- **先出手时N回合内**：先出手一方完成出招的当回合计为第 1 回合，共 N 个回合（含当回合）。见 `TIMED_FIRST_ASSUMPTION`。
- **得到一块护盾**：原文无点数，按一次异常免疫的次数计，不吸收伤害；原文无时点，按登场时获得。见 `SHIELD_CHARGE_ASSUMPTION`。
- **持续一回合**：自身受到的异常（不含转化、含反弹到对手的部分）持续 1 回合，不掷 2~3 回合；登场时生效。见 `STATUS_CAP_ASSUMPTION`。
- **回合类效果保护**：永久生效，与技能效果 821 一致。见 `ROUND_PROTECT_ASSUMPTION`。
- **致命一击反弹**：反弹量为免疫的致命一击伤害（倍率之后、护盾与减伤之前），按直接扣血结算。见 `CRIT_REFLECT_ASSUMPTION`。

## 解锁的条目

完整解析并标为 model（无 complete）：

- effectIcon 19（2468）、25（2496）、27（2496）、32（1633）、48（2527）、49（2536）、76（2606）、120（2712）、133（2736）、199（2861）、240（2218、2219）、257（2378、2379）、353（2959）、436（2861）。

共 14 个 effectIconId、16 条魂印定义。

## 未解锁的条目

- **128**（2724）：短说明可以解析，但长说明 `限定效果（每场战斗限1次）：登场时：…` 含“限定”门控词，且“登场时：”与两条子句分在不同行，闭合语法不能跨行承接时点。长说明未通过，整条保持 unsupported。
- **337**（2938）：`翻转对手能力提升状态` 没有闭合原语（技能效果中的 `reverseFoeUp` 不是特性原语），且“首次上场”在对手能力提升为零时的时点需要另行约定。保持 unsupported。

## 共享文件改动

- `simulator/souls/compile.mjs`：增加一行 import，`atom()` 中 `engineAtom` 之后一行调用 `immunityAtom`。
- `simulator/traits/index.mjs`：`scan` 增加 `turn` 上下文（`move`、`movedFirst`）与 `descend` 选项（仅免疫查询使用，可进入正在运行的、带自身时点的窗口）；`traitBlocks` 增加 `random`、`turn` 参数，概率免疫与次数扣减；新增 `traitCritImmunity`；`isPassive` 认可 `immuneFoeCrit`。
- `simulator/traits/primitives.mjs`：新增 `immuneFoeCrit`（无操作）、`statusTurnCap`、`protectRoundEffects`；`immuneStatus` 校验 `chancePercent`，并校验 `immuneFoeCrit`、`statusTurnCap`。
- `simulator/statuses.mjs`：新增并导出 `isStatusCapped`；`applyStatus` 与 `addWeaknessLayer` 读取持续回合上限。
- `simulator/engine.mjs`：`hasRoundProtect` 读取 `guard:round`；新增 `turnPlans` 与 `turnInfoFor`；`effectContext` 的 `canStage` / `blocksStatus` / `blocksStatDown` 与 `tickStatusDurations` 的上下文传入 RNG 与回合信息；`stepBattle` 记录回合计划；单段与多段致命一击分支加入免疫判定与反弹。
- `simulator/strategy.mjs`：`modifyIncoming` 估算传入 `{move}`。对已有的“先制技能伤害减少”类魂印，规划估算将与结算一致；结算结果不变。

## 测试

新增 `simulator/soul-batch-29r2-immunity.test.mjs`（已加入 `test` 与 `test:unit`）。覆盖解析、非闭合写法保持 unsupported、概率的固定掷骰与多种子统计、先后手与招式上下文、次数窗口、持续上限、回合类保护、反弹与倒下时瘫痪、规划估算，以及同一种子重放一致。

以下旧断言因对应写法已解锁而删除（均为“必须保持 unsupported”的条目）：

- `soul-batch-29-damage.test.mjs`：`50%免疫对手致命一击造成的伤害`。
- `soul-batch-29-new.test.mjs`：`对手使用先手技能时，自身免疫异常状态`。
- `soul-batch-29-misc.test.mjs`：`先出手时2回合内免疫异常状态`（期望 unsupported 的 PARSE 行）。
- `soul-batch-29-timed.test.mjs`：`先出手时2回合内免疫异常状态；后出手时立即恢复1/3体力`。
- `soul-batch-windows.test.mjs`：同一文本在两处 unsupported 列表中。
- `soul-families.test.mjs`：`50%概率免疫异常状态`。
- `souls.test.mjs`：effectIcon 25（2496）期望“未完整解析”的断言（及其前置的 monsterId 赋值）。effectIcon 25 现在是 model，该断言改为不再成立。
