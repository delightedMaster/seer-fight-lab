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
const BENEFICIAL_STATUS = new Set([26, 29, 31, 33]); // 超频, 星赐, 砥砺, 星哲
const NEUTRAL_STATUS = new Set([39]); // 抵抗异常
const inPlaceClone = (s) => s;

const moveMetaCache = new WeakMap();
function getMoveMeta(mv) {
  if (!mv) return null;
  let meta = moveMetaCache.get(mv);
  if (meta) return meta;
  const cat = Number(mv.Category);
  const prio = Number(mv.Priority ?? 0);
  let hasControl = false;
  let hasImmRefl = false;
  let hasClear = false;
  let hasBuff = false;
  let hasHeal = false;
  const se = mv.SideEffect;
  if (se && se.length) {
    for (let i = 0; i < se.length; i++) {
      const id = se[i];
      if (!hasControl) {
        if (CONTROL_MOVE_EFFECTS.has(id)) hasControl = true;
        else {
          const inf = STATUS_INFLICT[id];
          if (inf && inf.target === 'opponent' && STATUS_DEFS[inf.statusId]?.control) hasControl = true;
        }
      }
      if (!hasImmRefl && IMMUNE_OR_REFLECT_EFFECTS.has(id)) hasImmRefl = true;
      if (!hasClear && CLEAR_STAGE_EFFECTS.has(id)) hasClear = true;
      if (!hasBuff && BUFF_EFFECTS.has(id)) hasBuff = true;
      if (!hasHeal && HEAL_EFFECTS.has(id)) hasHeal = true;
    }
  }
  const controlStatusIds = [];
  if (se && se.length) {
    const parsed = parseEffects(mv);
    for (let i = 0; i < parsed.length; i++) {
      const inf = STATUS_INFLICT[parsed[i].id];
      if (inf && inf.target === 'opponent' && STATUS_DEFS[inf.statusId]?.control) {
        if (!controlStatusIds.includes(inf.statusId)) controlStatusIds.push(inf.statusId);
      }
    }
  }
  meta = {cat, prio, hasControl, controlStatusIds, hasImmRefl, hasClear, hasBuff, hasHeal};
  moveMetaCache.set(mv, meta);
  return meta;
}

function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

function hasActiveOp(fighter, op) {
  const fx = fighter.effects;
  if (!fx || !fx.length) return false;
  for (let i = 0; i < fx.length; i++) {
    const e = fx[i];
    if (!e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === op) return true;
  }
  return false;
}

/** Collect control status IDs that `fighter` can inflict via its current moves with PP > 0. */
function collectControlStatuses(fighter, moveById) {
  const out = [];
  const moves = fighter.moves;
  if (!moves || !moves.length) return out;
  for (let i = 0; i < moves.length; i++) {
    const slot = moves[i];
    if (slot.pp <= 0) continue;
    const mv = moveById.get(slot.id) ?? getMoveById(null, slot.id);
    if (!mv) continue;
    const cids = getMoveMeta(mv).controlStatusIds;
    for (let j = 0; j < cids.length; j++) {
      if (!out.includes(cids[j])) out.push(cids[j]);
    }
  }
  return out;
}

function hasUsableMoveOfCategory(fighter, moveById, cat1, cat2 = -1) {
  const moves = fighter?.moves;
  if (!moves || !moves.length) return false;
  for (let i = 0; i < moves.length; i++) {
    const slot = moves[i];
    if (slot.pp <= 0) continue;
    const mv = moveById.get(slot.id) ?? getMoveById(null, slot.id);
    if (!mv) continue;
    const c = getMoveMeta(mv).cat;
    if (c === cat1 || c === cat2) return true;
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
  if (hasStatusImmunity(target)) {
    const fx = target.effects;
    if (fx && fx.length) {
      for (let i = 0; i < fx.length; i++) {
        const e = fx[i];
        if (!e.delay && (e.turns == null || e.turns > 0) && e.id === 48) return true;
      }
    }
  }
  if (hasControlImmunity(target)) return true;
  return false;
}

function activeEndureKeepHp(fighter) {
  let keep = 0;
  const fx = fighter?.effects;
  if (!fx || !fx.length) return 0;
  for (let i = 0; i < fx.length; i++) {
    const e = fx[i];
    if (!e.delay && (e.turns == null || e.turns > 0) && (e.hits == null || e.hits > 0)
        && e.spec?.op === 'incoming' && e.spec.endure != null && e.spec.endure !== false) {
      const k = e.spec.endure === true ? 1 : Number(e.spec.endure);
      if (k > keep) keep = k;
    }
  }
  return keep;
}

function teamBagZhakesiCount(state, side) {
  const list = isTeamBattle(state) ? state.teams?.[side] : null;
  if (list) {
    let cnt = 0;
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      if (!f || f.monsterId !== 4762 || f.vanished) continue;
      const tr = f.traits;
      if (tr) {
        for (let j = 0; j < tr.length; j++) {
          if (tr[j].op === 'zhakesiOutgoing') { cnt++; break; }
        }
      }
    }
    return cnt;
  }
  const f = state.fighters?.[side];
  if (!f || f.monsterId !== 4762 || f.vanished || !f.traits) return 0;
  for (let j = 0; j < f.traits.length; j++) {
    if (f.traits[j].op === 'zhakesiOutgoing') return 1;
  }
  return 0;
}

/** Check whether `fighter` carries any control-inflicting move (including meta custom effects & active-toxic traits). */
function hasControlThreat(fighter, moveById, state = null, side = null) {
  if (!fighter) return false;
  if ((fighter.characteristic === 'zhanli' || fighter.characteristic === 'jingdian')
      && hasUsableMoveOfCategory(fighter, moveById, 1)
      && standingCharacteristicChance(fighter, state, side) > 0) {
    return true;
  }
  const moves = fighter.moves;
  if (!moves || !moves.length) return false;
  for (let i = 0; i < moves.length; i++) {
    const slot = moves[i];
    if (slot.pp <= 0) continue;
    const mv = moveById.get(slot.id) ?? getMoveById(null, slot.id);
    if (mv && getMoveMeta(mv).hasControl) return true;
  }
  return false;
}

/** Resistance percentage (0..0.55) of `defender` against `attacker`'s control moves. */
function resistanceScoreAgainst(defender, attacker, moveById) {
  const res = defender.resistance;
  if (!res) return 0;
  const moves = attacker?.moves;
  if (!moves || !moves.length) return 0;
  const otherPct = (res.otherPct ?? 5) / 100;
  const primId = res.primary;
  const primPct = (res.primaryPct ?? 55) / 100;
  const secId = res.secondary;
  const secPct = (res.secondaryPct ?? 18) / 100;
  let best = 0;
  for (let i = 0; i < moves.length; i++) {
    const slot = moves[i];
    if (slot.pp <= 0) continue;
    const mv = moveById.get(slot.id) ?? getMoveById(null, slot.id);
    if (!mv) continue;
    const cids = getMoveMeta(mv).controlStatusIds;
    for (let j = 0; j < cids.length; j++) {
      const sid = cids[j];
      const pct = sid === primId ? primPct : (sid === secId ? secPct : otherPct);
      if (pct > best) best = pct;
    }
  }
  return best;
}

function activeTacticalScore(self, foe, state, data, moveById, selfSide = null, preMu = null, preSelfSpd = null, preFoeSpd = null) {
  if (!self || self.hp <= 0) return -0.35;
  let s = 0;
  const maxHp = self.maxHp > 1 ? self.maxHp : 1;
  const hpRatio = clamp(self.hp / maxHp, 0, 1);
  const foeSide = selfSide != null ? 1 - selfSide : null;

  // Active HP matters, with mild concavity (surviving at 35% in Seer can still heal back).
  s += 0.16 * Math.sqrt(hpRatio);

  // Shields (red buffer) & barriers (pink buffer) are huge in Peak 6v6.
  const shieldFrac = clamp((self.shield ?? 0) / maxHp, 0, 1.2);
  const barrierFrac = clamp((self.barrier ?? 0) / maxHp, 0, 1.2);
  s += 0.11 * shieldFrac + 0.065 * barrierFrac;

  // Stat stages: offense + bulk + speed (speed is decisive for control & OHKO).
  const st = self.stages;
  if (st) {
    const atkSt = st.atk ?? 0;
    const spAtkSt = st.spAtk ?? 0;
    const offStage = atkSt >= spAtkSt ? atkSt : spAtkSt;
    const defStage = (st.def ?? 0) + (st.spDef ?? 0);
    const spdStage = st.spd ?? 0;
    s += 0.026 * clamp(offStage, -4, 6);
    s += 0.012 * clamp(defStage, -6, 8);
    s += 0.022 * clamp(spdStage, -4, 6);
  }

  // Control status & status protection (weight protection higher when foe actually has control).
  const foeCtrl = hasControlThreat(foe, moveById, state, foeSide);
  const selfControlled = isControlled(self);
  if (selfControlled) {
    s -= 0.14;
  } else {
    const sts = self.statuses;
    if (sts && sts.length) {
      let harmful = 0;
      let beneficial = 0;
      for (let i = 0; i < sts.length; i++) {
        const sid = sts[i].id;
        if (BENEFICIAL_STATUS.has(sid)) beneficial++;
        else if (!NEUTRAL_STATUS.has(sid)) harmful++;
      }
      if (harmful > 0) s -= Math.min(0.055, harmful * 0.022);
      if (beneficial > 0) s += Math.min(0.05, beneficial * 0.022);
    }
  }

  const hasImm = hasStatusImmunity(self);
  let hasReflect = false;
  let hasBlockStat = false;
  let hasHitImm =
    (self.attackImmuneHits ?? 0) > 0 ||
    (self.attackImmuneTurns ?? 0) > 0 ||
    (self.attackDamageImmuneHits ?? 0) > 0 ||
    (self.attackDamageImmuneTurns ?? 0) > 0;
  let hasEvade = false;
  let hasBlockAttack = false;
  let hasDmgReflect = false;
  let hasTurnHeal = false;
  let hasForceFirst = false;

  const fx = self.effects;
  if (fx && fx.length) {
    for (let i = 0; i < fx.length; i++) {
      const e = fx[i];
      const turns = e.turns;
      const liveNoDelay = !e.delay && (turns == null || turns > 0);
      if (liveNoDelay) {
        if (e.reflectStatus) hasReflect = true;
        const op = e.spec?.op;
        if (op === 'blockStatus') hasBlockStat = true;
        else if (op === 'evade') hasEvade = true;
        else if (op === 'blockAttack') hasBlockAttack = true;
        else if (op === 'damageReflect') hasDmgReflect = true;
        else if (op === 'forceFirst') hasForceFirst = true;
      }
      if (!hasHitImm && ((e.id === 46 && e.hits > 0) || (e.id === 128 && turns > 0))) hasHitImm = true;
      if (!hasTurnHeal && turns > 0 && (e.id === 532 || e.spec?.op === 'turnHeal' || e.spec?.op === 'skillHeal')) hasTurnHeal = true;
    }
  }

  if (hasImm) s += foeCtrl ? 0.065 : 0.032;
  if (hasReflect) s += foeCtrl ? 0.055 : 0.025;
  if (hasBlockStat) s += foeCtrl ? 0.045 : 0.020;
  if (hasHitImm) s += 0.065;
  if (hasEvade) s += 0.05;
  if (hasBlockAttack) s += 0.075;
  if (hasDmgReflect) s += 0.04;
  if (hasTurnHeal) s += 0.045;
  if ((self.mustCritHits ?? 0) > 0 || (self.mustCritTurns ?? 0) > 0) s += 0.03;
  if (hasForceFirst) s += 0.035;

  // Exclusive Peak soul/mechanism stacks.
  if ((self.gloryLayers ?? 0) > 0) s += Math.min(6, self.gloryLayers) * 0.025;
  s += mirrorCount(self) * 0.015;
  s += shentuLayers(self) * 0.012;
  s += nimingLayers(self) * 0.014;
  s += huangguLayers(self) * 0.014;
  if (hasGammaCritGuard(self)) s += 0.025;
  // 天启星魂星盘闭环、无极圣武武诛/威怯、混沌地王封邪/留魂之蛊、咤克斯魔王咒怨
  const ts = self.traitState;
  const dialTicks = starDialTicks(self);
  if (dialTicks > 0) s += dialTicks * 0.014;
  if (isStarDialReturning(self)) s += 0.10;
  if (ts) {
    if ((ts['star:dialGuard']?.l ?? 0) > 0) s += 0.095;
    if ((ts['star:nextStarQiRound']?.b ?? -1) >= (state?.round ?? 0)) s += 0.022;
  }
  s += heroGloryLayers(self) * 0.014;
  if (wuzhuTurns(self) > 0) s -= 0.035;
  if (weiqieTurns(self) > 0) s -= 0.055;
  if (ts) {
    const fengxie = ts['counter:fengxie']?.n ?? 0;
    if (fengxie > 0) s += Math.min(6, fengxie) * 0.016;
    const gu = ts['counter:liuhunGu']?.n ?? 0;
    if (gu > 0) s -= Math.min(4, gu) * 0.016;
  }
  const curse = devilCurseLayers(self);
  if (curse > 0) s += Math.min(6, curse) * 0.018;

  // 极渊DS-001 (4797) 算力储备 / 算力乱流 & 概率特性 (瞬杀/回神/颤栗/静电) 持续威胁估值
  if (self.monsterId === 4797 && ts) {
    const dsCompute = ts['ds:compute']?.n ?? 0;
    if (dsCompute > 0) s += 0.015 * Math.min(2, dsCompute / 50);
  }
  const standChPct = standingCharacteristicChance(self, state, selfSide);
  if (standChPct > 0) {
    const chId = self.characteristic;
    if (chId === 'zhanli' || chId === 'jingdian') {
      if (hasUsableMoveOfCategory(self, moveById, 1) && (!foe || foe.hp <= 0 || !isBlockedFromActiveToxic(foe, self))) {
        s += standChPct >= 100 ? 0.068 : 0.016 * (standChPct / 8);
      }
    } else if (chId === 'shunsha') {
      const blockedByXuanwu = foe?.traitState?.['xuanwu:immuneKill']?.b === (state?.round ?? -1);
      const hasBagZks = foeSide != null && teamBagZhakesiCount(state, foeSide) > 0;
      if (hasUsableMoveOfCategory(self, moveById, 1, 2) && !blockedByXuanwu && !hasBagZks) {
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
    const mu = preMu ?? previewMatchup(self, foe, data, moveById);
    const selfSpd = preSelfSpd ?? actingSpeed(self, foe, state);
    const foeSpd = preFoeSpd ?? actingSpeed(foe, self, state);
    const faster = selfSpd > foeSpd;
    const dmgRatio = clamp(mu.bestCandDmg / Math.max(1, foe.hp), 0, 1.3);
    s += 0.055 * dmgRatio;
    if (mu.bestCandDmg >= foe.hp && faster && !selfControlled) s += 0.065;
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
  const f0 = state.fighters[0];
  const f1 = state.fighters[1];
  const teamA = hasTeams ? state.teams[0] : null;
  const teamB = hasTeams ? state.teams[1] : null;
  const k = hasTeams ? Math.max(1, teamA.length) : 1;

  let aliveA = 0, aliveB = 0;
  let hpQualA = 0, hpQualB = 0;
  let totalPpA = 0, totalPpB = 0;
  if (hasTeams) {
    for (let i = 0; i < teamA.length; i++) {
      const f = teamA[i];
      if (f.hp > 0) {
        aliveA++;
        hpQualA += Math.sqrt(clamp(f.hp / Math.max(1, f.maxHp), 0, 1));
        const mv = f.moves;
        if (mv) for (let j = 0; j < mv.length; j++) totalPpA += mv[j].pp < 5 ? mv[j].pp : 5;
      }
    }
    for (let i = 0; i < teamB.length; i++) {
      const f = teamB[i];
      if (f.hp > 0) {
        aliveB++;
        hpQualB += Math.sqrt(clamp(f.hp / Math.max(1, f.maxHp), 0, 1));
        const mv = f.moves;
        if (mv) for (let j = 0; j < mv.length; j++) totalPpB += mv[j].pp < 5 ? mv[j].pp : 5;
      }
    }
  } else {
    if (f0.hp > 0) {
      aliveA = 1;
      hpQualA = Math.sqrt(clamp(f0.hp / Math.max(1, f0.maxHp), 0, 1));
      const mv = f0.moves;
      if (mv) for (let j = 0; j < mv.length; j++) totalPpA += mv[j].pp < 5 ? mv[j].pp : 5;
    }
    if (f1.hp > 0) {
      aliveB = 1;
      hpQualB = Math.sqrt(clamp(f1.hp / Math.max(1, f1.maxHp), 0, 1));
      const mv = f1.moves;
      if (mv) for (let j = 0; j < mv.length; j++) totalPpB += mv[j].pp < 5 ? mv[j].pp : 5;
    }
  }

  const aliveDiff = (aliveA - aliveB) / k;
  const hpDiff = (hpQualA - hpQualB) / k;
  const ppDiff = clamp((totalPpA - totalPpB) / (k * 20), -1, 1);

  let mu01 = null;
  let mu10 = null;
  let spd0 = null;
  let spd1 = null;
  if (f0 && f1 && f0.hp > 0 && f1.hp > 0) {
    mu01 = previewMatchup(f0, f1, data, moveById);
    mu10 = {
      bestOffFactor: mu01.worstDefFactor,
      bestCandDmg: mu01.worstFoeDmg,
      worstDefFactor: mu01.bestOffFactor,
      worstFoeDmg: mu01.bestCandDmg,
    };
    spd0 = actingSpeed(f0, f1, state);
    spd1 = actingSpeed(f1, f0, state);
  }

  const actA = activeTacticalScore(f0, f1, state, data, moveById, 0, mu01, spd0, spd1);
  const actB = activeTacticalScore(f1, f0, state, data, moveById, 1, mu10, spd1, spd0);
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
      const bagZksCount = (nextState.boss ?? 0) === 0 ? teamBagZhakesiCount(nextState, opp) : 0;
      if (bagZksCount > 0) {
        // 咤克斯位于对方背包：瞬杀被拦截并转化为对手 咤克斯 +1 层魔王咒怨（对攻击方不利）
        const sign = s === 0 ? 1 : -1;
        delta += p * (-sign * 0.018 * bagZksCount);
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
export function scoreSwitchCandidate(cand, foe, state, data, moveById, foeHasCtrl = null) {
  if (!cand || cand.hp <= 0) return -1e9;
  const mu = previewMatchup(cand, foe, data, moveById);
  const hpRatio = clamp(cand.hp / Math.max(1, cand.maxHp), 0, 1);
  const faster = actingSpeed(cand, foe, state) > actingSpeed(foe, cand, state);
  const ctrlThreat = foeHasCtrl != null ? foeHasCtrl : hasControlThreat(foe, moveById);
  const resScore = ctrlThreat ? resistanceScoreAgainst(cand, foe, moveById) : 0;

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
    const cMoves = cand.moves;
    if (cMoves) {
      for (let i = 0; i < cMoves.length; i++) {
        const sl = cMoves[i];
        if (sl.pp <= 0) continue;
        const mv = moveById.get(sl.id) ?? getMoveById(null, sl.id);
        if (mv && getMoveMeta(mv).hasClear) { score += 0.45; break; }
      }
    }
  }
  return score;
}

/** Pick top-N legal switch actions sorted by descending switch score. */
export function rankSwitchActions(state, side, legal, data, moveById, topK = 2) {
  const foe = state.fighters[1 - side];
  const team = state.teams[side];
  const scored = [];
  let foeHasCtrl = null;
  for (let i = 0; i < legal.length; i++) {
    const a = legal[i];
    if (a < 7) continue;
    if (foeHasCtrl === null) foeHasCtrl = hasControlThreat(foe, moveById);
    scored.push({a, score: scoreSwitchCandidate(team[a - 7], foe, state, data, moveById, foeHasCtrl)});
  }
  if (!scored.length) return [];
  scored.sort((x, y) => y.score - x.score);
  const lim = topK < scored.length ? topK : scored.length;
  const out = new Array(lim);
  for (let i = 0; i < lim; i++) out[i] = scored[i].a;
  return out;
}

function selectSelfCandidates(state, side, legal, data, moveById) {
  const self = state.fighters[side];
  const out = [];
  let has5 = false;
  let has6 = false;
  for (let i = 0; i < legal.length; i++) {
    const a = legal[i];
    if (a < 5) out.push(a);
    else if (a === 5) has5 = true;
    else if (a === 6) has6 = true;
  }
  // HP potion only when meaningfully injured
  if (has5 && self.hp < self.maxHp * 0.80) {
    out.push(5);
  }
  // PP potion only when low on usable PP
  if (has6) {
    let usableMoves = 0;
    const mv = self.moves;
    if (mv) for (let i = 0; i < mv.length; i++) if (mv[i].pp > 0) usableMoves++;
    if (usableMoves <= 1) out.push(6);
  }
  // Top-2 switch-in candidates (best wall/resistance match + best counter)
  if (isTeamBattle(state)) {
    const sws = rankSwitchActions(state, side, legal, data, moveById, 2);
    for (let i = 0; i < sws.length; i++) out.push(sws[i]);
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
  let hasSwitchLegal = false;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) {
      legal.push(i);
      if (i >= 7) hasSwitchLegal = true;
    }
  }
  if (!legal.length) return [5];
  if (state.phase === 'switch') {
    const best = rankSwitchActions(state, foeSide, legal, data, moveById, 1);
    return best.length ? best : [legal[0]];
  }

  const foe = state.fighters[foeSide];
  const target = state.fighters[1 - foeSide];
  const regSlots = [];
  let fifthSlot = null;
  const fMoves = foe.moves;
  for (let i = 0; i < fMoves.length; i++) {
    const m = fMoves[i];
    if (m.fifth) { if (!fifthSlot) fifthSlot = m; }
    else regSlots.push(m);
  }
  const chosen = [];
  const add = (a) => { if (a != null && mask[a] && !chosen.includes(a)) chosen.push(a); };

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
  const targetStatusImm = hasStatusImmunity(target);
  const foeStatusImm = hasStatusImmunity(foe);
  const targetUp = Math.max(target.stages?.atk ?? 0, target.stages?.spAtk ?? 0, target.stages?.spd ?? 0);
  const foeNeedsHeal = foe.hp < foe.maxHp * 0.72;

  for (let li = 0; li < legal.length; li++) {
    const a = legal[li];
    if (a >= 5) continue;
    const slot = a < 4 ? regSlots[a] : fifthSlot;
    const mv = slot ? (moveById.get(slot.id) ?? getMoveById(data, slot.id)) : null;
    if (!mv) continue;
    const meta = getMoveMeta(mv);
    const {dmg} = previewAttackDamage(foe, target, mv, data);
    if (dmg > bestDmg) { bestDmg = dmg; bestDmgAct = a; }

    const cat = meta.cat;
    const isAtkCat = cat === 1 || cat === 2;
    if (meta.prio > 0 && isAtkCat) {
      const ps = meta.prio * 100 + dmg * 0.5 + (foeToxicCtrl && cat === 1 ? (foeStandChPct >= 100 ? 180 : 40) : 0);
      if (ps > bestPrioScore) { bestPrioScore = ps; bestPrioAct = a; }
    }

    let u = 0;
    if (cat === 4) u += 1.5;
    if (foeToxicCtrl && cat === 1) u += foeStandChPct >= 100 ? 3.2 : 1.4;
    if (foeShunshaThreat && isAtkCat) u += foeStandChPct >= 100 ? 3.5 : 0.8;
    if (meta.hasControl) u += targetStatusImm ? 0.4 : 3.0;
    if (meta.hasImmRefl) u += foeStatusImm ? 0.3 : 2.5;
    if (meta.hasBuff) u += 2.0;
    if (meta.hasHeal && foeNeedsHeal) u += 2.6;
    if (meta.hasClear && targetUp >= 2) u += 2.8;
    if (u > bestUtilScore) { bestUtilScore = u; bestUtilAct = a; }
  }

  add(bestDmgAct);
  add(bestUtilAct);
  add(bestPrioAct);

  // 4. Consider HP potion if foe is hurt, or best switch if foe is threatened
  if (chosen.length < maxActions && isTeamBattle(state) && hasSwitchLegal) {
    const mu = previewMatchup(foe, target, data, moveById);
    if (mu.worstDefFactor >= 2 || isControlled(foe) || foe.hp < foe.maxHp * 0.4) {
      const sw = rankSwitchActions(state, foeSide, legal, data, moveById, 1);
      if (sw.length) add(sw[0]);
    }
  }
  if (chosen.length < maxActions && foe.hp < foe.maxHp * 0.55 && mask[5]) {
    add(5);
  }
  // Fill remaining slot with any unused damaging/fifth move
  const fallbackOrder = [4, 0, 1, 2, 3];
  for (let i = 0; i < 5 && chosen.length < maxActions; i++) {
    add(fallbackOrder[i]);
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
    const postSw = stepBattle(childState, [a0, a1], data, inPlaceClone, stepOpts);
    const va = evaluatePeakStateA(postSw, data, moveById);
    return side === 0 ? va : 1 - va;
  }

  // Mini 2x2 simultaneous lookahead -> maximin value (very fast, captures 2-turn combos!)
  const myCands = selectFoeThreatCandidates(childState, side, data, moveById, 2);
  const foeCands = selectFoeThreatCandidates(childState, 1 - side, data, moveById, 2);
  const nMy = myCands.length;
  const nFoe = foeCands.length;
  const foeEngs = new Array(nFoe);
  for (let j = 0; j < nFoe; j++) foeEngs[j] = actionIndexToEngine(childState, 1 - side, foeCands[j]);
  const f0 = childState.fighters?.[0];
  const f1 = childState.fighters?.[1];
  const canInPlaceLast = !(
    (f0?.characteristic && CHARACTERISTICS[f0.characteristic]?.probabilistic) ||
    (f1?.characteristic && CHARACTERISTICS[f1.characteristic]?.probabilistic)
  );
  let bestMin = -Infinity;
  for (let i = 0; i < nMy; i++) {
    const myEng = actionIndexToEngine(childState, side, myCands[i]);
    let worst = Infinity;
    for (let j = 0; j < nFoe; j++) {
      const foeEng = foeEngs[j];
      const pair = side === 0 ? [myEng, foeEng] : [foeEng, myEng];
      const isLast = i === nMy - 1 && j === nFoe - 1;
      const hasSwitch = typeof pair[0] === 'object' || typeof pair[1] === 'object';
      const next2 = stepBattle(childState, pair, data, (isLast && canInPlaceLast && !hasSwitch) ? inPlaceClone : undefined, stepOpts);
      const va = evaluateTransitionValueA(childState, pair, next2, data, moveById, options);
      const v = side === 0 ? va : 1 - va;
      if (v < worst) {
        worst = v;
        if (worst <= bestMin) break;
      }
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
    const swLegal = [];
    for (let i = 0; i < legal.length; i++) if (legal[i] >= 7) swLegal.push(legal[i]);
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
    const foe = state.fighters[1 - side];
    const team = state.teams[side];
    const foeHasCtrl = hasControlThreat(foe, moveById);
    for (let i = 0; i < swLegal.length; i++) {
      const a = swLegal[i];
      const eng = actionIndexToEngine(state, side, a);
      const pair = side === 0 ? [eng, null] : [null, eng];
      const postSw = stepBattle(state, pair, data, undefined, stepOpts);
      const v = fastSecondPlyValue(postSw, side, data, moveById, options);
      const heur = scoreSwitchCandidate(team[a - 7], foe, state, data, moveById, foeHasCtrl);
      const combined = v + 0.04 * heur;
      if (combined > bestScore) { bestScore = combined; bestAct = a; }
    }
    return {action: bestAct, candidates: [bestAct], probs: [1], value: clamp(bestScore, 0, 1)};
  }

  const myCands = selectSelfCandidates(state, side, legal, data, moveById);
  const foeCands = selectFoeThreatCandidates(state, 1 - side, data, moveById, 3);

  const n = myCands.length;
  const m = foeCands.length;
  const matrix = new Array(n);
  const needNextStates = depth2 && n > 1;
  const nextStates = needNextStates ? new Array(n) : null;
  const foeEngs = new Array(m);
  for (let j = 0; j < m; j++) foeEngs[j] = actionIndexToEngine(state, 1 - side, foeCands[j]);

  // Depth-1 simultaneous-move matrix
  for (let i = 0; i < n; i++) {
    const myEng = actionIndexToEngine(state, side, myCands[i]);
    const row = new Array(m);
    const nsRow = needNextStates ? new Array(m) : null;
    for (let j = 0; j < m; j++) {
      const foeEng = foeEngs[j];
      const pair = side === 0 ? [myEng, foeEng] : [foeEng, myEng];
      const next = stepBattle(state, pair, data, undefined, stepOpts);
      const va = evaluateTransitionValueA(state, pair, next, data, moveById, options);
      row[j] = side === 0 ? va : 1 - va;
      if (nsRow) nsRow[j] = next;
    }
    matrix[i] = row;
    if (nextStates) nextStates[i] = nsRow;
  }

  // Selective Depth-2 refinement on top-2 self actions x top-2 foe threats
  if (needNextStates) {
    const rowMeans = new Array(n);
    for (let i = 0; i < n; i++) {
      const row = matrix[i];
      let sum = 0;
      let mn = Infinity;
      for (let j = 0; j < m; j++) {
        const v = row[j];
        sum += v;
        if (v < mn) mn = v;
      }
      rowMeans[i] = {idx: i, score: sum / m + mn * 0.5};
    }
    rowMeans.sort((x, y) => y.score - x.score);
    const topRCnt = n < 2 ? n : 2;
    const topRows = new Array(topRCnt);
    for (let k = 0; k < topRCnt; k++) topRows[k] = rowMeans[k].idx;

    const colWorst = new Array(m);
    for (let j = 0; j < m; j++) {
      let mn = Infinity;
      for (let k = 0; k < topRCnt; k++) {
        const v = matrix[topRows[k]][j];
        if (v < mn) mn = v;
      }
      colWorst[j] = {j, score: mn};
    }
    colWorst.sort((x, y) => x.score - y.score);
    const topCCnt = m < 2 ? m : 2;

    for (let ri = 0; ri < topRCnt; ri++) {
      const i = topRows[ri];
      for (let ci = 0; ci < topCCnt; ci++) {
        const j = colWorst[ci].j;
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
    const row = matrix[i];
    let w = Infinity;
    for (let j = 0; j < m; j++) if (row[j] < w) w = row[j];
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
