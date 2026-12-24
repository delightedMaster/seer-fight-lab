/**
 * #4510 卫岳 (effectIcon:1723) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:1723`）：
 *   1. 防御、特防值始终等于攻击、特攻值中较低的一项（面板覆写 + `DEFENSE_STAT_OVERRIDE` 实时双攻取小）；
 *   2. 自身在场时对方体力恢复效果减少 50%（`HEAL_MULTIPLIER`）；
 *   3. 登场首回合对手使用攻击技能前开启「拥君之盾」（+300 护盾、攻击伤害 +50%、免疫臣服），
 *      使用属性技能前开启「绝缘之罩」（+300 护罩、固/粉伤 +25%、免疫麻痹）；
 *      首回合未触发则下回合开始同时开启双盾罩；
 *   4. 被击败时解放所持盾罩，2 回合内己方攻伤 +100%（拥君）/ 粉伤 +50%（绝缘），双解放另令对手 2 回合减疗 100%。
 * - 专属核心技能 SideEffects（6 项）：
 *   - 1935 (万军镇岳): 免疫并反弹下 {0} 次自身受到的异常状态 (`reflectStatusCharges`)
 *   - 1973 (万军镇岳): 开启自身未持有的拥君之盾 / 绝缘之罩
 *   - 1975 (流水无情): {0} 回合内 {1}% 闪避对手攻击，被命中则随机附加 {2}/{3} 异常 (`evadeOrCounterStatus`)
 *   - 1976 (渊沉·绝岳): 持拥君之盾时先制 +1 且攻击伤害翻倍 (`AMP_EXTRA`)
 *   - 1977 (灵澈·定岳): 持绝缘之罩时先制 +1 且附加自身最大体力 1/{0} 百分比伤害
 *   - 1979 (赤忱丹心): 自爆消耗全部体力，断回合成功下只回满血，消强成功下只回满 PP
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  fighterSide,
  isPvpBattle,
  isApprox,
  emitBattleLog,
  hasTraitOp,
  getSelf,
  getRound,
  effectiveMaxHpOf,
} from '../kernel/index.mjs';
import {
  applyOutgoingAmp,
  applyChanneledDamage,
  clearFoeStatUps,
} from '../effects/ops.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { engineStatusFromClient } from '../statuses.mjs';
import { isActiveEffect } from '../effects/spec-op-handlers.mjs';

const WEIYUE_ID = 4510;
const eng = (idx) => engineStatusFromClient(idx);

export const WEIYUE_1723_ASSUMPTION =
  '卫岳（1723）：双防等于双攻较低项、在场敌减疗50%、首回合响应开拥君之盾/绝缘之罩、破盾标记常驻、阵亡双解放（boss无效）';

function addShieldSafe(ctx, fighter, amount) {
  if (!fighter || !(amount > 0)) return 0;
  if (typeof ctx?.addShield === 'function') return ctx.addShield(fighter, amount);
  fighter.shield = (fighter.shield ?? 0) + amount;
  emitBattleLog(ctx, `${fighter.name} 获得 ${amount} 点护盾（当前 ${fighter.shield}）`);
  return amount;
}

function addBarrierSafe(ctx, fighter, amount) {
  if (!fighter || !(amount > 0)) return 0;
  if (typeof ctx?.addBarrier === 'function') return ctx.addBarrier(fighter, amount);
  fighter.barrier = (fighter.barrier ?? 0) + amount;
  emitBattleLog(ctx, `${fighter.name} 获得 ${amount} 点护罩（当前 ${fighter.barrier}）`);
  return amount;
}

function grantTurnSafe(h, fighter, id, turns, fields = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, fields);
  if (!fighter) return null;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  const effect = {
    id,
    kind: 'turn',
    turns,
    hits: fields.hits ?? null,
    shield: null,
    bind: fields.bind ?? 'self',
    ...(fields.countBased || turns == null ? { countBased: true } : {}),
    ...(fields.delay ? { delay: true } : {}),
    ...(fields.reflectStatus ? { reflectStatus: true } : {}),
    ...(fields.spec ? { spec: fields.spec } : {}),
  };
  fighter.effects = fighter.effects.filter((e) => e.id !== id);
  fighter.effects.push(effect);
  return effect;
}

// ==================== Exported Helpers ====================

export function isWeiyue1723(f) {
  if (!f || typeof f !== 'object') return false;
  return hasTraitOp(f, 'spirit:4510:onEntry')
    || hasTraitOp(f, 'weiyueOnEntry')
    || (f.monsterId === WEIYUE_ID && f.soul?.id === 'effectIcon:1723' && (f.traits?.length ?? 0) > 0);
}

export function weiyueHasYongjun(f) {
  return Boolean(f?.traitState?.['weiyue:yongjun']?.a === 1);
}

export function weiyueHasJueyuan(f) {
  return Boolean(f?.traitState?.['weiyue:jueyuan']?.a === 1);
}

export function weiyueApplyDefOverride(f) {
  if (!f?.stats || !isWeiyue1723(f)) return false;
  if (f._weiyueOrigDef == null) f._weiyueOrigDef = f.stats.def;
  if (f._weiyueOrigSpDef == null) f._weiyueOrigSpDef = f.stats.spDef;
  const lowAtk = Math.min(f.stats.atk ?? 0, f.stats.spAtk ?? 0);
  f.stats.def = lowAtk;
  f.stats.spDef = lowAtk;
  return true;
}

export function weiyueOpenYongjun(f, ctx) {
  if (!f || f.hp <= 0 || weiyueHasYongjun(f)) return false;
  const ts = ensureTraitState(f);
  ts['weiyue:yongjun'] = { k: 'state', a: 1, p: 0, l: 1, b: getRound(ctx), e: 0 };
  addShieldSafe(ctx, f, 300);
  emitBattleLog(ctx, `${f.name} 开启「拥君之盾」（+300 护盾，攻击伤害+50%，免疫臣服）`);
  return true;
}

export function weiyueOpenJueyuan(f, ctx) {
  if (!f || f.hp <= 0 || weiyueHasJueyuan(f)) return false;
  const ts = ensureTraitState(f);
  ts['weiyue:jueyuan'] = { k: 'state', a: 1, p: 0, l: 1, b: getRound(ctx), e: 0 };
  addBarrierSafe(ctx, f, 300);
  emitBattleLog(ctx, `${f.name} 开启「绝缘之罩」（+300 护罩，固伤/百分比伤害+25%，免疫麻痹）`);
  return true;
}

export function weiyueOnEntry(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || !isWeiyue1723(self)) return false;
  weiyueApplyDefOverride(self);
  const ts = ensureTraitState(self);
  ts.weiyueEntryRound = getRound(ctx);
  ts.weiyueFirstTurnReacted = 0;
  ts.weiyuePendingBothRound = -1;
  return true;
}

export function weiyueTurnStart(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isWeiyue1723(self)) return false;
  weiyueApplyDefOverride(self);
  const ts = ensureTraitState(self);
  const round = getRound(ctx);
  if (ts.weiyueEntryRound == null) {
    const tof = self.turnsOnField ?? 0;
    ts.weiyueEntryRound = tof > 1 ? Math.max(0, round - tof + 1) : round;
    ts.weiyueFirstTurnReacted = tof > 1 ? ts.weiyueEntryRound : 0;
  }
  if (ts.weiyuePendingBothRound === round) {
    ts.weiyuePendingBothRound = -1;
    weiyueOpenYongjun(self, ctx);
    weiyueOpenJueyuan(self, ctx);
  }
  return true;
}

/** Called right before opponent executes a skill (before hit check / initial damage). */
export function weiyueOnFoeBeforeSkill(self, move, state, ctx) {
  if ((state?.boss ?? 0) !== 0 || !self || self.hp <= 0 || !isWeiyue1723(self) || !move) return false;
  const ts = ensureTraitState(self);
  const round = state?.round ?? 0;
  const isFirstTurn = (self.turnsOnField ?? 1) <= 1 || ts.weiyueEntryRound === round;
  if (!isFirstTurn) return false;
  ts.weiyueFirstTurnReacted = round;
  const cat = Number(move.Category);
  if (cat === 1 || cat === 2) {
    return weiyueOpenYongjun(self, ctx);
  }
  if (cat === 4) {
    return weiyueOpenJueyuan(self, ctx);
  }
  return false;
}

export function weiyueTurnEnd(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0 || !isWeiyue1723(self)) return false;
  const ts = ensureTraitState(self);
  const round = getRound(ctx);
  const isFirstTurn = (self.turnsOnField ?? 1) <= 1 || ts.weiyueEntryRound === round;
  if (isFirstTurn && ts.weiyueFirstTurnReacted !== round) {
    ts.weiyuePendingBothRound = round + 1;
  }
  return true;
}

export function weiyueModifyOutgoing(ctx) {
  if (!isPvpBattle(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || !isWeiyue1723(self)) return false;
  if (weiyueHasYongjun(self)) {
    applyOutgoingAmp(ctx, 50);
    return true;
  }
  return false;
}

export function weiyueOnDefeated(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  const state = ctx.state;
  if (!self || !state || !isWeiyue1723(self)) return false;
  const side = fighterSide(state, self);
  if (side < 0) return false;
  const hasY = weiyueHasYongjun(self);
  const hasJ = weiyueHasJueyuan(self);
  if (!hasY && !hasJ) return false;
  const round = state.round ?? 0;
  const mySide = ensureSideStateObj(state, side);
  const foeSide = ensureSideStateObj(state, 1 - side);
  if (hasY && mySide) {
    mySide.weiyueAtkAmpUntil = Math.max(mySide.weiyueAtkAmpUntil ?? 0, round + 2);
    emitBattleLog(ctx, `${self.name} 解放「拥君之盾」，2 回合内己方精灵造成的攻击伤害提升 100%`);
  }
  if (hasJ && mySide) {
    mySide.weiyuePinkAmpUntil = Math.max(mySide.weiyuePinkAmpUntil ?? 0, round + 2);
    emitBattleLog(ctx, `${self.name} 解放「绝缘之罩」，2 回合内己方精灵造成的固定伤害、百分比伤害提升 50%`);
  }
  if (hasY && hasJ && foeSide) {
    foeSide.weiyueHealZeroUntil = Math.max(foeSide.weiyueHealZeroUntil ?? 0, round + 2);
    emitBattleLog(ctx, `${self.name} 双盾罩同时解放，2 回合内对方所有精灵体力恢复效果减少 100%`);
  }
  delete self.traitState['weiyue:yongjun'];
  delete self.traitState['weiyue:jueyuan'];
  return true;
}

export function weiyueClearOnLeave(f) {
  if (!f) return;
  if (f._weiyueOrigDef != null && f.stats) f.stats.def = f._weiyueOrigDef;
  if (f._weiyueOrigSpDef != null && f.stats) f.stats.spDef = f._weiyueOrigSpDef;
  if (f.traitState) {
    delete f.traitState['weiyue:yongjun'];
    delete f.traitState['weiyue:jueyuan'];
    delete f.traitState.weiyueEntryRound;
    delete f.traitState.weiyueFirstTurnReacted;
    delete f.traitState.weiyuePendingBothRound;
  }
}

export function weiyueBlocksStatus(fighter, statusId) {
  if (!fighter || !isWeiyue1723(fighter)) return false;
  if (statusId === 28 && weiyueHasYongjun(fighter)) return true; // 臣服
  if (statusId === 5 && weiyueHasJueyuan(fighter)) return true;  // 麻痹
  return false;
}

/** Heal multiplier applied to `target` from opponent's 卫岳 on-field (-50%) and dual-release (-100%). */
export function weiyueHealFactor(target, state) {
  if (!target || !state || (state.boss ?? 0) !== 0) return 1;
  const side = fighterSide(state, target);
  if (side < 0) return 1;
  const round = state.round ?? 0;
  if ((state.sideState?.[side]?.weiyueHealZeroUntil ?? 0) >= round && round > 0) return 0;
  const foe = state.fighters?.[1 - side];
  if (foe && foe.hp > 0 && isWeiyue1723(foe)) return 0.5;
  return 1;
}

/** Extra additive outgoing attack damage % from team's 拥君之盾 death-release (+100%). */
export function weiyueTeamAtkAmpPct(state, side) {
  if (!state || side < 0 || (state.boss ?? 0) !== 0) return 0;
  const round = state.round ?? 0;
  return (state.sideState?.[side]?.weiyueAtkAmpUntil ?? 0) >= round && round > 0 ? 100 : 0;
}

/** Multiplicative pink (fixed/percent) damage multiplier from 绝缘之罩 (+25%) and death-release (+50%). */
export function weiyuePinkDamageMul(source, state) {
  if (!source || (state?.boss ?? 0) !== 0) return 1;
  let mul = 1;
  if (isWeiyue1723(source) && weiyueHasJueyuan(source)) mul *= 1.25;
  const side = fighterSide(state, source);
  const round = state?.round ?? 0;
  if (side >= 0 && (state.sideState?.[side]?.weiyuePinkAmpUntil ?? 0) >= round && round > 0) {
    mul *= 1.5;
  }
  return mul;
}

/** Effect 1975: when foe's attack hits holder (evade bypassed by must-hit), inflict random status before damage! */
export function tryHandle1975OnAttackHit(holder, attacker, ctx) {
  if (!holder || holder.hp <= 0 || !attacker || attacker.hp <= 0 || !holder.effects?.length) return false;
  let fired = false;
  for (const fx of [...holder.effects]) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'evadeOrCounterStatus') continue;
    const pool = (fx.spec.statusIds || []).filter(Boolean);
    if (!pool.length) continue;
    const rand = typeof ctx?.random === 'function' ? ctx.random() : Math.random();
    const pick = pool[Math.floor(rand * pool.length)];
    const statusCtx = { ...ctx, self: holder, target: attacker };
    const ok = putStatus(statusCtx, 'foe', pick, null);
    if (ok) {
      ctx.log?.(`${holder.name}「流水无情」受击反制，令 ${attacker.name} 陷入异常状态`);
      fired = true;
    }
  }
  return fired;
}

// ==================== Plugin Definition ====================

export const weiyue4510 = defineSpirit({
  id: WEIYUE_ID,
  slug: 'weiyue',
  name: '卫岳',
  soulId: 'effectIcon:1723',
  coreMoveIds: [28316, 28317, 36613, 36614, 28318],
  soulTextIncludes: ['拥君之盾', '绝缘之罩', '防御、特防值等于攻击、特攻值中较低的一项'],
  families: ['meta-weiyue-4510'],
  assumptions: [WEIYUE_1723_ASSUMPTION],

  state: {
    onLeave(f) {
      weiyueClearOnLeave(f);
    },
  },

  rules: {
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 130,
      fn: ({ fighter, id, battle }) => (battle?.boss ?? 0) === 0 && weiyueBlocksStatus(fighter, id),
    },
    [RULE_CHANNELS.HEAL_MULTIPLIER]: {
      priority: 10,
      fn: ({ fighter, state }) => weiyueHealFactor(fighter, state),
    },
    [RULE_CHANNELS.PINK_OUTGOING_SCALE]: {
      priority: 10,
      fn: ({ source, state }) => weiyuePinkDamageMul(source, state),
    },
    [RULE_CHANNELS.DEFENSE_STAT_OVERRIDE]: {
      priority: 30,
      fn: ({ fighter, foe, state, attackStat }) => {
        if (!fighter || (state?.boss ?? 0) !== 0 || !isWeiyue1723(fighter) || typeof attackStat !== 'function') {
          return undefined;
        }
        const atk = attackStat(fighter, 'atk', foe, false, state);
        const spAtk = attackStat(fighter, 'spAtk', foe, false, state);
        return Math.min(atk, spAtk);
      },
    },
    [RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE]: {
      priority: 30,
      fn: ({ attacker, self, state, strike, applyOutgoingAmp: applyAmp }) => {
        const actor = attacker ?? self;
        const side = fighterSide(state, actor);
        const pct = weiyueTeamAtkAmpPct(state, side);
        if (pct > 0 && strike && typeof applyAmp === 'function') {
          applyAmp(strike, pct);
          return true;
        }
        return false;
      },
    },
    [RULE_CHANNELS.ON_BEFORE_HIT_CHECK]: {
      priority: 10,
      fn: ({ target, move, state, preDefCtx }) => weiyueOnFoeBeforeSkill(target, move, state, preDefCtx),
    },
    [RULE_CHANNELS.ON_ATTACK_HIT_PRE_DAMAGE]: {
      priority: 10,
      fn: ({ target, self, onHitDefCtx }) => tryHandle1975OnAttackHit(target, self, onHitDefCtx),
    },
  },

  timings: {
    onBattleStart(ctx) {
      return weiyueOnEntry(ctx);
    },
    onEntry(ctx) {
      return weiyueOnEntry(ctx);
    },
    turnStart(ctx) {
      return weiyueTurnStart(ctx);
    },
    modifyOutgoing(ctx) {
      return weiyueModifyOutgoing(ctx);
    },
    turnEnd(ctx) {
      return weiyueTurnEnd(ctx);
    },
    onDefeated(ctx) {
      return weiyueOnDefeated(ctx);
    },
  },

  sideEffects: {
    // 1935: 免疫并反弹下{0}次自身受到的异常状态 (28316: [1])
    1935: {
      shape: 'n',
      label: '免疫并反弹下N次异常',
      after(c, a, h) {
        if (!c.self) return false;
        grantTurnSafe(h, c.self, 1935, null, {
          countBased: true,
          hits: a[0],
          spec: { op: 'reflectStatusCharges', left: a[0] },
        });
        c.log?.(`${c.self.name} 获得免疫并反弹下 ${a[0]} 次异常状态`);
        return true;
      },
    },

    // 1973: 若自身未持有拥君之盾则开启拥君之盾，若自身未持有绝缘之罩则开启绝缘之罩 (28316)
    1973: {
      shape: '',
      label: '开启未持有的拥君之盾/绝缘之罩',
      after(c) {
        if (!c.self || c.self.hp <= 0) return false;
        const r1 = weiyueOpenYongjun(c.self, c);
        const r2 = weiyueOpenJueyuan(c.self, c);
        return r1 || r2;
      },
    },

    // 1975: {0}回合内每回合{1}%闪避对手攻击，若被对手攻击技能命中则随机附加{2}或{3}中的1种异常状态 (28317: [4,100,31,0])
    1975: {
      shape: 'tcDD',
      label: '闪避并被命中反制随机异常',
      after(c, a, h) {
        if (!c.self) return false;
        const [turns, dodgePct, s1, s2] = a;
        grantTurnSafe(h, c.self, 1975, turns, {
          spec: {
            op: 'evadeOrCounterStatus',
            dodgePct,
            statusIds: [eng(s1), eng(s2)].filter(Boolean),
          },
        });
        c.log?.(`${c.self.name} ${turns} 回合内 ${dodgePct}% 闪避对手攻击，被命中则随机反制异常`);
        return true;
      },
    },

    // 1976: 自身持有拥君之盾时先制+1且造成的攻击伤害翻倍 (36613)
    1976: {
      shape: '',
      label: '持有拥君之盾先制+1且伤害翻倍',
      priority(c) {
        if (!weiyueHasYongjun(c.self)) return false;
        c.priority = (c.priority ?? 0) + 1;
        c.priorityAdd = (c.priorityAdd ?? 0) + 1;
        return true;
      },
      outgoing(c) {
        if (!weiyueHasYongjun(c.self)) return false;
        return applyOutgoingAmp(c, 100, { extra: true });
      },
    },

    // 1977: 自身持有绝缘之罩时先制+1且附加自身最大体力1/{0}的百分比伤害 (36614: [3])
    1977: {
      shape: 'f',
      label: '持有绝缘之罩先制+1且附百分比伤害',
      priority(c) {
        if (!weiyueHasJueyuan(c.self)) return false;
        c.priority = (c.priority ?? 0) + 1;
        c.priorityAdd = (c.priorityAdd ?? 0) + 1;
        return true;
      },
      after(c, a) {
        if (!weiyueHasJueyuan(c.self)) return false;
        if (c.hit === false || !c.target || c.target.hp <= 0) return false;
        const amt = Math.floor(effectiveMaxHpOf(c.self) / Math.max(1, a[0]));
        if (!(amt > 0)) return false;
        const dealt = applyChanneledDamage(c, c.target, amt, 'percent');
        c.log?.(`${c.self.name} 持有绝缘之罩，附加 ${dealt} 点百分比伤害`);
        return dealt > 0;
      },
    },

    // 1979: 消耗自身全部体力，断回合成功下只出战回满血，消强成功下只出战回满PP (28318)
    1979: {
      shape: '',
      label: '自爆并断回合/消强赋予下只满血满PP',
      after(c) {
        if (!c.self || !c.state) return false;
        const mySide = c.side ?? fighterSide(c.state, c.self);
        const ss = mySide >= 0 ? ensureSideStateObj(c.state, mySide) : null;
        if (c.target && c.target.hp > 0) {
          const rr = c.clearRound?.(c.target);
          if (rr && !rr.blocked && rr.cleared > 0 && ss) {
            ss.nextFullHeal = true;
            c.log?.(`${c.self.name} 消除对手回合类效果，己方下只精灵出战时恢复全部体力`);
          }
          if (clearFoeStatUps(c, c.target).changed) {
            if (ss) ss.nextFullPp = true;
            c.log?.(`${c.self.name} 消除对手能力提升状态，己方下只精灵出战时恢复所有技能 PP`);
          }
        }
        if (c.self.hp > 0) {
          c.self.hp = 0;
          c.log?.(`${c.self.name} 消耗自身全部体力阵亡`);
        }
        return true;
      },
    },
  },
});

registerSpiritPlugin(weiyue4510, { replace: true });
export default weiyue4510;
