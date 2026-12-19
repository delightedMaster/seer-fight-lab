/**
 * #4644 克雷弗德 (effectIcon:1845) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，`meta-keleifude-4644`）：
 *   1. 在场伴生德莱赫默与构造 I~IV 系统；初始守备（0/1 构造），≥2 转激发；离场清零；
 *   2. 回合开始快照：守备态每空缺 1 构造受攻伤 -10%（通用减伤加算）且回合末攻击技回 1 PP；
 *      激发态每构造攻伤 +15%（通用增伤加算）且攻击技能先制 +1；
 *   3. 选择技能但无法行动的回合，行动阶段结束后由 `ON_ACTION_PHASE_END` 触发德莱赫默额外行动
 *      （激发态核威强袭 / 守备态激鸣雷封麻痹+300 护盾）。
 * - 专属核心技能 SideEffects (9 项；共享 1747 留 meta-batch11a.mjs):
 *   - 1600 麻痹/抓切监控（ON_VOLUNTARY_SWITCH_IN）/补偿必暴
 *   - 1876 反弱封技/解弱（skillEffect 前移，L316）
 *   - 2149 构造I 先手断回合
 *   - 2150 构造II 对手下次攻击伤害 -50%（对手侧绑定 + 通用加算减伤）
 *   - 2151 构造III 先手免 PP
 *   - 2152 构造IV 先手增伤 +50%
 *   - 2153 第五继承全部构造（构造II 同上修正）
 *   - 2154 指令额外行动
 *   - 2155 第五双分支（STAGE_VIEW 接入，L359）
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
  calcTypeEffectiveness,
  STAT_KEYS,
  addStage,
  hasStatDown,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  clearStageSign,
} from '../effects/ops.mjs';
import {
  applyStatusResult,
  engineStatusFromClient,
} from '../statuses.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { consumeEffectCharge, isActiveEffect } from '../effects/spec-op-handlers.mjs';

const KELEIFUDE_ID = 4644;
const eng = (idx) => engineStatusFromClient(idx);
const noopLog = () => {};

export function isKeleifudeFighter(fighter) {
  return hasTraitOp(fighter, 'keleifudeOnEntry')
    || hasTraitOp(fighter, 'spirit:4644:onEntry')
    || (fighter?.monsterId === KELEIFUDE_ID && fighter?.soul?.id === 'effectIcon:1845');
}

function ensureTs(f) {
  if (!f) return {};
  if (!f.traitState) f.traitState = {};
  return f.traitState;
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

function resolveFoeSide(c) {
  if (c.targetSide === 0 || c.targetSide === 1) return c.targetSide;
  if (c.side === 0) return 1;
  if (c.side === 1) return 0;
  const selfSide = findSide(c.state, c.self);
  if (selfSide === 0) return 1;
  if (selfSide === 1) return 0;
  return -1;
}

const isMovedFirst = (c) => (c.turnIndex != null ? c.turnIndex === 0 : c.movedFirst === true);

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

// ==================== 构造系统 ====================

export function grantConstruct(fighter, num, log = null) {
  if (!fighter || !(num >= 1 && num <= 4)) return false;
  const ts = ensureTs(fighter);
  if (!Array.isArray(ts.keleifudeConstructs)) ts.keleifudeConstructs = [];
  if (ts.keleifudeConstructs.includes(num)) return false;
  ts.keleifudeConstructs.push(num);
  log?.(`克雷弗德获得构造${num}`);
  return true;
}

export function constructCount(fighter) {
  return (fighter?.traitState?.keleifudeConstructs || []).length;
}

export function hasConstruct(fighter, num) {
  return (fighter?.traitState?.keleifudeConstructs || []).includes(num);
}

function isExcited(fighter) {
  return constructCount(fighter) >= 2;
}

function clearConstructsOnLeave(fighter) {
  const ts = fighter?.traitState;
  if (!ts) return;
  ts.keleifudeConstructs = [];
  delete ts.keleifudeTurnMode;
  delete ts.keleifudeTurnCount;
}

function modeOf(fighter) {
  const mode = fighter?.traitState?.keleifudeTurnMode;
  if (mode != null) {
    if (mode === true || mode === 1) return 'excited';
    if (typeof mode === 'string') {
      const m = mode.toLowerCase();
      if (m.includes('excit') || m.includes('激') || m.includes('offens') || m === 'attack') return 'excited';
      if (m.includes('defens') || m.includes('守') || m.includes('guard')) return 'defensive';
      return mode;
    }
    return mode;
  }
  return isExcited(fighter) ? 'excited' : 'defensive';
}

function turnCountOf(fighter) {
  const c = fighter?.traitState?.keleifudeTurnCount;
  if (typeof c === 'number' && Number.isFinite(c)) return c;
  return constructCount(fighter);
}

function moveCategory(m) {
  if (!m || typeof m !== 'object') return NaN;
  return Number(m.Category ?? m.category ?? m.Cat ?? m.typeCategory ?? m._cat);
}

function grantNextAttackReduce(target, pct = 50) {
  if (!target) return false;
  target.effects ??= [];
  target.effects = target.effects.filter(e => !(e.id === 2150 && e.spec?.op === 'nextAttackReducePct' && !e.delay));
  target.effects.push({
    id: 2150, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true,
    spec: { op: 'nextAttackReducePct', pct, left: 1 },
  });
  return true;
}

function triggerExtraAction(self, foe, state, ctx, log = null) {
  if (!self || self.hp <= 0 || !foe || foe.hp <= 0 || !isPvpBattle(state ?? ctx?.state)) return false;
  const effLog = log ?? ctx?.log ?? null;
  const effState = state ?? ctx?.state ?? null;
  if (isExcited(self)) {
    let bestMult = 0;
    for (const t of [5, 6, 122]) {
      const m = calcTypeEffectiveness(t, foe.type ?? foe.Type, ctx?.data ?? effState?.data, ctx);
      if (typeof m === 'number' && Number.isFinite(m)) bestMult = Math.max(bestMult, m);
    }
    bestMult = Math.max(0, bestMult);
    const dmg = Math.floor(300 * bestMult);
    const safeCtx = ctx && typeof ctx === 'object' ? { ...ctx, self: ctx.self ?? self } : { self, state: effState, log: effLog };
    if (!safeCtx.state && effState) safeCtx.state = effState;
    if (!safeCtx.log && effLog) safeCtx.log = effLog;
    if (typeof safeCtx.damage === 'function' && typeof safeCtx.applyPink === 'function') {
      try { applyChanneledDamage(safeCtx, foe, dmg, 'fixed'); } catch { /* ignore */ }
    } else if (dmg > 0) {
      foe.hp = Math.max(0, foe.hp - dmg);
    }
    effLog?.(`克雷弗德核威强袭造成${dmg}点固定伤害`);
    return true;
  }
  const paraId = engineStatusFromClient(0);
  if (!ctx?.blocksStatus?.(foe, paraId)) {
    try { applyStatusResult(foe, paraId, null, effLog, self, ctx?.random); } catch { /* ignore */ }
  }
  if (ctx?.addShield) ctx.addShield(self, 300);
  else self.shield = (self.shield || 0) + 300;
  effLog?.('克雷弗德激鸣雷封使对手麻痹并获得300点护盾');
  return true;
}

function consumeKeleifude1600SwitchWatch(state, switchedSide, logOrCtx, random = null) {
  const watch = state?.keleifude1600Watch?.[switchedSide];
  if (!watch) return false;
  const round = state?.round ?? 0;
  if (watch.expireRound != null && round > watch.expireRound) {
    delete state.keleifude1600Watch[switchedSide];
    return false;
  }
  const victim = state.fighters?.[switchedSide];
  const source = state.fighters?.[1 - switchedSide] ?? null;
  if (!victim || victim.hp <= 0) return false;

  const isCtx = logOrCtx && typeof logOrCtx === 'object';
  const effLog = isCtx ? logOrCtx.log : logOrCtx;
  const effRng = isCtx ? (logOrCtx.random ?? random ?? Math.random) : (random ?? Math.random);
  const blocksStatus = isCtx ? logOrCtx.blocksStatus : null;

  const chance = watch.chance ?? 100;
  if (chance < 100 && effRng() * 100 >= chance) return false;
  const sid = eng(watch.status ?? 0);
  if (sid == null) return false;
  if (blocksStatus?.(victim, sid)) {
    effLog?.(`${victim.name} 免疫异常，${sid}未生效`);
    return false;
  }
  const res = applyStatusResult(victim, sid, null, effLog, source, effRng);
  return Boolean(res?.succeeded);
}

function drainPercentSafe(h, c, target, amount) {
  const amt = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || amt <= 0) return { removed: 0, gained: 0 };
  if (h?.skillDrain) {
    const res = h.skillDrain(c, target, amt, 'percent');
    h.logDrain?.(c, res.removed, res.gained);
    return res;
  }
  const removed = typeof c.damage === 'function' && typeof c.applyPink === 'function'
    ? applyChanneledDamage(c, target, amt, 'percent')
    : (typeof c.damage === 'function' ? c.damage(target, amt, { channel: 'percent', source: c.self }) : 0);
  const gained = h?.skillHeal ? h.skillHeal(c, c.self, amt) : (c.heal ? c.heal(c.self, amt) : 0);
  c.log?.(`${c.self?.name ?? '自身'} 吸取 ${target.name} ${removed} 点体力（恢复 ${gained} 点）`);
  return { removed, gained };
}

function onActionPhaseEnd(q) {
  const { state, self, foe, choseSkill, acted, ctx, log } = q ?? {};
  if (!self || !foe || !isKeleifudeFighter(self)) return false;
  if (!choseSkill || acted) return false;
  if (!isPvpBattle(state ?? ctx?.state)) return false;
  return triggerExtraAction(self, foe, state, ctx, log);
}

function onVoluntarySwitchIn(q) {
  const { state, side, ctx, random, log } = q ?? {};
  if (!state || (side !== 0 && side !== 1)) return false;
  return consumeKeleifude1600SwitchWatch(state, side, ctx ?? log ?? noopLog, random ?? ctx?.random ?? Math.random);
}

function onNextAttackReduceRule({ attacker, move }) {
  if (!attacker?.effects?.length) return 0;
  if (move && move.Category != null && ![1, 2].includes(Number(move.Category))) return 0;
  let pct = 0;
  for (const fx of [...attacker.effects]) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'nextAttackReducePct') continue;
    if ((fx.spec.left ?? 0) <= 0) continue;
    pct += fx.spec.pct ?? 0;
    consumeEffectCharge(attacker, fx);
  }
  return pct;
}

export const keleifude4644 = defineSpirit({
  id: KELEIFUDE_ID,
  slug: 'keleifude',
  name: '克雷弗德',
  soulId: 'effectIcon:1845',
  coreMoveIds: [37354, 28725, 28726, 37357, 37358],
  soulTextIncludes: ['德莱赫默', '核威强袭'],
  families: ['meta-keleifude-4644'],
  assumptions: [
    '克雷弗德（1845）：德莱赫默构造系统与核威强袭相关魂印（boss无效）',
  ],

  state: {
    onLeave: (fighter) => clearConstructsOnLeave(fighter),
  },

  rules: {
    // 选择技能且无法行动的回合，行动阶段结束后自动额外行动
    [RULE_CHANNELS.ON_ACTION_PHASE_END]: {
      priority: 40,
      fn: (q) => onActionPhaseEnd(q),
    },
    // SE#1600 触发后的对手主动切换监控（原 engine 直调解耦）
    [RULE_CHANNELS.ON_VOLUNTARY_SWITCH_IN]: {
      priority: 40,
      fn: (q) => onVoluntarySwitchIn(q),
    },
    // SE#1876：下 N 次使用的任意技能无效（原 turn-phases consumeBlockAnySkill 解耦）
    [RULE_CHANNELS.NEGATE_INCOMING_SKILL]: {
      priority: 45,
      fn: ({ actor, move, log }) => {
        if (!actor?.effects?.length) return false;
        if (move && (move.switch != null || move.item != null)) return false;
        const fx = actor.effects.find(e => isActiveEffect(e) && e.spec?.op === 'blockAnySkill');
        if (!fx) return false;
        consumeEffectCharge(actor, fx);
        log?.(`${actor.name} 受「协议I·激」封锁，本次使用的「${move?.Name ?? '技能'}」无效`);
        return true;
      },
    },
    // SE#2150/2153：对手下次攻击伤害 -50%（通用加算减伤，绑定对手侧）
    [RULE_CHANNELS.INCOMING_ADD_REDUCE_PCT]: {
      priority: 45,
      fn: (q) => onNextAttackReduceRule(q),
    },
    // SE#2155：构造 ≥2 时无视自身能力下降与对手能力提升（STAGE_VIEW，同步覆盖速度）
    [RULE_CHANNELS.STAGE_VIEW]: {
      priority: 60,
      fn: (view) => {
        const { viewer, move } = view;
        if (!viewer || viewer.hp <= 0) return false;
        if (!move || move.item || move.switch != null || ![1, 2].includes(Number(move.Category))) return false;
        if (Array.isArray(move.SideEffect) && move.SideEffect.includes(2155)
          && constructCount(viewer) >= 2) {
          view.ignoreSelfDown = true;
          view.ignoreFoeUp = true;
          return true;
        }
        return false;
      },
    },
  },

  timings: {
    onEntry(ctx) {
      const self = getSelf(ctx);
      if (!self || !isPvpBattle(ctx) || isApproxCtx(ctx) || !isKeleifudeFighter(self)) return false;
      const ts = ensureTs(self);
      ts.keleifudeConstructs = [];
      delete ts.keleifudeTurnMode;
      delete ts.keleifudeTurnCount;
      ctx?.log?.('克雷弗德入场，构造重置');
      return true;
    },
    turnStart(ctx) {
      const self = getSelf(ctx);
      if (!self || !isPvpBattle(ctx) || isApproxCtx(ctx) || !isKeleifudeFighter(self)) return false;
      const ts = ensureTs(self);
      const count = typeof ctx?.constructCount === 'number' ? ctx.constructCount : constructCount(self);
      ts.keleifudeTurnCount = count;
      ts.keleifudeTurnMode = ctx?.turnMode ?? (count >= 2 ? 'excited' : 'defensive');
      return true;
    },
    priority(ctx) {
      const self = getSelf(ctx);
      if (!self || !isPvpBattle(ctx) || isApproxCtx(ctx) || !isKeleifudeFighter(self)) return false;
      if (modeOf(self) !== 'excited') return false;
      const cat = Number(ctx?.move?.Category);
      if (![1, 2].includes(cat)) return false;
      ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
      return true;
    },
    modifyOutgoing(ctx) {
      const self = getSelf(ctx);
      if (!self || !isPvpBattle(ctx) || !isKeleifudeFighter(self)) return false;
      if (modeOf(self) !== 'excited') return false;
      const count = turnCountOf(self);
      ctx.outgoingMul = (typeof ctx.outgoingMul === 'number' ? ctx.outgoingMul : 1) * (1 + 0.15 * count);
      return true;
    },
    modifyIncoming(ctx) {
      const self = getSelf(ctx);
      if (!self || !isPvpBattle(ctx) || !isKeleifudeFighter(self)) return false;
      if (modeOf(self) !== 'defensive') return false;
      const count = turnCountOf(self);
      const reducePct = Math.max(0, (4 - count) * 10);
      ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + reducePct;
      return true;
    },
    turnEnd(ctx) {
      const self = getSelf(ctx);
      if (!self || !isPvpBattle(ctx) || isApproxCtx(ctx) || !isKeleifudeFighter(self)) return false;
      if (modeOf(self) !== 'defensive') return false;
      for (const m of self.moves || []) {
        if ([1, 2].includes(moveCategory(m))) {
          const maxPp = m.maxPp ?? m.MaxPP ?? 5;
          if (typeof m.pp === 'number') m.pp = Math.min(maxPp, m.pp + 1);
        }
      }
      return true;
    },
  },

  sideEffects: {
    // 2149 (协议I·激 []): 构造I：先出手时消除对手回合类效果并获得构造1
    2149: {
      shape: '',
      label: '构造I先手断回合',
      skillEffect(c) {
        if (!isMovedFirst(c)) return false;
        if (c.target && typeof c.clearRound === 'function') {
          const res = c.clearRound(c.target);
          if ((res?.cleared ?? 0) > 0) c.log?.(`${c.self.name} 构造I消除了 ${c.target.name} 的回合类效果`);
        }
        grantConstruct(c.self, 1, c.log);
        return true;
      },
    },

    // 1876 (协议I·激 [hits], L316 前移 skillEffect): 反馈自身能力下降给对手，成功则对手下 hits 次技能无效，失败则解除自身能力下降
    1876: {
      shape: 'n',
      label: '反弱封技或解弱',
      skillEffect(c, a, h) {
        if (!c.self || !hasStatDown(c.self)) return false;
        const drops = {};
        for (const k of STAT_KEYS) {
          if ((c.self.stages?.[k] ?? 0) < 0) drops[k] = c.self.stages[k];
        }
        const foeCanDrop = Boolean(
          c.target && c.target.hp > 0
          && (!c.canStage || c.canStage(c.target, -1))
          && !c.blocksStatDown?.(c.target),
        );
        if (foeCanDrop) {
          for (const [k, negVal] of Object.entries(drops)) {
            addStage(c.target, k, negVal);
          }
          clearStageSign(c.self, 'down');
          h.grantTurn(c.target, 1876, null, {
            countBased: true,
            bind: 'foe',
            spec: { op: 'blockAnySkill', left: a[0] },
          });
          c.log?.(`${c.self.name} 将能力下降反馈给 ${c.target.name}，令其下 ${a[0]} 次使用的技能无效`);
          return true;
        }
        clearStageSign(c.self, 'down');
        c.log?.(`${c.self.name} 反馈能力下降失败，解除了自身能力下降状态`);
        return true;
      },
    },

    // 2150 (协议II·限 []): 构造II：先出手时令对手下次攻击造成的伤害减少 50%（通用加算，绑对手）并获得构造2
    2150: {
      shape: '',
      label: '构造II下次攻击减伤',
      after(c, a, h) {
        if (!isMovedFirst(c)) return false;
        if (!c.target) return false;
        grantNextAttackReduce(c.target, 50);
        c.log?.(`${c.self.name} 构造II生效，令 ${c.target.name} 下 1 次攻击造成的伤害减少 50%`);
        grantConstruct(c.self, 2, c.log);
        return true;
      },
    },

    // 2151 (协议III·维 []): 构造III：先出手时返还本次技能消耗的1点PP并获得构造3
    2151: {
      shape: '',
      label: '构造III先手免PP',
      after(c) {
        if (!isMovedFirst(c)) return false;
        const slot = c.slot ?? (c.self?.moves || []).find(m => m && m.id === c.move?.ID);
        if (slot && typeof slot.pp === 'number') {
          slot._ppRefunded = (slot._ppRefunded ?? 0) + 1;
        }
        c.log?.(`${c.self.name} 构造III生效，返还本次技能消耗的 1 点 PP`);
        grantConstruct(c.self, 3, c.log);
        return true;
      },
    },

    // 2152 (协议IV·解 []): 构造IV：先出手时攻击伤害+50%并获得构造4
    2152: {
      shape: '',
      label: '构造IV先手增伤',
      hooks: ['outgoing', 'afterAttack'],
      apply(c) {
        if (!isMovedFirst(c)) return false;
        if (c.hook === 'outgoing') return applyOutgoingAmp(c, 50);
        grantConstruct(c.self, 4, c.log);
        return true;
      },
    },

    // 1600 (协议IV·解 [c1, s1, critT, watchT, c2, s2]): c1%令对手s1，触发则watchT回合内切人c2%令对手s2；未触发则下critT回合必暴
    1600: {
      shape: 'cDttcD',
      label: '麻痹抓切或补偿必暴',
      after(c, a) {
        const sid1 = eng(a[1]);
        const inflicted = Boolean(sid1 && safeRollStatusChance(c, a[0]) && safePutStatus(c, 'foe', sid1, null));
        if (inflicted) {
          const foeSide = resolveFoeSide(c);
          if (c.state && foeSide >= 0) {
            if (!c.state.keleifude1600Watch) c.state.keleifude1600Watch = {};
            const round = c.state.round ?? c.round ?? 0;
            c.state.keleifude1600Watch[foeSide] = {
              expireRound: round + a[3],
              chance: a[4],
              status: a[5],
            };
            c.log?.(`${c.self.name} 触发切换监控，${a[3]} 回合内对手主动切换精灵时 ${a[4]}% 陷入异常`);
          }
          return true;
        }
        if (typeof c.grantMustCrit === 'function') {
          c.grantMustCrit(c.self, { turns: a[2], next: true });
        } else if (c.self) {
          c.self.mustCritTurns = Math.max(c.self.mustCritTurns || 0, a[2] + 1);
          c.log?.(`${c.self.name} 异常未触发，下 ${a[2]} 回合攻击必定致命一击`);
        }
        return true;
      },
    },

    // 2155 (超越式·变革律 []): 构造数<2先制-1并吸取对手最大体力1/3；>=2时无视自身能力下降与对手能力提升
    2155: (h) => ({
      shape: '',
      label: '构造双分支吸体或双无视',
      hooks: ['priority', 'power', 'afterAttack'],
      apply(c) {
        const cnt = constructCount(c.self);
        if (c.hook === 'priority') {
          if (cnt < 2) {
            c.priorityAdd = (c.priorityAdd ?? 0) - 1;
            return true;
          }
          return false;
        }
        if (c.hook === 'power') {
          if (cnt >= 2) {
            c.ignoreSelfDown = true;
            c.ignoreFoeUp = true;
            return true;
          }
          return false;
        }
        if (cnt < 2 && c.target && c.target.hp > 0) {
          const amt = Math.floor((c.target.maxHp ?? 0) / 3);
          const { removed, gained } = drainPercentSafe(h, c, c.target, amt);
          return removed > 0 || gained > 0;
        }
        return false;
      },
    }),

    // 2153 (超越式·变革律 []): 继承本次在场已生效构造并取消先出手要求
    2153: {
      shape: '',
      label: '第五继承全部构造',
      hooks: ['outgoing', 'skillEffect'],
      apply(c, a) {
        if (c.hook === 'outgoing') {
          if (hasConstruct(c.self, 4)) return applyOutgoingAmp(c, 50);
          return false;
        }
        let fired = false;
        if (hasConstruct(c.self, 1) && c.target && typeof c.clearRound === 'function') {
          const res = c.clearRound(c.target);
          if ((res?.cleared ?? 0) > 0) c.log?.(`${c.self.name} 继承构造I，消除 ${c.target.name} 的回合类效果`);
          fired = true;
        }
        if (hasConstruct(c.self, 2) && c.target) {
          grantNextAttackReduce(c.target, 50);
          c.log?.(`${c.self.name} 继承构造II，令 ${c.target.name} 下 1 次攻击造成的伤害减少 50%`);
          fired = true;
        }
        if (hasConstruct(c.self, 3)) {
          const slot = c.slot ?? (c.self?.moves || []).find(m => m && m.id === c.move?.ID);
          if (slot && typeof slot.pp === 'number') {
            slot._ppRefunded = (slot._ppRefunded ?? 0) + 1;
          }
          c.log?.(`${c.self.name} 继承构造III，返还本次技能消耗的 1 点 PP`);
          fired = true;
        }
        return fired;
      },
    },

    // 2154 (隔断式 / 歼灭式 / 调和式 / 超越式 []): 令德莱赫默进行一次额外行动
    2154: {
      shape: '',
      label: '额外行动指令',
      after(c) {
        return triggerExtraAction(c.self, c.target, c.state, c, c.log);
      },
    },
  },
});

registerSpiritPlugin(keleifude4644);
