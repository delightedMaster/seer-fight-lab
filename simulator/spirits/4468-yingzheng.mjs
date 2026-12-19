/**
 * #4468 始皇帝·嬴政 (effectIcon:1678) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-yingzheng-4468`）：
 *   1. 常驻免疫臣服；首次登场令对手臣服；每次登场 +2 永昌玺（上回合对手主动切换再 +2）；
 *   2. 回合开始按玺数快照：1 方攻伤 +11%/方；2 方攻后 37/方固伤；3 方战阶末回 221 血且 0-PP 技回 1；
 *      4 方当回合免控制类异常；5 方锁对手先制不高于自身；6 方下回合锁切（delay:1）+首次开启 6 回合君临天下
 *      （必暴/必中/攻后 221 真伤；到期清 PP/降 1 血/下回合禁切，倒计时移至 turnEnd 扣减，L333）；
 *   3. 战阶末按对手是否用技 -1 / +1 玺（7 回合锁期不耗）；击败对手清空玺。
 * - 专属核心技能 SideEffects (原 meta-batch11b 全部 10 项):
 *   - 761 减疗 100%、1058 概率臣服/未触发封攻、1899 每玺先制+1、1900 断回合疲惫/无回合补玺（判 !blocked）
 *   - 1901 全强（≥3 方翻倍）、1902 得 2 玺、1903 每 2 玺吸 221、1904 敌强先制+3
 *   - 1905 ≥3 方穿双防 37%、1906 八方无人来朝（破盾回调 + skillHeal，L333）
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  hasTraitOp,
  STAT_KEYS,
  hasStatUp,
  effectiveMaxHpOf,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  breakShield,
} from '../effects/ops.mjs';
import {
  STATUS_DEFS,
  applyStatusResult,
  engineStatusFromClient,
} from '../statuses.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { procShieldBreakAuras } from '../effects/meta-batch1b.mjs';

const YINGZHENG_ID = 4468;
const eng = (idx) => engineStatusFromClient(idx);
const noopLog = () => {};

export function isYingzhengFighter(fighter) {
  return hasTraitOp(fighter, 'yingzhengOnEntry')
    || hasTraitOp(fighter, 'spirit:4468:onEntry')
    || (fighter?.monsterId === YINGZHENG_ID && fighter?.soul?.id === 'effectIcon:1678');
}

function ensureTs(fighter) {
  if (!fighter) return {};
  if (!fighter.traitState) fighter.traitState = {};
  return fighter.traitState;
}

function isApproxCtx(ctx) {
  return isApprox(ctx) || Boolean(ctx?.state?.approx);
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  const idx = state.fighters?.indexOf(fighter) ?? -1;
  if (idx !== -1) return idx;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) {
      if (Array.isArray(state.teams[s]) && state.teams[s].includes(fighter)) return s;
    }
  }
  return -1;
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
  } catch { /* ignore */ }
}

function applyChanneledDamageSafe(c, target, amount, channel) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return 0;
  if (typeof c?.damage === 'function') {
    const needPink = channel === 'fixed' || channel === 'percent';
    const needTrue = channel === 'trueDamage';
    if ((!needPink || typeof c.applyPink === 'function') && (!needTrue || typeof c.applyTrue === 'function')) {
      return applyChanneledDamage(c, target, amt, channel);
    }
    return c.damage(target, amt, { channel, source: c.self });
  }
  const dealt = Math.min(target.hp, amt);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function skillHealSafe(h, c, fighter, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!fighter || fighter.hp <= 0 || amt <= 0) return 0;
  if (h?.skillHeal) return h.skillHeal(c, fighter, amt);
  if (typeof c?.heal === 'function') return c.heal(fighter, amt);
  const cap = effectiveMaxHpOf(fighter) ?? fighter.maxHp ?? fighter.hp;
  const before = fighter.hp;
  fighter.hp = Math.min(cap, fighter.hp + amt);
  return Math.max(0, fighter.hp - before);
}

function drainPercentSafe(h, c, target, amount, channel = 'percent') {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return { removed: 0, gained: 0 };
  if (h?.skillDrain) {
    const res = h.skillDrain(c, target, amt, channel);
    h.logDrain?.(c, res.removed, res.gained);
    return res;
  }
  const removed = applyChanneledDamageSafe(c, target, amt, channel);
  const gained = skillHealSafe(null, c, c.self, amt);
  c.log?.(`${c.self?.name ?? '自身'} 吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return { removed, gained };
}

function clearFoeRoundEffects(c) {
  const target = c?.target;
  if (!target) return { cleared: false, blocked: false, count: 0 };
  if (typeof c.clearRound === 'function') {
    const res = c.clearRound(target);
    if (typeof res === 'boolean') {
      return { cleared: res, blocked: false, count: res ? 1 : 0 };
    }
    const count = res?.cleared ?? 0;
    const blocked = Boolean(res?.blocked);
    if (blocked) c.log?.(`${target.name} 的回合类效果受保护，消除失败`);
    else if (count > 0) c.log?.(`${target.name} 的 ${count} 个回合类效果被消除`);
    else c.log?.(`${target.name} 没有可消除的回合类效果`);
    return { cleared: !blocked && count > 0, blocked, count };
  }
  const keep = [];
  let removed = 0;
  for (const e of target.effects || []) {
    if (e && (e.kind === 'round' || e.kind === 'turn') && !e.countBased && e.turns != null) {
      removed += 1;
    } else {
      keep.push(e);
    }
  }
  if (removed > 0) {
    target.effects = keep;
    c.log?.(`${target.name} 的 ${removed} 个回合类效果被消除`);
  }
  return { cleared: removed > 0, blocked: false, count: removed };
}

function clearFoeShieldAndBarrier(c) {
  const target = c?.target;
  if (!target) return false;
  let cleared = false;
  const hadShield = (target.shield ?? 0) > 0;
  const hadBarrier = (target.barrier ?? 0) > 0;
  if (hadShield) {
    target.shieldLostThisRound = (target.shieldLostThisRound ?? 0) + target.shield;
    breakShield(target, c.self, c);
    cleared = true;
  }
  if (hadBarrier) {
    if (typeof c.clearShieldBarrier === 'function') {
      const res = c.clearShieldBarrier(target);
      if ((res?.barrier ?? 0) > 0) cleared = true;
    } else {
      target.barrierLostThisRound = (target.barrierLostThisRound ?? 0) + target.barrier;
      target.barrier = 0;
      cleared = true;
    }
  }
  if (Array.isArray(target.effects)) {
    const before = target.effects.length;
    target.effects = target.effects.filter(e => !(e && e.id === 49 && (e.shield ?? 0) > 0));
    if (target.effects.length < before) {
      procShieldBreakAuras(target, c.self, c);
      cleared = true;
    }
  }
  return cleared;
}

// ==================== 永昌玺魂印 Helpers ====================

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
  if (!isYingzhengFighter(fighter) || !isPvpBattle(state)) return false;
  if (statusId === eng(31)) return true;
  if (state?.round != null
    && fighter.traitState?.yingzhengCtrlImmRound === state?.round
    && STATUS_DEFS[statusId]?.tab === 1) return true;
  return false;
}

export function yingzhengCapsFoePriority(self, foe, state = null) {
  return Boolean(isYingzhengFighter(self) && isPvpBattle(state)
    && state?.round != null
    && self.traitState?.yingzhengPriCapRound === state?.round);
}

export function yingzhengHasJunlinMustHitCrit(fighter, state = null) {
  return Boolean(isYingzhengFighter(fighter) && isPvpBattle(state)
    && (fighter.traitState?.yingzhengJunlinTurns ?? 0) > 0);
}

export function yingzhengIsSelfSwitchBlocked(fighter, state = null) {
  return Boolean(fighter && state && fighter.traitState?.yingzhengSelfNoSwitchRound === state.round);
}

export function yingzhengOnLeave(fighter, log = null) {
  if (fighter?.traitState) {
    delete fighter.traitState.yingzhengSeals;
    delete fighter.traitState.yingzhengJunlinTurns;
    delete fighter.traitState.yingzhengJunlinUsedThisEntry;
    delete fighter.traitState.yingzhengLockTurns;
    delete fighter.traitState.yingzhengTurnSeals;
    delete fighter.traitState.yingzhengHeal3Round;
    delete fighter.traitState.yingzhengCtrlImmRound;
    delete fighter.traitState.yingzhengPriCapRound;
    delete fighter.traitState.yingzhengSelfNoSwitchRound;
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

function yingzhengOnKo(killer, foe, ctx) {
  if (!killer) return;
  const state = ctx?.state ?? null;
  const log = ctx?.log ?? null;
  const ts = ensureTs(killer);
  yingzhengSetSeals(killer, 0, log);
  if ((ts.yingzhengLockTurns ?? 0) > 0) {
    ts.yingzhengLockTurns = 0;
    applyYingzhengEndPenalty(killer, state, log, 'sevenTurnLock');
  }
}

function yingzhengOnEntry(ctx) {
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || !isPvpBattle(ctx) || isApproxCtx(ctx) || !isYingzhengFighter(self)) return false;
  const ts = ensureTs(self);
  if (!ts.yingzhengFirstEntered) {
    ts.yingzhengFirstEntered = true;
    if (foe) inflictStatus(foe, self, eng(31), ctx);
  }
  yingzhengAddSeals(self, 2, ctx?.log);
  const foeSide = 1 - findSide(ctx.state, self);
  if (ctx.state?.lastVoluntarySwitchRound?.[foeSide] === getRound(ctx) - 1) {
    yingzhengAddSeals(self, 2, ctx?.log);
  }
  return true;
}

function yingzhengTurnStart(ctx) {
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || !isPvpBattle(ctx) || isApproxCtx(ctx) || !isYingzhengFighter(self)) return false;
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
      foe.effects = foe.effects.filter(e => !(e && e.id === 1678 && e.delay && e.spec?.op === 'switchBlock'));
      foe.effects.push({
        id: 1678, kind: 'turn', turns: 1, delay: 1, hits: null, shield: null, bind: 'foe', spec: { op: 'switchBlock' },
      });
    }
    if (!ts.yingzhengJunlinUsedThisEntry) {
      ts.yingzhengJunlinUsedThisEntry = true;
      ts.yingzhengJunlinTurns = 6;
    }
  }
  return true;
}

function yingzhengModifyOutgoing(ctx) {
  const self = getSelf(ctx);
  if (!self || !isPvpBattle(ctx) || !isYingzhengFighter(self)) return false;
  const ts = ensureTs(self);
  if ((ts.yingzhengTurnSeals ?? 0) >= 1) {
    ctx.outgoingMul = (ctx.outgoingMul ?? 1) * (1 + 0.11 * ts.yingzhengTurnSeals);
    return true;
  }
  return false;
}

function yingzhengAfterSkill(ctx) {
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || !foe || foe.hp <= 0 || !isPvpBattle(ctx) || !isYingzhengFighter(self)) return false;
  const cat = Number(ctx?.move?.Category);
  if (cat !== 1 && cat !== 2) return false;
  const ts = ensureTs(self);
  if ((ts.yingzhengTurnSeals ?? 0) >= 2) {
    applyChanneledDamageSafe(ctx, foe, 37 * ts.yingzhengTurnSeals, 'fixed');
  }
  if ((ts.yingzhengJunlinTurns ?? 0) > 0) {
    applyChanneledDamageSafe(ctx, foe, 221, 'trueDamage');
  }
  return true;
}

function yingzhengBattlePhaseEnd(ctx) {
  const self = getSelf(ctx);
  if (!self || !isPvpBattle(ctx) || !isYingzhengFighter(self)) return false;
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
  return true;
}

function yingzhengTurnEnd(ctx) {
  const self = getSelf(ctx);
  if (!self || !isPvpBattle(ctx) || !isYingzhengFighter(self)) return false;
  const ts = ensureTs(self);
  let fired = false;
  if ((ts.yingzhengJunlinTurns ?? 0) > 0) {
    ts.yingzhengJunlinTurns -= 1;
    if (ts.yingzhengJunlinTurns === 0) {
      applyYingzhengEndPenalty(self, ctx.state, ctx.log, 'junlin');
    }
    fired = true;
  }
  if ((ts.yingzhengLockTurns ?? 0) > 0) {
    ts.yingzhengLockTurns -= 1;
    if (ts.yingzhengLockTurns === 0) {
      applyYingzhengEndPenalty(self, ctx.state, ctx.log, 'sevenTurnLock');
    }
    fired = true;
  }
  return fired;
}

const YINGZHENG_STAY_KEYS = [
  'yingzhengSeals',
  'yingzhengJunlinTurns',
  'yingzhengJunlinUsedThisEntry',
  'yingzhengLockTurns',
  'yingzhengTurnSeals',
  'yingzhengHeal3Round',
  'yingzhengCtrlImmRound',
  'yingzhengPriCapRound',
  'yingzhengSelfNoSwitchRound',
];

export const yingzheng4468 = defineSpirit({
  id: YINGZHENG_ID,
  slug: 'yingzheng',
  name: '始皇帝·嬴政',
  soulId: 'effectIcon:1678',
  coreMoveIds: [36386, 28211, 28212, 36391, 36392],
  soulTextIncludes: ['永昌玺', '免疫臣服'],
  families: ['meta-yingzheng-4468'],
  assumptions: [
    '始皇帝·嬴政（1678）：永昌玺与免疫臣服相关魂印（boss无效）',
  ],

  state: {
    stay: YINGZHENG_STAY_KEYS,
    onLeave: (fighter) => yingzhengOnLeave(fighter, null),
  },

  rules: {
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 100,
      fn: ({ fighter, id, battle, state, statusId }) => {
        const st = battle ?? state;
        return Boolean(st && (st.boss ?? 0) === 0 && yingzhengBlocksStatus(fighter, id ?? statusId, st));
      },
    },
    [RULE_CHANNELS.BLOCKS_SWITCH]: {
      priority: 30,
      fn: ({ fighter, state }) => Boolean(state && yingzhengIsSelfSwitchBlocked(fighter, state)),
    },
    [RULE_CHANNELS.CAP_FOE_PRIORITY_TO_SELF]: {
      priority: 10,
      fn: ({ self, foe, state }) => yingzhengCapsFoePriority(self, foe, state),
    },
    [RULE_CHANNELS.FORCE_CRIT]: {
      priority: 50,
      fn: ({ fighter, state }) => yingzhengHasJunlinMustHitCrit(fighter, state),
    },
    [RULE_CHANNELS.FORCE_MUST_HIT]: {
      priority: 50,
      fn: ({ fighter, state }) => yingzhengHasJunlinMustHitCrit(fighter, state),
    },
    // 记录主动切换（供下次登场抓切 +2 玺判定）
    [RULE_CHANNELS.ON_VOLUNTARY_SWITCH_IN]: {
      priority: 60,
      fn: ({ state, side }) => {
        if (!state || (side !== 0 && side !== 1)) return false;
        if (!state.lastVoluntarySwitchRound) state.lastVoluntarySwitchRound = [-1, -1];
        state.lastVoluntarySwitchRound[side] = state.round ?? 0;
        return true;
      },
    },
    // 击败对手后永昌玺归零 / 7 回合锁立即反噬
    [RULE_CHANNELS.ON_KO_TEAM_EFFECT]: {
      priority: 40,
      fn: ({ phase, state, fighter, koSide, log }) => {
        if (phase !== 'postDeath' || !state || !fighter || (koSide !== 0 && koSide !== 1)) return false;
        if (fighter.hp > 0) return false;
        const killer = state.fighters?.[1 - koSide] ?? null;
        if (!killer || killer.hp <= 0 || !isYingzhengFighter(killer)) return false;
        yingzhengOnKo(killer, fighter, { state, log });
        return true;
      },
    },
  },

  timings: {
    onEntry(ctx) { return yingzhengOnEntry(ctx); },
    turnStart(ctx) { return yingzhengTurnStart(ctx); },
    modifyOutgoing(ctx) { return yingzhengModifyOutgoing(ctx); },
    afterSkill(ctx) { return yingzhengAfterSkill(ctx); },
    battlePhaseEnd(ctx) { return yingzhengBattlePhaseEnd(ctx); },
    turnEnd(ctx) { return yingzhengTurnEnd(ctx); },
  },

  sideEffects: {
    // 1899: 自身每拥有 1 方永昌玺则先制额外 +1
    1899: {
      shape: '',
      label: '每玺先制+1',
      priority(c) {
        const seals = yingzhengSeals(c.self);
        if (seals <= 0) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + seals;
        return true;
      },
    },

    // 1900: 消除对手回合类效果，消除成功则对手{0}，若对手不处于回合类效果则获得{1}方永昌玺
    1900: {
      shape: 'Dn',
      label: '消回合令对手疲惫否则获永昌玺',
      skillEffect(c, a) {
        const [st, sealGain] = a;
        const res = clearFoeRoundEffects(c);
        if (res.cleared) {
          const sid = eng(st);
          if (sid != null && c.target && c.target.hp > 0) {
            safePutStatus(c, 'foe', sid, null);
          }
          return true;
        }
        if (!res.blocked) {
          yingzhengAddSeals(c.self, sealGain, c.log);
        }
        return true;
      },
    },

    // 761: {0}回合内对手恢复体力时恢复效果减少{1}%
    761: {
      shape: 'tp',
      label: '降疗',
      after(c, a, h) {
        if (!c.target) return false;
        const [turns, reducePct] = a;
        h.grantTurn(c.target, 761, turns, {
          bind: 'foe',
          spec: { op: 'healReduce', pct: reducePct },
        });
        c.log?.(`${c.target.name} ${turns} 回合内恢复体力效果减少 ${reducePct}%`);
        return true;
      },
    },

    // 1058: 命中则{0}%概率使对手{1}，未触发则对手{2}回合内攻击技能无效
    1058: {
      shape: 'cDt',
      label: '概率异常否则攻击技能无效',
      after(c, a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        const [chance, st, blockTurns] = a;
        const sid = eng(st);
        let inflicted = false;
        if (sid != null && safeRollStatusChance(c, chance)) {
          inflicted = safePutStatus(c, 'foe', sid, null);
        }
        if (!inflicted) {
          h.grantTurn(c.target, 1058, blockTurns, {
            bind: 'foe',
            spec: { op: 'blockAttack', chance: 100 },
          });
          c.log?.(`${c.self.name} 异常未触发，${c.target.name} ${blockTurns} 回合内攻击技能无效`);
        }
        return true;
      },
    },

    // 1901: 全属性+{0}，自身拥有的永昌玺数量≥{1}方时强化效果翻倍
    1901: {
      shape: 'dn',
      label: '全属性强化（永昌玺达阈值翻倍）',
      after(c, a, h) {
        const [delta, thresh] = a;
        const mult = yingzhengSeals(c.self) >= thresh ? 2 : 1;
        return h.buffAll(c, delta * mult, c.self);
      },
    },

    // 1902: 获得{0}方永昌玺
    1902: {
      shape: 'n',
      label: '获得永昌玺',
      after(c, a) {
        yingzhengAddSeals(c.self, a[0], c.log);
        return true;
      },
    },

    // 1903: 自身每拥有{0}方永昌玺则吸取对手{1}点体力
    1903: {
      shape: 'nn',
      label: '按永昌玺吸取体力',
      after(c, a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        const [perSeals, drainAmt] = a;
        const times = Math.floor(yingzhengSeals(c.self) / Math.max(1, perSeals));
        if (times <= 0) return false;
        const total = times * drainAmt;
        if (total <= 0) return false;
        drainPercentSafe(h, c, c.target, total, 'fixed');
        return true;
      },
    },

    // 1904: 若对手处于能力提升状态则先制+3
    1904: {
      shape: '',
      label: '敌强先制+3',
      priority(c) {
        if (!c.target || !hasStatUp(c.target)) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + 3;
        return true;
      },
    },

    // 1905: 自身拥有的永昌玺数量≥{0}方时忽略对手{1}%的双防值
    1905: {
      shape: 'np',
      label: '按永昌玺穿双防',
      outgoing(c, a) {
        const sealThresh = a?.[0] ?? 3;
        const ignorePct = a?.[1] ?? 37;
        if (yingzhengSeals(c.self) < sealThresh) return false;
        c.ignoreDefPct = Math.max(c.ignoreDefPct ?? 0, ignorePct);
        c.defIgnorePct = Math.max(c.defIgnorePct ?? 0, ignorePct);
        return true;
      },
    },

    // 1906: 八方无人来朝（每场限成功 1 次）
    1906: {
      shape: '',
      label: '八方无人来朝',
      skillEffect(c, a, h) {
        if (!c.self || c.self.hp <= 0) return false;
        const ts = ensureTs(c.self);
        if (ts.yingzheng1906Used) return false;
        ts.yingzheng1906Used = true;

        clearFoeRoundEffects(c);
        clearFoeShieldAndBarrier(c);

        const fullHp = effectiveMaxHpOf(c.self) ?? c.self.maxHp;
        const missing = Math.max(0, (fullHp ?? 0) - (c.self.hp ?? 0));
        if (missing > 0) h.skillHeal(c, c.self, missing);
        for (const sl of c.self.moves || []) {
          if (!sl) continue;
          const cap = sl.maxPp ?? sl.MaxPP;
          if (cap != null) sl.pp = cap;
        }

        yingzhengSetSeals(c.self, 6, c.log);
        yingzhengStartSevenTurnLock(c.self, c.state, c.log);
        c.log?.(`${c.self.name} 发动「八方无人来朝」：消除对手回合/护盾/护罩，恢复全部体力与 PP，永昌玺置满 6 方并进入七回合锁定`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(yingzheng4468);
