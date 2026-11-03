# 第 29 号议题步骤 2：伤害修正与攻击附加类魂印的剩余写法

本步骤在 `souls/issue-29` 集成分支上扩充伤害修正与攻击触发类写法，只为能整条解锁的 effectIcon 增加规则。新增写法由 `simulator/souls/grammar-damage.mjs` 识别，`compile.mjs` 仅做三处最小改动。

## 新增写法

| 写法 | 时点 | 规则族 | 支持标记 |
| --- | --- | --- | --- |
| 每次攻击N%概率附加M点固定伤害；每次使用攻击技能有N%概率附加M点固定伤害；自身每次攻击都有N%概率附加M点固定伤害 | afterAttack | attack-fixed-damage | model |
| （无时点词）附加M点固定伤害；若对手麻痹,附加M点固定伤害；对手处于X状态时附加M点固定伤害；若对手处于X状态，则100%附加M点固定伤害 | afterAttack | attack-fixed-damage | model（时点约定）或 complete（写明“攻击”） |
| 每次攻击造成伤害的N%恢复自身体力；造成伤害值的N%恢复自身体力 | afterAttackDamage | attack-damage-heal | complete 或 model |
| 所有攻击技能有N%概率令对手X（boss无效） | afterAttack | attack-status | model |
| 对手N%概率害怕（前置条件为致命一击） | afterAttack | attack-status | model |
| 所有技能有N%概率令对手X | afterSkill | skill-status-inflict | model |
| 每次使用攻击技能都有N%概率降低对手1/M最大HP | afterAttack | foe-hp-reduce | model |
| 每次使用攻击技能有N%概率消除对手回合类效果 | afterAttack | attack-clear | model |
| 每次受到伤害则反弹对手N点固定伤害 | afterDamage | reflect-damage-fixed | model |
| 受到伤害双防+N（其他能力同理） | afterDamage | hit-trigger | model |
| 若受到的攻击伤害大于N，则令对手X | afterHit | timed-status | model |
| 所有攻击技能的致命一击概率上升1/N | modifyOutgoing（被动） | crit-chance-bonus | model |
| 造成致命一击时恢复自身全部体力；打出致命一击时恢复1/N最大HP | afterAttackDamage | attack-heal | complete |
| 处于能力提升时（不带“状态”）的攻击威力提升；满HP时的伤害提升 | 条件前缀 | power-boost / outgoing-damage-increase | complete / model |

条件前缀新增：`处于能力提升时`、`满HP时`、`若打出致命一击`（谓词 `crit`）、`若受到的攻击伤害大于N`（谓词 `strikeDamage`，只与 afterHit 配对）、`若对手/自身处于X状态，`（含逗号形式）。

魂印开头的怪物名（混沌大天使、神谕龙骑、奥斯卡）只在文本开头剥离（`stripSoulNamePrefix`）。

## 约定

- `PROBABILITY_ASSUMPTION`：每次使用技能时独立判定一次（既有约定）。
- `UNTIMED_ASSUMPTION`：源说明没有“攻击时”等时点词的固定伤害，按攻击技能成功结算后附加，状态技能不触发。
- `UNTYPED_FIXED_ASSUMPTION`：写“附加N点伤害”未写“固定”（既有约定，由 grammar-timed 处理）。
- `ALL_SKILL_ASSUMPTION`：“所有技能”包括属性技能，在技能成功结算后（afterSkill）触发。
- `HIT_TIMING_ASSUMPTION` / `HIT_DAMAGE_ASSUMPTION`：“受到攻击”“每次受到伤害”按命中且自身存活、按实际 HP 损失计。
- `STRIKE_DAMAGE_ASSUMPTION`：“受到的攻击伤害”按护盾吸收之后、体力截断之前的伤害判断。
- `CRIT_FRACTION_ASSUMPTION`：“概率上升1/N”按 100/N 个百分点加入暴击率（与既有加法口径一致）。
- `DAMAGE_HEAL_VALUE_ASSUMPTION`：“造成伤害值”的回血与既有“造成伤害”一致。
- `FOE_HP_ASSUMPTION`：按最大 HP 比例减少对手体力，走粉伤管线（既有约定）。
- `boss免疫` 与 `boss无效` 等价，都视为 BOSS 无效。

## 引擎与共享文件改动

- `simulator/traits/predicates.mjs`：新增 `crit` 谓词（读取 afterAttack / afterAttackDamage 上下文的暴击标记）。
- `simulator/traits/primitives.mjs`：`clearEffect` 增加可选 `chance` 参数（与 `inflict` 的读取方式一致），并做参数校验。
- `simulator/souls/compile.mjs`：导入新函数；开头剥离怪物名；`clause` 与 `timedClause` 都拒绝后再尝试 `triggerClause`。
- `strategy.mjs`：未改动。afterAttack 的固定伤害、概率、最大 HP 比例与满 HP 条件通过既有 `traitApprox` 进入预测；暴击条件与 afterSkill、afterAttackDamage 的回血不在策略预测中（与既有 afterAttackDamage 处理一致）。

## 解锁的 effectIcon

- complete（4）：93、155、188、1013
- model（19）：17、72、81、85、90、98、101、106、114、117、122、138、146、183、187、213、256、310、324

## 跳过的条目

- 需要致命一击伤害倍率（引擎中 ×2 写死，且需同步策略）：38、39
- 概率免疫致命一击伤害（缺少随机免疫机制）：19、257
- 其他族或其他分句：18（速度+25 与伤害组合）、92（“强化状态”未定义）、94、99、112、128、133、145、151、157、161、172、175、186、189、191、197、210、222、223、226、231（无系别谓词）、238、245、299、309、311、316、318、322、334、336、338、341、345、348、350、351、354、367、368、369、371
- 伙伴版本（issue #27）：441、459、554

## 验证

- `simulator/soul-batch-29-damage.test.mjs`（12 项）：全部新写法的解析结果、约定、条件、概率（固定种子）、致命一击与状态条件、BOSS 门控、策略期望值。
- 旧断言调整：`simulator/soul-batch-timed.test.mjs` 的“保持不支持”列表删除 4 条（它们本步骤已解锁）：`对手处于烧伤状态时附加100点固定伤害`、`每次攻击20%概率附加20点固定伤害`、`若打出致命一击，则造成伤害值的30%恢复自身体力`、`每次使用攻击技能有50%概率消除对手回合类效果`。
- `npm test` 436 项通过；`npm run test:unit` 430 项通过。未重新生成 `docs/soul-coverage.json`。
