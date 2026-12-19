// Batch 8: status (异常) effects: explicit-duration and random inflicts, status conditions,
// 消除 -> inflict, and inflict-on-hit auras. Registered through conditional.mjs.
import {hasStatDown, clearFoeStatUps, clearStageSign, applyOutgoingAmp} from './ops.mjs';
import {
  STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient, applyStatusResult, addWeaknessLayer, consumeStatusChanceBoost, hasAbnormalStatus,
} from '../statuses.mjs';
import {bumpStreak, streakCount} from './conditional-heal.mjs';
import {reconcileObservedStageRoll} from '../kernel/observed-reconcile.mjs';

export const statusLabel = id => STATUS_DEFS[id].name;

/** Random-from-a-fixed-list effects: client status names, and which argument holds "how many" (default 1). */
export const STATUS_LISTS = {
  176: {names: ['烧伤', '冻伤', '中毒', '麻痹', '害怕', '睡眠']},
  74: {names: ['中毒', '烧伤', '冻伤']},
  75: {names: ['麻痹', '睡眠', '害怕']},
  451: {names: ['烧伤', '冻伤', '中毒'], count: 1},
  549: {names: ['烧伤', '冻伤', '中毒', '害怕', '疲惫', '麻痹'], count: 0},
  851: {names: ['害怕', '失明', '烧伤', '冻伤', '中毒'], count: 0},
};

const engineByName = name => engineStatusFromClient(CLIENT_STATUS_NAMES.indexOf(name));

/** Reject a list when any member is not modelled (or needs an explicit duration); never drop members silently. */
export function validateStatusNames(names, count = 1) {
  for (const name of names) {
    const id = engineByName(name);
    if (id == null) throw Error(`随机异常列表含未建模的异常：${name}`);
  }
  if (!Number.isInteger(count) || count < 1 || count > names.length) throw Error('随机异常个数无效');
}

export function validateStatusList(id, values) {
  const list = STATUS_LISTS[id];
  if (list) validateStatusNames(list.names, list.count == null ? 1 : values[list.count]);
}

export const STATUS_SHAPES = {
  603: 'cSt', 756: 'cD', 1605: 'cD', 553: 'cD', 1106: 'ncD', 449: 'cD', 200: 'cD', 434: 'cD', 1248: 'cD', 572: 'PcD',
  935: 'D', 889: 'D', 453: 'D', 973: 'cD', 1138: 'cDcD', 1398: 'cDcD', 636: 'bD', 1187: 'cD', 966: 'cDd', 1003: 'cDd',
  1000: 'cDn', 937: 'cDti', 1033: 'cDt', 1122: 'dD', 1111: 'cDtp', 1035: 'cDtcD', 1274: 'cD', 1424: 'cD', 982: 'cDp',
  782: 'cDpp', 181: 'cDpp',
  176: 'c', 74: '', 75: '', 451: 'cq', 549: 'q', 851: 'q', 544: '',
  470: 'tcD', 169: 'tcD', 592: 'tcD', 729: 'tncD', 915: 'tcD',
  609: 'P', 96: '', 97: '', 168: '', 500: '',
  467: 'Pn', 133: 'n', 141: 'n', 162: 'n', 552: 'cn', 768: 'n', 987: 'nP',
  769: 'p', 1046: 'f', 1002: 'n', 958: 'Pi',
  993: 'dP', 1168: 'd', 957: 'dPd', 745: 'vvvvvv', 414: 'sdP', 175: 'scd', 495: 'Pc',
};

// "对手能力提升|自身能力下降" (paramType 10)
const clearPicked = (c, pick) => {
  if (pick === 0) return clearFoeStatUps(c, c.target).changed;
  return clearStageSign(c.self, 'down');
};

/** Apply one engine status to one side, honouring immunity / reflect (effect 48 / 191, traits). */
export function putStatus(c, side, id, turns = null) {
  const victim = side === 'self' ? c.self : c.target;
  const source = victim === c.self ? c.target : c.self;
  // 2026.11.13 官方修复 #5：施法侧禁附异常前置拦截，不进入受击方 blocksStatus 免控管线，
  // 不消耗全队异常免疫次数，亦不计入受击方受异常记录。
  if (victim === c.target && (c.self?._blockAttackDebuffs || c.self?._blockStatusInflict)) {
    if (c.self?._miZhouResistCap) c.self._miZhouResistCap = 0;
    c.log(`${c.self.name} 本次技能无法附加异常状态，${statusLabel(id)}未生效`);
    return false;
  }
  const ignoreImmunity = Boolean(source?._shenhunIgnoreStatus);
  if (!ignoreImmunity && c.blocksStatus?.(victim, id)) {
    c.log(`${victim.name} 免疫异常，${statusLabel(id)}未生效`);
    return false;
  }
  if (id === 11 && turns == null) return addWeaknessLayer(victim, c.log, source, false, c.random, {ignoreImmunity});
  const obsHit = Boolean(c.observed && id != null && c.observedStatusSucceeded?.(victim, id));
  // NOTE: in applyStatusResult, `random() * 100 < resistPct` checks resistance, so high random (0.999999)
  // bypasses resistance; passing 0 would force 100% resistance failure!
  const res = applyStatusResult(victim, id, turns, c.log, source, obsHit ? (() => 0.999999) : c.random, {ignoreImmunity});
  return res.succeeded;
}

/**
 * Unified probabilistic foe-status roll:
 * 1. consumeStatusChanceBoost (秘咒 2511..2515 -> finalizeStatusChance -> 雷伊辰律 observer + 无极圣武亮节)
 * 2. c.onStatusChance (玄武气吞山河 + 帝皇铠甲木之伸曲)
 * 3. roll against final chance; clear `_miZhouResistCap` if blocked or missed so resist-pierce never leaks.
 */
export function rollStatusChance(c, baseChance, {attacker = c.self, victim = c.target, statusId = null} = {}) {
  const ch = consumeStatusChanceBoost(attacker, baseChance, c.log);
  if (c.onStatusChance?.(attacker, victim, ch)?.blocked) {
    if (attacker?._miZhouResistCap) attacker._miZhouResistCap = 0;
    return false;
  }
  const ok = (c.observed && statusId != null && ch > 0 && c.observedStatusSucceeded?.(victim, statusId))
    ? true
    : (c.random() * 100 < ch);
  if (!ok && attacker?._miZhouResistCap) attacker._miZhouResistCap = 0;
  return ok;
}

/** Interpreter for `inflictOnHit` auras (run after each landed attack by registry.procDealtAuras). */
export function runHitSpec(spec, ctx) {
  if (ctx.target.hp <= 0) return;
  if (spec.min != null && !(ctx.dealt > spec.min)) return;
  const rawCh = spec.chance ?? 100;
  if (rawCh < 100 && !rollStatusChance(ctx, rawCh)) return;
  putStatus(ctx, 'foe', spec.status, spec.turns ?? null);
}

export function buildStatus(h, k) {
  const {A, NEG, always, above, orElse, seq, inflict, damageAura, critTurns, allOf,
    statOf, priority, fixed, pink, roll, fail, hasStatUp, clearedRound, clearedUp, foeStatus, noFoeStatus} = k;
  const has = (fighter, id) => (fighter.statuses || []).some(s => s.id === id);
  const foeHas = i => (c, a) => has(c.target, engineStatusFromClient(a[i]));
  const foeIs = id => c => has(c.target, id);
  const crit = c => c.crit === true;
  const selfUp = c => hasStatUp(c.self);
  const foeDown = c => hasStatDown(c.target);
  const foeUp = c => hasStatUp(c.target);
  const hpAbove = c => c.self.hp > c.target.hp;
  const bothStatus = c => hasAbnormalStatus(c.self, c.state) || foeStatus(c);
  const statusCount = c => c.target.statuses?.length ?? 0;
  const gate = (cond, act) => (c, a, kk, id) => (cond(c, a) ? act(c, a, kk, id) : false);

  // random from a fixed list
  const randomList = (id, {chance, count}) => (c, a) => {
    const list = STATUS_LISTS[id];
    if (chance && !rollStatusChance(c, chance(a))) return fail(c, '随机异常');
    const ids = list.names.map(engineByName);
    let applied = false;
    for (const pick of h.pickSome(ids, count ? a[count] : 1, c.random)) applied = putStatus(c, 'foe', pick) || applied;
    return applied;
  };
  const dispelSelf = (...ids) => (c) => {
    const before = c.self.statuses?.length ?? 0;
    c.self.statuses = (c.self.statuses || []).filter(s => !ids.includes(s.id));
    const changed = c.self.statuses.length !== before;
    c.log(changed ? `${c.self.name} 解除了异常状态` : `${c.self.name} 没有可解除的异常状态`);
    return changed;
  };
  const execute = (chance) => (c, a) => {
    if (!roll(c, chance(a))) return fail(c, '秒杀');
    const n = h.kill(c);
    c.log(`${c.target.name} 被秒杀，失去 ${n} 点体力`);
    return n > 0;
  };
  const clearPick = (c, a) => {
    const ok = clearPicked(c, a[0]);
    c.log(ok ? (a[0] === 0 ? `${c.target.name} 的能力提升被清除` : `${c.self.name} 的能力下降被清除`) : '没有可消除的能力变化');
    return ok;
  };

  // inflict-on-hit auras. Gated: the applying action counts (as 417 / 57). Delayed: starts next round.
  const hitSpec = (a, base) => ({op: 'inflictOnHit', chance: a[base], status: engineStatusFromClient(a[base + 1])});
  const hitAura = (label, turns, spec, delayed) => {
    const act = (c, a, _k, id) => {
      if (delayed) {
        h.grantTurn(c.self, id, turns(a), {delay: 1, gate: 'skill', spec: spec(a)});
        h.announceTurn(c, c.self, id, turns(a), true);
        return true;
      }
      return h.skillGate(c, id, turns(a), spec(a));
    };
    act.label = label;
    return act;
  };
  const T = {
    603: [always, inflict('foe', A(1), {chance: A(0), turns: A(2)})],
    756: [always, inflict('foe', A(1), {chance: A(0)})], 1605: [always, inflict('foe', A(1), {chance: A(0)})],
    553: [crit, inflict('foe', A(1), {chance: A(0)})],
    1106: [above(0), inflict('foe', A(2), {chance: A(1)})],
    449: [foeDown, inflict('foe', A(1), {chance: A(0)})], 200: [foeUp, inflict('foe', A(1), {chance: A(0)})],
    434: [selfUp, inflict('foe', A(1), {chance: A(0)})], 1248: [foeStatus, inflict('foe', A(1), {chance: A(0)})],
    572: [foeHas(0), inflict('foe', A(2), {chance: A(1)})],
    935: [hpAbove, inflict('foe', A(0))],
    889: [clearedRound, inflict('foe', A(0))], 453: [clearedUp, inflict('foe', A(0))],
    973: [clearedRound, inflict('foe', A(1), {chance: A(0)})],
    1138: [clearedRound, orElse(always, inflict('foe', A(1), {chance: A(0)}), inflict('foe', A(3), {chance: A(2)}))],
    1398: [clearedUp, orElse(always, inflict('foe', A(1), {chance: A(0)}), inflict('foe', A(3), {chance: A(2)}))],
    636: [clearPick, inflict('foe', A(1))],
    1187: [always, orElse(always, inflict('foe', A(1), {chance: A(0)}), c => clearedRound(c))],
    966: [always, orElse(always, inflict('foe', A(1), {chance: A(0)}), allOf('self', A(2)))],
    1003: [always, (c, a, kk, id) => {
      const sid = engineStatusFromClient(a[1]);
      if (c.observed && sid != null && c.target?.hp > 0) {
        const res = c.target.resistance;
        const hasResist = Boolean(res && (res.otherPct > 0 || res.primary === sid || res.secondary === sid || res.byStatusId?.[sid] > 0));
        if (a[0] < 100 || hasResist) {
          const wantDrop = reconcileObservedStageRoll(c, hasResist ? 50 : (100 - a[0]), [{fighter: c.target, delta: -a[2]}], []);
          if (wantDrop) {
            return allOf('foe', NEG(2))(c, a, kk, id);
          }
        }
      }
      return orElse(always, inflict('foe', A(1), {chance: A(0)}), allOf('foe', NEG(2)))(c, a, kk, id);
    }],
    1000: [always, orElse(always, inflict('foe', A(1), {chance: A(0)}), fixed((c, a) => a[2]))],
    937: [always, orElse(always, inflict('foe', A(1), {chance: A(0)}), priority('foe', A(2), NEG(3)))],
    1033: [always, orElse(always, inflict('foe', A(1), {chance: A(0)}), critTurns(A(2)))],
    1122: [always, orElse(always, allOf('foe', NEG(0)), inflict('foe', A(1)))],
    1111: [always, orElse(always, inflict('foe', A(1), {chance: A(0)}), damageAura(A(2), A(3), true))],
    1035: [always, orElse(always, inflict('foe', A(1), {chance: A(0)}), hitAura('命中附加异常', A(2), a => hitSpec(a, 3), true))],
    1274: [always, inflict('foe', A(1), {chance: A(0), x2: true}), foeDown],
    1424: [always, inflict('foe', A(1), {chance: A(0), x2: true}), selfUp],
    982: [always, inflict('foe', A(1), {chance: (a, c) => a[0] + a[2] * ['atk', 'def', 'spAtk', 'spDef', 'accuracy', 'spd'].filter(s => c.self.stages[s] > 0).length})],
    // random from a fixed list
    176: [always, randomList(176, {chance: A(0)})],
    74: [always, randomList(74, {chance: () => 30})], 75: [always, randomList(75, {chance: () => 30})],
    451: [always, randomList(451, {chance: A(0), count: 1})],
    549: [always, randomList(549, {count: 0})], 851: [always, randomList(851, {count: 0})],
    544: [always, dispelSelf(1, 2, 3)],
    // status conditions
    467: [foeHas(0), fixed((c, a) => a[1])],
    133: [foeIs(3), fixed((c, a) => a[0])], 141: [foeIs(2), fixed((c, a) => a[0])],
    162: [foeStatus, fixed((c, a) => a[0])],
    552: [foeStatus, (c, a) => (roll(c, a[0]) ? fixed((cc, aa) => aa[1])(c, a) : fail(c, '额外伤害'))],
    768: [always, fixed((c, a) => a[0] * statusCount(c))],
    987: [always, fixed((c, a) => a[0] * (has(c.target, engineStatusFromClient(a[1])) ? 2 : 1))],
    1046: [noFoeStatus, pink((c, a) => c.target.maxHp / a[0])],
    993: [always, allOf('self', A(0), {x2: true}), foeHas(1)],
    1168: [always, allOf('self', A(0), {x2: true}), bothStatus],
    957: [always, seq(allOf('foe', NEG(0)), gate(foeHas(1), allOf('self', A(2))))],
    745: [always, (c, a, kk) => h.applyStageVector(c, c.target, a.map(v => (v < 0 ? v * kk : v))), foeStatus],
    414: [always, statOf('foe', A(0), A(1), {x2: true}), foeHas(2)],
    175: [foeStatus, statOf('self', A(0), A(2), {chance: A(1)})],
    495: [foeHas(0), execute(A(1))],
    // auras
    470: [always, hitAura('命中附加异常', A(0), a => hitSpec(a, 1))],
    169: [always, hitAura('命中附加异常', A(0), a => hitSpec(a, 1))],
    729: [always, hitAura('命中附加异常', A(0), a => ({...hitSpec(a, 2), min: a[1]}))],
    592: [always, hitAura('命中附加异常', A(0), a => hitSpec(a, 1), true)],
    915: [clearedRound, hitAura('命中附加异常', A(0), a => hitSpec(a, 1), true)],
  };
  // power / outgoing / priority hooks and the streak-escalating inflicts
  const powerDouble = cond => ({hooks: ['power'], apply(c, a) {
    if (!cond(c, a)) return false;
    c.power *= 2;
    return true;
  }});
  const defs = new Map([
    [609, powerDouble(foeHas(0))], [96, powerDouble(foeIs(3))], [97, powerDouble(foeIs(2))],
    [168, powerDouble(foeIs(8))], [500, powerDouble(foeIs(7))],
    [769, {hooks: ['outgoing'], apply(c, a) {
      if (foeStatus(c)) return false;
      return applyOutgoingAmp(c, a[0], {extra: true});
    }}],
    [1002, {hooks: ['priority'], apply(c) {
      if (!foeStatus(c)) return false;
      c.priorityAdd += 1;
      return true;
    }}],
    [958, {hooks: ['priority'], apply(c, a) {
      if (!foeHas(0)(c, a)) return false;
      c.priorityAdd += a[1];
      return true;
    }}],
  ]);
  // 782 / 181: chance rises per consecutive use (effect 9's moveStreak), capped at a3
  for (const id of [782, 181]) {
    defs.set(id, {hooks: ['onUse', 'afterAttack'], apply(c, a) {
      if (c.hook === 'onUse') return bumpStreak(c);
      const chance = Math.min(a[3], a[0] + (streakCount(c) - 1) * a[2]);
      if (!rollStatusChance(c, chance)) return fail(c, statusLabel(engineStatusFromClient(a[1])));
      return putStatus(c, 'foe', engineStatusFromClient(a[1]));
    }});
  }
  return {T, defs};
}
