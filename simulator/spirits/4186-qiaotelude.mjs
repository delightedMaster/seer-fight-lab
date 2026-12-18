/**
 * #4186 镇世·乔特鲁德 (effectIcon:2028) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:2028`）：
 *   1. 战斗开始时（`onBattleStart`）：召唤「金祖之龍」(`qiao:jinzu`) 与「玄源之㡣」(`qiao:xuanyuan`)
 *      作为龙系额外精灵加入己方（持久至本局结束，不随离场清除）。
 *   2. 每次登场时（`onEntry`）：
 *      - 获得 `100 × (己方存活或系别带龙系精灵数，含未消逝衍生龙)` 点护盾（满编上限 800）；
 *      - 重新判定并缓存 `10% × (己方阵亡或系别带龙系精灵数，含未消逝衍生龙)` 通用加算攻击增伤；
 *      - 龙系判定通过 `typeComponents(typeId, types)` 动态识别全部龙系单/双属性（修复原硬编码表漏 12 / 误收 11 偏差）。
 *   3. 当回合受异常与否互斥触发：
 *      - 未受到异常状态时，对手使用攻击技能时（`beforeFoeSkill`，命中前即时结算）附加自身最大体力 20% 百分比伤害；
 *      - 受到异常状态附加尝试的回合，回合结束后（`unbeatenEnd`）恢复自身最大体力 20%；
 *      - 任一执行后吸取对手所有技能 1 点 PP，若对手技能因本次吸取归 0，令对手 1 回合内攻击技能无效
 *        （绑对手、不可穿盔；战阶中触发带 `delay: 1` 确保完整覆盖下回合，回合末触发无延迟直接覆盖下回合）。
 *   4. 金祖之龍：
 *      - 存活时己方全队（阵亡且未消逝后仅乔特鲁德）受到臣服 (`engine:28`) 的回合实时拦截并获 1 回合全异常免疫 (`immuneStatus`)；
 *      - 存活时乔特鲁德受到高于登场可获护盾的致死伤害（含非红伤，经 `NON_RED_SOUL_SURVIVE`）时牺牲自身保留 20% 体力；
 *      - 阵亡且未消逝时减少乔特鲁德 20% 所受非真实伤害（`modifyIncoming` + `modifyDamage`）。
 *   5. 玄源之㡣：
 *      - 存活时己方全队（阵亡且未消逝后仅乔特鲁德）受到疲惫 (`engine:6`) 的回合实时拦截并获 1 回合全异常免疫 (`immuneStatus`)；
 *      - 存活时乔特鲁德造成任意非致死伤害后若自身最大体力 20% > 对手当前体力，经 `ON_DAMAGE_EXECUTE_CHECK`
 *        牺牲自身消耗对手全部体力（穿免死）并仅提升乔特鲁德 20% 体力上限（不回血）。
 *
 * - 专属核心技能 SideEffects（12 项；共享 SE `816/1414/1531/1669` 与通用 SE 留存于共享模块）：
 *   - 840  (王·荒合归心 / 王·浩气镇世): 击败对手则对方下只出战精灵登场时经标准百分比伤+治疗管线吸取其最大体力 1/{0}
 *   - 883  (龙翼飞驰): 每次命中降低对手下只出战精灵最大体力 {0}%（上限 {1}%）
 *   - 1665 (真血神湮): 全属性 +{0}，己方背包内每阵亡 1 只精灵（不含衍生龙）{1}% 概率翻倍（boss 有效）
 *   - 1670 (王·浩气镇世): {0}% 令对手 {1}（对手为天敌 +{2}%），未触发补偿消除对手回合类效果
 *   - 1672 (止戈龙吟): 出手时若自身未满体力则吸取对手 {0} 点固定体力（boss 有效）
 *   - 1932 (真血神湮): {0} 回合内免疫并反弹除 {1}（狂暴）外所有受到的异常状态
 *   - 2222 (金鳞开天): 对手体力为满时造成伤害提升 {0}%（通用加算增伤）
 *   - 2358 (玄羽悼唁): 玄源之㡣阵亡且未消逝时不受 PP 限制、无视对手能力提升（含先手权速度与双防强化）
 *   - 2359 (金鳞开天): 金祖之龍阵亡且未消逝时不受 PP 限制、无视对手攻击免疫（穿盔）
 *   - 2360 (王·龙予狂宴): 技效时点消除双方强弱盾罩（遵守锁弱/免消强与破盾回调），成功附对手 {0}% 粉伤并免疫下次攻伤反弹等量真伤
 *   - 2361 (玄羽悼唁): 伤害前吸取对手能力提升，吸取成功使自身 {0}（狂暴，当回合吃翻倍）
 *   - 2365 (王·龙予狂宴): 技能无效/未命中时，下 2 次使用攻击技能将对手系别变为龙系
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  queryRuleAny,
  queryRuleMax,
  applyRuleMultipliers,
  ensureTraitState,
  ensureSideStateObj,
  fighterSide,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  healSafe,
  effectiveMaxHpOf,
  clearStageSign,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  breakShield,
  clearFoeStatUps,
  typeComponents,
} from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { takeFoeUp } from '../effects/conditional-stage.mjs';
import { engineStatusFromClient } from '../statuses.mjs';
import { applyDamageResistance } from '../resistance.mjs';

const QIAO_ID = 4186;
const DRAGON_TYPE_ID = 15;
const eng = (idx) => engineStatusFromClient(idx);

const CHENFU_ID = eng(31); // 臣服 -> engine 28
const PIBEI_ID = eng(7);   // 疲惫 -> engine 6

/** 全部龙系单/双属性兜底表（无 data.types 传入时使用；与客户端 types.json 15 项完全对齐）。 */
const FALLBACK_DRAGON_TYPE_IDS = new Set([
  15, 26, 28, 32, 39, 40, 43, 55, 63, 67, 70, 73, 83, 106, 120,
]);

export const QIAO_2028_ASSUMPTION =
  '镇世·乔特鲁德（2028 觉醒）：战斗开始金祖之龍与玄源之㡣入队（登场护盾按存活+龙系计数，攻伤按阵亡+龙系×10%）；有/无异常回合分别触发回合末回 20% 血或受击即时 20% 粉伤并吸全技能 1 PP（归零封攻延至下回合）；金祖牺牲保 20% 血并减非真伤 20%，玄源牺牲斩杀残血并增 20% 血上限。';

/** 判定属性 ID 是否属于龙系（含全部龙系双属性）。 */
export function isDragonType(typeId, types = null) {
  if (typeId == null) return false;
  const numId = Number(typeId);
  if (numId === DRAGON_TYPE_ID) return true;
  if (Array.isArray(types) && types.length > 0) {
    const comps = typeComponents(numId, types);
    if (comps.length > 0) return comps.includes('dragon') || comps.includes(DRAGON_TYPE_ID);
  }
  return FALLBACK_DRAGON_TYPE_IDS.has(numId);
}

function isJinzuVanished(self, state, side) {
  const ss = (side != null && side >= 0) ? state?.sideState?.[side] : null;
  return Boolean(self?.traitState?.['qiao:jinzu']?.v === 1 || ss?.jinzuVanished === true);
}

function isXuanyuanVanished(self, state, side) {
  const ss = (side != null && side >= 0) ? state?.sideState?.[side] : null;
  return Boolean(self?.traitState?.['qiao:xuanyuan']?.v === 1 || ss?.xuanyuanVanished === true);
}

function isJinzuDeadNotVanished(self, state, side) {
  return self?.traitState?.['qiao:jinzu']?.a === 0 && !isJinzuVanished(self, state, side);
}

function isXuanyuanDeadNotVanished(self, state, side) {
  return self?.traitState?.['qiao:xuanyuan']?.a === 0 && !isXuanyuanVanished(self, state, side);
}

/** 己方当前存活的衍生龙数量（供外部共享效果如 SE#1669 复用）。 */
export function qiaoExtraDragonAliveCount(state, side) {
  const ss = (side != null && side >= 0) ? state?.sideState?.[side] : null;
  if (!ss) return 0;
  return (ss.jinzuAlive === true && !ss.jinzuVanished ? 1 : 0)
    + (ss.xuanyuanAlive === true && !ss.xuanyuanVanished ? 1 : 0);
}

export function qiaoUnionEntryShield(self, state, side, data = null) {
  const resolvedSide = (side != null && side >= 0) ? side : fighterSide(state, self);
  const team = (resolvedSide >= 0 && Array.isArray(state?.teams?.[resolvedSide]))
    ? state.teams[resolvedSide]
    : [self];
  const types = data?.types ?? state?.data?.types ?? null;
  // 金祖之龍 + 玄源之㡣 均为龙系额外精灵（未被消逝时计入）
  let count = (isJinzuVanished(self, state, resolvedSide) ? 0 : 1)
    + (isXuanyuanVanished(self, state, resolvedSide) ? 0 : 1);
  for (const m of team) {
    if (!m || m.vanished) continue;
    if (m.hp > 0 || isDragonType(m.type, types)) count += 1;
  }
  return count * 100;
}

export function qiaoUnionDeadOrDragon(self, state, side, data = null) {
  const resolvedSide = (side != null && side >= 0) ? side : fighterSide(state, self);
  const team = (resolvedSide >= 0 && Array.isArray(state?.teams?.[resolvedSide]))
    ? state.teams[resolvedSide]
    : [self];
  const types = data?.types ?? state?.data?.types ?? null;
  // 金祖之龍 + 玄源之㡣 均为龙系额外精灵（未被消逝时计入）
  let count = (isJinzuVanished(self, state, resolvedSide) ? 0 : 1)
    + (isXuanyuanVanished(self, state, resolvedSide) ? 0 : 1);
  for (const m of team) {
    if (!m || m.vanished) continue;
    if (m.hp <= 0 || isDragonType(m.type, types)) count += 1;
  }
  return count;
}

function initQiaoDragons(self, state, side, log) {
  const st = ensureTraitState(self);
  if (st['qiao:jinzu']) return false;
  st['qiao:jinzu'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
  st['qiao:xuanyuan'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
  const resolvedSide = (side != null && side >= 0) ? side : fighterSide(state, self);
  const ss = resolvedSide >= 0 ? ensureSideStateObj(state, resolvedSide) : null;
  if (ss) {
    ss.jinzuAlive = true;
    ss.xuanyuanAlive = true;
  }
  log?.(`${self.name} 召唤「金祖之龍」与「玄源之㡣」加入己方`);
  return true;
}

function drainAllFoePpAndBlock(ctx, { delayed = false } = {}) {
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!foe?.moves?.length) return false;
  let zeroed = false;
  let drainedAny = false;
  for (const sl of foe.moves) {
    if (sl.pp > 0) {
      sl.pp -= 1;
      drainedAny = true;
      if (sl.pp === 0) zeroed = true;
    }
  }
  for (const sl of self?.moves || []) {
    if ((sl.maxPp ?? 0) > sl.pp) sl.pp = Math.min(sl.maxPp, sl.pp + 1);
  }
  if (zeroed) {
    foe.effects ??= [];
    const fx = {
      id: 2028,
      kind: 'turn',
      turns: 1,
      hits: null,
      shield: null,
      bind: 'target',
      origin: 'soul',
      spec: { op: 'blockAttack' },
    };
    // 战阶中途（早于当回合 tickRoundEffects）挂载时设 delay: 1：
    // 1) 不拦截当前已出招的本次攻击；2) 当回合末 tickRoundEffects 不扣减，在次轮 beginRoundAuras 激活并完整覆盖下 1 回合。
    if (delayed) fx.delay = 1;
    foe.effects.push(fx);
    ctx.log?.(`${self?.name ?? '镇世·乔特鲁德'} 吸取 PP 令 ${foe.name} 技能归零，对手下 1 回合攻击技能无效`);
  }
  return drainedAny || zeroed;
}

/**
 * 镇世·乔特鲁德 2028：兼容式待定粉伤冲洗入口（供 `RULE_CHANNELS.ON_PRE_ACTION_FLUSH` 与遗留单测调用）。
 * 正常对战中 `beforeFoeSkill` 已于命中前即时结算粉伤与吸 PP，此处仅在显式挂有 `qiao:pendingPink` 时触发。
 */
export function qiao2028FlushPendingPink(ctx) {
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || self.monsterId !== QIAO_ID || !isPvpBattle(ctx)) return false;
  const pend = self.traitState?.['qiao:pendingPink'];
  if (!pend || pend.a !== 1) return false;
  pend.a = 0;
  const roundNum = getRound(ctx);
  if (pend.b !== roundNum || self.hp <= 0 || !foe || foe.hp <= 0) return false;
  if (self._statusAttemptedThisRound) {
    ctx.log?.(`${self.name} 本回合受到了异常状态，改为回合结束后恢复体力`);
    return false;
  }
  if (self.traitState?.['qiao:pinkFired']?.b === roundNum) return false;
  const amt = Math.floor(effectiveMaxHpOf(self) * 0.2);
  const dealt = applyChanneledDamage(ctx, foe, amt, 'percent');
  ensureTraitState(self)['qiao:pinkFired'] = { k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0 };
  ctx.log?.(`${self.name} 未受异常被攻击，附加 ${dealt} 点百分比伤害`);
  drainAllFoePpAndBlock(ctx, { delayed: ctx.state?.inBattlePhase !== false });
  return true;
}

/**
 * SE#840 登场百分比伤害回退管线（当 `ON_FIGHTER_ENTER` 未传入引擎 `damage` 时，仍严格走
 * 全粉抗 → 35% 粉抗 → 免粉 → 增/减粉 → 护罩 → HP_FLOOR 标准结算）。
 */
function applyFallbackEntryPercentDamage(state, side, fighter, foe, raw, log) {
  let cur = Math.max(0, Math.floor(raw));
  if (cur <= 0 || !fighter || fighter.hp <= 0) return 0;
  const query = { fighter, source: foe, channel: 'percent', state, fSide: side, meta: { channel: 'percent', source: foe }, log };
  if (queryRuleAny(RULE_CHANNELS.FULL_PINK_RESIST, query)) return 0;
  cur = applyDamageResistance(fighter, cur, 'percent');
  if (cur <= 0) return 0;
  if (queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, query)) return 0;
  cur = applyRuleMultipliers(RULE_CHANNELS.PINK_INCOMING_SCALE, query, cur);
  if (cur <= 0) return 0;
  cur = applyRuleMultipliers(RULE_CHANNELS.PINK_OUTGOING_SCALE, query, cur);
  if (cur <= 0) return 0;
  if ((fighter.barrier ?? 0) > 0) {
    const absorbed = Math.min(fighter.barrier, cur);
    fighter.barrier -= absorbed;
    fighter.barrierLostThisRound = (fighter.barrierLostThisRound ?? 0) + absorbed;
    cur -= absorbed;
    log?.(`${fighter.name} 的护罩吸收 ${absorbed} 点百分比伤害（剩余护罩 ${fighter.barrier}）`);
  }
  if (cur <= 0) return 0;
  const floor = queryRuleMax(RULE_CHANNELS.HP_FLOOR, { fighter, source: foe, channel: 'percent', amount: cur, state });
  const maxLoss = floor > 0 && fighter.hp > floor ? fighter.hp - floor : fighter.hp;
  const actual = Math.min(Math.max(0, maxLoss), cur);
  fighter.hp -= actual;
  return actual;
}

/**
 * SE#840 登场回血回退管线（当 `ON_FIGHTER_ENTER` 未传入引擎 `heal` 时，仍严格尊重
 * `BLOCKS_HEAL`、`healReduce`、`HEAL_MULTIPLIER` 与敌方减疗）。
 */
function applyFallbackEntryHeal(state, recipient, raw) {
  if (!recipient || recipient.hp <= 0 || !(raw > 0)) return 0;
  if (queryRuleAny(RULE_CHANNELS.BLOCKS_HEAL, { fighter: recipient, state })) return 0;
  let amt = Math.floor(raw);
  for (const fx of recipient.effects || []) {
    if (!fx || fx.delay || (fx.turns != null && fx.turns <= 0)) continue;
    if (fx.spec?.op === 'healReduce') {
      const pct = Math.max(0, Math.min(100, Number(fx.spec.pct) || 0));
      amt = Math.floor((amt * (100 - pct)) / 100);
    }
  }
  if (amt <= 0) return 0;
  amt = applyRuleMultipliers(RULE_CHANNELS.HEAL_MULTIPLIER, { fighter: recipient, state }, amt);
  const rSide = fighterSide(state, recipient);
  const opp = rSide >= 0 ? state?.fighters?.[1 - rSide] : null;
  if (opp?.effects?.some((e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'reduceFoeHealing')) {
    amt = Math.floor(amt / 2);
  }
  if (amt <= 0) return 0;
  const maxHp = effectiveMaxHpOf(recipient);
  const gained = Math.min(Math.max(0, maxHp - recipient.hp), amt);
  recipient.hp += gained;
  return gained;
}

function roll(c, pct) {
  return (c.random?.() ?? Math.random()) * 100 < pct;
}

export const qiaotelude4186 = defineSpirit({
  id: QIAO_ID,
  slug: 'qiaotelude',
  name: '镇世·乔特鲁德',
  soulId: 'effectIcon:2028',
  coreMoveIds: [37295, 38148, 38147, 29188, 29187, 27496, 27497, 34897, 34899, 34898, 34900],
  soulTextIncludes: ['金祖之龍', '玄源之㡣'],
  families: ['meta-qiao-2028'],
  assumptions: [QIAO_2028_ASSUMPTION],

  // qiao:jinzu / qiao:xuanyuan 持久至本局结束，不纳入 stay/turn；在场缓存与当回合标记随离场自动清理
  state: {
    stay: ['qiao:entryShield', 'qiao:entryOutgoingPct', 'qiao:pendingPink', 'qiao:pinkFired'],
  },

  rules: {
    // 非红伤（固伤/粉伤/真伤/直接扣血）致死时允许进入 surviveLethal 由金祖之龍判定免死
    [RULE_CHANNELS.NON_RED_SOUL_SURVIVE]: {
      priority: 10,
      fn: ({ fighter, amount, hpBefore, state }) => Boolean(
        (state?.boss ?? 0) === 0
        && fighter?.monsterId === QIAO_ID
        && fighter.traitState?.['qiao:jinzu']?.a === 1
        && !fighter.traitState?.['qiao:jinzu']?.v
        && amount >= hpBefore
      ),
    },

    // S7-1 / S8-1: 金祖之龍 / 玄源之㡣 受到臣服(28) / 疲惫(6)的回合实时拦截并授予 1 回合全异常免疫 (immuneStatus)
    [RULE_CHANNELS.BLOCKS_STATUS_GLOBAL]: {
      priority: 20,
      fn: ({ fighter, id, statusId, battle, state }) => {
        const st = battle ?? state;
        const sid = id ?? statusId;
        if (!st || !isPvpBattle(st) || !fighter || (sid !== CHENFU_ID && sid !== PIBEI_ID)) return false;
        const side = fighterSide(st, fighter);
        if (side < 0) return false;
        const ss = st.sideState?.[side];
        const isQiao = fighter.monsterId === QIAO_ID;
        const jinzuMark = isQiao ? fighter.traitState?.['qiao:jinzu'] : null;
        const xuanyuanMark = isQiao ? fighter.traitState?.['qiao:xuanyuan'] : null;
        const jinzuBlock = sid === CHENFU_ID
          && !ss?.jinzuVanished
          && (ss?.jinzuAlive === true || (Boolean(jinzuMark) && !isJinzuVanished(fighter, st, side)));
        const xuanyuanBlock = sid === PIBEI_ID
          && !ss?.xuanyuanVanished
          && (ss?.xuanyuanAlive === true || (Boolean(xuanyuanMark) && !isXuanyuanVanished(fighter, st, side)));
        if (!jinzuBlock && !xuanyuanBlock) return false;
        fighter.effects ??= [];
        const hasFullImm = fighter.effects.some(
          (e) => !e.delay && (e.turns == null || e.turns > 0) && (e.id === 48 || e.spec?.op === 'immuneStatus'),
        );
        if (!hasFullImm) {
          fighter.effects.push({
            id: 48, kind: 'turn', turns: 1, hits: null, shield: null,
            bind: 'self', origin: 'soul', spec: { op: 'immuneStatus' },
          });
        }
        return true;
      },
    },

    // S8-2: 玄源之㡣非致死伤害斩杀（对手剩余体力 < 乔特鲁德最大体力 20%）+ 仅增 20% 体力上限（不回血）
    [RULE_CHANNELS.ON_DAMAGE_EXECUTE_CHECK]: {
      priority: 50,
      fn: ({ state, attacker, victim, dealtAmt, fs, log, tryImmediateRebirth }) => {
        if (!state || !isPvpBattle(state)) return false;
        if (!attacker || attacker.monsterId !== QIAO_ID || attacker.hp <= 0) return false;
        if (!victim || victim === attacker || victim.hp <= 0 || !(dealtAmt > 0)) return false;
        const st = attacker.traitState;
        if (st?.['qiao:xuanyuan']?.a !== 1 || st?.['qiao:xuanyuan']?.v === 1) return false;
        const curMax = effectiveMaxHpOf(attacker);
        if (!(Math.floor(curMax * 0.2) > victim.hp)) return false;
        st['qiao:xuanyuan'].a = 0;
        const aSide = Array.isArray(fs) ? fs.indexOf(attacker) : fighterSide(state, attacker);
        const ss = aSide >= 0 ? ensureSideStateObj(state, aSide) : null;
        if (ss) ss.xuanyuanAlive = false;
        const boost = Math.floor(curMax * 0.2);
        attacker.maxHp += boost;
        victim.hp = 0;
        log?.(`玄源之㡣牺牲自身消耗 ${victim.name} 全部体力，并提升 ${attacker.name} 20%（+${boost}）体力上限`);
        tryImmediateRebirth?.(victim);
        return true;
      },
    },

    // S5 兼容待定冲洗（若外部显式挂有 qiao:pendingPink）
    [RULE_CHANNELS.ON_PRE_ACTION_FLUSH]: {
      priority: 50,
      fn: ({ state, fs, makeCtx }) => {
        if (!state || !isPvpBattle(state) || !Array.isArray(fs)) return false;
        let fired = false;
        for (let i = 0; i < fs.length; i++) {
          const f = fs[i];
          if (f && f.hp > 0 && f.monsterId === QIAO_ID && f.traitState?.['qiao:pendingPink']?.a === 1) {
            const foe = fs[1 - i];
            const ctx = typeof makeCtx === 'function' ? makeCtx(f, foe) : null;
            if (ctx && qiao2028FlushPendingPink(ctx)) fired = true;
          }
        }
        return fired;
      },
    },

    // M2-1 (SE#2359 金鳞开天) & M3-1 (SE#2358 玄羽悼唁): 金祖/玄源阵亡且未消逝时不受 PP 值限制选择
    [RULE_CHANNELS.FREE_PP_SLOT]: {
      priority: 50,
      fn: ({ fighter, slot }) => {
        if (!fighter || !slot) return false;
        if (slot.id === 38148 && fighter.traitState?.['qiao:jinzu']?.a === 0 && !fighter.traitState?.['qiao:jinzu']?.v) {
          return true;
        }
        if (slot.id === 38147 && fighter.traitState?.['qiao:xuanyuan']?.a === 0 && !fighter.traitState?.['qiao:xuanyuan']?.v) {
          return true;
        }
        return false;
      },
    },

    // M3-1 (SE#2358 玄羽悼唁): 玄源之㡣阵亡且未消逝时无视对手能力提升（同步作用于 §4 先手权速度比较与伤害防御项）
    [RULE_CHANNELS.STAGE_VIEW]: {
      priority: 50,
      fn: (view) => {
        const { viewer, move, state } = view;
        if (!viewer || !move || move.item || move.switch != null || !isPvpBattle(state)) return false;
        if (![1, 2].includes(Number(move.Category))) return false;
        if (!move.SideEffect?.includes(2358)) return false;
        const side = fighterSide(state, viewer);
        if (!isXuanyuanDeadNotVanished(viewer, state, side)) return false;
        view.ignoreFoeUp = true;
        return true;
      },
    },

    // M1-4 / M11-4 (SE#840): 对手下只精灵登场时经标准百分比伤害+治疗管线吸取其最大体力 1/frac（吃 35% 粉抗/护罩/免粉/减疗）
    [RULE_CHANNELS.ON_FIGHTER_ENTER]: {
      priority: 90,
      fn: ({ state, side, fighter, foe, log, damage, heal }) => {
        if (!state || !isPvpBattle(state) || !fighter || fighter.hp <= 0 || side == null || side < 0 || side > 1) {
          return false;
        }
        const ss = state.sideState?.[side];
        const frac = ss?.qiaoEntryDrainFrac ?? 0;
        if (!(frac > 0)) return false;
        ss.qiaoEntryDrainFrac = 0;

        const raw = Math.floor(effectiveMaxHpOf(fighter) / frac);
        if (!(raw > 0)) return false;

        const dealt = typeof damage === 'function'
          ? damage(fighter, raw, { channel: 'percent', source: foe })
          : applyFallbackEntryPercentDamage(state, side, fighter, foe, raw, log);
        const gained = (foe && foe.hp > 0)
          ? (typeof heal === 'function' ? heal(foe, raw) : applyFallbackEntryHeal(state, foe, raw))
          : 0;
        log?.(`${fighter.name} 登场被对手遗产吸取 ${dealt} 点百分比体力（对手恢复 ${gained} 点）`);
        return true;
      },
    },
  },

  timings: {
    // S1: 战斗开始时召唤金祖之龍、玄源之㡣加入己方
    onBattleStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      return initQiaoDragons(self, ctx.state, ctx.side, ctx.log);
    },

    // S2 / S3: 每次登场按「存活+龙系」获护盾（上限 800）并缓存「阵亡+龙系」×10% 增伤
    onEntry(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const side = ctx.side ?? fighterSide(ctx.state, self);
      initQiaoDragons(self, ctx.state, side, ctx.log);
      const data = ctx.data ?? ctx.state?.data ?? null;
      const st = ensureTraitState(self);
      const shieldAmt = qiaoUnionEntryShield(self, ctx.state, side, data);
      st['qiao:entryShield'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: shieldAmt };
      const outPct = qiaoUnionDeadOrDragon(self, ctx.state, side, data) * 10;
      st['qiao:entryOutgoingPct'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: outPct };
      ctx.addShield?.(self, shieldAmt);
      return true;
    },

    // S3: 通用加算攻击增伤
    modifyOutgoing: {
      approx: true,
      fn(ctx) {
        if (!isPvpBattle(ctx)) return false;
        const self = getSelf(ctx);
        if (!self) return false;
        const side = ctx.side ?? fighterSide(ctx.state, self);
        const cached = self.traitState?.['qiao:entryOutgoingPct']?.n;
        const pct = cached != null
          ? cached
          : qiaoUnionDeadOrDragon(self, ctx.state, side, ctx.data ?? ctx.state?.data ?? null) * 10;
        if (pct > 0) {
          applyOutgoingAmp(ctx, pct, { extra: false });
          return true;
        }
        return false;
      },
    },

    // S7-2: 金祖之龍阵亡且未消逝时减少 20% 所受非真实攻击伤害
    modifyIncoming: {
      approx: true,
      fn(ctx) {
        if (!isPvpBattle(ctx) || ctx.channel === 'trueDamage') return false;
        const self = getSelf(ctx);
        if (!self) return false;
        const side = ctx.side ?? fighterSide(ctx.state, self);
        if (isJinzuDeadNotVanished(self, ctx.state, side)) {
          ctx.incomingMul *= 0.8;
          return true;
        }
        return false;
      },
    },

    // S7-2: 金祖之龍阵亡且未消逝时减少 20% 所受非真实固/粉/属伤
    modifyDamage: {
      approx: true,
      fn(ctx) {
        if (!isPvpBattle(ctx) || ctx.channel === 'trueDamage') return false;
        const self = getSelf(ctx);
        if (!self) return false;
        const side = ctx.side ?? fighterSide(ctx.state, self);
        if (isJinzuDeadNotVanished(self, ctx.state, side)) {
          ctx.incomingMul *= 0.8;
          return true;
        }
        return false;
      },
    },

    // S7-2: 金祖之龍存活时，受到高于登场可获护盾的致死伤害 → 牺牲自身保留 20% 体力
    surviveLethal(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const st = ensureTraitState(self);
      if (st['qiao:jinzu']?.a !== 1 || st['qiao:jinzu']?.v === 1) return false;
      const side = ctx.side ?? fighterSide(ctx.state, self);
      const entryShield = st['qiao:entryShield']?.n
        ?? qiaoUnionEntryShield(self, ctx.state, side, ctx.data ?? ctx.state?.data ?? null);
      if (entryShield > 0 && ctx.damageAmount != null && ctx.damageAmount <= entryShield) return false;
      st['qiao:jinzu'].a = 0;
      const ss = side >= 0 ? ensureSideStateObj(ctx.state, side) : null;
      if (ss) ss.jinzuAlive = false;
      const keep = Math.max(1, Math.floor(effectiveMaxHpOf(self) * 0.2));
      ctx.surviveKeep = Math.max(ctx.surviveKeep ?? 0, keep);
      ctx.log?.(`金祖之龍牺牲自身，保留 ${self.name} 20%（${keep} 点）体力并开启 20% 非真伤减免`);
      return true;
    },

    // S5 / S6: 未受异常回合，对手使用攻击技能时（命中前）即时附加自身最大体力 20% 粉伤并吸全技能 1 PP（归 0 挂延迟 1 回合封攻）
    beforeFoeSkill(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe || foe.hp <= 0) return false;
      if (!ctx.move || ![1, 2].includes(Number(ctx.move.Category))) return false;
      const roundNum = getRound(ctx);
      if (self._statusAttemptedThisRound) return false;
      if (self.traitState?.['qiao:pinkFired']?.b === roundNum) return false;

      const amt = Math.floor(effectiveMaxHpOf(self) * 0.2);
      const dealt = applyChanneledDamage(ctx, foe, amt, 'percent');
      ensureTraitState(self)['qiao:pinkFired'] = { k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0 };
      ctx.log?.(`${self.name} 未受异常被攻击，附加 ${dealt} 点百分比伤害`);
      drainAllFoePpAndBlock(ctx, { delayed: true });
      return true;
    },

    // S4 / S6: 受异常尝试回合，回合结束后回复 20% 最大体力并吸全技能 1 PP（归 0 挂下 1 回合封攻；与 S5 按回合互斥）
    unbeatenEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      qiao2028FlushPendingPink(ctx);
      const roundNum = getRound(ctx);
      if (self._statusAttemptedThisRound && self.traitState?.['qiao:pinkFired']?.b !== roundNum) {
        const g = healSafe(ctx, self, Math.floor(effectiveMaxHpOf(self) * 0.2));
        ctx.log?.(`${self.name} 当回合受异常尝试，回合结束后恢复 ${g} 点体力`);
        drainAllFoePpAndBlock(ctx, { delayed: false });
        return true;
      }
      return false;
    },
  },

  sideEffects: {
    // 840 (王·荒合归心 / 王·浩气镇世): 击败对手则对方下只精灵出战时己方在场精灵吸取其最大体力 1/{0} (boss 无效)
    840: {
      shape: 'f',
      label: '击败吸下只登场体力',
      after(c, a) {
        if (!isPvpBattle(c) || c.koEffectsBlocked || !c.state) return false;
        if (c.targetHpBefore > 0 && c.target.hp <= 0) {
          const foeSide = c.state.fighters?.indexOf(c.target) ?? (c.side != null ? 1 - c.side : -1);
          if (foeSide >= 0) {
            const frac = Math.max(1, Number(a[0]) || 2);
            ensureSideStateObj(c.state, foeSide).qiaoEntryDrainFrac = frac;
            c.log?.(`${c.self.name} 击败对手，对方下只精灵出战时将被吸取最大体力 1/${frac}`);
            return true;
          }
        }
        return false;
      },
    },

    // 883 (龙翼飞驰): 每次命中降低对手下只出战精灵最大体力 {0}%，上限 {1}% (boss 无效)
    883: {
      shape: 'pp',
      label: '削减下只最大体力',
      after(c, a) {
        if (!isPvpBattle(c) || !c.hit || !c.state) return false;
        const foeSide = c.state.fighters?.indexOf(c.target) ?? (c.side != null ? 1 - c.side : -1);
        if (foeSide >= 0) {
          const ss = ensureSideStateObj(c.state, foeSide);
          ss.nextMaxHpCutPct = Math.min(a[1], (ss.nextMaxHpCutPct ?? 0) + a[0]);
          c.log?.(`${c.self.name} 削减对方下只精灵最大体力 ${ss.nextMaxHpCutPct}%`);
          return true;
        }
        return false;
      },
    },

    // 1665 (真血神湮): 全属性 +{0}，自身背包内每阵亡 1 只精灵（不含衍生龙）{1}% 概率翻倍 (boss 有效)
    1665: {
      shape: 'dp',
      label: '阵亡概率翻倍全强',
      after(c, a, h) {
        const side = c.side ?? fighterSide(c.state, c.self);
        const dead = (side >= 0 && Array.isArray(c.state?.teams?.[side]))
          ? c.state.teams[side].filter((m) => m && m.hp <= 0 && !m.vanished).length
          : (c.self.teamDead ?? 0);
        const dbl = dead > 0 && roll(c, Math.min(100, dead * a[1]));
        return h.buffAll(c, dbl ? a[0] * 2 : a[0], c.self);
      },
    },

    // 1670 (王·浩气镇世): {0}% 令对手 {1}（对手为天敌 +{2}%），未触发补偿消除对手回合类效果 (boss 无效)
    1670: {
      shape: 'cDc',
      label: '天敌增率控或断回合',
      skillEffect(c, a) {
        if (!isPvpBattle(c) || !c.target || c.target.hp <= 0) return false;
        const bonus = c.foeCounters ? a[2] : 0;
        const sid = eng(a[1]);
        if (sid != null && rollStatusChance(c, Math.min(100, a[0] + bonus), { statusId: sid }) && putStatus(c, 'foe', sid, null)) {
          return true;
        }
        c.clearRound(c.target);
        return true;
      },
    },

    // 1672 (止戈龙吟): 出手时若自身未满体力则吸取对手 {0} 点固定体力 (boss 有效)
    1672: {
      shape: 'n',
      label: '未满体吸固伤',
      after(c, a, h) {
        if (!c.self || c.self.hp <= 0 || !c.target || c.target.hp <= 0) return false;
        if (c.self.hp < effectiveMaxHpOf(c.self)) {
          const { removed, gained } = h.skillDrain(c, c.target, a[0], 'fixed');
          h.logDrain(c, removed, gained);
          return true;
        }
        return false;
      },
    },

    // 1932 (真血神湮): {0} 回合内免疫并反弹除 {1}（狂暴）外所有受到的异常状态 (boss 无效)
    1932: {
      shape: 'tD',
      label: '免疫反弹指定外异常',
      after(c, a, h) {
        if (!isPvpBattle(c)) return false;
        const exemptId = eng(a[1]);
        h.grantTurn(c.self, 1932, a[0], { spec: { op: 'immuneReflectExcept', exemptId } });
        c.log?.(`${c.self.name} ${a[0]} 回合内免疫并反弹除特定异常外的所有异常状态`);
        return true;
      },
    },

    // 2222 (金鳞开天): 对手体力为满时造成伤害提升 {0}% (通用加算增伤, boss 无效)
    2222: {
      shape: 'p',
      label: '对手满体增伤',
      outgoing(c, a) {
        if (!isPvpBattle(c) || !c.target) return false;
        if (c.target.hp >= effectiveMaxHpOf(c.target)) {
          applyOutgoingAmp(c, a[0], { extra: false });
          return true;
        }
        return false;
      },
    },

    // 2358 (玄羽悼唁): 玄源之㡣阵亡且未消逝时不受 PP 限制、无视对手能力提升 (boss 无效)
    2358: {
      shape: '',
      label: '玄源阵亡无视强化',
      outgoing(c) {
        if (!isPvpBattle(c)) return false;
        const side = c.side ?? fighterSide(c.state, c.self);
        if (isXuanyuanDeadNotVanished(c.self, c.state, side)) {
          c.ignoreFoeUp = true;
          return true;
        }
        return false;
      },
    },

    // 2359 (金鳞开天): 金祖之龍阵亡且未消逝时不受 PP 限制、无视对手攻击免疫 (boss 无效)
    2359: {
      shape: '',
      label: '金祖阵亡无视攻击免疫',
      outgoing(c) {
        if (!isPvpBattle(c)) return false;
        const side = c.side ?? fighterSide(c.state, c.self);
        if (isJinzuDeadNotVanished(c.self, c.state, side)) {
          c.ignoreAttackImmune = true;
          return true;
        }
        return false;
      },
    },

    // 2360 (王·龙予狂宴): 技效时点消除双方强弱盾罩，消除任一成功附对手 {0}% 粉伤并免疫下次攻伤反弹等量真伤 (boss 无效)
    2360: {
      shape: 'p',
      label: '清双强弱盾罩附粉挡伤',
      skillEffect(c, a, h) {
        if (!isPvpBattle(c) || !c.self || !c.target) return false;
        let clearedAny = false;
        if (clearStageSign(c.self, 'up')) clearedAny = true;
        if (clearStageSign(c.self, 'down')) clearedAny = true;
        if (clearFoeStatUps(c, c.target).changed) clearedAny = true;
        if (clearStageSign(c.target, 'down')) clearedAny = true;
        if ((c.self.shield ?? 0) > 0) { breakShield(c.self, c.target, c); clearedAny = true; }
        if ((c.self.barrier ?? 0) > 0) { c.self.barrier = 0; clearedAny = true; }
        if ((c.target.shield ?? 0) > 0) { breakShield(c.target, c.self, c); clearedAny = true; }
        if ((c.target.barrier ?? 0) > 0) { c.target.barrier = 0; clearedAny = true; }
        if (clearedAny) {
          if (c.target.hp > 0) {
            const d = h.hurt(c, c.target, { percentMax: a[0], of: 'target' }, 'percent');
            c.log?.(`${c.self.name} 消除成功，对 ${c.target.name} 附加 ${d} 点百分比伤害`);
          }
          c.grantAttackDamageImmune(c.self, { hits: 1 });
          h.grantTurn(c.self, 2360, null, { hits: 1, spec: { op: 'reflectAttackExact' } });
        }
        return clearedAny;
      },
    },

    // 2361 (玄羽悼唁): 吸取对手能力提升状态，吸取成功使自身 {0}（狂暴；于 outgoing 执行使当回合吃翻倍，boss 无效）
    2361: {
      shape: 'D',
      label: '吸强成功自身狂暴',
      outgoing(c, a, h) {
        if (!isPvpBattle(c) || !c.self || !c.target) return false;
        const took = takeFoeUp({ ...c, h });
        if (Object.keys(took).length > 0) {
          const sid = eng(a[0]);
          if (sid != null) putStatus(c, 'self', sid, null);
          return true;
        }
        return false;
      },
    },

    // 2365 (王·龙予狂宴): 技能无效/未命中时，自身下 2 次使用攻击技能将对手系别变为龙系 (boss 无效)
    2365: {
      shape: '',
      label: '无效后下2次攻击变对手为龙系',
      voided(c, _a, h) {
        if (!isPvpBattle(c) || !c.self) return false;
        h.grantTurn(c.self, 2365, null, { spec: { op: 'nextAttackMakeDragon', left: 2 } });
        c.log?.(`${c.self.name} 技能无效，下 2 次攻击将令对手变为龙系`);
        return true;
      },
      miss(c, _a, h) {
        if (!isPvpBattle(c) || !c.self) return false;
        h.grantTurn(c.self, 2365, null, { spec: { op: 'nextAttackMakeDragon', left: 2 } });
        c.log?.(`${c.self.name} 技能未命中，下 2 次攻击将令对手变为龙系`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(qiaotelude4186);
