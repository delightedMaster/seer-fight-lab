/**
 * #4444 百罗鬼帝 (effectIcon:2085) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-bailuo-4444`）：
 *   1. 登场时对手有异常 → 将有效果附属类异常（tab 3，排除抵抗异常 39）转化为 4 回合诅咒；
 *      对手无异常 → 按双方第五技能 PP 差净增减鬼祰；随后若对手处于诅咒则本次在场无视对手减伤并封锁被击败效果；
 *   2. 对手使用攻击技能后按红伤 <300 得鬼祰·魑、>200 得鬼祰·魅（201~299 双吃）；
 *   3. 自身使用攻击技能后按红伤 <300 得鬼祰·魍、>200 得鬼祰·魉（201~299 双吃）；
 *   4. 鬼祰直到下回合结束（回合末清除），切换下场清空。
 * - 专属核心技能 SideEffects (8 项；共享 SE 1843/2377 留 meta-batch11a.mjs):
 *   - 726  先手攻封 (NEGATE_INCOMING_SKILL)
 *   - 800  属性技反制伤害上限 (OUTGOING_DAMAGE_CAP)
 *   - 2367 血海行傀全强/双向解控/地图奶
 *   - 2469 消耗鬼祰开启四杀鬼囹 (GLOBAL_EFFECT_SILENCE + 三通道封锁)
 *   - 2470 解弱/消强
 *   - 2471 臣服/未触发断回合+狂暴
 *   - 2472 全队固定伤害（含场下保护检查）
 *   - 2473 阵亡补祰
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  STAT_KEYS,
  hasStatUp,
  hasStatDown,
  effectiveMaxHpOf,
} from '../kernel/index.mjs';
import {
  isBenchProtected,
  applyChanneledDamage,
  applyOutgoingAmp,
  clearStageSign,
} from '../effects/ops.mjs';
import {
  STATUS_DEFS,
  applyStatus,
  clearStatus,
  clearStatuses,
  engineStatusFromClient,
} from '../statuses.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { procStatUpClearedAuras } from '../effects/meta-batch1.mjs';
import { hasLockStatUp, isActiveEffect } from '../effects/spec-op-handlers.mjs';

const BAILUO_ID = 4444;
const eng = (idx) => engineStatusFromClient(idx);
const noopLog = () => {};

export const GHOST_MARKS = ['chi', 'mei', 'wang', 'liang'];
export const GHOST_NAMES = { chi: '鬼祰·魑', mei: '鬼祰·魅', wang: '鬼祰·魍', liang: '鬼祰·魉' };

function isPvp(ctxOrState) {
  return isPvpBattle(ctxOrState);
}

function ensureTs(f) {
  if (!f) return {};
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  if (Array.isArray(state.fighters)) {
    const idx = state.fighters.indexOf(fighter);
    if (idx !== -1) return idx;
  }
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) {
      if (Array.isArray(state.teams[s]) && state.teams[s].includes(fighter)) return s;
    }
  }
  return -1;
}

function resolveSelfSide(c) {
  if (c.side === 0 || c.side === 1) return c.side;
  const idx = resolveSideIndex(c.state, c.self);
  return idx;
}

function resolveSideIndex(state, fighter) {
  if (!state || !fighter) return -1;
  const idx = state.fighters?.indexOf(fighter) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) if (state.teams[s]?.includes(fighter)) return s;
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
  return resolveSideIndex(c.state, c.target);
}

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : noopLog,
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

function safeRollStatusChance(c, chance) {
  return rollStatusChance(safeStatusCtx(c), chance);
}

function safePutStatus(c, side, id, turns = null) {
  if (id == null) return false;
  return putStatus(safeStatusCtx(c), side, id, turns);
}

function applyFixedDmg(c, target, amount) {
  const raw = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || raw <= 0) return 0;
  if (typeof c.damage === 'function' && typeof c.applyPink === 'function') {
    return applyChanneledDamage(c, target, raw, 'fixed');
  }
  if (typeof c.damage === 'function') {
    return c.damage(target, raw, { channel: 'fixed', source: c.self });
  }
  const dealt = Math.min(target.hp, raw);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function grantTurnFallback(fighter, id, turns, fields = {}) {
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
  fighter.effects = fighter.effects.filter(e => e.id !== id || (e.spec?.op && effect.spec?.op && e.spec.op !== effect.spec.op));
  fighter.effects.push(effect);
  return effect;
}

function grantTurnEffect(h, fighter, id, turns, fields = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, fields);
  return grantTurnFallback(fighter, id, turns, fields);
}

// ==================== 鬼祰 Helpers ====================

export function hasGhostMark(fighter, kind, state = null) {
  const exp = fighter?.traitState?.bailuoMarks?.[kind];
  if (exp == null) return false;
  if (state?.round != null) return exp >= state.round;
  return true;
}

export function addGhostMark(fighter, kind, state = null, log = null) {
  if (!fighter || !GHOST_MARKS.includes(kind)) return false;
  const ts = ensureTs(fighter);
  if (!ts.bailuoMarks || typeof ts.bailuoMarks !== 'object') ts.bailuoMarks = {};
  ts.bailuoMarks[kind] = (state?.round ?? 0) + 1;
  log?.(`百罗鬼帝获得${GHOST_NAMES[kind]}`);
  return true;
}

export function addMissingGhostMark(fighter, state = null, log = null) {
  const kind = GHOST_MARKS.find((k) => !hasGhostMark(fighter, k, state));
  if (!kind) return null;
  addGhostMark(fighter, kind, state, log);
  return kind;
}

export function consumeAllGhostMarks(fighter, state = null, log = null) {
  const count = GHOST_MARKS.filter((k) => hasGhostMark(fighter, k, state)).length;
  if (fighter?.traitState) fighter.traitState.bailuoMarks = {};
  else if (fighter) ensureTs(fighter).bailuoMarks = {};
  if (count > 0) log?.(`百罗鬼帝消耗${count}种鬼祰`);
  return count;
}

export function isSishaGuilingActive(state) {
  return (state?.sishaGuilingTurns ?? 0) > 0;
}

export function activateSishaGuiling(state, turns = 4, log = null) {
  if (!state) return false;
  state.sishaGuilingTurns = Math.max(state.sishaGuilingTurns || 0, turns);
  log?.(`四煞归灵开启，持续${turns}回合`);
  return true;
}

function tickSishaGuilingTurnEnd(state, log = null) {
  if (state?.sishaGuilingTurns > 0) {
    state.sishaGuilingTurns -= 1;
    if (state.sishaGuilingTurns === 0) log?.('四煞归灵结束');
  }
  return state?.sishaGuilingTurns ?? 0;
}

export function bailuoClearOnLeave(fighter) {
  const ts = fighter?.traitState;
  if (!ts) return;
  delete ts.bailuoMarks;
  delete ts.bailuoCursePierce;
  delete ts.bailuo2473Used;
}

function bailuoOnEntry(ctx) {
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || !foe || !isPvp(ctx)) return false;
  const state = ctx?.state ?? null;
  if (isApprox(ctx) || state?.approx) return false;
  const log = ctx?.log ?? null;
  const statuses = Array.isArray(foe.statuses) ? [...foe.statuses] : [];
  if (statuses.length > 0) {
    let clearedAny = false;
    const toClear = statuses.filter((s) => STATUS_DEFS?.[s.id]?.tab === 3 && s.id !== 39);
    for (const s of toClear) {
      try { clearStatus(foe, s.id); clearedAny = true; } catch { /* ignore */ }
    }
    if (clearedAny) {
      try {
        applyStatus(foe, eng(23), 4, log ?? noopLog, self, false, ctx?.random, { convert: true });
      } catch { /* ignore */ }
    }
  } else {
    const selfFifthPp = (self.moves || []).find((m) => m.fifth)?.pp ?? self.fifthMove?.pp ?? 0;
    const foeFifthPp = (foe.moves || []).find((m) => m.fifth)?.pp ?? foe.fifthMove?.pp ?? 0;
    const diff = selfFifthPp - foeFifthPp;
    if (diff > 0) {
      for (let i = 0; i < diff; i++) addMissingGhostMark(self, state, log);
    } else if (diff < 0) {
      const ts = ensureTs(self);
      if (!ts.bailuoMarks) ts.bailuoMarks = {};
      for (let i = 0; i < -diff; i++) {
        const held = GHOST_MARKS.find((k) => hasGhostMark(self, k, state));
        if (!held) break;
        delete ts.bailuoMarks[held];
        log?.(`百罗鬼帝失去${GHOST_NAMES[held]}`);
      }
    }
  }
  const curseId = eng(23);
  if (Array.isArray(foe.statuses) && foe.statuses.some((s) => s.id === curseId)) {
    ensureTs(self).bailuoCursePierce = true;
  }
  return true;
}

function bailuoModifyOutgoing(ctx) {
  const self = getSelf(ctx);
  if (!ctx || !self || !isPvp(ctx)) return false;
  if (!hasGhostMark(self, 'chi', ctx.state ?? null)) return false;
  return applyOutgoingAmp(ctx, 100, { extra: true });
}

function bailuoAfterSkill(ctx) {
  const self = getSelf(ctx);
  if (!self || !isPvp(ctx)) return false;
  const cat = Number(ctx?.move?.Category);
  if (cat !== 1 && cat !== 2) return false;
  const dmg = ctx.dealt ?? 0;
  const state = ctx.state ?? null;
  const log = ctx.log ?? null;
  if (dmg < 300) addGhostMark(self, 'wang', state, log);
  if (dmg > 200) addGhostMark(self, 'liang', state, log);
  return true;
}

function bailuoOnDamaged(ctx) {
  const self = getSelf(ctx);
  if (!self || !isPvp(ctx)) return false;
  const mv = ctx.move;
  const isAttack = !mv || [1, 2].includes(Number(mv.Category ?? mv.category));
  if (!isAttack) return false;
  const dmg = ctx.dealt ?? 0;
  const state = ctx.state ?? null;
  const log = ctx.log ?? null;
  if (dmg < 300) addGhostMark(self, 'chi', state, log);
  if (dmg > 200) addGhostMark(self, 'mei', state, log);
  return true;
}

function bailuoTurnEnd(ctx) {
  const self = getSelf(ctx);
  if (!self || !isPvp(ctx)) return false;
  const ts = self.traitState;
  if (!ts?.bailuoMarks) return false;
  const round = getRound(ctx);
  for (const k of Object.keys(ts.bailuoMarks)) {
    if (ts.bailuoMarks[k] <= round) delete ts.bailuoMarks[k];
  }
  return true;
}

// ==================== Plugin Definition ====================

export const bailuo4444 = defineSpirit({
  id: BAILUO_ID,
  slug: 'bailuo',
  name: '百罗鬼帝',
  soulId: 'effectIcon:2085',
  coreMoveIds: [38382, 29345, 29346, 38383, 38384],
  soulMatch: (text) => typeof text === 'string'
    && ((text.includes('鬼祰·魑') && text.includes('鬼祰·魉'))
      || (text.includes('转化为4回合诅咒') && text.includes('鬼祰'))),
  families: ['meta-bailuo-4444'],
  assumptions: [
    '百罗鬼帝（2085）：鬼祰·魑/魅/魍/魉与四杀鬼囹相关魂印（boss无效）',
  ],

  state: {
    stay: ['bailuoMarks', 'bailuoCursePierce', 'bailuo2473Used'],
    onLeave: (fighter) => bailuoClearOnLeave(fighter),
  },

  rules: {
    // 四杀鬼囹：全局静默（命中效果失效 + 技能回血封锁）
    [RULE_CHANNELS.GLOBAL_EFFECT_SILENCE]: {
      priority: 20,
      fn: ({ state }) => isSishaGuilingActive(state),
    },
    [RULE_CHANNELS.BLOCKS_STATUS_GLOBAL]: {
      priority: 20,
      fn: ({ battle, state }) => {
        const st = battle ?? state;
        return Boolean(st && (st.boss ?? 0) === 0 && isSishaGuilingActive(st));
      },
    },
    [RULE_CHANNELS.BLOCKS_SWITCH]: {
      priority: 20,
      fn: ({ state }) => Boolean(state && isSishaGuilingActive(state)),
    },
    [RULE_CHANNELS.BLOCKS_HEAL]: {
      priority: 20,
      fn: ({ state }) => isSishaGuilingActive(state),
    },
    // 鬼祰·魍：对手受到百分比伤害 ×1.25
    [RULE_CHANNELS.PINK_INCOMING_SCALE]: {
      priority: 40,
      fn: ({ fighter, source, channel, state }) =>
        (channel === 'percent' && source && hasGhostMark(source, 'wang', state) ? 1.25 : 1),
    },
    // 登场诅咒穿透对手减伤（S1-2）
    [RULE_CHANNELS.PIERCE_DAMAGE_REDUCTION]: {
      priority: 60,
      fn: ({ attacker }) => (attacker?.traitState?.bailuoCursePierce ? 100 : 0),
    },
    // 鬼祰·魉：无视对手伤害上限
    [RULE_CHANNELS.PIERCE_DAMAGE_CAP]: {
      priority: 40,
      fn: ({ attacker, state }) => hasGhostMark(attacker, 'liang', state),
    },
    // S1-2：对手无法触发被击败效果（仅在死亡结算携带 attacker 时封印被击败方，绝不反封击杀方自身）
    [RULE_CHANNELS.BLOCKS_KO_EFFECTS]: {
      priority: 60,
      fn: (q) => {
        if (!q || !('attacker' in q)) return false;
        return Boolean(q.attacker?.traitState?.bailuoCursePierce);
      },
    },
    // 鬼祰·魅：直到下回合结束抵挡对手的攻击（不被普通穿盔穿透）
    [RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK]: {
      priority: 35,
      fn: ({ target, amount, channel, state, log }) => {
        if (!target || !hasGhostMark(target, 'mei', state)) return false;
        if (channel && channel !== 'attack' && channel !== 'attribute') return false;
        if (typeof amount === 'number' && !(amount > 0)) return false;
        if ((state?.boss ?? 0) !== 0) return false;
        log?.('鬼祰·魅抵挡了对手的攻击');
        return true;
      },
    },
    // SE#726：对手先出手使用攻击技能时令其无效
    [RULE_CHANNELS.NEGATE_INCOMING_SKILL]: {
      priority: 40,
      fn: ({ actor, opponent, move, actedFirst, log }) => {
        if (!actor || !opponent || !actedFirst) return false;
        const cat = Number(move?.Category ?? move?.category);
        if (move && ![1, 2].includes(cat)) return false;
        const fx = (opponent.effects || []).find(e => isActiveEffect(e) && e.spec?.op === 'nullFoeFirstAttack');
        if (!fx) return false;
        log?.(`${opponent.name} 触发先手攻封，${actor.name}先手使用的「${move?.Name ?? '攻击技能'}」无效`);
        return true;
      },
    },
    // SE#1717/800 攻击方伤害上限（由目标携带的 turn effect 提供）
    [RULE_CHANNELS.OUTGOING_DAMAGE_CAP]: {
      priority: 40,
      fn: ({ attacker }) => {
        if (!attacker?.effects?.length) return undefined;
        let minCap = null;
        for (const fx of attacker.effects) {
          if (isActiveEffect(fx) && fx.spec?.op === 'foeAtkCap' && typeof fx.spec.cap === 'number') {
            minCap = minCap == null ? fx.spec.cap : Math.min(minCap, fx.spec.cap);
          }
        }
        return minCap ?? undefined;
      },
    },
    // 四杀鬼囹回合末递减（通过 ON_ROUND_LIFECYCLE postTick，早于其它 postTick 监听）
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 10,
      fn: ({ phase, state, log }) => {
        if (phase !== 'postTick' || !state) return false;
        tickSishaGuilingTurnEnd(state, log);
        return true;
      },
    },
  },

  timings: {
    onEntry(ctx) { return bailuoOnEntry(ctx); },
    modifyOutgoing(ctx) { return bailuoModifyOutgoing(ctx); },
    afterSkill(ctx) { return bailuoAfterSkill(ctx); },
    onDamaged(ctx) { return bailuoOnDamaged(ctx); },
    turnEnd(ctx) { return bailuoTurnEnd(ctx); },
  },

  sideEffects: {
    // 2473 (尸走魂嚎): 己方每阵亡1只精灵，每次在场限1次，获得1种自身没有的鬼祰
    2473: {
      shape: '',
      label: '阵亡补鬼祰',
      after(c) {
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
          const kind = addMissingGhostMark(c.self, c.state ?? null, c.log);
          if (!kind) break;
          gained += 1;
        }
        return gained > 0;
      },
    },

    // 800 (暴君降临 / 冥灾鬼烙 [turns, capTurns, capVal]): {0}回合内对手用属性技则下{1}回合造成伤害上限{2}
    800: {
      shape: 'ttn',
      label: '伤害上限压制',
      after(c, a, h) {
        h.grantTurn(c.self, 800, a[0], {
          spec: { op: 'onFoeStatusCapDmg', capTurns: a[1], capVal: a[2] },
        });
        c.log?.(`${c.self.name} 获得 ${a[0]} 回合属性技伤害压制（触发后对手下 ${a[1]} 回合伤害上限 ${a[2]}）`);
        return true;
      },
    },

    // 2367 (血海行傀 [delta, noSwitchTurns, healDenom]): 全属性+delta(双异常翻倍)，解敌异常+禁切，解己异常+全队存活回1/healDenom
    2367: {
      shape: 'dtf',
      label: '全强双异常翻倍解控回血',
      after(c, a, h) {
        const selfHasSt = (c.self?.statuses?.length ?? 0) > 0;
        const foeHasSt = (c.target?.statuses?.length ?? 0) > 0;
        const mult = (selfHasSt && foeHasSt) ? 2 : 1;
        let changed = h.buffAll(c, a[0] * mult, c.self);

        if (foeHasSt && c.target) {
          clearStatuses(c.target, c, { triggerEnd: true });
          h.grantTurn(c.target, 2367, a[1], { bind: 'foe', spec: { op: 'switchBlock' } });
          c.log?.(`${c.self.name} 解除 ${c.target.name} 全部异常状态，令其 ${a[1]} 回合内无法主动切换精灵`);
          changed = true;
        }
        if (selfHasSt && c.self) {
          clearStatuses(c.self, c, { triggerEnd: true });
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
      },
    },

    // 2470 (蔑天行·残虐): 自身有能力下降则清除自身能力下降；否则消除对手能力提升
    2470: {
      shape: '',
      label: '解弱或消强',
      after(c) {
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
      },
    },

    // 2471 (蔑天行·残虐 [chance, foeSt, selfSt]): chance%令对手进入foeSt(31=臣服)，未触发则消对手回合并令自身进入selfSt(14=狂暴)
    2471: {
      shape: 'cDD',
      label: '臣服或断回合狂暴',
      hooks: ['skillEffect', 'afterAttack'],
      apply(c, a) {
        if (c.hook === 'skillEffect') {
          const foeSid = eng(a[1]);
          const inflicted = Boolean(foeSid && rollStatusChance(c, a[0]) && safePutStatus(c, 'foe', foeSid, null));
          ensureTs(c.self).bailuo2471Inflicted = inflicted;
          if (inflicted) return true;
          if (c.target && typeof c.clearRound === 'function') {
            const res = c.clearRound(c.target);
            if ((res?.cleared ?? 0) > 0) c.log?.(`${c.self.name} 消除了 ${c.target.name} 的回合类效果`);
          }
          return true;
        }
        const ts = ensureTs(c.self);
        const inflicted = ts.bailuo2471Inflicted === true;
        delete ts.bailuo2471Inflicted;
        if (inflicted) return false;
        const selfSid = eng(a[2]);
        if (selfSid) safePutStatus(c, 'self', selfSid, null);
        return true;
      },
    },

    // 726 (狂怒湮灭破 / 蔑天行·戾杀 [turns]): 下{0}回合若对手先出手，则令对手当回合攻击技能无效
    726: {
      shape: 't',
      label: '先手攻封',
      after(c, a, h) {
        h.grantTurn(c.self, 726, a[0], { delay: 1, spec: { op: 'nullFoeFirstAttack' } });
        c.log?.(`${c.self.name} 下 ${a[0]} 回合若对手先出手，则令对手当回合使用的攻击技能无效`);
        return true;
      },
    },

    // 2469 (蔑天行·戾杀 []): 消耗全部鬼祰，每道回最大体力1/4与全技能1PP，达4道开启4回合四杀鬼囹
    2469: {
      shape: '',
      label: '耗鬼祰开四杀鬼囹',
      after(c, a, h) {
        const count = consumeAllGhostMarks(c.self, c.state ?? null, c.log);
        if (count <= 0) return false;
        const healAmt = Math.floor(((c.self.maxHp ?? 0) * count) / 4);
        if (healAmt > 0) h.skillHeal(c, c.self, healAmt);
        for (const sl of c.self.moves || []) {
          if (!sl || typeof sl.pp !== 'number') continue;
          const cap = sl.maxPp ?? sl.MaxPP ?? sl.pp;
          sl.pp = Math.min(cap, sl.pp + count);
        }
        c.log?.(`${c.self.name} 消耗 ${count} 道鬼祰，恢复最大体力 ${count}/4 与全技能 ${count} 点 PP`);
        if (count >= 4) activateSishaGuiling(c.state, 4, c.log);
        return true;
      },
    },

    // 2472 (蔑天行·戾杀 []): 对敌方所有存活精灵附加 4 * 4^misses（上限自身最大体力）固伤，未受伤数累加至 bailuo2472Misses
    2472: {
      shape: '',
      label: '全队成长固伤',
      after(c) {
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
      },
    },
  },

  specOps: {
    onFoeStatusCapDmg: {
      phases: [SPEC_OP_PHASES.FOE_STATUS],
      run(spec, ctx, h) {
        if (!spec || !ctx) return false;
        const self = ctx.self;
        const target = ctx.target ?? ctx.foe;
        const log = ctx.log ?? noopLog;
        if (!target || target.hp <= 0) return false;
        const capTurns = spec.capTurns ?? 2;
        const capVal = spec.capVal ?? 250;
        grantTurnEffect(h, target, 80001, capTurns, {
          delay: 1,
          bind: 'foe',
          spec: { op: 'foeAtkCap', cap: capVal },
        });
        log(`${self?.name ?? '百罗鬼帝'} 触发伤害上限压制，${target.name} 下 ${capTurns} 回合造成的伤害无法超过 ${capVal} 点`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(bailuo4444);
