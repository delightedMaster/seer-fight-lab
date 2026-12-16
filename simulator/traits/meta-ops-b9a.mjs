// Meta Batch 9A soul primitives:
// 灵巢之主·索杰德尔 (4599 / effectIcon:1805), 混沌魔君索伦森 (3414 / effectIcon:728),
// 芳馨·茉蕊儿觉醒 (3613 / effectIcon:1825).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {STAT_KEYS, addStage, applyChanneledDamage, clearStageSign, hasStatUp} from '../effects/ops.mjs';
import {clampStageTo, createEmptyStages} from '../kernel/stage-pipeline.mjs';
import {registerStayStateKeys} from './spirit-helpers.mjs';
import {registerUncertaintyKind, rollUncertaintyBranch} from '../kernel/worldline.mjs';

registerStayStateKeys(['soren:atkBlock', 'soren:red50Round', 'suojie:2108']);

registerUncertaintyKind('sorenTurnStart', {
  materialize(state, value, fact, context = {}) {
    const side = Number(fact.side);
    const slot = fact.slot != null ? Number(fact.slot) : (state?.active?.[side] ?? 0);
    const f = state?.teams?.[side]?.[slot] ?? state?.fighters?.[side];
    if (!f) return;
    f.traitState ??= {};
    const round = Number(fact.bornRound ?? state?.round ?? 0);
    if (value) {
      f.traitState['soren:atkBlock'] = { k: 'times', a: 1, p: 0, l: 1, b: round, e: 0 };
      context?.log?.(`${f.name} 回合开始无能力提升，免疫对手下 1 次攻击伤害`);
    } else {
      f.traitState['soren:red50Round'] = round;
      context?.log?.(`${f.name} 回合开始无能力提升，本回合受到的攻击伤害降低 50%`);
    }
  },
  onObservedAction({ fact, act, cat, foeSide, foeSlot }) {
    if (fact.side !== foeSide || fact.slot !== foeSlot || !(cat === 1 || cat === 2) || act.failed) return;
    return { drop: true };
  },
  lifecycle: { tickTurns: false, clearOnSwitchOut: true },
});
import {STATUS_DEFS, applyStatus} from '../statuses.mjs';
import {hasLockStatUp} from '../effects/spec-op-handlers.mjs';
import {procStatUpClearedAuras} from '../effects/meta-batch1.mjs';

const SLEEP_ID = 8;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function ensureSideState(state, side) {
  if (!state || (side !== 0 && side !== 1)) return null;
  if (!state.sideState) state.sideState = [{}, {}];
  if (!state.sideState[side]) state.sideState[side] = {};
  return state.sideState[side];
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  const idx = state.fighters?.indexOf(fighter) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) {
      if (state.teams[s]?.includes(fighter)) return s;
    }
  }
  return -1;
}

function tryInflictSleep(target, source, ctx) {
  if (!target || target.hp <= 0) return false;
  if (ctx?.blocksStatus?.(target, SLEEP_ID)) {
    ctx?.log?.(`${target.name} 免疫异常，睡眠未生效`);
    return false;
  }
  const logFn = ctx?.log ?? (() => {});
  const randFn = ctx?.random ?? Math.random;
  const applied = Boolean(applyStatus(target, SLEEP_ID, null, logFn, source, false, randFn));
  return applied && (target.statuses || []).some(s => s.id === SLEEP_ID);
}

// ==================== 灵巢之主·索杰德尔 (4599 / effectIcon:1805) ====================

export function hasSuojieSoul(f, state = null) {
  return Boolean(
    f
    && f.monsterId === 4599
    && f.soul?.id === 'effectIcon:1805'
    && f.traits?.length > 0
    && (state?.boss ?? 0) === 0,
  );
}

export function getSuojieMingHun(f) {
  if (!f) return {mq: 2, hl: 2};
  const ts = ensureTs(f);
  if (!ts['suojie:mh']) {
    ts['suojie:mh'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, mq: 2, hl: 2};
  }
  const rec = ts['suojie:mh'];
  const mq = clamp(rec.mq ?? 2, 0, 4);
  const hl = 4 - mq;
  rec.mq = mq;
  rec.hl = hl;
  return {mq, hl};
}

export function shiftSuojieMingHun(f, deltaMq, log) {
  if (!f) return {mq: 2, hl: 2};
  const {mq: prevMq, hl: prevHl} = getSuojieMingHun(f);
  const mq = clamp(prevMq + deltaMq, 0, 4);
  const hl = 4 - mq;
  const rec = f.traitState['suojie:mh'];
  rec.mq = mq;
  rec.hl = hl;
  log?.(`${f.name} 命起/魂落变化（命起 ${prevMq}→${mq}，魂落 ${prevHl}→${hl}）`);
  return {mq, hl};
}

export function swapSuojieMingHun(f, log) {
  if (!f) return {mq: 2, hl: 2};
  const {mq: prevMq, hl: prevHl} = getSuojieMingHun(f);
  const mq = prevHl;
  const hl = prevMq;
  const rec = f.traitState['suojie:mh'];
  rec.mq = mq;
  rec.hl = hl;
  log?.(`${f.name} 命起与魂落互换（命起 ${mq}，魂落 ${hl}）`);
  return {mq, hl};
}

export function recordLeftStatusesForSide(state, side, fighter) {
  if (!state || (side !== 0 && side !== 1) || !fighter) return [];
  const ids = [...new Set(
    (fighter.statuses || [])
      .filter(s => STATUS_DEFS[s.id]?.tab !== 3)
      .map(s => s.id),
  )];
  const ss = ensureSideState(state, side);
  ss.lastLeftStatuses = ids;
  return ids;
}

export function suojieBlocksStatus(fighter, statusId) {
  const imm = fighter?.traitState?.['suojie:entryImm'];
  if (!imm || imm.a !== 1 || !(imm.l > 0)) return false;
  if (imm.all === true) return true;
  return Array.isArray(imm.ids) && imm.ids.includes(statusId);
}

export function tickSuojieEntryImm(fighter) {
  const imm = fighter?.traitState?.['suojie:entryImm'];
  if (!imm || imm.a !== 1) return false;
  imm.l = (imm.l ?? 0) - 1;
  if (imm.l <= 0) delete fighter.traitState['suojie:entryImm'];
  return true;
}

export function suojieCheckIncomingPowerThreshold(state, target, attacker, move, ctx) {
  if (!hasSuojieSoul(target, state)) return {blocked: false, slept: false};
  if (![1, 2].includes(Number(move?.Category))) return {blocked: false, slept: false};
  const {mq} = getSuojieMingHun(target);
  if (mq <= 0 || (move?.Power ?? 0) > 40 * mq) return {blocked: false, slept: false};

  shiftSuojieMingHun(target, -1, ctx?.log);
  const slept = tryInflictSleep(attacker, target, ctx);
  if (slept) {
    return {blocked: false, slept: true};
  }
  ctx?.log?.(`${target.name} 魂印睡眠未触发，免疫本次攻击`);
  return {blocked: true, slept: false, pierceable: true};
}

export function suojieOnKoTransfer(state, killer, victim, foeSide, log) {
  if (!state || !hasSuojieSoul(killer, state) || !victim || (foeSide !== 0 && foeSide !== 1)) return false;
  const statuses = (victim.statuses || [])
    .filter(s => STATUS_DEFS[s.id]?.tab !== 3)
    .map(s => ({id: s.id, turns: s.turns ?? null}));
  const negStages = {};
  for (const k of STAT_KEYS) {
    const v = victim.stages?.[k] ?? 0;
    if (v < 0) negStages[k] = v;
  }
  if (!statuses.length && !Object.keys(negStages).length) return false;
  const ss = ensureSideState(state, foeSide);
  ss.pendingSuojieTransfer = {statuses, negStages};
  log?.(`${killer.name} 击败 ${victim.name}，将其异常状态与能力下降传递至对方下只出战精灵`);
  return true;
}

export function applySuojieEntryHandoffs(state, side, ctx) {
  const ss = state?.sideState?.[side];
  const f = state?.fighters?.[side];
  if (!ss || !f) return false;
  let fired = false;

  // 1. 击败传递的异常状态与负能力等级（绕过免控、抗性、弹控与免弱）
  const pending = ss.pendingSuojieTransfer;
  if (pending) {
    delete ss.pendingSuojieTransfer;
    if (f.hp > 0) {
      if (Array.isArray(pending.statuses) && pending.statuses.length > 0) {
        if (!Array.isArray(f.statuses)) f.statuses = [];
        for (const st of pending.statuses) {
          f.statuses = f.statuses.filter(s => s.id !== st.id);
          f.statuses.push({id: st.id, turns: st.turns ?? null});
        }
      }
      if (pending.negStages && Object.keys(pending.negStages).length > 0) {
        if (!f.stages) f.stages = createEmptyStages();
        for (const [k, v] of Object.entries(pending.negStages)) {
          if (v < 0) addStage(f, k, v);
        }
      }
      ctx?.log?.(`${f.name} 登场承接了灵巢之主传递的异常状态与能力下降`);
      fired = true;
    }
  }

  // 2. 1779 切宠吸体陷阱
  const trap = ss.switchDrainCharges;
  if (trap && trap.left > 0) {
    const opp = state.fighters?.[1 - side];
    if (opp && opp.hp > 0 && f.hp > 0) {
      trap.left -= 1;
      if (trap.left <= 0) delete ss.switchDrainCharges;
      const denom = Math.max(1, trap.denom ?? 3);
      const rawAmt = Math.floor(f.maxHp / denom);
      if (rawAmt > 0) {
        let removed = 0;
        if (ctx?.damage && ctx?.applyPink) {
          const drainCtx = {...ctx, self: opp, target: f, foe: f, side: 1 - side};
          removed = applyChanneledDamage(drainCtx, f, rawAmt, 'percent');
        } else if (ctx?.damage) {
          removed = ctx.damage(f, rawAmt, {channel: 'percent', source: opp});
        } else {
          const dec = Math.min(Math.max(0, f.hp - 1), rawAmt);
          f.hp -= dec;
          removed = dec;
        }
        let gained = 0;
        if (ctx?.heal) {
          gained = ctx.heal(opp, rawAmt);
        } else {
          const before = opp.hp;
          opp.hp = Math.min(opp.maxHp, opp.hp + rawAmt);
          gained = opp.hp - before;
        }
        ctx?.log?.(`${opp.name} 触发切宠吸体陷阱，吸取 ${f.name} ${removed} 点体力（恢复 ${gained} 点）`);
        fired = true;
      }
    }
  }

  return fired;
}

export function getSuojie2108Buff(f) {
  const rec = f?.traitState?.['suojie:2108'];
  if (!rec || rec.a !== 1) return null;
  return {powerAdd: rec.powerAdd ?? 0, prioAdd: rec.prioAdd ?? 0};
}

export function setSuojie2108Buff(f, powerAdd, prioAdd) {
  if (!f) return null;
  const ts = ensureTs(f);
  ts['suojie:2108'] = {
    k: 'times', a: 1, p: 0, l: 1, b: 0, e: 0,
    powerAdd: Math.max(0, powerAdd ?? 0),
    prioAdd: Math.max(0, prioAdd ?? 0),
  };
  return {powerAdd: ts['suojie:2108'].powerAdd, prioAdd: ts['suojie:2108'].prioAdd};
}

export function consumeSuojie2108Buff(f) {
  const buff = getSuojie2108Buff(f);
  if (!buff) return null;
  delete f.traitState['suojie:2108'];
  return buff;
}

// ==================== 混沌魔君索伦森 (3414 / effectIcon:728) ====================

export function hasSorenSoul(f, _state = null) {
  return Boolean(f && f.monsterId === 3414 && f.soul?.id === 'effectIcon:728' && f.traits?.length > 0);
}

export function sorenClampFoeStages(self, foe, state, log) {
  if (!hasSorenSoul(self) || (state?.boss ?? 0) !== 0 || !self || !foe || self.hp <= 0 || foe.hp <= 0) return false;
  const forbidUp = (self.effects || []).some(
    e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'sorenForbidStatUp',
  );
  let changed = false;
  for (const k of STAT_KEYS) {
    const selfStage = self.stages?.[k] ?? 0;
    const limit = forbidUp ? Math.min(selfStage, 0) : selfStage;
    if (clampStageTo(foe, k, limit)) {
      changed = true;
    }
  }
  if (changed) {
    log?.(`${self.name} 魂印压制生效，${foe.name} 能力等级被同步下压`);
  }
  return changed;
}

export function sorenBlocksIncomingAttackDmg(target, _attacker, amount, {ignoreAttackImmune = false, log = null} = {}) {
  if (!(amount > 0) || !target?.traitState) return {blocked: false};
  const blk = target.traitState['soren:atkBlock'];
  if (blk?.a !== 1) return {blocked: false};
  if (ignoreAttackImmune) return {blocked: false};
  blk.a = 0;
  log?.(`${target.name} 魂印免疫了本次攻击伤害`);
  return {blocked: true};
}

export function clearSorenStayState(f) {
  if (!f?.traitState) return;
  delete f.traitState['soren:atkBlock'];
  delete f.traitState['soren:red50Round'];
}

// ==================== 芳馨·茉蕊儿觉醒 (3613 / effectIcon:1825) ====================

export function hasMoruierSoul(f, _state = null) {
  return Boolean(f && f.monsterId === 3613 && f.soul?.id === 'effectIcon:1825' && f.traits?.length > 0);
}

export function moruierCores(f) {
  return clamp(f?.traitState?.['moruier:cores']?.n ?? 0, 0, 3);
}

export function moruierPinkAmpPct(f) {
  return hasMoruierSoul(f) ? moruierCores(f) * 10 : 0;
}

export function moruierBlocksStatus(fighter, state) {
  if (!fighter?.traitState) return false;
  const round = state?.round ?? -1;
  if (fighter.traitState['moruier:statusImmRound'] === round) return true;
  if ((fighter.traitState['moruier:blessing']?.l ?? 0) > 0) return true;
  return false;
}

export function moruierBlocksStatDown(fighter, state) {
  if (!fighter?.traitState) return false;
  const round = state?.round ?? -1;
  return fighter.traitState['moruier:statusImmRound'] === round;
}

export function moruierDamageCap(target, amount, {state = null, isSkillAttackDmg = false, ignoreDamageCap = false, log = null} = {}) {
  if (!isSkillAttackDmg || ignoreDamageCap || !target?.traitState) return amount;
  const round = state?.round ?? -1;
  if (target.traitState['moruier:capRound'] !== round) return amount;
  const cap = Math.floor(target.maxHp / 3);
  if (amount > cap) {
    log?.(`${target.name} 魂印生效，本次受到的技能攻击伤害被限制为 ${cap} 点`);
    return cap;
  }
  return amount;
}

export function moruierOnDefeated(state, victim, side, log) {
  if (!state || !hasMoruierSoul(victim) || (side !== 0 && side !== 1)) return false;
  const cores = moruierCores(victim);
  const turns = 1 + cores;
  const ss = ensureSideState(state, side);
  ss.pendingFangxinBlessing = {turns};
  log?.(`${victim.name} 阵亡触发「芳馨之祝」，下只出战精灵将获得 ${turns} 回合祝福`);
  return true;
}

export function applyMoruierEntryBlessing(state, side, log) {
  const ss = state?.sideState?.[side];
  const f = state?.fighters?.[side];
  const pending = ss?.pendingFangxinBlessing;
  if (!pending || !f || f.hp <= 0) return false;
  delete ss.pendingFangxinBlessing;
  f.shield = (f.shield ?? 0) + 500;
  f.barrier = (f.barrier ?? 0) + 500;
  f.maxHp += 500;
  ensureTs(f)['moruier:blessing'] = {
    k: 'custom', a: 1, p: 0, l: pending.turns, b: state?.round ?? 0, e: 0, tempHp: 500,
  };
  log?.(`${f.name} 登场获得 ${pending.turns} 回合「芳馨之祝」（护盾 +500、护罩 +500、体力上限 +500、免疫异常）`);
  return true;
}

export function tickMoruierBlessingTurnEnd(fighter, log) {
  const b = fighter?.traitState?.['moruier:blessing'];
  if (!b || !(b.l > 0)) return false;
  b.l -= 1;
  if (b.l <= 0) {
    const tempHp = b.tempHp ?? 500;
    fighter.maxHp = Math.max(1, fighter.maxHp - tempHp);
    fighter.hp = Math.min(fighter.hp, fighter.maxHp);
    delete fighter.traitState['moruier:blessing'];
    log?.(`${fighter.name} 的「芳馨之祝」结束，临时体力上限移除（当前上限 ${fighter.maxHp}）`);
  }
  return true;
}

// ==================== PRIMITIVES 注册 ====================

export function installMetaB9APrimitives(PRIMITIVES) {
  // ---------- 灵巢之主·索杰德尔 (4599) ----------
  PRIMITIVES.suojieBattleStart = (_node, ctx) => {
    const self = ctx.self;
    if (!self || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    const ts = ensureTs(self);
    ts['suojie:mh'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, mq: 2, hl: 2};
    ctx.log?.(`${self.name} 魂印发动：初始化命起 2、魂落 2`);
    return true;
  };

  PRIMITIVES.suojieOnEntry = (_node, ctx) => {
    const self = ctx.self;
    if (!self || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    getSuojieMingHun(self);
    const side = ctx.side >= 0 ? ctx.side : findSide(ctx.state, self);
    const list = side >= 0 ? (ctx.state?.sideState?.[side]?.lastLeftStatuses ?? []) : [];
    if (!list.length) return false;
    const ts = ensureTs(self);
    const round = ctx.state?.round ?? 0;
    if (list.length >= 4) {
      ts['suojie:entryImm'] = {k: 'custom', a: 1, p: 0, l: 2, b: round, e: 0, all: true, ids: [...list]};
      ctx.log?.(`${self.name} 登场感应己方离场携带 ${list.length} 种异常，2 回合内免疫全部异常状态`);
    } else {
      ts['suojie:entryImm'] = {k: 'custom', a: 1, p: 0, l: 2, b: round, e: 0, all: false, ids: [...list]};
      const names = list.map(id => STATUS_DEFS[id]?.name ?? `异常${id}`).join('、');
      ctx.log?.(`${self.name} 登场感应己方离场异常，2 回合内免疫 ${names}`);
    }
    return true;
  };

  PRIMITIVES.suojiePriority = (_node, ctx) => {
    const self = ctx.self;
    if (!self || !ctx.move || Number(ctx.move.Category) === 4) return false;
    const buff = getSuojie2108Buff(self);
    if (buff && buff.prioAdd > 0) {
      ctx.priorityAdd = (ctx.priorityAdd ?? 0) + buff.prioAdd;
      return true;
    }
    return false;
  };

  PRIMITIVES.suojieAfterAttack = (_node, ctx) => {
    const self = ctx.self;
    const foe = ctx.foe ?? ctx.target;
    if (!self || self.hp <= 0 || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    if (![1, 2].includes(Number(ctx.move?.Category))) return false;
    const {hl} = getSuojieMingHun(self);
    if (hl <= 0 || (ctx.move?.Power ?? 0) > 40 * hl) return false;

    shiftSuojieMingHun(self, +1, ctx.log);
    if (!foe || foe.hp <= 0) return true;
    const slept = tryInflictSleep(foe, self, ctx);
    if (!slept && foe.hp > 0) {
      const amt = Math.floor(foe.maxHp / 3);
      if (amt > 0) {
        const dealt = applyChanneledDamage(ctx, foe, amt, 'percent');
        ctx.log?.(`${self.name} 魂印睡眠未触发，附加 ${dealt} 点百分比伤害`);
      }
    }
    return true;
  };

  PRIMITIVES.suojieUnbeatenEnd = (_node, ctx) => {
    const self = ctx.self;
    const foe = ctx.foe ?? ctx.target;
    if (!self || self.hp <= 0 || !foe || foe.hp <= 0 || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
    const {mq, hl} = getSuojieMingHun(self);
    if (mq >= hl) {
      const gained = ctx.heal(self, Math.floor(self.maxHp / 4));
      ctx.log?.(`${self.name} 未击败对手且命起(${mq}) >= 魂落(${hl})，恢复 ${gained} 点体力`);
    }
    if (hl >= mq) {
      for (const sl of self.moves || []) {
        const cap = sl.maxPp ?? sl.pp;
        if (cap > 0 && sl.pp < cap) sl.pp = Math.min(cap, sl.pp + 1);
      }
      ctx.log?.(`${self.name} 未击败对手且魂落(${hl}) >= 命起(${mq})，恢复所有技能 1 点 PP`);
    }
    if (mq === hl) {
      const side = ctx.side >= 0 ? ctx.side : findSide(ctx.state, self);
      if (side === 0 || side === 1) {
        const ss = ensureSideState(ctx.state, side);
        ss.teamImmuneStatusCharges = Math.max(1, ss.teamImmuneStatusCharges ?? 0);
        ctx.log?.(`${self.name} 命起(${mq})等于魂落(${hl})，己方全队获得 1 次异常状态免疫`);
      }
    }
    return true;
  };

  // ---------- 混沌魔君索伦森 (3414) ----------
  PRIMITIVES.sorenOnEntry = (_node, ctx) => {
    const self = ctx.self;
    const foe = ctx.foe ?? ctx.target;
    if (!self || !foe || self.hp <= 0 || foe.hp <= 0 || ctx.approx) return false;
    if ((ctx.state?.boss ?? 0) !== 0) return false;
    if (!hasStatUp(foe) || ctx.blocksClearStatUp?.(foe) || hasLockStatUp(foe)) return false;

    const upCnt = STAT_KEYS.filter(k => (foe.stages?.[k] ?? 0) > 0).length;
    if (!clearStageSign(foe, 'up')) return false;
    ctx.log?.(`${self.name} 登场消除了 ${foe.name} 的能力提升状态`);
    procStatUpClearedAuras(foe, self, upCnt, ctx);

    if (!Array.isArray(self.effects)) self.effects = [];
    self.effects = self.effects.filter(e => !(e.id === 728 && (e.spec?.op === 'sorenForbidStatUp' || e.spec?.op === 'sorenBlockFoeStatus')));
    // 回合类效果（可被对手消回合消除）
    self.effects.push({
      id: 728, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self',
      spec: {op: 'sorenForbidStatUp'},
    });
    // 非回合类次数封属（绑定在索伦森自身，对手切宠保留、索伦森下场消失）
    self.effects.push({
      id: 728, kind: 'turn', turns: null, hits: 1, shield: null, bind: 'self', countBased: true,
      spec: {op: 'sorenBlockFoeStatus'},
    });
    ctx.log?.(`${self.name} 令对手 2 回合内无法处于能力提升状态，且下 1 次属性技能无效`);
    return true;
  };

  PRIMITIVES.sorenTurnStart = (_node, ctx) => {
    const self = ctx.self;
    const foe = ctx.foe ?? ctx.target;
    const state = ctx.state;
    if (!self || self.hp <= 0 || ctx.approx) return false;

    if ((state?.boss ?? 0) === 0) {
      sorenClampFoeStages(self, foe, state, ctx.log);
    }
    if (!hasStatUp(self)) {
      const round = state?.round ?? 0;
      rollUncertaintyBranch(ctx, 'sorenTurnStart', 0.5, {
        side: ctx.side,
        slot: state?.active?.[ctx.side] ?? 0,
        bornRound: round,
      });
    }
    return true;
  };

  PRIMITIVES.sorenSyncStages = (_node, ctx) => {
    if (ctx.approx) return false;
    return sorenClampFoeStages(ctx.self, ctx.foe ?? ctx.target, ctx.state, ctx.log);
  };

  PRIMITIVES.sorenModifyIncoming = (_node, ctx) => {
    const self = ctx.self;
    if (!self) return false;
    if (self.traitState?.['soren:red50Round'] === (ctx.state?.round ?? 0)) {
      ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + 50;
      if (!ctx.approx) ctx.log?.(`${self.name} 魂印生效，当回合受到的攻击伤害减少 50%`);
      return true;
    }
    return false;
  };

  PRIMITIVES.sorenBattlePhaseEnd = (_node, ctx) => {
    const self = ctx.self;
    const foe = ctx.foe ?? ctx.target;
    if (!self || self.hp <= 0 || ctx.approx) return false;
    if (!hasStatUp(self)) return false;
    const missing = Math.max(0, self.maxHp - self.hp);
    const cap = Math.min(missing, Math.floor(self.maxHp / 3));
    if (cap <= 0) return false;
    const gained = ctx.heal(self, cap);
    let dealt = 0;
    if (foe && foe.hp > 0) {
      dealt = applyChanneledDamage(ctx, foe, cap, 'percent');
    }
    ctx.log?.(`${self.name} 战阶结束魂印恢复 ${gained} 点体力并造成 ${dealt} 点百分比伤害`);
    return true;
  };

  // ---------- 芳馨·茉蕊儿觉醒 (3613) ----------
  PRIMITIVES.moruierTurnStart = (_node, ctx) => {
    const self = ctx.self;
    const foe = ctx.foe ?? ctx.target;
    const state = ctx.state;
    if (!self || self.hp <= 0 || ctx.approx || (state?.boss ?? 0) !== 0) return false;
    const side = ctx.side >= 0 ? ctx.side : findSide(state, self);
    if (side !== 0 && side !== 1) return false;
    const kind = state?._roundChoiceKinds?.[1 - side];
    if (!kind) return false;
    const ts = ensureTs(self);
    const round = state?.round ?? 0;

    if (kind === 'attack') {
      const avail = (foe?.moves || []).filter(m => m && m.pp > 0);
      if (avail.length > 0) {
        const picked = avail[Math.floor((ctx.random ?? Math.random)() * avail.length)];
        picked.pp = 0;
        ctx.log?.(`${self.name} 魂印感应对手使用攻击技能，令 ${foe.name} 的「${picked.name || picked.id}」PP 归零`);
      }
      ts['moruier:capRound'] = round;
      ctx.log?.(`${self.name} 当回合受到的技能攻击伤害上限为最大体力的 1/3`);
      return true;
    }
    if (kind === 'status') {
      ts['moruier:statusImmRound'] = round;
      ctx.log?.(`${self.name} 魂印感应对手使用属性技能，当回合免疫异常状态与能力下降`);
      return true;
    }
    if (kind === 'none') {
      const cur = moruierCores(self);
      const next = Math.min(3, cur + 1);
      ts['moruier:cores'] = {k: 'counter', a: 1, p: 0, l: 0, b: round, e: 0, n: next};
      ctx.log?.(`${self.name} 魂印感应对手未使用技能，获得 1 颗「灵茉之芯」（当前 ${next}/3）`);
      return true;
    }
    return false;
  };
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, 'b9a:moruierBlessing',
  ({ fighter, battle }) => moruierBlocksStatus(fighter, battle), { priority: 10 });
registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b9a:suojie',
  ({ fighter, id, battle }) => (battle?.boss ?? 0) === 0 && suojieBlocksStatus(fighter, id), { priority: 70 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b9a:moruier',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && moruierBlocksStatDown(fighter, battle), { priority: 70 });
registerRule(RULE_CHANNELS.SKILL_DAMAGE_CAP, 'b9a:moruierDamageCap',
  ({ defender, amount, channel, ignoreDamageCap, state, log }) => {
    if (channel !== 'attack' || !defender?.traitState) return null;
    if (defender.traitState['moruier:capRound'] !== (state?.round ?? -1)) return null;
    const next = moruierDamageCap(defender, amount, { state, isSkillAttackDmg: true, ignoreDamageCap, log });
    return { amount: next, capped: next < amount, capPresent: true };
  }, { priority: 100 });
