// Meta Batch 11A Core-4 skill SideEffects (35 missing effects):
// #4444 百罗鬼帝 (10): 2473, 800, 2367, 2470, 2471, 2377, 726, 2469, 2472, 1843
// #4258 环·源 (7): 716, 1717, 1295, 1718, 2566, 2565, 2240
// #4644 克雷弗德 (12): 2149, 1876, 2150, 2151, 2152, 1747, 1600, 2155, 2153, 2154, 1563, 1444
// #4921 天堂极龙兽 (6): 2226, 1688, 2144, 2524, 1294, 1799
import {SPEC_OP_PHASES, registerSpecOps} from '../kernel/spec-op-registry.mjs';
import {reverseStatDowns} from '../kernel/stage-pipeline.mjs';
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  applyOutgoingAmp,
  breakShield,
  clearMoveSlotsPp,
  clearStageSign,
  hasStatDown,
  hasStatUp,
  isBenchProtected,
} from './ops.mjs';
import {STATUS_DEFS, applyStatusResult, engineStatusFromClient,
  clearStatuses,
} from '../statuses.mjs';
import {grantImmuneStatusCharges, procStatUpClearedAuras} from './meta-batch1.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {consumeEffectCharge, hasLockStatUp, isActiveEffect} from './spec-op-handlers.mjs';
import {RANDOM_STATUS_IDS} from './meta-batch7a.mjs';
import {effectiveMaxHpOf} from './ops.mjs';
import {
  activateSishaGuiling,
  bailuoAddMissingGhostMark,
  bailuoConsumeAllGhostMarks,
  huanyuanHasExecImmunityThisTurn,
  keleifudeConstructCount,
  keleifudeGrantConstruct,
  keleifudeHasConstruct,
  keleifudeTriggerExtraAction,
} from '../traits/meta-ops-b11a.mjs';

export const META_BATCH11A_SHAPES = {
  // #4444 百罗鬼帝 (10)
  2473: '',
  800: 'ttn',
  2367: 'dtf',
  2470: '',
  2471: 'cDD',
  2377: 'n',
  726: 't',
  2469: '',
  2472: '',
  1843: 'ncD',
  // #4258 环·源 (7)
  716: 'tn',
  1717: 'ttn',
  1295: 't',
  1718: 'pp',
  2566: '',
  2565: '',
  2240: 'p',
  // #4644 克雷弗德 (12)
  2149: '',
  1876: 'n',
  2150: '',
  2151: '',
  2152: '',
  1747: 'n',
  1600: 'cDttcD',
  2155: '',
  2153: '',
  2154: '',
  1563: 'nnn',
  1444: '',
  // #4921 天堂极龙兽 (6)
  2226: 'n',
  1688: 'fcD',
  2144: 't',
  2524: '',
  1294: '',
  1799: 'cDn',
};

export const META_BATCH11A_ARG_SPEC = Object.fromEntries(
  Object.entries(META_BATCH11A_SHAPES).map(([id, shape]) => [Number(id), {count: shape.length, shape}]),
);

const eng = idx => engineStatusFromClient(idx);
const isMovedFirst = c => (c.turnIndex != null ? c.turnIndex === 0 : c.movedFirst === true);
const isMovedLast = c => (c.turnIndex != null ? c.turnIndex > 0 : c.movedFirst === false);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function resolveSelfSide(c) {
  if (c.side === 0 || c.side === 1) return c.side;
  const idx = c.state?.fighters?.indexOf(c.self) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(c.state?.teams)) {
    for (let s = 0; s < 2; s++) if (c.state.teams[s]?.includes(c.self)) return s;
  }
  return -1;
}

function resolveFoeSide(c) {
  if (c.targetSide === 0 || c.targetSide === 1) return c.targetSide;
  if (c.side === 0) return 1;
  if (c.side === 1) return 0;
  const selfSide = resolveSelfSide(c);
  if (selfSide === 0) return 1;
  if (selfSide === 1) return 0;
  const idx = c.state?.fighters?.indexOf(c.target) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(c.state?.teams)) {
    for (let s = 0; s < 2; s++) if (c.state.teams[s]?.includes(c.target)) return s;
  }
  return -1;
}

function sampleWithoutReplacement(items, count, rng = Math.random) {
  if (!Array.isArray(items) || count <= 0) return [];
  if (count >= items.length) return [...items];
  const pool = [...items];
  const out = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.floor(rng() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function applyFixedDmg(c, target, amount) {
  const raw = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || raw <= 0) return 0;
  if (typeof c.damage === 'function' && typeof c.applyPink === 'function') {
    return applyChanneledDamage(c, target, raw, 'fixed');
  }
  if (typeof c.damage === 'function') {
    return c.damage(target, raw, {channel: 'fixed', source: c.self});
  }
  const dealt = Math.min(target.hp, raw);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function applyPercentDmg(c, target, amount) {
  const raw = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || raw <= 0) return 0;
  if (typeof c.damage === 'function' && typeof c.applyPink === 'function') {
    return applyChanneledDamage(c, target, raw, 'percent');
  }
  if (typeof c.damage === 'function') {
    return c.damage(target, raw, {channel: 'percent', source: c.self});
  }
  const dealt = Math.min(target.hp, raw);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function drainPercent(h, c, target, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return {removed: 0, gained: 0};
  if (h?.skillDrain) {
    const res = h.skillDrain(c, target, amt, 'percent');
    h.logDrain?.(c, res.removed, res.gained);
    return res;
  }
  const removed = applyPercentDmg(c, target, amt);
  const gained = h?.skillHeal ? h.skillHeal(c, c.self, amt) : (c.heal ? c.heal(c.self, amt) : 0);
  c.log?.(`${c.self?.name ?? '自身'} 吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return {removed, gained};
}

const FALLBACK_HELPERS = {
  grantTurn(fighter, id, turns, fields = {}) {
    if (!fighter) return null;
    const effect = {
      id,
      kind: 'turn',
      turns,
      hits: fields.hits ?? null,
      shield: null,
      bind: fields.bind ?? 'self',
    };
    if (turns == null || fields.countBased) effect.countBased = true;
    if (fields.delay) effect.delay = fields.delay;
    if (fields.gate) effect.gate = fields.gate;
    if (fields.born != null) effect.born = fields.born;
    if (fields.reflectStatus) effect.reflectStatus = true;
    if (fields.spec) effect.spec = fields.spec;
    if (!Array.isArray(fighter.effects)) fighter.effects = [];
    fighter.effects = fighter.effects.filter(
      e => !(e.id === id && (!effect.spec?.op || e.spec?.op === effect.spec.op)),
    );
    fighter.effects.push(effect);
    return effect;
  },
  buffAll(c, delta, fighter = c.self) {
    if (!fighter || !Number.isInteger(delta) || delta === 0) return false;
    if (delta < 0 && ((c.canStage && !c.canStage(fighter, delta)) || c.blocksStatDown?.(fighter))) {
      c.log?.(`${fighter.name} 免疫能力下降，全属性变化未生效`);
      return false;
    }
    if (delta > 0 && c.canStage && !c.canStage(fighter, delta)) {
      c.log?.(`${fighter.name} 无法进行能力提升，全属性变化未生效`);
      return false;
    }
    let changed = false;
    for (const k of STAT_KEYS) {
      const before = fighter.stages?.[k] ?? 0;
      changed = addStage(fighter, k, delta) !== before || changed;
    }
    c.log?.(`${fighter.name} 全属性变化 ${delta > 0 ? '+' : ''}${delta}`);
    return changed;
  },
  skillHeal(c, fighter, amount) {
    const raw = Math.max(0, Math.floor(amount));
    if (!fighter || raw <= 0) return 0;
    if (typeof c.heal === 'function') return c.heal(fighter, raw);
    const cap = effectiveMaxHpOf(fighter);
    const before = fighter.hp;
    fighter.hp = Math.min(cap, fighter.hp + raw);
    return fighter.hp - before;
  },
};

function grantTurnEffect(h, fighter, id, turns, fields = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, fields);
  return FALLBACK_HELPERS.grantTurn(fighter, id, turns, fields);
}

// ==================== 运行时消费钩子 ====================

/** 1600 (协议IV·解): 触发后 watchT 回合内对手主动切换精灵，当回合开始后 chance% 令对手陷入 status。 */
export function consumeKeleifude1600SwitchWatch(state, switchedSide, log = null, random = Math.random) {
  const watch = state?.keleifude1600Watch?.[switchedSide];
  if (!watch) return false;
  const round = state?.round ?? 0;
  if (watch.expireRound != null && round > watch.expireRound) {
    delete state.keleifude1600Watch[switchedSide];
    return false;
  }
  const victim = state.fighters?.[switchedSide];
  const source = state.fighters?.[1 - switchedSide] ?? null;
  if (!victim || victim.hp <= 0) return false;

  const isCtx = log && typeof log === 'object';
  const effLog = isCtx ? log.log : log;
  const effRng = isCtx ? (log.random ?? Math.random) : (random ?? Math.random);
  const blocksStatus = isCtx ? log.blocksStatus : null;

  const chance = watch.chance ?? 100;
  if (chance < 100 && effRng() * 100 >= chance) return false;
  const sid = eng(watch.status ?? 0);
  if (sid == null) return false;
  if (blocksStatus?.(victim, sid)) {
    effLog?.(`${victim.name} 免疫异常，${STATUS_DEFS[sid]?.name ?? sid}未生效`);
    return false;
  }
  const res = applyStatusResult(victim, sid, null, effLog, source, effRng);
  return Boolean(res?.succeeded);
}

/** 726 (狂怒湮灭破 / 蔑天行·戾杀): 对手先出手使用攻击技能时令其无效。 */
export function consumeNullFoeFirstAttack(defender, attacker, move, attackerMovedFirst, log = null) {
  if (!defender?.effects?.length || !attackerMovedFirst) return false;
  if (move && ![1, 2].includes(Number(move.Category ?? move.category))) return false;
  const fx = defender.effects.find(e => isActiveEffect(e) && e.spec?.op === 'nullFoeFirstAttack');
  if (!fx) return false;
  log?.(`${defender.name} 触发先手攻封，${attacker?.name ?? '对手'}先手使用的「${move?.Name ?? '攻击技能'}」无效`);
  return true;
}

/** 1717 (孤虹流星): 对手使用属性技后，下 debuffTurns 回合造成的攻击伤害减少 reduceFlat 点。 */
export function consumeFoeAtkFlatReduce(attacker, amount, log = null) {
  const effLog = typeof amount === 'function' ? amount : log;
  const hasAmount = typeof amount === 'number';
  let totalReduce = 0;
  for (const fx of attacker?.effects || []) {
    if (isActiveEffect(fx) && fx.spec?.op === 'foeAtkFlatReduce') {
      totalReduce += Math.max(0, fx.spec.reduceFlat ?? 0);
    }
  }
  if (!hasAmount) return totalReduce;
  if (!(totalReduce > 0) || !(amount > 0)) return amount;
  const reduced = Math.max(0, amount - totalReduce);
  effLog?.(`${attacker.name} 受「孤虹流星」影响，本次攻击伤害减少 ${totalReduce} 点`);
  return reduced;
}

/** 800 (暴君降临 / 冥灾鬼烙): 对手使用属性技后，下 capTurns 回合造成的伤害上限为 capVal。 */
export function consumeFoeAtkCap(attacker, amount, log = null) {
  const effLog = typeof amount === 'function' ? amount : log;
  const hasAmount = typeof amount === 'number';
  let minCap = null;
  for (const fx of attacker?.effects || []) {
    if (isActiveEffect(fx) && fx.spec?.op === 'foeAtkCap' && typeof fx.spec.cap === 'number') {
      minCap = minCap == null ? fx.spec.cap : Math.min(minCap, fx.spec.cap);
    }
  }
  if (!hasAmount) return minCap;
  if (minCap == null || !(amount > minCap)) return amount;
  effLog?.(`${attacker.name} 受「冥灾鬼烙」压制，本次伤害上限为 ${minCap} 点`);
  return minCap;
}

/** 1876 (协议I·激): 令对手下 hits 次使用的任意技能无效。 */
export function consumeBlockAnySkill(actor, move = null, log = null) {
  if (!actor?.effects?.length) return false;
  if (move && (move.switch != null || move.item != null)) return false;
  const fx = actor.effects.find(e => isActiveEffect(e) && e.spec?.op === 'blockAnySkill');
  if (!fx) return false;
  consumeEffectCharge(actor, fx);
  log?.(`${actor.name} 受「协议I·激」封锁，本次使用的「${move?.Name ?? '技能'}」无效`);
  return true;
}

/** 次数型受攻倍率：减伤可以被穿透，易伤仍生效。 */
export function consumeIncomingHalfHit(defender, amount, log = null, bypassReduce = false) {
  const effLog = typeof amount === 'function' ? amount : log;
  const hasAmount = typeof amount === 'number';
  let factor = 1;
  for (const fx of defender?.effects ?? []) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'incomingMul' || (fx.hits == null && fx.spec.left == null)) continue;
    const pct = fx.spec.pct;
    if (!pct || (bypassReduce && pct < 0)) continue;
    consumeEffectCharge(defender, fx);
    factor *= Math.max(0, 1 + pct / 100);
    effLog?.(`${defender.name} 本次受到的攻击伤害${pct > 0 ? '提升' : '减少'} ${Math.abs(pct)}%`);
  }
  if (!hasAmount) return factor;
  return Math.max(0, Math.floor(amount * factor));
}

// ==================== 回合类 spec.op 执行器 ====================

/**
 * 统一执行 Batch 11A 挂载的回合类 spec.op：
 * - `onFoeStatusCapDmg` (800)
 * - `onFoeAttackZeroPp` (716)
 * - `onFoeStatusReduceAtkFlat` (1717)
 * - `endTurnDrainThird` (1294)
 */
export function runMetaBatch11ASpecOp(spec, ctx, h = null) {
  if (!spec?.op || !ctx) return false;
  const self = ctx.self;
  const target = ctx.target ?? ctx.foe;
  const log = ctx.log ?? (() => {});
  const random = ctx.random ?? Math.random;
  const safeCtx = {...ctx, self, target, foe: target, log, random};

  switch (spec.op) {
    case 'onFoeStatusCapDmg': {
      if (!target || target.hp <= 0) return false;
      const capTurns = spec.capTurns ?? 2;
      const capVal = spec.capVal ?? 250;
      grantTurnEffect(h, target, 80001, capTurns, {
        delay: 1,
        bind: 'foe',
        spec: {op: 'foeAtkCap', cap: capVal},
      });
      log(`${self?.name ?? '百罗鬼帝'} 触发伤害上限压制，${target.name} 下 ${capTurns} 回合造成的伤害无法超过 ${capVal} 点`);
      return true;
    }

    case 'onFoeAttackZeroPp': {
      if (!target || target.hp <= 0) return false;
      const count = Math.max(1, spec.count ?? 1);
      const avail = (target.moves || []).filter(sl => sl && sl.pp > 0);
      if (!avail.length) return false;
      const picked = sampleWithoutReplacement(avail, Math.min(count, avail.length), random);
      const changed = clearMoveSlotsPp(target, picked, safeCtx);
      if (changed) {
        log(`${self?.name ?? '环·源'} 触发攻击反制，令 ${target.name} 随机 ${picked.length} 项技能 PP 归零`);
      }
      return changed;
    }

    case 'onFoeStatusReduceAtkFlat': {
      if (!target || target.hp <= 0) return false;
      const debuffTurns = spec.debuffTurns ?? 2;
      const reduceFlat = spec.reduceFlat ?? 300;
      grantTurnEffect(h, target, 171701, debuffTurns, {
        delay: 1,
        bind: 'foe',
        spec: {op: 'foeAtkFlatReduce', reduceFlat},
      });
      log(`${self?.name ?? '环·源'} 触发「孤虹流星」，${target.name} 下 ${debuffTurns} 回合造成的攻击伤害减少 ${reduceFlat} 点`);
      return true;
    }

    case 'endTurnDrainThird': {
      if (!self || self.hp <= 0 || !target || target.hp <= 0) return false;
      const round = ctx.state?.round ?? ctx.round;
      if (round != null && spec.lastFiredRound === round) return false;
      if (round != null) spec.lastFiredRound = round;
      const denom = Math.max(1, spec.denom ?? 3);
      const amt = Math.floor((target.maxHp ?? 0) / denom);
      if (amt <= 0) return false;
      const {removed, gained} = drainPercent(h, safeCtx, target, amt);
      return removed > 0 || gained > 0;
    }

    default:
      return false;
  }
}

// ==================== 35 个技能副作用构建 ====================

export function buildMetaBatch11A(h = FALLBACK_HELPERS) {
  const after = (apply, label) => (label ? {hooks: ['afterAttack'], label, apply} : {hooks: ['afterAttack'], apply});
  const skillFx = (apply, label) => (label ? {hooks: ['skillEffect'], label, apply} : {hooks: ['skillEffect'], apply});
  const pow = apply => ({hooks: ['power'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});

  return {
    // ==================== #4444 百罗鬼帝 (10) ====================

    // 2473 (尸走魂嚎 []): 己方每阵亡1只精灵，每次在场限1次，获得1种自身没有的鬼祰
    2473: after((c) => {
      if (!c.self || c.self.hp <= 0) return false;
      const ts = ensureTs(c.self);
      if (ts.bailuo2473Used) return false;
      const mySide = resolveSelfSide(c);
      let deadCount = 0;
      if (mySide >= 0 && Array.isArray(c.state?.teams?.[mySide])) {
        deadCount = c.state.teams[mySide].filter(m => m && m.hp <= 0).length;
      }
      if (deadCount <= 0) return false;
      ts.bailuo2473Used = true;
      let gained = 0;
      for (let i = 0; i < deadCount; i++) {
        const kind = bailuoAddMissingGhostMark(c.self, c.state ?? null, c.log);
        if (!kind) break;
        gained += 1;
      }
      return gained > 0;
    }),

    // 800 (暴君降临 / 冥灾鬼烙 [turns, capTurns, capVal]): {0}回合内对手用属性技则下{1}回合造成伤害上限{2}
    800: after((c, a) => {
      h.grantTurn(c.self, 800, a[0], {
        spec: {op: 'onFoeStatusCapDmg', capTurns: a[1], capVal: a[2]},
      });
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合属性技伤害压制（触发后对手下 ${a[1]} 回合伤害上限 ${a[2]}）`);
      return true;
    }, '伤害上限压制'),

    // 2367 (血海行傀 [delta, noSwitchTurns, healDenom]): 全属性+delta(双异常翻倍)，解敌异常+禁切，解己异常+全队存活回1/healDenom
    2367: after((c, a) => {
      const selfHasSt = (c.self?.statuses?.length ?? 0) > 0;
      const foeHasSt = (c.target?.statuses?.length ?? 0) > 0;
      const mult = (selfHasSt && foeHasSt) ? 2 : 1;
      let changed = h.buffAll(c, a[0] * mult, c.self);

      if (foeHasSt && c.target) {
        clearStatuses(c.target, c);
        h.grantTurn(c.target, 2367, a[1], {bind: 'foe', spec: {op: 'switchBlock'}});
        c.log?.(`${c.self.name} 解除 ${c.target.name} 全部异常状态，令其 ${a[1]} 回合内无法主动切换精灵`);
        changed = true;
      }
      if (selfHasSt && c.self) {
        clearStatuses(c.self, c);
        const denom = Math.max(1, a[2]);
        const mySide = resolveSelfSide(c);
        const allies = (mySide >= 0 && Array.isArray(c.state?.teams?.[mySide]))
          ? c.state.teams[mySide]
          : [c.self];
        let healedCount = 0;
        for (const m of allies) {
          if (!m || m.hp <= 0) continue;
          const amt = Math.floor((m.maxHp ?? 0) / denom);
          if (amt <= 0) continue;
          if (m === c.self) {
            h.skillHeal(c, m, amt);
          } else {
            const cap = effectiveMaxHpOf(m);
            m.hp = Math.min(cap, m.hp + amt);
          }
          healedCount += 1;
        }
        c.log?.(`${c.self.name} 解除自身全部异常状态，为己方 ${healedCount} 只存活精灵恢复最大体力的 1/${denom}`);
        changed = true;
      }
      return changed;
    }),

    // 2470 (蔑天行·残虐 []): 自身有能力下降则清除自身能力下降；否则消除对手能力提升
    2470: after((c) => {
      if (c.self && hasStatDown(c.self)) {
        const ok = clearStageSign(c.self, 'down');
        if (ok) c.log?.(`${c.self.name} 解除了自身的能力下降状态`);
        return ok;
      }
      if (!c.target || !hasStatUp(c.target) || c.blocksClearStatUp?.(c.target) || hasLockStatUp(c.target)) {
        return false;
      }
      const count = STAT_KEYS.filter(k => (c.target.stages?.[k] ?? 0) > 0).length;
      if (!clearStageSign(c.target, 'up')) return false;
      c.log?.(`${c.self.name} 消除了 ${c.target.name} 的能力提升状态`);
      procStatUpClearedAuras(c.target, c.self, count, c);
      return true;
    }),

    // 2471 (蔑天行·残虐 [chance, foeSt, selfSt]): chance%令对手进入foeSt(31=臣服)，未触发则消对手回合并令自身进入selfSt(14=狂暴)
    // 技效时完成控场/断回合（伤害前）；若未触发，自身狂暴延后到 afterAttack 挂上避免当次即翻倍。
    2471: {
      hooks: ['skillEffect', 'afterAttack'],
      apply(c, a) {
        if (c.hook === 'skillEffect') {
          const foeSid = eng(a[1]);
          const inflicted = Boolean(foeSid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', foeSid, null));
          c.self._inflicted2471 = inflicted;
          if (inflicted) return true;
          if (c.target && typeof c.clearRound === 'function') {
            const res = c.clearRound(c.target);
            if ((res?.cleared ?? 0) > 0) c.log?.(`${c.self.name} 消除了 ${c.target.name} 的回合类效果`);
          }
          return true;
        }
        const inflicted = c.self._inflicted2471 === true;
        delete c.self._inflicted2471;
        if (inflicted) return false;
        const selfSid = eng(a[2]);
        if (selfSid) putStatus(c, 'self', selfSid, null);
        return true;
      },
    },

    // 2377 (蔑天行·残虐 [perStat]): 对手每有1项能力等级<0，威力+perStat
    2377: pow((c, a) => {
      const count = STAT_KEYS.filter(k => (c.target?.stages?.[k] ?? 0) < 0).length;
      if (count <= 0) return false;
      c.power += count * a[0];
      return true;
    }),

    // 726 (狂怒湮灭破 / 蔑天行·戾杀 [turns]): 下{0}回合若对手先出手，则令对手当回合攻击技能无效
    726: after((c, a) => {
      h.grantTurn(c.self, 726, a[0], {delay: 1, spec: {op: 'nullFoeFirstAttack'}});
      c.log?.(`${c.self.name} 下 ${a[0]} 回合若对手先出手，则令对手当回合使用的攻击技能无效`);
      return true;
    }, '先手攻封'),

    // 2469 (蔑天行·戾杀 []): 消耗全部鬼祰，每道回最大体力1/4与全技能1PP，达4道开启4回合四杀鬼囹
    2469: after((c) => {
      const count = bailuoConsumeAllGhostMarks(c.self, c.state ?? null, c.log);
      if (count <= 0) return false;
      const healAmt = Math.floor(((c.self.maxHp ?? 0) * count) / 4);
      if (healAmt > 0) h.skillHeal(c, c.self, healAmt);
      for (const sl of c.self.moves || []) {
        if (!sl || typeof sl.pp !== 'number') continue;
        const cap = sl.maxPp ?? sl.MaxPP ?? sl.pp;
        sl.pp = Math.min(cap, sl.pp + count);
      }
      c.log?.(`${c.self.name} 消耗 ${count} 道鬼祰，恢复最大体力 ${count}/4 与全技能 ${count} 点 PP`);
      if (count >= 4) {
        activateSishaGuiling(c.state, 4, c.log);
      }
      return true;
    }),

    // 2472 (蔑天行·戾杀 []): 对敌方所有存活精灵附加 4 * 4^misses（上限自身最大体力）固伤，未受伤数累加至 bailuo2472Misses
    2472: after((c) => {
      if (!c.self) return false;
      const ts = ensureTs(c.self);
      const misses = ts.bailuo2472Misses || 0;
      const dmg = Math.min(c.self.maxHp ?? 0, 4 * (4 ** Math.min(misses, 10)));
      const foeSide = resolveFoeSide(c);
      const teamList = (foeSide >= 0 && Array.isArray(c.state?.teams?.[foeSide]))
        ? c.state.teams[foeSide]
        : (c.target ? [c.target] : []);
      const aliveFoes = teamList.filter(m => m && m.hp > 0);
      if (!aliveFoes.length) return false;

      let thisMisses = 0;
      let totalDealt = 0;
      for (const m of aliveFoes) {
        const isBench = m !== c.target;
        let dealt = 0;
        if (isBench && foeSide >= 0 && isBenchProtected(c.state, foeSide, { channel: 'hp', benchFighter: m })) {
          dealt = 0;
        } else {
          dealt = applyFixedDmg(c, m, dmg);
        }
        if (dealt <= 0) thisMisses += 1;
        else totalDealt += dealt;
      }
      if (thisMisses > 0) {
        ts.bailuo2472Misses = misses + thisMisses;
      }
      c.log?.(`${c.self.name}「蔑天行·戾杀」对敌方全体附加 ${dmg} 点固定伤害（未受伤 ${thisMisses} 只，累计未受伤 ${ts.bailuo2472Misses || 0}）`);
      return totalDealt > 0 || thisMisses > 0;
    }),

    // 1843 (蔑天行·戾杀 [thresh, chance, st]): 造成伤害 > thresh 时 chance% 令对手进入 st(6=害怕)
    1843: after((c, a) => {
      if (!((c.dealt ?? 0) > a[0])) return false;
      const sid = eng(a[2]);
      if (!sid || !rollStatusChance(c, a[1])) return false;
      return putStatus(c, 'foe', sid, null);
    }),

    // ==================== #4258 环·源 (7) ====================

    // 716 (钢魂肃杀 / 孤虹流星 [turns, count]): {0}回合内对手用攻击技则随机{1}个有PP技能归0
    716: after((c, a) => {
      h.grantTurn(c.self, 716, a[0], {spec: {op: 'onFoeAttackZeroPp', count: a[1]}});
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合攻击清PP光环（对手使用攻击技时随机 ${a[1]} 项技能 PP 归零）`);
      return true;
    }, '攻击清PP'),

    // 1717 (孤虹流星 [turns, debuffTurns, reduceFlat]): {0}回合内对手用属性技则下{1}回合攻击伤害减少{2}点
    1717: after((c, a) => {
      h.grantTurn(c.self, 1717, a[0], {
        spec: {op: 'onFoeStatusReduceAtkFlat', debuffTurns: a[1], reduceFlat: a[2]},
      });
      c.log?.(`${c.self.name} 获得 ${a[0]} 回合属性技减伤压制（触发后对手下 ${a[1]} 回合攻击伤害减少 ${a[2]} 点）`);
      return true;
    }, '属性减攻'),

    // 1295 (零·神庭轰坠 [turns]): 先出手时挂 turns 回合 191 免疫并反弹异常状态
    1295: after((c, a) => {
      if (!isMovedFirst(c)) return false;
      h.grantTurn(c.self, 191, a[0], {reflectStatus: true, spec: {op: 'reflectStatus'}});
      c.log?.(`${c.self.name} 先出手，获得 ${a[0]} 回合免疫并反弹异常状态`);
      return true;
    }),

    // 1718 (零·神庭轰坠 [pct, extraPct]): 后出手时增伤 pct%，对手体力高于自身再 +extraPct%
    1718: out((c, a) => {
      if (!isMovedLast(c)) return false;
      const total = a[0] + ((c.target?.hp ?? 0) > (c.self?.hp ?? 0) ? a[1] : 0);
      return applyOutgoingAmp(c, total);
    }),

    // 2565 (源·神庭轰坠 []): 若自身有能力下降，将每项下降值转为等量提升(-2 -> +2)；否则消除对手回合类效果
    2565: skillFx((c) => {
      const uncond = (c.move?.SideEffect || []).includes(2566)
        && huanyuanHasExecImmunityThisTurn(c.self, c.state);
      let changed = false;
      if (c.self && hasStatDown(c.self)) {
        changed = reverseStatDowns(c, c.self, { respectLock: true, checkCanUp: true, zeroIfCannotUp: true }).changed;
        if (changed) c.log?.(`${c.self.name} 将自身能力下降转为等量能力提升`);
        if (!uncond) return changed;
      }
      if (c.target && typeof c.clearRound === 'function') {
        const res = c.clearRound(c.target);
        if ((res?.cleared ?? 0) > 0) {
          c.log?.(`${c.self.name} 消除了 ${c.target.name} 的回合类效果`);
          changed = true;
        }
      }
      return changed;
    }),

    // 2240 (源·神庭轰坠 [pct]): 解除自身异常并提升威力 pct%；含 2566 且本回合有执行者伤害免疫时无条件提升威力
    2240: pow((c, a) => {
      const hadStatus = (c.self?.statuses?.length ?? 0) > 0;
      const uncond = (c.move?.SideEffect || []).includes(2566)
        && huanyuanHasExecImmunityThisTurn(c.self, c.state);
      if (hadStatus) {
        clearStatuses(c.self, c);
        c.log?.(`${c.self.name} 解除了自身全部异常状态`);
      }
      if (hadStatus || uncond) {
        c.power = Math.round((c.power ?? 0) * (1 + a[0] / 100));
        c.log?.(`${c.self.name} 本次攻击威力提升 ${a[0]}%`);
        return true;
      }
      return false;
    }),

    // 2566 (源·神庭轰坠 []): 额外拥有 35288 零·神庭轰坠效果；本回合有执行者伤害免疫时取消触发条件
    2566: {
      hooks: ['power', 'outgoing', 'afterAttack'],
      apply(c) {
        const uncond = huanyuanHasExecImmunityThisTurn(c.self, c.state);
        if (c.hook === 'power') {
          c.ignoreFoeUp = true;
          return true;
        }
        if (c.hook === 'outgoing') {
          if (!uncond && !isMovedLast(c)) return false;
          const pct = 100 + ((uncond || (c.target?.hp ?? 0) > (c.self?.hp ?? 0)) ? 50 : 0);
          return applyOutgoingAmp(c, pct);
        }
        // afterAttack
        let changed = false;
        if (uncond || isMovedFirst(c)) {
          h.grantTurn(c.self, 191, 2, {reflectStatus: true, spec: {op: 'reflectStatus'}});
          c.log?.(`${c.self.name} 获得 2 回合免疫并反弹异常状态`);
          changed = true;
        }
        if (c.target) {
          const raw = Math.floor((c.target.maxHp ?? 0) / 3);
          if (raw > 0) {
            const dealt = c.target.hp > 0 ? applyPercentDmg(c, c.target, raw) : 0;
            if (dealt > 0) {
              c.log?.(`${c.self.name}「源·神庭轰坠」对 ${c.target.name} 附加 ${dealt} 点百分比伤害`);
              changed = true;
            }
            if ((uncond || c.target.hp > 0) && c.self?.hp > 0) {
              const healAmt = dealt > 0 ? dealt : raw;
              const gained = h.skillHeal(c, c.self, healAmt);
              c.log?.(`${c.self.name} 恢复 ${gained} 点体力`);
              changed = true;
            }
          }
        }
        return changed;
      },
    },

    // ==================== #4644 克雷弗德 (12) ====================

    // 2149 (协议I·激 []): 构造I：先出手时消除对手回合类效果并获得构造1
    2149: skillFx((c) => {
      if (!isMovedFirst(c)) return false;
      if (c.target && typeof c.clearRound === 'function') {
        const res = c.clearRound(c.target);
        if ((res?.cleared ?? 0) > 0) c.log?.(`${c.self.name} 构造I消除了 ${c.target.name} 的回合类效果`);
      }
      keleifudeGrantConstruct(c.self, 1, c.log);
      return true;
    }),

    // 1876 (协议I·激 [hits]): 反馈自身能力下降给对手，成功则对手下 hits 次技能无效，失败则解除自身能力下降
    1876: after((c, a) => {
      if (!c.self || !hasStatDown(c.self)) return false;
      const drops = {};
      for (const k of STAT_KEYS) {
        if ((c.self.stages?.[k] ?? 0) < 0) drops[k] = c.self.stages[k];
      }
      const foeCanDrop = Boolean(
        c.target && c.target.hp > 0
        && (!c.canStage || c.canStage(c.target, -1))
        && !c.blocksStatDown?.(c.target),
      );
      if (foeCanDrop) {
        for (const [k, negVal] of Object.entries(drops)) {
          addStage(c.target, k, negVal);
        }
        clearStageSign(c.self, 'down');
        h.grantTurn(c.target, 1876, null, {
          countBased: true,
          bind: 'foe',
          spec: {op: 'blockAnySkill', left: a[0]},
        });
        c.log?.(`${c.self.name} 将能力下降反馈给 ${c.target.name}，令其下 ${a[0]} 次使用的技能无效`);
        return true;
      }
      clearStageSign(c.self, 'down');
      c.log?.(`${c.self.name} 反馈能力下降失败，解除了自身能力下降状态`);
      return true;
    }),

    // 2150 (协议II·限 []): 构造II：先出手时自身获得1次受攻伤害-50%并获得构造2
    2150: after((c) => {
      if (!isMovedFirst(c)) return false;
      h.grantTurn(c.self, 2150, null, {hits: 1, countBased: true, spec: {op: 'incomingMul', pct: -50}});
      c.log?.(`${c.self.name} 构造II生效，下 1 次受到的攻击伤害减少 50%`);
      keleifudeGrantConstruct(c.self, 2, c.log);
      return true;
    }),

    // 2151 (协议III·维 []): 构造III：先出手时返还本次技能消耗的1点PP并获得构造3
    2151: after((c) => {
      if (!isMovedFirst(c)) return false;
      const slot = c.slot ?? (c.self?.moves || []).find(m => m && m.id === c.move?.ID);
      if (slot && typeof slot.pp === 'number') {
        slot._ppRefunded = (slot._ppRefunded ?? 0) + 1;
      }
      c.log?.(`${c.self.name} 构造III生效，返还本次技能消耗的 1 点 PP`);
      keleifudeGrantConstruct(c.self, 3, c.log);
      return true;
    }),

    // 2152 (协议IV·解 []): 构造IV：先出手时攻击伤害+50%并获得构造4
    2152: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c) {
        if (!isMovedFirst(c)) return false;
        if (c.hook === 'outgoing') return applyOutgoingAmp(c, 50);
        keleifudeGrantConstruct(c.self, 4, c.log);
        return true;
      },
    },

    // 1747 (协议IV·解 [charges]): 消除对手回合类效果，成功则免疫下 charges 次异常状态
    1747: skillFx((c, a) => {
      if (!c.target || typeof c.clearRound !== 'function') return false;
      const res = c.clearRound(c.target);
      if (!((res?.cleared ?? 0) > 0)) return false;
      c.log?.(`${c.self.name} 消除了 ${c.target.name} 的回合类效果`);
      return grantImmuneStatusCharges(h, c, c.self, 1747, a[0]);
    }),

    // 1600 (协议IV·解 [c1, s1, critT, watchT, c2, s2]): c1%令对手s1，触发则watchT回合内切人c2%令对手s2；未触发则下critT回合必暴
    1600: after((c, a) => {
      const sid1 = eng(a[1]);
      const inflicted = Boolean(sid1 && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid1, null));
      if (inflicted) {
        const foeSide = resolveFoeSide(c);
        if (c.state && foeSide >= 0) {
          if (!c.state.keleifude1600Watch) c.state.keleifude1600Watch = {};
          const round = c.state.round ?? c.round ?? 0;
          c.state.keleifude1600Watch[foeSide] = {
            expireRound: round + a[3],
            chance: a[4],
            status: a[5],
          };
          c.log?.(`${c.self.name} 触发切换监控，${a[3]} 回合内对手主动切换精灵时 ${a[4]}% 陷入异常`);
        }
        return true;
      }
      if (typeof c.grantMustCrit === 'function') {
        c.grantMustCrit(c.self, {turns: a[2], next: true});
      } else if (c.self) {
        c.self.mustCritTurns = Math.max(c.self.mustCritTurns || 0, a[2] + 1);
        c.log?.(`${c.self.name} 异常未触发，下 ${a[2]} 回合攻击必定致命一击`);
      }
      return true;
    }),

    // 2155 (超越式·变革律 []): 构造数<2时先制-1并吸取对手最大体力1/3；>=2时无视自身能力下降与对手能力提升
    2155: {
      hooks: ['priority', 'power', 'afterAttack'],
      apply(c) {
        const cnt = keleifudeConstructCount(c.self);
        if (c.hook === 'priority') {
          if (cnt < 2) {
            c.priorityAdd = (c.priorityAdd ?? 0) - 1;
            return true;
          }
          return false;
        }
        if (c.hook === 'power') {
          if (cnt >= 2) {
            c.ignoreSelfDown = true;
            c.ignoreFoeUp = true;
            return true;
          }
          return false;
        }
        if (cnt < 2 && c.target && c.target.hp > 0) {
          const amt = Math.floor((c.target.maxHp ?? 0) / 3);
          const {removed, gained} = drainPercent(h, c, c.target, amt);
          return removed > 0 || gained > 0;
        }
        return false;
      },
    },

    // 2153 (超越式·变革律 []): 继承本次在场已生效构造并取消先出手要求
    2153: {
      hooks: ['outgoing', 'skillEffect'],
      apply(c) {
        if (c.hook === 'outgoing') {
          if (keleifudeHasConstruct(c.self, 4)) return applyOutgoingAmp(c, 50);
          return false;
        }
        let fired = false;
        if (keleifudeHasConstruct(c.self, 1) && c.target && typeof c.clearRound === 'function') {
          const res = c.clearRound(c.target);
          if ((res?.cleared ?? 0) > 0) c.log?.(`${c.self.name} 继承构造I，消除 ${c.target.name} 的回合类效果`);
          fired = true;
        }
        if (keleifudeHasConstruct(c.self, 2)) {
          h.grantTurn(c.self, 2150, null, {hits: 1, countBased: true, spec: {op: 'incomingMul', pct: -50}});
          c.log?.(`${c.self.name} 继承构造II，下 1 次受到的攻击伤害减少 50%`);
          fired = true;
        }
        if (keleifudeHasConstruct(c.self, 3)) {
          const slot = c.slot ?? (c.self?.moves || []).find(m => m && m.id === c.move?.ID);
          if (slot && typeof slot.pp === 'number') {
            slot._ppRefunded = (slot._ppRefunded ?? 0) + 1;
          }
          c.log?.(`${c.self.name} 继承构造III，返还本次技能消耗的 1 点 PP`);
          fired = true;
        }
        return fired;
      },
    },

    // 2154 (隔断式 / 歼灭式 / 调和式 / 超越式 []): 令德莱赫默进行一次额外行动
    2154: after((c) => keleifudeTriggerExtraAction(c.self, c.target, c.state, c, c.log)),

    // 1563 (歼灭式·崩解律 [selfCost, fixedDmg, thresh]): hp>=thresh扣selfCost造fixedDmg固伤；不足thresh则hp=0造fixedDmg*2固伤
    1563: after((c, a) => {
      if (!c.self) return false;
      let rawDmg;
      if (c.self.hp >= a[2]) {
        c.self.hp = Math.max(0, c.self.hp - a[0]);
        rawDmg = a[1];
      } else {
        c.self.hp = 0;
        rawDmg = a[1] * 2;
      }
      const dealt = c.target && c.target.hp > 0 ? applyFixedDmg(c, c.target, rawDmg) : 0;
      c.log?.(`${c.self.name} 消耗自身体力，对 ${c.target?.name ?? '对手'} 造成 ${dealt} 点固定伤害`);
      return dealt > 0;
    }),

    // 1444 (歼灭式·崩解律 []): 残血威力提升
    1444: pow((c) => {
      const ratio = Math.max(0, 1 - (c.self?.hp ?? 0) / Math.max(1, c.self?.maxHp ?? 1));
      c.power = Math.round((c.power ?? 0) * (1 + ratio));
      return ratio > 0;
    }),

    // ==================== #4921 天堂极龙兽 (6) ====================

    // 2226 (临世圣歌 [hits]): 解除双方全部异常，任一方成功则自身获得 hits 次攻击免疫
    2226: after((c, a) => {
      let cleared = false;
      if (c.self?.statuses?.length) {
        clearStatuses(c.self, c);
        cleared = true;
      }
      if (c.target?.statuses?.length) {
        clearStatuses(c.target, c);
        cleared = true;
      }
      if (!cleared) return false;
      h.grantTurn(c.self, 2226, null, {hits: a[0], countBased: true, spec: {op: 'immuneAttack'}});
      c.log?.(`${c.self.name} 解除双方全部异常状态，自身免疫下 ${a[0]} 次对手的攻击`);
      return true;
    }),

    // 1688 (临世圣歌 [denom, chance, st]): 消除双方能力提升与回合类效果，任一项成功则吸对手最大体力1/denom且chance%令对手进入st(11=衰弱)
    1688: skillFx((c, a) => {
      let anyCleared = false;
      if (c.self && hasStatUp(c.self) && !c.blocksClearStatUp?.(c.self) && !hasLockStatUp(c.self)) {
        if (clearStageSign(c.self, 'up')) anyCleared = true;
      }
      if (c.target && hasStatUp(c.target) && !c.blocksClearStatUp?.(c.target) && !hasLockStatUp(c.target)) {
        const foeUpCnt = STAT_KEYS.filter(k => (c.target.stages?.[k] ?? 0) > 0).length;
        if (clearStageSign(c.target, 'up')) {
          anyCleared = true;
          procStatUpClearedAuras(c.target, c.self, foeUpCnt, c);
        }
      }
      if (typeof c.clearRound === 'function') {
        if (c.self && (c.clearRound(c.self)?.cleared ?? 0) > 0) anyCleared = true;
        if (c.target && (c.clearRound(c.target)?.cleared ?? 0) > 0) anyCleared = true;
      }
      if (!anyCleared) return false;
      if (c.target && c.target.hp > 0) {
        const amt = Math.floor((c.target.maxHp ?? 0) / Math.max(1, a[0]));
        drainPercent(h, c, c.target, amt);
        const sid = eng(a[2]);
        if (sid && rollStatusChance(c, a[1])) putStatus(c, 'foe', sid, null);
      }
      return true;
    }),

    // 2144 (辉煌桎梏 [turns]): 双方下 turns 回合 delay:1 switchBlock
    2144: after((c, a) => {
      if (c.self) h.grantTurn(c.self, 2144, a[0], {delay: 1, bind: 'self', spec: {op: 'switchBlock'}});
      if (c.target) h.grantTurn(c.target, 2144, a[0], {delay: 1, bind: 'foe', spec: {op: 'switchBlock'}});
      c.log?.(`双方下 ${a[0]} 回合无法主动切换精灵`);
      return true;
    }, '双方禁切'),

    // 2524 (天狱反转 []): 对手处于能力提升时，将对手攻/特攻最高值计入 c.extraAtkStat
    2524: pow((c) => {
      if (!c.target || !hasStatUp(c.target)) return false;
      const bonus = Math.max(c.target.stats?.atk ?? 0, c.target.stats?.spAtk ?? 0);
      if (bonus <= 0) return false;
      c.extraAtkStat = (c.extraAtkStat ?? 0) + bonus;
      c.log?.(`${c.self.name}「天狱反转」将 ${c.target.name} 最高攻值 ${bonus} 计入自身攻击属性`);
      return true;
    }),

    // 1294 (天狱反转 []): 消除双方能力提升、下降与护盾，成功则无放回抽2异常施加给对手；未触发则挂 endTurnDrainThird
    1294: skillFx((c) => {
      let anyCleared = false;
      for (const fighter of [c.self, c.target]) {
        if (!fighter) continue;
        if (hasStatUp(fighter) && !c.blocksClearStatUp?.(fighter) && !hasLockStatUp(fighter)) {
          const upCnt = STAT_KEYS.filter(k => (fighter.stages?.[k] ?? 0) > 0).length;
          if (clearStageSign(fighter, 'up')) {
            anyCleared = true;
            if (fighter === c.target) procStatUpClearedAuras(c.target, c.self, upCnt, c);
          }
        }
        if (hasStatDown(fighter) && clearStageSign(fighter, 'down')) {
          anyCleared = true;
        }
        if ((fighter.shield ?? 0) > 0) {
          breakShield(fighter, fighter === c.self ? c.target : c.self, c);
          anyCleared = true;
        }
        if ((fighter.effects || []).some(e => e.id === 49 && (e.shield ?? 0) > 0)) {
          fighter.effects = fighter.effects.filter(e => !(e.id === 49 && (e.shield ?? 0) > 0));
          anyCleared = true;
        }
      }
      if (anyCleared) {
        if (c.target && c.target.hp > 0) {
          const picks = sampleWithoutReplacement(RANDOM_STATUS_IDS, 2, c.random ?? Math.random);
          let applied = false;
          for (const sid of picks) applied = putStatus(c, 'foe', sid, null) || applied;
          if (applied) return true;
        }
      } else return false;
      h.grantTurn(c.self, 1294, 1, {spec: {op: 'endTurnDrainThird', denom: 3}});
      c.log?.(`${c.self.name} 消除未触发，回合结束时将吸取 ${c.target?.name ?? '对手'} 最大体力的 1/3`);
      return true;
    }),

    // 1799 (八荒极龙赦 / 弑神协议·瞬 [chance, st, hits]): 后出手时 chance% 令对手进入 st，未触发则挂对手下 hits 次攻击技无效
    1799: after((c, a) => {
      if (!isMovedLast(c)) return false;
      const sid = eng(a[1]);
      const inflicted = Boolean(sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null));
      if (inflicted) return true;
      h.grantTurn(c.self, 1799, null, {
        countBased: true,
        spec: {op: 'blockAttack', chance: 100, actsOn: 'foe', left: a[2]},
      });
      c.log?.(`${c.self.name} 后出手异常未触发，令对手下 ${a[2]} 次使用的攻击技能无效`);
      return true;
    }),
  };
}

export const META_BATCH11A_EFFECTS = buildMetaBatch11A(FALLBACK_HELPERS);

registerSpecOps([
  ['onFoeStatusCapDmg', [SPEC_OP_PHASES.FOE_STATUS]],
  ['onFoeStatusReduceAtkFlat', [SPEC_OP_PHASES.FOE_STATUS]],
  ['onFoeAttackZeroPp', [SPEC_OP_PHASES.FOE_ATTACK]],
  ['endTurnDrainThird', [SPEC_OP_PHASES.TURN_END, SPEC_OP_PHASES.RUN_SPEC]],
], runMetaBatch11ASpecOp);
