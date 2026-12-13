# 新精灵接入技术指南（Batch 15+ 内核标准）

本文档说明如何向 `seer-fight-lab` 模拟器（以及可选的 RL / 实机 HUD 管线）接入一只新精灵。

自三阶段架构重构完成后，战斗引擎已提供统一内核入口 [simulator/kernel/index.mjs](../../simulator/kernel/index.mjs)。新增 **Batch 15+ 精灵** 时，请遵循以下核心原则：

- **零侵入优先**：在精灵自己的模块内调用内核注册 API（状态生命周期、跨精灵规则 `RuleCenter`、纯入队事件 `EventCenter`、技能 `spec.op` 注册表 `SpecOpRegistry`、魂印编译器 `SoulCompilerRegistry`），**原则上不要再向 `engine.mjs`、`traits/index.mjs`、`souls/compile.mjs` 堆砌精灵专属 import 或硬编码分支**。
- **共性通道借机迁移**：若新精灵引入或扩充了跨精灵共享的内核通道或新时点，**应在同一次改动中把 `engine.mjs` 里同语义的老精灵硬编码一并迁入该通道**，杜绝“新精灵走新通道、老精灵留旧硬编码”的双轨顺序冲突；但老精灵模块内私有逻辑无 bug 则不扩面重写。
- **规则对齐先行**：动代码前先核对 [docs/mechanics-reference/](../mechanics-reference/README.md) 中的《时点一览》与《术语一览一～十》，确保伤害管线、免疫判定、穿盔、回血续航与实机规则一致。
- **门禁兜底**：所有新精灵必须通过 `npm run audit:static`、`npm run audit:meta` 和 `npm test`（含全量 6v6 fuzz 与 `cloneBattleState === structuredClone` 强约束）。

---

## 一、接入总览

```mermaid
flowchart TD
    A["1. 核对 data/ 与机制手册"] --> B["2. 登记 simulator/meta-top20.json"]
    B --> C["3. 编写魂印原语与规则注册<br/>simulator/traits/meta-ops-bXX.mjs"]
    C --> D["4. 编写魂印编译器<br/>simulator/souls/grammar-meta-batchXX.mjs"]
    D --> E["5. 编写技能 SideEffect<br/>simulator/effects/meta-batchXX.mjs"]
    E --> F["6. 编写单测 & 跑门禁<br/>audit:static / audit:meta / npm test"]
    F --> G["7. 可选：接入 RL & 实机 HUD<br/>rl/builds.mjs · encoder.mjs · translate.mjs"]
```

### 文件改动清单

| 层级 | 文件路径 | 必选/可选 | 说明 |
| --- | --- | --- | --- |
| 名录 | `simulator/meta-top20.json` | **必选** | 登记精灵 ID、魂印 `effectIcon`、核心技能 `coreMoveIds`、批次与角色 |
| 魂印原语 & 内核注册 | `simulator/traits/meta-ops-bXX.mjs` | **必选** | 魂印 `PRIMITIVES`、状态生命周期注册、`RuleCenter` 规则、`EventCenter` 监听 |
| 原语挂接 | `simulator/traits/primitives.mjs` | **必选** | 导入并调用 `installMetaBXXPrimitives(PRIMITIVES)` |
| 魂印编译 | `simulator/souls/grammar-meta-batchXX.mjs` | **必选** | 匹配魂印文本并输出 AST 规则；通过 `registerSoulCompiler` 注册 |
| 技能效果 | `simulator/effects/meta-batchXX.mjs` | **按需** | 仅需实现尚未覆盖的 `SideEffect` ID 与 `SHAPES` 参数签名 |
| 技能挂接 | `simulator/effects/conditional.mjs` | **按需** | 展开 `META_BATCHXX_SHAPES` 并合并 `buildMetaBatchXX(h)` |
| 单元测试 | `simulator/tests/meta/meta-batchXX.test.mjs` | **必选** | 覆盖魂印所有分支、核心技能关键时点与边界条件 |
| RL 配置/观测/实机翻译 | `rl/builds.mjs`、`rl/encoder.mjs`、`rl/translate.mjs` | 可选 | 若该精灵进入 RL 训练池或实机 HUD 对拍，补充配置、FOW 特征与实机 `buff_id` 翻译 |

---

## 二、分步实操指南

### Step 1：核对原始数据与实机机制

1. **查客户端原始数据（`data/`）**：确认精灵 `ID`、是否为进阶/觉醒形态（`isAdv`）、魂印 `effectIcon` ID 与全文、以及 5 个核心技能的 `Move ID`、`SideEffect` 列表与 `SideEffectArg` 参数。
2. **查现有效果覆盖**：先搜索 `simulator/effects/registry.mjs` 与 `simulator/effects/meta-batch*.mjs`，已支持的通用 `SideEffect`（如常规强化、断回合、控场、护盾等）**直接复用**，只补未覆盖的专属效果 ID。
3. **查机制与时点红线**：
   - [时点一览](../mechanics-reference/timings/时点一览.md)：核对 `onBattleStart` / `onDeploy` / `onEntry` / `turnStart` / `turnOrder` / `beforeSkill` / `afterAttackDamage` / `afterAttack` / `afterSkill` / `onDamaged` / `afterDamage` / `battlePhaseEnd` / `turnEnd` / `onKo` / `onDefeated`。
   - [术语一览·七：伤害类型](../mechanics-reference/glossary/07-伤害类型.md)：红伤 11 阶段管线、粉伤 6 步独立管线（抗性 → 免疫/反弹 → 免减 → 增粉 → 锁粉 → 护罩）、普通抗性上限 35%。
   - [术语一览·一：回血续航类](../mechanics-reference/glossary/01-回血续航类.md)：吸血恢复量与对手实际受到的粉伤解耦；普通回血在 0 血时不触发。
   - [术语一览·四：穿盔](../mechanics-reference/glossary/04-穿盔.md)：区分无视护盾/护罩、直接伤害与粉伤穿透。

---

### Step 2：登记到 `simulator/meta-top20.json`

在 `monsters` 数组末尾追加条目：

```json
{
  "rank": 76,
  "id": 4999,
  "name": "示例精灵",
  "soulId": "effectIcon:2200",
  "isAdv": 0,
  "coreMoveIds": [39001, 39002, 39003, 39004, 39005],
  "limit": null,
  "tier": "限外",
  "batch": 15,
  "role": "sparring"
}
```

字段说明：
- `id`：精灵 `monsters.json` 主键 ID（进阶精灵通常使用原 ID + `isAdv: 1`，具体以 `data/` 与 `audit:meta` 为准）。
- `soulId`：格式为 `effectIcon:<ID>`。
- `coreMoveIds`：该精灵常带的核心 4 普技 + 第五技（或扩展常带技），`npm run audit:meta` 会逐个校验所有 `SideEffect` 是否已实现。
- `limit`：`null` / `"限2"` / `"限3"` / `"ban"`；若有同模互斥（如圣光灵神与 SP），加 `"exclusiveGroup"` 并在顶层 `exclusiveGroups` 登记。
- `role`：主力核心池可省略（默认 core），陪练池填 `"sparring"`。

> **说明**：`audit:static`、`audit:meta`、`roster-fuzz-invariants.test.mjs` 都会动态读取 `meta-top20.json`，登记后无需手改任何测试精灵名单。

---

### Step 3：编写魂印原语与内核注册（`simulator/traits/meta-ops-bXX.mjs`）

从统一内核入口 `../kernel/index.mjs` 导入所需 API，**按需注册**以下 4 类能力：

1. **作用域状态生命周期（自动清理，禁止在 `engine.mjs` 手写 `delete`）**：
   - `registerSkillStateKeys([...])`：每次技能出手结束后自动清理（单招临时标记）。
   - `registerTurnStateKeys([...])`：每回合末自动清理（本回合已触发计数/标记）。
   - `registerStayStateKeys([...])` / `registerStayStatePrefixes([...])`：换下场或阵亡离场时自动清理。
   - `registerOnLeaveHandler(id, fn)`：仅用于**有条件保留**或**带副作用**的离场逻辑（例如满层不清空、离场时把层数转交给下只队友）。
2. **跨精灵规则（`RuleCenter`）**：
   - 若该精灵提供全局/自身免控、免弱、禁切、禁疗、回血倍率、粉伤入/出缩放、封对手先制，直接调用 `registerRule(RULE_CHANNELS.*, id, fn, { priority })`。
   - 常用通道速查：
     - `BLOCKS_STATUS_GLOBAL` / `BLOCKS_STAT_DOWN_GLOBAL`：场地或队友继承祝福（即使当前精灵无 `traits` 也会生效）。
     - `BLOCKS_STATUS` / `BLOCKS_STAT_DOWN`：持有者自身魂印免控/免弱。
     - `BLOCKS_SWITCH`：禁止主动切换。
     - `BLOCKS_HEAL` / `HEAL_MULTIPLIER`：禁疗 / 乘算回血系数（顺序 `Math.floor(amount * factor)`）。
     - `PINK_INCOMING_SCALE` / `PINK_OUTGOING_SCALE`：粉伤（`fixed`/`percent`）受伤或出伤倍率。
     - `CAP_FOE_ATK_PRIORITY_ZERO` / `CAP_FOE_PRIORITY_TO_SELF` / `IGNORE_FOE_PRIORITY`：先制封顶 / 对手先制归零。
3. **跨时点响应（`EventCenter`，纯入队）**：
   - 若魂印需要在护盾破碎、护罩破碎、伤害提交、回血、消回合、异常进入、切出/切入、阵亡、回合末时做解耦响应，使用 `registerEventWatcher(BATTLE_EVENTS.*, id, fn)`。
   - 注意：`emitBattleEvent` 仅入队，回调会在引擎固定检查点（行动末 / 死亡检查点 / 登场末 / 回合末）统一按 FIFO 波次执行，**不破坏赛尔号原子伤害与死亡结算时点**。
4. **语义化伤害结果（`DamageResult`）**：
   - 造成粉伤且需要判断「是否未触发 / 被免疫 / 被护罩吸收」时，务必使用 `applyChanneledDamageResult(ctx, target, amount, channel)`（来自 `../effects/ops.mjs`），再用 `wasDamagePreventedOrResisted(res)` 或 `wasDamageFullyAbsorbed(res)` 判断，**严禁用 `hpLoss === 0` 猜测是否被免疫**。

#### 最小可运行模板（`simulator/traits/meta-ops-b15.mjs`）

```js
import {
  RULE_CHANNELS,
  registerRule,
  BATTLE_EVENTS,
  registerEventWatcher,
  registerStayStateKeys,
  registerTurnStateKeys,
  registerSkillStateKeys,
  registerOnLeaveHandler,
  ensureTraitState,
  isPvpBattle,
  wasDamagePreventedOrResisted,
  wasDamageFullyAbsorbed,
} from '../kernel/index.mjs';
import { applyChanneledDamageResult } from '../effects/ops.mjs';

const DEMO_ID = 4999;

// 1. 声明状态生命周期（所有状态统一存 fighter.traitState，禁止挂载 f.ts 别名）
registerSkillStateKeys(['demoHitThisSkill']);
registerTurnStateKeys(['demoTriggeredThisTurn']);
registerStayStateKeys(['demoLayers']);
// 若存在条件保留/离场遗愿，使用 registerOnLeaveHandler：
// registerOnLeaveHandler('b15:demoLeave', (f, ctx) => { ... });

// 2. 注册跨精灵规则（示例：持有 >=3 层时，PVP 中对手回血减半）
registerRule(
  RULE_CHANNELS.HEAL_MULTIPLIER,
  'b15:demoHalfFoeHeal',
  ({ fighter, state }) => {
    if (!isPvpBattle(state)) return 1;
    const foe = state?.fighters?.find(x => x && x !== fighter && x.hp > 0);
    if (foe?.monsterId === DEMO_ID && (foe.traitState?.demoLayers ?? 0) >= 3) {
      return 0.5;
    }
    return 1;
  },
  { priority: 150 },
);

// 3. 可选：注册确定性事件监听（示例：护盾被击碎时叠加 1 层）
registerEventWatcher(
  BATTLE_EVENTS.SHIELD_BROKEN,
  'b15:demoOnShieldBreak',
  (ev, ctx) => {
    const f = ev.payload?.target;
    if (!f || f.hp <= 0 || f.monsterId !== DEMO_ID || !isPvpBattle(ctx?.state)) return;
    const ts = ensureTraitState(f);
    ts.demoLayers = Math.min(5, (ts.demoLayers ?? 0) + 1);
    ctx?.log?.(`${f.name} 护盾被击碎，层数提升至 ${ts.demoLayers}`);
  },
  { priority: 150 },
);

// 4. 安装魂印原语（由 simulator/traits/primitives.mjs 调用）
export function installMetaB15Primitives(PRIMITIVES) {
  PRIMITIVES.demoEntry = (_node, ctx) => {
    if (ctx.approx || !isPvpBattle(ctx.state)) return false;
    const ts = ensureTraitState(ctx.self);
    ts.demoLayers = 1;
    ctx.log?.(`${ctx.self.name} 登场获得 1 层示例标记`);
    return true;
  };

  PRIMITIVES.demoAfterSkill = (_node, ctx) => {
    if (ctx.approx || !isPvpBattle(ctx.state) || !ctx.foe || ctx.foe.hp <= 0) return false;
    const res = applyChanneledDamageResult(ctx, ctx.foe, 150, 'fixed');
    if (wasDamagePreventedOrResisted(res)) {
      ctx.log?.(`${ctx.self.name} 的固伤被免疫或抗性归零，触发补偿效果`);
    } else if (wasDamageFullyAbsorbed(res)) {
      // 护罩吸收不等于免疫！
      ctx.log?.(`${ctx.foe.name} 以护罩全额吸收了 ${res.barrierAbsorbed} 点固伤`);
    }
    return true;
  };
}
```

随后在 [simulator/traits/primitives.mjs](../../simulator/traits/primitives.mjs) 中导入并安装（仅需 2 行）：

```js
import {installMetaB15Primitives} from './meta-ops-b15.mjs';
// ...
installMetaB15Primitives(PRIMITIVES);
```

---

### Step 4：编写并注册魂印编译器（`simulator/souls/grammar-meta-batchXX.mjs`）

新建 `simulator/souls/grammar-meta-batch15.mjs`：

```js
import { registerSoulCompiler } from '../kernel/index.mjs';

export function compileMetaBatch15Soul(text) {
  if (text.includes('示例精灵魂印特征句')) {
    return {
      supported: true,
      rules: [
        { hook: 'onEntry', op: 'demoEntry' },
        { hook: 'afterSkill', op: 'demoAfterSkill' },
      ],
      families: ['meta-batch15-demo'],
      assumptions: [],
    };
  }
  return null;
}

// 优先级按批次递增（meta-batch14 为 140，Batch 15 用 150）
registerSoulCompiler('meta-batch15', compileMetaBatch15Soul, { priority: 150 });
```

确保模块在加载阶段被执行：
- 在 [simulator/souls/compile.mjs](../../simulator/souls/compile.mjs) 顶部加一行副作用导入 `import './grammar-meta-batch15.mjs';` 即可，**不再需要写 `if (meta15) ...` 分支**。
- 所有 `rules` 会自动经过 `validateTraits(registered.rules)` 校验：`hook` 必须是 `simulator/traits/index.mjs` 中 `HOOKS` 的合法值，`op` 必须已在 `PRIMITIVES` 注册。

---

### Step 5：实现专属技能 `SideEffect`（`simulator/effects/meta-batchXX.mjs`）

1. 先运行 `npm run audit:meta`，查看新精灵哪些 `SideEffect` ID 尚未覆盖。
2. 新建 `simulator/effects/meta-batch15.mjs`，导出 `META_BATCH15_SHAPES`（参数类型签名）与 `buildMetaBatch15(h)`：
   - 常用参数签名码（参考 `simulator/effects/validation.mjs`）：
     - `''`：无参数
     - `'n'`：整数 / 数值
     - `'p'`：百分比
     - `'c'`：概率（0~100）
     - `'t'`：回合数
     - `'f'`：分母（如最大体力 `1/{0}`）
     - `'D'`：客户端异常状态索引（需经 `engineStatusFromClient(idx)` 转为引擎 `statusId`）
     - `'v'`：能力等级变化量
   - 若写入了回合/次数类效果 `{ spec: { op: '...' } }`，**必须确保该 `spec.op` 有对应的消费方**（推荐在精灵自己的技能模块内通过 `registerSpecOp` / `registerSpecOps` 注册到 `SpecOpRegistry`，不再往 `engine.mjs` 堆 `if (op === ...)`；否则会被 `audit:static` 拦截为死 `spec.op`）。
   - 若回合类效果按实机口径应绑定在**施法者自身**但作用于对手（如可被对手断回合清除的封先制/封切），应挂在 `c.self` 并标记 `spec: { op: '...', actsOn: 'foe' }`（参考 `4500` `SE #1994`）。
3. 在 [simulator/effects/conditional.mjs](../../simulator/effects/conditional.mjs) 中导入并合入：
   - 将 `...META_BATCH15_SHAPES` 合并到 `CONDITIONAL_SHAPES`；
   - 将 `buildMetaBatch15(h)` 的结果注册到 `defs`。

---

### Step 6（可选）：接入 RL 训练池与实机 HUD 对拍

如果新精灵不仅要在模拟器里跑，还要参与 RL 6v6 训练或实机抓包对拍：

1. **配置与抗性** — [rl/builds.mjs](../../rl/builds.mjs)：
   - 在推荐配置表与抗性表中为新精灵登记性格/学习力/刻印 archetype 及主副抗性（`primary`、`secondary`、`fixedPct`、`percentPct`、`critPct`）。
2. **RL 观测与条件先制** — [rl/encoder.mjs](../../rl/encoder.mjs)：
   - 仅暴露**实机战场可见**的状态（遵守 Fog-of-War 原则，不泄露服务端隐藏内部变量）；
   - 若有条件先制技能（如持有某标记时先制 +1），同步到有效先制估算 `effPrio`。
3. **实机抓包 `buff_id` 翻译** — [rl/translate.mjs](../../rl/translate.mjs)：
   - 对照实机抓包中的 `buff_id` / `effect_id`，将服务端可见状态映射到 `fighter.traitState` 或 `fighter.effects`，保证 `hydrateSimState` 能准确还原现场。

---

### Step 7：编写单元测试 & 跑齐全部门禁

1. 新建 [simulator/tests/meta/meta-batch15.test.mjs](../../simulator/tests/meta/)：
   - 逐条测试魂印每个子句（正常触发、未触发补偿、跨回合/离场清理、PVE 失效边界）；
   - 逐条测试新实现的核心技能 `SideEffect`（先手/后手分支、免疫/护罩吸收分支、与常见对手如星皇/混元/莫妮卡的联动）；
   - 注意：`stepBattle(state, actions, data)` **返回克隆后的新状态**，测试里务必写 `state = stepBattle(state, ...)`。
2. 依次运行全部自动化门禁（缺一不可）：

```powershell
# 1. 静态不变式审计（死 spec.op / 裸字段泄漏 / .ts 别名 / 名录合法性）
npm run audit:static

# 2. 元环境就绪度审计（确认新精灵显示 [READY] 且魂印/核心技能全覆盖）
npm run audit:meta

# 3. 全量单元测试（含全精灵 6v6 fuzz 与 cloneBattleState === structuredClone 校验）
npm test
```

若改动触及公共机制或老精灵，建议再跑一次实机抓包对拍，确认既有对局零回归。

---

## 三、新老共建规范：内核通道与时点扩充（借机迁移老精灵）

当前三阶段内核已经具备注册表骨架，但在**锁血/免死/防秒杀/穿盔等共性通道**与**细粒度战斗时点**上仍在持续补齐。新增精灵时如果遇到「现有内核还承载不了」的共性机制，**不要退回到 `engine.mjs` 写精灵硬编码**，而是按以下「借机共建共迁」流程推进：

### 1. 判断标准：什么时候新建内核通道并顺手迁移老精灵？

用一条测试题区分「内核」与「精灵数据」：

> **这个机制会不会被多个不相关的引擎原语或 2 只以上精灵反复查询/介入？**
> - **会 → 扩充内核**（在 `simulator/kernel/` 新增 `RULE_CHANNELS`、`BATTLE_EVENTS` 或公共原语），并在**同一次提交里顺手把 `engine.mjs` 中同语义的老精灵硬编码一并迁入**。
>   - 正面范例：新增 `RULE_CHANNELS.IGNORE_FOE_PRIORITY` 时，同步将 `2504`/`2603`/`雷伊`/`4911`/`3886` 共 5 处老硬编码全部迁入该通道并删掉旧分支。
> - **不会 → 保持数据局部化**（留在精灵自己的 `meta-ops-bXX.mjs` / `meta-batchXX.mjs` 内）。
> - **边界约束**：只迁「共享通道对应的横切钩子」，**不要**顺手重写老精灵模块内部的私有逻辑，避免扩大回归面。

### 2. 待补齐的高频内核通道（Phase 4 共建清单）

若新精灵命中以下任一能力，优先直接在内核立新通道并顺手收口对应老精灵：

| 待建通道 / 原语 | 语义边界 | 顺手可收口的老精灵硬编码 |
| --- | --- | --- |
| **锁血保底 (`HP_FLOOR`) & 归零免死/复活 (`LETHAL_SURVIVE`)** | 明确拆分「扣血前保底留血（红/粉伤统一口径）」与「HP 归零后触发免死/复活（含伪致死兼容）」，按优先级有序执行 | `engine.mjs` 中散落的 `3741`、`13311`、`5000`、`3577`、`4586`、`4648`、`3056` 等免死/锁血链 |
| **体力归零 / 防秒杀 (`forceHpToZero` + `IMMUNE_INSTANT_KILL`)** | 所有「将体力降低为 0 / 秒杀」统一走单一原语，由内核查询纯免疫或转化规则 | `4762` 咤克斯、`4995` 玄武、`3847` 天循道等 |
| **狮盔 / 技能无效与穿盔 (`ARMOR_BLOCK` + `ARMOR_RESOLVED`)** | 统一挡攻/挡属/技能无效判定，并在被挡或被穿时统一发射 `ARMOR_RESOLVED(blocked)` 事件，供计数型魂印监听 | 各类狮盔/封属/穿盔计数逻辑 |
| **异常单跳转化 / 能力锁** | 统一异常入场转化表与能力升降锁定查询，避免散落多处特判 | 各类异常转化、锁强/锁弱效果 |

### 3. 待补齐的细粒度时点（对齐《时点一览》）

对照 [docs/mechanics-reference/timings/时点一览.md](../mechanics-reference/timings/时点一览.md)，目前引擎仍以粗粒度钩子为主；若新精灵或修 bug 遇到时点先后纠纷，应按需将以下标准时点正式接入调度（并同步开放给魂印 `HOOKS` 或 `BATTLE_EVENTS`，确保 `cloneBattleState === structuredClone` 零开销）：

- **行动内细分**：`actionStart`（异常扣血/封技回血开启）→ `beforeSkillHit`（命中前/闪避前）→ `onSkillHit`（命中时/红伤初算）→ `afterSkillEffect`（技效后）→ `afterAttackDamage`（攻伤后）→ `actionEnd`（行动结束时）→ `afterActionEnd`（行动结束后）
- **死亡与回合末细分**：`firstMoverDeath` / `secondMoverDeath`（先后手死亡检查点）、`roundEndBeforeTick`（旧版回合末 1）→ `roundTick`（回合扣减点）→ `roundEndAfterTick`（新版回合末）

> **渐进演进红线**：坚持「补 1 条通道/时点 → 迁完同类老精灵 → 过 `audit:static` / `audit:meta` / `npm test` / 实机录像对拍」的小步闭环，避免推倒重写破坏已对齐的 75 宠数值与实机精度。

---

## 四、高频踩坑自查表（Anti-Bug Checklist）

| 踩坑点 | 错误写法 | 正确写法 | 拦截门禁 |
| --- | --- | --- | --- |
| `.ts` 引用别名 | `f.ts = f.traitState` | 统一用 `ensureTraitState(f)` 读写 `f.traitState` | `audit:static` + `roster-fuzz` |
| 裸挂临时字段到 `fighter` | `f._myTemp = 1` 且无清理 | 放入 `f.traitState` 并用 `registerSkill/Turn/StayStateKeys` 注册 | `audit:static` |
| 混淆「护罩吸收」与「免疫」 | `if (damage(...) === 0)` 当成免疫 | 用 `applyChanneledDamageResult` + `wasDamagePreventedOrResisted(res)` | `damage-result` 语义约束 |
| 死 `spec.op` | 技能塞了 `{ spec: { op: 'myOp' } }` 但引擎没消费 | 复用已有 `spec.op` 或同步实现消费方 | `audit:static` |
| 吸血回血量算错 | 按 `dealt`（扣血量）给自身回血 | 按技能标称吸取量独立结算回血（`skillDrain` / `术语一览·一`） | 机制审查 / 单测 |
| 满层不消的状态错用 StayKeys | 把条件保留字段写进 `registerStayStateKeys` | 改用 `registerOnLeaveHandler` 按条件清理 | 单测 |
| 忘记 PVE / Boss 边界 | 魂印未判断 `isPvpBattle(state)` | 标注「对 Boss 无效」或默认 PVP 魂印均用 `isPvpBattle(state)` 守卫 | 单测 |
| 遗漏接收 `stepBattle` 返回值 | `stepBattle(s, [m0, m1], data)` 后断言旧 `s` | `s = stepBattle(s, [m0, m1], data)` | 单测 |
