// Meta Top 30 Batch 4B soul primitives:
// 天启帝君 (849), 星光·艾欧丽娅 (2097), 星辰万象·天启星魂 (1879), 镇世神岳·玄武 (2144), 湮灭之主·咤克斯 (1973).
import {RULE_CHANNELS, registerRule, queryRuleAny} from '../kernel/rule-center.mjs';
import {BATTLE_EVENTS, emitBattleEvent} from '../kernel/event-center.mjs';
import {applyChanneledDamage, applyChanneledDamageResult, applyOutgoingAmp, clearStageSign, addStage, STAT_KEYS, replenishGuards} from '../effects/ops.mjs';
import {wasDamagePreventedOrResisted} from '../damage-result.mjs';
import {registerStayStateKeys} from './spirit-helpers.mjs';

registerStayStateKeys(['star:dialGuard', 'star:nextStarQiRound']);
import {applyStatus, applyStatusResult, STATUS_DEFS, hasSubjugated} from '../statuses.mjs';
import {starDialTicks, isStarDialReturning, addDevilCurse, devilCurseLayers} from '../effects/meta-batch4b.mjs';
import {liumengOnInstantKillDefeat} from './meta-ops-b12b.mjs';

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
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

function teamOf(state, side) {
  if (Array.isArray(state?.teams?.[side])) return state.teams[side];
  const f = state?.fighters?.[side];
  return f ? [f] : [];
}

function hasSoulOp(f, opName) {
  return Boolean(f?.traits?.some(r => r?.op === opName || r?.then?.some?.(a => a?.op === opName)));
}

// =================== 镇世神岳·玄武 (2144) Helpers ===================

export function hasAliveXuanwuInBag(state) {
  if (!state || (state.boss ?? 0) !== 0) return false;
  for (let s = 0; s < 2; s++) {
    for (const f of teamOf(state, s)) {
      if (f && f.monsterId === 4995 && f.hp > 0 && !f.vanished && hasSoulOp(f, 'xuanwuTurnStart')) {
        return true;
      }
    }
  }
  return false;
}

export function xuanwuBlocksTypeStrip(state, target, source) {
  if (!state || (state.boss ?? 0) !== 0 || !target) return false;
  const tSide = findSide(state, target);
  if (tSide < 0) return false;
  const sSide = source ? findSide(state, source) : 1 - tSide;
  if (sSide === tSide) return false; // 仅对手剥离受阻
  return teamOf(state, tSide).some(f => f && f.monsterId === 4995 && f.hp > 0 && !f.vanished && hasSoulOp(f, 'xuanwuTurnStart'));
}

export function qitunLayers(f) {
  return Math.max(0, Math.min(5, f?.traitState?.['counter:qitun']?.n ?? 0));
}

export function hasBafangZhenwudi(f) {
  if (!f) return false;
  if (f.traitState?.['xuanwu:bafangPerm']?.a === 1) return true;
  return (f.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'bafangZhenwudi');
}

function grantBafangTurns(fighter, turns, log) {
  if (!fighter || fighter.hp <= 0 || !(turns > 0)) return;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  const ex = fighter.effects.find(e => e.spec?.op === 'bafangZhenwudi');
  if (ex) ex.turns = Math.max(ex.turns ?? 0, turns);
  else fighter.effects.push({id: 2144, kind: 'turn', turns, hits: null, shield: null, bind: 'self', origin: 'soul', spec: {op: 'bafangZhenwudi'}});
  log?.(`${fighter.name} 获得 ${turns} 回合「八方真武帝」`);
}

export function gainQitunLayer(fighter, round, log) {
  if (!fighter || fighter.hp <= 0) return false;
  const st = ensureTs(fighter);
  const cur = qitunLayers(fighter);
  if (cur >= 5) return false;
  if (st['xuanwu:qitunRound']?.b === round) return false;
  const next = cur + 1;
  st['counter:qitun'] = {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: next};
  st['xuanwu:qitunRound'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
  log?.(`${fighter.name} 获得 1 层「气吞山河」（当前 ${next}/5 层）`);
  if (next >= 5) {
    st['xuanwu:bafangPerm'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
    log?.(`${fighter.name}「气吞山河」达到 5 层，本场战斗永久拥有「八方真武帝」！`);
  }
  return true;
}

export function onStatusChanceXuanwu(state, attacker, victim, chancePct, log) {
  if (!state || (state.boss ?? 0) !== 0 || !victim || victim.hp <= 0) return;
  if (attacker === victim) return;
  if (!(chancePct < 100)) return;
  if (victim.monsterId === 4995 && hasSoulOp(victim, 'xuanwuTurnStart')) {
    gainQitunLayer(victim, state.round ?? 0, log);
  }
}

function triggerXuanwuActBranch(ctx, actorMovedFirst) {
  const self = ctx.self;
  const foe = ctx.foe;
  if (!self || self.hp <= 0 || !foe || actorMovedFirst == null) return false;
  if (actorMovedFirst === true) {
    // 双方先出手时：令对手 PP 值最低的首位技能 PP 值 -1，若为 0 则自身恢复所有 PP 并获 2 回合八方真武帝
    const moves = foe.moves || [];
    let low = null;
    for (const m of moves) {
      if (low == null || m.pp < low.pp) low = m;
    }
    if (low) {
      if (low.pp > 0) {
        low.pp = Math.max(0, low.pp - 1);
        ctx.log?.(`${self.name} 触发先手分支：令 ${foe.name} PP 最低的首位技能 PP-1（剩余 ${low.pp}）`);
      } else {
        for (const sl of self.moves || []) if (sl.maxPp != null) sl.pp = sl.maxPp;
        ctx.log?.(`${self.name} 触发先手分支：对手最低 PP 技能为 0，恢复自身所有 PP`);
        if (!ctx.observed) grantBafangTurns(self, 2, ctx.log);
      }
    }
  } else {
    // 双方后出手后：自身恢复双防值 25% 的体力并附加恢复量的百分比伤害，对手免疫百分比伤害时改为令对手石化且自身获 2 回合八方真武帝
    const amt = Math.floor(((self.stats.def + self.stats.spDef) * 25) / 100);
    const wasFull = self.hp >= self.maxHp;
    const g = ctx.heal(self, amt);
    const healBlocked = (self.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'healReduce' && e.spec.pct >= 100);
    const pinkAmt = g > 0 ? g : (wasFull && !healBlocked ? amt : 0);
    if (pinkAmt > 0 && foe.hp > 0) {
      const res = applyChanneledDamageResult(ctx, foe, pinkAmt, 'percent');
      // 使用 DamageResult 精确区分免疫/100%抗性与护罩吸收（排除臣服与观测回放）
      if (!ctx.observed && wasDamagePreventedOrResisted(res) && res.reason !== 'subjugated') {
        if (!ctx.blocksStatus?.(foe, 9)) {
          applyStatusResult(foe, 9, null, ctx.log, self, ctx.random);
        }
        grantBafangTurns(self, 2, ctx.log);
      }
    }
  }
  return true;
}

export function onFoeSkillCompleteB4B(ctx, actorMovedFirst) {
  // ctx.self = defender (potential 玄武), ctx.foe = actor who just used a skill
  if (!ctx || ctx.approx || (ctx.state?.boss ?? 0) !== 0) return false;
  const self = ctx.self;
  if (!self || self.hp <= 0 || self.monsterId !== 4995 || !hasSoulOp(self, 'xuanwuTurnStart')) return false;
  return triggerXuanwuActBranch(ctx, actorMovedFirst);
}

// =================== 星光·艾欧丽娅 (2097) 骑士决斗 Helpers ===================

export function hasKnightDuel(f) {
  return f?.traitState?.['aiou:duel']?.a === 1;
}

export function isDuelDefeatActive(f) {
  if (!f || f.traitState?.['aiou:duelDefeat']?.a !== 1) return false;
  // 自身为己方最后一只精灵时，骑士决斗·落败失效
  return (f.teamAlive ?? 1) > 1;
}

export function hasKnightDuelAny(f) {
  return hasKnightDuel(f) || isDuelDefeatActive(f);
}

export function syncDuelCrisis(state) {
  if (!state) return;
  if (!state.sideState) state.sideState = [{}, {}];
  for (let s = 0; s < 2; s++) {
    const team = teamOf(state, s);
    let activeDefeats = 0;
    for (const f of team) {
      if (isDuelDefeatActive(f)) activeDefeats += 1;
    }
    const base = state.sideState[s].baseCrisis ?? 0;
    state.sideState[s].crisis = base + activeDefeats;
  }
}

export function getSideCrisis(state, side) {
  syncDuelCrisis(state);
  return state?.sideState?.[side]?.crisis ?? 0;
}

export function hasUsableFifthSkill(fighter, canUseSlotFn) {
  if (!fighter?.moves?.length) return false;
  return fighter.moves.some(sl => sl.fifth && (canUseSlotFn ? canUseSlotFn(fighter, sl) : sl.pp > 0));
}

export function isDuelImmobilized(fighter, foe, canUseSlotFn) {
  if (!fighter) return false;
  if (hasKnightDuel(fighter)) {
    return !hasUsableFifthSkill(fighter, canUseSlotFn);
  }
  if (isDuelDefeatActive(fighter) && foe?.monsterId === 4911) {
    return !hasUsableFifthSkill(fighter, canUseSlotFn);
  }
  return false;
}

export function resolveDuelMoveConversion(self, move, slot, data, canUseSlotFn, getMoveFn, log) {
  if (!self?.traitState?.['aiou:duelConvertFifth']?.a) {
    return {move, slot, immobilized: false};
  }
  delete self.traitState['aiou:duelConvertFifth'];
  const fifthSlot = (self.moves || []).find(sl => sl.fifth && (canUseSlotFn ? canUseSlotFn(self, sl) : sl.pp > 0));
  if (!fifthSlot) {
    log?.(`${self.name} 受「骑士决斗」影响，没有可使用的第五技能，无法行动`);
    return {move: null, slot: null, immobilized: true};
  }
  const fifthMove = getMoveFn ? getMoveFn(data, fifthSlot.id) : move;
  if (fifthMove && fifthSlot.id !== move?.ID) {
    log?.(`${self.name} 受「骑士决斗」影响，本次技能转化为第五技能「${fifthMove.Name}」`);
    return {move: fifthMove, slot: fifthSlot, immobilized: false};
  }
  return {move: fifthMove || move, slot: fifthSlot, immobilized: false};
}

export function onFighterLeaveDuel(state, fighter, reason, log) {
  if (!state || !fighter || !hasKnightDuel(fighter)) return;
  delete fighter.traitState['aiou:duel'];
  delete fighter.traitState['aiou:duelConvertFifth'];
  const mySide = findSide(state, fighter);
  if (reason === 'ko' || reason === 'voluntarySwitch') {
    const turns = fighter.monsterId === 4911 ? 4 : 999;
    ensureTs(fighter)['aiou:duelDefeat'] = {k: 'counter', a: 1, p: 0, l: 1, b: state.round ?? 0, e: 0, n: turns};
    log?.(`${fighter.name} 的「骑士决斗」转化为「骑士决斗·落败」（己方危机感+1${fighter.monsterId === 4911 ? '，持续 4 回合' : ''}）`);
  } else {
    log?.(`${fighter.name} 解除「骑士决斗」`);
  }
  // 对手的骑士决斗消失时，自身解除骑士决斗
  if (mySide >= 0) {
    const foe = state.fighters?.[1 - mySide];
    if (foe && hasKnightDuel(foe)) {
      delete foe.traitState['aiou:duel'];
      delete foe.traitState['aiou:duelConvertFifth'];
      log?.(`${foe.name} 因对手骑士决斗消失，解除「骑士决斗」`);
    }
  }
  syncDuelCrisis(state);
}

export function tickDuelDefeatDurations(state, log) {
  if (!state) return;
  for (let s = 0; s < 2; s++) {
    for (const f of teamOf(state, s)) {
      if (!f || f.monsterId !== 4911) continue;
      const def = f.traitState?.['aiou:duelDefeat'];
      if (def?.a === 1 && def.n < 900) {
        if (def.b === state.round) continue; // 本回合刚附加不立即扣减
        def.n -= 1;
        if (def.n <= 0) {
          delete f.traitState['aiou:duelDefeat'];
          log?.(`${f.name} 的「骑士决斗·落败」持续时间结束`);
        }
      }
    }
  }
  syncDuelCrisis(state);
}

// =================== 湮灭之主·咤克斯 (1973) & 统一秒杀 Helpers ===================

export function interceptInstantKill(state, attacker, target, log) {
  if (!target || target.hp <= 0) return true;
  const tgtSide = findSide(state, target);
  return queryRuleAny(RULE_CHANNELS.IMMUNE_INSTANT_KILL, { state, attacker, target, tgtSide, log });
}

export function applyDevilCurseSameHpKill(state, attacker, target, origHp, log, syncTeamCountsFn = null) {
  if (!state || (state.boss ?? 0) !== 0 || !attacker || !(origHp > 0)) return 0;
  if (devilCurseLayers(attacker) < 1) return 0;
  const tgtSide = findSide(state, target);
  if (tgtSide < 0 || !Array.isArray(state.teams?.[tgtSide])) return 0;
  let extra = 0;
  for (const mate of state.teams[tgtSide]) {
    if (mate && mate !== target && mate.hp > 0 && mate.hp === origHp) {
      mate.hp = 0;
      extra += 1;
      log?.(`${attacker.name}「魔王咒怨」触发，额外秒杀同体力（${origHp}）的 ${mate.name}！`);
    }
  }
  if (extra > 0) syncTeamCountsFn?.(state);
  return extra;
}

export function executeInstantKill(state, attacker, target, log, {syncTeamCountsFn = null, noteKoFn = null} = {}) {
  if (!target || target.hp <= 0) return 0;
  const tgtSide = findSide(state, target);
  if (interceptInstantKill(state, attacker, target, log)) {
    emitBattleEvent(state, BATTLE_EVENTS.INSTANT_KILL_RESOLVED, { attacker, target, origHp: target.hp, tgtSide, blocked: true });
    return 0;
  }
  const origHp = target.hp;
  target.hp = 0;
  log?.(`${target.name} 被秒杀（体力归 0）`);
  noteKoFn?.(target);
  if ((state?.boss ?? 0) === 0 && tgtSide >= 0) {
    liumengOnInstantKillDefeat(state, tgtSide, attacker, log);
  }
  applyDevilCurseSameHpKill(state, attacker, target, origHp, log, syncTeamCountsFn);
  syncTeamCountsFn?.(state);
  emitBattleEvent(state, BATTLE_EVENTS.INSTANT_KILL_RESOLVED, { attacker, target, origHp, tgtSide, blocked: false });
  return origHp;
}

function performStarQi(self, statusEndRound, log, random) {
  const st = ensureTs(self);
  if ((self.statuses?.length ?? 0) > 0) {
    self.statuses = [];
    st['star:statusEndedRound'] = {k: 'mark', a: 1, p: 0, l: 0, b: statusEndRound, e: 0};
    log?.(`${self.name} 星启解除自身异常状态`);
  }
  const atk = self.stats?.atk ?? 300;
  const spAtk = self.stats?.spAtk ?? 300;
  if (atk > spAtk) {
    applyStatus(self, 29, 2, log, self, false, random, {convert: true});
  } else if (spAtk > atk) {
    applyStatus(self, 33, 2, log, self, false, random, {convert: true});
  }
  // 双攻相等（atk === spAtk）时星启不附加星赐或星哲
}

/** Check if Batch 4B souls block status (天启帝君 / 天启星魂星赐星哲). */
export function metaBatch4BBlocks(holder, kind, statusId) {
  if (!holder) return false;
  if (holder.monsterId === 3550 && kind === 'status') return true; // 帝君之御：免疫异常状态
  if (holder.monsterId === 4677 && kind === 'status') {
    const hasXingci = (holder.statuses || []).some(s => s.id === 29);
    const hasXingzhe = (holder.statuses || []).some(s => s.id === 33);
    if (hasXingci && hasXingzhe && STATUS_DEFS[statusId]?.control) return true;
    if (hasXingci && statusId === 6) return true; // 疲惫
    if (hasXingzhe && statusId === 7) return true; // 害怕
  }
  if (kind === 'status' && devilCurseLayers(holder) >= 10 && STATUS_DEFS[statusId]?.control) {
    return true; // 魔王咒怨 ≥10 层免疫控制类异常（咤克斯 / 琉梦 SE 2305 通用）
  }
  return false;
}

export function installMetaB4BPrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    // =================== 天启帝君 (849) ===================
    tianqiEntry(_node, ctx) {
      if (ctx.approx || !ctx.state?.teams) return false;
      const st = ensureTs(ctx.self);
      const side = ctx.state.fighters.indexOf(ctx.self);
      if (side < 0) return false;
      const firstOrNoDecay = !st['tianqi:entered'] || st['tianqi:noDecay']?.a === 1;
      const frac = firstOrNoDecay ? 3 : 9;
      st['tianqi:entered'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      if (st['tianqi:noDecay']) st['tianqi:noDecay'].a = 0;

      // 帝君之罚：对方场下存活精灵受 1/3 (或 1/9) 最大体力扣除（最低留 1 血；双方背包有武心婵时不触发）
      const blockedByWuxin = [0, 1].some(s => (ctx.state.teams?.[s] || [ctx.state.fighters[s]]).some(m => m?.monsterId === 4500));
      const foeSide = 1 - side;
      const foeAct = ctx.state.active?.[foeSide];
      let foeHit = 0;
      if (!blockedByWuxin) {
        for (let k = 0; k < ctx.state.teams[foeSide].length; k++) {
          const m = ctx.state.teams[foeSide][k];
          if (k !== foeAct && m.hp > 1) {
            const d = Math.floor(m.maxHp / frac);
            m.hp = Math.max(1, m.hp - d);
            foeHit++;
          }
        }
      }
      // 帝君之赐：己方场下存活精灵回 1/3 (或 1/9) 最大体力
      const myAct = ctx.state.active?.[side];
      let myHeal = 0;
      for (let k = 0; k < ctx.state.teams[side].length; k++) {
        const m = ctx.state.teams[side][k];
        if (k !== myAct && m.hp > 0) {
          m.hp = Math.min(m.maxHp, m.hp + Math.floor(m.maxHp / frac));
          myHeal++;
        }
      }
      if (foeHit || myHeal) ctx.log(`${ctx.self.name} 发动帝君之罚/赐（1/${frac}）：重创敌方 ${foeHit} 只、回复己方 ${myHeal} 只场下精灵`);
      return true;
    },

    tianqiDamageBlock(_node, ctx) {
      // 帝君之御：免疫固定伤害与百分比伤害
      if (ctx.channel === 'fixed' || ctx.channel === 'percent') {
        ctx.incomingMul = 0;
        return true;
      }
        return false;
    },

    tianqiOutgoing(_node, ctx) {
      const dead = ctx.self.teamDead ?? 0;
      if (dead > 0) {
        ctx.outgoingMul *= (100 + dead * 10) / 100;
        return true;
      }
        return false;
    },

    tianqiIncoming(_node, ctx) {
      const dead = ctx.self.teamDead ?? 0;
      if (dead > 0) {
        ctx.incomingMul *= Math.max(0.4, (100 - dead * 10) / 100);
        return true;
      }
        return false;
    },

    tianqiAfterAttack(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      // 帝君之阵：对方每有一只场下存活精灵，自身回复 1/10 最大体力并附加等量百分比伤害
      const foeBenchAlive = Math.max(0, (ctx.foe.teamAlive ?? 1) - (ctx.foe.hp > 0 ? 1 : 0));
      if (foeBenchAlive > 0) {
        const want = Math.floor((ctx.self.maxHp * foeBenchAlive) / 10);
        const g = ctx.heal(ctx.self, want);
        if (g > 0 && ctx.foe.hp > 0) applyChanneledDamage(ctx, ctx.foe, g, 'percent');
        return true;
      }
        return false;
    },

    tianqiTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      // 帝君之威：最后一只时锁回合；对手最后一只时封其回血
      if ((ctx.self.teamAlive ?? 1) === 1) {
        ctx.self.effects.push({id: 849, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul', spec: {op: 'lockRound'}});
      }
      if (ctx.foe && (ctx.foe.teamAlive ?? 1) === 1) {
        ctx.foe.effects.push({id: 849, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'target', origin: 'soul', spec: {op: 'healReduce', pct: 100}});
      }
      return true;
    },

    tianqiOnKo(_node, ctx) {
      if (ctx.approx || !ctx.state?.teams) return false;
      const side = ctx.state.fighters.indexOf(ctx.self);
      if (side < 0) return false;
      const foeSide = 1 - side;
      const foeAct = ctx.state.active?.[foeSide];
      const bench = ctx.state.teams[foeSide].filter((m, k) => k !== foeAct && m.hp > 0);
      if (bench.length && ctx.random() * 100 < 30) {
        const victim = bench[Math.floor(ctx.random() * bench.length)];
        victim.hp = 0;
        ctx.log(`${ctx.self.name} 帝君之殒触发！敌方场下 ${victim.name} 直接阵亡！`);
        return true;
      }
        return false;
    },

    // =================== 星光·艾欧丽娅 (2097) ===================
    aiouEntry(_node, ctx) {
      if (ctx.approx) return false;
      // 每次登场时，若双方均不处于骑士决斗类状态，则为双方附加骑士决斗
      if (hasKnightDuelAny(ctx.self) || (ctx.foe && hasKnightDuelAny(ctx.foe))) {
        return false;
      }
      const st = ensureTs(ctx.self);
      st['aiou:duel'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      st['aiou:2505used'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      if (ctx.self.statuses?.length) {
        ctx.self.statuses = [];
        ctx.log?.(`${ctx.self.name} 进入「骑士决斗」，解除自身异常状态`);
      }
      if (ctx.foe) {
        const fst = ensureTs(ctx.foe);
        fst['aiou:duel'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        if (ctx.foe.statuses?.length) {
          ctx.foe.statuses = [];
          ctx.log?.(`${ctx.foe.name} 进入「骑士决斗」，解除自身异常状态`);
        }
        // 进入骑士决斗时，对手下次使用的技能转化为其的第五技能（双方互挂）
        fst['aiou:duelConvertFifth'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0};
        st['aiou:duelConvertFifth'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0};
      }
      ctx.log?.(`${ctx.self.name} 发起「骑士决斗」！`);
      return true;
    },

    aiouTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (ctx.self.hp > ctx.foe.hp) {
        for (const k of STAT_KEYS) addStage(ctx.self, k, 1);
        for (const sl of ctx.self.moves || []) if (sl.maxPp != null) sl.pp = Math.min(sl.maxPp, sl.pp + 4);
      } else if (ctx.self.hp < ctx.foe.hp) {
        st['aiou:lowHp'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
      }
      return true;
    },

    aiouPrio(_node, ctx) {
      if (ctx.self.traitState?.['aiou:lowHp']?.b === (ctx.state?.round ?? 0)) {
        ctx.priorityAdd += 1;
        return true;
      }
        return false;
    },

    aiouOutgoing(_node, ctx) {
      if (ctx.self.traitState?.['aiou:lowHp']?.b === (ctx.state?.round ?? 0)) {
        ctx.ignoreFoeUp = true;
        return true;
      }
        return false;
    },

    aiouSurviveLethal(_node, ctx) {
      if (ctx.approx || (ctx.self.teamAlive ?? 1) !== 1) return false;
      if ((ctx.self.stats?.spd ?? 0) <= 0) return false;
      ctx.self.stats.spd = Math.max(0, ctx.self.stats.spd - 170);
      ctx.surviveKeep = Math.max(ctx.surviveKeep ?? 0, 1);
      ctx.log(`${ctx.self.name} 最后存活触发不屈，牺牲 170 速度保留 1 点体力（剩余速度 ${ctx.self.stats.spd}）`);
      return true;
    },

    // =================== 星辰万象·天启星魂 (1879) ===================
    starSoulEntry(_node, ctx) {
      if (ctx.approx) return false;
      // 每次登场进行星启：先解除自身异常（若清除成功记录当/下回合异常结束），再依双攻大小获 2 回合星赐(29)或星哲(33)（双攻相等不附加）
      const curRound = ctx.state?.round ?? 0;
      const targetRound = (curRound === 0 || ctx.state?.phase === 'switch') ? curRound + 1 : curRound;
      performStarQi(ctx.self, targetRound, ctx.log, ctx.random);
      return true;
    },

    starSoulPrio(_node, ctx) {
      if (!ctx.move) return false;
      let effCat = Number(ctx.move.Category);
      if (ctx.move.SideEffect?.includes(2210) || ctx.move.ID === 28810) {
        const hasXingci = (ctx.self?.statuses || []).some(s => s.id === 29);
        const hasXingzhe = (ctx.self?.statuses || []).some(s => s.id === 33);
        if (hasXingzhe && !hasXingci) effCat = 2;
        else if (hasXingci && !hasXingzhe) effCat = 1;
      }
      if (effCat === 2) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    starSoulOutgoing(_node, ctx) {
      // 计算攻击伤害时双攻视为二者之和
      const a = ctx.self.stats?.atk ?? 300;
      const sa = ctx.self.stats?.spAtk ?? 300;
      const effCat = Number(ctx.overrideCategory ?? ctx.move?.Category);
      const used = effCat === 2 ? sa : a;
      if (used > 0) {
        ctx.outgoingMul *= (a + sa) / used;
        return true;
      }
      return false;
    },

    starSoulAfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      if (!ctx.move) return false;
      let effCat = Number(ctx.move.Category);
      if (ctx.move.SideEffect?.includes(2210) || ctx.move.ID === 28810) {
        const hasXingci = (ctx.self?.statuses || []).some(s => s.id === 29);
        const hasXingzhe = (ctx.self?.statuses || []).some(s => s.id === 33);
        if (hasXingci && !hasXingzhe) effCat = 1;
        else if (hasXingzhe && !hasXingci) effCat = 2;
      }
      if (effCat === 1) {
        const amt = Math.floor(((ctx.foe.stats.def + ctx.foe.stats.spDef) * 30) / 100);
        const d = applyChanneledDamage(ctx, ctx.foe, amt, 'percent');
        if (d > 0) ctx.heal(ctx.self, d);
        return true;
      }
      return false;
    },

    starSoulTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      const dial = st['counter:starDial'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      if (isStarDialReturning(ctx.self)) {
        // 回返期间：免疫对手攻击 + 每回合触发覆宙星回（effectDes 438：附加 120 点神秘·轮回系(123)伤害并令星盘回返 1 个刻度）
        ctx.grantAttackImmune?.(ctx.self, {turns: 1});
        if (ctx.foe?.hp > 0) {
          const eff = ctx.effectiveness ? ctx.effectiveness(123, ctx.foe.type) : 1;
          const raw = Math.floor(120 * eff);
          const dealt = raw > 0 ? ctx.damage(ctx.foe, raw, {channel: 'direct', source: ctx.self}) : 0;
          ctx.log?.(`${ctx.self.name} 触发「覆宙星回」，对 ${ctx.foe.name} 造成 ${dealt} 点神秘·轮回系伤害（克制 ×${eff}）`);
        }
        dial.n = Math.max(0, dial.n - 1);
        st['counter:starDial'] = dial;
        if (dial.n <= 0) st['star:returning'].a = 0;
        return true;
      }
      // 上回合转动星盘预约的「下回合末星启」：先执行星启（若清除残余星赐/星哲则立即触发当回合异常结束）
      if (st['star:nextStarQiRound']?.b === round) {
        st['star:nextStarQiRound'].b = -1;
        performStarQi(ctx.self, round, ctx.log, ctx.random);
      }
      // 本回合有异常状态结束（自然到期 / 2207 / 星启解除砥砺或残余星赐星哲）-> 转动星盘 1 刻
      if (st['star:statusEndedRound']?.b === round) {
        dial.n = Math.min(12, dial.n + 1);
        st['counter:starDial'] = dial;
        // 下回合伤害额外减少 99%（红/固/粉伤）+ 战斗阶段末随机清对手 1 技能 PP + 下回合末再次星启
        st['star:dialGuard'] = {k: 'counter', a: 1, p: 0, l: 1, b: round, e: 0};
        st['star:nextStarQiRound'] = {k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: 0};
        ctx.log(`${ctx.self.name} 星盘转动至第 ${dial.n} 刻（下回合伤害额外减少 99% 且预约下回合末星启）`);
        if (dial.n >= 12) {
          st['star:returning'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
          ctx.log(`${ctx.self.name} 星盘满 12 刻，进入回返期！`);
        }
        return true;
      }
        return false;
    },

    // =================== 镇世神岳·玄武 (2144) ===================
    xuanwuBattleStart(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      if (!st['once:xuanwuStat']) {
        st['once:xuanwuStat'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        const add = Math.floor(((ctx.self.stats.def + ctx.self.stats.spDef) * 15) / 100);
        for (const k of ['atk', 'def', 'spAtk', 'spDef']) ctx.self.stats[k] += add;
        ctx.self.maxHp += add;
        ctx.self.hp += add;
        ctx.log(`${ctx.self.name} 双防 15%（+${add}）转化至除速度外全能力`);
      }
      return true;
    },

    xuanwuEntry(node, ctx) {
      return PRIMITIVES.xuanwuBattleStart(node, ctx);
    },

    xuanwuTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const hasUp = STAT_KEYS.some(k => (ctx.self.stages?.[k] ?? 0) > 0);
      if (!hasUp) {
        const existing = (ctx.self.effects || []).find(e => e.id === 2144 && e.spec?.op === 'immuneStatusCharges');
        if (existing) {
          existing.spec.left = Math.max(existing.spec.left ?? 0, 1);
        } else {
          ctx.self.effects.push({
            id: 2144, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true, origin: 'soul',
            spec: {op: 'immuneStatusCharges', left: 1},
          });
        }
        const st = ensureTs(ctx.self);
        st['xuanwu:immuneKill'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0};
      }
      return true;
    },

    xuanwuOutgoing(_node, ctx) {
      const layers = qitunLayers(ctx.self);
      if (layers <= 0) return false;
      applyOutgoingAmp(ctx, layers * 20, {extra: false});
      return true;
    },

    xuanwuIncoming(_node, ctx) {
      const layers = qitunLayers(ctx.self);
      if (layers <= 0) return false;
      ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + layers * 20;
      return true;
    },

    xuanwuDamageBlock(_node, ctx) {
      if (!hasBafangZhenwudi(ctx.self)) return false;
      if (ctx.channel === 'fixed' || ctx.channel === 'percent' || ctx.channel === 'attribute'
          || (ctx.channel === 'direct' && ctx.source && ctx.source !== ctx.self)) {
        ctx.incomingMul = 0;
        return true;
      }
      return false;
    },

    xuanwuAfterSkill(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      return triggerXuanwuActBranch(ctx, ctx.movedFirst ?? null);
    },

    xuanwuAfterAttack(node, ctx) {
      return PRIMITIVES.xuanwuAfterSkill(node, ctx);
    },

    // =================== 湮灭之主·咤克斯 (1973) ===================
    zhakesiBattleStart(_node, ctx) {
      if (ctx.approx || !ctx.state) return false;
      const st = ensureTs(ctx.self);
      if (st['once:zhakesiShunshaScan']) return false;
      st['once:zhakesiShunshaScan'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      const mySide = ctx.side >= 0 ? ctx.side : findSide(ctx.state, ctx.self);
      if (mySide < 0) return false;
      const foeTeam = teamOf(ctx.state, 1 - mySide);
      let cnt = 0;
      for (const m of foeTeam) {
        if (m && m.characteristic === 'shunsha') cnt += 1;
      }
      if (cnt > 0) {
        addDevilCurse(ctx.self, cnt, ctx.log);
      }
      return cnt > 0;
    },
    zhakesiOutgoing(_node, ctx) {
      const layers = devilCurseLayers(ctx.self);
      if (layers <= 0) return false;
      applyOutgoingAmp(ctx, layers * 5, {extra: false});
      if (!ctx.approx && ctx.foe && ctx.random() * 100 < layers * 3) {
        // 新保底伤害时点（时点一览 §5.1 第 10 步）：晚于大部分增伤、早于减伤
        ctx.preReduceFloor = Math.max(ctx.preReduceFloor ?? 0, ctx.foe.maxHp);
      }
      return true;
    },

    zhakesiIncoming(_node, ctx) {
      const layers = devilCurseLayers(ctx.self);
      if (layers <= 0) return false;
      ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + layers * 5;
      return true;
    },

    zhakesiAfterHit(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      if (ctx.self.hp >= ctx.self.maxHp) {
        ctx.clearRound?.(ctx.foe);
        clearStageSign(ctx.foe, 'up');
      } else {
        const half = Math.floor((ctx.self.maxHp - ctx.self.hp) * 0.5);
        if (half > 0) {
          replenishGuards(ctx, 1973, half, half);
        }
      }
      return true;
    },

    zhakesiAfterAttack(_node, ctx) {
      if (ctx.approx || ctx.koEffectsBlocked) return false;
      if (ctx.foe && ctx.foe.hp <= 0) {
        for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) ctx.self.stats[k] += 35;
        ctx.self.maxHp += 35;
        ctx.self.hp += 35;
        addDevilCurse(ctx.self, 2, ctx.log);
        return true;
      }
      return false;
    },

    zhakesiTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      if (ctx.foe?._usedSkillRound !== ctx.state.round) return false;
      const tot = (ctx.self.shield ?? 0) + (ctx.self.barrier ?? 0);
      if (tot > 0 && ctx.self.hp < ctx.self.maxHp) {
        ctx.heal(ctx.self, tot);
        return true;
      }
        return false;
    },

    zhakesiOnKo(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const cut = Math.floor(ctx.foe.maxHp * 0.35);
      ctx.foe.maxHp = Math.max(1, ctx.foe.maxHp - cut);
      ctx.foe.hp = Math.min(ctx.foe.hp, ctx.foe.maxHp);
      ctx.log(`${ctx.self.name} 阵亡反噬，削减 ${ctx.foe.name} 35%（-${cut}）体力上限`);
      return true;
    },
  });
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b4b:blocks',
  ({ fighter, id, battle }) => (battle?.boss ?? 0) === 0 && metaBatch4BBlocks(fighter, 'status', id), { priority: 40 });
registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b4b:blocks',
  ({ fighter, id, battle }) => (battle?.boss ?? 0) === 0 && metaBatch4BBlocks(fighter, 'statDown', id), { priority: 50 });
registerRule(RULE_CHANNELS.IMMUNE_INSTANT_KILL, 'b4b:xuanwuImmuneKill',
  ({ state, target, log }) => {
    if ((state?.boss ?? 0) !== 0 || target.traitState?.['xuanwu:immuneKill']?.b !== (state?.round ?? -1)) return false;
    log?.(`${target.name} 当回合免疫秒杀！`);
    return true;
  }, { priority: 10 });
registerRule(RULE_CHANNELS.IMMUNE_INSTANT_KILL, 'b4b:zhakesiConvertKill',
  ({ state, attacker, target, tgtSide, log }) => {
    if ((state?.boss ?? 0) !== 0 || tgtSide < 0) return false;
    const attSide = attacker ? findSide(state, attacker) : 1 - tgtSide;
    if (attSide === tgtSide) return false;
    const bagZhakesi = teamOf(state, tgtSide).filter(
      f => f && f.monsterId === 4762 && !f.vanished && hasSoulOp(f, 'zhakesiOutgoing'),
    );
    if (bagZhakesi.length === 0) return false;
    for (const z of bagZhakesi) {
      addDevilCurse(z, 1, log);
      log?.(`${z.name} 位于出战背包，将对手的秒杀效果改为自身获得 1 层「魔王咒怨」`);
    }
    return true;
  }, { priority: 30 });
