/**
 * #4942 极度冰凌·阿克希亚 (effectIcon:2141) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-ake-4942`）：
 *   1. 霜域血装：场下存活未消逝时经 `RULE_CHANNELS.BLOCKS_DIRECT_HP_REWRITE` 阻断对手非伤害/非恢复形式的体力直改
 *      （覆盖 `SE#692` / `postEndSetHpPct` / `4633 SE#1633`，遵守 `isOffFieldTargetBlocked`，关闭 Gap L209 & L326）；
 *   2. 在场受攻伤 -50%（通用加算）、受固伤 -50%（`PINK_INCOMING_SCALE`）；
 *   3. 回合初敌强化则获 3 回合「冰呪」（必暴 + 无视 20% 减伤，`state.stay` 离场清理）且当回合视敌强为弱（`STAGE_VIEW`，关闭 Gap L267），
 *      否则当回合攻伤 +50% 且无视自身能力下降（`STAGE_VIEW`）；
 *   4. 被击败时消回合令敌冰封，敌无回合则死切赋予己方下只出战精灵 3 回合「冰呪」（`ON_FIGHTER_ENTER`）。
 * - 专属核心技能 SideEffects (7 项；共享 `2093` 留 `meta-batch12a.mjs`，`2532` 留 `meta-batch4a.mjs`):
 *   - 1055 / 2568 (skillEffect) / 1023 / 2567 / 2569 / 1101 / 2280
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  hasTraitOp,
  effectiveMaxHpOf,
  STAT_KEYS,
} from '../kernel/index.mjs';
import {
  applyOutgoingAmp,
  clearMoveSlotsPp,
  clearStageSign,
  hasStatUp,
} from '../effects/ops.mjs';
import { reverseStatDowns } from '../kernel/stage-pipeline.mjs';
import { STATUS_DEFS, applyStatusResult } from '../statuses.mjs';
import { procStatUpClearedAuras } from '../effects/meta-batch1.mjs';
import { hasLockStatUp, isActiveEffect, isOffFieldTargetBlocked } from '../effects/spec-op-handlers.mjs';

const AKE_ID = 4942;
const noopLog = () => {};

function ensureTs(f) {
  if (!f) return {};
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function ensureSideState(state, side) {
  if (!state || side < 0 || side > 1) return {};
  if (!Array.isArray(state.sideState)) state.sideState = [{}, {}];
  while (state.sideState.length < 2) state.sideState.push({});
  if (!state.sideState[side] || typeof state.sideState[side] !== 'object') state.sideState[side] = {};
  return state.sideState[side];
}

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  if (Array.isArray(state.fighters)) {
    const idx = state.fighters.indexOf(fighter);
    if (idx !== -1) return idx;
  }
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s += 1) {
      if (Array.isArray(state.teams[s]) && state.teams[s].includes(fighter)) return s;
    }
  }
  return -1;
}

function resolveFoeSide(c) {
  if (c.targetSide === 0 || c.targetSide === 1) return c.targetSide;
  if (c.side === 0) return 1;
  if (c.side === 1) return 0;
  const mySide = findSide(c.state, c.self);
  if (mySide === 0) return 1;
  if (mySide === 1) return 0;
  return findSide(c.state, c.target);
}

function isAttackMove(ctx, move = null) {
  const mv = move ?? ctx?.move ?? ctx?.skill ?? ctx?.usedMove ?? null;
  if (!mv) return true;
  if (typeof mv === 'number') return [1, 2].includes(Number(mv));
  const cat = Number(mv.Category ?? mv.category ?? mv.Cat ?? mv.typeCategory);
  return [1, 2].includes(cat);
}

function sampleWithoutReplacement(items, count, rng = Math.random) {
  if (!Array.isArray(items) || count <= 0) return [];
  if (count >= items.length) return [...items];
  const pool = [...items];
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const idx = Math.floor(rng() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function hasClearableRoundEffects(fighter) {
  if (!fighter?.effects?.length) return false;
  return fighter.effects.some((e) => (
    e && (e.kind === 'round' || e.kind === 'turn') && !e.delay && !e.countBased && e.turns != null && e.turns > 0
  ));
}

function fallbackClearRound(fighter) {
  if (!fighter?.effects?.length) return { cleared: 0, blocked: false };
  const keep = [];
  let cleared = 0;
  for (const e of fighter.effects) {
    if (e && (e.kind === 'round' || e.kind === 'turn') && !e.countBased && e.turns != null) cleared += 1;
    else keep.push(e);
  }
  fighter.effects = keep;
  return { cleared, blocked: false };
}

function reverseSelfStatDown(c) {
  const self = c?.self;
  if (!self?.stages) return false;
  const res = reverseStatDowns(c, self, { respectLock: true, checkCanUp: true, zeroIfCannotUp: true });
  if (res.changed) c.log?.(`${self.name} 反转了自身能力下降状态`);
  return res.changed;
}

export function isAkeFighter(fighter) {
  return hasTraitOp(fighter, 'spirit:4942:turnStart')
    || hasTraitOp(fighter, 'akeTurnStart')
    || hasTraitOp(fighter, 'akeModifyIncoming')
    || (fighter?.monsterId === AKE_ID && fighter?.soul?.id === 'effectIcon:2141');
}

/**
 * 己方场下有存活未消逝 4942 时，为在场精灵提供霜域血装——阻断对手非伤害/非恢复形式的体力直改（boss无效，遵守封场下）。
 */
export function hasAkeBenchFrostArmor(state, side) {
  if (!state || side < 0 || side > 1 || !isPvpBattle(state)) return false;
  if (isOffFieldTargetBlocked(state)) return false;
  const active = state.fighters?.[side];
  const team = state.teams?.[side];
  if (!Array.isArray(team)) return false;
  return team.some((m) => m && m !== active && m.hp > 0 && !m.vanished && isAkeFighter(m));
}

export function akeFixedDamageScale(defender, state = null) {
  if (!isPvpBattle(state) || !defender || defender.hp <= 0) return 1;
  return isAkeFighter(defender) ? 0.5 : 1;
}

export function hasIceCurse(fighter) {
  return (fighter?.traitState?.iceCurseTurns ?? 0) > 0;
}

export function grantIceCurse(fighter, turns = 3, log = null) {
  if (!fighter || !(turns > 0)) return false;
  const ts = ensureTs(fighter);
  ts.iceCurseTurns = Math.max(ts.iceCurseTurns || 0, turns);
  log?.(`${fighter.name} 获得 ${ts.iceCurseTurns} 回合「冰呪」（攻击必定致命且无视对手 20% 伤害减免）`);
  return true;
}

export function applyNextEntryIceCurse(fighter, state, side, log = null) {
  if (!fighter || fighter.hp <= 0 || !state || side < 0 || side > 1) return false;
  const ss = state.sideState?.[side];
  const turns = ss?.nextEntryIceCurse ?? 0;
  if (!(turns > 0)) return false;
  ss.nextEntryIceCurse = 0;
  return grantIceCurse(fighter, turns, log);
}

export function applyIceCurseStrikeMods(attacker, strike) {
  if (!attacker || !strike || strike._iceCurseApplied || !hasIceCurse(attacker)) return false;
  strike._iceCurseApplied = true;
  strike.sureCrit = true;
  strike.ignoreReduce = Math.max(strike.ignoreReduce ?? 0, 20);
  return true;
}

export function tickIceCurseTurnEnd(fighter, state = null, log = null) {
  const ts = fighter?.traitState;
  if (!((ts?.iceCurseTurns ?? 0) > 0)) return 0;
  const round = state?.round ?? 0;
  if (round > 0 && ts.iceCurseTickedRound === round) return ts.iceCurseTurns;
  if (round > 0) ts.iceCurseTickedRound = round;
  ts.iceCurseTurns = Math.max(0, ts.iceCurseTurns - 1);
  if (ts.iceCurseTurns === 0) log?.(`${fighter.name} 的「冰呪」结束`);
  return ts.iceCurseTurns;
}

export function triggerAkeDefeatedEffect(self, foe, state, data, ctx = null) {
  if (!self || !isPvpBattle(state ?? ctx?.state)) return { branch: null };
  const log = ctx?.log ?? null;
  const rng = ctx?.random ?? Math.random;
  const foeHadRound = hasClearableRoundEffects(foe);

  if (foe && foeHadRound) {
    const res = typeof ctx?.clearRound === 'function' ? ctx.clearRound(foe) : fallbackClearRound(foe);
    if ((res?.cleared ?? 0) > 0) {
      log?.(`${self.name} 被击败效果触发，消除了 ${foe.name} 的回合类效果`);
    }
    if (foe.hp > 0) {
      const iceId = 16;
      if (!ctx?.blocksStatus?.(foe, iceId)) {
        applyStatusResult(foe, iceId, null, log ?? noopLog, self, rng);
      } else {
        log?.(`${foe.name} 免疫异常，${STATUS_DEFS[iceId]?.name ?? '冰封'}未生效`);
      }
    }
    return { branch: 'clearAndFreeze', cleared: res?.cleared ?? 0 };
  }

  const side = findSide(state, self);
  if (state && side >= 0) {
    const ss = ensureSideState(state, side);
    ss.nextEntryIceCurse = Math.max(ss.nextEntryIceCurse || 0, 3);
    log?.(`${self.name} 被击败效果触发（对手无回合类效果），己方下只出战精灵登场将获得 3 回合「冰呪」`);
  }
  return { branch: 'nextEntryIceCurse', turns: 3 };
}

function fighterHasInstakillChar(fighter) {
  if (!fighter) return false;
  const c = fighter.characteristic;
  if (typeof c === 'string' && (c === 'shunsha' || c.includes('瞬杀') || c.includes('秒杀'))) return true;
  if (Array.isArray(fighter.characteristics)) {
    if (fighter.characteristics.some((x) => typeof x === 'string' && (x === 'shunsha' || x.includes('瞬杀') || x.includes('秒杀')))) {
      return true;
    }
  }
  return false;
}

export function countFoeInstakillCharacteristics(state, foeSide, fallbackTarget = null) {
  if (state && foeSide >= 0 && Array.isArray(state.teams?.[foeSide])) {
    return state.teams[foeSide].filter((m) => fighterHasInstakillChar(m)).length;
  }
  const tgt = fallbackTarget ?? (state && foeSide >= 0 ? state.fighters?.[foeSide] : null);
  return fighterHasInstakillChar(tgt) ? 1 : 0;
}

export function ake2569AccuracyBonus(self, target, state, move = null) {
  if (move && !move.SideEffect?.includes?.(2569)) return 0;
  const foeSide = target && state?.fighters ? state.fighters.indexOf(target) : -1;
  return countFoeInstakillCharacteristics(state, foeSide, target) * 100;
}

export function ake2569ShouldSavePp(self, target, state, random = Math.random, move = null) {
  if (move && !move.SideEffect?.includes?.(2569)) return false;
  const foeSide = target && state?.fighters ? state.fighters.indexOf(target) : -1;
  const cnt = countFoeInstakillCharacteristics(state, foeSide, target);
  if (cnt <= 0) return false;
  const pct = Math.min(100, cnt * 20);
  return pct >= 100 || random() * 100 < pct;
}

export function onEvadeMissHeal1023(defender, attacker, move, ctx = null) {
  if (!defender || defender.hp <= 0) return 0;
  if (move && ![1, 2].includes(Number(move.Category ?? move.category))) return 0;
  const fx = (defender.effects || []).find(
    (e) => isActiveEffect(e) && e.spec?.op === 'evade' && (e.spec.missHealDenom ?? 0) > 0,
  );
  if (!fx) return 0;
  const denom = Math.max(1, fx.spec.missHealDenom);
  const raw = Math.floor((defender.maxHp ?? 0) / denom);
  if (raw <= 0) return 0;
  const gained = typeof ctx?.heal === 'function'
    ? ctx.heal(defender, raw)
    : (() => {
      const cap = effectiveMaxHpOf(defender);
      const before = defender.hp;
      defender.hp = Math.min(cap, defender.hp + raw);
      return defender.hp - before;
    })();
  ctx?.log?.(`${defender.name} 闪避了 ${attacker?.name ?? '对手'} 的攻击，恢复 ${gained} 点体力`);
  return gained;
}

export const akexiya4942 = defineSpirit({
  id: AKE_ID,
  slug: 'akexiya',
  name: '极度冰凌·阿克希亚',
  soulId: 'effectIcon:2141',
  coreMoveIds: [38522, 29444, 29445, 38523, 38524],
  soulTextIncludes: ['霜域血装', '3回合冰呪'],
  families: ['meta-ake-4942'],
  assumptions: [
    '极度冰凌·阿克希亚（2141）：场下提供霜域血装支援，场上受攻伤与固伤-50%；回合初敌强化则己获3回合冰呪且当回合视敌强化为弱化，否则当回合攻伤+50%且无视自身弱化；被击败消回合令敌冰封，敌无回合则死切为下只队友附3回合冰呪（boss无效）',
  ],

  state: {
    stay: ['iceCurseTurns', 'iceCurseTickedRound', 'akeInvertFoeUpRound', 'akeNoFoeUpRound'],
  },

  rules: {
    // Gap Audit L209 & L326: 统一非伤非疗体力直改守卫（覆盖 SE#692 / postEndSetHpPct / 4633 SE#1633）
    [RULE_CHANNELS.BLOCKS_DIRECT_HP_REWRITE]: {
      priority: 20,
      fn: ({ state, targetSide, target, log }) => {
        if (!state || targetSide == null || targetSide < 0 || targetSide > 1) return false;
        if (!hasAkeBenchFrostArmor(state, targetSide)) return false;
        log?.(`${target?.name ?? '在场精灵'} 受「霜域血装」庇护，阻止了非伤害/非恢复体力改写`);
        return true;
      },
    },
    [RULE_CHANNELS.PINK_INCOMING_SCALE]: {
      priority: 20,
      fn: ({ fighter, channel, state, benchBypass }) => (!benchBypass && channel === 'fixed' ? akeFixedDamageScale(fighter, state) : 1),
    },
    // SE#2569 极度·冰点：对方每有 1 个含秒杀特性，命中值 +100 / 20% 概率不消耗 PP
    [RULE_CHANNELS.MOVE_ACCURACY_BONUS]: {
      priority: 20,
      fn: ({ attacker, defender, move, state }) => ake2569AccuracyBonus(attacker, defender, state, move),
    },
    [RULE_CHANNELS.FREE_PP_SLOT]: {
      priority: 5,
      fn: ({ fighter, target, slot, move, state, phase, random }) => {
        if (phase !== 'consume' || !move || !slot) return false;
        if (!ake2569ShouldSavePp(fighter, target, state, random ?? Math.random, move)) return false;
        slot._pp2569Handled = true;
        return `${fighter.name} 极度·冰点触发不消耗 PP`;
      },
    },
    // Gap Audit L267: 视敌强为弱 / 无视自身弱化接入 STAGE_VIEW（同步覆盖 actingSpeed）
    [RULE_CHANNELS.STAGE_VIEW]: {
      priority: 70,
      fn: (view) => {
        const { viewer, move, state } = view;
        if (!viewer || !isPvpBattle(state) || !isAkeFighter(viewer)) return false;
        if (!move || move.item || move.switch != null || ![1, 2].includes(Number(move.Category))) return false;
        const round = state?.round ?? 0;
        const ts = viewer.traitState;
        let fired = false;
        if (ts?.akeInvertFoeUpRound === round) {
          view.invertFoeUp = true;
          fired = true;
        }
        if (ts?.akeNoFoeUpRound === round) {
          view.ignoreSelfDown = true;
          fired = true;
        }
        return fired;
      },
    },
    // 任意持有冰呪的队友攻击时必暴 + 无视 20% 减伤（替代 engine.mjs 直调）
    [RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE]: {
      priority: 40,
      fn: ({ attacker, strike }) => applyIceCurseStrikeMods(attacker, strike),
    },
    // 死切继承冰呪（替代 engine.mjs 直调）
    [RULE_CHANNELS.ON_FIGHTER_ENTER]: {
      priority: 40,
      fn: ({ state, side, fighter, log }) => applyNextEntryIceCurse(fighter, state, side, log),
    },
    // 回合末冰呪倒计时（替代 engine.mjs 直调）
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 30,
      fn: ({ phase, state, fs, log }) => {
        if (phase !== 'postTick' || !Array.isArray(fs)) return false;
        let any = false;
        for (const f of fs) {
          if (f && tickIceCurseTurnEnd(f, state, log) >= 0) any = true;
        }
        return any;
      },
    },
  },

  timings: {
    turnStart(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || self.hp <= 0 || !isPvpBattle(ctx) || isApprox(ctx)) return false;
      const ts = ensureTs(self);
      const round = getRound(ctx);
      if (hasStatUp(foe)) {
        grantIceCurse(self, 3, ctx?.log);
        ts.akeInvertFoeUpRound = round;
        delete ts.akeNoFoeUpRound;
        ctx?.log?.(`${self.name} 魂印生效（对手有强化）：当回合视对手能力提升为能力下降`);
        return true;
      }
      ts.akeNoFoeUpRound = round;
      delete ts.akeInvertFoeUpRound;
      ctx?.log?.(`${self.name} 魂印生效（对手无强化）：当回合攻击伤害提升 50% 且无视自身能力下降`);
      return true;
    },

    modifyOutgoing(ctx) {
      const self = getSelf(ctx);
      if (!ctx || !self || !isPvpBattle(ctx) || !isAttackMove(ctx)) return false;
      const ts = self.traitState;
      const round = getRound(ctx);
      let fired = false;
      if (applyIceCurseStrikeMods(self, ctx)) fired = true;
      if (ts?.akeInvertFoeUpRound === round) {
        ctx.invertFoeUp = true;
        fired = true;
      }
      if (ts?.akeNoFoeUpRound === round) {
        if (typeof ctx.outgoingMul !== 'number') ctx.outgoingMul = 1;
        applyOutgoingAmp(ctx, 50);
        ctx.ignoreSelfDown = true;
        fired = true;
      }
      return fired;
    },

    modifyIncoming(ctx) {
      const self = getSelf(ctx);
      if (!ctx || !self || self.hp <= 0 || !isPvpBattle(ctx)) return false;
      if (ctx.channel === 'fixed') {
        ctx.incomingMul = (typeof ctx.incomingMul === 'number' ? ctx.incomingMul : 1) * 0.5;
        return true;
      }
      if (ctx.channel === 'percent' || ctx.channel === 'trueDamage') return false;
      if (isAttackMove(ctx)) {
        ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + 50;
        return true;
      }
      return false;
    },

    onDefeated(ctx) {
      const self = getSelf(ctx);
      if (!self || !isPvpBattle(ctx)) return false;
      const res = triggerAkeDefeatedEffect(self, getFoe(ctx), ctx?.state ?? null, ctx?.data ?? ctx?.state?.data ?? null, ctx);
      return Boolean(res?.branch);
    },

    turnEnd(ctx) {
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      const before = self.traitState?.iceCurseTurns ?? 0;
      const after = tickIceCurseTurnEnd(self, ctx?.state ?? null, ctx?.log ?? null);
      return after !== before;
    },
  },

  sideEffects: {
    // 1055 (极度·寒魄 [turns]): 消除对手能力提升，成功则下{0}回合令对手使用的攻击技能无效
    1055: {
      shape: 't',
      label: '消强封攻',
      after(c, a, h) {
        if (!c.target || !hasStatUp(c.target) || c.blocksClearStatUp?.(c.target) || hasLockStatUp(c.target)) {
          return false;
        }
        const cnt = STAT_KEYS.filter((k) => (c.target.stages?.[k] ?? 0) > 0).length;
        if (!clearStageSign(c.target, 'up')) return false;
        c.log?.(`${c.self.name} 消除了 ${c.target.name} 的能力提升状态`);
        procStatUpClearedAuras(c.target, c.self, cnt, c);
        if (c.target.hp > 0) {
          h.grantTurn(c.target, 1055, a[0], {
            delay: 1,
            bind: 'foe',
            spec: { op: 'blockAttack', chance: 100 },
          });
          c.log?.(`${c.target.name} 下 ${a[0]} 回合使用的攻击技能无效`);
        }
        return true;
      },
    },

    // 2568 (极度·寒魄 [hits], Wave A 前移 skillEffect): 反转自身能力下降，成功则对手下{0}次使用的属性技能无效
    2568: {
      shape: 'n',
      label: '反弱次封属',
      skillEffect(c, a, h) {
        if (!reverseSelfStatDown(c)) return false;
        if (c.target && c.target.hp > 0) {
          h.grantTurn(c.target, 2568, null, {
            countBased: true,
            bind: 'foe',
            spec: { op: 'blockStatus', chance: 100, left: a[0] },
          });
          c.log?.(`${c.self.name} 反转能力下降成功，令 ${c.target.name} 下 ${a[0]} 次使用的属性技能无效`);
        }
        return true;
      },
    },

    // 1023 (冰凌·拥天 [turns, chance, denom]): {0}回合内{1}%闪避对手攻击，每次闪避恢复最大体力1/{2}
    1023: {
      shape: 'tcf',
      label: '概率闪避回血',
      after(c, a, h) {
        h.grantTurn(c.self, 1023, a[0], {
          spec: { op: 'evade', a: a[1], dodge: a[1], missHealDenom: a[2] },
        });
        c.log?.(`${c.self.name} 获得 ${a[0]} 回合 ${a[1]}% 闪避光环（每次闪避恢复 1/${a[2]} 最大体力）`);
        return true;
      },
    },

    // 2567 (冰凌·雪舞 [turns]): 获得{0}回合冰呪
    2567: {
      shape: 't',
      label: '获冰呪',
      after(c, a) {
        return grantIceCurse(c.self, a[0], c.log);
      },
    },

    // 2569 (极度·冰点 []): 对方有含秒杀特性 → 取消被击败要求直接触发被击败效果；每1个秒杀特性命中+100、20%不耗PP
    2569: {
      shape: '',
      label: '瞬杀检测触发被击败与命中免PP',
      hooks: ['accuracy', 'onUse', 'afterAttack'],
      apply(c) {
        const foeSide = resolveFoeSide(c);
        const cnt = countFoeInstakillCharacteristics(c.state, foeSide, c.target);
        if (cnt <= 0) return false;
        if (c.hook === 'accuracy') {
          c.accuracyAdd = (c.accuracyAdd ?? 0) + cnt * 100;
          return true;
        }
        if (c.hook === 'onUse') {
          if (!c._pp2569Handled && c.slot && typeof c.slot.pp === 'number') {
            c._pp2569Handled = true;
            const pct = Math.min(100, cnt * 20);
            const rng = c.random ?? Math.random;
            if (pct >= 100 || rng() * 100 < pct) {
              const cap = c.slot.maxPp ?? c.slot.MaxPP ?? c.slot.pp + 1;
              c.slot.pp = Math.min(cap, c.slot.pp + 1);
              c.log?.(`${c.self?.name ?? '自身'}「极度·冰点」检测到对方 ${cnt} 个瞬杀特性，本次未消耗 PP`);
              return true;
            }
          }
          return false;
        }
        const res = triggerAkeDefeatedEffect(c.self, c.target, c.state, c.data ?? c.state?.data ?? null, c);
        return Boolean(res?.branch);
      },
    },

    // 1101 (极度·冰点 [chance, zeroPpCount, statDrop]): 命中后{0}%秒杀；MISS则自身死亡 + 敌随机清PP + 全属性下降
    1101: (h) => ({
      shape: 'cqn',
      label: '秒杀或未命中自爆清PP弱化',
      hooks: ['afterAttack', 'miss'],
      apply(c, a) {
        if (c.hook === 'miss') {
          if (c.self && c.self.hp > 0) {
            if (typeof c.damage === 'function') c.damage(c.self, c.self.hp, { channel: 'direct', source: c.self });
            else c.self.hp = 0;
          }
          let zeroed = 0;
          if (c.target && c.target.hp > 0) {
            const avail = (c.target.moves || []).filter((sl) => sl && sl.pp > 0);
            if (avail.length > 0) {
              const picked = sampleWithoutReplacement(avail, Math.min(a[1], avail.length), c.random ?? Math.random);
              clearMoveSlotsPp(c.target, picked, c);
              zeroed = picked.length;
            }
            h.buffAll(c, -Math.abs(a[2]), c.target);
          }
          c.log?.(`${c.self?.name ?? '自身'} 技能未命中，自身阵亡；${c.target?.name ?? '对手'} 随机 ${zeroed} 项技能 PP 归零且全属性 -${Math.abs(a[2])}`);
          return true;
        }
        if (!c.target || c.target.hp <= 0) return false;
        const rng = c.random ?? Math.random;
        if (a[0] < 100 && rng() * 100 >= a[0]) {
          c.log?.(`${c.self?.name ?? '自身'} 秒杀未触发`);
          return false;
        }
        const loss = h.kill ? h.kill(c) : (() => {
          const hp = c.target.hp;
          if (typeof c.damage === 'function') return c.damage(c.target, hp, { channel: 'direct', source: c.self });
          c.target.hp = 0;
          return hp;
        })();
        c.log?.(`${c.target.name} 被秒杀，失去 ${loss} 点体力`);
        return loss > 0;
      },
    }),

    // 2280 (极度·忘川 []): 技能无效时，对手下回合无法主动切换精灵
    2280: (h) => ({
      shape: '',
      label: '无效封切',
      hooks: ['voided'],
      apply(c) {
        if (!c.target || c.target.hp <= 0) return false;
        h.grantTurn(c.target, 2280, 1, { delay: 1, bind: 'foe', spec: { op: 'switchBlock' } });
        c.log?.(`${c.self?.name ?? '自身'} 技能无效，${c.target.name} 下回合无法主动切换精灵`);
        return true;
      },
    }),
  },
});

registerSpiritPlugin(akexiya4942);
