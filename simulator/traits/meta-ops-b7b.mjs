// Meta Batch 7B soul primitives: 黄月英 (4971 / effectIcon:2172).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {hasStatUp, hasStatDown, clearStageSign, typeComponents, breakShield} from '../effects/ops.mjs';
import {registerStayStateKeys, fighterSide as findSide} from './spirit-helpers.mjs';

registerStayStateKeys(['yueying:dongtianji', 'yueying:biantianji', 'yueying:xuntianji']);
import {STATUS_DEFS, clearStatuses} from '../statuses.mjs';

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

export function isHuangyueyingAlive(state, side) {
  if (!state || (state.boss ?? 0) !== 0 || side < 0 || !Array.isArray(state.teams?.[side])) return false;
  return state.teams[side].some(m => m.hp > 0 && m.monsterId === 4971 && m.traits?.length);
}

export function isHuangyueyingActive(fighter, state) {
  return Boolean(fighter && fighter.hp > 0 && fighter.monsterId === 4971 && (state?.boss ?? 0) === 0);
}

export function getDongtianji(fighter) {
  return Math.max(0, fighter?.traitState?.['yueying:dongtianji']?.n ?? 0);
}

export function addDongtianji(fighter, amount, log) {
  if (!fighter || amount <= 0) return 0;
  const ts = ensureTs(fighter);
  const rec = ts['yueying:dongtianji'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  rec.n += amount;
  ts['yueying:dongtianji'] = rec;
  log?.(`${fighter.name} 获得 ${amount} 点洞天机（当前 ${rec.n}）`);
  return rec.n;
}

export function getBiantianjiTurns(fighter) {
  return Math.max(0, fighter?.traitState?.['yueying:biantianji']?.n ?? 0);
}

export function convertDongtianjiToBiantianji(fighter, log) {
  const n = getDongtianji(fighter);
  if (n <= 0) return false;
  const ts = ensureTs(fighter);
  ts['yueying:dongtianji'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  ts['yueying:biantianji'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: n};
  log?.(`${fighter.name} 将 ${n} 点洞天机转化为 ${n} 回合「变天机」`);
  return true;
}

export function getTeamTianji(state, side) {
  if (side < 0 || !state?.sideState?.[side]) return 0;
  return Math.max(0, Math.min(7, state.sideState[side].tianji ?? 0));
}

export function addTeamTianji(state, side, amount, log, ownerName = '己方') {
  if (side < 0 || !state || amount <= 0) return 0;
  if (!state.sideState) state.sideState = [{}, {}];
  const ss = state.sideState[side];
  const before = ss.tianji ?? 0;
  const next = Math.min(7, before + amount);
  ss.tianji = next;
  if (next > before) log?.(`${ownerName} 获得 ${next - before} 点天机（当前 ${next}/7）`);
  return next;
}

export function spendTeamTianji(state, side, n = 1) {
  if (side < 0 || !state?.sideState?.[side]) return false;
  const cur = state.sideState[side].tianji ?? 0;
  if (cur < n) return false;
  state.sideState[side].tianji = cur - n;
  return true;
}

export function yueyingRecordFoeStatus(state, foeSide, statusId, log) {
  if (!state || (state.boss ?? 0) !== 0 || foeSide < 0 || statusId == null) return false;
  if (state.inBattlePhase) return false; // 「直到战斗阶段开始」：仅战斗阶段开始前记录
  const mySide = 1 - foeSide;
  if (!isHuangyueyingAlive(state, mySide)) return false;
  if (!state.sideState) state.sideState = [{}, {}];
  state.sideState[mySide].xuntianjiStatusId = statusId;
  const active = state.fighters?.[mySide];
  if (active && active.hp > 0 && active.monsterId === 4971) {
    ensureTs(active)['yueying:xuntianji'] = {k: 'counter', a: statusId, p: 0, l: 0, b: 0, e: 0, n: 1};
  }
  const name = STATUS_DEFS[statusId]?.name || statusId;
  log?.(`黄月英「循天机」记录异常状态：${name}`);
  return true;
}

export function metaBatch7BBlocksStatus(victim, statusId, state) {
  if (!victim || statusId == null || (state?.boss ?? 0) !== 0) return false;
  for (let s = 0; s < 2; s++) {
    const f = state?.fighters?.[s];
    if (!f || f.hp <= 0 || f.monsterId !== 4971) continue;
    const recId = state.sideState?.[s]?.xuntianjiStatusId ?? f.traitState?.['yueying:xuntianji']?.a;
    if (recId === statusId) return true;
  }
  return false;
}

export function isLowestPpAttackMove(fighter, slot) {
  if (!fighter?.moves?.length || !slot || !slot.id) return false;
  if (slot._wasLowestPpAtk != null) return slot._wasLowestPpAtk;
  const atkSlots = fighter.moves.filter(s => s._cat === 1 || s._cat === 2);
  if (!atkSlots.length) return false;
  const minPp = Math.min(...atkSlots.map(s => s.pp));
  return slot.pp === minPp;
}

export function isHighestPpAttackMove(fighter, slot) {
  if (!fighter?.moves?.length || !slot || !slot.id) return false;
  if (slot._wasHighestPpAtk != null) return slot._wasHighestPpAtk;
  const atkSlots = fighter.moves.filter(s => s._cat === 1 || s._cat === 2);
  if (!atkSlots.length) return false;
  const maxPp = Math.max(...atkSlots.map(s => s.pp));
  return slot.pp === maxPp;
}

export function installMetaB7BPrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    yueyingEntry(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      const side = ctx.side >= 0 ? ctx.side : findSide(ctx.state, ctx.self);
      const foe = ctx.foe;
      if (side < 0 || !ctx.state?.sideState) return false;
      const ss = ctx.state.sideState[side];
      const wasImmuned = ss.lastRoundAtkImmuned != null && ss.lastRoundAtkImmuned >= (ctx.state.round ?? 0) - 1;
      if (wasImmuned && foe && foe.hp > 0) {
        foe.effects.push({id: 2172, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target', origin: 'soul', spec: {op: 'blockAttack'}});
        ctx.log?.(`${ctx.self.name} 登场：己方上回合攻击伤害被免疫，${foe.name} 2 回合内攻击技能无效`);
        return true;
      }
      if (!foe || foe.hp <= 0) return false;
      let catsCleared = 0;
      if (clearStageSign(foe, 'up')) catsCleared++;
      if ((foe.shield ?? 0) > 0) {
        foe.shieldLostThisRound = (foe.shieldLostThisRound ?? 0) + foe.shield;
        breakShield(foe, ctx.self, ctx);
        catsCleared++;
      }
      if ((foe.barrier ?? 0) > 0) {
        foe.barrierLostThisRound = (foe.barrierLostThisRound ?? 0) + foe.barrier;
        foe.barrier = 0;
        catsCleared++;
      }
      if ((foe.statuses?.length ?? 0) > 0) {
        clearStatuses(foe, ctx);
        catsCleared++;
      }
      if (catsCleared > 0) {
        addDongtianji(ctx.self, catsCleared, ctx.log);
        foe.effects.push({id: 2172, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'target', origin: 'soul', spec: {op: 'blockStatus', chance: 100}});
        ctx.log?.(`${ctx.self.name} 登场消除 ${catsCleared} 项，获得 ${catsCleared} 点洞天机且 ${foe.name} 1 回合内属性技能无效`);
      }
      return catsCleared > 0;
    },

    yueyingModifyIncoming(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
      const prio = ctx.self._roundPriority ?? 0;
      if (prio < 0 || hasStatDown(ctx.self)) {
        ctx.incomingMul *= 0.5;
        return true;
      }
      return false;
    },

    yueyingBattleEnd(_node, ctx) {
      if (ctx.approx || (ctx.state?.boss ?? 0) !== 0 || ctx.self.hp <= 0) return false;
      const foePrio = ctx.foe?._roundPriority ?? 0;
      if (foePrio > 0 || (ctx.foe && hasStatUp(ctx.foe))) {
        const gained = ctx.heal?.(ctx.self, Math.floor(ctx.self.maxHp / 3)) ?? 0;
        ctx.log?.(`${ctx.self.name} 魂印满足条件，战斗阶段结束恢复 ${gained} 点体力`);
        return gained > 0;
      }
      return false;
    },
  });
}

export function yueyingGrantTianjiOnFoeEntry(state, foeSide, data, log) {
  if (!state || (state.boss ?? 0) !== 0) return;
  const mySide = 1 - foeSide;
  if (!isHuangyueyingAlive(state, mySide)) return;
  const foe = state.fighters?.[foeSide];
  if (!foe || foe.hp <= 0 || !data?.moves) return;
  const moveMap = new Map(data.moves.map(m => [m.ID, m]));
  const distinctTypes = new Set();
  for (const sl of foe.moves || []) {
    const mv = moveMap.get(sl.id);
    if (mv && [1, 2].includes(Number(mv.Category))) {
      distinctTypes.add(Number(mv.Type));
    }
  }
  if (distinctTypes.size > 0) {
    addTeamTianji(state, mySide, distinctTypes.size, log, state.teams[mySide].find(m => m.monsterId === 4971)?.name || '黄月英');
  }
}

export function isStabMoveType(moveType, fighterType, types) {
  if (moveType == null || fighterType == null) return false;
  if (moveType === fighterType) return true;
  const mc = typeComponents(moveType, types);
  const fc = typeComponents(fighterType, types);
  return mc.length > 0 && mc.every(t => fc.includes(t));
}

export function validateMetaB7BPrimitive() {}

registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b7b:yueying',
  ({ fighter, id, battle }) => (battle?.boss ?? 0) === 0 && metaBatch7BBlocksStatus(fighter, id, battle), { priority: 60 });
