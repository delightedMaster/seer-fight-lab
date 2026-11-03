# 魂印第二轮 A 组：计数与下回合限时（stateful）

语法文件：`simulator/souls/grammar-stateful.mjs`，导出 `statefulAtom(text, hook)`，不匹配时返回 `null`。
原语与谓词：`simulator/traits/stateful-ops.mjs`。测试：`simulator/soul-batch-29r2-stateful.test.mjs`。

## 新写法与约定

### 计数状态（通用）

- 计数存放在持有者的 `traitState['cnt:<key>']`，字段 `v` 为数值，`k: 'cnt'`，不参与持续时间的激活与衰减。
- 只读取计数，不为每条魂印单独写机制。数值参数（步长、上限、系数）都是文本里的字面量。
- 计数只在真实战斗中写入；`traitApprox` 预测默认不改计数，仅 `strategy-search.mjs` 回合结束预测在克隆状态上传 `commitCounters` 时写入（不影响既有的 `nTimes` 次数）。
- 不使用随机数，克隆与重放结果一致。

| 原语 / 谓词 | 作用 |
| --- | --- |
| `counterAdd {key, by, min?, cap?}` | 计数加 `by`，限制在 `[min, cap]` |
| `counterDealFixed {key, base}` | 对对手造成 `base + 计数` 点固定伤害 |
| `counterDrain {key, div}` | 吸收对手最大体力的 `计数/div` |
| `counterMul {key, per, dir}` | 造成（out）或受到（in）的伤害乘 `1 ± per% × 计数` |
| `counterPower {key, per}` | 威力乘 `1 + per% × 计数` |
| `counterInflict {key, status}` | 以 `计数` 为概率（%）令对手异常 |
| `inflictHpScaled {status, base, step, per, max}` | 概率为 `base + step × floor(已损失体力 / per)`，上限 `max` |
| `counterAtLeast {key, n}` | 谓词：计数不小于 `n` |

### 下两回合窗口

- 持续类型 `nextTurns`（内部记为 `nexts`）：从下一个完整回合起连续 N 回合生效。
- 再次触发时若窗口仍在生效，窗口顺延（取并集，不叠加）：当前 `l` 至少被设为 `N + 1`。
- 嵌在 `先出手时` 等条件包裹里的持续节点没有自身时点，只能由外层时点在其自身结算中武装；从其他时点下降时只执行匹配的动作（`descending` 标记）。

### 速度等级（`speed` 时点）

- 新时点 `speed`，在决定行动顺序之前执行，原语 `speedStage {delta}` 给本回合的速度等级加 `delta`，不写入面板等级。
- `traitSpeedBonus` 在探测副本上先执行 `beginTraitTurn`，因此在战斗中、`previewTurnOrder` 与策略预测中结果一致。
- `engine.mjs` 的 `actingSpeed` 用于行动顺序；`strategy.mjs` 与 `strategy-search.mjs` 的先后手预测同步使用。

## 解锁的条目

Model（均带约定）：

| effectIconId | 说明 |
| --- | --- |
| 94 | 出场时伤害增减（登场标记）；每击败一只精灵的计数（单挑无可观察效果） |
| 119 | 战斗阶段结束时体力低于对手则下回合先制+2；②出战时保留 1 点（引擎已有写法） |
| 209 | 先出手时下回合速度+1 |
| 212 | 附加 50 点固定伤害，每回合增加 50，最多 300 |
| 230 | 每回合额外增加 10% 冻伤概率（计数） |
| 238 | 登场后每 3 回合必定致命一击 |
| 336 | 攻击时 20% 概率瘫痪，每降低 50 点体力 +5%，最高 50% |
| 341 | 每次使用伤害技能威力 +5%，最高 30% |
| 348 | 受到攻击反馈 30%（boss 无效）；下两回合附加 150 点固定伤害 |
| 352 | 本回合未受伤则下回合先制+1 且伤害 +50% |
| 354 | 每 3 回合积蓄一次强力攻击（威力 +150%，60% 吸血） |
| 363 | 第一战斗阶段结束起每回合吸收 1/9 递增至 1/3（boss 无效） |
| 369 | 受到攻击则下两回合伤害 +100% |

另外 `effectIcon:578` 与 336 的说明文本相同（另一只精灵），随之解锁。

## 未解锁的条目

| effectIconId | 原因 |
| --- | --- |
| 360 | 整句里 `（boss无效）` 只限定增幅，而 `clause()` 把 boss 限定作用于整句，会错误取消 30% 基础概率；另有“战斗后下场时令下一只登场精灵…”依赖队伍（见 #27） |

## 关键约定（写入 assumption）

- “每回合”计数在回合结束时点累加，下一回合起生效。
- “每次使用伤害技能”按攻击技能完成结算计次，未命中不计；本次出招不含本次增益。
- 230 的“额外增加”按基础 0% 理解，由攻击命中后判定冻伤。
- 354 积蓄可累计、不设上限；下一次结算成功的攻击消耗一次。
- 94 的“击败”计数在单挑中无可观察效果（击败即战斗结束）。
- 348、369 的“下两回合”从受击后的下一完整回合起算，再次受击时顺延。
- 209 的“先出手”以持有者技能完成结算（afterSkill）为准，未命中不计。

## 共享文件改动

- `simulator/traits/index.mjs`：`HOOKS` 加入 `speed`；`DURATION_KIND` 加入 `nextTurns`；`startDuration`、`visit`、`descendActive`、`beginTraitTurn`、`endTraitTurn` 与近似路径支持 `nexts`；新增 `traitSpeedBonus`。
- `simulator/traits/primitives.mjs`、`predicates.mjs`：安装新原语与谓词，并在校验中调用。
- `simulator/engine.mjs`：新增 `actingSpeed`，`stepBattle` 与 `previewTurnOrder` 的行动顺序改用它。
- `simulator/strategy.mjs`、`strategy-search.mjs`：先后手预测改用 `actingSpeed`。
- `simulator/souls/compile.mjs`：`atom()` 中 `engineAtom` 之后接入 `statefulAtom`；分句时去掉 ①–⑩ 列表序号。
- `simulator/soul-batch-engine.test.mjs`：删除三条已解锁的旧“仍不支持”断言（209 组合句、119 组合句、352 组合句）。
- `package.json`：`test` 与 `test:unit` 加入新测试文件。
