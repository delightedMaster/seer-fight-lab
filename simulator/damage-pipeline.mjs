// 统一攻击红伤结算管线（Issue #41 & 时点一览 §5.1）：
//   早期衰弱与通用特性坚硬（REDUCE_TRAIT）→ 受高伤检测（GUARD_DETECT）→ 强袭/精神与通用增伤（AMP）
//   → 额外增伤与新保底（AMP_EXTRA）→ 点数减伤（REDUCE_FLAT）→ 百分比减伤与魂印点数减伤（REDUCE_PCT）
//   → 保底（FLOOR）→ 锁伤（CAP）→ 挡伤/免伤/伤转体（BLOCK）→ 受击检测/反伤（DETECT）
//   → 最终修正与护盾（FINAL_CORRECT）。
//
// 被 beforeFoeSkill / 打盔等判定整段技能无效（skillNegated）或未命中时，调用方早退，本管线完全不执行，
// 任何次数型减伤（811 / 1202 / 1265 等）与次数免伤均不被消耗。
import {incomingWeaknessMultiplier, incomingExtraStatusAmpMultipliers, isFireTypeId, hasKuangbao} from './statuses.mjs';
import {characteristicHardnessMul, characteristicOffenseMul} from './equipment/characteristics.mjs';
import {auraOutgoingEntries, attackDamageFloor, convertAttackDamageActive, effectsHaveHook} from './effects/registry.mjs';
import {RULE_CHANNELS, queryRuleAny, queryRuleFirst, queryRuleMax, queryRuleSum, queryRuleFactors, runRuleHooks, applyRuleDamageCaps, hasBattleRule} from './kernel/rule-center.mjs';
import {canEmitTraitHook} from './traits/index.mjs';
import {hasCritImmuneReflectDirect, applyCritImmuneReflectDirect} from './effects/meta-batch12a.mjs';
import {liumengHasHope} from './traits/meta-ops-b12b.mjs';
import {weiyueTeamAtkAmpPct} from './traits/meta-ops-b14.mjs';
import {foeAtkTurnCap, consume2383NextAtkAmpPct} from './effects/meta-batch14.mjs';
import {addStage, STAT_KEYS} from './effects/ops.mjs';
import {
  collectIncomingDefenseSpecs,
  consumeIncomingDefenseCharges,
  applyDefenseFlat,
  applyDefensePct,
  applyDefenseCap,
  applyDefenseBlocks,
} from './effects/conditional-defense.mjs';
import {
  applyCapAndReflectSpec,
  applyPartialIgnoreReduce,
  consumeIncomingHalfHit,
  extraFlatIncomingFromSpec,
  incomingMulFromSpecs,
} from './effects/spec-op-handlers.mjs';

const EMPTY_ARR = Object.freeze([]);

export const DAMAGE_PHASES = Object.freeze([
  'REDUCE_TRAIT',
  'GUARD_DETECT',
  'AMP',
  'AMP_EXTRA',
  'REDUCE_FLAT',
  'REDUCE_PCT',
  'FLOOR',
  'CAP',
  'BLOCK',
  'DETECT',
  'FINAL_CORRECT',
]);

/** Semantic category per phase; 「使对手挡伤失效」仅打断 BLOCK 与 DETECT，不打断 AMP / MITIGATE。 */
export const DAMAGE_CATEGORIES = Object.freeze({
  REDUCE_TRAIT: 'MITIGATE',
  GUARD_DETECT: 'DETECT',
  AMP: 'AMP',
  AMP_EXTRA: 'AMP',
  REDUCE_FLAT: 'MITIGATE',
  REDUCE_PCT: 'MITIGATE',
  FLOOR: 'AMP',
  CAP: 'MITIGATE',
  BLOCK: 'BLOCK',
  DETECT: 'DETECT',
  FINAL_CORRECT: 'MITIGATE',
});

/** Phase attribution inventory for all damage-modifying sources. */
export const PIPELINE_SOURCE_PHASES = Object.freeze({
  statusWeakness: 'REDUCE_TRAIT',        // 11 衰弱（时点一览 §5.1 第 4 步，早于坚硬与犀牛判红伤）
  traitHardness: 'REDUCE_TRAIT',         // 通用特性·坚硬（时点一览 §5.1 第 5 步，早于犀牛判红伤与增伤）
  soulModifyIncomingThreshold: 'GUARD_DETECT',
  traitOffense: 'AMP',                   // 通用特性·强袭/精神（时点一览 §5.1 第 9 步，紧接通用增伤前）
  skillGenericOutgoing: 'AMP',           // 488, 567, 999, 1021, 1086, 1152, 1198, 1357, 1360, 1439, 1472, 2003, 2183
  turnGenericAmpAura: 'AMP',             // 53, 42, 776, 827, 920, 1010, 1044 (变威力无效)
  soulAndSuitOutgoing: 'AMP',            // 魂印 / 皇御战甲 modifyOutgoing (变威力无效)
  turnExtraAmpAura: 'AMP_EXTRA',         // 693, 913, 1111, 1124 (变威力仍有效)
  skillExtraOutgoing: 'AMP_EXTRA',       // 769, 842, 986, 1048, 1103
  skillIncomingChanceMul: 'AMP_EXTRA',   // 88 概率 N 倍伤害
  statusVulnerability: 'AMP_EXTRA',      // 23 致命诅咒 (变威力仍有效)
  skillFlatIncoming: 'REDUCE_FLAT',      // 408, 463, 624, 665, 969, 1153, 1171, 811, 1202
  soulFlatIncoming: 'REDUCE_FLAT',       // 魂印 flatIncoming
  skillPctIncomingAdd: 'REDUCE_PCT',     // 加算槽求和限 ±100: 127, 491, 599, 1265, 1548, 1584
  halvingTurnAura: 'REDUCE_PCT',         // 乘算槽连乘: 44, 50, 41, 54
  soulPctIncomingMul: 'REDUCE_PCT',      // 乘算槽连乘: 魂印 mulIncoming / mulIncomingPerMissing
  skillDamageFloor: 'FLOOR',             // 447 (减伤之后、锁伤与挡伤之前)
  skillDamageCap: 'CAP',                 // 125, 766 (可被 697「无视伤害限制」穿透)
  attackImmunityGuards: 'BLOCK',         // 攻击免疫 / 46 抵挡 N 次 / 攻击伤害免疫 / 暴击免疫归零
  skillThresholdBlocks: 'BLOCK',         // 1034, 576, 874, 741, 525
  turnReflectAndHitDetect: 'DETECT',     // 21 反伤 / 暴击免疫反弹
  pointGuardAndShield: 'FINAL_CORRECT',  // 49 点数抵挡 / 资源护盾 (1568/2079 无视资源护盾)
});

/** Multiplier from turn-based halving guards: 44 (special), 50 (physical), 41 (fire). */
export function halvingMultiplier(target, moveCategory, moveType, types, log = null) {
  const fx = target?.effects;
  if (!fx || fx.length === 0) return 1;
  let mul = 1;
  let has44 = false, has50 = false, has41 = false;
  for (let i = 0; i < fx.length; i++) {
    const e = fx[i];
    if (!(e.turns > 0)) continue;
    if (e.id === 44) has44 = true;
    else if (e.id === 50) has50 = true;
    else if (e.id === 41) has41 = true;
  }
  if (moveCategory === 2 && has44) {
    mul *= 0.5;
    log?.(`${target.name} 的特攻减半生效`);
  }
  if (moveCategory === 1 && has50) {
    mul *= 0.5;
    log?.(`${target.name} 的物攻减半生效`);
  }
  if (has41 && isFireTypeId(moveType, types)) {
    mul *= 0.5;
    log?.(`${target.name} 的火系伤害减半生效`);
  }
  return mul;
}

/** Phase 2 (AMP): additive generic percentage boosts (skipped turn-auras & traits/suits under 变威力). */
export function computeAmpPhase(baseAmount, {
  ampAddPct = 0,
  variablePower = false,
  auraEntries = [],
  traitOutgoingMul = 1,
  rawOutgoingMul = 1,
} = {}) {
  let totalAddPct = ampAddPct;
  if (!variablePower) {
    for (const entry of auraEntries) {
      if (!entry.extra && !entry.actsOn) totalAddPct += (entry.factor - 1) * 100;
    }
    if (traitOutgoingMul !== 1) totalAddPct += (traitOutgoingMul - 1) * 100;
  }
  if (rawOutgoingMul !== 1) totalAddPct += (rawOutgoingMul - 1) * 100;
  // Normalize IEEE-754 drift (e.g. (1.4 - 1) * 100 === 39.99999999999999 -> 40) before scaling.
  const cleanPct = Math.round(totalAddPct * 1e9) / 1e9;
  const amount = cleanPct === 0 ? baseAmount : Math.max(0, Math.floor(baseAmount * Math.max(0, 100 + cleanPct) / 100));
  return {amount, totalAddPct: cleanPct};
}

/** Phase 3 (AMP_EXTRA): multiplicative extra boosts (693/769/842/986/1048/1103, 88, statuses 11/23). */
export function computeAmpExtraPhase(amount, {
  ampExtraMuls = [],
  auraEntries = [],
  statusMuls = [],
  incomingHookMul = 1,
} = {}) {
  let mul = incomingHookMul;
  for (const factor of ampExtraMuls) mul *= factor;
  for (const entry of auraEntries) {
    if (entry.extra && !entry.actsOn) mul *= entry.factor;
  }
  for (const factor of statusMuls) mul *= factor;
  if (mul === 1) return amount;
  return Math.max(0, Math.floor(amount * mul));
}

/** Product of opponent-acting mitigation turn auras (e.g. effect 54) in REDUCE_PCT's multiplicative slot. */
export function foeReductionAuraMul(auraEntries) {
  let mul = 1;
  for (const entry of auraEntries) {
    if (entry.actsOn === 'foe') mul *= entry.factor;
  }
  return mul;
}

/**
 * Execute the 11-phase attack red-damage pipeline against `target`.
 * Returns `{amount, preShieldAmount, blocked, canReflect, critReflected, phases}` before HP loss.
 */
export function resolveObservedZeroDamageBlock(
  target,
  attacker,
  { state, crit = false, allowCritGuard = true, ignoreAttackImmune = false, log = () => {}, random = () => 0.5, clearRound = null, ctx = null } = {},
) {
  const blocked = queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
    target,
    attacker,
    amount: 1,
    state,
    crit: Boolean(crit),
    canReflect: false,
    log,
    ctx,
  });
  let critGuard = null;
  if (!blocked && allowCritGuard && crit && (state?.boss ?? 0) === 0) {
    critGuard = queryRuleFirst(RULE_CHANNELS.INTERCEPT_CRIT_GUARD, {
      target,
      attacker,
      incoming: 1,
      state,
      critSuppressed: false,
      ignoreAttackImmune: Boolean(ignoreAttackImmune),
      log,
      random,
      clearRound: clearRound ?? ctx?.clearRound ?? null,
    });
  }
  return { blocked: Boolean(blocked || critGuard), critGuard };
}

export function runAttackDamagePipeline({
  baseAmount,
  self,
  target,
  move,
  effects,
  data,
  state,
  turn,
  side,
  order,
  firstSide,
  foeTurnIndex,
  foeMovedFirst,
  random,
  log,
  strike,
  effectContext,
  emit,
  applySkillHook,
  applyBlockGuards,
  applyShieldGuards,
  applyPink,
  damage,
  clearRound = null,
}) {
  const traces = {};
  if (!(baseAmount > 0) && !(strike.counterRewriteAmount > 0) && !(strike.preReduceFloor > 0)) {
    return {amount: 0, rawDamage: 0, preShieldAmount: 0, shieldAbsorbed: 0, blocked: false, blockedAmount: 0, convertedToHeal: 0, canReflect: false, critReflected: 0, capPinkReflected: 0, phases: traces};
  }

  let amount = baseAmount;

  // 1. REDUCE_TRAIT (时点一览 §5.1 第 4-5 步：衰弱增伤 → 通用特性·坚硬；早于犀牛判红伤与增伤区；灵巢 2108 变威力穿坚硬)
  const weakMul = incomingWeaknessMultiplier(target, move.Category);
  if (weakMul !== 1) amount = Math.max(0, Math.floor(amount * weakMul));
  const hardMul = (strike.traitHardMul ?? 1) * (strike._ignoreJianying ? 1 : characteristicHardnessMul(target));
  if (hardMul !== 1) amount = Math.max(0, Math.floor(amount * hardMul));
  traces.REDUCE_TRAIT = amount;

  // 2. GUARD_DETECT (时点一览 §5.1 第 8 步：犀牛类受高伤检测，读取衰弱/坚硬后、通用/额外增伤前红伤)
  let traitMul = 1;
  let traitAddReducePct = 0;
  let traitFlat = 0;
  let traitCap = null;
  let keerde60Track = false;
  const firstMover = firstSide ?? order[0];
  const defTurnIndex = foeTurnIndex !== undefined ? foeTurnIndex : (firstMover === 1 - side ? 0 : 1);
  const defMovedFirst = foeMovedFirst !== undefined ? foeMovedFirst : (firstMover === 1 - side);
  if (canEmitTraitHook(target.traits, 'modifyIncoming')) {
    const guardCtx = effectContext(state, log, damage, target, self, {
      turnIndex: defTurnIndex,
      move,
      side: 1 - side,
      movedFirst: defMovedFirst,
      hasFirstPriority: firstMover === 1 - side,
      crit: Boolean(strike.critHit),
      ignoreAttackImmune: Boolean(strike.ignoreAttackImmune),
      damageSuppress: Boolean(strike.damageSuppress),
    });
    guardCtx.incoming = amount;
    emit('modifyIncoming', guardCtx, target.traits);
    traitMul = guardCtx.incomingMul;
    traitAddReducePct = guardCtx.reduceAddPct ?? 0;
    traitFlat = guardCtx.incomingFlat ?? 0;
    traitCap = guardCtx.damageCap ?? null;
    keerde60Track = Boolean(guardCtx.keerde60Track);
  }
  traces.GUARD_DETECT = amount;

  // 3. AMP (时点一览 §5.1 第 9 步：精神/强袭特性独立乘算舍算 → 通用增伤加算求和；星赐 id 29 附加 +30% 通用增伤；1558 暴击增伤光环)
  const offCharMul = characteristicOffenseMul(self, move.Category);
  if (offCharMul !== 1) amount = Math.max(0, Math.floor(amount * offCharMul));
  const auraEntries = auraOutgoingEntries(self, move, target);
  let xingciAddPct = 0;
  const selfStatuses = self.statuses;
  if (selfStatuses && selfStatuses.length > 0) {
    for (let i = 0; i < selfStatuses.length; i++) {
      if (selfStatuses[i].id === 29) { xingciAddPct = 30; break; }
    }
  }
  let critAmpAddPct = strike.critHit ? (strike.critAmpAddPct ?? 0) : 0;
  const selfEffects = self.effects;
  if (strike.critHit && selfEffects && selfEffects.length > 0) {
    for (let i = 0; i < selfEffects.length; i++) {
      const fx = selfEffects[i];
      if (!fx.delay && (fx.turns == null || fx.turns > 0) && fx.spec?.op === 'critAmpAdd' && fx.spec.pct > 0) {
        critAmpAddPct += fx.spec.pct;
      }
    }
  }
  amount = computeAmpPhase(amount, {
    ampAddPct: (strike.ampAddPct ?? 0) + xingciAddPct + critAmpAddPct + weiyueTeamAtkAmpPct(state, side) + consume2383NextAtkAmpPct(self),
    variablePower: Boolean(strike.variablePower),
    auraEntries,
    traitOutgoingMul: strike.traitOutgoingMul ?? 1,
    rawOutgoingMul: strike.rawOutgoingMul ?? 1,
  }).amount;
  if (strike.doubleOnFailedStatus) amount *= 2;
  traces.AMP = amount;

  // 4. AMP_EXTRA (额外增伤：乘算连乘，含 693 / 88 / 致命诅咒 id 23 / 武诛高半血 +50%，对变威力保持有效)
  let incomingHookMul = 1;
  if (effects && effects.length > 0 && effectsHaveHook(effects, 'incoming')) {
    const incomingCtx = effectContext(state, log, damage, self, target, {turnIndex: turn, move, side});
    incomingCtx.incoming = amount;
    applySkillHook('incoming', effects, incomingCtx);
    incomingHookMul = incomingCtx.incomingMul;
  }
  const statusMuls = incomingExtraStatusAmpMultipliers(target, move.Category);
  let extraMuls = strike.ampExtraMuls && strike.ampExtraMuls.length > 0 ? strike.ampExtraMuls.slice() : null;
  // 武诛：自身体力高于 1/2 时受到的攻击伤害额外提升 50%（非通用乘算）
  const targetEffects = target.effects;
  let targetHasWuzhu = false;
  if (targetEffects && targetEffects.length > 0 && target.hp * 2 > target.maxHp) {
    for (let i = 0; i < targetEffects.length; i++) {
      const e = targetEffects[i];
      if (!e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'wuzhu') { targetHasWuzhu = true; break; }
    }
  }
  if (targetHasWuzhu) { if (!extraMuls) extraMuls = []; extraMuls.push(1.5); }
  // 狂暴 (id 36)：造成的攻击伤害翻倍
  if (hasKuangbao(self)) { if (!extraMuls) extraMuls = []; extraMuls.push(2); }
  // 统一额外增伤倍率通道（如 3711 琼华之庇、4808 不语子猫 817、4717 宇宙胎动 2254）
  const ruleExtraFactors = queryRuleFactors(RULE_CHANNELS.AMP_EXTRA_MULTIPLIER, { attacker: self, defender: target, move, state });
  if (ruleExtraFactors.length > 0) {
    if (!extraMuls) extraMuls = [];
    for (let i = 0; i < ruleExtraFactors.length; i++) extraMuls.push(ruleExtraFactors[i]);
  }
  amount = computeAmpExtraPhase(amount, {
    ampExtraMuls: extraMuls || EMPTY_ARR,
    auraEntries,
    statusMuls,
    incomingHookMul,
  });
  // 2350 (虐饕伏苍斩) 减伤前保底：不吃增伤，但吃减伤/锁伤/挡伤
  if ((strike.preReduceFloor ?? 0) > 0 && amount > 0) {
    amount = Math.max(amount, strike.preReduceFloor);
  }
  traces.AMP_EXTRA = amount;

  // 5. REDUCE_FLAT (点数减伤，先于百分比减伤)
  const specs = collectIncomingDefenseSpecs(target, 'attack', move);
  const ignoreReducePct = Math.max(0, Math.min(100, strike.ignoreReduce ?? 0));
  const pierceReducePct = queryRuleMax(RULE_CHANNELS.PIERCE_DAMAGE_REDUCTION, { state, side, attacker: self, defender: target, move });
  const bypassReduce = ignoreReducePct >= 100 || pierceReducePct >= 100;
  // 火土之烈岩 (effectDes 553)：己方精灵攻击无视对手伤害减少类效果至 50%
  const huotuPierce50 = !bypassReduce && (state?.boss ?? 0) === 0 && pierceReducePct >= 50;
  const preMitigate = amount;
  const specFlat = extraFlatIncomingFromSpec(target);
  if (!bypassReduce) {
    if (huotuPierce50) {
      const afterFullFlat = applyDefenseFlat(specs, amount, specFlat);
      const flatCut = amount - afterFullFlat;
      amount = Math.max(0, amount - Math.floor(flatCut * 0.5));
    } else {
      amount = applyDefenseFlat(specs, amount, specFlat);
    }
  }
  // 4258 孤虹流星 1717：对手使用属性技能后下 2 回合造成的攻击伤害减少 300 点（OUTGOING_FLAT_REDUCE 通道）
  const atkFlatRed = queryRuleSum(RULE_CHANNELS.OUTGOING_FLAT_REDUCE, { attacker: self, state, amount, log });
  if (atkFlatRed > 0 && amount > 0) amount = Math.max(0, amount - atkFlatRed);
  traces.REDUCE_FLAT = amount;

  // 6. REDUCE_PCT (百分比减伤：加算槽限制 ±100，乘算槽 44/50/41/54/额外减伤魂印/威怯/武诛低半血连乘)
  const halveMul = amount > 0 ? halvingMultiplier(target, move.Category, move.Type, data?.types, log) : 1;
  const foeAuraMul = foeReductionAuraMul(auraEntries);
  // 攻击方自身的减伤惩罚（不属于对手的伤害减少效果），单独记录以便 foeReduceCapPct 与部分无视减伤只限制对手的减伤
  let selfPenaltyMul = 1;
  if (selfEffects && selfEffects.length > 0) {
    let hasWeiqie = false, hasWuzhu = false;
    for (let i = 0; i < selfEffects.length; i++) {
      const e = selfEffects[i];
      if (!e.delay && (e.turns == null || e.turns > 0)) {
        const op = e.spec?.op;
        if (op === 'weiqie') hasWeiqie = true;
        else if (op === 'wuzhu') hasWuzhu = true;
      }
    }
    // 威怯：自身造成的非真实伤害额外减少 60%（乘算）
    if (hasWeiqie) selfPenaltyMul *= 0.4;
    // 武诛：自身体力低于 1/2 时造成的攻击伤害额外减少 50%（乘算）
    if (hasWuzhu && self.hp * 2 < self.maxHp) selfPenaltyMul *= 0.5;
  }
  // 攻击方自身非真伤惩罚倍率通道（如 4125 宙变之殢）
  const selfPenFactors = queryRuleFactors(RULE_CHANNELS.SELF_ATTACK_PENALTY_MUL, { attacker: self, defender: target, move, state });
  for (const f of selfPenFactors) selfPenaltyMul *= f;
  let foeExtraMul = 1;
  // 天启星魂星盘转动当回合/下回合 99% 额外减伤（可被无视减伤 100% 穿透）
  const dialGuard = target.traitState?.['star:dialGuard'];
  if (dialGuard?.a === 1 && dialGuard.l > 0 && !bypassReduce) {
    foeExtraMul *= 0.01;
  }
  if (!bypassReduce) {
    const ruleInExtra = queryRuleFactors(RULE_CHANNELS.INCOMING_ATTACK_EXTRA_MUL, { target, attacker: self, move, state, amount, log });
    for (const f of ruleInExtra) foeExtraMul *= f;
  }
  // 4644 协议II·限 2150/2153（1次受攻伤-50%）与 4717 瞬影绝冥 2034（回合受攻伤减免）
  if (amount > 0) foeExtraMul *= consumeIncomingHalfHit(target, log, null, bypassReduce);
  if (!bypassReduce) {
    const b11bInMul = incomingMulFromSpecs(target);
    if (b11bInMul !== 1) foeExtraMul *= b11bInMul;
    // 4761 琉梦 团队永久「希望」：受攻击伤害额外减少 25%
    if (state && liumengHasHope(state, 1 - side)) foeExtraMul *= 0.75;
  }
  const reducePctSpecs = specs.length === 0
    ? specs
    : (bypassReduce
      ? specs.filter(e => (e.spec.pct ?? 0) < 0)
      : (huotuPierce50
        ? specs.map(e => (e.spec?.pct > 0 ? {...e, spec: {...e.spec, pct: e.spec.pct * 0.5}} : e))
        : specs));
  const softenMul = m => (huotuPierce50 && m < 1 ? 1 - (1 - m) * 0.5 : m);
  const effTraitMul = bypassReduce && traitMul < 1 ? 1 : softenMul(traitMul);
  const effHalveMul = bypassReduce && halveMul < 1 ? 1 : softenMul(halveMul);
  const effFoeAuraMul = bypassReduce && foeAuraMul < 1 ? 1 : softenMul(foeAuraMul);
  const ruleAddReducePct = queryRuleSum(RULE_CHANNELS.INCOMING_ADD_REDUCE_PCT, { target, attacker: self, move, state });
  // 乌拉诺斯 神王血盾：登场首回合受到的攻击伤害随机减少 25%-50%（通用减伤加算槽，与晨曦/皇御等加算）
  let uranusShieldCutPct = 0;
  if ((target.traitState?.['uranus:bloodShield']?.n ?? 0) > 0 && (target.turnsOnField ?? 1) <= 1 && !bypassReduce) {
    uranusShieldCutPct = 25 + Math.floor(random() * 26);
    log(`${target.name} 的「神王血盾」使本次攻击伤害减少 ${uranusShieldCutPct}%`);
  }
  const totalTraitAddReducePct = traitAddReducePct + ruleAddReducePct + uranusShieldCutPct;
  const effTraitAddPct = bypassReduce && totalTraitAddReducePct > 0
    ? 0
    : (huotuPierce50 && totalTraitAddReducePct > 0 ? totalTraitAddReducePct * 0.5 : totalTraitAddReducePct);
  if (ignoreReducePct > 0 && ignoreReducePct < 100) {
    const afterFoeReduce = applyDefensePct(reducePctSpecs, amount, effTraitMul * effHalveMul * effFoeAuraMul * foeExtraMul, effTraitAddPct);
    const restored = applyPartialIgnoreReduce(preMitigate, afterFoeReduce, ignoreReducePct);
    amount = selfPenaltyMul === 1 ? restored : Math.max(0, Math.floor(restored * selfPenaltyMul));
  } else {
    amount = applyDefensePct(reducePctSpecs, amount, effTraitMul * effHalveMul * effFoeAuraMul * foeExtraMul * selfPenaltyMul, effTraitAddPct);
  }
  // 魂印无条件点数减伤（时点一览 §5.1 第 16 步）：位于百分比减伤之后、通用锁伤之前
  if (!bypassReduce && traitFlat > 0 && amount > 0) {
    const effFlat = huotuPierce50
      ? Math.floor(traitFlat * 0.5)
      : (ignoreReducePct > 0 && ignoreReducePct < 100 ? Math.floor(traitFlat * (100 - ignoreReducePct) / 100) : traitFlat);
    amount = Math.max(0, amount - effFlat);
  }
  // 万霆神律·雷伊 2146：对手的伤害减少效果（点数 + 百分比）合计比例不超过 foeReduceCapPct
  if (strike.foeReduceCapPct != null && preMitigate > 0) {
    const capFloor = Math.floor(preMitigate * selfPenaltyMul * (100 - strike.foeReduceCapPct) / 100);
    if (amount < capFloor) amount = capFloor;
  }
  // 3886 冰魄·柯尔德（1971）：记录此 60% 减伤减少的伤害值（<200 双方战阶末真伤；>200 且有寂杀之魄则对手冻伤 3 回合；===200 无事）
  if (keerde60Track && !bypassReduce && preMitigate > 0) {
    const keerdeEffMul = huotuPierce50 ? 0.7 : 0.4;
    const withoutKeerdeMul = effTraitMul / keerdeEffMul;
    const withoutKeerdeAmt = ignoreReducePct > 0 && ignoreReducePct < 100
      ? (() => {
          const afterFoe = applyDefensePct(reducePctSpecs, preMitigate, withoutKeerdeMul * effHalveMul * effFoeAuraMul * foeExtraMul, effTraitAddPct);
          const restored = applyPartialIgnoreReduce(preMitigate, afterFoe, ignoreReducePct);
          return selfPenaltyMul === 1 ? restored : Math.max(0, Math.floor(restored * selfPenaltyMul));
        })()
      : applyDefensePct(reducePctSpecs, preMitigate, withoutKeerdeMul * effHalveMul * effFoeAuraMul * foeExtraMul * selfPenaltyMul, effTraitAddPct);
    const reducedByKeerde = Math.max(0, withoutKeerdeAmt - amount);
    runRuleHooks(RULE_CHANNELS.ON_SKILL_DAMAGE_REDUCED, { defender: target, attacker: self, reducedAmount: reducedByKeerde, state, log, random });
  }
  traces.REDUCE_PCT = amount;

  // 7. FLOOR (保底伤害 447 / 871 / 魔王咒怨 3%/层：在减伤之后、锁伤与挡伤之前)
  const floorN = Math.max(attackDamageFloor(effects, self), strike.damageFloor ?? 0);
  if (floorN > 0 && amount > 0) amount = Math.max(amount, floorN);
  traces.FLOOR = amount;

  // 8. CAP (锁伤 125/766、1834 capAndReflectPink 与魂印 damageCap：697 / 魂印「无视伤害限制」/ 鬼祰·魉可穿透)
  const effectiveIgnoreCap = Boolean(strike.ignoreDamageCap)
    || queryRuleAny(RULE_CHANNELS.PIERCE_DAMAGE_CAP, { attacker: self, target, state });
  const capSpecsPresent = specs.some(e => e.spec.cap != null) || traitCap != null
    || (target.effects || []).some(e => !e.delay && (e.hits == null || e.hits > 0) && e.spec?.op === 'capAndReflectPink');
  const preCap = amount;
  amount = applyDefenseCap(specs, amount, effectiveIgnoreCap);
  if (!effectiveIgnoreCap && traitCap != null && amount > traitCap) {
    amount = traitCap;
    log(`${target.name} 的特性将受到的伤害限制为 ${traitCap} 点`);
  }
  const capReflect = applyCapAndReflectSpec(target, amount, {ignoreDamageCap: effectiveIgnoreCap, log});
  amount = capReflect.amount;
  // 统一技能锁伤通道（SKILL_DAMAGE_CAP）：涵盖茉蕊儿/萨特/冰魄柯尔德/腐坏克劳里菲等响应攻击或属性伤害的锁伤
  const ruleCapRes = applyRuleDamageCaps(RULE_CHANNELS.SKILL_DAMAGE_CAP, {
    attacker: self,
    defender: target,
    move,
    channel: 'attack',
    effectiveness: strike.factor ?? 1,
    ignoreDamageCap: effectiveIgnoreCap,
    state,
    data,
    healFn: (who, amt) => {
      const before = who.hp;
      who.hp = Math.min(who.maxHp, who.hp + Math.max(0, Math.floor(amt)));
      return who.hp - before;
    },
    log,
  }, amount);
  amount = ruleCapRes.amount;
  // 4444 冥灾鬼烙 800：对手使用属性技能后下 2 回合造成伤害上限 250（OUTGOING_DAMAGE_CAP 通道）
  const atkCap800 = queryRuleFirst(RULE_CHANNELS.OUTGOING_DAMAGE_CAP, { attacker: self, state, amount, log });
  if (!effectiveIgnoreCap && atkCap800 != null && amount > atkCap800) {
    amount = atkCap800;
    log(`${self.name} 受伤害上限限制，本次伤害不超过 ${atkCap800} 点`);
  }
  // 4648 星光·闪击 1897：回合型攻击伤害上限（可被无视伤害限制穿透）
  const turnCap1897 = foeAtkTurnCap(self);
  if (!effectiveIgnoreCap && turnCap1897 != null && amount > turnCap1897) {
    amount = turnCap1897;
    log(`${self.name} 受「星光·闪击」限伤，本次攻击伤害不超过 ${turnCap1897} 点`);
  }
  const uncappedIfBypassed = traitCap != null ? Math.min(applyDefenseCap(specs, preCap, false), traitCap) : applyDefenseCap(specs, preCap, false);
  if (effectiveIgnoreCap && (capSpecsPresent || ruleCapRes.anyCapPresent) && (preCap !== uncappedIfBypassed || ruleCapRes.anyCapPresent)) {
    log(`${self.name} 无视了伤害上限限制`);
  }
  strike.damageCapped = amount < preCap;
  traces.CAP = amount;

  // Consume REDUCE_FLAT / REDUCE_PCT charges for hits reaching mitigation.
  if (specs.length) consumeIncomingDefenseCharges(target, specs);

  // 8b. COUNTER_REWRITE (时点一览 §5.1 第 19 步：克制/星光·克制重写红伤，穿增减伤、锁伤与无法造成伤害，保留挡伤与护盾)
  if ((strike.counterRewriteAmount ?? 0) > 0) {
    amount = strike.counterRewriteAmount;
    traces.COUNTER_REWRITE = amount;
  }

  // 9. BLOCK (挡伤 / 免伤 / 伤转体：可被 damageSuppress「使对手挡伤失效」跳过；MITIGATE/FLOOR/CAP 不受影响；蚀砚之泪>=4不可免疫；早于护盾结算)
  let blocked = false;
  let blockedAmount = 0;
  let convertedToHeal = 0;
  const suppressed = Boolean(strike.damageSuppress);
  const blockDisabled = suppressed || queryRuleAny(RULE_CHANNELS.BLOCKS_IMMUNE_GAIN, { fighter: target });
  if (!blockDisabled) {
    const preBlock = amount;
    if (strike.critHit && hasCritImmuneReflectDirect(target) && amount > 0) {
      applyCritImmuneReflectDirect(target, self, amount, state, log);
      amount = 0;
      blocked = true;
    } else if (strike.foeCritImmune) {
      amount = 0;
      blocked = true;
      log(`${target.name} 免疫了致命一击造成的伤害`);
    } else if (amount > 0) {
      const afterGuard = applyBlockGuards(target, amount, log, {ignoreAttackImmune: strike.ignoreAttackImmune, critHit: Boolean(strike.critHit), attacker: self});
      if (afterGuard === 0) {
        amount = 0;
        blocked = true;
      } else {
        if (strike.critHit && (state?.boss ?? 0) === 0) {
          const critGuard = queryRuleFirst(RULE_CHANNELS.INTERCEPT_CRIT_GUARD, {
            target, attacker: self, incoming: afterGuard, state,
            critSuppressed: suppressed,
            ignoreAttackImmune: Boolean(strike.ignoreAttackImmune),
            log, random, clearRound,
          });
          if (critGuard) {
            amount = 0;
            blocked = true;
          }
        }
        if (amount > 0) {
          const afterSpecBlock = applyDefenseBlocks(specs, afterGuard, {random, suppressBlock: false});
          if (afterSpecBlock !== afterGuard) {
            amount = afterSpecBlock;
            if (amount === 0) blocked = true;
          }
        }
      }
      // 统一常驻攻击免疫通道（可被穿盔/无视攻击免疫穿透，如 4717 原始黑洞·尤纳斯 1919）
      if (amount > 0 && !strike.ignoreAttackImmune && queryRuleAny(RULE_CHANNELS.IMMUNE_ATTACK_DAMAGE, { target, attacker: self, move, state, log })) {
        amount = 0;
        blocked = true;
      }
      if (amount > 0 && !strike.ignoreAttackImmune) {
        const fx2006 = (target.effects || []).find(e => !e.delay && e.id === 2006 && e.spec?.op === 'attackImmune' && (e.hits == null || e.hits > 0));
        if (fx2006) {
          fx2006.hits -= 1;
          if (fx2006.hits <= 0) target.effects = target.effects.filter(e => e !== fx2006);
          amount = 0;
          blocked = true;
          log(`${target.name} 吸盔抵挡了 ${self.name} 的攻击`);
          const upAmt = fx2006.spec.onSuccessFoeAllUp ?? 1;
          if (upAmt > 0 && self.hp > 0) {
            for (const k of STAT_KEYS) addStage(self, k, upAmt);
            log(`${self.name} 全属性 +${upAmt}`);
          }
        }
      }
      if (amount > 0 && hasBattleRule(state, RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK)) {
        let lazyBlockCtx = null;
        if (queryRuleAny(RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK, {
          target, attacker: self, move, amount, channel: 'attack', state, crit: Boolean(strike.critHit),
          ignoreAttackImmune: Boolean(strike.ignoreAttackImmune),
          canReflect: !suppressed, log,
          get ctx() {
            if (!lazyBlockCtx) {
              lazyBlockCtx = effectContext(state, log, damage, target, self, {
                turnIndex: defTurnIndex,
                move,
                side: 1 - side,
                movedFirst: defMovedFirst,
                hasFirstPriority: firstMover === 1 - side,
              });
            }
            return lazyBlockCtx;
          },
        })) {
          amount = 0;
          blocked = true;
        }
      }
      // 规范挡伤时点·伤转体（时点一览 §5.1 第 20 步）：早于护盾结算，不被无视攻击免疫穿透，可被水王四泪/挡伤失效穿透
      if (amount > 0 && convertAttackDamageActive(target)) {
        convertedToHeal = amount;
        amount = 0;
        blocked = true;
      }
    }
    if (!convertedToHeal && amount === 0 && preBlock > 0) blockedAmount = preBlock;
  }
  if (specs.length && (amount === 0 || amount < preMitigate)) {
    log(amount === 0
      ? `${target.name} 免疫了本次攻击伤害`
      : `${target.name} 受到的伤害减免为 ${amount}（原 ${preMitigate}）`);
  }
  traces.BLOCK = amount;

  // 10. DETECT (受击检测 / 反伤权限判定与暴击免疫反弹；可被 damageSuppress 打断)
  let critReflected = 0;
  const canReflect = !suppressed;
  if (canReflect && strike.foeCritImmune?.reflect === true && (strike.critReflectAmount ?? 0) > 0) {
    critReflected = damage(self, strike.critReflectAmount);
    if (critReflected > 0) log(`${self.name} 受到反弹的致命一击伤害 ${critReflected} 点`);
  }
  let capPinkReflected = 0;
  if (canReflect && !blocked && capReflect.reflectPink > 0 && self.hp > 0) {
    const pinkAmt = applyPink ? applyPink(self, capReflect.reflectPink) : capReflect.reflectPink;
    if (pinkAmt > 0) {
      capPinkReflected = damage(self, pinkAmt, {channel: 'percent', source: target, reflected: true});
      if (capPinkReflected > 0) log(`${target.name} 反弹超出上限部分，对 ${self.name} 造成 ${capPinkReflected} 点百分比伤害`);
    }
  }
  traces.DETECT = amount;

  // 11. FINAL_CORRECT (最终修正与 49 / 资源护盾吸收；不被 damageSuppress 打断)
  if (typeof strike.finalCorrect === 'function') {
    amount = Math.max(0, Math.floor(strike.finalCorrect(amount)));
  }
  const preShieldAmount = amount;
  if (strike.ignoreShield && strike._ignoreShield2383 && (target.shield ?? 0) > 0 && preShieldAmount > 0) {
    const ign = strike._ignoreShield2383;
    const ignoredShield = Math.min(preShieldAmount, target.shield ?? 0);
    const stacks = Math.floor(ignoredShield / ign.step);
    if (stacks > 0) {
      self.traitState ??= {};
      self.traitState.mhwt2383NextAmpPct = (self.traitState.mhwt2383NextAmpPct ?? 0) + stacks * ign.pct;
      log(`${self.name}「合奏·常昼大诰」无视 ${ignoredShield} 点护盾，下 1 次攻击伤害提升 ${stacks * ign.pct}%`);
    }
  }
  amount = applyShieldGuards(target, amount, log, {ignoreShield: strike.ignoreShield});
  traces.FINAL_CORRECT = amount;

  const shieldAbsorbed = Math.max(0, preShieldAmount - amount);
  return {amount, rawDamage: baseAmount, preShieldAmount, shieldAbsorbed, blocked, blockedAmount, convertedToHeal, canReflect, critReflected, capPinkReflected, phases: traces};
}
