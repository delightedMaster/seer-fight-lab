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
} from '../simulator/engine.mjs';
import {
  isControlled,
  hasStatusImmunity,
  STATUS_INFLICT,
  STATUS_DEFS,
} from '../simulator/statuses.mjs';
import {solveMatrix} from '../simulator/strategy.mjs';
import {mirrorCount} from '../simulator/effects/meta-batch1.mjs';
import {shentuLayers, nimingLayers, huangguLayers} from '../simulator/effects/meta-batch1b.mjs';
import {heroGloryLayers, wuzhuTurns, weiqieTurns} from '../simulator/effects/meta-batch3a.mjs';
import {starDialTicks, isStarDialReturning, devilCurseLayers} from '../simulator/effects/meta-batch4b.mjs';
import {hasGammaCritGuard} from '../simulator/traits/meta-ops.mjs';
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

/** Check whether `fighter` carries any control-inflicting move (including meta custom effects). */
function hasControlThreat(fighter, moveById) {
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

function activeTacticalScore(self, foe, state, data, moveById) {
  if (!self || self.hp <= 0) return -0.35;
  let s = 0;
  const hpRatio = clamp(self.hp / Math.max(1, self.maxHp), 0, 1);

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
  const foeCtrl = hasControlThreat(foe, moveById);
  const BENEFICIAL_STATUS = new Set([26, 29, 31, 33]); // 超频, 星赐, 砥砺, 星哲
  if (isControlled(self)) {
    s -= 0.14;
  } else if (self.statuses?.length) {
    const harmful = self.statuses.filter(st => !BENEFICIAL_STATUS.has(st.id)).length;
    const beneficial = self.statuses.length - harmful;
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

  const actA = activeTacticalScore(state.fighters[0], state.fighters[1], state, data, moveById);
  const actB = activeTacticalScore(state.fighters[1], state.fighters[0], state, data, moveById);
  const activeDiff = actA - actB;

  // Alive advantage dominates in 6v6; active tactical advantage scales smoothly.
  const raw = 0.5
    + (hasTeams ? 0.36 * aliveDiff + 0.16 * hpDiff + 0.34 * Math.tanh(activeDiff * 1.8) + 0.02 * ppDiff
                : 0.44 * Math.tanh((hpDiff * 0.8 + activeDiff * 1.9)));
  return clamp(raw, 0.01, 0.99);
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

  for (const a of legal) {
    if (a >= 5) continue;
    const slot = a < 4 ? regSlots[a] : fifthSlot;
    const mv = slot ? (moveById.get(slot.id) ?? getMoveById(data, slot.id)) : null;
    if (!mv) continue;
    const {dmg} = previewAttackDamage(foe, target, mv, data);
    if (dmg > bestDmg) { bestDmg = dmg; bestDmgAct = a; }

    const prio = Number(mv.Priority ?? 0);
    if (prio > 0 && [1, 2].includes(Number(mv.Category))) {
      const ps = prio * 100 + dmg * 0.5;
      if (ps > bestPrioScore) { bestPrioScore = ps; bestPrioAct = a; }
    }

    const effs = mv.SideEffect || [];
    let u = 0;
    if (Number(mv.Category) === 4) u += 1.5;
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
function fastSecondPlyValue(childState, side, data, moveById) {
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
    const postSw = stepBattle(childState, [a0, a1], data, undefined, {silent: true, meanRoll: true});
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
      const next2 = stepBattle(childState, pair, data, undefined, {silent: true, meanRoll: true});
      const va = evaluatePeakStateA(next2, data, moveById);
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
      const postSw = stepBattle(state, pair, data, undefined, {silent: true, meanRoll: true});
      const v = fastSecondPlyValue(postSw, side, data, moveById);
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
      const next = stepBattle(state, pair, data, undefined, {silent: true, meanRoll: true});
      const va = evaluatePeakStateA(next, data, moveById);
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
        const v2 = fastSecondPlyValue(child, side, data, moveById);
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
