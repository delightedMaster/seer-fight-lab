// Meta Batch 5 soul primitives: 圣光灵神SP (13311 / effectIcon:2162) — 神魂之器.
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {hasStatusImmunity} from '../statuses.mjs';
import {registerStayStateKeys} from './spirit-helpers.mjs';

export const SHENHUN_INITIAL_ITEMS = Object.freeze(['status', 'statDown', 'percent', 'fixed']);
export const SHENHUN_LABELS = Object.freeze({
  status: '异常状态',
  statDown: '能力下降状态',
  percent: '百分比伤害',
  fixed: '固定伤害',
});

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

export function findFighterSide(state, fighter) {
  if (!state || !fighter) return -1;
  const activeIdx = state.fighters?.indexOf(fighter) ?? -1;
  if (activeIdx >= 0) return activeIdx;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) {
      if (state.teams[s]?.includes(fighter)) return s;
    }
  }
  return -1;
}

export function getShenhunState(state, side) {
  if (side < 0 || !state?.sideState?.[side]) return null;
  const sh = state.sideState[side].shenhun ?? null;
  if (sh) {
    if (!Array.isArray(sh.items)) sh.items = [];
    if (!Array.isArray(sh.removed)) sh.removed = [];
  }
  return sh;
}

export function ensureShenhunState(state, side) {
  if (side < 0 || !state) return null;
  if (!state.sideState) state.sideState = [{}, {}];
  if (!state.sideState[side].shenhun) {
    state.sideState[side].shenhun = {
      items: [...SHENHUN_INITIAL_ITEMS],
      removed: [],
    };
  }
  return state.sideState[side].shenhun;
}

export function shenhunChannelImmune(fighter, state, channel) {
  if (!fighter || fighter.monsterId !== 13311 || fighter.type !== 223) return false;
  if ((state?.boss ?? 0) !== 0) return false;
  if (channel !== 'fixed' && channel !== 'percent') return false;
  const side = findFighterSide(state, fighter);
  const sh = getShenhunState(state, side);
  return Boolean(sh?.items?.includes(channel));
}

export function metaBatch5Blocks(fighter, kind, battle) {
  if (!fighter || fighter.monsterId !== 13311 || fighter.type !== 223) return false;
  if ((battle?.boss ?? 0) !== 0) return false;
  if (kind !== 'status' && kind !== 'statDown') return false;
  const side = findFighterSide(battle, fighter);
  const sh = getShenhunState(battle, side);
  return Boolean(sh?.items?.includes(kind));
}

export function hasAliveBenchShenhun(state, side, recordKey) {
  if (!state || (state.boss ?? 0) !== 0 || side < 0) return false;
  if (!Array.isArray(state.teams?.[side])) return false;
  const active = state.fighters?.[side];
  const hasBenchSp = state.teams[side].some(
    m => m && m !== active && m.monsterId === 13311 && m.hp > 0 && m.traits?.length
  );
  if (!hasBenchSp) return false;
  const sh = getShenhunState(state, side);
  return Boolean(sh?.removed?.includes(recordKey));
}

export function isChannelImmuneForSelf(fighter, state, channel) {
  if (!fighter) return false;
  if (fighter.monsterId === 3550 && (channel === 'fixed' || channel === 'percent')) return true;
  if ((fighter.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'immunePink')) return true;
  const side = findFighterSide(state, fighter);
  if (side >= 0 && (state?.sideState?.[side]?.xinMarkTurns ?? 0) > 0) return true;
  return shenhunChannelImmune(fighter, state, channel);
}

export function isStatusImmuneForSelf(fighter, state) {
  if (!fighter) return false;
  if (hasStatusImmunity(fighter)) return true;
  if ((fighter.effects || []).some(e => !e.delay && e.spec?.op === 'immuneStatusCharges' && e.spec.left > 0)) return true;
  if (fighter.monsterId === 3550) return true;
  const side = findFighterSide(state, fighter);
  if (side >= 0 && (state?.sideState?.[side]?.xinMarkTurns ?? 0) > 0) return true;
  return metaBatch5Blocks(fighter, 'status', state);
}

export function isStatDownImmuneForSelf(fighter, state) {
  if (!fighter) return false;
  if ((fighter.effects || []).some(e => e.spec?.op === 'statDownImmune' && !e.delay && (e.turns == null || e.turns > 0))) return true;
  if ((fighter.effects || []).some(e => e.id === 47 && e.turns > 0)) return true;
  const side = findFighterSide(state, fighter);
  if (side >= 0 && (state?.sideState?.[side]?.xinMarkTurns ?? 0) > 0) return true;
  return metaBatch5Blocks(fighter, 'statDown', state);
}

export function shenhunApplyRecoil(state, fighter, immuneAmt, damageFn, log) {
  if (!fighter || fighter.monsterId !== 13311 || fighter.hp <= 0) return 0;
  if ((state?.boss ?? 0) !== 0 || !(immuneAmt > 0) || typeof damageFn !== 'function') return 0;
  const side = findFighterSide(state, fighter);
  const sh = getShenhunState(state, side);
  const removedCount = sh?.removed?.length ?? 0;
  if (removedCount <= 0) return 0;
  const raw = Math.floor(immuneAmt * 0.25 * removedCount);
  const cap = Math.floor(fighter.maxHp * 0.25);
  const recoil = Math.min(raw, cap);
  if (recoil <= 0) return 0;
  const dealt = damageFn(fighter, recoil, {channel: 'trueDamage', source: fighter, _shenhunRecoil: true});
  log?.(`${fighter.name} 神魂之器已移除 ${removedCount} 项记录，免疫伤害后受到 ${dealt} 点真实伤害`);
  return dealt;
}

export function shenhunTriggerLethalTransform(state, fighter, immuneAmt, damageFn, log, {virtual = false} = {}) {
  if (!fighter || fighter.monsterId !== 13311 || fighter.type === 223) return false;
  if ((state?.boss ?? 0) !== 0) return false;
  const side = findFighterSide(state, fighter);
  const sh = getShenhunState(state, side);
  if (!sh || sh.items.length === 0) return false;
  if (virtual && sh.items.length <= 1) return false;
  const removed = sh.items.pop();
  sh.removed.push(removed);
  if (fighter.baseType == null) fighter.baseType = fighter.type;
  fighter.type = 223;
  log?.(`${fighter.name} ${virtual ? '触发神念净世斩视为受到致死伤害' : '免疫受到的致死伤害'}，本次在场变为神灵系并移除神魂之器「${SHENHUN_LABELS[removed]}」（剩余 ${sh.items.length} 项）`);
  if (!virtual && immuneAmt > 0) {
    shenhunApplyRecoil(state, fighter, immuneAmt, damageFn, log);
  }
  return true;
}

export function shenhunTriggerVirtualLethal(state, fighter, log) {
  return shenhunTriggerLethalTransform(state, fighter, 0, null, log, {virtual: true});
}

export function shenhunFreeSlotAllowed(fighter, slot) {
  const n = fighter?.traitState?.['shenhun:activeFreeSlots']?.n ?? 0;
  if (n <= 0 || !fighter?.moves?.length || !slot) return false;
  const idx = fighter.moves.indexOf(slot);
  return idx >= 0 && idx < n && !slot.fifth;
}

export function promoteShenhunFreeSlots(fighters, round) {
  for (const f of fighters || []) {
    const st = f?.traitState;
    if (!st) continue;
    const next = st['shenhun:nextFreeSlots'];
    if (next && next.b === round) {
      st['shenhun:activeFreeSlots'] = {k: 'counter', a: 1, p: 0, l: 0, b: round + 1, e: 0, n: next.n};
    } else if (st['shenhun:activeFreeSlots'] && st['shenhun:activeFreeSlots'].b <= round) {
      delete st['shenhun:activeFreeSlots'];
    }
  }
}

export function installMetaB5Primitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    shenhunBattleStart(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      const side = ctx.side >= 0 ? ctx.side : findFighterSide(ctx.state, ctx.self);
      if (side < 0) return false;
      ensureShenhunState(ctx.state, side);
      ctx.log?.(`${ctx.self.name} 战斗开始，己方获得「神魂之器」（异常状态、能力下降状态、百分比伤害、固定伤害）`);
      return true;
    },

    shenhunTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || (ctx.state?.boss ?? 0) !== 0) return false;
      const side = findFighterSide(ctx.state, ctx.self);
      const sh = getShenhunState(ctx.state, side);
      const count = sh?.items?.length ?? 0;
      const st = ensureTs(ctx.self);
      st['shenhun:nextFreeSlots'] = {k: 'counter', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0, n: count};
      return count > 0;
    },

    shenhunSurviveLethal(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || ctx.self.type === 223 || (ctx.state?.boss ?? 0) !== 0) return false;
      const immuneAmt = ctx.damageAmount ?? 0;
      const ok = shenhunTriggerLethalTransform(ctx.state, ctx.self, immuneAmt, ctx.damage, ctx.log, {virtual: false});
      if (!ok) return false;
      ctx.surviveKeep = ctx.self.hp;
      return true;
    },

    shenhunModifyDamage(_node, ctx) {
      if (ctx.approx || ctx.ignoreImmunity || ctx.self.type !== 223 || (ctx.state?.boss ?? 0) !== 0) return false;
      if (ctx.channel !== 'fixed' && ctx.channel !== 'percent') return false;
      const side = findFighterSide(ctx.state, ctx.self);
      const sh = getShenhunState(ctx.state, side);
      if (!sh?.items?.includes(ctx.channel)) return false;
      ctx.incomingMul = 0;
      ctx.log?.(`${ctx.self.name} 处于神灵系，免疫受到的${SHENHUN_LABELS[ctx.channel]}`);
      return true;
    },
  });
}

registerStayStateKeys(['shenhun:activeFreeSlots', 'shenhun:nextFreeSlots']);

registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b5:blocks',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && metaBatch5Blocks(fighter, 'status', battle), { priority: 50 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b5:blocks',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && metaBatch5Blocks(fighter, 'statDown', battle), { priority: 60 });
registerRule(RULE_CHANNELS.NON_RED_SOUL_SURVIVE, 'b5:shenling13311',
  ({ fighter, amount, hpBefore, meta }) => fighter?.monsterId === 13311 && fighter.type !== 223 && !meta?._shenhunRecoil && amount >= hpBefore, { priority: 20 });
registerRule(RULE_CHANNELS.TREAT_DAMAGE_AS_LETHAL, 'b5:shenling13311Probe',
  ({ source, amount, state, meta }) => (state?.boss ?? 0) === 0 && source?.monsterId === 13311 && source.hp > 0 && !meta?._shenhunRecoil && amount > 0, { priority: 10 });
