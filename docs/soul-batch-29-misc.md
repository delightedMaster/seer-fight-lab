# 第 29 号批次（步骤 5）：收尾写法

本步处理 `step5-remaining` 中 1–2999 号剩下的未完整解析 effectIcon（136 条，其中 primary 23 条）。

## 新增写法

- `simulator/souls/grammar-misc.mjs`：闭合的整句写法 `miscAtom(text, hook)`，由 `compile.mjs` 的 `atom()` 在旧写法之后调用；
  以及 `joinedClause(part, compile)`，处理「A，B」：仅当两半各自都能完整解析时才接受（整句先按旧规则判断，失败后才尝试拆分）。
- 所有 misc 匹配结果标记 `engine: true`（时点与范围已写在句中）。
- 时点约定：没写时点的条件效果按回合结束（`turnEnd`）或回合开始（`turnStart`）结算，并写入 assumption（`COND_TURN_END_ASSUMPTION` / `COND_TURN_START_ASSUMPTION`）。

## 新增原语、谓词与引擎字段

- 原语（`traits/engine-ops.mjs`）：`mulIncomingPerMissing`、`critPerMissing`（按已损失体力每 N% 变化，有上限）、`dealFixedScaled`（固定伤害基数为自身最大体力、已损失体力或速度段数）、`setFoeHpToSelf`、`inflictRandom`（从十种可施加异常中均匀抽取，用引擎 rng）。
- 谓词：`dealtDamage`、`foeHpAboveFlat`、`roundEvery`、`incomingCompare`。
- 原语 `stage` 增加可选 `chance`（同 `inflict`，每次使用独立掷一次）。
- 引擎：`modifyIncoming` 上下文在触发前带上 `incoming`（攻击基础伤害，致命一击与护盾之前），供受伤阈值谓词读取。
- 窗口：`windowBody` 增加「免疫（所有）异常状态」（同 `出战时首回合免疫` 的形式）。
- 长说明的 `在战斗中自身提升…` 与「触发效果：」标题被接受（与短说明同义）；名称前缀增加「龙胆天神」。

## 解锁结果

- complete：186。
- model：13、18、52、65、71、86、88、91、92、111、112、124、148、153、156、157、159、160、161、165、172、174、175、184、189、191、195、197、203、208、244、258、259、299、307、308、311、312、316、322、323、327、330、334、339、345、356、359、367、368、439、440、441、457、458、459、1223、1224、1463。
- 另有两条不在本批次列表中的 side 解锁（同样是 model）：403（3048）、407（3053）。

## 约定与边界

- 除上述约定外，未引入新的概率免疫、限时免疫、跨出场状态或招式级别判断。
- 128 的短说明可以解析，但长说明含「每场战斗限1次」限定，按既有规则保持 unsupported。
- 冰封不在可施加集合内（设计约束），181、318、374 因此未解锁。

## 验证

- 对比改动前后：所有原有 complete 与 model 条目的 rules 与 assumptions 无变化（0 处）。
- `simulator/soul-batch-29-misc.test.mjs`：解析与行为测试。
