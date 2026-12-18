// Condition -> existing action skill effects (先出手 / 后出手 / 击败 / 伤害阈值 ...).
// One compact line per effect id. `SHAPES` is pure data (argument kinds, used for width + validation);
// `buildConditional(h)` receives the registry helpers so this module never imports the registry.
import {hasStatUp, applyOutgoingAmp, STAT_KEYS, GAME_STAT_KEYS} from './ops.mjs';
import {pickObservedStageKeys, reconcileObservedStageRoll} from '../kernel/observed-reconcile.mjs';
import {HEAL_SHAPES, buildHealPp} from './conditional-heal.mjs';
import {STATUS_SHAPES, buildStatus, validateStatusList, putStatus, rollStatusChance, statusLabel} from './conditional-status.mjs';
import {STATUS_DEFS, engineStatusFromClient, applyStatusResult, addWeaknessLayer} from '../statuses.mjs';
import {DAMAGE_SHAPES, buildConditionalDamage} from './conditional-damage.mjs';
import {STAGE_SHAPES, buildConditionalStage} from './conditional-stage.mjs';
import {DEFENSE_SHAPES, buildConditionalDefense} from './conditional-defense.mjs';
import {CRIT_PRIORITY_SHAPES, buildConditionalCritPriority} from './conditional-crit-priority.mjs';
import {TRIGGERED_SHAPES, buildConditionalTriggered} from './conditional-triggered.mjs';
import {EXECUTE_SHAPES, buildConditionalExecute} from './conditional-execute.mjs';
import {ROUND_CLEAR_SHAPES, buildConditionalRoundClear} from './conditional-round-clear.mjs';
import {MISC_SHAPES, buildConditionalMisc} from './conditional-misc.mjs';
import {META_BATCH1_SHAPES, buildMetaBatch1} from './meta-batch1.mjs';
import {META_BATCH1B_SHAPES, buildMetaBatch1B} from './meta-batch1b.mjs';
import {META_BATCH2A_SHAPES, buildMetaBatch2A} from './meta-batch2a.mjs';
import {META_BATCH2B_SHAPES, buildMetaBatch2B} from './meta-batch2b.mjs';
import {META_BATCH3A_SHAPES, buildMetaBatch3A} from './meta-batch3a.mjs';
import {META_BATCH3B_SHAPES, buildMetaBatch3B} from './meta-batch3b.mjs';
import {META_BATCH4A_SHAPES, buildMetaBatch4A} from './meta-batch4a.mjs';
import {META_BATCH4B_SHAPES, buildMetaBatch4B} from './meta-batch4b.mjs';
import {META_BATCH5_SHAPES, buildMetaBatch5} from './meta-batch5.mjs';
import {META_BATCH6_SHAPES, buildMetaBatch6} from './meta-batch6.mjs';
import {META_BATCH7A_SHAPES, buildMetaBatch7A} from './meta-batch7a.mjs';
import {META_BATCH7B_SHAPES, buildMetaBatch7B} from './meta-batch7b.mjs';
import {META_BATCH8_SHAPES, buildMetaBatch8} from './meta-batch8.mjs';
import {META_BATCH9A_SHAPES, buildMetaBatch9A} from './meta-batch9a.mjs';
import {META_BATCH9B_SHAPES, buildMetaBatch9B} from './meta-batch9b.mjs';
import {META_BATCH10A_SHAPES, buildMetaBatch10A} from './meta-batch10a.mjs';
import {META_BATCH10B_SHAPES, buildMetaBatch10B} from './meta-batch10b.mjs';
import {META_BATCH11A_SHAPES, buildMetaBatch11A} from './meta-batch11a.mjs';
import {META_BATCH11B_SHAPES, buildMetaBatch11B} from './meta-batch11b.mjs';
import {META_BATCH12A_SHAPES, buildMetaBatch12A} from './meta-batch12a.mjs';
import {META_BATCH12B_SHAPES, buildMetaBatch12B} from './meta-batch12b.mjs';
import {META_BATCH13_SHAPES, buildMetaBatch13} from './meta-batch13.mjs';
import {META_BATCH14_SHAPES, buildMetaBatch14} from './meta-batch14.mjs';
import {META_SHARED_SHAPES, buildMetaShared} from './meta-shared.mjs';

/**
 * Argument kinds, one letter per argument (string length = effectInfo argsNum):
 * c chance 0-100 | t turns>=1 | s stat 0-5 | S client status index (turns supplied by the effect)
 * D client status index (default duration) | n number>=0 | p percent>=0 | f denominator>0
 * d non-zero integer | i integer | v stage -6..6 | b 0/1 | q count 1-6 | K attack category 1 (physical) or 2 (special)
 * w stage delta, non-zero -6..6 (real data writes a loss as a negative number) | A attack category filter: 0 = all, 1 physical, 2 special
 */
export const SHAPES = {
  582: 't', 1283: 'd', 833: 'f', 405: 'n', 402: 'n', 186: 'scd', 148: 'scd', 122: 'scd', 474: 'scd', 158: 'scd',
  588: 'csd', 473: 'nsd', 107: 'ns', 518: 'nsd', 490: 'nsd', 501: 'nsd', 475: 'nt', 723: 'ti', 933: 't', 984: 'i',
  820: 'ti', 1218: 'ti', 1082: 'nn', 1709: 'f', 1066: 'nnn', 1472: 'p', 1357: 'p', 2003: 'p', 66: 'f',
  877: 'd', 983: 'd', 1344: 'd', 1205: 'd', 1049: 'd', 672: '', 594: 'ncD', 650: 'vvvvvv',
  173: 'cD', 719: 'cD', 147: 'cD', 1040: 'cDd', 909: 'cDn', 1401: 'cDt', 1201: 'cDti', 968: 'cD', 1227: 'cD',
  1933: 'cD', 680: 'cSt', 1092: 'Df', 1107: 'cdcd', 1625: 'ncd', 1436: 'cd', 2166: 'fd', 1045: 'f', 1607: 'f',
  939: 'f', 815: 'p', 579: 'f', 644: 'f', 669: '', 1587: 'i', 920: 'p', 1549: 'i', 591: 'nti', 1029: 'nti',
  476: 'n', 565: 'f', 1317: 'f', 415: 'nn', 689: 'nf', 1341: 'nf', 949: 'n', 1008: 'nn', 1120: 'nn',
  1088: 'nf', 947: 'nf', 1104: 'nf', 1189: 'n', 1362: 'n', 458: 'p', 172: 'f', 632: 'bnt', 633: 'bnp',
  1522: 'nn', 989: 'nn', 1613: 'nn', 483: 'vvvvvv', 2085: 'vvvvvvn', 938: 'd', 1679: 'ncDf', 1425: 'nvvvvvv', 562: 'vvvvvvD',
  678: 'tsd', 793: 'ntn', 1316: 'qd', 1467: 'qd',
  ...HEAL_SHAPES,
  ...STATUS_SHAPES,
  ...DAMAGE_SHAPES,
  ...STAGE_SHAPES,
  ...DEFENSE_SHAPES,
  ...CRIT_PRIORITY_SHAPES,
  ...TRIGGERED_SHAPES,
  ...EXECUTE_SHAPES,
  ...ROUND_CLEAR_SHAPES,
  ...MISC_SHAPES,
  ...META_BATCH1_SHAPES,
  ...META_BATCH1B_SHAPES,
  ...META_BATCH2A_SHAPES,
  ...META_BATCH2B_SHAPES,
  ...META_BATCH3A_SHAPES,
  ...META_BATCH3B_SHAPES,
  ...META_BATCH4A_SHAPES,
  ...META_BATCH4B_SHAPES,
  ...META_BATCH5_SHAPES,
  ...META_BATCH6_SHAPES,
  ...META_BATCH7A_SHAPES,
  ...META_BATCH7B_SHAPES,
  ...META_BATCH8_SHAPES,
  ...META_BATCH9A_SHAPES,
  ...META_BATCH9B_SHAPES,
  ...META_BATCH10A_SHAPES,
  ...META_BATCH10B_SHAPES,
  ...META_BATCH11A_SHAPES,
  ...META_BATCH11B_SHAPES,
  ...META_BATCH12A_SHAPES,
  ...META_BATCH12B_SHAPES,
  ...META_BATCH13_SHAPES,
  ...META_BATCH14_SHAPES,
  ...META_SHARED_SHAPES,
};

export const CONDITIONAL_IDS = Object.keys(SHAPES).map(Number);

const int = v => Number.isInteger(v);
const CHECKS = {
  c: v => v >= 0 && v <= 100, t: v => int(v) && v >= 1, s: v => int(v) && v >= 0 && v <= 5,
  n: v => v >= 0, p: v => v >= 0, f: v => v > 0, d: v => int(v) && v !== 0, i: v => int(v),
  v: v => int(v) && v >= -6 && v <= 6, b: v => v === 0 || v === 1, q: v => int(v) && v >= 1 && v <= 6, K: v => v === 1 || v === 2,
  w: v => int(v) && v !== 0 && v >= -6 && v <= 6, A: v => v === 0 || v === 1 || v === 2,
  S: v => engineStatusFromClient(v) != null,
  D: v => engineStatusFromClient(v) != null,
  P: v => engineStatusFromClient(v) != null,
};

export function validateConditional(id, values) {
  const shape = SHAPES[id];
  [...shape].forEach((kind, index) => {
    if (!CHECKS[kind](values[index])) throw Error(`效果 ${id} 参数 ${index} 无效`);
  });
  validateStatusList(id, values);
}

export function buildConditional(h) {
  const A = i => a => a[i];
  const NEG = i => a => -a[i];
  const roll = (c, p) => c.random() * 100 < p;

  // Conditions: (ctx, args) => boolean
  const always = () => true;
  const first = c => c.movedFirst === true;
  const last = c => c.movedFirst === false;
  const ko = c => !c.koEffectsBlocked && c.targetHpBefore > 0 && c.target.hp <= 0;
  const noko = c => c.target.hp > 0;
  const below = i => (c, a) => c.dealt < a[i];
  const above = i => (c, a) => c.dealt > a[i];
  const selfUp = c => hasStatUp(c.self);
  const foeUp = c => hasStatUp(c.target);
  const notSelfUp = c => !hasStatUp(c.self);
  const foeHasStatus = idx => (c, a) => Boolean(c.target.statuses?.some(s => s.id === engineStatusFromClient(a[idx])));
  const dirDealt = (c, a) => (a[0] === 0 ? c.dealt < a[1] : c.dealt > a[1]);
  const who = side => c => (side === 'self' ? c.self : c.target);

  // Actions: (ctx, args, k, id) => applied boolean. k is 2 when the entry's doubling condition holds.
  const miss = (c, a, chance) => chance && !roll(c, chance(a, c));
  const fail = (c, text) => { c.log(`${text}未触发`); return false; };
  const statOf = (side, stat, delta, {chance, x2} = {}) => (c, a, k) => {
    if (miss(c, a, chance)) return fail(c, '能力变化');
    const vec = [0, 0, 0, 0, 0, 0];
    vec[stat(a)] = delta(a) * (x2 ? k : 1);
    return h.applyStageVector(c, who(side)(c), vec);
  };
  const allOf = (side, delta, {chance, x2} = {}) => (c, a, k) => {
    const target = who(side)(c);
    const d = delta(a) * (x2 ? k : 1);
    if (chance) {
      const ok = reconcileObservedStageRoll(c, chance(a, c), [{fighter: target, delta: d}], []);
      if (!ok) return fail(c, '全属性变化');
    }
    return h.buffAll(c, d, target);
  };
  const vecOf = (side, from, {x2} = {}) => (c, a, k) => {
    const vec = a.slice(from, from + 6).map(v => (x2 === 'neg' ? (v < 0 ? v * k : v) : x2 ? v * k : v));
    return h.applyStageVector(c, who(side)(c), vec);
  };
  const randomStats = (delta, {x2} = {}) => (c, a, k) => {
    const d = delta(a) * (x2 ? k : 1);
    const chosenKeys = pickObservedStageKeys(c, c.self, GAME_STAT_KEYS, a[0], d);
    const vec = [0, 0, 0, 0, 0, 0];
    for (const key of chosenKeys) {
      const idx = GAME_STAT_KEYS.indexOf(key);
      if (idx >= 0) vec[idx] = d;
    }
    return h.applyStageVector(c, c.self, vec);
  };
  const inflict = (side, status, {chance, turns, x2} = {}) => (c, a, k) => {
    const id = engineStatusFromClient(status(a));
    if (chance) {
      const raw = Math.min(100, chance(a, c) * (x2 ? k : 1));
      if (side === 'foe') {
        if (!rollStatusChance(c, raw, {statusId: id})) return fail(c, statusLabel(id));
      } else if (!(c.observed && id != null && raw > 0 && c.observedStatusSucceeded?.(c.self, id)) && !roll(c, raw)) {
        return fail(c, statusLabel(id));
      }
    }
    return putStatus(c, side, id, turns ? turns(a) : null);
  };
  const heal = amount => (c, a) => {
    const n = h.skillHeal(c, c.self, amount(c, a));
    c.log(`${c.self.name} 恢复 ${n} 点体力`);
    return n > 0;
  };
  const healFull = (c, a) => heal(c2 => c2.self.maxHp - c2.self.hp)(c, a);
  const chanceFull = chance => (c, a) => (miss(c, a, chance) ? fail(c, '恢复') : healFull(c, a));
  const drain = (amount, channel = 'percent') => (c, a) => {
    const {removed, gained} = h.skillDrain(c, c.target, amount(c, a), channel);
    h.logDrain(c, removed, gained);
    return removed > 0 || gained > 0;
  };
  const fixed = amount => (c, a) => {
    const n = h.hurt(c, c.target, {fixed: amount(c, a)}, 'fixed');
    c.log(`${c.target.name} 受到 ${n} 点固定伤害`);
    return n > 0;
  };
  const pink = amount => (c, a) => {
    const n = h.applyPink(c, c.target, amount(c, a));
    c.log(`${c.target.name} 受到 ${n} 点百分比伤害`);
    return n > 0;
  };
  const shield = amount => (c, a) => { c.addShield(c.self, amount(a)); return true; };
  const critTurns = turns => (c, a) => { c.grantMustCrit(c.self, {turns: turns(a), next: true}); return true; };
  const critHits = hits => (c, a) => { c.grantMustCrit(c.self, {hits: hits(a)}); return true; };
  // "下N回合": the aura starts next round (delayedAura), a foe-side aura sits on the opponent.
  // A foe-side priority aura is caster-bound: stored on the caster with actsOn 'foe' (read while the foe acts).
  const priority = (side, turns, amount, attacksOnly) => {
    const act = (c, a, _k, id) => h.delayedAura(c, id, turns(a), {op: 'priority', a: amount(a), ...(attacksOnly ? {attacksOnly: true} : {}), ...(side === 'foe' ? {actsOn: 'foe'} : {})}, c.self);
    act.label = '先制变化';
    return act;
  };
  const damageAura = (turns, percent, extra = false) => {
    const act = (c, a, _k, id) => h.delayedAura(c, id, typeof turns === 'function' ? turns(a) : turns,
      {op: 'outgoingMul', a: 1 + percent(a) / 100, attacksOnly: true, ...(extra ? {extra: true} : {})});
    act.label = '攻击伤害提升';
    return act;
  };
  const turnVec = (turns, vec) => {
    const act = (c, a, _k, id) => h.turnAura(c, id, turns(a), {op: 'stageVec', vec: vec(a)});
    act.label = '每回合能力变化';
    return act;
  };
  const turnFixed = (turns, amount) => {
    const act = (c, a, _k, id) => h.turnAura(c, id, turns(a), {op: 'fixed', a: amount(a)});
    act.label = '每回合固定伤害';
    return act;
  };
  const spec = op => (c, a) => { h.runSpec({op, a: a[0]}, c); return true; };
  const seq = (...acts) => (c, a, k, id) => acts.reduce((done, act) => act(c, a, k, id) || done, false);
  // "未触发则": the alternative also runs when the condition is false, the roll fails or immunity blocks.
  const orElse = (cond, act, alt) => (c, a, k, id) => (cond(c, a) && act(c, a, k, id)) || alt(c, a, k, id);

  const foeMaxFrac = i => (c, a) => c.target.maxHp / a[i];
  const selfMaxFrac = i => (c, a) => c.self.maxHp / a[i];
  const SIX = [0, 1, 2, 3, 4, 5];
  const ONE = () => 1;

  // id: [condition, action, doubling condition?]. `k` passed to the action is 2 when the doubling condition holds.
  const T = {
    582: [noko, critTurns(A(0))],
    1283: [always, allOf('self', A(0), {x2: true}), first],
    833: [noko, drain(foeMaxFrac(0))],
    405: [first, fixed((c, a) => a[0])], 402: [last, fixed((c, a) => a[0])],
    186: [last, statOf('self', A(0), A(2), {chance: A(1)})],
    148: [last, statOf('foe', A(0), A(2), {chance: A(1)})],
    122: [first, statOf('foe', A(0), A(2), {chance: A(1)})],
    474: [first, statOf('self', A(0), A(2), {chance: A(1)})],
    158: [ko, statOf('self', A(0), A(2), {chance: A(1)})],
    588: [first, statOf('self', A(1), A(2), {chance: A(0)})],
    473: [below(0), statOf('self', A(1), A(2))],
    107: [below(0), statOf('self', A(1), ONE)],
    518: [above(0), statOf('self', A(1), A(2))], 490: [above(0), statOf('self', A(1), A(2))],
    501: [below(0), statOf('foe', A(1), NEG(2))],
    475: [below(0), critTurns(A(1))],
    723: [last, priority('foe', A(0), NEG(1))],
    933: [noko, critHits(A(0))],
    984: [noko, priority('self', ONE, A(0))],
    820: [noko, priority('self', A(0), A(1))], 1218: [noko, priority('self', A(0), A(1))],
    1082: [below(0), pink((c, a) => c.self.maxHp * a[1] / 100)],
    // 「恢复自身等量体力」: 吐月亮伤害与回血按标称值独立结算，不因对手抗性/护罩/免粉削减回复量。
    1709: [always, (c, a) => {
      const raw = foeMaxFrac(0)(c, a);
      const n = h.applyPink(c, c.target, raw);
      c.log(`${c.target.name} 受到 ${n} 点百分比伤害`);
      if (!noko(c)) return n > 0;
      const healed = heal(() => raw)(c, a);
      return n > 0 || healed;
    }],
    1066: [below(0), fixed((c, a) => a[1] + (first(c) ? a[2] : 0))],
    66: [ko, heal(selfMaxFrac(0))],
    877: [first, allOf('self', A(0))], 983: [noko, allOf('self', A(0))],
    1344: [always, allOf('self', A(0), {x2: true}), last],
    1205: [last, allOf('self', A(0))], 1049: [ko, allOf('self', A(0))],
    672: [ko, healFull],
    594: [below(0), inflict('foe', A(2), {chance: A(1)})],
    650: [ko, vecOf('self', 0)],
    173: [first, inflict('foe', A(1), {chance: A(0)})],
    719: [noko, inflict('foe', A(1), {chance: A(0)})],
    147: [last, inflict('foe', A(1), {chance: A(0)})],
    1040: [noko, (c, a, kk, id) => {
      if (c.state) {
        c.self.effects.push({
          id: 1040, kind: 'pending', turns: 1, hits: null, shield: null, bind: 'self',
          spec: {op: 'notKoStatusOrAllStatUp', clearableRound: true, chance: a[0], clientStatus: a[1], delta: a[2], target: c.target},
        });
        return true;
      }
      const sid = engineStatusFromClient(a[1]);
      if (c.observed && sid != null && c.target?.hp > 0) {
        const res = c.target.resistance;
        const hasResist = Boolean(res && (res.otherPct > 0 || res.primary === sid || res.secondary === sid || res.byStatusId?.[sid] > 0));
        if ((a[0] < 100 || hasResist) && !c.blocksStatus?.(c.target, sid)) {
          const wantBuff = reconcileObservedStageRoll(c, hasResist ? 50 : (100 - a[0]), [{fighter: c.self, delta: a[2]}], []);
          if (wantBuff) {
            return allOf('self', A(2))(c, a, kk, id);
          }
        }
      }
      return orElse(always, inflict('foe', A(1), {chance: A(0)}), allOf('self', A(2)))(c, a, kk, id);
    }],
    909: [always, orElse(first, inflict('foe', A(1), {chance: A(0)}), fixed((c, a) => a[2]))],
    1401: [always, orElse(last, inflict('foe', A(1), {chance: A(0)}), critTurns(A(2)))],
    1201: [always, orElse(first, inflict('foe', A(1), {chance: A(0)}), priority('self', A(2), A(3)))],
    968: [always, inflict('foe', A(1), {chance: A(0), x2: true}), first],
    1227: [selfUp, inflict('foe', A(1), {chance: A(0), x2: true}), first],
    1933: [ko, inflict('self', A(1), {chance: A(0)})],
    680: [first, inflict('foe', A(1), {chance: A(0), turns: A(2)})],
    1092: [always, orElse(last, inflict('foe', A(0)), pink((c, a) => c.self.hp / a[1]))],
    1107: [noko, seq(allOf('self', A(1), {chance: A(0)}), allOf('foe', NEG(3), {chance: A(2)}))],
    1625: [above(0), allOf('self', A(2), {chance: A(1)})],
    1436: [ko, orElse(always, (c, a) => (reconcileObservedStageRoll(c, a[0], [], [{fighter: c.self, delta: a[1]}]) ? (c.observed ? true : healFull(c, a)) : fail(c, '恢复')), allOf('self', A(1)))],
    2166: [ko, seq(heal(selfMaxFrac(0)), allOf('self', A(1)))],
    1045: [noko, pink(selfMaxFrac(0))], 1607: [noko, pink(selfMaxFrac(0))],
    939: [last, spec('healFracPink')],
    815: [last, pink((c, a) => c.self.hp * a[0] / 100)],
    579: [noko, heal(selfMaxFrac(0))],
    644: [noko, pink((c, a) => c.target.hp / a[0])],
    669: [ko, priority('self', ONE, ONE, true)],
    1587: [ko, priority('self', ONE, A(0), true)],
    920: [noko, damageAura(1, A(0))],
    1549: [last, priority('self', ONE, A(0), true)],
    591: [above(0), priority('self', A(1), A(2), true)],
    1029: [below(0), priority('self', A(1), A(2))],
    476: [last, heal((c, a) => a[0])],
    565: [first, heal(selfMaxFrac(0))], 1317: [last, heal(selfMaxFrac(0))],
    415: [above(0), heal((c, a) => a[1])],
    689: [above(0), heal(selfMaxFrac(1))], 1341: [above(0), heal(selfMaxFrac(1))],
    949: [below(0), healFull],
    1008: [above(0), shield(A(1))], 1120: [below(0), shield(A(1))],
    1088: [above(0), drain(foeMaxFrac(1))],
    947: [below(0), drain(foeMaxFrac(1))], 1104: [below(0), drain(foeMaxFrac(1))],
    1189: [last, drain((c, a) => a[0], 'fixed')], 1362: [first, drain((c, a) => a[0], 'fixed')],
    458: [first, heal((c, a) => c.dealt * a[0] / 100)],
    172: [last, heal((c, a) => c.dealt / a[0])],
    632: [dirDealt, critTurns(A(2))],
    633: [dirDealt, heal((c, a) => c.dealt * a[2] / 100)],
    1522: [always, fixed((c, a) => a[0] * (c.dealt > a[1] ? 2 : 1))],
    989: [below(0), fixed((c, a) => a[1] * (c.self.hp < c.target.hp ? 2 : 1))],
    1613: [notSelfUp, drain((c, a) => a[0] + (first(c) ? a[1] : 0), 'fixed')],
    483: [always, vecOf('foe', 0, {x2: 'neg'}), last],
    2085: [always, vecOf('self', 0, {x2: true}), (c, a) => c.dealt > a[6]],
    562: [always, vecOf('self', 0, {x2: true}), foeHasStatus(6)],
    938: [always, allOf('foe', NEG(0), {x2: true}), first],
    1679: [always, orElse(above(0), inflict('foe', A(2), {chance: A(1)}), drain(foeMaxFrac(3)))],
    1425: [below(0), vecOf('self', 1)],
    678: [noko, turnVec(A(0), a => SIX.map(i => (i === a[1] ? a[2] : 0)))],
    793: [below(0), turnFixed(A(1), A(2))],
    1316: [first, randomStats(A(1))],
    1467: [always, randomStats(A(1), {x2: true}), first],
  };

  // Damage-multiplier effects run on the 'outgoing' hook (additive percentage in AMP phase).
  const OUT = {
    1472: [selfUp, (c, a, k) => a[0] * k, first],
    1357: [last, (c, a) => a[0]],
    2003: [foeUp, (c, a, k) => a[0] * k, first],
  };

  const batch6 = buildHealPp(h, {A, who, always, first, noko, ko, below, orElse, seq, inflict, damageAura, critTurns, allOf, roll, fail});
  const batch8 = buildStatus(h, {A, NEG: i => a => -a[i], who, always, first, last, noko, ko, below, above, orElse, seq, inflict, damageAura, critTurns,
    allOf, statOf, priority, fixed, pink, roll, fail, hasStatUp, ...batch6.conds});
  Object.assign(T, batch6.T, batch8.T);
  const defs = new Map([...batch6.defs, ...batch8.defs]);
  for (const [id, def] of buildConditionalDamage(h, {clearedRound: batch6.conds.clearedRound})) defs.set(id, def);
  for (const [id, def] of buildConditionalStage(h, {clearedUp: batch6.conds.clearedUp})) defs.set(id, def);
  for (const [id, def] of buildConditionalDefense(h, {clearedRound: batch6.conds.clearedRound, clearedUp: batch6.conds.clearedUp})) defs.set(id, def);
  for (const [id, def] of buildConditionalCritPriority(h, {clearedRound: batch6.conds.clearedRound, clearedUp: batch6.conds.clearedUp, inflict})) defs.set(id, def);
  for (const [id, def] of buildConditionalTriggered(h, {clearedRound: batch6.conds.clearedRound})) defs.set(id, def);
  for (const [id, def] of buildConditionalExecute(h)) defs.set(id, def);
  for (const [id, def] of buildConditionalRoundClear(h, {clearedRound: batch6.conds.clearedRound})) defs.set(id, def);
  for (const [id, def] of buildConditionalMisc(h)) defs.set(id, def);
  for (const [id, def] of buildMetaBatch1(h, {clearedRound: batch6.conds.clearedRound})) defs.set(id, def);
  for (const [id, def] of buildMetaBatch1B(h, {clearedRound: batch6.conds.clearedRound})) defs.set(id, def);
  for (const [id, def] of Object.entries(buildMetaBatch2A(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch2B(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch3A(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch3B(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch4A(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch4B(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch5(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch6(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch7A(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch7B(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch8(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch9A(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch9B(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch10A(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch10B(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch11A(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch11B(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch12A(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch12B(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch13(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaBatch14(h))) defs.set(Number(id), def);
  for (const [id, def] of Object.entries(buildMetaShared(h))) defs.set(Number(id), def);
  // 即时断回合类 T 条目位于「技能效果时点（技效时）」（初伤公式后、伤害管线前），在对手回合类减伤/锁伤/挡伤/受击触发前消除。
  const SKILL_EFFECT_T_IDS = new Set([
    942, 945, 879, 1114, 1523, 959, 913, 1124, 1224, 1423, 1297, 1370, 1877,
    889, 973, 1138, 1187, 915, 636,
  ]);
  for (const [idText, [cond, act, dbl]] of Object.entries(T)) {
    const id = Number(idText);
    const hooks = SKILL_EFFECT_T_IDS.has(id) ? ['skillEffect'] : ['afterAttack'];
    defs.set(id, {hooks, label: act.label, apply(c, a) {
      if (!cond(c, a)) return false;
      return act(c, a, dbl?.(c, a) ? 2 : 1, id);
    }});
  }
  for (const [idText, [cond, pct, dbl]] of Object.entries(OUT)) {
    defs.set(Number(idText), {hooks: ['outgoing'], apply(c, a) {
      if (!cond(c, a)) return false;
      return applyOutgoingAmp(c, pct(c, a, dbl?.(c, a) ? 2 : 1));
    }});
  }
  // 即时消强/吸强/反强/解弱/反弱先于受击魂印与红伤结算。保留未击败判定、受击触发和多时点技能的独立处理。
  const immediateStageEffects = [
    143, 453, 485, 548, 624, 652, 733, 743, 766, 777, 794, 801, 805, 827, 835, 868, 872,
    905, 931, 970, 978, 985, 994, 995, 1009, 1010, 1012, 1022, 1025, 1044,
    1052, 1054, 1055, 1056, 1061, 1062, 1099, 1123, 1167, 1170, 1199, 1203, 1207, 1216, 1217,
    1220, 1221, 1261, 1298, 1347, 1361, 1398, 1471, 1529, 1776, 1880, 1974,
    2117, 2342, 2360, 2444, 2470, 2492, 2568, 2580, 2612,
  ];
  for (const id of immediateStageEffects) {
    const def = defs.get(id);
    if (def?.hooks.length === 1 && def.hooks[0] === 'afterAttack') def.hooks = ['skillEffect'];
  }
  const missing = CONDITIONAL_IDS.filter(id => !defs.has(id));
  if (missing.length) throw Error(`条件效果缺少实现：${missing.join(',')}`);
  return defs;
}

