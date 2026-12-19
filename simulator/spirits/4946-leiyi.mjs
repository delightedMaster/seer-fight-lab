/**
 * Single-File Spirit Plugin: 4946 万霆神律·雷伊 (effectIcon:2146)
 *
 * Self-contained module owning 4946's:
 *   - Soul text matching & 6 standard timing hooks (Leichen / Chenlv / Awakening / 70% drain -> trueDamage siphon)
 *   - Cross-spirit rules (`BLOCKS_STATUS`, `BLOCKS_STAT_DOWN`, `IGNORE_FOE_PRIORITY`, `FORCE_CRIT`)
 *   - Exported engine hooks (`leiyiObserveFoeStatusChance`, `resolveChenlvTurnEnd`, `leiyiAwakenedOverrides`)
 *   - Exclusive skill SideEffects (`2571`, `2572`, `2573`, `2591`; shared `794`/`927`/`1683`/`1834`/`1885`/`2017`/`2570`/`2574` stay in `effects/meta-batch3b.mjs`)
 */
import {
  RULE_CHANNELS,
  BATTLE_EVENTS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  isPvpBattle,
  wasDamagePreventedOrResisted,
} from '../kernel/index.mjs';
import {
  STAT_KEYS,
  applyChanneledDamage,
  applyChanneledDamageResult,
  breakShield,
  clearFoeStatUps,
  clearStageSign,
  isBenchActive,
} from '../effects/ops.mjs';
import { isOffFieldTargetBlocked } from '../effects/spec-op-handlers.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import {
  applyStatus,
  clearStatuses,
  finalizeStatusChance,
} from '../statuses.mjs';

const LEIYI_ID = 4946;
const PARALYSIS = 5;

export const LEIYI_2146_ASSUMPTION =
  '万霆神律·雷伊（2146）：全「雷」冠名时场下对方每次执行概率低于自身体力%的异常附加己方得 1 点辰律（当回合末消对手回合与强化并麻痹），在场攻击按体力%概率麻痹，未触发吸取 70% 体力（免疫百分比伤害改为真实伤害汲取）；回合开始对手有强化每项附 70 固伤，无强化攻击先制+1且对手减伤不超过 30%，并将辰律以“ㄣ”形转化为自身雷辰；战阶末血量 <1/3 限 1 次满血消回合消盾并点亮 4 颗“ㄣ”形雷辰；4 颗雷辰“ㄣ”形回合末进入 3 回合觉醒（免控免弱、先制+1、无视对手先制、必暴、必中且命中效果强制生效、伤转血、免PP），非“ㄣ”形回满并重置。';

// =================== 雷辰 (0..4) / 辰律 (0..4) / 觉醒 (0..3) 辅助 ===================

export function ownLeichen(f) {
  return Math.max(0, Math.min(4, f?.traitState?.['counter:leichen']?.n ?? 0));
}

export function chenlvPoints(f) {
  return Math.max(0, Math.min(4, f?.traitState?.['counter:chenlv']?.n ?? 0));
}

export const chenlvCount = chenlvPoints;

export function leichenCount(f) {
  return Math.min(4, ownLeichen(f) + chenlvPoints(f));
}

export function leichenShaped(f) {
  return (f?.traitState?.['counter:leichen']?.s ?? 1) === 1;
}

export function isLeiyiAwakened(f) {
  return (f?.traitState?.['leiyi:awaken']?.l ?? 0) > 0;
}

/** 点亮 n 颗自身雷辰。shaped=false 表示本次点亮无法保证以“ㄣ”形连接（effectDes 444）。 */
export function lightLeichen(f, n, { shaped = true } = {}) {
  if (!f || !(n > 0)) return 0;
  const st = ensureTraitState(f);
  const rec = st['counter:leichen'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0, s: 1 };
  const before = rec.n ?? 0;
  rec.n = Math.min(4, before + n);
  if (rec.s == null) rec.s = 1;
  if (!shaped && rec.n > before) rec.s = 0;
  st['counter:leichen'] = rec;
  return rec.n - before;
}

export function resetLeichen(f) {
  if (!f?.traitState) return;
  f.traitState['counter:leichen'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0, s: 1 };
}

/** 2571 消耗末位的点亮的雷辰：先消耗自身雷辰，再消耗视为点亮雷辰的辰律。 */
export function consumeLeichen(f, n = 1) {
  let left = n;
  const own = f?.traitState?.['counter:leichen'];
  if (own && own.n > 0 && left > 0) {
    const d = Math.min(own.n, left);
    own.n -= d;
    left -= d;
  }
  const cl = f?.traitState?.['counter:chenlv'];
  if (cl && cl.n > 0 && left > 0) {
    const d = Math.min(cl.n, left);
    cl.n -= d;
    left -= d;
  }
  return n - left;
}

/**
 * 己方获得 n 点辰律（上限 4）。记录获得回合，当回合结束后由 resolveChenlvTurnEnd 消除对手回合类效果、能力提升并令其麻痹。
 */
export function grantChenlv(holder, n, round, log) {
  if (!holder || !(n > 0)) return 0;
  const st = ensureTraitState(holder);
  const cl = st['counter:chenlv'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  const before = cl.n ?? 0;
  cl.n = Math.min(4, before + n);
  st['counter:chenlv'] = cl;
  st['leiyi:chenlvGain'] = { k: 'mark', a: 1, p: 0, l: 0, b: round ?? 0, e: 0 };
  log?.(`己方获得 ${n} 点辰律（当前 ${cl.n}/4）`);
  return cl.n - before;
}

export function gainChenlv(c, fighter, delta = 1) {
  if (!fighter || !(delta > 0)) return 0;
  const gained = grantChenlv(fighter, delta, c?.state?.round ?? c?.round ?? 0, c?.log);
  const side = c?.side ?? c?.state?.fighters?.indexOf(fighter) ?? -1;
  if (side >= 0 && c?.state) {
    const ss = ensureSideStateObj(c.state, side);
    ss.chenlv = Math.min(4, (ss.chenlv ?? 0) + gained);
  }
  // 辰律 (ED 568)：己方获得的当回合结束后消除对手回合类效果、能力提升并令其麻痹
  // 与 resolveChenlvTurnEnd 共用 leiyi:chenlvGain.a 标志防双触发
  fighter.effects ??= [];
  if (!fighter.effects.some((e) => e.spec?.op === 'chenlvTurnEnd')) {
    fighter.effects.push({
      id: 2572, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: { op: 'chenlvTurnEnd' },
    });
  }
  return gained;
}

// =================== 技能名检查与引擎观察钩子 ===================

const moveNameCache = new WeakMap();
function moveNameOf(state, slot) {
  const data = state?.data;
  if (data?.moves) {
    let map = moveNameCache.get(data);
    if (!map) {
      map = new Map(data.moves.map((m) => [m.ID, m.Name]));
      moveNameCache.set(data, map);
    }
    const name = map.get(slot.id);
    if (name) return String(name);
  }
  return String(slot?.name ?? '');
}

/** 2146：自身所有技能均以“雷”冠名（技能名以「雷」开头，如「雷·裂阳圣耀」）。 */
export function leiyiAllLeiNamed(f, state) {
  if (!f?.moves?.length) return false;
  return f.moves.every((slot) => moveNameOf(state, slot).startsWith('雷'));
}

function hasLeiyiSoul(f) {
  return f?.monsterId === LEIYI_ID && f.soul?.id === 'effectIcon:2146' && f.traits?.length > 0;
}

/**
 * 2146 场下条款：自身存活于场下且所有技能均以“雷”冠名时，对方每次执行概率低于自身体力百分比的异常状态附加效果时，
 * 己方获得 1 点辰律。由 statuses.finalizeStatusChance 的观察者在每次概率异常附加时调用（`chance` 为效果概率）。
 */
export function leiyiObserveFoeStatusChance(state, attacker, chance, log) {
  if (!state?.fighters || !isPvpBattle(state) || !Array.isArray(state.teams)) return 0;
  if (isOffFieldTargetBlocked(state)) return 0;
  const aSide = state.fighters.indexOf(attacker);
  if (aSide < 0) return 0;
  const side = 1 - aSide;
  for (const m of state.teams[side] || []) {
    if (!isBenchActive(m) || m === state.fighters[side] || !hasLeiyiSoul(m)) continue;
    const hpPct = Math.floor((m.hp * 100) / Math.max(1, m.maxHp));
    if (!(chance < hpPct) || !leiyiAllLeiNamed(m, state)) continue;
    return grantChenlv(m, 1, state.round ?? 0, log);
  }
  return 0;
}

/**
 * 辰律（effectDes 568）：己方获得辰律的当回合结束后，消除对手的回合类效果、能力提升状态并令其麻痹。
 */
export function resolveChenlvTurnEnd(state, makeCtx) {
  if (!state?.fighters || !isPvpBattle(state)) return 0;
  let resolved = 0;
  for (let side = 0; side < 2; side++) {
    const team = Array.isArray(state.teams?.[side]) ? state.teams[side] : (state.fighters[side] ? [state.fighters[side]] : []);
    const holder = team.find((m) => m?.traitState?.['leiyi:chenlvGain']?.a === 1 && m.traitState['leiyi:chenlvGain'].b === (state.round ?? 0));
    if (!holder) continue;
    holder.traitState['leiyi:chenlvGain'].a = 0;
    const self = state.fighters[side];
    const foe = state.fighters[1 - side];
    if (!self || !foe || foe.hp <= 0) continue;
    const ctx = makeCtx(self, foe);
    ctx.clearRound?.(foe);
    clearFoeStatUps(ctx, foe);
    const statusCtx = { ...ctx, self, target: foe, log: ctx.log ?? (() => {}), random: ctx.random ?? Math.random };
    putStatus(statusCtx, 'foe', PARALYSIS, null);
    ctx.log(`辰律生效：消除 ${foe.name} 的回合类效果与能力提升并令其麻痹`);
    resolved++;
  }
  return resolved;
}

/** 觉醒状态（effectDes 445）：无视对手先制等级、技能必定命中且命中效果强制生效。 */
export function leiyiAwakenedOverrides(f) {
  return f?.monsterId === LEIYI_ID && isLeiyiAwakened(f);
}

// =================== 单文件插件注册 ===================

export const leiyi4946Plugin = defineSpirit({
  id: LEIYI_ID,
  slug: 'leiyi',
  name: '万霆神律·雷伊',
  soulId: 'effectIcon:2146',
  coreMoveIds: [38536, 29455, 29456, 38537, 38538],
  soulTextIncludes: ['点亮的雷辰', '辰律'],
  families: ['meta-leiyi-2146'],
  assumptions: [LEIYI_2146_ASSUMPTION],

  rules: {
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 30,
      fn: ({ fighter, battle }) => isPvpBattle(battle) && isLeiyiAwakened(fighter),
    },
    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 40,
      fn: ({ fighter, battle }) => isPvpBattle(battle) && isLeiyiAwakened(fighter),
    },
    [RULE_CHANNELS.IGNORE_FOE_PRIORITY]: {
      priority: 30,
      fn: ({ self }) => Boolean(leiyiAwakenedOverrides(self)),
    },
    [RULE_CHANNELS.FORCE_CRIT]: {
      priority: 20,
      fn: ({ fighter }) => isLeiyiAwakened(fighter),
    },
    [RULE_CHANNELS.FORCE_MUST_HIT]: {
      priority: 20,
      fn: ({ fighter }) => Boolean(leiyiAwakenedOverrides(fighter)),
    },
    [RULE_CHANNELS.FORCE_SKILL_EXECUTION]: {
      priority: 20,
      fn: ({ fighter }) => Boolean(leiyiAwakenedOverrides(fighter)),
    },
    [RULE_CHANNELS.ON_STATUS_CHANCE]: {
      priority: 10,
      fn: ({ state, attacker, chance, log, source }) =>
        source === 'finalize' && leiyiObserveFoeStatusChance(state, attacker, chance, log) > 0,
    },
    [RULE_CHANNELS.ON_POST_TURN_END]: {
      priority: 10,
      fn: ({ state, makeCtx }) => resolveChenlvTurnEnd(state, makeCtx) > 0,
    },
    // SE#2574 场地绑定：3 回合内双方在场精灵无法成为场下精灵的效果目标（切人保留）
    [RULE_CHANNELS.OFF_FIELD_BLOCKED]: {
      priority: 20,
      fn: ({ state }) => Boolean(
        (state?.sideState?.[0]?.blockOffFieldTurns ?? 0) > 0
        || (state?.sideState?.[1]?.blockOffFieldTurns ?? 0) > 0,
      ),
    },
  },

  events: {
    [BATTLE_EVENTS.TURN_END]: {
      priority: 25,
      fn: (_ev, ctx) => {
        const state = ctx?.state;
        if (!state?.sideState) return;
        for (const s of [0, 1]) {
          const ss = state.sideState[s];
          if (ss?.blockOffFieldTurns > 0) {
            ss.blockOffFieldTurns -= 1;
            if (ss.blockOffFieldTurns <= 0) delete ss.blockOffFieldTurns;
          }
        }
      },
    },
  },

  timings: {
    turnStart(ctx) {
      if (!isPvpBattle(ctx.state) || ctx.self.hp <= 0) return false;
      const st = ensureTraitState(ctx.self);
      const roundNum = ctx.state?.round ?? 0;
      const foeUpCount = STAT_KEYS.filter((k) => (ctx.foe?.stages?.[k] ?? 0) > 0).length;
      if (foeUpCount > 0) {
        st['leiyi:upFixed'] = { k: 'counter', a: 1, p: 0, l: 0, b: roundNum, e: 0, n: foeUpCount * 70 };
      } else {
        st['leiyi:noUpBoost'] = { k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0 };
      }
      // 场上存在点亮的雷辰（己方辰律及对手在场雷辰/辰律）则转化为自身的雷辰并尽可能以“ㄣ”形连接
      const cl = chenlvPoints(ctx.self);
      if (cl > 0 && ownLeichen(ctx.self) < 4) {
        const moved = lightLeichen(ctx.self, cl, { shaped: true });
        if (moved > 0) {
          st['counter:chenlv'].n -= moved;
          ctx.log(`${ctx.self.name} 将 ${moved} 点辰律转化为自身点亮的雷辰（以“ㄣ”形连接，当前 ${ownLeichen(ctx.self)}/4）`);
        }
      }
      if (ctx.foe && ctx.foe.hp > 0 && ownLeichen(ctx.self) < 4) {
        const foeOwn = ownLeichen(ctx.foe);
        if (foeOwn > 0) {
          const moved = lightLeichen(ctx.self, foeOwn, { shaped: true });
          if (moved > 0) {
            ctx.foe.traitState['counter:leichen'].n -= moved;
            ctx.log(`${ctx.self.name} 将对手 ${ctx.foe.name} 的 ${moved} 颗雷辰转化为自身点亮的雷辰（以“ㄣ”形连接，当前 ${ownLeichen(ctx.self)}/4）`);
          }
        }
      }
      if (ctx.foe && ctx.foe.hp > 0 && ownLeichen(ctx.self) < 4) {
        const foeCl = chenlvPoints(ctx.foe);
        if (foeCl > 0) {
          const moved = lightLeichen(ctx.self, foeCl, { shaped: true });
          if (moved > 0) {
            ctx.foe.traitState['counter:chenlv'].n -= moved;
            ctx.log(`${ctx.self.name} 将对手 ${ctx.foe.name} 的 ${moved} 点辰律转化为自身点亮的雷辰（以“ㄣ”形连接，当前 ${ownLeichen(ctx.self)}/4）`);
          }
        }
      }
      return true;
    },

    priority(ctx) {
      if (!isPvpBattle(ctx.state)) return false;
      let add = 0;
      if (isLeiyiAwakened(ctx.self)) add += 1;
      const roundNum = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['leiyi:noUpBoost']?.b === roundNum && ctx.move && [1, 2].includes(Number(ctx.move.Category))) {
        add += 1;
      }
      if (add > 0) {
        ctx.priorityAdd += add;
        return true;
      }
      return false;
    },

    modifyOutgoing(ctx) {
      if (!isPvpBattle(ctx.state)) return false;
      // 回合开始时对手不处于能力提升状态：当回合自身攻击技能令对手的伤害减少效果比例不超过 30%
      const roundNum = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['leiyi:noUpBoost']?.b === roundNum && ctx.move && [1, 2].includes(Number(ctx.move.Category))) {
        ctx.foeReduceCapPct = Math.min(ctx.foeReduceCapPct ?? 100, 30);
        return true;
      }
      return false;
    },

    afterAttack(ctx) {
      if (!isPvpBattle(ctx.state) || !ctx.foe) return false;
      const st = ensureTraitState(ctx.self);
      // 觉醒状态：造成的技能伤害额外恢复至自身体力（击杀对手同样触发，effectDes:445）
      if (isLeiyiAwakened(ctx.self) && ctx.dealt > 0 && ctx.self.hp > 0) {
        ctx.heal(ctx.self, ctx.dealt);
      }
      if (ctx.foe.hp <= 0) return true;
      // 2571 秒杀对象：下次对秒杀对象使用攻击技能直接秒杀（走标准 instantKill 通道，尊重免秒；同回合声明不自触发）
      const execRec = st['leiyi:executeTarget'];
      const curRound = ctx.state?.round ?? 0;
      if (execRec?.n === ctx.foe.monsterId && (execRec.b == null ? ctx.move?.ID !== 38537 : execRec.b < curRound)) {
        execRec.n = 0;
        if (typeof ctx.instantKill === 'function') {
          ctx.instantKill(ctx.foe);
        } else {
          ctx.damage(ctx.foe, ctx.foe.hp, { channel: 'direct', source: ctx.self });
        }
        ctx.log(`${ctx.self.name} 对已声明的秒杀对象 ${ctx.foe.name} 触发秒杀！`);
        return true;
      }
      // 回合开始对手有强化：附加 70 × 强化项数 固定伤害
      const upFix = st['leiyi:upFixed'];
      if (upFix?.b === (ctx.state?.round ?? 0) && upFix.n > 0) {
        applyChanneledDamage(ctx, ctx.foe, upFix.n, 'fixed');
      }
      if (ctx.foe.hp <= 0 || ctx.self.hp <= 0) return true;
      // 自身存活于场上且所有技能均以“雷”冠名：攻击后有自身体力百分比的概率令对手麻痹，未触发则吸取对手 70% 的体力
      if (!leiyiAllLeiNamed(ctx.self, ctx.state)) return true;
      const hpPct = Math.floor((ctx.self.hp * 100) / Math.max(1, ctx.self.maxHp));
      const chance = finalizeStatusChance(ctx.self, hpPct, ctx.log);
      let para = false;
      if (chance > 0 && ctx.random() * 100 < chance) {
        const statusCtx = { ...ctx, self: ctx.self, target: ctx.foe, log: ctx.log ?? (() => {}), random: ctx.random ?? Math.random };
        para = putStatus(statusCtx, 'foe', PARALYSIS, null) === true;
      }
      if (!para && ctx.foe.hp > 0) {
        const amt = Math.floor(ctx.foe.hp * 0.7);
        const res = applyChanneledDamageResult(ctx, ctx.foe, amt, 'percent');
        let removed = res.hpLoss;
        let verb = '吸取';
        // 对手免疫百分比伤害（非护罩吸收、非自身臣服）则改为汲取：按 2025-04-11 规范走真实伤害
        if (amt > 0 && wasDamagePreventedOrResisted(res) && res.reason !== 'subjugated') {
          removed = applyChanneledDamage(ctx, ctx.foe, amt, 'trueDamage');
          verb = '汲取';
        }
        const g = amt > 0 ? ctx.heal(ctx.self, amt) : 0;
        ctx.log(`${ctx.self.name} 麻痹未触发，${verb} ${ctx.foe.name} ${removed} 点体力（恢复 ${g}）`);
      }
      return true;
    },

    battlePhaseEnd(ctx) {
      if (!isPvpBattle(ctx.state) || ctx.self.hp <= 0) return false;
      const st = ensureTraitState(ctx.self);
      // 每场限 1 次：战斗阶段结束时体力 < 1/3 -> 恢复所有体力、消除对手回合类效果和护盾、获得 4 颗点亮的雷辰并尽可能以“ㄣ”形连接
      if (!st['once:leiyiAwaken'] && ctx.self.hp * 3 < ctx.self.maxHp) {
        st['once:leiyiAwaken'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
        const healWant = Math.max(0, ctx.self.maxHp - ctx.self.hp);
        if (healWant > 0) {
          if (typeof ctx.heal === 'function') ctx.heal(ctx.self, healWant);
          else ctx.self.hp = ctx.self.maxHp;
        }
        if (ctx.foe?.hp > 0) {
          ctx.clearRound?.(ctx.foe);
          // 官方/DD/SBL 口径：仅消除对手护盾效果，不消除护罩
          if ((ctx.foe.shield ?? 0) > 0) {
            const sh = ctx.foe.shield;
            ctx.foe.shieldLostThisRound = (ctx.foe.shieldLostThisRound ?? 0) + sh;
            breakShield(ctx.foe, ctx.self, ctx);
            ctx.log?.(`${ctx.foe.name} 的护盾被消除（${sh} 点）`);
          }
        }
        resetLeichen(ctx.self);
        lightLeichen(ctx.self, 4, { shaped: true });
        ctx.log(`${ctx.self.name} 血量低于 1/3，回满体力、消除对手回合与护盾，点亮 4 颗以“ㄣ”形连接的雷辰！`);
        return true;
      }
      return false;
    },

    turnEnd(ctx) {
      if (!isPvpBattle(ctx.state) || ctx.self.hp <= 0) return false;
      const st = ensureTraitState(ctx.self);
      // 觉醒状态递减；效果结束时重置自身的雷辰进度
      if (st['leiyi:awaken']?.l > 0) {
        st['leiyi:awaken'].l -= 1;
        if (st['leiyi:awaken'].l <= 0) {
          resetLeichen(ctx.self);
          ctx.log(`${ctx.self.name} 的觉醒状态结束，雷辰进度重置`);
        }
        return true;
      }
      // 雷辰（effectDes 444）：点亮四颗雷辰时，“ㄣ”形 -> 回合结束后解除异常与能力下降并进入 3 回合觉醒状态；否则回满体力并重置雷辰进度
      if (ownLeichen(ctx.self) < 4) return false;
      if (leichenShaped(ctx.self)) {
        clearStatuses(ctx.self, ctx);
        clearStageSign(ctx.self, 'down', { ignoreLock: true });
        st['leiyi:awaken'] = { k: 'counter', a: 1, p: 0, l: 3, b: ctx.state?.round ?? 0, e: 0 };
        ctx.log(`${ctx.self.name} 四颗雷辰呈“ㄣ”形相连，解除异常与能力下降并进入 3 回合觉醒状态！`);
      } else {
        const g = ctx.heal(ctx.self, ctx.self.maxHp - ctx.self.hp);
        resetLeichen(ctx.self);
        ctx.log(`${ctx.self.name} 四颗雷辰未呈“ㄣ”形相连，恢复 ${g} 点体力并重置雷辰进度`);
      }
      return true;
    },
  },

  sideEffects: {
    // 2571: 雷·寰宇涤魔：未击败对手消耗末位 1 颗雷辰声明秒杀对象
    2571: {
      shape: '',
      after(c) {
        if (c.target.hp <= 0) return;
        const st = ensureTraitState(c.self);
        const cnt = leichenCount(c.self);
        if (cnt > 0) {
          consumeLeichen(c.self, 1);
          st['leiyi:executeTarget'] = { k: 'counter', a: 1, p: 0, l: 0, b: c.state?.round ?? 0, e: 0, n: c.target.monsterId };
          c.log(`${c.self.name} 消耗 1 颗雷辰，声明 ${c.target.name} 为秒杀对象！`);
        }
      },
    },

    // 2572: 雷·寰宇涤魔：击败对手进入雷解(32)并获得 1 点辰律
    2572: {
      shape: '',
      after(c) {
        if (c.targetHpBefore > 0 && c.target.hp <= 0) {
          applyStatus(c.self, 32, 3, c.log, c.self, false, c.random, { convert: true });
          gainChenlv(c, c.self, 1);
          c.log(`${c.self.name} 击败对手，进入雷解并获得 1 点辰律（当前 ${chenlvPoints(c.self)}/4）`);
        }
      },
    },

    // 2573: 雷·神天明闪：有点亮的雷辰则威力 +160
    2573: {
      shape: '',
      power(c) {
        if (leichenCount(c.self) > 0) c.power += 160;
      },
    },

    // 2591: 雷·神天明闪：未击败对手全技能 +a[0] PP 且下回合攻伤 +a[1]%（通用加算增伤）
    2591: {
      shape: 'np',
      after(c, a, h) {
        if (c.target.hp > 0) {
          for (const sl of c.self.moves || []) {
            if ((sl.maxPp ?? 0) > sl.pp) sl.pp = Math.min(sl.maxPp, sl.pp + a[0]);
          }
          h.delayedAura(c, 2591, 1, { op: 'outgoingMul', a: 1 + a[1] / 100, attacksOnly: true }, c.self);
        }
      },
    },
  },
});

registerSpiritPlugin(leiyi4946Plugin);
