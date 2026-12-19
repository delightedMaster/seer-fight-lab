/**
 * Upgraded Seer Peak 6v6 Game-Theoretic Teacher Bot.
 *
 * Key upgrades over the baseline 1-ply greedy-assumed `heuristic` bot:
 *   1. Seer-specific 6v6 state evaluation (`evaluatePeakStateA`):
 *      - Weighs alive count much heavier than chip HP (Seer has abundant healing/recovery).
 *      - Explicitly values status immunity, status reflection, attack/damage immunity,
 *        shields/barriers, turn-heal, stat stages, speed control, and exclusive soul layers.
 *      - Evaluates resistance matchup against the opponent's actual control statuses.
 *   2. Multi-threat opponent modeling instead of assuming foe only plays raw damage (`greedy`).
 *   3. Resistance- & revenge-kill-aware switching (both forced replacement and proactive pivots).
 *   4. Simultaneous-move payoff matrix solved via Regret Matching (`solveMatrix`) with
 *      selective 2-ply lookahead so turn-1 setup (免控/弹控/强化/切宠) sees its turn-2 payoff.
 */
import {
  stepBattle,
  isTeamBattle,
  actingSpeed,
  parseEffects,
  getMoveById,
  experimentalPlan,
  support,
} from '../simulator/engine.mjs';
import {
  isControlled,
  hasStatusImmunity,
  hasControlImmunity,
  STATUS_INFLICT,
  STATUS_DEFS,
} from '../simulator/statuses.mjs';
import {
  CHARACTERISTICS,
  effectiveCharacteristicChance,
  isDs001ComputeLimited,
  applyHeroPreceptChance,
} from '../simulator/equipment/characteristics.mjs';
import {solveMatrix} from '../simulator/strategy.mjs';
import {mirrorCount} from '../simulator/spirits/3432-keerhuode.mjs';
import {shentuLayers} from '../simulator/spirits/3311-shengguang-lingshen.mjs';
import {nimingLayers, huangguLayers} from '../simulator/spirits/3524-qiaolienide.mjs';
import {heroGloryLayers, wuzhuTurns, weiqieTurns} from '../simulator/spirits/4800-wujishengwu.mjs';
import {devilCurseLayers} from '../simulator/effects/meta-batch4b.mjs';
import {starDialTicks, isStarDialReturning} from '../simulator/spirits/4677-starsoul.mjs';
import {hasGammaCritGuard} from '../simulator/spirits/3896-gamma.mjs';
import {
  getLegalActionMask,
  actionIndexToEngine,
  previewAttackDamage,
  previewMatchup,
} from './encoder.mjs';

const CONTROL_MOVE_EFFECTS = new Set([
  10, 15, 16, 22, 94, 163, 176, 470, 603, 936, 1040, 1106, 1231, 1322,
  1337, 1365, 1756, 1837, 2001, 2337, 2533, 2579, 2615, 2616,
]);
const IMMUNE_OR_REFLECT_EFFECTS = new Set([48, 191, 928, 1440, 1700, 478, 695, 781, 872, 980, 985, 1019, 2369, 2433]);
const CLEAR_STAGE_EFFECTS = new Set([33, 143, 485, 548, 805, 859, 872, 905, 970, 985, 995, 1061, 1232, 1361, 1471, 1974, 2612]);
const BUFF_EFFECTS = new Set([4, 433, 523, 585, 626, 749, 806, 843, 885, 946, 959, 1001, 1283, 2621]);
const HEAL_EFFECTS = new Set([1, 43, 450, 505, 532, 837, 894, 971, 1065, 1239, 1290, 2171, 2327, 2333, 2590, 2613]);

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

function hasActiveOp(fighter, op) {
  for (const e of fighter.effects || []) {
    if (!e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === op) return true;
  }
  return false;
}

/** Collect control status IDs that `fighter` can inflict via its current moves with PP > 0. */
function collectControlStatuses(fighter, moveById) {
  const out = [];
  for (const slot of fighter.moves || []) {
    if (slot.pp <= 0) continue;
    const mv = moveById.get(slot.id) ?? getMoveById(null, slot.id);
    if (!mv) continue;
    for (const eff of parseEffects(mv)) {
      const inf = STATUS_INFLICT[eff.id];
      if (inf && inf.target === 'opponent' && STATUS_DEFS[inf.statusId]?.control) {
        if (!out.includes(inf.statusId)) out.push(inf.statusId);
      }
    }
  }
  return out;
}

function hasUsableMoveOfCategory(fighter, moveById, categories) {
  for (const slot of fighter?.moves || []) {
    if (slot.pp <= 0) continue;
    const mv = moveById.get(slot.id) ?? getMoveById(null, slot.id);
    if (mv && categories.includes(Number(mv.Category))) return true;
  }
  return false;
}

/**
 * Standing next-turn trigger chance (0..100) for probabilistic characteristics at a leaf state.
 * Accounts for DS-001 (4797) compute reserve (>= 50 -> next-turn 算力乱流 100%), 算力限制, and 英雄之诫.
 */
function standingCharacteristicChance(fighter, state, side) {
  const ch = fighter?.characteristic ? CHARACTERISTICS[fighter.characteristic] : null;
  if (!ch?.probabilistic) return 0;
  if (isDs001ComputeLimited(fighter, state, side)) return 0;
  const dsNextTurb = fighter.monsterId === 4797 && (fighter.traitState?.['ds:compute']?.n ?? 0) >= 50;
  const base = dsNextTurb ? 100 : (ch.instakillPct ?? ch.chancePct ?? 0);
  return applyHeroPreceptChance(fighter, base);
}

/** Whether `target` blocks active-toxic (颤栗/静电) control statuses (matches simulator/statuses.mjs). */
function isBlockedFromActiveToxic(target, attacker) {
  if (!target || target.hp <= 0) return true;
  if (attacker?._shenhunIgnoreStatus === true) return false;
  if (hasStatusImmunity(target) && (target.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.id === 48)) {
    return true;
  }
  if (hasControlImmunity(target)) return true;
  return false;
}

function activeEndureKeepHp(fighter) {
  let keep = 0;
  for (const e of fighter?.effects || []) {
    if (!e.delay && (e.turns == null || e.turns > 0) && (e.hits == null || e.hits > 0)
        && e.spec?.op === 'incoming' && e.spec.endure != null && e.spec.endure !== false) {
      const k = e.spec.endure === true ? 1 : Number(e.spec.endure);
      if (k > keep) keep = k;
    }
  }
  return keep;
}

function teamBagZhakesi(state, side) {
  const list = isTeamBattle(state) ? (state.teams?.[side] || []) : (state.fighters?.[side] ? [state.fighters[side]] : []);
  return list.filter(f => f && f.monsterId === 4762 && !f.vanished
    && (f.traits || []).some(t => t.op === 'zhakesiOutgoing'));
}

/** Check whether `fighter` carries any control-inflicting move (including meta custom effects & active-toxic traits). */
function hasControlThreat(fighter, moveById, state = null, side = null) {
  if (!fighter) return false;
  if ((fighter.characteristic === 'zhanli' || fighter.characteristic === 'jingdian')
      && hasUsableMoveOfCategory(fighter, moveById, [1])
      && standingCharacteristicChance(fighter, state, side) > 0) {
    return true;
  }
  for (const slot of fighter.moves || []) {
    if (slot.pp <= 0) continue;
    const mv = moveById.get(slot.id) ?? getMoveById(null, slot.id);
    if (!mv?.SideEffect) continue;
    for (const id of mv.SideEffect) {
      if (CONTROL_MOVE_EFFECTS.has(id)) return true;
      const inf = STATUS_INFLICT[id];
      if (inf && inf.target === 'opponent' && STATUS_DEFS[inf.statusId]?.control) return true;
    }
  }
  return false;
}

/** Resistance percentage (0..0.55) of `defender` against `attacker`'s control moves. */
function resistanceScoreAgainst(defender, attacker, moveById) {
  const res = defender.resistance;
  if (!res) return 0;
  const ctrlIds = collectControlStatuses(attacker, moveById);
  if (!ctrlIds.length) return 0;
  let best = 0;
  for (const sid of ctrlIds) {
    let pct = (res.otherPct ?? 5) / 100;
    if (res.primary === sid) pct = (res.primaryPct ?? 55) / 100;
    else if (res.secondary === sid) pct = (res.secondaryPct ?? 18) / 100;
    if (pct > best) best = pct;
  }
  return best;
}

function activeTacticalScore(self, foe, state, data, moveById, selfSide = null) {
  if (!self || self.hp <= 0) return -0.35;
  let s = 0;
  const hpRatio = clamp(self.hp / Math.max(1, self.maxHp), 0, 1);
  const foeSide = selfSide != null ? 1 - selfSide : null;

  // Active HP matters, with mild concavity (surviving at 35% in Seer can still heal back).
  s += 0.16 * Math.sqrt(hpRatio);

  // Shields (red buffer) & barriers (pink buffer) are huge in Peak 6v6.
  const shieldFrac = clamp((self.shield ?? 0) / Math.max(1, self.maxHp), 0, 1.2);
  const barrierFrac = clamp((self.barrier ?? 0) / Math.max(1, self.maxHp), 0, 1.2);
  s += 0.11 * shieldFrac + 0.065 * barrierFrac;

  // Stat stages: offense + bulk + speed (speed is decisive for control & OHKO).
  const st = self.stages || {};
  const offStage = Math.max(st.atk ?? 0, st.spAtk ?? 0);
  const defStage = (st.def ?? 0) + (st.spDef ?? 0);
  const spdStage = st.spd ?? 0;
  s += 0.026 * clamp(offStage, -4, 6);
  s += 0.012 * clamp(defStage, -6, 8);
  s += 0.022 * clamp(spdStage, -4, 6);

  // Control status & status protection (weight protection higher when foe actually has control).
  const foeCtrl = hasControlThreat(foe, moveById, state, foeSide);
  const BENEFICIAL_STATUS = new Set([26, 29, 31, 33]); // 超频, 星赐, 砥砺, 星哲
  const NEUTRAL_STATUS = new Set([39]); // 抵抗异常
  if (isControlled(self)) {
    s -= 0.14;
  } else if (self.statuses?.length) {
    const harmful = self.statuses.filter(st => !BENEFICIAL_STATUS.has(st.id) && !NEUTRAL_STATUS.has(st.id)).length;
    const beneficial = self.statuses.filter(st => BENEFICIAL_STATUS.has(st.id)).length;
    if (harmful > 0) s -= Math.min(0.055, harmful * 0.022);
    if (beneficial > 0) s += Math.min(0.05, beneficial * 0.022);
  }

  const fx = self.effects || [];
  const hasImm = hasStatusImmunity(self);
  const hasReflect = fx.some(e => e.reflectStatus && !e.delay && (e.turns == null || e.turns > 0));
  const hasBlockStat = hasActiveOp(self, 'blockStatus');
  if (hasImm) s += foeCtrl ? 0.065 : 0.032;
  if (hasReflect) s += foeCtrl ? 0.055 : 0.025;
  if (hasBlockStat) s += foeCtrl ? 0.045 : 0.020;

  // Attack / damage immunity, evade, damage reflect, turn heal, guaranteed crit, force first.
  const hasHitImm =
    (self.attackImmuneHits ?? 0) > 0 ||
    (self.attackImmuneTurns ?? 0) > 0 ||
    (self.attackDamageImmuneHits ?? 0) > 0 ||
    (self.attackDamageImmuneTurns ?? 0) > 0 ||
    fx.some(e => (e.id === 46 && e.hits > 0) || (e.id === 128 && e.turns > 0));
  if (hasHitImm) s += 0.065;
  if (hasActiveOp(self, 'evade')) s += 0.05;
  if (hasActiveOp(self, 'blockAttack')) s += 0.075;
  if (hasActiveOp(self, 'damageReflect')) s += 0.04;
  if (fx.some(e => (e.id === 532 || e.spec?.op === 'turnHeal' || e.spec?.op === 'skillHeal') && e.turns > 0)) s += 0.045;
  if ((self.mustCritHits ?? 0) > 0 || (self.mustCritTurns ?? 0) > 0) s += 0.03;
  if (hasActiveOp(self, 'forceFirst')) s += 0.035;

  // Exclusive Peak soul/mechanism stacks.
  if ((self.gloryLayers ?? 0) > 0) s += Math.min(6, self.gloryLayers) * 0.025;
  s += mirrorCount(self) * 0.015;
  s += shentuLayers(self) * 0.012;
  s += nimingLayers(self) * 0.014;
  s += huangguLayers(self) * 0.014;
  if (hasGammaCritGuard(self)) s += 0.025;
  // 天启星魂星盘闭环、无极圣武武诛/威怯、混沌地王封邪/留魂之蛊、咤克斯魔王咒怨
  const dialTicks = starDialTicks(self);
  if (dialTicks > 0) s += dialTicks * 0.014;
  if (isStarDialReturning(self)) s += 0.10;
  if ((self.traitState?.['star:dialGuard']?.l ?? 0) > 0) s += 0.095;
  if ((self.traitState?.['star:nextStarQiRound']?.b ?? -1) >= (state?.round ?? 0)) s += 0.022;
  s += heroGloryLayers(self) * 0.014;
  if (wuzhuTurns(self) > 0) s -= 0.035;
  if (weiqieTurns(self) > 0) s -= 0.055;
  const fengxie = self.traitState?.['counter:fengxie']?.n ?? 0;
  if (fengxie > 0) s += Math.min(6, fengxie) * 0.016;
  const gu = self.traitState?.['counter:liuhunGu']?.n ?? 0;
  if (gu > 0) s -= Math.min(4, gu) * 0.016;
  const curse = devilCurseLayers(self);
  if (curse > 0) s += Math.min(6, curse) * 0.018;

  // 极渊DS-001 (4797) 算力储备 / 算力乱流 & 概率特性 (瞬杀/回神/颤栗/静电) 持续威胁估值
  const dsCompute = self.monsterId === 4797 ? (self.traitState?.['ds:compute']?.n ?? 0) : 0;
  if (dsCompute > 0) {
    s += 0.015 * Math.min(2, dsCompute / 50);
  }
  const standChPct = standingCharacteristicChance(self, state, selfSide);
  if (standChPct > 0) {
    const chId = self.characteristic;
    if (chId === 'zhanli' || chId === 'jingdian') {
      if (hasUsableMoveOfCategory(self, moveById, [1]) && (!foe || foe.hp <= 0 || !isBlockedFromActiveToxic(foe, self))) {
        s += standChPct >= 100 ? 0.068 : 0.016 * (standChPct / 8);
      }
    } else if (chId === 'shunsha') {
      const blockedByXuanwu = foe?.traitState?.['xuanwu:immuneKill']?.b === (state?.round ?? -1);
      const hasBagZks = foeSide != null && teamBagZhakesi(state, foeSide).length > 0;
      if (hasUsableMoveOfCategory(self, moveById, [1, 2]) && !blockedByXuanwu && !hasBagZks) {
        s += standChPct >= 100 ? 0.11 : 0.012 * (standChPct / 3);
      }
    } else if (chId === 'huishen') {
      s += standChPct >= 100 ? 0.045 : (hpRatio <= 0.45 ? 0.016 : 0.010) * (standChPct / 8);
    }
  }

  // Resistance matchup vs foe's control when not currently immune.
  if (foeCtrl && !hasImm) {
    s += 0.05 * resistanceScoreAgainst(self, foe, moveById);
  }

  // Immediate offensive / defensive pressure & speed advantage.
  if (foe && foe.hp > 0) {
    const mu = previewMatchup(self, foe, data, moveById);
    const selfSpd = actingSpeed(self, foe, state);
    const foeSpd = actingSpeed(foe, self, state);
    const faster = selfSpd > foeSpd;
    const dmgRatio = clamp(mu.bestCandDmg / Math.max(1, foe.hp), 0, 1.3);
    s += 0.055 * dmgRatio;
    if (mu.bestCandDmg >= foe.hp && faster && !isControlled(self)) s += 0.065;
    if (mu.worstDefFactor >= 2 && mu.bestOffFactor <= 1) s -= 0.035;
    if (faster) s += 0.015;
  }

  return s;
}

/**
 * Seer-Peak 6v6 state value function from Side A's perspective in [0, 1].
 */
export function evaluatePeakStateA(state, data, moveById) {
  if (state.result === 'A') return 1;
  if (state.result === 'B') return 0;
  if (state.result === 'draw') return 0.5;

  const hasTeams = isTeamBattle(state);
  const teamA = hasTeams ? state.teams[0] : [state.fighters[0]];
  const teamB = hasTeams ? state.teams[1] : [state.fighters[1]];
  const k = Math.max(1, teamA.length);

  let aliveA = 0, aliveB = 0;
  let hpQualA = 0, hpQualB = 0;
  let totalPpA = 0, totalPpB = 0;
  for (const f of teamA) {
    if (f.hp > 0) {
      aliveA++;
      // Concave HP quality: a 35% HP bench monster still has ~59% utility in Seer because of healing/pivoting.
      hpQualA += Math.sqrt(clamp(f.hp / Math.max(1, f.maxHp), 0, 1));
      for (const m of f.moves || []) totalPpA += Math.min(5, m.pp);
    }
  }
  for (const f of teamB) {
    if (f.hp > 0) {
      aliveB++;
      hpQualB += Math.sqrt(clamp(f.hp / Math.max(1, f.maxHp), 0, 1));
      for (const m of f.moves || []) totalPpB += Math.min(5, m.pp);
    }
  }

  const aliveDiff = (aliveA - aliveB) / k;
  const hpDiff = (hpQualA - hpQualB) / k;
  const ppDiff = clamp((totalPpA - totalPpB) / (k * 20), -1, 1);

  const actA = activeTacticalScore(state.fighters[0], state.fighters[1], state, data, moveById, 0);
  const actB = activeTacticalScore(state.fighters[1], state.fighters[0], state, data, moveById, 1);
  const activeDiff = actA - actB;

  // Alive advantage dominates in 6v6; active tactical advantage scales smoothly.
  const raw = 0.5
    + (hasTeams ? 0.36 * aliveDiff + 0.16 * hpDiff + 0.34 * Math.tanh(activeDiff * 1.8) + 0.02 * ppDiff
                : 0.44 * Math.tanh((hpDiff * 0.8 + activeDiff * 1.9)));
  return clamp(raw, 0.01, 0.99);
}

/**
 * Deterministic analytical expected-value adjustment on top of a `meanRoll: true` transition.
 *
 * `engine.mjs` under `meanRoll: true` already triggers probabilistic characteristics whose effective
 * chance is >= 100% (e.g. DS-001 算力乱流 + 颤栗/静电 or 算力共振 + 瞬杀/回神, or 英雄之诫 >50% -> 100%),
 * while skipping <100% random rolls (瞬杀 3%, 颤栗/静电 8%, 回神 8%).
 * This function adds the exact first-order counterfactual EV `p * (V_triggered - V_base)` for any
 * skipped <100% probabilistic characteristic without extra rollouts or RNG jitter.
 */
export function evaluateTransitionValueA(prevState, pair, nextState, data, moveById, options = {}) {
  const baseValA = evaluatePeakStateA(nextState, data, moveById);
  if (options.probTraitEv === false || options.meanRoll === false) return baseValA;

  const f0 = nextState.fighters?.[0];
  const f1 = nextState.fighters?.[1];
  const hasProb = Boolean(
    (f0?.characteristic && CHARACTERISTICS[f0.characteristic]?.probabilistic) ||
    (f1?.characteristic && CHARACTERISTICS[f1.characteristic]?.probabilistic),
  );
  if (!hasProb) return baseValA;

  const round = nextState.round;
  const hasTeams = isTeamBattle(nextState);
  let delta = 0;

  for (let s = 0; s < 2; s++) {
    const opp = 1 - s;
    const actor = nextState.fighters[s];
    const target = nextState.fighters[opp];
    if (!actor || !target) continue;

    // 1. Defender-side 回神 (huishen): triggers when attack damage leaves 0 < hp <= maxHp / 8.
    if (!nextState.result && actor.characteristic === 'huishen' && actor.hp > 0
        && actor.hp * 8 <= actor.maxHp
        && actor.lastAttackTakenRound === round && (actor.lastAttackTaken ?? 0) > 0) {
      const hsPct = effectiveCharacteristicChance(actor, nextState, s);
      if (hsPct > 0 && hsPct < 100) {
        const origHp = actor.hp;
        let vHeal = baseValA;
        try {
          actor.hp = actor.maxHp;
          vHeal = evaluatePeakStateA(nextState, data, moveById);
        } finally {
          actor.hp = origHp;
        }
        delta += (hsPct / 100) * (vHeal - baseValA);
      }
    }

    // 2. Attacker-side 瞬杀 (shunsha) & 颤栗/静电 (zhanli/jingdian) on connecting attacks.
    const chId = actor.characteristic;
    if (chId !== 'shunsha' && chId !== 'zhanli' && chId !== 'jingdian') continue;
    const act = pair?.[s];
    if (typeof act !== 'number') continue;
    const mv = moveById.get(act) ?? getMoveById(data, act);
    if (!mv) continue;
    const cat = Number(mv.Category);
    if (cat !== 1 && cat !== 2) continue;
    if ((chId === 'zhanli' || chId === 'jingdian') && cat !== 1) continue;
    if (target.hp <= 0) continue;

    const chPct = effectiveCharacteristicChance(actor, nextState, s);
    if (!(chPct > 0 && chPct < 100)) continue;
    if (nextState.sideState?.[s]?.lastRoundAtkImmuned === round) continue;

    const prevActor = prevState?.fighters?.[s];
    const oppAct = pair?.[opp];
    const prevDef = (oppAct && typeof oppAct === 'object' && oppAct.type === 'switch')
      ? target
      : prevState?.fighters?.[opp];
    if (prevActor && prevDef && previewAttackDamage(prevActor, prevDef, mv, data).factor <= 0) continue;

    const hitShield = prevDef && prevDef.monsterId === target.monsterId && (prevDef.shield ?? 0) > (target.shield ?? 0);
    const connected = (target.lastAttackTakenRound === round && (target.lastAttackTaken ?? 0) > 0)
      || (target.roundSkillDmg?.r === round && target.roundSkillDmg.n > 0)
      || (actor.roundAtkDealt?.r === round && actor.roundAtkDealt.n > 0)
      || hitShield;
    if (!connected) continue;

    const p = chPct / 100;

    if (chId === 'shunsha') {
      if ((nextState.boss ?? 0) === 0 && target.traitState?.['xuanwu:immuneKill']?.b === round) continue;
      const bagZks = (nextState.boss ?? 0) === 0 ? teamBagZhakesi(nextState, opp) : [];
      if (bagZks.length > 0) {
        // 咤克斯位于对方背包：瞬杀被拦截并转化为对手 咤克斯 +1 层魔王咒怨（对攻击方不利）
        const sign = s === 0 ? 1 : -1;
        delta += p * (-sign * 0.018 * bagZks.length);
        continue;
      }
      const keepHp = activeEndureKeepHp(target);
      const origHp = target.hp;
      const origResult = nextState.result;
      let vKill = baseValA;
      try {
        target.hp = keepHp > 0 ? Math.min(origHp, keepHp) : 0;
        if (target.hp <= 0) {
          if (!hasTeams) {
            nextState.result = s === 0 ? 'A' : 'B';
          } else {
            const oppAlive = (nextState.teams?.[opp] || []).some(m => m && m.hp > 0);
            if (!oppAlive) nextState.result = s === 0 ? 'A' : 'B';
          }
        }
        vKill = evaluatePeakStateA(nextState, data, moveById);
      } finally {
        target.hp = origHp;
        nextState.result = origResult;
      }
      delta += p * (vKill - baseValA);
    } else if (!nextState.result && actor.hp > 0 && !isControlled(target) && !isBlockedFromActiveToxic(target, actor)) {
      const ch = CHARACTERISTICS[chId];
      const statuses = Array.isArray(target.statuses) ? target.statuses : (target.statuses = []);
      const injected = {id: ch.statusId, turns: 2};
      let vCtrl = baseValA;
      try {
        statuses.push(injected);
        vCtrl = evaluatePeakStateA(nextState, data, moveById);
      } finally {
        const idx = statuses.lastIndexOf(injected);
        if (idx >= 0) statuses.splice(idx, 1);
      }
      // If attacker moved first and target dealt attack damage this turn, active-toxic control also interrupts target's hit.
      let interruptBonus = 0;
      if (prevActor && prevDef && actor.lastAttackTakenRound === round && (actor.lastAttackTaken ?? 0) > 0) {
        const oppMv = typeof oppAct === 'number' ? (moveById.get(oppAct) ?? getMoveById(data, oppAct)) : null;
        const myPrio = Number(mv.Priority ?? 0);
        const oppPrio = oppMv ? Number(oppMv.Priority ?? 0) : 0;
        const movedFirst = myPrio > oppPrio
          || (myPrio === oppPrio && actingSpeed(prevActor, prevDef, prevState) > actingSpeed(prevDef, prevActor, prevState));
        if (movedFirst) {
          const sign = s === 0 ? 1 : -1;
          interruptBonus = sign * 0.06 * clamp(actor.lastAttackTaken / Math.max(1, actor.maxHp), 0, 1);
        }
      }
      delta += p * (clamp(vCtrl + interruptBonus, 0.01, 0.99) - baseValA);
    }
  }

  if (delta === 0) return baseValA;
  return clamp(baseValA + delta, 0.01, 0.99);
}

/**
 * Audit every monster in `roster` for unimplemented move limitations so RL bridges/workers using
 * `skipLimitations: true` on the hot reset path never silently swallow real core-pool warnings.
 */
export function auditRosterMoveLimitations(roster, data) {
  const moveById = new Map((data?.moves || []).map(m => [m.ID, m]));
  const issues = [];
  for (const entry of roster || []) {
    for (const moveId of entry.moveIds || []) {
      const mv = moveById.get(moveId);
      if (!mv) {
        issues.push({
          monsterId: entry.id,
          monsterName: entry.name,
          moveId,
          moveName: null,
          warnings: [`技能 ${moveId} 不存在`],
          supportReason: 'missing-move',
        });
        continue;
      }
      const sup = support(mv, data);
      const plan = experimentalPlan(mv, data);
      if (!sup.ok || plan.warnings.length > 0) {
        issues.push({
          monsterId: entry.id,
          monsterName: entry.name,
          moveId,
          moveName: mv.Name,
          warnings: plan.warnings,
          supportReason: sup.ok ? null : sup.reason,
        });
      }
    }
  }
  return issues;
}

/** Score a switch-in candidate `cand` against active `foe`. */
export function scoreSwitchCandidate(cand, foe, state, data, moveById) {
  if (!cand || cand.hp <= 0) return -1e9;
  const mu = previewMatchup(cand, foe, data, moveById);
  const hpRatio = clamp(cand.hp / Math.max(1, cand.maxHp), 0, 1);
  const faster = actingSpeed(cand, foe, state) > actingSpeed(foe, cand, state);
  const resScore = hasControlThreat(foe, moveById) ? resistanceScoreAgainst(cand, foe, moveById) : 0;

  let score = 0;
  // Type & damage tradeoff
  score += 0.9 * Math.min(2.5, mu.bestOffFactor) - 0.85 * Math.min(2.5, mu.worstDefFactor);
  score += 0.85 * Math.sqrt(hpRatio);
  // Revenge-kill / pressure bonus
  if (mu.bestCandDmg >= foe.hp && mu.bestCandDmg > 0) {
    score += faster ? 2.1 : 1.1;
  } else {
    score += 0.65 * clamp(mu.bestCandDmg / Math.max(1, foe.hp), 0, 1);
  }
  // Survival penalty if opponent threatens OHKO on switch-in
  if (mu.worstFoeDmg >= cand.hp) {
    score -= faster && mu.bestCandDmg >= foe.hp ? 0.5 : 1.75;
  } else {
    score -= 0.45 * clamp(mu.worstFoeDmg / Math.max(1, cand.hp), 0, 1);
  }
  // Resistance against foe's control moves (up to +0.85)
  score += 1.5 * resScore;
  // Bonus if candidate carries immunity/clear moves against boosted/control foe
  const foeStages = Math.max(foe.stages?.atk ?? 0, foe.stages?.spAtk ?? 0, foe.stages?.spd ?? 0);
  if (foeStages >= 2) {
    const hasClear = (cand.moves || []).some(sl => sl.pp > 0 && (moveById.get(sl.id) ?? getMoveById(null, sl.id))?.SideEffect?.some(id => CLEAR_STAGE_EFFECTS.has(id)));
    if (hasClear) score += 0.45;
  }
  return score;
}

/** Pick top-N legal switch actions sorted by descending switch score. */
export function rankSwitchActions(state, side, legal, data, moveById, topK = 2) {
  const swLegal = legal.filter(i => i >= 7);
  if (!swLegal.length) return [];
  const foe = state.fighters[1 - side];
  const team = state.teams[side];
  const scored = swLegal.map(a => ({
    a,
    score: scoreSwitchCandidate(team[a - 7], foe, state, data, moveById),
  }));
  scored.sort((x, y) => y.score - x.score);
  return scored.slice(0, topK).map(x => x.a);
}

function selectSelfCandidates(state, side, legal, data, moveById) {
  const self = state.fighters[side];
  const out = [];
  // All usable moves (0..4)
  for (const a of legal) {
    if (a < 5) out.push(a);
  }
  // HP potion only when meaningfully injured
  if (legal.includes(5) && self.hp < self.maxHp * 0.80) {
    out.push(5);
  }
  // PP potion only when low on usable PP
  if (legal.includes(6)) {
    const usableMoves = (self.moves || []).filter(m => m.pp > 0).length;
    if (usableMoves <= 1) out.push(6);
  }
  // Top-2 switch-in candidates (best wall/resistance match + best counter)
  if (isTeamBattle(state)) {
    for (const sw of rankSwitchActions(state, side, legal, data, moveById, 2)) {
      out.push(sw);
    }
  }
  return out.length ? out : [legal[0]];
}

/**
 * Select the opponent's 4 most plausible/dangerous actions for simultaneous-move game modeling.
 */
function selectFoeThreatCandidates(state, foeSide, data, moveById, maxActions = 4) {
  const K = isTeamBattle(state) ? state.teams[foeSide].length : 1;
  const mask = getLegalActionMask(state, foeSide, K);
  const legal = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) legal.push(i);
  if (!legal.length) return [5];
  if (state.phase === 'switch') {
    const best = rankSwitchActions(state, foeSide, legal, data, moveById, 1);
    return best.length ? best : [legal[0]];
  }

  const foe = state.fighters[foeSide];
  const target = state.fighters[1 - foeSide];
  const regSlots = foe.moves.filter(m => !m.fifth);
  const fifthSlot = foe.moves.find(m => m.fifth);
  const chosen = [];
  const add = (a) => { if (a != null && legal.includes(a) && !chosen.includes(a)) chosen.push(a); };

  // 1. Highest raw-damage attack move
  let bestDmgAct = null, bestDmg = -1;
  // 2. Highest-priority attack move (finisher / stage clear)
  let bestPrioAct = null, bestPrioScore = -1;
  // 3. Best utility / control / buff / immunity / heal move
  let bestUtilAct = null, bestUtilScore = -1;

  const foeStandChPct = standingCharacteristicChance(foe, state, foeSide);
  const foeToxicCtrl = (foe.characteristic === 'zhanli' || foe.characteristic === 'jingdian')
    && foeStandChPct > 0 && !isBlockedFromActiveToxic(target, foe);
  const foeShunshaThreat = foe.characteristic === 'shunsha' && foeStandChPct > 0
    && !((state.boss ?? 0) === 0 && target.traitState?.['xuanwu:immuneKill']?.b === state.round);

  for (const a of legal) {
    if (a >= 5) continue;
    const slot = a < 4 ? regSlots[a] : fifthSlot;
    const mv = slot ? (moveById.get(slot.id) ?? getMoveById(data, slot.id)) : null;
    if (!mv) continue;
    const {dmg} = previewAttackDamage(foe, target, mv, data);
    if (dmg > bestDmg) { bestDmg = dmg; bestDmgAct = a; }

    const prio = Number(mv.Priority ?? 0);
    if (prio > 0 && [1, 2].includes(Number(mv.Category))) {
      const ps = prio * 100 + dmg * 0.5 + (foeToxicCtrl && Number(mv.Category) === 1 ? (foeStandChPct >= 100 ? 180 : 40) : 0);
      if (ps > bestPrioScore) { bestPrioScore = ps; bestPrioAct = a; }
    }

    const effs = mv.SideEffect || [];
    let u = 0;
    if (Number(mv.Category) === 4) u += 1.5;
    if (foeToxicCtrl && Number(mv.Category) === 1) u += foeStandChPct >= 100 ? 3.2 : 1.4;
    if (foeShunshaThreat && [1, 2].includes(Number(mv.Category))) u += foeStandChPct >= 100 ? 3.5 : 0.8;
    if (effs.some(id => CONTROL_MOVE_EFFECTS.has(id))) u += hasStatusImmunity(target) ? 0.4 : 3.0;
    if (effs.some(id => IMMUNE_OR_REFLECT_EFFECTS.has(id))) u += hasStatusImmunity(foe) ? 0.3 : 2.5;
    if (effs.some(id => BUFF_EFFECTS.has(id))) u += 2.0;
    if (effs.some(id => HEAL_EFFECTS.has(id)) && foe.hp < foe.maxHp * 0.72) u += 2.6;
    if (effs.some(id => CLEAR_STAGE_EFFECTS.has(id))) {
      const targetUp = Math.max(target.stages?.atk ?? 0, target.stages?.spAtk ?? 0, target.stages?.spd ?? 0);
      if (targetUp >= 2) u += 2.8;
    }
    if (u > bestUtilScore) { bestUtilScore = u; bestUtilAct = a; }
  }

  add(bestDmgAct);
  add(bestUtilAct);
  add(bestPrioAct);

  // 4. Consider HP potion if foe is hurt, or best switch if foe is threatened
  if (chosen.length < maxActions && isTeamBattle(state)) {
    const mu = previewMatchup(foe, target, data, moveById);
    if ((mu.worstDefFactor >= 2 || isControlled(foe) || foe.hp < foe.maxHp * 0.4) && legal.some(i => i >= 7)) {
      const sw = rankSwitchActions(state, foeSide, legal, data, moveById, 1);
      if (sw.length) add(sw[0]);
    }
  }
  if (chosen.length < maxActions && foe.hp < foe.maxHp * 0.55 && legal.includes(5)) {
    add(5);
  }
  // Fill remaining slot with any unused damaging/fifth move
  for (const a of [4, 0, 1, 2, 3]) {
    if (chosen.length >= maxActions) break;
    add(a);
  }
  return chosen.length ? chosen : [legal[0]];
}

/** Fast 1-ply value estimate of a non-terminal child state (used as the 2nd ply of selective lookahead). */
function fastSecondPlyValue(childState, side, data, moveById, options = {}) {
  const meanRoll = options.meanRoll !== false;
  const stepOpts = {silent: true, meanRoll};
  if (childState.result) {
    const va = evaluatePeakStateA(childState, data, moveById);
    return side === 0 ? va : 1 - va;
  }
  if (childState.phase === 'switch') {
    // Resolve forced replacement greedily by our switch evaluator, then evaluate!
    const K = isTeamBattle(childState) ? childState.teams[0].length : 1;
    let a0 = null, a1 = null;
    if (childState.pendingSwitch?.[0]) {
      const m0 = getLegalActionMask(childState, 0, K);
      const l0 = []; for (let i = 0; i < m0.length; i++) if (m0[i]) l0.push(i);
      const sw0 = rankSwitchActions(childState, 0, l0, data, moveById, 1)[0] ?? l0[0];
      a0 = actionIndexToEngine(childState, 0, sw0);
    }
    if (childState.pendingSwitch?.[1]) {
      const m1 = getLegalActionMask(childState, 1, K);
      const l1 = []; for (let i = 0; i < m1.length; i++) if (m1[i]) l1.push(i);
      const sw1 = rankSwitchActions(childState, 1, l1, data, moveById, 1)[0] ?? l1[0];
      a1 = actionIndexToEngine(childState, 1, sw1);
    }
    const postSw = stepBattle(childState, [a0, a1], data, undefined, stepOpts);
    const va = evaluatePeakStateA(postSw, data, moveById);
    return side === 0 ? va : 1 - va;
  }

  // Mini 2x2 simultaneous lookahead -> maximin value (very fast, captures 2-turn combos!)
  const myCands = selectFoeThreatCandidates(childState, side, data, moveById, 2);
  const foeCands = selectFoeThreatCandidates(childState, 1 - side, data, moveById, 2);
  let bestMin = -Infinity;
  for (const ma of myCands) {
    const myEng = actionIndexToEngine(childState, side, ma);
    let worst = Infinity;
    for (const fa of foeCands) {
      const foeEng = actionIndexToEngine(childState, 1 - side, fa);
      const pair = side === 0 ? [myEng, foeEng] : [foeEng, myEng];
      const next2 = stepBattle(childState, pair, data, undefined, stepOpts);
      const va = evaluateTransitionValueA(childState, pair, next2, data, moveById, options);
      const v = side === 0 ? va : 1 - va;
      if (v < worst) worst = v;
    }
    if (worst > bestMin) bestMin = worst;
  }
  return Number.isFinite(bestMin) ? bestMin : (side === 0 ? evaluatePeakStateA(childState, data, moveById) : 1 - evaluatePeakStateA(childState, data, moveById));
}

/**
 * Compute full Nash equilibrium action distribution & recommended action for `teacher`.
 */
export function getTeacherPolicy(state, side, data, moveById, options = {}) {
  const depth2 = options.depth2 !== false;
  const iterations = options.iterations ?? 300;
  const meanRoll = options.meanRoll !== false;
  const stepOpts = {silent: true, meanRoll};
  const K = isTeamBattle(state) ? state.teams[side].length : 1;
  const mask = getLegalActionMask(state, side, K);
  const legal = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) legal.push(i);
  if (!legal.length) return {action: 5, candidates: [5], probs: [1], value: 0.5};

  // Forced replacement phase: evaluate every legal switch-in via actual 1-turn post-switch simulation!
  if (state.phase === 'switch') {
    if (!state.pendingSwitch?.[side]) return {action: 5, candidates: [5], probs: [1], value: 0.5};
    const swLegal = legal.filter(i => i >= 7);
    if (swLegal.length <= 1) {
      const a = swLegal[0] ?? legal[0];
      return {action: a, candidates: [a], probs: [1], value: 0.5};
    }
    // If both sides need replacement simultaneously, use fast switch score; otherwise simulate 1 turn after entering!
    if (state.pendingSwitch?.[1 - side]) {
      const best = rankSwitchActions(state, side, legal, data, moveById, 1)[0] ?? swLegal[0];
      return {action: best, candidates: [best], probs: [1], value: 0.5};
    }
    let bestAct = swLegal[0];
    let bestScore = -Infinity;
    for (const a of swLegal) {
      const eng = actionIndexToEngine(state, side, a);
      const pair = side === 0 ? [eng, null] : [null, eng];
      const postSw = stepBattle(state, pair, data, undefined, stepOpts);
      const v = fastSecondPlyValue(postSw, side, data, moveById, options);
      const heur = scoreSwitchCandidate(state.teams[side][a - 7], state.fighters[1 - side], state, data, moveById);
      const combined = v + 0.04 * heur;
      if (combined > bestScore) { bestScore = combined; bestAct = a; }
    }
    return {action: bestAct, candidates: [bestAct], probs: [1], value: clamp(bestScore, 0, 1)};
  }

  const myCands = selectSelfCandidates(state, side, legal, data, moveById);
  const foeCands = selectFoeThreatCandidates(state, 1 - side, data, moveById, 3);

  const n = myCands.length;
  const m = foeCands.length;
  const matrix = Array.from({length: n}, () => new Array(m).fill(0.5));
  const nextStates = Array.from({length: n}, () => new Array(m).fill(null));

  // Depth-1 simultaneous-move matrix
  for (let i = 0; i < n; i++) {
    const myEng = actionIndexToEngine(state, side, myCands[i]);
    for (let j = 0; j < m; j++) {
      const foeEng = actionIndexToEngine(state, 1 - side, foeCands[j]);
      const pair = side === 0 ? [myEng, foeEng] : [foeEng, myEng];
      const next = stepBattle(state, pair, data, undefined, stepOpts);
      const va = evaluateTransitionValueA(state, pair, next, data, moveById, options);
      matrix[i][j] = side === 0 ? va : 1 - va;
      nextStates[i][j] = next;
    }
  }

  // Selective Depth-2 refinement on top-2 self actions x top-2 foe threats
  if (depth2 && n > 1) {
    const rowMeans = matrix.map((row, idx) => ({
      idx,
      score: row.reduce((a, b) => a + b, 0) / m + Math.min(...row) * 0.5,
    }));
    rowMeans.sort((x, y) => y.score - x.score);
    const topRows = rowMeans.slice(0, Math.min(2, n)).map(x => x.idx);

    const colWorst = Array.from({length: m}, (_, j) => ({
      j,
      score: Math.min(...topRows.map(i => matrix[i][j])),
    }));
    colWorst.sort((x, y) => x.score - y.score);
    const topCols = colWorst.slice(0, Math.min(2, m)).map(x => x.j);

    for (const i of topRows) {
      for (const j of topCols) {
        const child = nextStates[i][j];
        if (!child || child.result) continue;
        const v2 = fastSecondPlyValue(child, side, data, moveById, options);
        matrix[i][j] = 0.35 * matrix[i][j] + 0.65 * v2;
      }
    }
  }

  // Solve simultaneous matrix via Average Regret Matching
  const sol = solveMatrix(matrix, iterations);
  let bestIdx = 0;
  let bestProb = -1;
  let bestWorst = -Infinity;
  for (let i = 0; i < n; i++) {
    const p = sol.a[i];
    const w = Math.min(...matrix[i]);
    if (p > bestProb + 0.015 || (Math.abs(p - bestProb) <= 0.015 && w > bestWorst)) {
      bestProb = p;
      bestWorst = w;
      bestIdx = i;
    }
  }
  return {
    action: myCands[bestIdx],
    candidates: myCands,
    probs: sol.a,
    value: sol.value,
  };
}

export function pickTeacherAction(state, side, data, moveById, options = {}) {
  return getTeacherPolicy(state, side, data, moveById, options).action;
}
