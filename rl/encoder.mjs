// Entity-Token Observation Encoder (Pokémon Metamon + AlphaDefect Engine-Computed Consequences).
// Supports 1v1 through 6v6 seamlessly:
//   - Fighter tokens: 2 * teamSize ([self_0..K-1, foe_0..K-1])
//   - Action tokens: 7 (1v1) or 7 + teamSize (team battle: moves[0..4], hp, pp, switch[0..K-1])
import {
  attackStat, defenseStat, attackRollRaw, actingSpeed, effectiveness, stabMultiplier,
  isTeamBattle, legalSwitchSlots, canUseMoveSlot,
} from '../simulator/engine.mjs';
import {
  blocksFifthSkill, hasOverclock, hasSubjugated, hasStatusImmunity,
} from '../simulator/statuses.mjs';
import {mirrorCount} from '../simulator/effects/meta-batch1.mjs';
import {shentuLayers, nimingLayers, huangguLayers} from '../simulator/effects/meta-batch1b.mjs';
import {hasGammaCritGuard} from '../simulator/traits/meta-ops.mjs';
import {STAT_KEYS} from '../simulator/effects/ops.mjs';

export const GLOBAL_DIM = 14;
export const FIGHTER_DIM = 72;
export const ACTION_DIM = 34;
export const MAX_STATUS_ID = 28;
// Core 6 Peak control status IDs encoded for build-aware resistance features: 睡眠(8), 害怕(7), 疲惫(6), 麻痹(5), 冰封(13), 焚烬(15)
const CORE_RES_IDS = [8, 7, 6, 5, 13, 15];

// Default 1v1 constants kept for backward compatibility
export const NUM_FIGHTERS = 2;
export const NUM_ACTIONS = 7;

export function numFightersForTeamSize(teamSize = 1) {
  return 2 * Math.max(1, teamSize);
}
export function numActionsForTeamSize(teamSize = 1) {
  return teamSize > 1 ? 7 + teamSize : 7;
}

// Semantic tag sets for move SideEffect IDs (helps generalization across unseen monsters/skills).
const TAG_CLEAR_ROUND = new Set([33, 679, 781, 879, 901, 913, 928, 942, 945, 959, 1114, 1124, 1179, 1224, 1234, 1237, 1297, 1370, 1423, 1523, 1738, 1756, 1850, 1877, 2001, 2331, 2336, 2369, 2433]);
const TAG_CLEAR_OR_STEAL_UP = new Set([33, 143, 485, 548, 805, 859, 872, 905, 970, 985, 995, 1061, 1232, 1361, 1471, 1974, 2612]);
const TAG_INFLICT_CONTROL = new Set([10, 15, 16, 22, 94, 163, 176, 470, 603, 936, 1040, 1106, 1231, 1322, 1337, 1365, 1756, 1837, 2001, 2337, 2533, 2579, 2615, 2616]);
const TAG_STATUS_IMMUNE = new Set([48, 191, 928, 1440, 1700]);
const TAG_HEAL = new Set([1, 43, 450, 505, 532, 837, 894, 971, 1065, 1239, 1290, 2171, 2327, 2333, 2590, 2613]);
const TAG_BUFF = new Set([4, 433, 523, 585, 626, 749, 806, 843, 885, 946, 959, 1001, 1283, 2621]);
const TAG_BLOCK_STATUS = new Set([478, 695, 781, 872, 936, 980, 985, 1019, 1756, 2369, 2433, 2616]);
const TAG_DEFENSE_OR_SHIELD = new Set([44, 46, 49, 50, 52, 58, 77, 78, 125, 128, 408, 426, 432, 463, 491, 693, 811, 871, 1235, 1751, 2334, 2615]);
const TAG_FIXED_OR_PINK = new Set([29, 60, 456, 683, 793, 859, 1017, 1214, 1231, 1336, 1474, 1751, 2330, 2590, 2612]);

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

function hasActiveSpec(fighter, op) {
  return (fighter.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === op);
}

function encodeFighter(f, isSelf, isActive) {
  const vec = new Float32Array(FIGHTER_DIM);
  if (!f) return vec;
  let p = 0;
  // Core identity & vitality (7)
  vec[p++] = isSelf ? 1 : 0;
  vec[p++] = isActive ? 1 : 0;
  vec[p++] = f.hp > 0 ? 1 : 0;
  vec[p++] = clamp(f.hp / Math.max(1, f.maxHp), 0, 1);
  vec[p++] = clamp(f.maxHp / 1000, 0, 2);
  vec[p++] = clamp((f.shield ?? 0) / 1000, 0, 2);
  vec[p++] = clamp((f.barrier ?? 0) / 1000, 0, 2);

  // Panel stats (5)
  vec[p++] = clamp(f.stats.atk / 500, 0, 2);
  vec[p++] = clamp(f.stats.def / 500, 0, 2);
  vec[p++] = clamp(f.stats.spAtk / 500, 0, 2);
  vec[p++] = clamp(f.stats.spDef / 500, 0, 2);
  vec[p++] = clamp(f.stats.spd / 500, 0, 2);

  // 6 Stat stages (6)
  for (const k of STAT_KEYS) vec[p++] = clamp((f.stages?.[k] ?? 0) / 6, -1, 1);

  // Guard / Aura / Protection flags (10)
  const fx = f.effects || [];
  const chargeImm = fx.reduce((s, e) => s + (!e.delay && e.spec?.op === 'immuneStatusCharges' ? (e.spec.left ?? 0) : 0), 0);
  const moonFx = fx.find(e => !e.delay && e.turns > 0 && e.spec?.op === 'moonNight');
  vec[p++] = (f.attackImmuneHits > 0 || f.attackImmuneTurns > 0) ? 1 : 0;
  vec[p++] = (f.attackDamageImmuneHits > 0 || f.attackDamageImmuneTurns > 0) ? 1 : 0;
  vec[p++] = (f.mustCritHits > 0 || f.mustCritTurns > 0) ? 1 : 0;
  vec[p++] = fx.some(e => e.id === 821 && (e.turns == null || e.turns > 0)) ? 1 : 0;
  vec[p++] = hasStatusImmunity(f) ? 1 : 0;
  vec[p++] = clamp(chargeImm / 3, 0, 1);
  vec[p++] = fx.some(e => e.reflectStatus && !e.delay && (e.turns == null || e.turns > 0)) ? 1 : 0;
  vec[p++] = hasActiveSpec(f, 'evade') ? 1 : 0;
  vec[p++] = hasActiveSpec(f, 'blockStatus') ? 1 : 0;
  vec[p++] = clamp((moonFx?.turns ?? 0) / 5, 0, 1);

  // 28 abnormal statuses (28)
  const statusBase = p;
  for (const s of f.statuses || []) {
    if (s.id >= 1 && s.id <= MAX_STATUS_ID) {
      vec[statusBase + s.id - 1] = s.turns == null ? 1 : clamp(s.turns / 4, 0.2, 1);
    }
  }
  p += MAX_STATUS_ID;

  // Exclusive soul / field state (8) -> 64
  vec[p++] = clamp((f.turnsOnField ?? 0) / 10, 0, 1);
  vec[p++] = mirrorCount(f) / 4;
  vec[p++] = shentuLayers(f) / 7;
  vec[p++] = nimingLayers(f) / 5;
  vec[p++] = huangguLayers(f) / 5;
  vec[p++] = hasGammaCritGuard(f) ? 1 : 0;
  vec[p++] = f.type === 223 ? 1 : 0;
  vec[p++] = clamp((f.lastAttackTaken ?? 0) / 1000, 0, 2);

  // Build-awareness features (8): 2 suit one-hot + 6 core resistance levels -> total 72
  const suitId = f.equipment?.suit?.id ?? null;
  vec[p++] = suitId === 'huangyu_shenlin' ? 1 : 0;
  vec[p++] = suitId === 'yingyi_caijue' ? 1 : 0;
  const res = f.resistance;
  for (const sid of CORE_RES_IDS) {
    let pct = 0;
    if (res) {
      if (res.primary === sid) pct = res.primaryPct ?? 55;
      else if (res.secondary === sid) pct = res.secondaryPct ?? 18;
      else pct = res.otherPct ?? 5;
    }
    vec[p++] = clamp(pct / 55, 0, 1);
  }

  return vec;
}

/** Deterministic expected attack damage preview (AlphaDefect engine-computed consequence). */
export function previewAttackDamage(self, target, move, data) {
  if (!move || ![1, 2].includes(Number(move.Category))) return {dmg: 0, afterShield: 0, factor: 1, stab: 1};
  if (hasSubjugated(self)) return {dmg: 0, afterShield: 0, factor: 1, stab: 1};
  const effectiveMoveType = (self.type === 223 && (move.SideEffect?.includes(2603) || move.SideEffect?.includes(2468))) ? 223 : move.Type;
  const factor = effectiveness(effectiveMoveType, target.type, data);
  const stab = stabMultiplier(self.type, effectiveMoveType, data);
  let power = move.Power ?? 0;
  if (power === 0 && move.SideEffect?.includes(1470)) power = 160;
  if (power === 0 && move.SideEffect?.includes(2468)) {
    const layers = shentuLayers(self);
    const powers = [90, 150, 0, 80, 150, 90, 160];
    for (let i = 0; i < Math.min(layers, powers.length); i++) power += powers[i] * 0.25;
  }
  if (power <= 0 || factor === 0) return {dmg: 0, afterShield: 0, factor, stab};
  const atk = attackStat(self, move.Category === 1 ? 'atk' : 'spAtk', target);
  const def = defenseStat(target, move.Category === 1 ? 'def' : 'spDef', false, self);
  const raw = Math.floor(attackRollRaw(self.level ?? 100, power, atk, def, factor, stab, 236 / 255, 1));
  const afterShield = Math.max(0, raw - (target.shield ?? 0));
  return {dmg: raw, afterShield, factor, stab};
}

/** Matchup summary for candidate fighter `cand` vs `foe` (used for switch-in token features & bot heuristics). */
export function previewMatchup(cand, foe, data, moveById) {
  let bestOffFactor = 1;
  let bestCandDmg = 0;
  for (const slot of cand.moves || []) {
    if (slot.pp <= 0) continue;
    const mv = moveById.get(slot.id);
    if (!mv || ![1, 2].includes(Number(mv.Category))) continue;
    const prev = previewAttackDamage(cand, foe, mv, data);
    if (prev.factor > bestOffFactor) bestOffFactor = prev.factor;
    if (prev.dmg > bestCandDmg) bestCandDmg = prev.dmg;
  }
  let worstDefFactor = 1;
  let worstFoeDmg = 0;
  for (const slot of foe.moves || []) {
    if (slot.pp <= 0) continue;
    const mv = moveById.get(slot.id);
    if (!mv || ![1, 2].includes(Number(mv.Category))) continue;
    const prev = previewAttackDamage(foe, cand, mv, data);
    if (prev.factor > worstDefFactor) worstDefFactor = prev.factor;
    if (prev.dmg > worstFoeDmg) worstFoeDmg = prev.dmg;
  }
  return {bestOffFactor, bestCandDmg, worstDefFactor, worstFoeDmg};
}

export function sideNeedsAction(state, side) {
  if (state.result) return false;
  if (state.phase === 'switch') return Boolean(state.pendingSwitch?.[side]);
  return true;
}

export function getLegalActionMask(state, side, teamSize = null) {
  const K = teamSize ?? (isTeamBattle(state) ? state.teams[side].length : 1);
  const numActions = numActionsForTeamSize(K);
  const mask = new Array(numActions).fill(false);
  if (state.result) {
    mask[5] = true; // dummy safe mask for terminal padded obs
    return mask;
  }
  if (state.phase === 'switch') {
    if (state.pendingSwitch?.[side]) {
      for (const slot of legalSwitchSlots(state, side, {forced: true})) {
        if (7 + slot < numActions) mask[7 + slot] = true;
      }
      if (!mask.some(Boolean)) mask[5] = true;
    } else {
      // Waiting side does not decide during opponent's forced replacement; dummy single legal bit prevents NaN.
      mask[5] = true;
    }
    return mask;
  }
  const f = state.fighters[side];
  const regSlots = f.moves.filter(m => !m.fifth);
  const fifthSlot = f.moves.find(m => m.fifth);
  for (let i = 0; i < 4; i++) {
    if (regSlots[i] && canUseMoveSlot(f, regSlots[i])) mask[i] = true;
  }
  if (fifthSlot && canUseMoveSlot(f, fifthSlot)) mask[4] = true;
  mask[5] = true;
  mask[6] = true;
  if (K > 1 && isTeamBattle(state)) {
    for (const slot of legalSwitchSlots(state, side, {forced: false})) {
      if (7 + slot < numActions) mask[7 + slot] = true;
    }
  }
  return mask;
}

export function actionIndexToEngine(state, side, actionIdx) {
  if (state.phase === 'switch') {
    if (!state.pendingSwitch?.[side]) return null;
    const forced = legalSwitchSlots(state, side, {forced: true});
    const wanted = actionIdx - 7;
    if (forced.includes(wanted)) return {type: 'switch', slot: wanted};
    return forced.length ? {type: 'switch', slot: forced[0]} : null;
  }
  if (actionIdx >= 7 && isTeamBattle(state)) {
    const slot = actionIdx - 7;
    const legalSw = legalSwitchSlots(state, side, {forced: false});
    if (legalSw.includes(slot)) return {type: 'switch', slot};
  }
  if (actionIdx === 5) return {type: 'item', item: 'hp'};
  if (actionIdx === 6) return {type: 'item', item: 'pp'};
  const f = state.fighters[side];
  if (actionIdx === 4) {
    const fifth = f.moves.find(m => m.fifth);
    if (fifth && canUseMoveSlot(f, fifth)) return fifth.id;
  } else if (actionIdx >= 0 && actionIdx < 4) {
    const reg = f.moves.filter(m => !m.fifth)[actionIdx];
    if (reg && canUseMoveSlot(f, reg)) return reg.id;
  }
  const firstUsable = f.moves.find(m => canUseMoveSlot(f, m));
  return firstUsable ? firstUsable.id : {type: 'item', item: 'pp'};
}

export function encodeObservation(state, side, {data, monsterVocab, moveVocab, moveById, teamSize = null}) {
  const self = state.fighters[side];
  const foe = state.fighters[1 - side];
  const hasTeams = isTeamBattle(state);
  const K = teamSize ?? (hasTeams ? state.teams[side].length : 1);
  const numActions = numActionsForTeamSize(K);
  const selfTeam = hasTeams ? state.teams[side] : [self];
  const foeTeam = hasTeams ? state.teams[1 - side] : [foe];
  const selfAct = hasTeams ? state.active[side] : 0;
  const foeAct = hasTeams ? state.active[1 - side] : 0;
  const maxRounds = state.maxRounds ?? (K > 1 ? 60 : 10);

  // 1. Global context [14]
  const globalFeat = new Float32Array(GLOBAL_DIM);
  const selfSpd = actingSpeed(self, foe, state);
  const foeSpd = actingSpeed(foe, self, state);
  const selfAlive = selfTeam.filter(f => f.hp > 0).length;
  const foeAlive = foeTeam.filter(f => f.hp > 0).length;
  const selfTeamHpAvg = selfTeam.reduce((s, f) => s + Math.max(0, f.hp) / Math.max(1, f.maxHp), 0) / Math.max(1, K);
  const foeTeamHpAvg = foeTeam.reduce((s, f) => s + Math.max(0, f.hp) / Math.max(1, f.maxHp), 0) / Math.max(1, K);

  globalFeat[0] = clamp((state.round ?? 0) / maxRounds, 0, 1);
  globalFeat[1] = clamp((maxRounds - (state.round ?? 0)) / maxRounds, 0, 1);
  globalFeat[2] = (state.challenger ?? 0) === side ? 1 : 0;
  globalFeat[3] = clamp((state.prevRoundFixedDmg ?? 0) / 1000, 0, 2);
  globalFeat[4] = clamp(self.hp / Math.max(1, self.maxHp) - foe.hp / Math.max(1, foe.maxHp), -1, 1);
  globalFeat[5] = selfSpd > foeSpd ? 1 : selfSpd < foeSpd ? -1 : 0;
  globalFeat[6] = clamp(selfSpd / Math.max(1, foeSpd) - 1, -1, 1);
  globalFeat[7] = selfAlive / Math.max(1, K);
  globalFeat[8] = foeAlive / Math.max(1, K);
  globalFeat[9] = selfTeamHpAvg;
  globalFeat[10] = foeTeamHpAvg;
  globalFeat[11] = state.phase === 'switch' ? 1 : 0;
  globalFeat[12] = hasOverclock(self) ? 1 : 0;
  globalFeat[13] = hasSubjugated(foe) ? 1 : 0;

  // 2. Fighter tokens [2*K, 64] + fighter_ids [2*K]
  const fighters = [];
  const fighterIds = [];
  for (let k = 0; k < K; k++) {
    const f = selfTeam[k] ?? null;
    fighters.push(Array.from(encodeFighter(f, true, k === selfAct)));
    fighterIds.push(f ? (monsterVocab.get(f.monsterId) ?? 0) : 0);
  }
  for (let k = 0; k < K; k++) {
    const f = foeTeam[k] ?? null;
    fighters.push(Array.from(encodeFighter(f, false, k === foeAct)));
    fighterIds.push(f ? (monsterVocab.get(f.monsterId) ?? 0) : 0);
  }

  // 3. Action candidate tokens [numActions, 34] + move_ids [numActions] + mask [numActions]
  const mask = getLegalActionMask(state, side, K);
  const regSlots = self.moves.filter(m => !m.fifth);
  const fifthSlot = self.moves.find(m => m.fifth);
  const actions = [];
  const moveIds = new Array(numActions).fill(0);

  for (let a = 0; a < numActions; a++) {
    const vec = new Float32Array(ACTION_DIM);
    vec[0] = mask[a] ? 1 : 0;
    if (a < 5) {
      const slot = a < 4 ? regSlots[a] : fifthSlot;
      const move = slot ? moveById.get(slot.id) : null;
      if (slot && move) {
        moveIds[a] = moveVocab.get(move.ID) ?? 0;
        const cat = Number(move.Category);
        vec[1] = cat === 1 ? 1 : 0;
        vec[2] = cat === 2 ? 1 : 0;
        vec[3] = cat === 4 ? 1 : 0;
        vec[4] = 0;
        vec[5] = 0;
        vec[6] = a === 4 ? 1 : 0;
        vec[7] = clamp((move.Power ?? 0) / 160, 0, 1.5);
        vec[8] = clamp(((move.Priority ?? 0) + (hasOverclock(self) ? 1 : 0)) / 5, -1, 1);
        vec[9] = clamp((move.Accuracy ?? 100) / 100, 0, 1);
        vec[10] = move.MustHit ? 1 : 0;
        vec[11] = clamp(slot.pp / Math.max(1, move.MaxPP ?? 5), 0, 1);
        vec[12] = slot.pp <= 1 ? 1 : 0;

        const prev = previewAttackDamage(self, foe, move, data);
        vec[13] = clamp(prev.factor / 4, 0, 1);
        vec[14] = prev.stab > 1 ? 1 : 0;
        vec[15] = clamp(prev.dmg / Math.max(1, foe.hp), 0, 2);
        vec[16] = clamp(prev.dmg / Math.max(1, foe.maxHp), 0, 2);
        vec[17] = clamp((prev.afterShield ?? 0) / Math.max(1, foe.hp), 0, 2);
        vec[18] = (prev.afterShield ?? 0) >= foe.hp && prev.dmg > 0 ? 1 : 0;
        vec[19] = (move.Priority ?? 0) > 0 ? 1 : (selfSpd > foeSpd ? 0.5 : 0);

        const se = move.SideEffect || [];
        vec[20] = se.some(id => TAG_CLEAR_ROUND.has(id)) ? 1 : 0;
        vec[21] = se.some(id => TAG_CLEAR_OR_STEAL_UP.has(id)) ? 1 : 0;
        vec[22] = se.some(id => TAG_INFLICT_CONTROL.has(id)) ? 1 : 0;
        vec[23] = se.some(id => TAG_STATUS_IMMUNE.has(id)) ? 1 : 0;
        vec[24] = se.some(id => TAG_HEAL.has(id)) ? 1 : 0;
        vec[25] = se.some(id => TAG_BUFF.has(id)) ? 1 : 0;
        vec[26] = se.some(id => TAG_BLOCK_STATUS.has(id)) ? 1 : 0;
        vec[27] = se.some(id => TAG_DEFENSE_OR_SHIELD.has(id)) ? 1 : 0;
        vec[28] = se.some(id => TAG_FIXED_OR_PINK.has(id)) ? 1 : 0;
        vec[29] = vec[20] > 0 && (foe.effects?.length ?? 0) > 0 ? 1 : 0;
        vec[30] = vec[21] > 0 && STAT_KEYS.some(k => foe.stages[k] > 0) ? 1 : 0;
        vec[31] = vec[22] > 0 && !hasStatusImmunity(foe) ? 1 : 0;
      }
    } else if (a === 5) {
      vec[4] = 1;
      const missing = Math.max(0, self.maxHp - self.hp);
      vec[15] = clamp(Math.min(250, missing) / Math.max(1, self.maxHp), 0, 1);
      vec[16] = self.hp < self.maxHp * 0.4 ? 1 : 0;
    } else if (a === 6) {
      vec[5] = 1;
      const zeroCount = self.moves.filter(m => m.pp === 0).length;
      const lowCount = self.moves.filter(m => m.pp <= 1).length;
      vec[15] = zeroCount / Math.max(1, self.moves.length);
      vec[16] = lowCount / Math.max(1, self.moves.length);
    } else {
      // Switch candidate action (slot k = a - 7)
      const k = a - 7;
      const cand = selfTeam[k];
      vec[32] = 1;
      vec[33] = state.phase === 'switch' ? 1 : 0;
      if (cand && cand.hp > 0) {
        const mu = previewMatchup(cand, foe, data, moveById);
        const ppAvg = cand.moves.reduce((s, m) => s + m.pp / Math.max(1, moveById.get(m.id)?.MaxPP ?? 5), 0) / Math.max(1, cand.moves.length);
        vec[7] = clamp(cand.hp / Math.max(1, cand.maxHp), 0, 1);
        vec[8] = cand.stats.spd > foeSpd ? 1 : 0;
        vec[9] = clamp(cand.stats.spd / Math.max(1, foeSpd) - 1, -1, 1);
        vec[10] = k / Math.max(1, K - 1);
        vec[11] = clamp(ppAvg, 0, 1);
        vec[13] = clamp(mu.bestOffFactor / 4, 0, 1);
        vec[14] = clamp(mu.worstDefFactor / 4, 0, 1);
        vec[15] = clamp(mu.bestCandDmg / Math.max(1, foe.hp), 0, 2);
        vec[16] = clamp(mu.worstFoeDmg / Math.max(1, cand.hp), 0, 2);
        vec[17] = mu.bestCandDmg >= foe.hp && mu.bestCandDmg > 0 ? 1 : 0;
        vec[18] = mu.worstFoeDmg < cand.hp * 0.5 ? 1 : 0;
        vec[19] = STAT_KEYS.some(sk => foe.stages[sk] > 0) ? 1 : 0;
      }
    }
    actions.push(Array.from(vec));
  }

  return {
    global: Array.from(globalFeat),
    fighters,
    fighter_ids: fighterIds,
    actions,
    move_ids: moveIds,
    mask,
    need_action: sideNeedsAction(state, side),
  };
}
