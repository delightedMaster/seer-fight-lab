# 第 29 号议题第二轮 C 组：伤害类魂印

本组在 `souls/issue-29-r2` 之上补齐伤害类缺失机制，分支 `souls/29r2-damage`。新写法由 `simulator/souls/grammar-damage-r2.mjs` 的 `damageR2Atom()` 识别，`compile.mjs` 的 `atom()` 在 `engineAtom` 之后调用一次。

## 解锁的 effectIcon（16 个，共 20 条怪物关联）

均为 `model`（带约定）的条目：38、39、118、167、210、226、245、338、340、342、344、350、351、371、554。

`complete`：231（草系技能威力提升5%，无需约定）。

## 新写法

| 写法 | 时点 | 规则族 | 原语 / 谓词 |
| --- | --- | --- | --- |
| 致命一击造成的伤害提升N% | modifyOutgoing | crit-damage-increase | `critDamage` |
| 自身受到的伤害不足N，则战斗阶段结束时对手有M%概率流血 | turnEnd | turn-end-threshold-status | 谓词 `roundDamageTaken` |
| 若对手造成的伤害超过N则恢复M HP | afterHit | hit-heal-conditional | 谓词 `strikeDamage`（既有）、`heal`（既有） |
| N%的概率使用技能不消耗PP | skillCast | pp-refund | `refundPP` |
| 受到伤害大于N，则本次伤害减少M点且消除对手回合类效果 | modifyIncoming | incoming-flat-clear | 谓词 `incomingCompare`（既有）、`flatIncoming`、`clearEffect`（既有） |
| 若造成伤害小于对手体力的1/N，则追加M点固定伤害 | afterAttack | attack-threshold-fixed-damage | 谓词 `dealtVsFoeHp` |
| 若伤害大于对手体力1/N，则造成伤害的M%恢复自身体力 | afterAttackDamage | attack-threshold-heal | 谓词 `dealtVsFoeHp`、`heal ofDamage`（既有） |
| 每次战斗阶段结束时，恢复自身已损失血量的N%（死亡则不恢复） | turnEnd | timed-heal-missing | `healMissing`（既有，N 须整除 100） |
| 首次登场时N回合内若受到致命伤害，则保留1点体力，同时消除对手能力提升和回合类效果（触发一次） | onEntry | survive-lethal-clear | `surviveLethal`、`clearEffect`，嵌套 `nTimes 1` |
| 无视对手N%的防御属性（boss无效） | modifyOutgoing | ignore-foe-defense | `ignoreFoeDef` |
| 每次受到攻击的N%转化为自身HP | afterDamage | hit-damage-heal | `heal ofDamage`（既有） |
| 若对手处于能力提升状态则自身免疫异常状态 | 被动（条件） | status-immunity-conditional | `immuneStatus`（既有）、谓词 `hasStatus`（既有） |
| 使用物理攻击追加N点固定伤害 / 使用特殊攻击恢复N点固定HP | afterAttack | attack-fixed-damage / attack-heal | 谓词 `moveCategory`（既有） |
| 攻击附加对手双防值之和N%的固定伤害 | afterAttack | foe-defense-fixed-damage | `dealFixedScaled`，`source: foeBothDefenses` |
| 自身的双防能力值提升N% | 被动（面板） | permanent-stat-percent | `permanentStatPct` |
| 天光烈袭威力提升至N | modifyOutgoing | power-floor | 谓词 `moveName`，`powerAtLeast` |
| 草系技能威力提升N% | modifyOutgoing | power-boost | 谓词 `moveType`（草 = 1），`mulPower`（既有） |
| 受到所有伤害减少N% | modifyIncoming + modifyDamage | all-damage-reduction | `mulIncoming`（既有） |

## 约定（assumption）

- `CRIT_DAMAGE_ASSUMPTION`：致命一击倍率基础 200%，“提升N%”按百分点加到倍率上，即 ×(2+N/100)，在暴击判定后乘入伤害。原文未写加法还是乘法。
- `ROUND_DAMAGE_ASSUMPTION`：“本回合受到的伤害”为本回合自身实际失去的体力合计（护盾吸收之后），含攻击、固定伤害、百分比伤害、异常跳伤与反伤。
- `TURN_END_CHANCE_ASSUMPTION`：回合结束时判定一次概率。
- `FOE_HP_BASE_ASSUMPTION`：“对手体力的1/N”的基数是攻击前对手的当前体力，“造成伤害”为攻击实际造成的体力损失。
- `FLAT_CUT_ASSUMPTION`：“受到伤害大于N”按攻击基础伤害（暴击与护盾之前）判断；平伤在暴击之后、护盾之前扣除。
- `ALL_DAMAGE_ASSUMPTION`：攻击伤害走 `modifyIncoming`（攻击伤害乘区）；固定伤害、百分比伤害、异常跳伤与反伤走新钩子 `modifyDamage`，在护罩吸收之后按乘区扣血。
- `DEF_IGNORE_ASSUMPTION`：无视防御按对手防御能力值乘以 (1-N%) 计入防御项。
- `BOTH_DEFENSE_ASSUMPTION`：双防值之和取结算时对手防御与特防的当前能力值（含能力等级）。
- `PANEL_PCT_ASSUMPTION`：双防百分比在战斗开始时按面板值乘以 (1+N%) 向下取整。
- `POWER_FLOOR_ASSUMPTION`：“提升至N”为威力不低于 N（天光烈袭基础威力 150）。
- `PP_REFUND_ASSUMPTION`：技能出手并支付 PP 后按概率返还本次消耗；未命中或被失效的技能同样返还。
- `ONCE_TRIGGER_ASSUMPTION`：“（触发一次）”指保留体力并清除效果的结算整场只发生一次。
- `GLYPH_ASSUMPTION`：源说明“异常状>态”中的“>”为显示错误，按“异常状态”理解。
- 边界 boss 限定：独立成句的 `（boss无效）` 作用于同一魂印中在它之前的所有非时点句；`（固定伤害对boss无效，回血对boss有效）` 只作用于固定伤害句（`scopeBossParts`）。
- 继承的约定：`PROBABILITY_ASSUMPTION`、`STRIKE_DAMAGE_ASSUMPTION`、`HIT_DAMAGE_ASSUMPTION`、`PRE_CRIT`、`WINDOW_CONVENTION`、`SURVIVE_ASSUMPTION` 等沿用既有定义。

## 引擎与共享文件改动

- `simulator/engine.mjs`
  - `damage()` 拆为两层：`loseHp()` 为原始体力损失（攻击命中直接调用，因为攻击减伤已在 `modifyIncoming` 中完成）；`damage()` 对非攻击的体力损失先经过持有者的 `modifyDamage` 钩子，再调用 `loseHp()`。
  - `loseHp()` 额外记录本回合受到的伤害 `roundDmg = {r, n}`，仅对带魂印的精灵写入（与 `hpLostRound` 同规则）。
  - 致命一击倍率由写死的 `×2` 改为 `floor(incoming * (200 + strike.critDamagePct) / 100)`（两处）。`critDamagePct` 缺省时结果与原来完全相同。
  - 防御项乘以 `(1 - strike.defIgnorePct / 100)`（两处），缺省时乘以 1。
  - 技能 PP 扣除后新增 `skillCast` 钩子，携带 `ppPaid`。
  - `afterAttackDamage` 的上下文新增 `targetHpBefore`（攻击前对手体力，仅供新谓词读取）。
  - 面板加成的判断条件新增 `permanentStatPct`，否则只有百分比面板的魂印不会改面板。
- `simulator/traits/engine-ops.mjs`：`ENGINE_HOOKS` 增加 `modifyDamage`、`skillCast`；`ENGINE_PASSIVE_OPS` 增加 `permanentStatPct`；`dealFixedScaled` 增加 `foeBothDefenses` 来源。
- `simulator/traits/primitives.mjs`、`predicates.mjs`：各加两行，接入新文件 `simulator/traits/damage-r2-ops.mjs`（原语 `critDamage`、`ignoreFoeDef`、`powerAtLeast`、`refundPP`、`permanentStatPct`；谓词 `moveType`、`moveName`、`dealtVsFoeHp`、`roundDamageTaken`）及其校验。
- `simulator/traits/index.mjs`：`traitApprox` 透传 `targetHpBefore`、`attackDealt`，并返回 `defIgnorePct`。
- `simulator/souls/grammar-stat-bonus.mjs`：`applyPermanentStats` 支持百分比面板。
- `simulator/souls/compile.mjs`：导入两个函数；`atom()` 调用 `damageR2Atom`；分句循环前调用 `scopeBossParts`。
- `simulator/strategy.mjs`：`expectedDamage` 把 `defIgnorePct` 乘入防御项；afterAttack 的近似上下文传入 `targetHpBefore` 与期望伤害 `attackDealt`（仅供新谓词，既有近似不变）。
- `simulator/strategy-search.mjs`：`expectedStepState` 把本回合期望受到的伤害写入 `roundDmg`，供回合结束时的 `roundDamageTaken` 判断。

## 策略预测的范围

- 致命一击：`strategy.mjs` 原本不建模暴击（期望伤害只用 236/255 的伤害卷），因此本组的致命一击倍率也不进入预测。这是既有行为，未改变。
- PP 返还：不影响伤害预测，`expectedStepState` 不计 PP 返还。
- 阈值类（338、554）：预测只按期望伤害判断阈值；351 的 `incomingCompare` 在近似中读不到伤害值，因此不计入预测（与既有受伤阈值条目相同）。
- 非攻击伤害的减伤（245）：近似中的固定伤害与异常跳伤本就不按持有者减伤，未改动。

## 未解锁的条目

- 125：“每回合若自身的属性技能失效，则自身受到的伤害不会超过270”。属性技能失效的来源（对手魂印、技能效果、光环、免疫等）在引擎中有多条判定路径，且“每回合”的判定时点（技能前还是技能后）原文未写。无法统一记录，跳过。
- 145：“体力低于1/2时自身恢复能力翻倍”。“恢复能力”的作用范围（技能回血、附加回血、回复类魂印）原文未写，无法确定。整条跳过（前半句“体力高于1/2时每次使用攻击技能附加100点固定伤害”单独也不能解锁，因为整条说明必须全部可解析）。

## 其他

- 已有条目零变化：改动前后用 `loadSoulData()` 导出全部 2258 条定义比较，所有原本 complete 或 model 的条目 rules、assumptions、support 完全一致；没有条目失去支持。
- 新增测试 `simulator/soul-batch-29r2-damage.test.mjs`（23 项），已加入 `package.json` 的 `test` 与 `test:unit`。
- 没有重新生成 `docs/soul-coverage.json`，也没有修改 `SOUL_RULE_VERSION`。
