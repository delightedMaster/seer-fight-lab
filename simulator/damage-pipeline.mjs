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
import {auraOutgoingEntries, attackDamageFloor, convertAttackDamageActive} from './effects/registry.mjs';
import {hasShiyanNoImmune} from './traits/meta-ops-b7a.mjs';
import {resolveGaiaWudaoBlock} from './spirits/4766-miezhan-gaia.mjs';
import {qionghuaOutgoingMul, qionghuaIncomingMul} from './traits/meta-ops-b2b.mjs';
import {hasHuotuMark} from './traits/meta-ops-b4a.mjs';
import {hasBafangZhenwudi} from './traits/meta-ops-b4b.mjs';
import {moruierDamageCap, sorenBlocksIncomingAttackDmg} from './traits/meta-ops-b9a.mjs';
import {sateDamageCapAndHeal} from './traits/meta-ops-b9b.mjs';
import {puniTryConsumeXuwuBlock} from './traits/meta-ops-b10a.mjs';
import {leonidaNonTrueDmgScale} from './traits/meta-ops-b10b.mjs';
import {mixiuli817IncomingMul, gelaorui2549IncomingMul, tryHandle1011ReflectAtkDamage} from './effects/meta-batch10b.mjs';
import {bailuoTryBlockAttackByMei, bailuoIgnoresDamageReduce, bailuoIgnoresDamageCap} from './traits/meta-ops-b11a.mjs';
import {younasiIsAttackImmune, younasi2254OutgoingMul} from './spirits/4717-younasi.mjs';
import {consumeFoeAtkFlatReduce, consumeFoeAtkCap, consumeIncomingHalfHit} from './effects/meta-batch11a.mjs';
import {incomingMulFromSpecs} from './effects/meta-batch11b.mjs';
import {hasCritImmuneReflectDirect, applyCritImmuneReflectDirect} from './effects/meta-batch12a.mjs';
import {liumengHasHope} from './traits/meta-ops-b12b.mjs';
import {keerdeApplyIncomingSkillCap, keerdeOnSkillDamageReduced} from './traits/meta-ops-b13.mjs';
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
  extraFlatIncomingFromSpec,
} from './effects/spec-op-handlers.mjs';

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
  let mul = 1;
  const fx = target?.effects || [];
  if (moveCategory === 2 && fx.some(e => e.id === 44 && e.turns > 0)) {
    mul *= 0.5;
    log?.(`${target.name} 的特攻减半生效`);
  }
  if (moveCategory === 1 && fx.some(e => e.id === 50 && e.turns > 0)) {
    mul *= 0.5;
    log?.(`${target.name} 的物攻减半生效`);
  }
  if (fx.some(e => e.id === 41 && e.turns > 0) && isFireTypeId(moveType, types)) {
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
export function resolveObservedZeroDamageBlock(target, attacker, { state, crit = false, log = () => {}, ctx = null } = {}) {
  return resolveGaiaWudaoBlock(target, attacker, 1, {
    state,
    crit: Boolean(crit),
    canReflect: false,
    log,
    ctx,
  });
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
}) {
  const traces = {};
  if (!(baseAmount > 0) && !(strike.counterRewriteAmount > 0)) {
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
  if (target.traits?.length) {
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
  const xingciAddPct = (self.statuses || []).some(s => s.id === 29) ? 30 : 0;
  let critAmpAddPct = strike.critHit ? (strike.critAmpAddPct ?? 0) : 0;
  if (strike.critHit) {
    for (const fx of self.effects || []) {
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
  const incomingCtx = effectContext(state, log, damage, self, target, {turnIndex: turn, move, side});
  incomingCtx.incoming = amount;
  applySkillHook('incoming', effects, incomingCtx);
  const statusMuls = incomingExtraStatusAmpMultipliers(target, move.Category);
  const extraMuls = [...(strike.ampExtraMuls ?? [])];
  // 武诛：自身体力高于 1/2 时受到的攻击伤害额外提升 50%（非通用乘算）
  const targetHasWuzhu = (target.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'wuzhu');
  if (targetHasWuzhu && target.hp * 2 > target.maxHp) extraMuls.push(1.5);
  // 狂暴 (id 36)：造成的攻击伤害翻倍
  if (hasKuangbao(self)) extraMuls.push(2);
  // 圣光莫妮卡 琼华之庇 (effectDes 488)：每有 1 个 0-PP 技能，攻击伤害额外提升 8%
  const qhOut = qionghuaOutgoingMul(self);
  if (qhOut !== 1) extraMuls.push(qhOut);
  // 4808 不语子猫 817：下回合对手受到的攻击红伤翻倍
  const mx817Mul = mixiuli817IncomingMul(target, state);
  if (mx817Mul !== 1) extraMuls.push(mx817Mul);
  // 4717 宇宙胎动 2254：消耗体力上限换取本场永久攻伤增幅
  const yn2254Mul = younasi2254OutgoingMul(self);
  if (yn2254Mul !== 1) extraMuls.push(yn2254Mul);
  amount = computeAmpExtraPhase(amount, {
    ampExtraMuls: extraMuls,
    auraEntries,
    statusMuls,
    incomingHookMul: incomingCtx.incomingMul,
  });
  // 2350 (虐饕伏苍斩) 减伤前保底：不吃增伤，但吃减伤/锁伤/挡伤
  if ((strike.preReduceFloor ?? 0) > 0 && amount > 0) {
    amount = Math.max(amount, strike.preReduceFloor);
  }
  traces.AMP_EXTRA = amount;

  // 5. REDUCE_FLAT (点数减伤，先于百分比减伤)
  const specs = collectIncomingDefenseSpecs(target, 'attack', move);
  const ignoreReducePct = Math.max(0, Math.min(100, strike.ignoreReduce ?? 0));
  const bypassReduce = ignoreReducePct >= 100 || bailuoIgnoresDamageReduce(self);
  // 火土之烈岩 (effectDes 553)：己方精灵攻击无视对手伤害减少类效果至 50%
  const huotuPierce50 = !bypassReduce && (state?.boss ?? 0) === 0 && hasHuotuMark(state, side);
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
  // 4258 孤虹流星 1717：对手使用属性技能后下 2 回合造成的攻击伤害减少 300 点
  const atkFlatRed = consumeFoeAtkFlatReduce(self, log);
  if (atkFlatRed > 0 && amount > 0) amount = Math.max(0, amount - atkFlatRed);
  traces.REDUCE_FLAT = amount;

  // 6. REDUCE_PCT (百分比减伤：加算槽限制 ±100，乘算槽 44/50/41/54/额外减伤魂印/威怯/武诛低半血连乘)
  const halveMul = amount > 0 ? halvingMultiplier(target, move.Category, move.Type, data?.types, log) : 1;
  const foeAuraMul = foeReductionAuraMul(auraEntries);
  // 攻击方自身的减伤惩罚（不属于对手的伤害减少效果），单独记录以便 foeReduceCapPct 与部分无视减伤只限制对手的减伤
  let selfPenaltyMul = 1;
  // 威怯：自身造成的非真实伤害额外减少 60%（乘算）
  if ((self.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'weiqie')) {
    selfPenaltyMul *= 0.4;
  }
  // 武诛：自身体力低于 1/2 时造成的攻击伤害额外减少 50%（乘算）
  if ((self.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'wuzhu') && self.hp * 2 < self.maxHp) {
    selfPenaltyMul *= 0.5;
  }
  // 4125 宙变之殢：每有 1 层，每次在场前 1 回合造成的非真实伤害减少一半
  const leoScale = leonidaNonTrueDmgScale(self, state);
  if (leoScale !== 1) selfPenaltyMul *= leoScale;
  let foeExtraMul = 1;
  // 天启星魂星盘转动当回合/下回合 99% 额外减伤（可被无视减伤 100% 穿透）
  const dialGuard = target.traitState?.['star:dialGuard'];
  if (dialGuard?.a === 1 && dialGuard.l > 0 && !bypassReduce) {
    foeExtraMul *= 0.01;
  }
  // 乌拉诺斯 神王血盾：登场首回合受到的攻击伤害随机减少 25%-50%
  if ((target.traitState?.['uranus:bloodShield']?.n ?? 0) > 0 && (target.turnsOnField ?? 1) <= 1 && !bypassReduce) {
    const cutPct = 25 + Math.floor(random() * 26);
    foeExtraMul *= (100 - cutPct) / 100;
    log(`${target.name} 的「神王血盾」使本次攻击伤害减少 ${cutPct}%`);
  }
  // 圣光莫妮卡 琼华之庇 (effectDes 488)：每有 1 个 0-PP 技能，受到的攻击伤害额外减少 4%
  const qhIn = qionghuaIncomingMul(target);
  if (qhIn !== 1 && !bypassReduce) foeExtraMul *= qhIn;
  // 4004 神驰万钧 2549：先手未触发麻痹，当回合受到的攻击伤害减少 70%
  const gl2549Mul = gelaorui2549IncomingMul(target, state);
  if (gl2549Mul !== 1 && !bypassReduce) foeExtraMul *= gl2549Mul;
  // 4644 协议II·限 2150/2153（1次受攻伤-50%）与 4717 瞬影绝冥 2034（回合受攻伤减免）
  if (amount > 0) foeExtraMul *= consumeIncomingHalfHit(target, log, null, bypassReduce);
  if (!bypassReduce) {
    const b11bInMul = incomingMulFromSpecs(target);
    if (b11bInMul !== 1) foeExtraMul *= b11bInMul;
    // 4761 琉梦 团队永久「希望」：受攻击伤害额外减少 25%
    if (state && liumengHasHope(state, 1 - side)) foeExtraMul *= 0.75;
  }
  const reducePctSpecs = bypassReduce
    ? specs.filter(e => (e.spec.pct ?? 0) < 0)
    : (huotuPierce50
      ? specs.map(e => (e.spec?.pct > 0 ? {...e, spec: {...e.spec, pct: e.spec.pct * 0.5}} : e))
      : specs);
  const softenMul = m => (huotuPierce50 && m < 1 ? 1 - (1 - m) * 0.5 : m);
  const effTraitMul = bypassReduce && traitMul < 1 ? 1 : softenMul(traitMul);
  const effHalveMul = bypassReduce && halveMul < 1 ? 1 : softenMul(halveMul);
  const effFoeAuraMul = bypassReduce && foeAuraMul < 1 ? 1 : softenMul(foeAuraMul);
  const effTraitAddPct = bypassReduce && traitAddReducePct > 0
    ? 0
    : (huotuPierce50 && traitAddReducePct > 0 ? traitAddReducePct * 0.5 : traitAddReducePct);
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
    keerdeOnSkillDamageReduced(target, self, reducedByKeerde, state, log, null, random);
  }
  traces.REDUCE_PCT = amount;

  // 7. FLOOR (保底伤害 447 / 871 / 魔王咒怨 3%/层：在减伤之后、锁伤与挡伤之前)
  const floorN = Math.max(attackDamageFloor(effects, self), strike.damageFloor ?? 0);
  if (floorN > 0 && amount > 0) amount = Math.max(amount, floorN);
  traces.FLOOR = amount;

  // 8. CAP (锁伤 125/766、1834 capAndReflectPink 与魂印 damageCap：697 / 魂印「无视伤害限制」/ 鬼祰·魉可穿透)
  const effectiveIgnoreCap = Boolean(strike.ignoreDamageCap) || bailuoIgnoresDamageCap(self, state);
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
  // 3613 芳馨·茉蕊儿觉醒：选攻锁 1/3 攻击伤害；4354 狂沙之主·萨特进阶：高半血锁 1/2 或 1/4 且限伤时先回 1/2 体力
  amount = moruierDamageCap(target, amount, {state, isSkillAttackDmg: true, ignoreDamageCap: effectiveIgnoreCap, log});
  amount = sateDamageCapAndHeal(target, self, move, amount, strike.factor ?? 1, {
    state,
    data,
    ignoreDamageCap: effectiveIgnoreCap,
    healFn: (who, amt) => {
      const before = who.hp;
      who.hp = Math.min(who.maxHp, who.hp + Math.max(0, Math.floor(amt)));
      return who.hp - before;
    },
    log,
  });
  // 4444 冥灾鬼烙 800：对手使用属性技能后下 2 回合造成伤害上限 250
  const atkCap800 = consumeFoeAtkCap(self, log);
  if (!effectiveIgnoreCap && atkCap800 != null && amount > atkCap800) {
    amount = atkCap800;
    log(`${self.name} 受伤害上限限制，本次伤害不超过 ${atkCap800} 点`);
  }
  // 3886 冰魄·柯尔德（1971）肃霜之禁：攻击方造成的技能伤害无法超过肃霜之禁点数（可被无视伤害限制穿透）
  const sushuangCap = keerdeApplyIncomingSkillCap(state, self, target, amount, log, {ignoreDamageLimit: effectiveIgnoreCap});
  if (sushuangCap.capped) {
    amount = sushuangCap.amount;
  }
  // 4648 星光·闪击 1897：回合型攻击伤害上限（可被无视伤害限制穿透）
  const turnCap1897 = foeAtkTurnCap(self);
  if (!effectiveIgnoreCap && turnCap1897 != null && amount > turnCap1897) {
    amount = turnCap1897;
    log(`${self.name} 受「星光·闪击」限伤，本次攻击伤害不超过 ${turnCap1897} 点`);
  }
  const uncappedIfBypassed = traitCap != null ? Math.min(applyDefenseCap(specs, preCap, false), traitCap) : applyDefenseCap(specs, preCap, false);
  if (effectiveIgnoreCap && capSpecsPresent && preCap !== uncappedIfBypassed) {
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
  const blockDisabled = suppressed || hasShiyanNoImmune(target);
  if (!blockDisabled) {
    const preBlock = amount;
    if (hasBafangZhenwudi(target) && amount > 0) {
      amount = 0;
      blocked = true;
      log(`${target.name} 处于「八方真武帝」，免疫了本次攻击伤害`);
    } else if (strike.critHit && hasCritImmuneReflectDirect(target) && amount > 0) {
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
        const afterSpecBlock = applyDefenseBlocks(specs, afterGuard, {random, suppressBlock: false});
        if (afterSpecBlock !== afterGuard) {
          amount = afterSpecBlock;
          if (amount === 0) blocked = true;
        }
      }
      if (amount > 0) {
        const sorenRes = sorenBlocksIncomingAttackDmg(target, self, amount, {
          state, ignoreAttackImmune: Boolean(strike.ignoreAttackImmune), log,
        });
        if (sorenRes.blocked) {
          amount = 0;
          blocked = true;
        }
      }
      // 5000 圣灵谱尼 虚无：受攻伤后抵挡下 1 次技能伤害（仅挡红伤，不挡命中效果）
      if (amount > 0 && puniTryConsumeXuwuBlock(target, {...move, ignoreDamageImmunity: Boolean(strike.ignoreAttackImmune)}, state, log)) {
        amount = 0;
        blocked = true;
      }
      // 4444 百罗鬼帝 鬼祰·魅：直到下回合结束抵挡对手的攻击
      if (amount > 0 && !strike.ignoreAttackImmune && bailuoTryBlockAttackByMei(target, state, log)) {
        amount = 0;
        blocked = true;
      }
      // 4717 原始黑洞·尤纳斯 1919：未破功前常驻免疫对手攻击技能（可被穿盔/无视攻击免疫穿透）
      if (amount > 0 && !strike.ignoreAttackImmune && younasiIsAttackImmune(target, state)) {
        amount = 0;
        blocked = true;
        log(`${target.name} 魂印生效，免疫了 ${self.name} 的攻击技能`);
      }
      // 4808 步夜之靴 1011：免疫攻击红伤并直接扣除对手等量体力（遇带消回合的攻击技当回合直接失效）
      if (amount > 0 && !strike.ignoreAttackImmune) {
        const refCtx = effectContext(state, log, damage, target, self, {
          turnIndex: defTurnIndex,
          move,
          side: 1 - side,
          movedFirst: defMovedFirst,
          hasFirstPriority: firstMover === 1 - side,
        });
        const ref1011 = tryHandle1011ReflectAtkDamage(target, self, move, amount, refCtx);
        if (ref1011.immune) {
          amount = 0;
          blocked = true;
        }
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
      if (amount > 0) {
        const gaiaCtx = effectContext(state, log, damage, target, self, {
          turnIndex: defTurnIndex,
          move,
          side: 1 - side,
          movedFirst: defMovedFirst,
          hasFirstPriority: firstMover === 1 - side,
        });
        const gaiaRes = resolveGaiaWudaoBlock(target, self, amount, {
          state, crit: Boolean(strike.critHit), canReflect: !suppressed, log, ctx: gaiaCtx,
        });
        if (gaiaRes.blocked) {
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
    const stacks = Math.floor((target.shield ?? 0) / ign.step);
    if (stacks > 0) {
      self.traitState ??= {};
      self.traitState.mhwt2383NextAmpPct = (self.traitState.mhwt2383NextAmpPct ?? 0) + stacks * ign.pct;
      log(`${self.name}「合奏·常昼大诰」无视 ${target.shield} 点护盾，下 1 次攻击伤害提升 ${stacks * ign.pct}%`);
    }
  }
  amount = applyShieldGuards(target, amount, log, {ignoreShield: strike.ignoreShield});
  traces.FINAL_CORRECT = amount;

  const shieldAbsorbed = Math.max(0, preShieldAmount - amount);
  return {amount, rawDamage: baseAmount, preShieldAmount, shieldAbsorbed, blocked, blockedAmount, convertedToHeal, canReflect, critReflected, capPinkReflected, phases: traces};
}
