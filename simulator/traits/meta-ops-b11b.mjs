import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {
  STAT_KEYS, addStage, applyChanneledDamage, hasStatUp,
} from '../effects/ops.mjs';
import { registerStayStateKeys } from './spirit-helpers.mjs';

registerStayStateKeys(['yingzhengJunlinUsedThisEntry', 'yingzhengLockTurns']);
import {
  STATUS_DEFS, applyStatusResult, engineStatusFromClient,
} from '../statuses.mjs';

// ---------- 内部通用工具 ----------
function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function isPvp(ctx, state = null) {
  return ((state ?? ctx?.state)?.boss ?? 0) === 0;
}

function getFoe(ctx) {
  return ctx?.target ?? ctx?.foe ?? null;
}

function getRound(ctx) {
  return ctx?.state?.round ?? ctx?.round ?? 0;
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  if (Array.isArray(state.fighters)) {
    const idx = state.fighters.indexOf(fighter);
    if (idx !== -1) return idx;
  }
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s += 1) {
      const team = state.teams[s];
      if (Array.isArray(team) && team.includes(fighter)) return s;
    }
  }
  return -1;
}

function hasTraitOp(fighter, op) {
  const check = (n) => {
    if (!n) return false;
    if (Array.isArray(n)) return n.some(check);
    if (typeof n !== 'object') return false;
    if (n.op === op) return true;
    if (n.then && check(n.then)) return true;
    if (n.else && check(n.else)) return true;
    if (n.actions && check(n.actions)) return true;
    return false;
  };
  return check(fighter?.traits);
}

function inflictStatus(victim, source, statusId, ctx, turns = null) {
  if (!victim || victim.hp <= 0 || statusId == null) return false;
  if (ctx?.blocksStatus?.(victim, statusId)) return false;
  return applyStatusResult(victim, statusId, turns, ctx?.log, source, ctx?.random)?.succeeded ?? false;
}

function emitLog(log, message) {
  if (!log) return;
  try {
    if (typeof log === 'function') log(message);
    else if (Array.isArray(log)) log.push(message);
    else if (typeof log.push === 'function') log.push(message);
    else if (typeof log.log === 'function') log.log(message);
  } catch {
    // 日志失败不影响战斗逻辑
  }
}

function parsePrimArgs(args) {
  let self = null;
  let foe = null;
  let ctx = null;
  let skill = null;
  const fighters = [];
  for (const a of args) {
    if (!a || typeof a !== 'object') continue;
    // Skip AST trait node objects ({op: '...'}) passed as arg0 by traits/index.mjs
    if (typeof a.op === 'string' && a.state === undefined && a.self === undefined && a.hp === undefined) continue;
    const isSkillLike = (a.category !== undefined || a.Category !== undefined || a.skillCategory !== undefined)
      && a.hp === undefined && a.maxHp === undefined && a.moves === undefined
      && a.traits === undefined && a.state === undefined;
    if (isSkillLike) {
      skill = a;
      continue;
    }
    const isFighterLike = a.maxHp !== undefined || a.moves !== undefined || a.traits !== undefined
      || a.monsterId !== undefined || a.hp !== undefined || a.soul !== undefined;
    const isCtxLike = a.state !== undefined || a.log !== undefined || a.heal !== undefined
      || a.random !== undefined || a.outgoingMul !== undefined || a.clearRound !== undefined
      || a.addShield !== undefined || a.self !== undefined || a.attacker !== undefined
      || a.user !== undefined || a.skill !== undefined || a.move !== undefined
      || a.currentSkill !== undefined || a.currentMove !== undefined || a.usedSkill !== undefined
      || a.round !== undefined || a.blocksStatus !== undefined || a.target !== undefined
      || a.foe !== undefined || a.approx !== undefined || a.isApprox !== undefined;
    if (isCtxLike && !isFighterLike) {
      ctx = a;
      continue;
    }
    if (isFighterLike) {
      fighters.push(a);
      continue;
    }
    if (!ctx) {
      ctx = a;
      continue;
    }
    fighters.push(a);
  }
  if (fighters.length > 0) self = fighters[0];
  if (fighters.length > 1) foe = fighters[1];
  if (!ctx) ctx = {};
  if (ctx && typeof ctx === 'object') {
    if (!self) self = ctx.self ?? ctx.attacker ?? ctx.user ?? ctx.source ?? null;
    if (!foe) foe = getFoe(ctx);
    if (!skill) {
      skill = ctx.skill ?? ctx.move ?? ctx.currentSkill ?? ctx.currentMove ?? ctx.usedSkill
        ?? ctx.usedMove ?? ctx.action?.skill ?? ctx.action?.move
        ?? ctx.currentAction?.skill ?? ctx.currentAction?.move ?? null;
    }
  }
  return { self, foe, ctx, skill };
}

function isAttackSkill(ctx, skill) {
  if (ctx?.isAttack === true || ctx?.isAttackSkill === true || ctx?.attackSkill === true) return true;
  if (ctx?.isAttack === false || ctx?.isAttackSkill === false || ctx?.attackSkill === false) return false;
  const s = skill ?? ctx?.skill ?? ctx?.move ?? ctx?.currentSkill ?? ctx?.currentMove
    ?? ctx?.usedSkill ?? ctx?.usedMove ?? ctx?.action?.skill ?? ctx?.action?.move ?? null;
  if (!s || typeof s !== 'object') return true;
  const cat = s.category ?? s.Category ?? s.cat ?? s.skillCategory
    ?? ctx?.skillCategory ?? ctx?.category ?? ctx?.Category ?? null;
  if (cat == null) return true;
  if (typeof cat === 'string') {
    const c = cat.trim().toLowerCase();
    if (c === 'physical' || c === 'special' || c === 'attack' || c === '1' || c === '2') return true;
    if (c === 'status' || c === '0' || c === '3' || c === 'other') return false;
    const n = Number(c);
    if (!Number.isNaN(n)) return n === 1 || n === 2;
    return true;
  }
  return cat === 1 || cat === 2;
}

// ---------- 1. #4468 始皇帝·嬴政 (effectIcon:1678) ----------
export function isYingzhengFighter(fighter) {
  return hasTraitOp(fighter, 'yingzhengOnEntry')
    || (fighter?.monsterId === 4468 && fighter?.soul?.id === 'effectIcon:1678');
}

export function yingzhengSeals(fighter) {
  return Math.max(0, Math.min(6, fighter?.traitState?.yingzhengSeals ?? 0));
}

export function yingzhengSetSeals(fighter, value, log = null) {
  if (!fighter) return 0;
  const clamped = Math.max(0, Math.min(6, value));
  ensureTs(fighter).yingzhengSeals = clamped;
  emitLog(log, `始皇帝·嬴政 玺记变为 ${clamped}`);
  return clamped;
}

export function yingzhengAddSeals(fighter, delta, log = null) {
  return yingzhengSetSeals(fighter, yingzhengSeals(fighter) + delta, log);
}

export function yingzhengStartSevenTurnLock(fighter, state = null, log = null) {
  if (!fighter) return;
  ensureTs(fighter).yingzhengLockTurns = 7;
  emitLog(log, '始皇帝·嬴政 进入七回合锁定');
}

export function yingzhengBlocksStatus(fighter, statusId, state = null) {
  if (!isYingzhengFighter(fighter) || !isPvp(null, state)) return false;
  if (statusId === engineStatusFromClient(31)) return true;
  if (state?.round != null
    && fighter.traitState?.yingzhengCtrlImmRound === state?.round
    && STATUS_DEFS[statusId]?.tab === 1) return true;
  return false;
}

export function yingzhengCapsFoePriority(self, foe, state = null) {
  return Boolean(isYingzhengFighter(self) && isPvp(null, state)
    && state?.round != null
    && self.traitState?.yingzhengPriCapRound === state?.round);
}

export function yingzhengHasJunlinMustHitCrit(fighter, state = null) {
  return Boolean(isYingzhengFighter(fighter) && isPvp(null, state)
    && (fighter.traitState?.yingzhengJunlinTurns ?? 0) > 0);
}

export function yingzhengRecordFoeVoluntarySwitch(state, foeSide) {
  if (!state) return;
  if (!state.lastVoluntarySwitchRound) state.lastVoluntarySwitchRound = [-1, -1];
  state.lastVoluntarySwitchRound[foeSide] = state.round ?? 0;
}

export function yingzhengIsSelfSwitchBlocked(fighter, state = null) {
  return Boolean(fighter && state && fighter.traitState?.yingzhengSelfNoSwitchRound === state.round);
}

export function yingzhengOnLeave(fighter, log = null) {
  if (fighter?.traitState) {
    delete fighter.traitState.yingzhengJunlinUsedThisEntry;
    delete fighter.traitState.yingzhengLockTurns;
  }
}

function applyYingzhengEndPenalty(self, state, log, reason) {
  if (!self) return;
  const ts = ensureTs(self);
  if (Array.isArray(self.moves)) {
    for (const m of self.moves) {
      if (m) m.pp = 0;
    }
  }
  if (self.hp > 1) self.hp = 1;
  ts.yingzhengSelfNoSwitchRound = (state?.round ?? 0) + 1;
  if (!Array.isArray(self.effects)) self.effects = [];
  self.effects.push({
    id: 1678, kind: 'turn', turns: 1, delay: 1, hits: null, shield: null, bind: 'self', spec: { op: 'switchBlock' },
  });
  emitLog(log, `始皇帝·嬴政 惩罚${reason ? `（${reason}）` : ''}：技能PP清零，体力降至1，本回合不可切换`);
}

export function yingzhengOnEntry(self, foe, ctx, skill) {
  const parsed = parsePrimArgs([self, foe, ctx, skill]);
  self = parsed.self; foe = parsed.foe; ctx = parsed.ctx;
  if (!self) return;
  const ts = ensureTs(self);
  if (!ts.yingzhengFirstEntered) {
    ts.yingzhengFirstEntered = true;
    if (foe) inflictStatus(foe, self, engineStatusFromClient(31), ctx);
  }
  yingzhengAddSeals(self, 2, ctx.log);
  const foeSide = 1 - findSide(ctx.state, self);
  if (ctx.state?.lastVoluntarySwitchRound?.[foeSide] === getRound(ctx) - 1) {
    yingzhengAddSeals(self, 2, ctx.log);
  }
}

export function yingzhengTurnStart(self, foe, ctx, skill) {
  const parsed = parsePrimArgs([self, foe, ctx, skill]);
  self = parsed.self; foe = parsed.foe; ctx = parsed.ctx;
  if (!self) return;
  const ts = ensureTs(self);
  const s = yingzhengSeals(self);
  ts.yingzhengTurnSeals = s;
  const round = getRound(ctx);
  if (s >= 3) ts.yingzhengHeal3Round = round;
  if (s >= 4) ts.yingzhengCtrlImmRound = round;
  if (s >= 5) ts.yingzhengPriCapRound = round;
  if (s >= 6) {
    if (foe) {
      if (!Array.isArray(foe.effects)) foe.effects = [];
      foe.effects.push({
        id: 1678, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'foe', spec: { op: 'switchBlock' },
      });
    }
    if (!ts.yingzhengJunlinUsedThisEntry) {
      ts.yingzhengJunlinUsedThisEntry = true;
      ts.yingzhengJunlinTurns = 6;
    }
  }
}

export function yingzhengModifyOutgoing(self, foe, ctx, skill) {
  const parsed = parsePrimArgs([self, foe, ctx, skill]);
  self = parsed.self; ctx = parsed.ctx;
  if (!self || !ctx) return;
  const ts = ensureTs(self);
  if ((ts.yingzhengTurnSeals ?? 0) >= 1) {
    ctx.outgoingMul = (ctx.outgoingMul ?? 1) * (1 + 0.11 * ts.yingzhengTurnSeals);
  }
}

export function yingzhengAfterSkill(self, foe, ctx, skill) {
  const parsed = parsePrimArgs([self, foe, ctx, skill]);
  self = parsed.self; foe = parsed.foe; ctx = parsed.ctx; skill = parsed.skill;
  if (!self || !foe || foe.hp <= 0) return;
  if (!isAttackSkill(ctx, skill)) return;
  const ts = ensureTs(self);
  if ((ts.yingzhengTurnSeals ?? 0) >= 2) {
    applyChanneledDamage(ctx, foe, 37 * ts.yingzhengTurnSeals, 'fixed');
  }
  if ((ts.yingzhengJunlinTurns ?? 0) > 0) {
    applyChanneledDamage(ctx, foe, 221, 'trueDamage');
  }
}

export function yingzhengBattlePhaseEnd(self, foe, ctx, skill) {
  const parsed = parsePrimArgs([self, foe, ctx, skill]);
  self = parsed.self; foe = parsed.foe; ctx = parsed.ctx;
  if (!self) return;
  const ts = ensureTs(self);
  const round = getRound(ctx);
  if (ts.yingzhengHeal3Round === round) {
    ctx.heal?.(self, 221);
    if (Array.isArray(self.moves)) {
      for (const m of self.moves) {
        if (m && m.pp === 0) m.pp = Math.min(1, m.maxPp ?? m.MaxPP ?? 1);
      }
    }
  }
  const foeSide = 1 - findSide(ctx.state, self);
  const foeUsed = Boolean(ctx.state?.roundUsedSkill?.[foeSide]);
  if (foeUsed && !(ts.yingzhengLockTurns > 0)) {
    yingzhengAddSeals(self, -1, ctx.log);
  } else if (!foeUsed) {
    yingzhengAddSeals(self, 1, ctx.log);
  }
  if ((ts.yingzhengJunlinTurns ?? 0) > 0) {
    ts.yingzhengJunlinTurns -= 1;
    if (ts.yingzhengJunlinTurns === 0) {
      applyYingzhengEndPenalty(self, ctx.state, ctx.log, 'junlin');
    }
  }
  if ((ts.yingzhengLockTurns ?? 0) > 0) {
    ts.yingzhengLockTurns -= 1;
    if (ts.yingzhengLockTurns === 0) {
      applyYingzhengEndPenalty(self, ctx.state, ctx.log, 'sevenTurnLock');
    }
  }
}

export function yingzhengOnKo(self, foe, ctx, skill) {
  const parsed = parsePrimArgs([self, foe, ctx, skill]);
  self = parsed.self; ctx = parsed.ctx;
  if (!self) return;
  const ts = ensureTs(self);
  yingzhengSetSeals(self, 0, ctx.log);
  if ((ts.yingzhengLockTurns ?? 0) > 0) {
    ts.yingzhengLockTurns = 0;
    applyYingzhengEndPenalty(self, ctx.state, ctx.log, 'sevenTurnLock');
  }
}

// ---------- 2. #4717 原始黑洞·尤纳斯 (effectIcon:1919) ----------
export function isYounasiFighter(fighter) {
  return hasTraitOp(fighter, 'younasiTurnStart')
    || (fighter?.monsterId === 4717 && fighter?.soul?.id === 'effectIcon:1919');
}

export function younasiIsAttackImmune(fighter, state = null) {
  return Boolean(isYounasiFighter(fighter) && isPvp(null, state) && !fighter.traitState?.younasiBroken);
}

export function younasiOnSkillDamaged(fighter, amount, state = null, log = null) {
  if (isYounasiFighter(fighter) && isPvp(null, state) && !fighter.traitState?.younasiBroken && amount > 0) {
    ensureTs(fighter).younasiBroken = true;
    emitLog(log, '原始黑洞·尤纳斯 受到技能伤害，攻击免疫失效');
    return true;
  }
  return false;
}

export function younasiTurnStart(self, foe, ctx, skill) {
  const parsed = parsePrimArgs([self, foe, ctx, skill]);
  self = parsed.self; ctx = parsed.ctx;
  if (!self) return;
  if (ctx?.approx || ctx?.isApprox || ctx?.isApproximate || ctx?.preview) return;
  const ts = ensureTs(self);
  if (!ts.younasiBroken) {
    const side = findSide(ctx.state, self);
    const team = side >= 0 ? ctx.state?.teams?.[side] : undefined;
    let teamTotal;
    if (Array.isArray(team)) {
      teamTotal = team.filter((m) => m && m.hp > 0).reduce((sum, m) => sum + (m.maxHp ?? 0), 0);
    } else {
      teamTotal = self.maxHp ?? 0;
    }
    if ((self.maxHp ?? 0) * 2 >= teamTotal) ts.younasiBroken = true;
  }
  if (!ts.younasiBroken) {
    const gain = Math.max(1, Math.floor((self.maxHp ?? 0) * 0.01));
    self.maxHp = (self.maxHp ?? 0) + gain;
    self.hp = (self.hp ?? 0) + gain;
  } else {
    const loss = Math.max(1, Math.floor((self.maxHp ?? 0) * 0.1));
    self.maxHp = Math.max(1, (self.maxHp ?? 1) - loss);
    self.hp = Math.min(self.hp ?? self.maxHp, self.maxHp);
  }
}

// ---------- 3. #4163 逆魂·佩特菲德 觉醒 (effectIcon:1690) ----------
export function isPeiteAwakened(fighter) {
  return hasTraitOp(fighter, 'peiteOnEntry')
    || (fighter?.monsterId === 4163 && fighter?.soul?.id === 'effectIcon:1690');
}

export function peiteOnStatUpClearedOrStolen(victim, attacker, clearedCount, ctx) {
  if (!isPeiteAwakened(victim) || !isPvp(ctx) || !(clearedCount > 0)
    || victim.hp <= 0 || !attacker || attacker.hp <= 0) return false;
  const succeeded = inflictStatus(attacker, victim, engineStatusFromClient(9), ctx);
  if (!succeeded) {
    ctx?.clearRound?.(attacker);
    const amt = Math.floor((victim.maxHp ?? 0) / 3);
    if (typeof ctx?.addShield === 'function') {
      ctx.addShield(victim, amt);
    } else {
      victim.shield = (victim.shield || 0) + amt;
    }
  }
  return true;
}

export function peiteOnEntry(self, foe, ctx, skill) {
  const parsed = parsePrimArgs([self, foe, ctx, skill]);
  self = parsed.self;
  if (!self) return;
  addStage(self, 'def', 1);
  addStage(self, 'spDef', 1);
}

export function peiteBattlePhaseEnd(self, foe, ctx, skill) {
  const parsed = parsePrimArgs([self, foe, ctx, skill]);
  self = parsed.self;
  if (!self) return;
  if (!hasStatUp(self) && (self.statuses?.length ?? 0) > 0) {
    self.statuses.length = 0;
  }
}

export function peiteAfterSkill(self, foe, ctx, skill) {
  const parsed = parsePrimArgs([self, foe, ctx, skill]);
  self = parsed.self; foe = parsed.foe; ctx = parsed.ctx; skill = parsed.skill;
  if (!self || !foe) return;
  if (!isAttackSkill(ctx, skill)) return;
  const shieldVal = (self.shield || 0)
    + (self.effects || []).filter((e) => e && !e.delay && (e.shield ?? 0) > 0).reduce((s, e) => s + e.shield, 0);
  if (shieldVal > 0) {
    const drain = Math.floor(shieldVal * 0.7);
    applyChanneledDamage(ctx, foe, drain, 'percent');
    ctx.heal?.(self, drain);
    let petrified = false;
    const roll = (typeof ctx.random === 'function' ? ctx.random() : Math.random()) * 100;
    if (roll < 70) {
      petrified = inflictStatus(foe, self, engineStatusFromClient(9), ctx);
    }
    if (!petrified) {
      for (const k of STAT_KEYS) addStage(self, k, 1);
    }
  }
  const totalUp = STAT_KEYS.reduce((acc, k) => acc + Math.max(0, self.stages?.[k] ?? 0), 0);
  if (totalUp > 0) {
    applyChanneledDamage(ctx, foe, totalUp * 30, 'fixed');
  }
}

// ---------- 4. 安装原语 ----------
export function installMetaB11BPrimitives(PRIMITIVES) {
  if (!PRIMITIVES || typeof PRIMITIVES !== 'object') return PRIMITIVES;
  const wrap = (fn) => (_node, ctx) => fn(ctx);
  PRIMITIVES.yingzhengOnEntry = wrap(yingzhengOnEntry);
  PRIMITIVES.yingzhengTurnStart = wrap(yingzhengTurnStart);
  PRIMITIVES.yingzhengModifyOutgoing = wrap(yingzhengModifyOutgoing);
  PRIMITIVES.yingzhengAfterSkill = wrap(yingzhengAfterSkill);
  PRIMITIVES.yingzhengBattlePhaseEnd = wrap(yingzhengBattlePhaseEnd);
  PRIMITIVES.yingzhengOnKo = wrap(yingzhengOnKo);
  PRIMITIVES.younasiTurnStart = wrap(younasiTurnStart);
  PRIMITIVES.peiteOnEntry = wrap(peiteOnEntry);
  PRIMITIVES.peiteBattlePhaseEnd = wrap(peiteBattlePhaseEnd);
  PRIMITIVES.peiteAfterSkill = wrap(peiteAfterSkill);
  return PRIMITIVES;
}

registerRule(RULE_CHANNELS.BLOCKS_STATUS, 'b11b:yingzheng',
  ({ fighter, id, battle }) => (battle?.boss ?? 0) === 0 && yingzhengBlocksStatus(fighter, id, battle), { priority: 100 });
registerRule(RULE_CHANNELS.BLOCKS_SWITCH, 'b11b:yingzhengLock',
  ({ fighter, state }) => Boolean(state && yingzhengIsSelfSwitchBlocked(fighter, state)), { priority: 30 });
registerRule(RULE_CHANNELS.CAP_FOE_PRIORITY_TO_SELF, 'b11b:yingzheng',
  ({ self, foe, state }) => yingzhengCapsFoePriority(self, foe, state), { priority: 10 });
registerRule(RULE_CHANNELS.FORCE_CRIT, 'b11b:yingzhengJunlin',
  ({ fighter, state }) => yingzhengHasJunlinMustHitCrit(fighter, state), { priority: 50 });
