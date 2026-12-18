// Meta Batch 10B skill SideEffects (20 effects):
// #4808 讳迹·米修莉: 817, 1011, 978, 2328, 2326
// #4125 洪荒·列奥尼达进阶: 1327, 2398, 2399, 2401, 2400, 1622, 2396, 2397
// #4004 圣光格劳瑞进阶: 994, 2549, 2550, 2553, 2548, 2552, 2551
import {
  STAT_KEYS,
  addStage,
  applyChanneledDamage,
  applyOutgoingAmp,
  clearStageSign,
  stagedStatOf,
} from './ops.mjs';
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {setStage} from '../kernel/stage-pipeline.mjs';
import {STATUS_DEFS, applyStatus, clearStatuses, ensureStatuses, engineStatusFromClient} from '../statuses.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {hasLockStatUp, isActiveEffect} from './spec-op-handlers.mjs';
import {countStatusSkillBlocks} from './meta-batch7a.mjs';
import {
  SPIRIT_KING_IDS,
  countTotalDeaths,
  gelaoruiAddDivineThunder,
  gelaoruiAddRongguang,
  gelaoruiRecordParalysisEvent,
  gelaoruiTreatsAsNoStatus,
  leonidaAddZhoubian,
  leonidaSundialLayers,
  leonidaZhoubianLayers,
} from '../traits/meta-ops-b10b.mjs';

export const META_BATCH10B_SHAPES = {
  // #4808 讳迹·米修莉
  817: 't',
  1011: 'tc',
  978: '',
  2328: 'p',
  2326: '',
  // #4125 洪荒·列奥尼达进阶
  1327: 'nf',
  2398: 'nf',
  2399: '',
  2401: '',
  2400: '',
  1622: 'tcnp',
  2396: '',
  2397: '',
  // #4004 圣光格劳瑞进阶
  994: 'ni',
  2549: 'cDp',
  2550: 'nt',
  2553: '',
  2548: 'pp',
  2552: 'p',
  2551: '',
};

// Known SideEffect IDs that clear opponent / both sides' turn-based (回合类) effects.
export const ROUND_CLEAR_EFFECT_IDS = Object.freeze(new Set([
  180, 781, 797, 867, 879, 880, 889, 913, 915, 928, 942, 945, 950, 959, 973, 979,
  990, 1034, 1114, 1124, 1138, 1179, 1224, 1237, 1254, 1297, 1370, 1423, 1523,
  1738, 1817, 1850, 1859, 2062, 2266, 2336, 2369, 2433, 2438,
]));

const STAR_SUB_STATUS_IDS = Object.freeze([29, 33, 37]); // 星赐 / 星哲 / 星赎
const ELECTRIC_HOLY_TYPE_ID = 80; // 电·圣灵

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
  if (c.side === 0) return 1;
  if (c.side === 1) return 0;
  const selfSide = resolveSelfSide(c);
  if (selfSide === 0) return 1;
  if (selfSide === 1) return 0;
  return c.state?.fighters?.indexOf(c.target) ?? -1;
}

function isKo(c) {
  return !c.koEffectsBlocked && (c.targetHpBefore ?? 1) > 0 && c.target?.hp <= 0;
}

function isInAbnormalStatus(f) {
  return (f?.statuses?.length ?? 0) > 0 && !gelaoruiTreatsAsNoStatus(f);
}

function combineRelation(x, y) {
  if (x === 2 && y === 2) return 4;
  if (x === 0 || y === 0) return (x + y) / 4;
  return (x + y) / 2;
}

function calcTypeEffectiveness(attackType, defendType, data, ctx = null) {
  if (attackType == null || defendType == null) return 1;
  if (ctx?.effectiveness) {
    try {
      const val = ctx.effectiveness(attackType, defendType);
      if (Number.isFinite(val)) return val;
    } catch {
      // fall through to table calc
    }
  }
  if (data?.types && data?.relations) {
    try {
      const a = data.types.find(t => t.id === attackType);
      const b = data.types.find(t => t.id === defendType);
      if (a && b && (a.en?.length === 1 || a.en?.length === 2) && (b.en?.length === 1 || b.en?.length === 2)) {
        const rel = (x, y) => {
          const factor = data.relations.find(r => r.type === x)?.Opponent?.find(o => o.type === y)?.multiple;
          return Number.isFinite(factor) ? factor : 1;
        };
        if (a.en.length === 1 && b.en.length === 1) return rel(a.en[0], b.en[0]);
        if (a.en.length === 1) return combineRelation(rel(a.en[0], b.en[0]), rel(a.en[0], b.en[1]));
        const against = y => combineRelation(rel(a.en[0], y), rel(a.en[1], y));
        return b.en.length === 1 ? against(b.en[0]) : (against(b.en[0]) + against(b.en[1])) / 2;
      }
    } catch {
      return 1;
    }
  }
  return 1;
}

function fallbackGrantTurn(fighter, id, turns, fields = {}) {
  if (!fighter) return null;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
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
  if (fields.spec) effect.spec = fields.spec;
  fighter.effects = fighter.effects.filter(e => e.id !== id);
  fighter.effects.push(effect);
  return effect;
}

function grantTurnEffect(h, fighter, id, turns, fields = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, fields);
  return fallbackGrantTurn(fighter, id, turns, fields);
}

function drainPercent(h, c, target, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return {removed: 0, gained: 0};
  if (h?.skillDrain) {
    const res = h.skillDrain(c, target, amt, 'percent');
    h.logDrain?.(c, res.removed, res.gained);
    return res;
  }
  const removed = applyChanneledDamage(c, target, amt, 'percent');
  const gained = c.heal ? c.heal(c.self, amt) : 0;
  c.log?.(`${c.self.name} 吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return {removed, gained};
}

function buffAllStats(h, c, delta, fighter = c.self) {
  if (h?.buffAll) return h.buffAll(c, delta, fighter);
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
    if (addStage(fighter, k, delta) !== before) changed = true;
  }
  c.log?.(`${fighter.name} 全属性变化 ${delta > 0 ? '+' : ''}${delta}`);
  return changed;
}

function pickDistinct(items, count, random = Math.random) {
  if (count >= items.length) return [...items];
  const pool = [...items];
  const out = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.floor(random() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function grantShieldOn(c, fighter, amount) {
  const n = Math.max(0, Math.floor(amount));
  if (!fighter || n <= 0) return 0;
  if (typeof c.addShield === 'function') {
    c.addShield(fighter, n);
    return n;
  }
  fighter.shield = (fighter.shield ?? 0) + n;
  c.log?.(`${fighter.name} 获得 ${n} 点护盾（当前 ${fighter.shield}）`);
  return n;
}

function bumpCounter(mon, key, cap, label, log) {
  const ts = ensureTs(mon);
  const rec = ts[key] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  const before = rec.n ?? 0;
  rec.n = Math.min(cap, before + 1);
  ts[key] = rec;
  if (rec.n > before) {
    log?.(`${mon.name} 获得 1 层「${label}」（当前 ${rec.n}/${cap}）`);
  }
  return rec.n > before;
}

function grantSpiritKingFirstMark(mon, log) {
  if (!mon || !SPIRIT_KING_IDS.has(mon.monsterId)) return false;
  if (mon.monsterId === 4004) {
    gelaoruiAddDivineThunder(mon, 1, log);
    return true;
  }
  if (mon.monsterId === 4125) {
    const ts = ensureTs(mon);
    const before = ts.leoSundial || 0;
    ts.leoSundial = Math.min(5, before + 1);
    if (ts.leoSundial > before) {
      log?.(`${mon.name} 获得 1 层「旧日之晷」（当前 ${ts.leoSundial}/5）`);
      return true;
    }
    return false;
  }
  if (mon.monsterId === 3613) return bumpCounter(mon, 'moruier:cores', 3, '灵茉之芯', log);
  if (mon.monsterId === 3711) return bumpCounter(mon, 'counter:ningjie', 5, '宁界之律', log);
  if (mon.monsterId === 3740) return bumpCounter(mon, 'canglan:eternalWater', 8, '沧海永流', log);
  if (mon.monsterId === 3516) return bumpCounter(mon, 'counter:fengxie', 4, '封邪之嶂', log);
  return false;
}

// ==================== Exported Engine / Pipeline Helpers ====================

export function moveClearsTurnEffects(move) {
  if (!move) return false;
  const se = Array.isArray(move.SideEffect) ? move.SideEffect : [];
  return se.some(id => ROUND_CLEAR_EFFECT_IDS.has(Number(id)));
}

export function hasStatusSkillBlock(fighter) {
  if (!fighter) return false;
  if (countStatusSkillBlocks(fighter) > 0) return true;
  if ((fighter.traitState?.['counter:chiyong']?.n ?? 0) > 0) return true;
  return (fighter.effects || []).some(
    e => isActiveEffect(e) && e.spec?.op === 'leoChanceBlockStatusOrGuard',
  );
}

/** Effect 978: steal opponent's positive stages to self and reverse opponent's positive stages (honouring stat-down immunity). */
export function applyStealAndReverseFoeUp(c) {
  if (!c?.self || !c?.target || c.target.hp <= 0) return false;
  if (c._applied978) return false;
  if (hasLockStatUp(c.target)) {
    c.log?.(`${c.target.name} 的能力提升受到保护，无法吸取与反转`);
    return false;
  }
  const got = {};
  for (const k of STAT_KEYS) {
    const v = c.target.stages?.[k] ?? 0;
    if (v > 0) got[k] = v;
  }
  const keys = Object.keys(got);
  if (!keys.length) return false;
  c._applied978 = true;

  const canSelfUp = c.canStage ? c.canStage(c.self, 1) : true;
  if (canSelfUp) {
    for (const k of keys) addStage(c.self, k, got[k]);
  }

  const foeImmuneDown = Boolean(c.blocksStatDown?.(c.target))
    || (c.canStage ? !c.canStage(c.target, -1) : false);
  if (!foeImmuneDown) {
    for (const k of keys) {
      setStage(c.target, k, -got[k]);
    }
    c.log?.(`${c.self.name} 吸取并反转了 ${c.target.name} 的 ${keys.length} 项能力提升`);
    procStatUpClearedAuras(c.target, c.self, keys.length, c);
  } else {
    c.log?.(`${c.self.name} 吸取了 ${c.target.name} 的 ${keys.length} 项能力提升（${c.target.name} 免疫能力下降，反转未生效）`);
  }
  return true;
}

/** Effect 817 damage multiplier when defender's next-turn received red damage is doubled. */
export function mixiuli817IncomingMul(defender, state) {
  const r = defender?.traitState?.mxRecvDoubleRound;
  return r != null && r === state?.round ? 2 : 1;
}

/** Effect 2549 incoming attack damage multiplier on the turn it armed. */
export function gelaorui2549IncomingMul(defender, state) {
  const ts = defender?.traitState;
  if (!ts || ts.gl2549DmgCutRound == null || ts.gl2549DmgCutRound !== state?.round) return 1;
  const pct = Math.max(0, Math.min(100, ts.gl2549DmgCutPct ?? 70));
  return Math.max(0, 1 - pct / 100);
}

/** Effect 994: peek / consume next-skill priority bonus. */
export function peekNextSkillPriorityBonus(fighter) {
  const rec = fighter?.traitState?.nextSkillPriorityBonus;
  if (!rec || !(rec.hits > 0)) return 0;
  return rec.delta || 0;
}

export function consumeNextSkillPriorityBonus(fighter) {
  const rec = fighter?.traitState?.nextSkillPriorityBonus;
  if (!rec || !(rec.hits > 0)) return 0;
  const delta = rec.delta || 0;
  rec.hits -= 1;
  if (rec.hits <= 0) delete fighter.traitState.nextSkillPriorityBonus;
  return delta;
}

/** Effect 2553: consume opponent's 1-time skill nullification counter. */
export function consumeGelaorui2553NullNextSkill(actor, log) {
  if (!actor?.traitState || !(actor.traitState.gl2553NullNextSkill > 0)) return false;
  actor.traitState.gl2553NullNextSkill -= 1;
  if (actor.traitState.gl2553NullNextSkill <= 0) delete actor.traitState.gl2553NullNextSkill;
  log?.(`${actor.name} 受「王·天冕奉世」影响，本次技能无效`);
  return true;
}

/** Effect 2552: on next status move, consume 1 荣光之裁 to deal 电·圣灵 damage based on self Spd. */
export function tryTriggerGelaorui2552OnStatusMove(self, foe, move, ctx) {
  if (!self || !move || Number(move.Category) !== 4) return false;
  const pct = self.traitState?.gl2552ArmedPct || 0;
  if (!(pct > 0)) return false;
  self.traitState.gl2552ArmedPct = 0;

  if (!foe || foe.hp <= 0) return false;
  if (!((foe.traitState?.glRongguang || 0) >= 1)) return false;

  foe.traitState.glRongguang -= 1;
  const selfSpd = stagedStatOf(self, 'spd', foe);
  const foeType = foe.type ?? foe.typeId;
  const eff = calcTypeEffectiveness(ELECTRIC_HOLY_TYPE_ID, foeType, ctx?.data ?? ctx?.state?.data, ctx);
  const rawDmg = Math.max(0, Math.floor(selfSpd * (pct / 100) * eff));
  let dealt = 0;
  if (rawDmg > 0) {
    if (ctx?.damage) {
      dealt = ctx.damage(foe, rawDmg, {channel: 'direct', source: self, moveType: ELECTRIC_HOLY_TYPE_ID});
    } else {
      dealt = Math.min(foe.hp, rawDmg);
      foe.hp -= dealt;
    }
  }
  ctx?.log?.(`${self.name} 消耗 ${foe.name} 1 层「荣光之裁」，附加 ${dealt} 点电·圣灵系伤害（速度 ${Math.floor(selfSpd)} × ${pct}% × 克制 ${eff}）`);
  return true;
}

function grant1622Guard(holder, spec, ctx) {
  const hits = spec.guardHits ?? 1;
  const pct = spec.guardPct ?? 50;
  if (!holder || !(hits > 0) || !(pct > 0)) return false;
  if (!Array.isArray(holder.effects)) holder.effects = [];
  holder.effects.push({
    id: 162201,
    kind: 'turn',
    turns: null,
    hits,
    shield: null,
    bind: 'self',
    countBased: true,
    spec: {op: 'incoming', kind: 'attack', pct, left: hits},
  });
  ctx?.log?.(`${holder.name} 初始之源未触发封属，获得下 ${hits} 次受到的攻击伤害减少 ${pct}%`);
  return true;
}

/**
 * Runtime interpreter for Batch 10B spec.ops (`mxHitDoubleNextTurn`, `mxReflectAtkDamage`,
 * `leoChanceBlockStatusOrGuard`, `gl2552Trigger`).
 */
export function runMetaBatch10BSpecOp(spec, ctx) {
  if (!spec || !ctx) return {handled: false};
  const holder = ctx.self;
  const opponent = ctx.target ?? ctx.foe;
  const round = ctx.state?.round ?? ctx.round ?? 0;

  if (spec.op === 'mxHitDoubleNextTurn') {
    const cat = Number(ctx.move?.Category);
    if (cat !== 1 && cat !== 2) return {handled: true, triggered: false};
    if (!opponent) return {handled: true, triggered: false};
    ensureTs(opponent).mxRecvDoubleRound = round + 1;
    ctx.log?.(`${holder?.name ?? '防御方'} 触发「不语子猫」，${opponent.name} 下回合受到的攻击伤害翻倍`);
    return {handled: true, triggered: true};
  }

  if (spec.op === 'mxReflectAtkDamage') {
    const cat = Number(ctx.move?.Category);
    if (cat !== 1 && cat !== 2) return {handled: true, immune: false, reflected: 0};
    // 1011 为标准回合类效果：对手带即时断回合的攻击技已在「技能效果时点」提前清除了本效果（若受 821 保护则照常生效）。
    const chance = spec.chance ?? 100;
    const rng = ctx.random ?? Math.random;
    if (chance < 100 && rng() * 100 >= chance) {
      return {handled: true, immune: false, reflected: 0};
    }
    const rawDmg = Math.max(0, Math.floor(ctx.rawDamage ?? ctx.damageAmount ?? ctx.dealt ?? 0));
    let reflected = 0;
    if (rawDmg > 0 && opponent && opponent.hp > 0) {
      if (ctx.damage) {
        reflected = ctx.damage(opponent, rawDmg, {channel: 'direct', source: holder, reflected: true});
      } else {
        reflected = Math.min(opponent.hp, rawDmg);
        opponent.hp -= reflected;
      }
    }
    ctx.log?.(`${holder?.name ?? '防御方'} 触发「步夜之靴」，免疫本次 ${rawDmg} 点攻击红伤并直接扣除 ${opponent?.name ?? '对手'} ${reflected} 点体力`);
    return {handled: true, immune: true, reflected};
  }

  if (spec.op === 'leoChanceBlockStatusOrGuard') {
    const phase = ctx.phase ?? (Number(ctx.move?.Category) === 4 ? 'foeStatus' : 'turnEnd');
    if (phase === 'foeStatus') {
      if (Number(ctx.move?.Category) !== 4) return {handled: true, blocked: false, guarded: false};
      const chance = spec.chance ?? 50;
      const rng = ctx.random ?? Math.random;
      if (chance >= 100 || rng() * 100 < chance) {
        spec.triggeredRound = round;
        ctx.log?.(`${holder?.name ?? '防御方'} 触发「初始之源」，令 ${opponent?.name ?? '对手'} 的属性技能无效`);
        return {handled: true, blocked: true, guarded: false};
      }
      if (spec.guardGrantedRound !== round) {
        spec.guardGrantedRound = round;
        grant1622Guard(holder, spec, ctx);
        return {handled: true, blocked: false, guarded: true};
      }
      return {handled: true, blocked: false, guarded: false};
    }
    // turnEnd / battlePhaseEnd: if opponent did not trigger blockStatus this round, grant guard
    if (spec.triggeredRound !== round && spec.guardGrantedRound !== round && holder?.hp > 0) {
      spec.guardGrantedRound = round;
      grant1622Guard(holder, spec, ctx);
      return {handled: true, blocked: false, guarded: true};
    }
    return {handled: true, blocked: false, guarded: false};
  }

  if (spec.op === 'gl2552Trigger') {
    const ok = tryTriggerGelaorui2552OnStatusMove(holder, opponent, ctx.move, ctx);
    return {handled: true, triggered: ok};
  }

  return {handled: false};
}

export function tryHandle817OnAttacked(defender, attacker, move, ctx) {
  if (!defender || !move || ![1, 2].includes(Number(move.Category))) return false;
  const fx = (defender.effects || []).find(e => isActiveEffect(e) && e.spec?.op === 'mxHitDoubleNextTurn');
  if (!fx) return false;
  return Boolean(runMetaBatch10BSpecOp(fx.spec, {...ctx, self: defender, target: attacker, foe: attacker, move}).triggered);
}

export function tryHandle1011ReflectAtkDamage(defender, attacker, move, rawDamage, ctx) {
  if (!defender || !move || ![1, 2].includes(Number(move.Category))) {
    return {immune: false, reflected: 0, invalidated: false};
  }
  const fx = (defender.effects || []).find(e => isActiveEffect(e) && e.spec?.op === 'mxReflectAtkDamage');
  if (!fx) return {immune: false, reflected: 0, invalidated: false};
  const res = runMetaBatch10BSpecOp(fx.spec, {
    ...ctx, self: defender, target: attacker, foe: attacker, move, rawDamage,
  });
  return {
    immune: Boolean(res.immune),
    reflected: res.reflected ?? 0,
    invalidated: Boolean(res.invalidated),
  };
}

export function tryHandle1622FoeStatus(defender, attacker, move, ctx) {
  if (!defender || !move || Number(move.Category) !== 4) return false;
  const fx = (defender.effects || []).find(e => isActiveEffect(e) && e.spec?.op === 'leoChanceBlockStatusOrGuard');
  if (!fx) return false;
  const res = runMetaBatch10BSpecOp(fx.spec, {
    ...ctx, self: defender, target: attacker, foe: attacker, move, phase: 'foeStatus',
  });
  return Boolean(res.blocked);
}

export function proc1622TurnEnd(defender, ctx) {
  if (!defender || defender.hp <= 0) return false;
  let fired = false;
  for (const fx of [...(defender.effects || [])]) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'leoChanceBlockStatusOrGuard') continue;
    const res = runMetaBatch10BSpecOp(fx.spec, {...ctx, self: defender, phase: 'turnEnd'});
    if (res.guarded) fired = true;
  }
  return fired;
}

// ==================== Effect Definitions (20 Effects) ====================

function createMetaBatch10BEffects(h = null) {
  const after = (apply, label) => (label ? {hooks: ['afterAttack'], label, apply} : {hooks: ['afterAttack'], apply});
  const pow = apply => ({hooks: ['power'], apply});

  return {
    // ==================== #4808 讳迹·米修莉 ====================

    // 817: {0}回合内受到攻击则对手下回合受到的伤害翻倍
    817: after((c, a) => {
      grantTurnEffect(h, c.self, 817, a[0], {spec: {op: 'mxHitDoubleNextTurn'}});
      c.log?.(`${c.self.name} ${a[0]} 回合内受到攻击则对手下回合受到的攻击伤害翻倍`);
      return true;
    }, '受击令对手下回合受攻翻倍'),

    // 1011: {0}回合内有{1}%的概率免疫对手攻击技能造成的伤害并直接扣除对手等量体力（后手 +1）
    1011: after((c, a) => {
      const turns = a[0] + (isMovedLast(c) ? 1 : 0);
      grantTurnEffect(h, c.self, 1011, turns, {spec: {op: 'mxReflectAtkDamage', chance: a[1]}});
      c.log?.(`${c.self.name} ${a[0]} 回合内有 ${a[1]}% 概率免疫攻击红伤并直接扣除对手等量体力`);
      return true;
    }, '免疫攻击红伤并直接扣血'),

    // 978: 吸取并反转对手能力提升状态
    978: after((c) => applyStealAndReverseFoeUp(c)),

    // 2328: 后出手时威力提升{0}%
    2328: pow((c, a) => {
      if (!isMovedLast(c)) return false;
      const base = c.power ?? c.move?.Power ?? 0;
      c.power = Math.floor((base * (100 + a[0])) / 100);
      c.isVariablePower = true;
      c.variablePower = true;
      return true;
    }),

    // 2326: 击败对手时为对方下只精灵附加入魅
    2326: after((c) => {
      if (!isKo(c) || !c.state) return false;
      const foeSide = resolveFoeSide(c);
      if (foeSide !== 0 && foeSide !== 1) return false;
      if (!c.state.pendingNextEntryCharm) c.state.pendingNextEntryCharm = [false, false];
      c.state.pendingNextEntryCharm[foeSide] = true;
      c.log?.(`${c.self.name} 击败对手，对方下只精灵登场将陷入「入魅」`);
      return true;
    }),

    // ==================== #4125 洪荒·列奥尼达进阶 ====================

    // 1327: 造成的伤害低于{0}则吸取对手最大体力的1/{1}并为自身附加等量的护盾
    1327: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      if (!((c.dealt ?? 0) < a[0])) return false;
      const amt = Math.floor(c.target.maxHp / a[1]);
      if (amt <= 0) return false;
      drainPercent(h, c, c.target, amt);
      grantShieldOn(c, c.self, amt);
      return true;
    }),

    // 2398: 全属性+{0}，自身处于异常状态时恢复己方上只在场精灵自身最大体力的1/{1}，自身不处于异常状态时附加1层宙变之殢
    2398: after((c, a) => {
      buffAllStats(h, c, a[0], c.self);
      if (isInAbnormalStatus(c.self)) {
        const mySide = resolveSelfSide(c);
        const lastSlot = mySide >= 0 ? c.state?.sideState?.[mySide]?.lastOutSlot : null;
        const prevAlly = (lastSlot != null && Array.isArray(c.state?.teams?.[mySide]))
          ? c.state.teams[mySide][lastSlot]
          : null;
        if (prevAlly && prevAlly !== c.self && prevAlly.hp > 0) {
          const healAmt = Math.floor(prevAlly.maxHp / a[1]);
          const before = prevAlly.hp;
          prevAlly.hp = Math.min(prevAlly.maxHp, prevAlly.hp + healAmt);
          const gained = prevAlly.hp - before;
          c.log?.(`${c.self.name} 处于异常状态，为上一只在场队友 ${prevAlly.name} 恢复 ${gained} 点体力`);
        }
      } else if (c.target && c.target.hp > 0) {
        leonidaAddZhoubian(c.target, 1, c.state, c.log);
      }
      return true;
    }),

    // 2399: 双方任意一方处于属性技能无效效果时，令对手的衰弱回合数归1，自身每有1层旧日之晷效果+1，若对手不处于异常状态则附加1层宙变之殢
    2399: {
      hooks: ['beforeAttack'],
      apply(c) {
        if (!c.target || c.target.hp <= 0) return false;
        if (c._applied2399) return false;
        if (!hasStatusSkillBlock(c.self) && !hasStatusSkillBlock(c.target)) return false;
        c._applied2399 = true;

        let fired = false;
        const weakness = (c.target.statuses || []).find(s => s.id === 11);
        if (weakness) {
          weakness.turns = 1 + leonidaSundialLayers(c.self);
          c.log?.(`${c.self.name} 刷新 ${c.target.name} 的衰弱回合数为 ${weakness.turns} 回合`);
          fired = true;
        }
        if (!isInAbnormalStatus(c.target)) {
          leonidaAddZhoubian(c.target, 1, c.state, c.log);
          fired = true;
        }
        return fired;
      },
    },

    // 2401: 本场战斗双方每使1只精灵消逝，此技能造成的攻击伤害提升30%、吸取对手最大体力的10%
    2401: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c) {
        const d = countTotalDeaths(c.state);
        if (d <= 0) return false;
        if (c.hook === 'outgoing') {
          return applyOutgoingAmp(c, 30 * d);
        }
        if (!c.target || c.target.hp <= 0) return false;
        const pct = Math.min(100, 10 * d);
        const amt = Math.floor((c.target.maxHp * pct) / 100);
        if (amt <= 0) return false;
        drainPercent(h, c, c.target, amt);
        return true;
      },
    },

    // 2400: 未击败对手时，消除自身当回合所使用技能的记录
    2400: after((c) => {
      if (!c.target || c.target.hp <= 0) return false;
      const ts = ensureTs(c.self);
      const round = c.state?.round ?? c.round ?? 0;
      ts.leoPrevMoveCatBefore2400 = ts.leoLastMoveCat ?? null;
      ts.leoClearRecordRound = round;
      ts.leoLastMoveCat = null;
      c.log?.(`${c.self.name} 未击败对手，消除当回合所使用技能的类型记录`);
      return true;
    }),

    // 1622: {0}回合内每回合{1}%对手属性技能无效，未触发则下{2}次受到的攻击伤害减少{3}%（后手 +1）
    1622: after((c, a) => {
      const turns = a[0] + (isMovedLast(c) ? 1 : 0);
      grantTurnEffect(h, c.self, 1622, turns, {
        spec: {op: 'leoChanceBlockStatusOrGuard', chance: a[1], guardHits: a[2], guardPct: a[3]},
      });
      c.log?.(`${c.self.name} ${a[0]} 回合内每回合 ${a[1]}% 令对手属性技能无效，未触发则下 ${a[2]} 次受攻减伤 ${a[3]}%`);
      return true;
    }, '概率封属或减伤'),

    // 2396: 每次使用后自身造成的攻击伤害额外提升30%，最高120%
    2396: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c) {
        const ts = ensureTs(c.self);
        if (c.hook === 'outgoing') {
          const stacks = Math.max(0, Math.min(4, ts.leo2396Stacks || 0));
          if (stacks <= 0) return false;
          return applyOutgoingAmp(c, 30 * stacks, {extra: true});
        }
        const next = Math.min(4, (ts.leo2396Stacks || 0) + 1);
        ts.leo2396Stacks = next;
        c.log?.(`${c.self.name} 累积「王·天衍星霜」层数（${next}/4，下次攻伤 +${30 * next}%）`);
        return true;
      },
    },

    // 2397: 击败对手时，将对手的宙变之殢转移给自身并转化为等量的星附属异常状态
    2397: after((c) => {
      if (!isKo(c) || !c.self || c.self.hp <= 0) return false;
      const k = leonidaZhoubianLayers(c.target)
        || Math.max(0, Math.min(5, c.target?.traitState?._leoZhoubianOnKo || 0));
      if (k <= 0) return false;
      if (c.target.traitState) {
        c.target.traitState.leoZhoubian = 0;
        delete c.target.traitState.leoZhoubianEntryRound;
        delete c.target.traitState._leoZhoubianOnKo;
      }

      const rng = c.random ?? Math.random;
      const distinctCount = Math.min(STAR_SUB_STATUS_IDS.length, k);
      const picked = pickDistinct(STAR_SUB_STATUS_IDS, distinctCount, rng);
      const turnsMap = new Map(picked.map(id => [id, 3]));
      const overflow = Math.max(0, k - STAR_SUB_STATUS_IDS.length);
      for (let i = 0; i < overflow; i++) {
        const targetId = picked[Math.floor(rng() * picked.length)];
        turnsMap.set(targetId, (turnsMap.get(targetId) ?? 3) + 3);
      }

      ensureStatuses(c.self);
      for (const [sid, addTurns] of turnsMap.entries()) {
        const existing = c.self.statuses.find(s => s.id === sid);
        if (existing) {
          existing.turns = (existing.turns ?? 0) + addTurns;
          c.log?.(`${c.self.name} 延长星附属异常（ID ${sid}）至 ${existing.turns} 回合`);
        } else if (STATUS_DEFS[sid]) {
          applyStatus(c.self, sid, addTurns, c.log ?? (() => {}), c.self, false, rng, {
            convert: true,
            ignoreImmunity: true,
          });
        } else {
          c.self.statuses.push({id: sid, turns: addTurns});
          c.log?.(`${c.self.name} 转化获得星附属异常（ID ${sid}，剩余 ${addTurns} 回合）`);
        }
      }
      c.log?.(`${c.self.name} 击败对手，将 ${k} 层「宙变之殢」转化为星附属异常状态`);
      return true;
    }),

    // ==================== #4004 圣光格劳瑞进阶 ====================

    // 994: 消除对手能力提升状态，消除成功则自身下{0}次技能先制+{1}
    994: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const count = STAT_KEYS.filter(k => (c.target.stages?.[k] ?? 0) > 0).length;
      if (count <= 0) return false;
      const cleared = clearStageSign(c.target, 'up');
      if (!cleared) return false;
      procStatUpClearedAuras(c.target, c.self, count, c);
      ensureTs(c.self).nextSkillPriorityBonus = {hits: a[0], delta: a[1]};
      c.log?.(`${c.self.name} 消除 ${c.target.name} 能力提升成功，下 ${a[0]} 次技能先制 +${a[1]}`);
      return true;
    }),

    // 2549: 先出手时{0}%令对手{1}，未触发则当回合受到的攻击伤害减少{2}%
    2549: after((c, a) => {
      if (!isMovedFirst(c)) return false;
      const sid = eng(a[1]);
      let ok = false;
      if (sid && c.target && c.target.hp > 0 && rollStatusChance(c, a[0])) {
        ok = putStatus(c, 'foe', sid, null);
      }
      if (sid === 5 && c.target) {
        gelaoruiRecordParalysisEvent(c.state, c.target, 5, ok);
      }
      if (!ok) {
        const ts = ensureTs(c.self);
        ts.gl2549DmgCutRound = c.state?.round ?? c.round ?? 0;
        ts.gl2549DmgCutPct = a[2];
        c.log?.(`${c.self.name} 异常未触发，当回合受到的攻击伤害减少 ${a[2]}%`);
      }
      return true;
    }),

    // 2550: 为对手附加{0}层荣光之裁，溢出时自身下{1}回合攻击必定打出致命一击
    2550: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      const {overflowed} = gelaoruiAddRongguang(c.target, a[0], c.log);
      if (overflowed) {
        if (typeof c.grantMustCrit === 'function') {
          c.grantMustCrit(c.self, {turns: a[1], next: true});
        } else {
          c.self.mustCritTurns = Math.max(c.self.mustCritTurns || 0, a[1]);
        }
        c.log?.(`${c.self.name} 荣光之裁溢出，下 ${a[1]} 回合攻击必定打出致命一击`);
      }
      return true;
    }),

    // 2553: 王·天冕奉世（每场限1次）
    2553: after((c) => {
      const ts = ensureTs(c.self);
      if (ts.gl2553Used) return false;
      ts.gl2553Used = true;

      const mySide = resolveSelfSide(c);
      const team = (mySide >= 0 && Array.isArray(c.state?.teams?.[mySide]))
        ? c.state.teams[mySide]
        : [c.self];
      const unenteredBenchKings = team.filter(
        m => m && m !== c.self && SPIRIT_KING_IDS.has(m.monsterId) && !m._enteredBattle && !m.enteredBattle,
      );
      const totalKings = unenteredBenchKings.length + 1;

      if (totalKings > 5) {
        c.self.hp = Math.min(c.self.hp, 1);
      } else {
        c.self.hp = 0;
      }

      if (c.target) {
        const fts = ensureTs(c.target);
        fts.gl2553NullNextSkill = (fts.gl2553NullNextSkill || 0) + 1;
      }

      let healedBench = 0;
      for (const m of team) {
        if (!m || m === c.self || m.hp <= 0 || !SPIRIT_KING_IDS.has(m.monsterId)) continue;
        m.hp = m.effectiveMaxHp ?? m.maxHp;
        for (const sl of m.moves || []) {
          if (sl && sl.maxPp != null) sl.pp = sl.maxPp;
        }
        healedBench += 1;
      }

      let markedCount = 0;
      if (totalKings >= 5) {
        for (const m of team) {
          if (!m || m.hp <= 0 || !SPIRIT_KING_IDS.has(m.monsterId)) continue;
          if (grantSpiritKingFirstMark(m, c.log)) markedCount += 1;
        }
      }

      c.log?.(
        `${c.self.name} 发动「王·天冕奉世」（精灵王计数 ${totalKings}）：${totalKings > 5 ? '体力降至 1' : '消耗全部体力'}，`
        + `令对手下 1 次技能无效，恢复 ${healedBench} 只场下精灵王全部体力与 PP`
        + (totalKings >= 5 ? `，为 ${markedCount} 只精灵王赋予专属特性首标` : ''),
      );
      return true;
    }),

    // 2548: 解除双方所处的异常状态，解除成功则附加对手双防值{0}%的真实伤害，若对手不处于异常状态则吸取对手双防值{1}%的体力
    2548: after((c, a) => {
      let fired = false;
      const selfRemoved = c.self?.statuses?.length ?? 0;
      const foeRemoved = c.target?.statuses?.length ?? 0;
      const foeWasAbnormal = isInAbnormalStatus(c.target);
      if (c.self) clearStatuses(c.self, c);
      if (c.target) clearStatuses(c.target, c);

      if (selfRemoved + foeRemoved > 0 && c.target && c.target.hp > 0) {
        const defSum = stagedStatOf(c.target, 'def', c.self) + stagedStatOf(c.target, 'spDef', c.self);
        const tdAmt = Math.floor((defSum * a[0]) / 100);
        if (tdAmt > 0) {
          const dealt = applyChanneledDamage(c, c.target, tdAmt, 'trueDamage');
          c.log?.(`${c.self.name} 解除双方异常成功，对 ${c.target.name} 造成 ${dealt} 点真实伤害`);
          fired = true;
        }
      }

      if (c.target && c.target.hp > 0 && !foeWasAbnormal) {
        const defSum = stagedStatOf(c.target, 'def', c.self) + stagedStatOf(c.target, 'spDef', c.self);
        const drainAmt = Math.floor((defSum * a[1]) / 100);
        if (drainAmt > 0) {
          drainPercent(h, c, c.target, drainAmt);
          fired = true;
        }
      }

      return fired;
    }),

    // 2552: 未击败对手时，自身下次属性技能消耗对手的1层荣光之裁以使当次技能附加自身速度值{0}%的电·圣灵系伤害
    2552: after((c, a) => {
      if (!c.target || c.target.hp <= 0) return false;
      ensureTs(c.self).gl2552ArmedPct = a[0];
      c.log?.(`${c.self.name} 未击败对手，下次属性技能将消耗对手 1 层荣光之裁并附加速度 ${a[0]}% 的电·圣灵系伤害`);
      return true;
    }),

    // 2551: 击败对手时，自身获得1层神圣之霆，且直到自身的神圣之霆减少，对方下只精灵属性技能命中效果失效
    2551: {
      hooks: ['afterAttack', 'unbeatenEnd'],
      apply(c, a) {
        if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 2551, a, 'ko');
        if (!isKo(c)) return false;
        gelaoruiAddDivineThunder(c.self, 1, c.log);
        const ts = ensureTs(c.self);
        ts.glLockFoeStatusHit = true;
        ts.glLockFoeStatusHitKoVictim = c.target?.monsterId ?? c.target?.name ?? null;
        ts.glLockFoeStatusHitTarget = null;
        c.log?.(`${c.self.name} 击败对手，锁定对方下只精灵属性技能命中效果失效（直至神圣之霆减少）`);
        return true;
      },
    },
  };
}

export function buildMetaBatch10B(h) {
  return createMetaBatch10BEffects(h);
}

export const META_BATCH10B_EFFECTS = createMetaBatch10BEffects(null);

registerRule(RULE_CHANNELS.AMP_EXTRA_MULTIPLIER, 'b10b:mixiuli817Incoming',
  ({ defender, state }) => mixiuli817IncomingMul(defender, state), { priority: 20 });
