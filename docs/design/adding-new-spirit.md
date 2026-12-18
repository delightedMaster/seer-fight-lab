# 新精灵接入技术指南（单精灵自治插件标准）

本文档说明如何向 `seer-fight-lab` 模拟器（以及可选的 RL / 实机 HUD 管线）接入一只新精灵。

自第四阶段内核升级起，战斗引擎提供统一内核入口 [simulator/kernel/index.mjs](../../simulator/kernel/index.mjs) 与 **单精灵自治插件 API（`defineSpirit` / `registerSpiritPlugin`）**。新增 **Batch 15+ 精灵** 时，请遵循以下四条核心原则：

- **单文件自治（零侵入中心文件）**：1 只精灵的全部魂印匹配、时点逻辑、状态生命周期、跨精灵规则（`RuleCenter`）、事件响应（`EventCenter`）、专属技能 `SideEffect` 与 `spec.op` 全部收在 **1 个插件文件** `simulator/spirits/<id>-<slug>.mjs` 中，并在 `simulator/spirits/index.mjs` 加一行导入。**不再修改 `engine.mjs`、`traits/primitives.mjs`、`souls/compile.mjs`、`effects/conditional.mjs`**。
- **共性通道借机迁移**：若新精灵引入或扩充了跨精灵共享的内核通道或新时点，**应在同一次改动中把 `engine.mjs` 里同语义的老精灵硬编码一并迁入该通道**，杜绝“新精灵走新通道、老精灵留旧硬编码”的双轨冲突；但老精灵模块内私有逻辑无 bug 则不扩面重写。
- **规则对齐先行**：动代码前先核对 [docs/mechanics-reference/](../mechanics-reference/README.md) 中的《时点一览》与《术语一览一～十》，确保伤害管线、免疫判定、穿盔、回血续航与实机规则一致。
- **门禁兜底**：所有新精灵与精灵改动必须通过 `npm run audit:static`、`npm run audit:meta`、`npm run audit:live`（实机对拍零回归）和 `npm test`（含全量 6v6 fuzz 与 `cloneBattleState === structuredClone` 强约束），**不再手写冗长的单精灵回归测试**。

> **生产样板参考**（已完整迁移并通过 1,212 项单测与 167 场实机录像零回归校验）：
> - [simulator/spirits/4762-zhakesi.mjs](../../simulator/spirits/4762-zhakesi.mjs) — 涵盖开局扫描、多时点魂印、全局免控与背包防秒杀转层（`IMMUNE_INSTANT_KILL`）、`INSTANT_KILL_RESOLVED` 事件联动、技能 `SideEffect` 注册。
> - [simulator/spirits/3788-hunyuan-tianzun.mjs](../../simulator/spirits/3788-hunyuan-tianzun.mjs) — 涵盖召唤物分伤/荒神融合、`BLOCKS_STATUS_GLOBAL` / `BLOCKS_STAT_DOWN_GLOBAL` / `FULL_PINK_RESIST` / `IMMUNE_PINK` / `FORCE_CRIT` 规则、阵亡遗留印记（`TURN_END` 事件递减）及 9 个专属技能 `SideEffect`（多精灵共享的 `1165`/`1215` 归入 `simulator/effects/meta-shared.mjs`）。

---

## 一、接入总览

```mermaid
flowchart TD
    A["1. 核对 data/ 与机制手册"] --> B["2. 登记 simulator/meta-top20.json<br/>并填写 simulator/spirit-loadouts.json 默认配置"]
    B --> C["3. 新建单精灵插件<br/>simulator/spirits/ID-slug.mjs<br/>并在 spirits/index.mjs 加 1 行 import"]
    C --> D["4. 跑齐自动化门禁 & 实机对拍<br/>audit:static / audit:meta / audit:live / npm test"]
    D --> E["5. 可选：接入 RL & 实机 HUD<br/>encoder.mjs · translate.mjs"]
```

### 文件改动清单

| 层级 | 文件路径 | 必选/可选 | 说明 |
| --- | --- | --- | --- |
| 名录 | `simulator/meta-top20.json` | **必选** | 登记精灵 ID、魂印 `effectIcon`、核心技能 `coreMoveIds`、限池与角色 |
| 默认配置与配招建议 | `simulator/spirit-loadouts.json` | **必选（进池时填写）** | **单一事实来源**：4+1 默认配招、备选技能 `alternatives`、技能石 `skillStones`、刷法 `build.archetype`、宝石 `gems`、特性 `characteristic`、抗性 `resistance`，以及可选的 `guide` 人工建议文本。`rl/roster.mjs`、`rl/builds.mjs` 与 `simulator/equipment/characteristics.mjs` 直接读取该表 |
| 单精灵插件 | `simulator/spirits/<id>-<slug>.mjs` | **必选** | 用 `defineSpirit` + `registerSpiritPlugin` 收拢该精灵全部逻辑 |
| 插件入口 | `simulator/spirits/index.mjs` | **必选** | 追加 1 行 `import './<id>-<slug>.mjs';` |
| 实机对拍与门禁 | `npm run audit:live` / `audit:static` / `audit:meta` | **必选** | 用实战回放对拍与 6v6 fuzz 替代单精灵手写回归测试（见 [testing-policy.md](testing-policy.md)） |
| RL / 实机 HUD | `rl/encoder.mjs`、`rl/translate.mjs`（新增专属流派时再改 `rl/builds.mjs` 的 `BUILD_ARCHETYPES`） | 可选 | 若该精灵进入 RL 训练池或实机对拍，补充 FOW 观测与实机 `buff_id` 翻译；默认配装不再需要手改 `rl/builds.mjs` |

---

## 二、分步实操指南

### Step 1：核对原始数据、实战回放与机制文档

1. **查客户端原始数据（`data/`）**：确认精灵 `ID`、是否为进阶/觉醒形态（`isAdv`）、魂印 `effectIcon` ID 与全文、以及全部核心/战术技能的 `Move ID`、`SideEffect` 列表与 `SideEffectArg` 参数（`bossEffective` 严格按解包语义标定：`0` = `boss有效`、`1` = `boss无效`、`2` = `部分有效`）。
2. **查实战回放并沉淀精灵机制文档（`docs/mechanics-reference/monsters/<精灵名>.md`）**：
   - 先检索 `seer-fight-record/captures/`（或 `SEER_CAPTURES_DIR`）中是否已有该精灵的实战对局回放，逐回合核对先手权、锁伤/护盾/套装先后顺序、能力等级变化、异常转移与回合末扣血数值，将验证结果按规范沉淀为该精灵机制文档并更新 [docs/mechanics-reference/README.md](../mechanics-reference/README.md)（样板见 [腐坏幽魔·克劳里菲.md](../mechanics-reference/monsters/腐坏幽魔·克劳里菲.md)）。
   - 精灵机制文档必须包含**三项标准收口章节**：
     - **「魂印与核心技能原子效果拆解与模拟器对账表」**：将魂印每条子句（`S1`/`S2`…）与核心技能的每个 `SE#` + 参数（`M1-1`/`M1-2`…）逐行拆解为原子条目，写明触发条件与原子效果、对齐《时点一览》的精确生效时点、绑定侧/伤害通道/`bossEffective` 标定，并逐行对照 `simulator/` 源码标注代码行号与状态（`✅ 一致` / `⚠️ 偏差` / `❌ 漏实现`）；
     - **「实战回放时点核验总表」**：逐条列明核验机制、实机录像文件名与回合、实测数值/现象及实锤结论（严禁臆造回合或数值，并核对 `preP`/`preE` 排除前任遗留印记；无抓包的边界统一显式标注`未在现有录像中出现，按规则资料/导图推断，待实战复核`）；
     - **「节点执行顺序总览」**：按单回合标准时点树列出该精灵全部魂印、技能词条、快照点、绑定对象（`bind: 'self'` / `'foe'` / `sideState`）与受击侧拦截顺序，作为写插件与审视内核通道的直接蓝图。
   - **偏差同步入账**：对账发现的新偏差（或跨精灵共性缺陷）同步登记至 [模拟器机制偏差审计总账](../mechanics-reference/simulator-mechanics-gap-audit.md)，并在编写新精灵插件前先自查总账第 1 节的 `SYS-01`～`SYS-13` 系统性共性红线（如 `customSkillAura` 施法当回合触发、吃月亮按实际回血量、`SE#1239`/`1290` 通道、`AMP_EXTRA` `{extra: true}`、`skillEffect` vs `afterAttack`、可传承次免挂 `sideState`、`actingSpeed` 接入、`resolveStatusEnd` 清理异常、`!m.vanished` 与 `isOffFieldTargetBlocked` 守卫等），避免复现同类老坑。
3. **查内核通道与现有效果共享边界**：
   - 依 §三 判断新精灵是否需要扩充公共内核通道或新时点；若有跨精灵共性需求，须规划在同一次改动中连同 `engine.mjs` 老精灵硬编码一并迁入。
   - 先运行 `npm run audit:meta` 或检索 `simulator/effects/registry.mjs`、`simulator/effects/meta-shared.mjs` 与 `simulator/spirits/`，已支持的通用 `SideEffect` **直接复用**；**多只精灵共用的 `SideEffect`（`>=2` 只）必须放入 `simulator/effects/meta-shared.mjs`**，单精灵插件 `sideEffects` 仅登记该精灵独有的效果 ID（`npm run audit:meta` 会自动拦截归属冲突）。跨精灵通用工具（`effectiveMaxHpOf`、`applyTypedSoulDamage`、`calcTypeEffectiveness`、`healSafe`、`fighterSide`）统一从 `../kernel/index.mjs` 导入，禁止跨精灵插件互引。
4. **查机制与时点红线**：
   - [时点一览](../mechanics-reference/timings/时点一览.md)：确认各子句所属标准时点（含 `actionStart` / `onSkillHit` / `afterAttackDamage` / `actionEnd` / `roundEndBeforeTick` / `roundEndAfterTick`）。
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
  "coreMoveIds": [39001, 39002, 39003, 39004, 39005, 39006],
  "limit": null,
  "tier": "限外",
  "batch": 15,
  "role": "sparring"
}
```

> **说明**：`audit:static`、`audit:meta`、`roster-fuzz-invariants.test.mjs` 都会动态读取 `meta-top20.json`，登记后无需手改任何测试精灵名单。
>
> **核心池 ↔ 陪练池切换**：只改 `meta-top20.json` 的 `role`（`core` / `sparring`）或覆盖文件 `simulator/wild-pool.json`，**不要**改 `simulator/spirit-loadouts.json`。陪练角色会锁定表内 `build.archetype`、`resistance`、`gems`（有则固定）等默认值；核心角色保留训练/演化空间。

---

### Step 2b：登记默认配置与配招建议（`simulator/spirit-loadouts.json`）

`simulator/spirit-loadouts.json` 是 75 只巅峰精灵默认配置的**单一事实来源**；`docs/moveset-guide.md` 由它自动生成（禁止手改）。**进池前联网查到的最适合配招/养成配置，应写入 `spirits` 对象（key 为精灵 ID 字符串）：**

```json
"4999": {
  "id": 4999,
  "name": "示例精灵",
  "moves": {
    "regular": [39001, 39002, 39003, 39004],
    "fifth": 39005
  },
  "alternatives": [39006],
  "skillStones": [
    {
      "slot": 2,
      "stoneKey": "shenmi_s",
      "replacesMoveId": 39003,
      "stoneMoveId": 907001,
      "default": true,
      "note": "top_overall"
    }
  ],
  "build": {
    "archetype": "atk_hp"
  },
  "gems": {},
  "resistance": {
    "fixedPct": 35,
    "percentPct": 35,
    "critPct": 35,
    "primaryPct": 55,
    "secondaryPct": 18,
    "otherPct": 5,
    "primary": "睡眠",
    "secondary": "疲惫"
  },
  "characteristic": "qiangxi",
  "guide": {
    "altMoves": "备选技能A/神秘-S",
    "build": "攻体（固执）",
    "gear": "`技能名` 威力宝石；特性强袭；抗性 55 睡眠 + 18 疲惫",
    "note": "一句话定位/联防备注"
  }
}
```

各字段约定：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `moves.regular` / `moves.fifth` | 是 | **默认 4+1 配招**：4 个普通技能 + 1 个第五技能 ID，均须属于该精灵在 `meta-top20.json` 的 `coreMoveIds` 且互不重复。`rl/roster.mjs` 优先读取表内配招 |
| `alternatives` | 否 | 备选技能 ID 数组（同样须在 `coreMoveIds` 内），仅用于展示与后续调整 |
| `skillStones` | 否 | 技能石变体数组：`slot` 为 0 基（0–3）普通技能槽，`stoneKey` 取 `shenmi_s` / `jixie_s` / `dian_s`，`replacesMoveId` 须为该槽当前技能，`stoneMoveId` 用 `moveStoneIdForMonster()` 生成，`default` 标记首选变体（最多一个），`note` 可记 `top_overall` / `top_counter` 等来源。当前 22 只的数据来自 `rl/loadout-presets-30p.json`；生成器会展示，RL 随机采样仍读取该 preset 文件 |
| `build.archetype` | 是 | 默认刷法（性格/学习力/刻印）ID，须存在于 `rl/builds.mjs` 的 `BUILD_ARCHETYPES`（通用 5 套：`atk_spd`、`atk_spd_atk`、`atk_hp`、`atk_hp_hp`、`bulk`，以及已定义的专属流派）。`rl/builds.mjs` 的默认/陪练流派、宝石与抗性映射均由此表派生 |
| `build.allowedArchetypes` | 否 | 核心池可训练流派白名单（覆盖通用 5 套）；陪练仍锁定 `build.archetype` |
| `build.constraints` | 否 | 机制硬约束，如 `critPct`、`requireOddHp`、`forbiddenPrimaryRes`、`forbiddenSecondaryRes` 等 |
| `gems` | 否 | 普通技能 → 宝石 ID 的默认绑定（最多 3 个，key 须为 `moves.regular` 中的槽位技能）；留空 `{}` 表示无固定宝石默认 |
| `resistance` | 是 | 默认抗性：`primary` / `secondary`（及可选 `tertiary`）异常名 + 百分比字段（`fixedPct` / `percentPct` / `critPct` / `primaryPct` / `secondaryPct` / `otherPct`）；`rl/builds.mjs` 的默认抗性由此表派生 |
| `characteristic` | 否 | 特性 ID（见 `simulator/equipment/characteristics.mjs` 的 `CHARACTERISTICS`），无默认时填 `null`；`defaultCharacteristicFor()` 从该表读取 |
| `guide` | 建议填写 | 进池前联网查到的实战建议文本：`altMoves` / `build` / `gear` / `note`。填写后速查表优先展示人工建议；不填或字段为空时自动展示上方结构化默认配置 |

- 修改表后运行 `npm run build:moveset-guide` 重新生成 `docs/moveset-guide.md`，并运行 `node simulator/build-moveset-guide.mjs --check` 校验生成物与源数据一致。
- 生成器会严格校验：75 只 READY 精灵必须全部有表项；`moves` / `alternatives` 引用合法且属于 `coreMoveIds`；`build.archetype` 与 `allowedArchetypes` 合法；宝石/特性/技能石引用合法；缺项或过期生成物都会直接报错。
- `rl/roster.mjs` 保留了 `pickFullBuildMoves()` 兼容回退（表内 `moves` 缺失或引用无效时按 `coreMoveIds` 顺序取 4 普通 + 首个第五），但**新精灵进池必须填写本表**，不要依赖回退。

---

### Step 3：编写单精灵自治插件（`simulator/spirits/<id>-<slug>.mjs`）

从统一内核入口 `../kernel/index.mjs` 导入 `defineSpirit`、`registerSpiritPlugin`、`RULE_CHANNELS`、`BATTLE_EVENTS`、`SPEC_OP_PHASES` 等 API，在一个文件内声明全部能力：

#### 1. 内核通道速查（`RULE_CHANNELS`）

| 通道名 | 用途与返回值 |
| --- | --- |
| `BLOCKS_STATUS_GLOBAL` / `BLOCKS_STAT_DOWN_GLOBAL` | 全局/队友继承免控、免弱（即使当前精灵无 `traits` 亦生效） |
| `BLOCKS_STATUS` / `BLOCKS_STAT_DOWN` | 持有者自身魂印免控、免弱 |
| `BLOCKS_SWITCH` | 禁止主动切换 |
| `BLOCKS_HEAL` / `HEAL_MULTIPLIER` | 禁疗 / 乘算回血系数（顺序 `Math.floor(amount * factor)`） |
| `FULL_PINK_RESIST` / `IMMUNE_PINK` | 固/粉伤抗性视为 100% / 直接免疫固粉伤 |
| `PINK_INCOMING_SCALE` / `PINK_OUTGOING_SCALE` | 粉伤（`fixed`/`percent`）受伤或出伤倍率 |
| `FORCE_CRIT` / `FORCE_MUST_HIT` / `FORCE_SKILL_EXECUTION` | 无条件必暴 / 必中（`sure=true`） / 无视封属封攻光环并强制执行命中效果 |
| `MIN_TYPE_MULTIPLIER` / `BLOCKS_FOE_STATUS_SKILL` / `PRE_SKILL_HIT` | 攻方最小克制倍数下限 / 守方封锁对手属性技 / 攻方命中前（`beforeAttack` 后、伤害前）同步触发 |
| `ON_STATUS_CHANCE` / `ON_POST_TURN_END` / `ON_STAT_UP_CLEARED` | 异常概率附加观察 / 回合末后置印记清算（辰律、不武等） / 正向强化被消除同步反应 |
| `AMP_EXTRA_MULTIPLIER` / `IMMUNE_ATTACK_DAMAGE` / `INTERCEPT_ATTACK_BLOCK` | `AMP_EXTRA` 额外增伤乘子 / Phase 9 常驻攻伤免疫（可被穿盔穿透） / Phase 9 条件挡伤拦截（不可被穿盔穿透） |
| `CAP_FOE_ATK_PRIORITY_ZERO` / `CAP_FOE_PRIORITY_TO_SELF` / `IGNORE_FOE_PRIORITY` | 对手先制封顶 / 对手先制归零 |
| `HP_FLOOR` | 扣血前锁血保底（返回最低保留体力，红伤与粉伤/真伤统一取最大值） |
| `LETHAL_SURVIVE` | 体力归 0 后的有序免死/复活拦截（返回 `true` 即保活） |
| `NON_RED_SOUL_SURVIVE` / `TREAT_DAMAGE_AS_LETHAL` | 允许非红伤触发 `surviveLethal` / 伪致死探针 |
| `IMMUNE_INSTANT_KILL` | 统一防秒杀 / 体力归零免疫或转化（返回 `true` 即拦截） |

#### 2. 事件通道速查（`BATTLE_EVENTS`，纯入队 + 固定检查点投递）

`ROUND_CLEARED`、`STATUS_APPLIED`、`SHIELD_BROKEN`、`BARRIER_BROKEN`、`DAMAGE_COMMITTED`、`HP_FLOOR_TRIGGERED`、`INSTANT_KILL_RESOLVED`、`SWITCH_OUT`、`SWITCH_IN`、`KO`、`HEAL_APPLIED`、`TURN_END`、`TEAM_TURN_END`。

> `TEAM_TURN_END` 在每回合 `TURN_END` 事件结算、状态清理与场下保护同步之后按 `firstOrder` 逐方发出，`payload` 为 `{ side, active, foe }`，供场下/全队级回合末效果（如 4732 闪光皮神神羽救援）使用；同事件多个监听者按 `priority` 升序执行，需要固定先后顺序的效果务必显式设置 priority。

#### 3. 标准魂印时点速查（`timings`）

- **开局与进出**：`onBattleStart`、`onDeploy`、`onEntry`、`onSwitchOut`
- **回合与先手**：`turnStart`、`turnOrder`、`priority`、`speed`、`stageCheck`
- **行动细分**：`actionStart` → `beforeFoeSkill` / `beforeSkill` / `hitCheck` / `defendHit` → `onSkillHit`（带 `ctx.initialDamage` 初伤值）→ `modifyOutgoing` / `modifyIncoming`（仅攻伤）/ `modifyDamage`（粉伤与非攻伤，同时带抗前 `damageAmount` 与当前 `incoming`）/ `surviveLethal` → `afterAttackDamage` → `afterAttack` / `afterSkill` / `afterHit` / `onDamaged` / `afterDamage` / `foeMiss` → `actionEnd` → `extraAction`（额外行动，被控亦触发，早于机盖弹伤与死亡结算）→ `afterFoeAction`
- **回合末与死亡**：`battlePhaseEnd`、`turnEnd`、`roundEndBeforeTick`（扣减前）、`roundEndAfterTick`（扣减后）、`unbeatenEnd`、`onKo`、`onDefeated`

> **语法糖说明**：`timings` 内的方法签名均为 `(ctx, node) => ...`（`ctx` 在前）；除 `priority` / `speed` / `modifyOutgoing` / `modifyIncoming` 默认允许 `ctx.approx` 外，其余时点默认自动忽略 `ctx.approx`，也可写成 `{ approx: true, fn(ctx) { ... } }` 显式覆盖。

#### 4. 最小可运行单文件模板（`simulator/spirits/4999-demo.mjs`）

```js
import {
  RULE_CHANNELS,
  BATTLE_EVENTS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  wasDamagePreventedOrResisted,
  wasDamageFullyAbsorbed,
} from '../kernel/index.mjs';
import { applyChanneledDamageResult } from '../effects/ops.mjs';

const DEMO_ID = 4999;

export const demoPlugin = defineSpirit({
  id: DEMO_ID,
  slug: 'demo',
  name: '示例精灵',
  soulId: 'effectIcon:2200',
  coreMoveIds: [39001, 39002, 39003, 39004, 39005],
  soulTextIncludes: ['示例魂印特征句'],
  families: ['spirit-4999-demo'],

  // 1. 状态生命周期（统一存 fighter.traitState，严禁挂 f.ts 别名）
  state: {
    stay: ['demo:layers'],
    turn: ['demo:triggered'],
    skill: ['demo:hit'],
    // 若存在条件保留/离场遗愿，使用 onLeave(fighter, switchCtx) {}
  },

  // 2. 跨精灵规则（自动注册到 RuleCenter）
  rules: {
    [RULE_CHANNELS.HP_FLOOR]: {
      priority: 100,
      fn: ({ fighter, state }) => (
        isPvpBattle(state) && fighter?.monsterId === DEMO_ID && (fighter.traitState?.['demo:layers'] ?? 0) >= 3
          ? 1
          : 0
      ),
    },
    [RULE_CHANNELS.HEAL_MULTIPLIER]: {
      priority: 150,
      fn: ({ fighter, state }) => {
        if (!isPvpBattle(state)) return 1;
        const foe = state?.fighters?.find(x => x && x !== fighter && x.hp > 0);
        return foe?.monsterId === DEMO_ID && (foe.traitState?.['demo:layers'] ?? 0) >= 3 ? 0.5 : 1;
      },
    },
  },

  // 3. 确定性事件监听（自动注册到 EventCenter）
  events: {
    [BATTLE_EVENTS.SHIELD_BROKEN]: (ev, ctx) => {
      const f = ev.payload?.target;
      if (!f || f.hp <= 0 || f.monsterId !== DEMO_ID || !isPvpBattle(ctx?.state)) return;
      const ts = ensureTraitState(f);
      ts['demo:layers'] = Math.min(5, (ts['demo:layers'] ?? 0) + 1);
      ctx?.log?.(`${f.name} 护盾被击碎，层数提升至 ${ts['demo:layers']}`);
    },
  },

  // 4. 魂印标准时点（自动编译并注册至 SoulCompilerRegistry）
  timings: {
    onEntry(ctx) {
      if (!isPvpBattle(ctx.state)) return false;
      ensureTraitState(ctx.self)['demo:layers'] = 1;
      return true;
    },
    afterSkill(ctx) {
      if (!isPvpBattle(ctx.state) || !ctx.foe || ctx.foe.hp <= 0) return false;
      const res = applyChanneledDamageResult(ctx, ctx.foe, 150, 'fixed');
      if (wasDamagePreventedOrResisted(res)) {
        ctx.log?.(`${ctx.self.name} 的固伤被免疫或抗性归零，触发补偿效果`);
      } else if (wasDamageFullyAbsorbed(res)) {
        // 护罩吸收不等于免疫！
        ctx.log?.(`${ctx.foe.name} 以护罩全额吸收了 ${res.barrierAbsorbed} 点固伤`);
      }
      return true;
    },
  },

  // 5. 专属技能 SideEffect（动态注册参数签名与逻辑，不改 conditional.mjs）
  //    参数签名码：'' 无参 | 'n' 数值 | 'p' 百分比 | 'c' 概率 | 't' 回合 | 'f' 分母 | 'D' 异常索引 | 'v' 能力等级
  sideEffects: {
    2901: {
      shape: 'tn',
      after(c, a, h) {
        h.grantTurn(c.self, 2901, a[0], { spec: { op: 'demoTurnAura', amount: a[1] } });
      },
    },
  },

  // 6. 专属回合/光环 spec.op（自动注册到 SpecOpRegistry，不改 engine.mjs）
  specOps: {
    demoTurnAura: {
      phases: [SPEC_OP_PHASES.TURN_END],
      run(spec, ctx) {
        if (ctx.self?.hp > 0) ctx.heal(ctx.self, spec.amount ?? 100);
      },
    },
  },
});

registerSpiritPlugin(demoPlugin);
export default demoPlugin;
```

随后在 [simulator/spirits/index.mjs](../../simulator/spirits/index.mjs) 追加 1 行导入即可生效：

```js
import './4999-demo.mjs';
```

> **技能 `actsOn: 'foe'` 规范**：若回合类效果按实机口径应绑定在**施法者自身**但作用于对手（例如可被对手断回合清除的封先制/封切），挂在 `c.self` 并标记 `spec: { op: '...', actsOn: 'foe' }`（参考 `4500` `SE #1994`）。

---

### Step 4（可选）：接入 RL 训练池与实机 HUD 对拍

1. **默认配置** — 已由 Step 2b 的 `simulator/spirit-loadouts.json` 提供（配招、刷法 archetype、宝石、特性、抗性）；`rl/builds.mjs` 会自动读取，**无需再手改该文件的按精灵映射**。只有新增通用 5 套之外的专属刷法时，才需在 `rl/builds.mjs` 的 `BUILD_ARCHETYPES` 中补充 resolver。
2. **RL 观测与条件先制** — [rl/encoder.mjs](../../rl/encoder.mjs)：仅暴露**实机战场可见**状态（遵守 Fog-of-War 原则）；条件先制同步至 `effPrio`。
3. **实战回放 `buff_id` 翻译** — [rl/translate.mjs](../../rl/translate.mjs)：将实机 `buff_id` / `signId` 映射到 `fighter.traitState` 或 `fighter.effects`，保证 `hydrateSimState` 准确还原。

---

### Step 5：跑齐自动化门禁与实机对拍

遵循 [项目精简测试规范](testing-policy.md)：**接入或修改精灵不再手写单精灵回归单测**，统一用「静态门禁 + 元环境审计 + 实机对拍 + 全量 6v6 Fuzz」验证：

```powershell
# 1. 静态不变式审计（死 spec.op / 裸字段泄漏 / .ts 别名 / 名录合法性）
npm run audit:static

# 2. 元环境就绪度审计（确认新精灵显示 [READY] 且魂印/核心技能全覆盖）
npm run audit:meta

# 3. 实机录像对拍门禁（全量真实对局零崩溃 + 先后手/能力等级/系别零回归）
npm run audit:live
# （排查单只精灵时可用：node simulator/audit-live.mjs --spirit <id> --verbose）

# 4. 核心引擎测试 + 全量 6v6 fuzz 与 cloneBattleState === structuredClone 校验
npm test

# 5. 配招速查与默认配置校验（新增/修改精灵或 simulator/spirit-loadouts.json 后）
npm run build:moveset-guide
node simulator/build-moveset-guide.mjs --check
```

仅当本次改动新增或修改了**公共引擎公式 / 内核通道（`RuleCenter`/`EventCenter`）**且实机对拍无法直接隔离覆盖时，才在 `simulator/tests/core/` 补写 1 条极简机制单测。

---

## 三、新老共建规范：内核通道与时点扩充（借机迁移老精灵）

### 1. 判断标准：什么时候扩充内核并顺手迁移老精灵？

用一条测试题区分「内核」与「精灵数据」：

> **这个机制会不会被多个不相关的引擎原语或 2 只以上精灵反复查询/介入？**
> - **会 → 扩充内核**（在 `simulator/kernel/` 新增 `RULE_CHANNELS`、`BATTLE_EVENTS` 或公共原语），并在**同一次提交里顺手把 `engine.mjs` 中同语义的老精灵硬编码一并迁入**。
>   - 已验证范例：`IGNORE_FOE_PRIORITY`（一次拔出 5 只老精灵）、`LETHAL_SURVIVE`（一次拔出 4 只老精灵）、`FULL_PINK_RESIST` / `IMMUNE_PINK` / `FORCE_CRIT`（一次拔出 7 处老硬编码）。
> - **不会 → 保持数据局部化**（留在精灵自己的插件文件 `simulator/spirits/<id>-<slug>.mjs` 内）。
> - **边界约束**：只迁「共享通道对应的横切钩子」，**不要**顺手重写老精灵内部私有逻辑，控制回归面。

### 2. 仍待按需补齐的高频内核通道（后续共建清单）

- **狮盔 / 技能无效与穿盔（`ARMOR_BLOCK` + `ARMOR_RESOLVED(blocked)`）**：统一挡攻/挡属/技能无效判定与穿盔回报，替代散落的挡伤计数判断。
- **必中通道（`FORCE_HIT`）**：收口 `engine.mjs` 中多只精灵叠加的 `sureHit` 硬编码（雷伊、米修莉、幻源、嬴政等）。
- **异常单跳转化 / 能力升降锁**：统一异常入场转化表与锁强/锁弱查询。
- **更多细分时点**：如 `afterSkillEffect`、`afterActionEnd`、`firstMoverDeath` / `secondMoverDeath` 等，按《时点一览》随需求渐进补齐。

> **渐进演进红线**：坚持「补 1 条通道/时点 → 迁完同类老精灵 → 过 `audit:static` / `audit:meta` / `npm test` / 实机录像对拍」的小步闭环，不推倒重写，持续压低 `engine.mjs` 的老精灵硬编码存量。

---

## 四、高频踩坑自查表（Anti-Bug Checklist）

| 踩坑点 | 错误写法 | 正确写法 | 拦截门禁 |
| --- | --- | --- | --- |
| 模块循环依赖 | `effects/meta-batch*.mjs` 导入 `spirits/*.mjs` | 公共纯状态 helper 放 `effects/ops.mjs`，`spirits/` 只依赖 `kernel/` 与 `effects/` | Node ESM 启动校验 |
| `.ts` 引用别名 | `f.ts = f.traitState` | 统一用 `ensureTraitState(f)` 读写 `f.traitState` | `audit:static` + `roster-fuzz` |
| 裸挂临时字段到 `fighter` | `f._myTemp = 1` 且无清理 | 放入 `f.traitState` 并在插件 `state: { skill/turn/stay }` 声明 | `audit:static` |
| 混淆「护罩吸收」与「免疫」 | `if (damage(...) === 0)` 当成免疫 | 用 `applyChanneledDamageResult` + `wasDamagePreventedOrResisted(res)` | `damage-result` 语义约束 |
| 死 `spec.op` | 技能塞了 `{ spec: { op: 'myOp' } }` 但没消费方 | 复用已有 `spec.op` 或在插件 `specOps` 同文件注册 | `audit:static` |
| 吸血回血量算错 | 按 `dealt`（扣血量）给自身回血 | 统一调用 `drainFrom(ctx, target, amt, 'percent' \| 'fixed')` 或 `h.skillDrain`（按标称吸取量独立结算回血，不因抗性/护罩/免粉缩水；《术语一览·一》） | 机制审查 / 单测 |
| 吸取体力绕过抗性或子通道写反 | 直接 `target.hp -= amt` 或走 `'direct'`，或整数点数误走 `'percent'` | 除明确实机证实的「汲取/真伤」（统一走 `'trueDamage'`）外，整数点数走 `'fixed'`、比例/分数走 `'percent'`，统一经 `drainFrom` / `skillDrain` 走完整粉伤抗性管线 | 机制审查 / 单测 |
| 粉伤减免错挂 `modifyIncoming` 或读错金额 | 在 `modifyIncoming` 中判断 `fixed`/`percent`（死代码），或在 `modifyDamage` 中把 `damageAmount`（抗前原值）当分担基数 | 粉伤减免统一注册 `RULE_CHANNELS.PINK_INCOMING_SCALE` 或挂 `modifyDamage`；`modifyDamage` 中分担/比例减伤读 `ctx.incoming`（抗后当前值），反弹原值读 `ctx.damageAmount` | 机制审查 / 单测 |
| 自动额外行动硬编码进 `engine.mjs` | 在 `engine.mjs` 顶部 `import` 精灵函数并在战阶循环末尾插桩 | 在插件中声明标准 `extraAction` 时点，与《时点一览》对齐且零新增 `engine.mjs` 耦合 | 架构审查 |
| 满层不消的状态错用 `stay` | 把条件保留字段写进 `state.stay` | 改用 `state.onLeave` 按条件清理 | 单测 |
| 忘记 PVE / Boss 边界 | 魂印未判断 `isPvpBattle(state)` | 默认 PVP 魂印均用 `isPvpBattle(state)` 守卫 | 单测 |
| 遗漏接收 `stepBattle` 返回值 | `stepBattle(s, [m0, m1], data)` 后断言旧 `s` | `s = stepBattle(s, [m0, m1], data)` | 单测 |
