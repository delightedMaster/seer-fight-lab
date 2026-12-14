import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {applyChanneledDamage, addStage, STAT_KEYS} from '../effects/ops.mjs';
import {applyStatusResult} from '../statuses.mjs';
import {
  effectiveMaxHpOf,
  ensureTraitState as ensureTs,
  isPvpBattle as isPvp,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  emitBattleLog as emitLog,
  healSafe,
  calcTypeEffectiveness,
} from './spirit-helpers.mjs';
export {
  effectiveMaxHpOf, ensureTs, isPvp, isApprox, getSelf, getFoe, getRound, emitLog, healSafe, calcTypeEffectiveness,
};

// ---------------------------------------------------------------------------
// Clean self-contained helpers
// ---------------------------------------------------------------------------



function roundFromState(state, fallback = 0) {
  const r = state?.round ?? state?.turn ?? state?.currentRound ?? fallback;
  return typeof r === 'number' && Number.isFinite(r) ? r : fallback;
}



export function hasTraitOp(f, op) {
  if (!f || typeof f !== 'object') return false;
  const check = (t) => {
    if (t == null) return false;
    if (typeof t === 'string' || typeof t === 'number') return op == null ? true : String(t) === String(op);
    if (typeof t === 'object') {
      if (op == null) return true;
      return t.op === op || t.id === op || t.traitId === op || t.name === op || t.key === op
        || (Array.isArray(t.then) && t.then.some((a) => a?.op === op));
    }
    return false;
  };
  const pools = [f.traits, f.traitList, f.metaTraits, f.abilities];
  for (const pool of pools) {
    if (Array.isArray(pool) && pool.some(check)) return true;
  }
  if (f.trait && check(f.trait)) return true;
  if (f.metaTrait && check(f.metaTrait)) return true;
  if (op != null) {
    if (f.traitOp === op || f.op === op) return true;
  }
  return false;
}

export function parsePrimArgs(node, ctx) {
  // Primitives in this module are wrapped as (_node, ctx) => fn(ctx).
  // This helper normalises the occasional engine shapes where the node
  // itself carries self/foe/round overrides.
  const out = (ctx && typeof ctx === 'object') ? {...ctx} : {};
  if (node && typeof node === 'object') {
    if (out.self == null && node.self) out.self = node.self;
    if (out.foe == null && node.foe) out.foe = node.foe;
    if (out.round == null && typeof node.round === 'number') out.round = node.round;
    if (out.data == null && node.data) out.data = node.data;
    if (Array.isArray(node.args) && out.args == null) out.args = node.args;
    if (Array.isArray(node.params) && out.params == null) out.params = node.params;
  }
  return out;
}



function typeOf(f) {
  if (!f || typeof f !== 'object') return null;
  if (f.type != null) return f.type;
  if (Array.isArray(f.types) && typeof f.types[0] === 'string') return f.types[0];
  if (typeof f.types === 'string') return f.types;
  if (typeof f.element === 'string') return f.element;
  if (typeof f.species?.type === 'string') return f.species.type;
  if (Array.isArray(f.species?.types) && typeof f.species.types[0] === 'string') return f.species.types[0];
  return null;
}



function hasStatus(f, id) {
  if (!f || typeof f !== 'object') return false;
  if (id == null) {
    return (Array.isArray(f.statuses) && f.statuses.length > 0) || !!f.status;
  }
  return (f.statuses || []).some((s) => s?.id === id || s === id);
}

function traitMatches(f, traitId, effectIcon) {
  if (!f || typeof f !== 'object') return false;
  const ids = [f.traitId, f.metaTraitId, f.id, f.speciesId, f.petId,
    f.trait?.id, f.trait?.traitId, f.metaTrait?.id, f.species?.traitId];
  if (traitId != null && ids.some((v) => v === traitId || String(v) === String(traitId))) return true;
  const icons = [f.effectIcon, f.traitEffectIcon, f.icon, f.trait?.effectIcon, f.trait?.icon, f.metaTrait?.effectIcon];
  if (effectIcon != null && icons.some((v) => v === effectIcon || String(v) === String(effectIcon))) return true;
  const pools = [f.traits, f.traitList, f.metaTraits];
  for (const pool of pools) {
    if (!Array.isArray(pool)) continue;
    for (const t of pool) {
      if (t === traitId || String(t) === String(traitId)) return true;
      if (t && typeof t === 'object') {
        if (traitId != null && (t.id === traitId || t.traitId === traitId || String(t.id) === String(traitId))) return true;
        if (effectIcon != null && (t.effectIcon === effectIcon || t.icon === effectIcon || String(t.effectIcon) === String(effectIcon))) return true;
      }
    }
  }
  return false;
}

function movesOf(f) {
  if (!f || typeof f !== 'object') return [];
  const m = f.moves ?? f.skills ?? f.moveList ?? f.skillList ?? [];
  return Array.isArray(m) ? m : [];
}

function maxPpOf(move) {
  const v = move?.maxPp ?? move?.maxPP ?? move?.ppMax ?? move?.maxpp ?? move?.ppTotal;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

// (#4358 杰特洛已迁移至 simulator/spirits/4358-jieteluo.mjs)

// ---------------------------------------------------------------------------
// #3886 冰魄·柯尔德 (effectIcon:1971)
// ---------------------------------------------------------------------------

export function isKeerde1971(f) {
  return hasTraitOp(f, 'keerdeTurnStart')
    || (f?.monsterId === 3886 && f?.soul?.id === 'effectIcon:1971');
}

export function keerdeJishaLayers(f) {
  if (!f || typeof f !== 'object') return 0;
  const ts = f.traitState && typeof f.traitState === 'object' ? f.traitState : null;
  const v = ts?.['counter:jisha']?.n ?? ts?.keerdeJishaLayers ?? 0;
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : 0;
  return Math.max(0, Math.min(3, n));
}

export function keerdeAddJisha(f, delta = 1, log = null) {
  if (!f || typeof f !== 'object') return 0;
  const ts = ensureTs(f);
  const prev = keerdeJishaLayers(f);
  const next = Math.max(0, Math.min(3, prev + (typeof delta === 'number' ? delta : 1)));
  ts['counter:jisha'] = {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: next};
  ts.keerdeJishaLayers = next;
  if (next !== prev) {
    emitLog(log, `${f.name ?? '冰魄·柯尔德'} 获得寂杀之魄（当前 ${next}/3 道）`);
  }
  return next;
}

export function keerdeOnTrueDamageTaken(f, amount, state, log) {
  if (!f || typeof f !== 'object') return false;
  if ((state?.boss ?? 0) !== 0) return false;
  if (!(amount > 0) || !(f.hp > 0) || !isKeerde1971(f)) return false;
  const prev = keerdeJishaLayers(f);
  keerdeAddJisha(f, 1, log ?? null);
  return keerdeJishaLayers(f) > prev || prev >= 3;
}

export function keerdeSushuangOf(f) {
  if (!f || typeof f !== 'object') return 0;
  const ts = f.traitState && typeof f.traitState === 'object' ? f.traitState : null;
  const v = ts?.['counter:sushuang']?.n ?? ts?.keerdeSushuang ?? 0;
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : 0;
  return Math.max(0, Math.min(200, n));
}

export function keerdeAddSushuang(target, amount, log = null) {
  if (!target || typeof target !== 'object' || !(target.hp > 0)) return 0;
  const ts = ensureTs(target);
  const prev = keerdeSushuangOf(target);
  const add = typeof amount === 'number' && Number.isFinite(amount) ? Math.floor(amount) : 0;
  if (!(add > 0)) return prev;
  const next = Math.max(0, Math.min(200, prev + add));
  ts['counter:sushuang'] = {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: next};
  ts.keerdeSushuang = next;
  if (next !== prev) {
    emitLog(log, `${target.name ?? '目标'} 获得 ${next - prev} 点「肃霜之禁」（当前 ${next}/200 点）`);
  }
  return next;
}

export function keerdeClearSushuang(target, log = null) {
  if (!target || typeof target !== 'object') return 0;
  const ts = ensureTs(target);
  const prev = keerdeSushuangOf(target);
  delete ts['counter:sushuang'];
  ts.keerdeSushuang = 0;
  if (prev !== 0) {
    emitLog(log, `${target.name ?? '目标'} 的「肃霜之禁」已清空`);
  }
  return 0;
}

export function keerdeDecaySushuang(target, foe, log = null, reason = 'trigger') {
  if (!target || typeof target !== 'object') return 0;
  const ts = ensureTs(target);
  const prev = keerdeSushuangOf(target);
  if (prev <= 0) return 0;
  const jisha = isKeerde1971(foe) ? keerdeJishaLayers(foe) : 0;
  const drop = Math.max(0, 200 - 50 * jisha);
  const next = Math.max(0, prev - drop);
  if (next > 0) {
    ts['counter:sushuang'] = {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: next};
  } else {
    delete ts['counter:sushuang'];
  }
  ts.keerdeSushuang = next;
  if (next !== prev) {
    emitLog(log, `${target.name ?? '目标'} 的「肃霜之禁」减少 ${prev - next} 点（剩余 ${next} 点）`);
  }
  return prev - next;
}

export function keerdePriorityIgnoreCap(self, foe) {
  if (!isKeerde1971(self) || !(self.hp > 0)) return 0;
  const layers = keerdeJishaLayers(self);
  if (layers <= 0) return 0;
  const selfHasStatus = hasStatus(self, null);
  const foeHasStatus = hasStatus(foe, null);
  if (!selfHasStatus && !foeHasStatus) return 0;
  return selfHasStatus ? layers * 3 : layers;
}

export function keerdeOnSkillDamageReduced(self, foe, reducedAmt, state, log, blocksStatus = null, random = null) {
  if (!self || typeof self !== 'object') return false;
  if ((state?.boss ?? 0) !== 0) return false;
  if (!(reducedAmt > 0)) return false;
  const ts = ensureTs(self);
  if (reducedAmt < 200) {
    const round = roundFromState(state, getRound(state ? {state} : null));
    const prev = ts.keerdePendingTrueDmg;
    const prevAmt = prev && prev.round === round && typeof prev.amount === 'number' ? prev.amount : 0;
    ts.keerdePendingTrueDmg = {round, amount: prevAmt + reducedAmt};
    return true;
  }
  if (reducedAmt > 200 && keerdeJishaLayers(self) > 0 && foe?.hp > 0) {
    if (!blocksStatus?.(foe, 2)) {
      applyStatusResult(foe, 2, 3, log, self, random);
    }
    return true;
  }
  // reducedAmt === 200: do nothing.
  return false;
}

export const keerdeRecordReducedDamage = keerdeOnSkillDamageReduced;

export function keerdeApplyIncomingSkillCap(state, attacker, defender, incomingDmg, log, {ignoreDamageLimit = false} = {}) {
  if ((state?.boss ?? 0) !== 0 || ignoreDamageLimit || !attacker || typeof incomingDmg !== 'number' || !(incomingDmg > 0)) {
    return {amount: incomingDmg, capped: false};
  }
  const cap = keerdeSushuangOf(attacker);
  if (cap <= 0 || incomingDmg <= cap) {
    return {amount: incomingDmg, capped: false};
  }
  emitLog(log, `${attacker.name ?? '攻击方'} 受「肃霜之禁」限制，本次技能伤害不超过 ${cap} 点`);
  keerdeDecaySushuang(attacker, defender, log, 'cap');
  return {amount: cap, capped: true};
}

export function keerdeTurnStart(ctx) {
  if (!isPvp(ctx)) return false;
  if (isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || !(self.hp > 0)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  if (ts.keerdePendingTrueDmg && ts.keerdePendingTrueDmg.round !== round) {
    ts.keerdePendingTrueDmg = {round, amount: 0};
  }
  ts.keerdeHadJishaRound = round;
  ts.keerdeHadJisha = keerdeJishaLayers(self) > 0 ? 1 : 0;
  return true;
}

export function keerdeModifyOutgoing(ctx) {
  if (!isPvp(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || !(self.hp > 0) || !isKeerde1971(self)) return false;
  ctx.ignoreFoeUp = true;
  return true;
}

export function keerdeModifyIncoming(ctx) {
  if (!isPvp(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || !isKeerde1971(self)) return false;
  ctx.incomingMul = (ctx.incomingMul ?? 1) * 0.4;
  ctx.keerde60Track = true;
  return true;
}

function foeHasStatUp(foe) {
  if (!foe || typeof foe !== 'object') return false;
  const stages = foe.stages || {};
  const keys = Object.keys(stages).length > 0 ? Object.keys(stages) : [...STAT_KEYS];
  return keys.some((k) => (stages[k] ?? 0) > 0);
}

export function keerdeAfterAttack(ctx) {
  if (!isPvp(ctx)) return false;
  if (isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || !foe || !isKeerde1971(self)) return false;
  if (!(foe.hp > 0)) return false;
  if (typeof ctx.dealtDamage === 'number' && !(ctx.dealtDamage > 0)) return false;
  if (typeof ctx.damageDealt === 'number' && !(ctx.damageDealt > 0)) return false;

  const ts = ensureTs(self);
  const round = getRound(ctx);
  const hadJisha = ts.keerdeHadJishaRound === round
    ? Boolean(ts.keerdeHadJisha)
    : keerdeJishaLayers(self) > 0;
  if (!foeHasStatUp(foe)) return false;

  let froze = false;
  if (!ctx.blocksStatus?.(foe, 16)) {
    const res = applyStatusResult(foe, 16, null, ctx.log ?? null, self, ctx.random ?? null);
    froze = res?.succeeded === true;
  }

  if (!hadJisha || !froze) {
    keerdeAddSushuang(foe, 200, ctx.log ?? null);
  }
  return true;
}

export function keerdeTurnEnd(ctx) {
  if (!isPvp(ctx)) return false;
  if (isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || !foe) return false;
  if (!isKeerde1971(self)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  const pending = ts.keerdePendingTrueDmg;
  if (!pending || pending.round !== round || !(pending.amount > 0)) return false;
  const amt = pending.amount;
  ts.keerdePendingTrueDmg = {round, amount: 0};

  const meta = {channel: 'trueDamage', source: self};
  const dealTrue = (target) => {
    if (typeof ctx.damage === 'function') {
      const r = ctx.damage(target, amt, meta);
      return typeof r === 'number' && Number.isFinite(r) ? r : amt;
    }
    const r = applyChanneledDamage(
      {damage: ctx.damage, self, foe, log: ctx.log ?? null, state: ctx.state ?? null},
      target, amt, 'trueDamage', meta,
    );
    return typeof r === 'number' && Number.isFinite(r) ? r : amt;
  };

  let selfDealt = 0;
  let foeDealt = 0;
  if (self.hp > 0) selfDealt = dealTrue(self);
  if (!meta._keerdeCounted && selfDealt > 0) {
    meta._keerdeCounted = true;
    keerdeOnTrueDamageTaken(self, selfDealt, ctx.state ?? null, ctx.log ?? null);
  }
  if (foe.hp > 0) foeDealt = dealTrue(foe);
  return selfDealt > 0 || foeDealt > 0;
}

// ---------------------------------------------------------------------------
// #3507 冥王·苍月影 (effectIcon:1718)
// ---------------------------------------------------------------------------

export function isCangyueying1718(f) {
  return hasTraitOp(f, 'cangyueyingTurnStart')
    || (f?.monsterId === 3507 && f?.soul?.id === 'effectIcon:1718');
}

export function cangyueyingTurnStart(ctx) {
  if (!isPvp(ctx)) return false;
  if (isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || !isCangyueying1718(self)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  ts.cyyPrioRound = (foe?.statuses || []).some((s) => s.id === 16) ? -1 : round;
  return true;
}

export function cangyueyingPriority(ctx) {
  if (!isPvp(ctx)) return false;
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || !isCangyueying1718(self)) return false;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  const active = ts.cyyPrioRound === round
    || (ts.cyyPrioRound !== -1 && ts.cyyPrioRound !== round && foe && !(foe.statuses || []).some((s) => s.id === 16));
  if (active) {
    ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
    return true;
  }
  return false;
}

export function cangyueyingPreSkill(state, self, foe, move, {log, random, damage, heal, clearRound, blocksStatus, approx} = {}) {
  if (!self || !foe || !isCangyueying1718(self)) return false;
  if (approx) return false;
  if (!(foe.hp > 0)) return false;

  const roll = typeof random === 'function' ? random() * 100 : Math.random() * 100;
  let froze = false;
  if (roll < 50 && !blocksStatus?.(foe, 16)) {
    const res = applyStatusResult(foe, 16, null, log ?? null, self, random ?? null);
    froze = Boolean(res?.succeeded);
  }
  if (!froze) {
    clearRound?.(foe);
  }

  if (Number(move?.Category) !== 4 && foe.hp > 0) {
    const amt = Math.floor((foe.maxHp ?? 0) / 3);
    if (amt > 0) {
      if ((foe.statuses || []).some((s) => s.id === 16)) {
        const dealt = applyChanneledDamage({damage, self, foe, log, state}, foe, amt, 'percent');
        if (dealt > 0) emitLog(log, `${self.name} 魂印触发，对冰封的 ${foe.name} 附加 ${dealt} 点百分比伤害`);
      } else if (typeof damage === 'function') {
        // 实机抓包验证（match_20261212_211750_10 T1 咤克斯 35% 粉抗）：
        // 吸取对手最大体力 1/3 走 percent 通道（受百分比伤害抗性与护罩影响），与 skillDrain 一致。
        const d = applyChanneledDamage({damage, self, foe, log, state}, foe, amt, 'percent');
        let gained = 0;
        if (d > 0 && self.hp > 0 && typeof heal === 'function') gained = heal(self, d) ?? 0;
        if (d > 0) emitLog(log, `${self.name} 魂印吸取 ${foe.name} ${d} 点体力（恢复 ${gained} 点）`);
      }
    }
  }
  return froze;
}

// ---------------------------------------------------------------------------
// Primitive registry
// ---------------------------------------------------------------------------

const wrap = (fn) => (_node, ctx) => fn(ctx);

export const META_B13_PRIMITIVES = {
  keerdeTurnStart: wrap(keerdeTurnStart),
  keerdeModifyOutgoing: wrap(keerdeModifyOutgoing),
  keerdeModifyIncoming: wrap(keerdeModifyIncoming),
  keerdeAfterAttack: wrap(keerdeAfterAttack),
  keerdeTurnEnd: wrap(keerdeTurnEnd),

  cangyueyingTurnStart: wrap(cangyueyingTurnStart),
  cangyueyingPriority: wrap(cangyueyingPriority),
};

export function installMetaB13Primitives(PRIMITIVES) {
  if (!PRIMITIVES || typeof PRIMITIVES !== 'object') return PRIMITIVES;
  Object.assign(PRIMITIVES, META_B13_PRIMITIVES);
  return PRIMITIVES;
}

// 3886 冰魄·柯尔德（1971）寂杀之魄：双方任意一方处于异常时无视对手不高于寂杀之魄数量（自身异常时×3）的正先制等级
registerRule(RULE_CHANNELS.IGNORE_FOE_PRIORITY, 'b13:keerdeJisha',
  ({ self, foe, foePriority }) => {
    if (!(foePriority > 0)) return false;
    const cap = keerdePriorityIgnoreCap(self, foe);
    return cap > 0 && foePriority <= cap;
  },
  { priority: 50 });
