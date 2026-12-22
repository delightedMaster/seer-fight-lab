// Entity-Token Observation Encoder (Pokémon Metamon + AlphaDefect Engine-Computed Consequences).
// Supports 1v1 through 6v6 seamlessly:
//   - Fighter tokens: 2 * teamSize ([self_0..K-1, foe_0..K-1])
//   - Action tokens: 7 (1v1) or 7 + teamSize (team battle: moves[0..4], hp, pp, switch[0..K-1])
import {
  attackStat, defenseStat, attackRollRaw, actingSpeed, effectiveness, stabMultiplier,
  isTeamBattle, legalSwitchSlots, canUseMoveSlot, stageMultiplier, getMoveById,
} from '../simulator/engine.mjs';
import {
  resolveGemEffects, GEM_POWER_BONUS, GEM_JI_FENG, GEM_XUN_LEI,
  characteristicHardnessMul, characteristicOffenseMul, characteristicAccuracyMul,
} from '../simulator/equipment/index.mjs';
import {
  blocksFifthSkill, hasOverclock, hasSubjugated, hasStatusImmunity,
} from '../simulator/statuses.mjs';
import {mirrorCount} from '../simulator/spirits/3432-keerhuode.mjs';
import {shentuLayers} from '../simulator/spirits/3311-shengguang-lingshen.mjs';
import {nimingLayers, huangguLayers} from '../simulator/spirits/3524-qiaolienide.mjs';
import {getScales} from '../simulator/spirits/4500-wuxinchan.mjs';
import {getWudao} from '../simulator/spirits/4766-miezhan-gaia.mjs';
import {isXinAlive, isXinDead} from '../simulator/spirits/3788-hunyuan-tianzun.mjs';
import {ningjieLayers} from '../simulator/spirits/3711-shengguang-monika.mjs';
import {heroGloryLayers, wuzhuTurns, weiqieTurns} from '../simulator/spirits/4800-wujishengwu.mjs';
import {devilCurseLayers} from '../simulator/effects/meta-batch4b.mjs';
import {starDialTicks, isStarDialReturning} from '../simulator/spirits/4677-starsoul.mjs';
import {hasGammaCritGuard} from '../simulator/spirits/3896-gamma.mjs';
import {STAT_KEYS} from '../simulator/effects/ops.mjs';
import {getPublicNeutralStats, HISTORY_LEN} from './live-memory.mjs';

export {HISTORY_LEN};
export const GLOBAL_DIM = 42;
export const FIGHTER_DIM = 171;
export const ACTION_DIM = 34;
export const HISTORY_DIM = 20;
export const HISTORY_ID_DIM = 4;
export const MAX_STATUS_ID = 28;
// Modeled abnormal statuses with engine ID > 28 not already placed at indices 90..92 (29星赐/31砥砺/33星哲):
// 163: 空定(30), 164: 雷解(32), 165: 神游(34), 166: 渐冻(35), 167: 狂暴(36), 168: 星赎(37), 169: 凝滞(38), 170: 抵抗异常(39)
export const EXTRA_STATUS_IDS = Object.freeze([30, 32, 34, 35, 36, 37, 38, 39]);
const EXTRA_STATUS_OFFSET = new Map([
  [30, 0], [32, 1], [34, 2], [35, 3], [36, 4], [37, 5], [38, 6], [216, 6], [39, 7],
]);
// Core 6 Peak control status IDs encoded for build-aware resistance features: 睡眠(8), 害怕(7), 疲惫(6), 麻痹(5), 冰封(16), 焚烬(20)
const CORE_RES_IDS = [8, 7, 6, 5, 16, 20];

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
const TAG_CLEAR_ROUND = new Set([33, 679, 781, 879, 901, 913, 928, 942, 945, 959, 1114, 1124, 1179, 1224, 1234, 1237, 1297, 1370, 1372, 1423, 1523, 1738, 1756, 1850, 1877, 1979, 2001, 2331, 2336, 2369, 2433]);
const TAG_CLEAR_OR_STEAL_UP = new Set([33, 143, 485, 548, 805, 859, 872, 905, 970, 985, 995, 1061, 1232, 1361, 1471, 1897, 1974, 1979, 2612]);
const TAG_INFLICT_CONTROL = new Set([10, 15, 16, 22, 94, 163, 176, 470, 603, 936, 1040, 1106, 1231, 1322, 1337, 1365, 1372, 1756, 1837, 2001, 2096, 2337, 2533, 2579, 2615, 2616]);
const TAG_STATUS_IMMUNE = new Set([48, 191, 928, 1440, 1700, 1935]);
const TAG_HEAL = new Set([1, 43, 57, 77, 89, 153, 417, 450, 505, 532, 597, 615, 651, 707, 717, 762, 791, 796, 801, 837, 894, 923, 929, 955, 971, 1039, 1065, 1067, 1239, 1290, 1396, 1793, 1842, 1875, 1924, 1927, 1983, 2171, 2327, 2333, 2590, 2613]);
const TAG_BUFF = new Set([4, 433, 523, 585, 626, 749, 806, 843, 885, 946, 959, 1001, 1166, 1172, 1283, 2376, 2621]);
const TAG_BLOCK_STATUS = new Set([478, 695, 781, 872, 936, 980, 985, 1019, 1756, 2369, 2433, 2616]);
const TAG_DEFENSE_OR_SHIELD = new Set([44, 46, 49, 50, 52, 58, 77, 78, 125, 128, 408, 426, 432, 463, 491, 693, 811, 871, 1235, 1751, 1792, 1973, 1975, 2096, 2334, 2615]);
const TAG_FIXED_OR_PINK = new Set([29, 60, 456, 683, 793, 859, 1017, 1206, 1214, 1231, 1336, 1474, 1751, 1791, 1792, 1977, 2330, 2590, 2612]);

// Precomputed bitmask flags for move SideEffect semantic tags (eliminates 9x .some() per move per step)
const TAG_BITS = [
  TAG_CLEAR_ROUND,       // bit 0 -> vec[20]
  TAG_CLEAR_OR_STEAL_UP, // bit 1 -> vec[21]
  TAG_INFLICT_CONTROL,   // bit 2 -> vec[22]
  TAG_STATUS_IMMUNE,     // bit 3 -> vec[23]
  TAG_HEAL,              // bit 4 -> vec[24]
  TAG_BUFF,              // bit 5 -> vec[25]
  TAG_BLOCK_STATUS,      // bit 6 -> vec[26]
  TAG_DEFENSE_OR_SHIELD, // bit 7 -> vec[27]
  TAG_FIXED_OR_PINK,     // bit 8 -> vec[28]
];
const _moveTagCache = new WeakMap();
export function getMoveTagBits(move) {
  let bits = _moveTagCache.get(move);
  if (bits !== undefined) return bits;
  bits = 0;
  const se = move.SideEffect;
  if (se && se.length) {
    for (let i = 0; i < se.length; i++) {
      const id = se[i];
      for (let b = 0; b < 9; b++) {
        if (TAG_BITS[b].has(id)) bits |= (1 << b);
      }
    }
  }
  _moveTagCache.set(move, bits);
  return bits;
}

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

function fighterHasLowPp(f) {
  return Array.isArray(f?.moves) && f.moves.some(m => m && typeof m.pp === 'number' && m.pp <= 1);
}

/**
 * FOW-safe check for #4840 霞冠·星礼's PP<=1 doubled + full-status-immunity mode.
 * In live FOW mode, only the observing player's own fighter PP is legally observable
 * (never leaks opponent hidden move PP).
 */
function visibleXingliLowPp(f, activeOpp, isSelf, isActive, liveMode) {
  if (!f || f.monsterId !== 4840) return false;
  if (!isActive) return isSelf ? fighterHasLowPp(f) : false;
  if (!liveMode) return fighterHasLowPp(f) || fighterHasLowPp(activeOpp);
  const ownActive = isSelf ? f : activeOpp;
  return fighterHasLowPp(ownActive);
}

const TURN_HEAL_OPS = new Set(['heal', 'drain', 'healFrac', 'healFlat', 'healFracPink', 'drainFrac', 'healFracLow']);

export function isLiveFx(e) {
  if (!e) return false;
  if (e.turns != null && e.turns <= 0) return false;
  if (e.spec?.left != null && e.spec.left <= 0) return false;
  return true;
}

export function isTurnHealAura(e) {
  const op = e?.spec?.op;
  if (TURN_HEAL_OPS.has(op)) return true;
  if (op === 'customSkillAura' && typeof e.spec?.kind === 'string' && /heal|drain/i.test(e.spec.kind)) return true;
  return false;
}

function hasActiveSpec(fighter, op) {
  return (fighter.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === op);
}

function encodeFighterInto(f, isSelf, isActive, activeFoe, vec, base, opts = null) {
  if (!opts?.preZeroed) vec.fill(0, base, base + FIGHTER_DIM);
  if (!f) return;
  const liveMode = opts?.obsMode === 'live';
  const revealed = isSelf || isActive || !liveMode || Boolean(opts?.revealed);

  // Unseen opponent bench monster in live Fog-of-War mode:
  // Identity, HP, stats, resistances, and buffs are hidden; only alive status + loading-screen suit are visible!
  if (!isSelf && liveMode && !revealed) {
    vec[base + 0] = 0; // isSelf
    vec[base + 1] = 0; // isActive
    vec[base + 2] = f.hp > 0 ? 1 : 0; // alive ball visible
    vec[base + 3] = f.hp > 0 ? 1.0 : 0.0; // unknown HP defaults to full if alive
    const suitId = f.equipment?.suit?.id ?? null;
    vec[base + 64] = suitId === 'chenxi_zhixing' ? 1 : 0;
    vec[base + 65] = suitId === 'yingyi_caijue' ? 1 : 0;
    vec[base + 82] = 0; // isRevealed = 0
    return;
  }

  let p = base;
  // Core identity & vitality (7)
  // For a revealed opponent monster currently benched in live mode, use its remembered last-seen HP!
  const hpVal = (!isSelf && liveMode && !isActive && opts?.lastSeenHp != null) ? opts.lastSeenHp : f.hp;
  const maxHpVal = (!isSelf && liveMode && !isActive && opts?.lastSeenMaxHp != null) ? opts.lastSeenMaxHp : f.maxHp;
  vec[p++] = isSelf ? 1 : 0;
  vec[p++] = isActive ? 1 : 0;
  vec[p++] = f.hp > 0 ? 1 : 0;
  vec[p++] = clamp(hpVal / Math.max(1, maxHpVal), 0, 1);
  vec[p++] = clamp(maxHpVal / 1000, 0, 2);
  vec[p++] = (isSelf || isActive) ? clamp((f.shield ?? 0) / 1000, 0, 2) : 0;
  vec[p++] = (isSelf || isActive) ? clamp((f.barrier ?? 0) / 1000, 0, 2) : 0;

  // Panel stats (5): in live mode, opponent's hidden EV/nature/title panel is NEVER leaked;
  // use public neutral species baseline stats instead!
  const panelStats = (!isSelf && liveMode)
    ? getPublicNeutralStats(opts?.monsterById?.get(f.monsterId))
    : f.stats;
  vec[p++] = clamp(panelStats.atk / 500, 0, 2);
  vec[p++] = clamp(panelStats.def / 500, 0, 2);
  vec[p++] = clamp(panelStats.spAtk / 500, 0, 2);
  vec[p++] = clamp(panelStats.spDef / 500, 0, 2);
  vec[p++] = clamp(panelStats.spd / 500, 0, 2);

  // 6 Stat stages (6)
  const st = f.stages;
  for (let i = 0; i < STAT_KEYS.length; i++) vec[p++] = (isSelf || isActive) ? clamp((st?.[STAT_KEYS[i]] ?? 0) / 6, -1, 1) : 0;

  // Guard / Aura / Protection flags (10) + precise remaining turn counters.
  // In live Fog-of-War mode, server packets (2505/signs) do NOT expose round-based skill auras
  // (封属 blockStatus on self or foe, 狮盔 blockAttack, 弹控 reflectStatus, 续航, 禁疗, 反伤,
  // 回合增伤/先制/粉伤, 次免/必暴, etc.) — only abnormal status immunity (id 48/191) is visible!
  // Masking these in liveMode eliminates train/live feature mismatch and forces the Transformer
  // to infer them from H=6 turn history, while oracle/teacher paths retain full visibility.
  const fx = (isSelf || isActive) ? (f.effects || []) : [];
  let chargeImm = 0;
  let moonTurns = 0;
  let has821 = 0;
  let hasReflectStatus = 0;
  let hasEvade = 0;
  let hasBlockStatus = 0;
  let maxHealTurns = 0;
  let hasHealDealt = 0;
  let hasHealBlock = 0;
  let hasBlockAtk = 0;
  let hasDmgReflect = 0;
  let outMul = 1;
  let auraPrio = 0;
  let hasTurnFixed = 0;
  let hasTurnStage = 0;
  let clearableCnt = 0;
  let immStatusTurns = 0;
  let reflectStatusTurns = 0;
  let blockStatusTurns = 0;
  let blockAtkTurns = 0;
  let outMulTurns = 0;
  let liangjieTurns = 0;
  let hasLiangjie = false;
  let bafangTurns = 0;
  let hasBafang = false;
  let hasDihuangTao = false;

  for (let i = 0; i < fx.length; i++) {
    const e = fx[i];
    if (!e) continue;
    const op = e.spec?.op;
    const turnsOk = e.turns == null || e.turns > 0;
    const remT = e.turns == null ? 4 : Math.max(0, e.turns);
    if (!e.delay && turnsOk) {
      if (e.id === 48 || e.id === 191 || op === 'immuneStatus' || e.immuneStatus) {
        if (remT > immStatusTurns) immStatusTurns = remT;
      }
      if (!hasLiangjie && op === 'liangjie') { hasLiangjie = true; liangjieTurns = e.turns ?? 0; }
      if (!hasBafang && op === 'bafangZhenwudi') { hasBafang = true; bafangTurns = e.turns ?? 2; }
      if (op === 'dihuangTao') hasDihuangTao = true;
    }
    // Server-visible signs: 60/100/179 (immuneStatusCharges) & 217 (没夜之月 moonNight)
    if (!e.delay) {
      if (op === 'immuneStatusCharges') chargeImm += (e.spec.left ?? 0);
      if (e.turns > 0 && op === 'moonNight' && moonTurns === 0) moonTurns = e.turns;
    }
    if (liveMode) continue;
    if (!e.delay) {
      if (turnsOk) {
        if (e.reflectStatus || (op === 'reflectStatusCharges' && (e.spec.left ?? 0) > 0)) {
          hasReflectStatus = 1;
          if (remT > reflectStatusTurns) reflectStatusTurns = remT;
        }
        if (op === 'evade' || op === 'evadeOrCounterStatus') hasEvade = 1;
        else if (op === 'blockStatus') {
          hasBlockStatus = 1;
          if (remT > blockStatusTurns) blockStatusTurns = remT;
        }
      }
    }
    if (e.id === 821 && turnsOk) has821 = 1;

    if (isLiveFx(e)) {
      if (isTurnHealAura(e)) {
        const rem = e.turns == null ? 4 : e.turns;
        if (rem > maxHealTurns) maxHealTurns = rem;
      }
      if (op === 'healDealt') hasHealDealt = 1;
      if (op === 'healBlock') hasHealBlock = 1;
      if (op === 'blockAttack' && !e.spec?.actsOn) {
        hasBlockAtk = 1;
        if (remT > blockAtkTurns) blockAtkTurns = remT;
      }
      if (op === 'damageReflect') hasDmgReflect = 1;
      if (op === 'outgoingMul' && !e.spec?.actsOn && Number.isFinite(e.spec?.a) && e.spec.a > 0) {
        outMul *= e.spec.a;
        if (remT > outMulTurns) outMulTurns = remT;
      }
      if (op === 'priority' && !e.spec?.actsOn && Number.isFinite(e.spec?.a)) auraPrio += e.spec.a;
      if (
        op === 'fixed' || op === 'fixedAura' || op === 'hpAtkPctDamage' ||
        (op === 'customSkillAura' && typeof e.spec?.kind === 'string' && /fixed|true|pink/i.test(e.spec.kind))
      ) hasTurnFixed = 1;
      if ((op === 'stageVec' || op === 'stageOps' || op === 'turnEndStage' || op === 'turnEndReflectDown') && !e.spec?.foe) {
        hasTurnStage = 1;
      }
      if ((e.kind === 'round' || e.kind === 'turn') && !e.countBased && !e.origin && e.id !== 821) clearableCnt++;
    }
  }

  const atkImmRem = (!liveMode && (isSelf || isActive))
    ? Math.max(f.attackImmuneHits ?? 0, f.attackImmuneTurns ?? 0, f.attackDamageImmuneHits ?? 0, f.attackDamageImmuneTurns ?? 0)
    : 0;
  vec[p++] = (!liveMode && (isSelf || isActive) && (f.attackImmuneHits > 0 || f.attackImmuneTurns > 0)) ? 1 : 0;
  vec[p++] = (!liveMode && (isSelf || isActive) && (f.attackDamageImmuneHits > 0 || f.attackDamageImmuneTurns > 0)) ? 1 : 0;
  vec[p++] = (!liveMode && (isSelf || isActive) && (f.mustCritHits > 0 || f.mustCritTurns > 0)) ? 1 : 0;
  vec[p++] = has821;
  const xingliLowPp = visibleXingliLowPp(f, activeFoe, isSelf, isActive, liveMode);
  vec[p++] = (isSelf || isActive) && (hasStatusImmunity(f) || (isActive && xingliLowPp)) ? 1 : 0;
  vec[p++] = clamp(chargeImm / 3, 0, 1);
  vec[p++] = hasReflectStatus;
  vec[p++] = hasEvade;
  vec[p++] = hasBlockStatus;
  vec[p++] = clamp(moonTurns / 5, 0, 1);

  // 28 abnormal statuses (28)
  const statusBase = p;
  const statuses = (isSelf || isActive) ? f.statuses : null;
  if (statuses && statuses.length) {
    for (let i = 0; i < statuses.length; i++) {
      const s = statuses[i];
      if (s.id >= 1 && s.id <= MAX_STATUS_ID) {
        vec[statusBase + s.id - 1] = s.turns == null ? 1 : clamp(s.turns / 4, 0.2, 1);
      }
    }
  }
  p += MAX_STATUS_ID;

  // Exclusive soul / field state (8) -> 64
  vec[p++] = (isSelf || isActive) ? clamp((f.turnsOnField ?? 0) / 10, 0, 1) : 0;
  vec[p++] = (isSelf || isActive) ? mirrorCount(f) / 4 : 0;
  vec[p++] = (isSelf || isActive) ? shentuLayers(f) / 7 : 0;
  vec[p++] = (isSelf || isActive) ? nimingLayers(f) / 5 : 0;
  vec[p++] = (isSelf || isActive) ? huangguLayers(f) / 5 : 0;
  vec[p++] = (isSelf || isActive) && hasGammaCritGuard(f) ? 1 : 0;
  vec[p++] = f.type === 223 ? 1 : 0;
  vec[p++] = (isSelf || isActive) ? clamp((f.lastAttackTaken ?? 0) / 1000, 0, 2) : 0;

  // Build-awareness features (8): 2 suit one-hot [chenxi_zhixing, yingyi_caijue] + 6 core resistance levels -> 72
  // User-confirmed live Seer rules: opponent suit is visible on loading screen, and 6 core resistances
  // are visible for revealed monsters!
  const suitId = f.equipment?.suit?.id ?? null;
  vec[p++] = suitId === 'chenxi_zhixing' ? 1 : 0;
  vec[p++] = suitId === 'yingyi_caijue' ? 1 : 0;
  const res = f.resistance;
  for (let i = 0; i < CORE_RES_IDS.length; i++) {
    const sid = CORE_RES_IDS[i];
    let pct = 0;
    if (res) {
      if (res.byStatusId && res.byStatusId[sid] != null) pct = res.byStatusId[sid];
      else if (res.primary === sid) pct = res.primaryPct ?? 55;
      else if (res.secondary === sid) pct = res.secondaryPct ?? 18;
      else pct = res.otherPct ?? 5;
    }
    vec[p++] = clamp(pct / 55, 0, 1);
  }

  // Round-class & turn-healing visibility features (10) -> 82 (oracle-only; masked in live FOW)
  if (!liveMode && isActive && activeFoe && activeFoe.effects && activeFoe.effects.length) {
    const foeFx = activeFoe.effects;
    for (let i = 0; i < foeFx.length; i++) {
      const e = foeFx[i];
      if (!isLiveFx(e) || e.spec?.actsOn !== 'foe') continue;
      const op = e.spec?.op;
      const remT = e.turns == null ? 4 : Math.max(0, e.turns);
      if (op === 'blockAttack') {
        hasBlockAtk = 1;
        if (remT > blockAtkTurns) blockAtkTurns = remT;
      }
      if (op === 'outgoingMul' && Number.isFinite(e.spec?.a) && e.spec.a > 0) {
        outMul *= e.spec.a;
        if (remT > outMulTurns) outMulTurns = remT;
      }
      if (op === 'priority' && Number.isFinite(e.spec?.a)) auraPrio += e.spec.a;
    }
  }

  vec[p++] = clamp(maxHealTurns / 4, 0, 1);
  vec[p++] = hasHealDealt;
  vec[p++] = hasHealBlock;
  vec[p++] = hasBlockAtk;
  vec[p++] = hasDmgReflect;
  vec[p++] = clamp(Math.log2(Math.max(0.125, outMul)) / 2, -1, 1);
  vec[p++] = clamp(auraPrio / 3, -1, 1);
  vec[p++] = hasTurnFixed;
  vec[p++] = hasTurnStage;
  vec[p++] = clamp(clearableCnt / 5, 0, 1);

  // Live visibility & precise Buff remaining-turn counts (8) -> 90
  vec[p++] = 1; // isRevealed = 1
  vec[p++] = clamp(immStatusTurns / 5, 0, 1);
  vec[p++] = clamp(reflectStatusTurns / 5, 0, 1);
  vec[p++] = clamp(blockStatusTurns / 4, 0, 1);
  vec[p++] = clamp(blockAtkTurns / 4, 0, 1);
  vec[p++] = clamp(atkImmRem / 3, 0, 1);
  vec[p++] = clamp(outMulTurns / 4, 0, 1);
  vec[p++] = (!isSelf && isActive) ? (opts?.observedSpeedRel ?? 0) : 0;

  // Batch 2/3/4 & new status visibility features (22) -> total 112
  const activeOrSelf = isSelf || isActive;
  let xingciTurns = 0, diliTurns = 0, xingzheTurns = 0;
  if (statuses && statuses.length) {
    for (let i = 0; i < statuses.length; i++) {
      const s = statuses[i];
      if (s.id === 29) xingciTurns = s.turns == null ? 2 : s.turns;
      else if (s.id === 31) diliTurns = s.turns == null ? 1 : s.turns;
      else if (s.id === 33) xingzheTurns = s.turns == null ? 2 : s.turns;
    }
  }
  vec[p++] = clamp(xingciTurns / 4, 0, 1);                                                          // 90: 星赐(29)
  vec[p++] = clamp(diliTurns / 2, 0, 1);                                                            // 91: 砥砺(31)
  vec[p++] = clamp(xingzheTurns / 4, 0, 1);                                                         // 92: 星哲(33)
  vec[p++] = clamp(liangjieTurns / 3, 0, 1);                                                        // 93: 亮节
  vec[p++] = starDialTicks(f) / 12;                                                                 // 94: 星盘刻数(下场保留)
  vec[p++] = activeOrSelf && (f.traitState?.['star:dialGuard']?.l ?? 0) > 0 ? 1 : 0;                // 95: 星盘99%减伤
  vec[p++] = isStarDialReturning(f) ? 1 : 0;                                                        // 96: 星盘回返期
  vec[p++] = heroGloryLayers(f) / 5;                                                                // 97: 无极英雄之耀
  vec[p++] = activeOrSelf ? clamp(wuzhuTurns(f) / 5, 0, 1) : 0;                                     // 98: 武诛剩余回合
  vec[p++] = activeOrSelf ? clamp(weiqieTurns(f) / 3, 0, 1) : 0;                                    // 99: 威怯剩余回合
  vec[p++] = clamp((f.traitState?.['counter:fengxie']?.n ?? 0) / 4, 0, 1);                          // 100: 封邪之嶂(下场保留)
  vec[p++] = clamp((f.traitState?.['counter:liuhunGu']?.n ?? 0) / 4, 0, 1);                         // 101: 留魂之蛊(下场保留)
  vec[p++] = clamp(devilCurseLayers(f) / 10, 0, 1);                                                 // 102: 魔王咒怨(下场保留)
  vec[p++] = f.traitState?.['qiao:jinzu']?.a === 1 ? 1 : 0;                                         // 103: 金祖之龍存活
  vec[p++] = f.traitState?.['qiao:xuanyuan']?.a === 1 ? 1 : 0;                                      // 104: 玄源之㡣存活
  vec[p++] = clamp(ningjieLayers(f) / 5, 0, 1);                                                     // 105: 宁界之律层数
  const wd = activeOrSelf ? getWudao(f) : null;
  vec[p++] = wd ? (wd.path + 1) / 3 : 0;                                                            // 106: 武道(血0.33/邪0.67/天1.0)
  vec[p++] = wd?.reversed ? 1 : 0;                                                                  // 107: 武道逆转
  const sc = getScales(f);
  vec[p++] = sc.countTri / 3;                                                                       // 108: 三色龙鳞(下场保留)
  vec[p++] = activeOrSelf && sc.white ? 1 : 0;                                                      // 109: 白色龙鳞
  const xinRec = f.traitState?.['xin:hp'];
  vec[p++] = isXinAlive(f) ? clamp((xinRec.n ?? 0) / Math.max(1, xinRec.p ?? f.maxHp), 0, 1)
    : (isXinDead(f) ? -1 : 0);                                                                      // 110: 混元「辛」血量/荒神融合(-1)
  vec[p++] = activeOrSelf ? clamp((f.traitState?.['leiyi:awaken']?.l ?? 0) / 3, 0, 1) : 0;          // 111: 雷伊觉醒剩余回合

  // Known/revealed move semantic toolkit (9) + observed skill cast count (1) -> total 122
  // In live mode, enemy slots ONLY expose semantics from `revealedMoves` actually observed in battle!
  let kitBits = 0;
  const moveById = opts?.moveById;
  if (isSelf || !liveMode) {
    const moves = f.moves || [];
    for (let i = 0; i < moves.length; i++) {
      const mv = moveById?.get(moves[i].id) ?? getMoveById(opts?.data, moves[i].id);
      if (mv) kitBits |= getMoveTagBits(mv);
    }
  } else if (opts?.revealedMoveSet && opts.revealedMoveSet.size > 0) {
    for (const id of opts.revealedMoveSet) {
      const mv = moveById?.get(id) ?? getMoveById(opts?.data, id);
      if (mv) kitBits |= getMoveTagBits(mv);
    }
  }
  for (let b = 0; b < 9; b++) {
    vec[p++] = (kitBits & (1 << b)) ? 1 : 0;                                                          // 112..120: 9 move semantic tags
  }
  vec[p++] = clamp((opts?.castCount ?? 0) / 20, 0, 1);                                                // 121: observed skill cast count (~PP spent)

  // Server-visible soul forms, marks & counters across all batches (34) -> total 156
  // Bench-persistent buffs are exposed for self and revealed opponent bench slots;
  // switch-cleared / active-only buffs are gated by `activeOrSelf`.
  const ts = f.traitState || null;
  const xyFormVal = ts?.['xy:form']?.v;
  vec[p++] = xyFormVal === 'shengyu' ? 1 : (xyFormVal === 'xieyan' ? -1 : 0);                         // 122: 圣谕邪魇形态 (+1圣谕 / -1邪魇)
  vec[p++] = activeOrSelf ? clamp((ts?.['xy:marks']?.shenggao ?? 0) / 3, 0, 1) : 0;                   // 123: 圣告层数
  vec[p++] = activeOrSelf ? clamp((ts?.['xy:marks']?.xiehui ?? 0) / 3, 0, 1) : 0;                     // 124: 邪诲层数
  vec[p++] = activeOrSelf ? clamp((ts?.iceCurseTurns ?? 0) / 4, 0, 1) : 0;                            // 125: 极度冰凌 冰呪剩余回合
  vec[p++] = activeOrSelf && ts?.xinghuangProtectActive
    ? clamp((ts?.xinghuangProtectTurns ?? 1) / 3, 0, 1) : 0;                                          // 126: 星皇之佑剩余回合
  vec[p++] = clamp((ts?.['suojie:mh']?.mq ?? 0) / 3, 0, 1);                                           // 127: 索杰德尔 命起(下场保留)
  vec[p++] = clamp((ts?.['suojie:mh']?.hl ?? 0) / 3, 0, 1);                                           // 128: 索杰德尔 魂落(下场保留)
  vec[p++] = activeOrSelf && (ts?.['sate:dust']?.a ?? 0) > 0 ? 1 : 0;                                 // 129: 萨特 黯穹之尘
  vec[p++] = clamp((ts?.['ds:compute']?.n ?? 0) / 10, 0, 1);                                          // 130: 极渊 算力(下场保留)
  vec[p++] = clamp((ts?.kongyuanPoems ?? 0) / 12, 0, 1);                                              // 131: 空元行者 空妄诗章(下场保留)
  vec[p++] = clamp((ts?.xituoWill ?? 0) / 20, 0, 1);                                                  // 132: 希拓 战意(下场保留)
  vec[p++] = (ts?.xituoDestinyShelter || ts?.['xituo:destinyShelter']?.a === 1) ? 1 : 0;              // 133: 希拓 命运庇护(下场保留)
  vec[p++] = clamp((ts?.['counter:chiyong']?.n ?? 0) / 5, 0, 1);                                      // 134: 米斯蒂克 蚩庸之锁(下场保留)
  vec[p++] = clamp((ts?.['counter:leichen']?.n ?? 0) / 4, 0, 1);                                      // 135: 万霆雷伊 雷辰(下场保留)
  vec[p++] = clamp((ts?.['counter:chenlv']?.n ?? 0) / 4, 0, 1);                                       // 136: 万霆雷伊 辰律(下场保留)
  vec[p++] = clamp((ts?.['counter:qionghua']?.n ?? 0) / 4, 0, 1);                                     // 137: 圣光莫妮卡 琼华之庇(下场保留)
  vec[p++] = clamp((ts?.['counter:yanjiu']?.n ?? 0) / 6, 0, 1);                                       // 138: 魂帝 咽咎尸骸(下场保留)
  vec[p++] = clamp((ts?.['counter:qitun']?.n ?? 0) / 5, 0, 1);                                        // 139: 玄武 气吞山河(下场保留)
  vec[p++] = ts?.['xuanwu:bafangPerm']?.a === 1 ? 1
    : (hasBafang ? clamp(bafangTurns / 4, 0.25, 1) : 0);                                              // 140: 玄武 八方真武帝(永久/回合)
  vec[p++] = hasDihuangTao ? 1 : 0;                                                                   // 141: 帝皇之戎 「讨」标记
  vec[p++] = activeOrSelf && ts?.['aiou:duel']?.a === 1 ? 1 : 0;                                      // 142: 艾欧丽娅 骑士决斗
  vec[p++] = activeOrSelf && ts?.['aiou:duelDefeat']?.a === 1 ? 1 : 0;                                // 143: 艾欧丽娅 骑士决斗·落败
  vec[p++] = clamp((ts?.yingzhengSeals ?? 0) / 6, 0, 1);                                              // 144: 嬴政 永昌玺(下场保留)
  vec[p++] = activeOrSelf ? clamp((ts?.yingzhengJunlinTurns ?? 0) / 3, 0, 1) : 0;                     // 145: 嬴政 君临天下剩余回合
  vec[p++] = clamp((ts?.['zy:ld']?.n ?? 0) / 7, 0, 1);                                                // 146: 赵云 龙胆(下场保留)
  vec[p++] = clamp((ts?.['moruier:cores']?.n ?? 0) / 3, 0, 1);                                        // 147: 茉蕊儿 灵茉之芯(下场保留)
  vec[p++] = activeOrSelf ? clamp((ts?.['moruier:blessing']?.l ?? 0) / 4, 0, 1) : 0;                  // 148: 茉蕊儿 芳馨祝福剩余回合
  vec[p++] = clamp((ts?.leoSundial ?? 0) / 5, 0, 1);                                                  // 149: 莱奥 旧日之晷(下场保留)
  vec[p++] = clamp((ts?.leoZhoubian ?? 0) / 5, 0, 1);                                                 // 150: 莱奥 宙变之殢(下场保留)
  vec[p++] = activeOrSelf ? clamp((ts?.glThunder ?? 0) / 5, 0, 1) : 0;                                // 151: 圣光格劳瑞 神圣之霆
  vec[p++] = clamp((ts?.glRongguang ?? 0) / 3, 0, 1);                                                 // 152: 圣光格劳瑞 荣光之裁(下场保留)
  vec[p++] = clamp((ts?.glBailian ?? 0) / 3, 0, 1);                                                   // 153: 格劳恩斯觉醒 百炼之炎(下场保留)
  vec[p++] = clamp((ts?.['yueying:dongtianji']?.n ?? 0) / 5, 0, 1);                                   // 154: 月影 天机(下场保留)
  vec[p++] = ts?.['zax:fifthLocked']?.a === 1 ? 1 : 0;                                                // 155: 咤克斯 第五废除(下场保留)

  // Batch 14 server-visible soul buffs & marks (7) -> total 163
  vec[p++] = activeOrSelf && ts?.['weiyue:yongjun']?.a === 1 ? 1 : 0;                                 // 156: 卫岳 拥君之盾(Sign 45)
  vec[p++] = activeOrSelf && ts?.['weiyue:jueyuan']?.a === 1 ? 1 : 0;                                 // 157: 卫岳 绝缘之罩(Sign 46)
  vec[p++] = activeOrSelf && xingliLowPp ? 1 : 0;                                                     // 158: 霞冠·星礼 PP<=1 翻倍免控态(FOW-safe)
  vec[p++] = activeOrSelf && ts?.['mhwt:bao']?.a === 1 ? 1 : 0;                                       // 159: 梅赫维特 「曝」(Sign 141)
  vec[p++] = activeOrSelf ? clamp((Array.isArray(ts?.mhwtLyrics) ? ts.mhwtLyrics.length : 0) / 4, 0, 1) : 0; // 160: 梅赫维特 唱词句数(Sign 142, 0..4)
  vec[p++] = activeOrSelf && ts?.['lusiwang:starSea']?.a === 1
    ? clamp((ts['lusiwang:starSea'].l ?? 1) / 3, 0.25, 1) : 0;                                        // 161: 星光·鲁斯王 星海之浸(Sign 97)
  vec[p++] = f.monsterId === 4648 && ts?.lusiwangReviveUsed ? 1 : 0;                                  // 162: 星光·鲁斯王 100级复活已消耗(下场保留)

  // Extended abnormal statuses > 28 (8) -> total 171
  // Covers all remaining STATUS_DEFS IDs not in [1..28] or [29,31,33]:
  // 163: 空定(30), 164: 雷解(32), 165: 神游(34), 166: 渐冻(35), 167: 狂暴(36), 168: 星赎(37), 169: 凝滞(38/216), 170: 抵抗异常(39)
  const extraStatusBase = p;
  if (statuses && statuses.length) {
    for (let i = 0; i < statuses.length; i++) {
      const s = statuses[i];
      const off = EXTRA_STATUS_OFFSET.get(s.id);
      if (off !== undefined) {
        vec[extraStatusBase + off] = s.turns == null ? 1 : clamp(s.turns / 4, 0.2, 1);
      }
    }
  }
  p += EXTRA_STATUS_IDS.length;
}

function encodeFighter(f, isSelf, isActive, activeFoe = null) {
  const vec = new Float32Array(FIGHTER_DIM);
  encodeFighterInto(f, isSelf, isActive, activeFoe, vec, 0);
  return vec;
}

/** Deterministic expected attack damage preview (AlphaDefect engine-computed consequence). */
export function previewAttackDamage(self, target, move, data, slot = null) {
  if (!move) return {dmg: 0, afterShield: 0, factor: 1, stab: 1};
  const cat = Number(move.Category);
  if (cat !== 1 && cat !== 2) return {dmg: 0, afterShield: 0, factor: 1, stab: 1};
  if (hasSubjugated(self)) return {dmg: 0, afterShield: 0, factor: 1, stab: 1};
  const se = move.SideEffect;
  const effectiveMoveType = (self.type === 223 && se && (se.includes(2603) || se.includes(2468))) ? 223 : move.Type;
  const factor = effectiveness(effectiveMoveType, target.type, data);
  const stab = stabMultiplier(self.type, effectiveMoveType, data);
  let power = move.Power ?? 0;
  if (power === 0 && se?.includes(1470)) power = 160;
  if (power === 0 && se?.includes(2468)) {
    const layers = shentuLayers(self);
    const powers = [90, 150, 0, 80, 150, 90, 160];
    for (let i = 0; i < Math.min(layers, powers.length); i++) power += powers[i] * 0.25;
  }
  const gemEffects = slot?.gemId ? resolveGemEffects(slot.gemId, data?.gems) : null;
  if (gemEffects?.length && power > 0) {
    for (let i = 0; i < gemEffects.length; i++) {
      const bonus = GEM_POWER_BONUS[gemEffects[i].id];
      if (bonus) power += bonus;
    }
  }
  if (power <= 0 || factor === 0) return {dmg: 0, afterShield: 0, factor, stab};
  const atk = attackStat(self, cat === 1 ? 'atk' : 'spAtk', target);
  const def = defenseStat(target, cat === 1 ? 'def' : 'spDef', false, self);
  let mult = 1;
  const selfStatuses = self.statuses;
  if (selfStatuses?.length) {
    for (let i = 0; i < selfStatuses.length; i++) {
      if (selfStatuses[i].id === 29) { mult *= 1.3; break; } // 星赐 +30%
    }
  }
  if (weiqieTurns(self) > 0) mult *= 0.4; // 威怯 -60%
  if (wuzhuTurns(self) > 0 && self.hp * 2 < self.maxHp) mult *= 0.5; // 武诛低半血 -50%
  if (wuzhuTurns(target) > 0 && target.hp * 2 > target.maxHp) mult *= 1.5; // 武诛高半血 +50%
  if ((target.traitState?.['star:dialGuard']?.l ?? 0) > 0 && !se?.includes(2503)) mult *= 0.01; // 天启星魂99%减伤
  if (self.monsterId === 4510 && self.traitState?.['weiyue:yongjun']?.a === 1) {
    mult *= 1.5; // 卫岳 拥君之盾 +50%
    if (se?.includes(1976)) mult *= 2; // 36613 潇·吾主沉浮 翻倍
  }
  if (self.monsterId === 4840) {
    mult *= 1.15; // 霞冠·星礼 基础+15%
    if (se?.includes(2100) && (self.shield ?? 0) > 0) mult *= 2; // 38162 护盾翻倍
  }
  if (target.monsterId === 4840) mult *= 0.85; // 霞冠·星礼 基础-15%
  if (target.monsterId === 4853 && Array.isArray(target.traitState?.mhwtLyrics) && target.traitState.mhwtLyrics.length > 0) {
    mult *= Math.max(0.25, 1 - 0.15 * Math.min(4, target.traitState.mhwtLyrics.length)); // 梅赫维特 唱词减伤
  }
  if (gemEffects?.length) {
    for (let i = 0; i < gemEffects.length; i++) {
      const ge = gemEffects[i];
      if (ge.id === 1707 && factor > 1) mult *= 1 + (ge.args?.[0] ?? 0) / 100; // 绝命宝石
      else if (ge.id === 2183 && self.stages && STAT_KEYS.some(k => (self.stages[k] ?? 0) > 0)) {
        mult *= 1 + (ge.args?.[0] ?? 0) / 100; // 强能宝石
      } else if (ge.id === 2215 && slot?.maxPp > 0) {
        const spentSteps = Math.floor(((slot.maxPp - (slot.pp ?? slot.maxPp)) * 5) / slot.maxPp);
        if (spentSteps > 0) mult *= 1 + (spentSteps * (ge.args?.[0] ?? 0)) / 100; // 竭力宝石
      }
    }
  }
  const hardMul = characteristicHardnessMul(target);
  const offCharMul = characteristicOffenseMul(self, move.Category);
  const raw = Math.floor(attackRollRaw(self.level ?? 100, power, atk, def, factor, stab, 236 / 255, mult) * hardMul * offCharMul);
  const afterShield = Math.max(0, raw - (target.shield ?? 0));
  return {dmg: raw, afterShield, factor, stab};
}

/** Matchup summary for candidate fighter `cand` vs `foe` (used for switch-in token features & bot heuristics). */
export function previewMatchup(cand, foe, data, moveById) {
  let bestOffFactor = 1;
  let bestCandDmg = 0;
  const candMoves = cand.moves;
  if (candMoves?.length) {
    for (let i = 0; i < candMoves.length; i++) {
      const slot = candMoves[i];
      if (slot.pp <= 0) continue;
      const mv = moveById?.get(slot.id) ?? getMoveById(data, slot.id);
      if (!mv) continue;
      const cat = Number(mv.Category);
      if (cat !== 1 && cat !== 2) continue;
      const prev = previewAttackDamage(cand, foe, mv, data, slot);
      if (prev.factor > bestOffFactor) bestOffFactor = prev.factor;
      if (prev.dmg > bestCandDmg) bestCandDmg = prev.dmg;
    }
  }
  let worstDefFactor = 1;
  let worstFoeDmg = 0;
  const foeMoves = foe.moves;
  if (foeMoves?.length) {
    for (let i = 0; i < foeMoves.length; i++) {
      const slot = foeMoves[i];
      if (slot.pp <= 0) continue;
      const mv = moveById?.get(slot.id) ?? getMoveById(data, slot.id);
      if (!mv) continue;
      const cat = Number(mv.Category);
      if (cat !== 1 && cat !== 2) continue;
      const prev = previewAttackDamage(foe, cand, mv, data, slot);
      if (prev.factor > worstDefFactor) worstDefFactor = prev.factor;
      if (prev.dmg > worstFoeDmg) worstFoeDmg = prev.dmg;
    }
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

const PUB_PROXY_MOVES_CACHE = new WeakMap();
function getCachedPublicProxyMoves(pubMoveIds) {
  let rec = PUB_PROXY_MOVES_CACHE.get(pubMoveIds);
  if (!rec) {
    const idSet = new Set(pubMoveIds);
    const arr = Array.from(idSet, id => ({id, pp: 5}));
    rec = {idSet, arr};
    PUB_PROXY_MOVES_CACHE.set(pubMoveIds, rec);
  }
  return rec;
}

function countTruthyVals(obj) {
  if (!obj || typeof obj !== 'object') return 0;
  let c = 0;
  for (const k in obj) if (obj[k]) c++;
  return c;
}

export function encodeObservationInto(
  state,
  side,
  {data, monsterVocab, moveVocab, moveById, monsterById = null, publicMoveIdsByMonster = null, teamSize = null, obsMode = 'live'},
  views,
  envIdx,
  liveView = null,
) {
  const self = state.fighters[side];
  const foe = state.fighters[1 - side];
  const hasTeams = isTeamBattle(state);
  const K = teamSize ?? (hasTeams ? state.teams[side].length : 1);
  const numFighters = 2 * K;
  const numActions = numActionsForTeamSize(K);
  const selfTeam = hasTeams ? state.teams[side] : [self];
  const foeTeam = hasTeams ? state.teams[1 - side] : [foe];
  const selfAct = hasTeams ? state.active[side] : 0;
  const foeAct = hasTeams ? state.active[1 - side] : 0;
  const maxRounds = state.maxRounds ?? (K > 1 ? 49 : 10);
  const isLive = obsMode === 'live';

  // Resolve monster lookup lazily if caller didn't pre-build monsterById
  let monMap = monsterById;
  if (!monMap && isLive && data?.monsters) {
    if (!data._monsterByIdCache) {
      data._monsterByIdCache = new Map(data.monsters.map(m => [m.ID, m]));
    }
    monMap = data._monsterByIdCache;
  }

  // Build a zero-leak public proxy of active `foe` in live mode (public neutral stats + public/revealed moves)
  let previewFoe = foe;
  let foeSpdRef;
  const selfSpd = actingSpeed(self, foe, state);
  let obsSpeedRel = 0;
  if (isLive) {
    const foeMon = monMap?.get(foe.monsterId);
    const pubStats = getPublicNeutralStats(foeMon);
    const foeSpdStage = foe.stages?.spd ?? 0;
    foeSpdRef = Math.max(1, Math.floor(pubStats.spd * stageMultiplier(foeSpdStage)));
    const pubMoveIds = publicMoveIdsByMonster?.get(foe.monsterId) ?? null;
    const revSet = liveView?.revealedMoves?.[foeAct];
    let proxyMoves;
    if (pubMoveIds && pubMoveIds.length) {
      const cached = getCachedPublicProxyMoves(pubMoveIds);
      let hasExtra = false;
      if (revSet && revSet.size > 0) {
        for (const id of revSet) {
          if (!cached.idSet.has(id)) { hasExtra = true; break; }
        }
      }
      if (!hasExtra) {
        proxyMoves = cached.arr;
      } else {
        const merged = new Set(cached.idSet);
        for (const id of revSet) merged.add(id);
        proxyMoves = Array.from(merged, id => ({id, pp: 5}));
      }
    } else if (revSet && revSet.size) {
      proxyMoves = Array.from(revSet, id => ({id, pp: 5}));
    } else {
      proxyMoves = (foe.moves || []).map(m => ({id: m.id, pp: 5}));
    }
    previewFoe = {
      ...foe,
      stats: pubStats,
      moves: proxyMoves,
    };
    const key = `${selfAct}:${foeAct}`;
    const rawRel = liveView?.speedRel?.get(key) ?? 0;
    const mySpdSt = self.stages?.spd ?? 0;
    if (rawRel > 0 && mySpdSt >= foeSpdStage) obsSpeedRel = 1;
    else if (rawRel < 0 && mySpdSt <= foeSpdStage) obsSpeedRel = -1;
    else if (mySpdSt - foeSpdStage >= 2) obsSpeedRel = 1;
    else if (foeSpdStage - mySpdSt >= 2) obsSpeedRel = -1;
  } else {
    foeSpdRef = actingSpeed(foe, self, state);
    obsSpeedRel = selfSpd > foeSpdRef ? 1 : selfSpd < foeSpdRef ? -1 : 0;
  }

  // 1. Global context [24]
  const gOut = views.global;
  const gBase = envIdx * GLOBAL_DIM;
  let selfAlive = 0, foeAlive = 0, selfHpSum = 0, foeHpSum = 0;
  for (let k = 0; k < selfTeam.length; k++) {
    const f = selfTeam[k];
    if (f.hp > 0) selfAlive++;
    selfHpSum += Math.max(0, f.hp) / Math.max(1, f.maxHp);
  }
  for (let k = 0; k < foeTeam.length; k++) {
    const f = foeTeam[k];
    if (f.hp > 0) foeAlive++;
    if (!isLive || k === foeAct) {
      foeHpSum += Math.max(0, f.hp) / Math.max(1, f.maxHp);
    } else if (f.hp <= 0) {
      foeHpSum += 0;
    } else if (liveView?.revealed?.[k]) {
      foeHpSum += Math.max(0, liveView.lastSeenHp[k]) / Math.max(1, liveView.lastSeenMaxHp[k]);
    } else {
      foeHpSum += 1.0; // unseen living bench pet assumed full HP
    }
  }
  const invK = 1 / Math.max(1, K);

  gOut[gBase + 0] = clamp((state.round ?? 0) / maxRounds, 0, 1);
  gOut[gBase + 1] = clamp((maxRounds - (state.round ?? 0)) / maxRounds, 0, 1);
  gOut[gBase + 2] = (state.challenger ?? 0) === side ? 1 : 0;
  gOut[gBase + 3] = clamp((state.prevRoundFixedDmg ?? 0) / 1000, 0, 2);
  gOut[gBase + 4] = clamp(self.hp / Math.max(1, self.maxHp) - foe.hp / Math.max(1, foe.maxHp), -1, 1);
  gOut[gBase + 5] = obsSpeedRel;
  gOut[gBase + 6] = clamp(selfSpd / Math.max(1, foeSpdRef) - 1, -1, 1);
  gOut[gBase + 7] = selfAlive * invK;
  gOut[gBase + 8] = foeAlive * invK;
  gOut[gBase + 9] = selfHpSum * invK;
  gOut[gBase + 10] = foeHpSum * invK;
  gOut[gBase + 11] = state.phase === 'switch' ? 1 : 0;
  gOut[gBase + 12] = hasOverclock(self) ? 1 : 0;
  gOut[gBase + 13] = hasSubjugated(foe) ? 1 : 0;

  // Previous-turn public combat log features [14..23] (legally observable in live Seer!)
  const lt = liveView?.lastTurn;
  gOut[gBase + 14] = lt?.hasPrev ?? 0;
  gOut[gBase + 15] = lt?.selfWentFirst ?? 0;
  gOut[gBase + 16] = lt?.equalPrioRace ?? 0;
  gOut[gBase + 17] = lt?.foePhys ?? 0;
  gOut[gBase + 18] = lt?.foeSpec ?? 0;
  gOut[gBase + 19] = lt?.foeStatus ?? 0;
  gOut[gBase + 20] = lt?.foeSwitchOrItem ?? 0;
  gOut[gBase + 21] = clamp(lt?.foeMovePrio ?? 0, -1, 1);
  gOut[gBase + 22] = clamp(lt?.foeDmgDealtRatio ?? 0, 0, 2);
  gOut[gBase + 23] = clamp(lt?.selfDmgDealtRatio ?? 0, 0, 2);

  // Team-level public sideState features [24..33] (10) -> total 34
  const selfSs = state.sideState?.[side];
  const foeSs = state.sideState?.[1 - side];
  gOut[gBase + 24] = (selfSs?.huangyuBoostPct ?? 0) > 0 ? 1 : 0;
  gOut[gBase + 25] = (foeSs?.huangyuBoostPct ?? 0) > 0 ? 1 : 0;
  gOut[gBase + 26] = selfSs?.goldenWanxiang ? 1 : 0;
  gOut[gBase + 27] = foeSs?.goldenWanxiang ? 1 : 0;
  gOut[gBase + 28] = clamp((selfSs?.xinMarkTurns ?? 0) / 3, 0, 1);
  gOut[gBase + 29] = clamp((foeSs?.xinMarkTurns ?? 0) / 3, 0, 1);
  gOut[gBase + 30] = selfSs?.starKeeper?.active ? clamp((selfSs.starKeeper.energy ?? 0) / 1000, 0, 2) : 0;
  gOut[gBase + 31] = foeSs?.starKeeper?.active ? clamp((foeSs.starKeeper.energy ?? 0) / 1000, 0, 2) : 0;
  gOut[gBase + 32] = selfTeam.some(m => m?.monsterId === 4800) ? 1 : 0;
  const foeWujiKnown = !isLive
    ? foeTeam.some(m => m?.monsterId === 4800)
    : (foeTeam.some((m, k) => (k === foeAct || liveView?.revealed?.[k]) && m?.monsterId === 4800)
      || (self.statuses || []).some(s => s.id === 31));
  gOut[gBase + 33] = foeWujiKnown ? 1 : 0;

  // Additional team-level server-visible sideState buffs [34..41] (8) -> total 42
  gOut[gBase + 34] = clamp((selfSs?.pishenFeathers ?? 0) / 7, 0, 1);                                  // 34: 己方闪光皮神 神羽
  gOut[gBase + 35] = clamp((foeSs?.pishenFeathers ?? 0) / 7, 0, 1);                                   // 35: 敌方闪光皮神 神羽
  gOut[gBase + 36] = clamp(countTruthyVals(selfSs?.wuxing) / 4, 0, 1);                                // 36: 己方帝皇铠甲 五行印记数
  gOut[gBase + 37] = clamp(countTruthyVals(foeSs?.wuxing) / 4, 0, 1);                                 // 37: 敌方帝皇铠甲 五行印记数
  gOut[gBase + 38] = clamp(countTruthyVals(selfSs?.oscarBlessings) / 3, 0, 1);                        // 38: 己方奥斯卡 熔/霜/灿加护数
  gOut[gBase + 39] = clamp(countTruthyVals(foeSs?.oscarBlessings) / 3, 0, 1);                         // 39: 敌方奥斯卡 熔/霜/灿加护数
  gOut[gBase + 40] = clamp((selfSs?.shenhun?.items?.length ?? 0) / 4, 0, 1);                          // 40: 己方神魂之器数量
  gOut[gBase + 41] = clamp((foeSs?.shenhun?.items?.length ?? 0) / 4, 0, 1);                           // 41: 敌方神魂之器数量

  // 2. Fighter tokens [2*K, FIGHTER_DIM] + fighter_ids [2*K]
  const preZeroed = Boolean(views._preZeroed);
  const fOut = views.fighters;
  const fIdOut = views.fighterIds;
  const fBase = envIdx * numFighters * FIGHTER_DIM;
  const fIdBase = envIdx * numFighters;
  const selfOpts = {
    obsMode,
    monsterById: monMap,
    moveById,
    data,
    castCount: 0,
    preZeroed,
  };
  for (let k = 0; k < K; k++) {
    const f = selfTeam[k] ?? null;
    selfOpts.castCount = liveView?.selfCastCounts?.[k] ?? 0;
    encodeFighterInto(f, true, k === selfAct, foe, fOut, fBase + k * FIGHTER_DIM, selfOpts);
    fIdOut[fIdBase + k] = f ? (monsterVocab.get(f.monsterId) ?? 0) : 0;
  }
  const foeOpts = {
    obsMode,
    monsterById: monMap,
    moveById,
    data,
    revealed: false,
    lastSeenHp: undefined,
    lastSeenMaxHp: undefined,
    observedSpeedRel: 0,
    revealedMoveSet: null,
    castCount: 0,
    preZeroed,
  };
  for (let k = 0; k < K; k++) {
    const f = foeTeam[k] ?? null;
    const isAct = k === foeAct;
    const isRev = !isLive || isAct || Boolean(liveView?.revealed?.[k]);
    foeOpts.revealed = isRev;
    foeOpts.lastSeenHp = liveView?.lastSeenHp?.[k];
    foeOpts.lastSeenMaxHp = liveView?.lastSeenMaxHp?.[k];
    foeOpts.observedSpeedRel = isAct ? obsSpeedRel : 0;
    foeOpts.revealedMoveSet = liveView?.revealedMoves?.[k] ?? null;
    foeOpts.castCount = isRev ? (liveView?.foeCastCounts?.[k] ?? 0) : 0;
    encodeFighterInto(f, false, isAct, self, fOut, fBase + (K + k) * FIGHTER_DIM, foeOpts);
    fIdOut[fIdBase + K + k] = (f && isRev) ? (monsterVocab.get(f.monsterId) ?? 0) : 0;
  }

  // 3. Action candidate tokens [numActions, 34] + move_ids [numActions] + mask [numActions]
  const mask = getLegalActionMask(state, side, K);
  const mOut = views.mask;
  const mBase = envIdx * numActions;
  const aOut = views.actions;
  const aEnvBase = envIdx * numActions * ACTION_DIM;
  const mvIdOut = views.moveIds;
  const mvIdBase = envIdx * numActions;

  // Avoid allocating regSlots array per call
  const regSlots = [null, null, null, null];
  let regCount = 0;
  let fifthSlot = null;
  for (let i = 0; i < self.moves.length; i++) {
    const m = self.moves[i];
    if (m.fifth) { if (!fifthSlot) fifthSlot = m; }
    else if (regCount < 4) regSlots[regCount++] = m;
  }

  const foeStatusImm = hasStatusImmunity(foe) || visibleXingliLowPp(foe, self, false, true, isLive);
  const foeHasEffects = isLive ? foeStatusImm : (foe.effects?.length ?? 0) > 0;
  let foeHasPosStage = false;
  if (foe.stages) {
    for (let i = 0; i < STAT_KEYS.length; i++) {
      if (foe.stages[STAT_KEYS[i]] > 0) { foeHasPosStage = true; break; }
    }
  }
  const selfOverclock = hasOverclock(self);

  for (let a = 0; a < numActions; a++) {
    const aBase = aEnvBase + a * ACTION_DIM;
    if (!preZeroed) aOut.fill(0, aBase, aBase + ACTION_DIM);
    const isLegal = mask[a] ? 1 : 0;
    mOut[mBase + a] = isLegal;
    if (!preZeroed) mvIdOut[mvIdBase + a] = 0;
    aOut[aBase + 0] = isLegal;

    if (a < 5) {
      const slot = a < 4 ? regSlots[a] : fifthSlot;
      const move = slot ? (moveById?.get(slot.id) ?? getMoveById(data, slot.id)) : null;
      if (slot && move) {
        mvIdOut[mvIdBase + a] = moveVocab.get(move.ID) ?? 0;
        const cat = Number(move.Category);
        const gemEffects = slot.gemId ? resolveGemEffects(slot.gemId, data?.gems) : null;
        let gemPow = 0, gemPrio = 0, gemBonusDmg = 0, gemTagBits = 0;
        if (gemEffects?.length) {
          for (const ge of gemEffects) {
            if (GEM_POWER_BONUS[ge.id] && [1, 2].includes(cat) && (move.Power ?? 0) > 0) gemPow += GEM_POWER_BONUS[ge.id];
            else if (GEM_JI_FENG[ge.id] && self.hp < GEM_JI_FENG[ge.id]) gemPrio += 1;
            else if (GEM_XUN_LEI[ge.id] && foe.hp < GEM_XUN_LEI[ge.id]) gemPrio += 1;
            else if (ge.id === 1528) { gemBonusDmg += ge.args?.[0] ?? 0; gemTagBits |= 256; }
            else if (ge.id === 29) { gemBonusDmg += ge.args?.[0] ?? 0; gemTagBits |= 256; }
            else if (ge.id === 756 || ge.id === 10 || ge.id === 22) gemTagBits |= 4;
            else if (ge.id === 4) gemTagBits |= 32;
            else if (ge.id === 2516 || ge.id === 2522 || ge.id === 2523) gemTagBits |= 128;
          }
        }
        let b14Prio = 0;
        if (move.SideEffect?.includes(1976) && self.traitState?.['weiyue:yongjun']?.a === 1) b14Prio += 1;
        if (move.SideEffect?.includes(1977) && self.traitState?.['weiyue:jueyuan']?.a === 1) b14Prio += 1;
        if (move.SideEffect?.includes(2382) && foe.traitState?.['mhwt:bao']?.a === 1) b14Prio += 1;
        if (self.monsterId === 4355 && self.hp * 2 < Math.max(1, self.maxHp ?? 1)) b14Prio += 1;
        const effPrio = (move.Priority ?? 0) + (selfOverclock ? 1 : 0) + gemPrio + b14Prio;
        aOut[aBase + 1] = cat === 1 ? 1 : 0;
        aOut[aBase + 2] = cat === 2 ? 1 : 0;
        aOut[aBase + 3] = cat === 4 ? 1 : 0;
        aOut[aBase + 6] = a === 4 ? 1 : 0;
        aOut[aBase + 7] = clamp(((move.Power ?? 0) + gemPow) / 160, 0, 1.5);
        aOut[aBase + 8] = clamp(effPrio / 5, -1, 1);
        const effAcc = Math.min(100, (move.Accuracy ?? 100) * characteristicAccuracyMul(self));
        aOut[aBase + 9] = clamp(effAcc / 100, 0, 1);
        aOut[aBase + 10] = move.MustHit ? 1 : 0;
        aOut[aBase + 11] = clamp(slot.pp / Math.max(1, move.MaxPP ?? 5), 0, 1);
        aOut[aBase + 12] = slot.pp <= 1 ? 1 : 0;

        const prev = previewAttackDamage(self, previewFoe, move, data, slot);
        const totalDmg = prev.dmg + gemBonusDmg;
        const totalAfterShield = (prev.afterShield ?? 0) + gemBonusDmg;
        aOut[aBase + 13] = clamp(prev.factor / 4, 0, 1);
        aOut[aBase + 14] = prev.stab > 1 ? 1 : 0;
        aOut[aBase + 15] = clamp(totalDmg / Math.max(1, foe.hp), 0, 2);
        aOut[aBase + 16] = clamp(totalDmg / Math.max(1, foe.maxHp), 0, 2);
        aOut[aBase + 17] = clamp(totalAfterShield / Math.max(1, foe.hp), 0, 2);
        aOut[aBase + 18] = totalAfterShield >= foe.hp && totalDmg > 0 ? 1 : 0;
        aOut[aBase + 19] = effPrio > 0 ? 1 : (obsSpeedRel > 0 ? 0.5 : (selfSpd > foeSpdRef ? 0.25 : 0));

        const bits = getMoveTagBits(move) | gemTagBits;
        const b0 = (bits & 1) ? 1 : 0;
        const b1 = (bits & 2) ? 1 : 0;
        const b2 = (bits & 4) ? 1 : 0;
        aOut[aBase + 20] = b0;
        aOut[aBase + 21] = b1;
        aOut[aBase + 22] = b2;
        aOut[aBase + 23] = (bits & 8) ? 1 : 0;
        aOut[aBase + 24] = (bits & 16) ? 1 : 0;
        aOut[aBase + 25] = (bits & 32) ? 1 : 0;
        aOut[aBase + 26] = (bits & 64) ? 1 : 0;
        aOut[aBase + 27] = (bits & 128) ? 1 : 0;
        aOut[aBase + 28] = (bits & 256) ? 1 : 0;
        aOut[aBase + 29] = b0 && foeHasEffects ? 1 : 0;
        aOut[aBase + 30] = b1 && foeHasPosStage ? 1 : 0;
        aOut[aBase + 31] = b2 && !foeStatusImm ? 1 : 0;
      }
    } else if (a === 5) {
      aOut[aBase + 4] = 1;
      const missing = Math.max(0, self.maxHp - self.hp);
      aOut[aBase + 15] = clamp(Math.min(250, missing) / Math.max(1, self.maxHp), 0, 1);
      aOut[aBase + 16] = self.hp < self.maxHp * 0.4 ? 1 : 0;
    } else if (a === 6) {
      aOut[aBase + 5] = 1;
      let zeroCount = 0, lowCount = 0;
      const mlen = self.moves.length;
      for (let i = 0; i < mlen; i++) {
        const pp = self.moves[i].pp;
        if (pp === 0) zeroCount++;
        if (pp <= 1) lowCount++;
      }
      aOut[aBase + 15] = zeroCount / Math.max(1, mlen);
      aOut[aBase + 16] = lowCount / Math.max(1, mlen);
    } else {
      const k = a - 7;
      const cand = selfTeam[k];
      aOut[aBase + 32] = 1;
      aOut[aBase + 33] = state.phase === 'switch' ? 1 : 0;
      if (cand && cand.hp > 0) {
        const mu = previewMatchup(cand, previewFoe, data, moveById);
        let ppSum = 0;
        const cMoves = cand.moves;
        for (let i = 0; i < cMoves.length; i++) {
          ppSum += cMoves[i].pp / Math.max(1, (moveById?.get(cMoves[i].id) ?? getMoveById(data, cMoves[i].id))?.MaxPP ?? 5);
        }
        const ppAvg = ppSum / Math.max(1, cMoves.length);
        aOut[aBase + 7] = clamp(cand.hp / Math.max(1, cand.maxHp), 0, 1);
        aOut[aBase + 8] = cand.stats.spd > foeSpdRef ? 1 : 0;
        aOut[aBase + 9] = clamp(cand.stats.spd / Math.max(1, foeSpdRef) - 1, -1, 1);
        aOut[aBase + 10] = k / Math.max(1, K - 1);
        aOut[aBase + 11] = clamp(ppAvg, 0, 1);
        aOut[aBase + 13] = clamp(mu.bestOffFactor / 4, 0, 1);
        aOut[aBase + 14] = clamp(mu.worstDefFactor / 4, 0, 1);
        aOut[aBase + 15] = clamp(mu.bestCandDmg / Math.max(1, foe.hp), 0, 2);
        aOut[aBase + 16] = clamp(mu.worstFoeDmg / Math.max(1, cand.hp), 0, 2);
        aOut[aBase + 17] = mu.bestCandDmg >= foe.hp && mu.bestCandDmg > 0 ? 1 : 0;
        aOut[aBase + 18] = mu.worstFoeDmg < cand.hp * 0.5 ? 1 : 0;
        aOut[aBase + 19] = foeHasPosStage ? 1 : 0;
      }
    }
  }

  // 4. Recent-turn History tokens [HISTORY_LEN, HISTORY_DIM] + history_ids [HISTORY_LEN, 4]
  if (views.history && views.historyIds) {
    const hOut = views.history;
    const hIdOut = views.historyIds;
    const hEnvBase = envIdx * HISTORY_LEN * HISTORY_DIM;
    const hIdEnvBase = envIdx * HISTORY_LEN * HISTORY_ID_DIM;
    if (!preZeroed) {
      hOut.fill(0, hEnvBase, hEnvBase + HISTORY_LEN * HISTORY_DIM);
      hIdOut.fill(0, hIdEnvBase, hIdEnvBase + HISTORY_LEN * HISTORY_ID_DIM);
    }
    const histList = liveView?.history;
    const slotDenom = Math.max(1, K - 1);
    if (Array.isArray(histList) && histList.length > 0) {
      const cnt = Math.min(HISTORY_LEN, histList.length);
      for (let h = 0; h < cnt; h++) {
        const rec = histList[h];
        if (!rec || !rec.valid) continue;
        const hb = hEnvBase + h * HISTORY_DIM;
        const hib = hIdEnvBase + h * HISTORY_ID_DIM;
        hOut[hb + 0] = 1;
        hOut[hb + 1] = (h + 1) / HISTORY_LEN;
        const mk = Number(rec.myActKind ?? 3);
        if (mk >= 0 && mk < 4) hOut[hb + 2 + mk] = 1;
        const fk = Number(rec.foeActKind ?? 3);
        if (fk >= 0 && fk < 4) hOut[hb + 6 + fk] = 1;
        hOut[hb + 10] = Number(rec.selfWentFirst ?? 0);
        hOut[hb + 11] = Number(rec.equalPrioRace ?? 0);
        hOut[hb + 12] = clamp(Number(rec.selfDmgRatio ?? 0), 0, 2);
        hOut[hb + 13] = clamp(Number(rec.foeDmgRatio ?? 0), 0, 2);
        hOut[hb + 14] = rec.selfDied ? 1 : 0;
        hOut[hb + 15] = rec.foeDied ? 1 : 0;
        hOut[hb + 16] = K > 1 ? clamp(Number(rec.mySlot ?? 0) / slotDenom, 0, 1) : 0;
        hOut[hb + 17] = K > 1 ? clamp(Number(rec.foeSlot ?? 0) / slotDenom, 0, 1) : 0;
        hOut[hb + 18] = rec.mySkillFailed ? 1 : 0;
        hOut[hb + 19] = rec.foeSkillFailed ? 1 : 0;
        hIdOut[hib + 0] = rec.myPetId ? (monsterVocab.get(rec.myPetId) ?? 0) : 0;
        hIdOut[hib + 1] = rec.foePetId ? (monsterVocab.get(rec.foePetId) ?? 0) : 0;
        hIdOut[hib + 2] = rec.myMoveId ? (moveVocab.get(rec.myMoveId) ?? 0) : 0;
        hIdOut[hib + 3] = rec.foeMoveId ? (moveVocab.get(rec.foeMoveId) ?? 0) : 0;
      }
    }
  }

  views.needAction[envIdx] = sideNeedsAction(state, side) ? 1 : 0;
}

/**
 * Zero-copy flat TypedArray observation encoder for binary MCTS waves (`rl/bridge.mjs --binary`).
 * Allocates a single contiguous ArrayBuffer (no `Array.from`, no nested JS arrays) so
 * `packObsListBinary` can copy directly with `TypedArray.prototype.set`.
 */
export function encodeObservationPacked(state, side, ctx, liveView = null) {
  const hasTeams = isTeamBattle(state);
  const K = ctx.teamSize ?? (hasTeams ? state.teams[side].length : 1);
  const numFighters = 2 * K;
  const numActions = numActionsForTeamSize(K);
  const gBytes = GLOBAL_DIM * 4;
  const fBytes = numFighters * FIGHTER_DIM * 4;
  const fIdBytes = numFighters * 4;
  const aBytes = numActions * ACTION_DIM * 4;
  const mIdBytes = numActions * 4;
  const maskBytes = (numActions + 3) & ~3;
  const naBytes = 4;
  const hBytes = HISTORY_LEN * HISTORY_DIM * 4;
  const hIdBytes = HISTORY_LEN * HISTORY_ID_DIM * 4;
  const ab = new ArrayBuffer(gBytes + fBytes + fIdBytes + aBytes + mIdBytes + maskBytes + naBytes + hBytes + hIdBytes);
  let off = 0;
  const global = new Float32Array(ab, off, GLOBAL_DIM); off += gBytes;
  const fighters = new Float32Array(ab, off, numFighters * FIGHTER_DIM); off += fBytes;
  const fighterIds = new Int32Array(ab, off, numFighters); off += fIdBytes;
  const actions = new Float32Array(ab, off, numActions * ACTION_DIM); off += aBytes;
  const moveIds = new Int32Array(ab, off, numActions); off += mIdBytes;
  const mask = new Uint8Array(ab, off, numActions); off += maskBytes;
  const needAction = new Uint8Array(ab, off, 1); off += naBytes;
  const history = new Float32Array(ab, off, HISTORY_LEN * HISTORY_DIM); off += hBytes;
  const historyIds = new Int32Array(ab, off, HISTORY_LEN * HISTORY_ID_DIM);
  const views = {
    _packed: true,
    _preZeroed: true,
    global,
    fighters,
    fighterIds,
    actions,
    moveIds,
    mask,
    needAction,
    history,
    historyIds,
  };
  encodeObservationInto(state, side, ctx, views, 0, liveView);
  return views;
}

export function encodeObservation(state, side, ctx, liveView = null) {
  const hasTeams = isTeamBattle(state);
  const K = ctx.teamSize ?? (hasTeams ? state.teams[side].length : 1);
  const numFighters = 2 * K;
  const numActions = numActionsForTeamSize(K);
  const views = {
    global: new Float32Array(GLOBAL_DIM),
    fighters: new Float32Array(numFighters * FIGHTER_DIM),
    fighterIds: new Int32Array(numFighters),
    actions: new Float32Array(numActions * ACTION_DIM),
    moveIds: new Int32Array(numActions),
    mask: new Uint8Array(numActions),
    history: new Float32Array(HISTORY_LEN * HISTORY_DIM),
    historyIds: new Int32Array(HISTORY_LEN * HISTORY_ID_DIM),
    needAction: new Uint8Array(1),
  };
  encodeObservationInto(state, side, ctx, views, 0, liveView);
  const fighters = new Array(numFighters);
  for (let i = 0; i < numFighters; i++) {
    fighters[i] = Array.from(views.fighters.subarray(i * FIGHTER_DIM, (i + 1) * FIGHTER_DIM));
  }
  const actions = new Array(numActions);
  for (let i = 0; i < numActions; i++) {
    actions[i] = Array.from(views.actions.subarray(i * ACTION_DIM, (i + 1) * ACTION_DIM));
  }
  const mask = new Array(numActions);
  for (let i = 0; i < numActions; i++) mask[i] = Boolean(views.mask[i]);
  const history = new Array(HISTORY_LEN);
  const history_ids = new Array(HISTORY_LEN);
  for (let h = 0; h < HISTORY_LEN; h++) {
    history[h] = Array.from(views.history.subarray(h * HISTORY_DIM, (h + 1) * HISTORY_DIM));
    history_ids[h] = Array.from(views.historyIds.subarray(h * HISTORY_ID_DIM, (h + 1) * HISTORY_ID_DIM));
  }
  return {
    global: Array.from(views.global),
    fighters,
    fighter_ids: Array.from(views.fighterIds),
    actions,
    move_ids: Array.from(views.moveIds),
    mask,
    history,
    history_ids,
    need_action: Boolean(views.needAction[0]),
  };
}
