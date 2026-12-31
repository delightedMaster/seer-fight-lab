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
  STATUS_DEFS, hasOverclock, hasSubjugated, hasStatusImmunity,
} from '../simulator/statuses.mjs';
import {observeSpiritPlugin, previewSpiritMoveDamage} from '../simulator/kernel/index.mjs';
import {shentuLayers} from '../simulator/spirits/3311-shengguang-lingshen.mjs';
import {wuweiGualiLayers} from '../simulator/spirits/4661-wuwei.mjs';
import {wuzhuTurns, weiqieTurns} from '../simulator/spirits/4800-wujishengwu.mjs';
import {getPublicNeutralStats, HISTORY_LEN, slotPairKey} from './live-memory.mjs';

export {HISTORY_LEN};
export const GLOBAL_DIM = 48;
export const FIGHTER_DIM = 183;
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

// Precomputed extended SideEffect bit flags packed alongside the 9 semantic tags (eliminates ~300 .includes() scans/obs)
const SE_2603 = 1 << 9;
const SE_2468 = 1 << 10;
const SE_1470 = 1 << 11;
const SE_2503 = 1 << 12;
const SE_1976 = 1 << 13;
const SE_1977 = 1 << 14;
const SE_2100 = 1 << 15;
const SE_2382 = 1 << 16;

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

const _moveMetaCache = new WeakMap();
const _metaByIdMapCache = new WeakMap();

function getMoveMeta(move) {
  let meta = _moveMetaCache.get(move);
  if (meta !== undefined) return meta;
  let tagBits = 0;
  let seFlags = 0;
  const se = move.SideEffect;
  if (se && se.length) {
    for (let i = 0; i < se.length; i++) {
      const id = se[i];
      for (let b = 0; b < 9; b++) {
        if (TAG_BITS[b].has(id)) tagBits |= (1 << b);
      }
      if (id === 2603) seFlags |= SE_2603;
      else if (id === 2468) seFlags |= SE_2468;
      else if (id === 1470) seFlags |= SE_1470;
      else if (id === 2503) seFlags |= SE_2503;
      else if (id === 1976) seFlags |= SE_1976;
      else if (id === 1977) seFlags |= SE_1977;
      else if (id === 2100) seFlags |= SE_2100;
      else if (id === 2382) seFlags |= SE_2382;
    }
  }
  meta = {
    id: move.ID,
    cat: Number(move.Category),
    power: move.Power ?? 0,
    prio: move.Priority ?? 0,
    acc: move.Accuracy ?? 100,
    maxPp: Math.max(1, move.MaxPP ?? 5),
    mustHit: move.MustHit ? 1 : 0,
    type: move.Type,
    tagBits,
    seFlags,
  };
  _moveMetaCache.set(move, meta);
  return meta;
}

function getMoveMetaById(id, moveById, data, metaById) {
  if (metaById) {
    const hit = metaById.get(id);
    if (hit !== undefined) return hit;
  }
  const mv = moveById?.get(id) ?? getMoveById(data, id);
  const meta = mv ? getMoveMeta(mv) : null;
  if (metaById && meta) metaById.set(id, meta);
  return meta;
}

function getMetaCacheForMoveMap(moveById) {
  if (!moveById) return null;
  let cache = _metaByIdMapCache.get(moveById);
  if (!cache) {
    cache = new Map();
    _metaByIdMapCache.set(moveById, cache);
  }
  return cache;
}

export function getMoveTagBits(move) {
  return getMoveMeta(move).tagBits;
}

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const SHENTU_POWERS = [90, 150, 0, 80, 150, 90, 160];

function fighterHasLowPp(f) {
  const moves = f?.moves;
  if (!moves || !moves.length) return false;
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (m && typeof m.pp === 'number' && m.pp <= 1) return true;
  }
  return false;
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

// Module-level reusable opts & scratch buffers for encodeFighterInto (zero per-call allocation)
const _spiritObsCtx = {state: null, side: -1, isSelf: false, isActive: false, liveMode: true};
const _spiritObsOut = {
  reviveAvailable: 0,
  reflectActive: 0,
  storedCounterDmg: 0,
  s0: 0,
  s1: 0,
  s2: 0,
  s3: 0,
};
const _selfFighterOpts = {
  obsMode: 'live',
  state: null,
  side: 0,
  monsterById: null,
  moveById: null,
  metaById: null,
  data: null,
  castCount: 0,
  preZeroed: false,
};
const _foeFighterOpts = {
  obsMode: 'live',
  state: null,
  side: 1,
  monsterById: null,
  moveById: null,
  metaById: null,
  data: null,
  revealed: false,
  lastSeenHp: undefined,
  lastSeenMaxHp: undefined,
  observedSpeedRel: 0,
  revealedMoveSet: null,
  castCount: 0,
  preZeroed: false,
};

// Fast inline characteristic multipliers (exact match to simulator/equipment/characteristics.mjs)
function fastHardnessMul(f) {
  return f.characteristic === 'jianying' ? 0.9 : 1;
}
function fastOffenseMul1(f) {
  return f.characteristic === 'qiangxi' ? 1.08 : 1;
}
function fastOffenseMul2(f) {
  return f.characteristic === 'jingshen' ? 1.08 : 1;
}
function fastAccuracyMul(f) {
  return f.characteristic === 'jingzhun' ? 1.1 : 1;
}

// Sparse traitState encoder: iterates only keys actually present on `f.traitState` (typically 0..3 keys)
// instead of performing 55+ dictionary hash-table lookups per fighter.
function encodeTraitStateInto(f, ts, activeOrSelf, vec, base) {
  for (const k in ts) {
    const v = ts[k];
    if (v == null) continue;
    switch (k) {
      case 'counter:mirror':
        if (activeOrSelf && v.n > 0) vec[base + 57] = (v.n > 4 ? 4 : v.n) * 0.25;
        break;
      case 'counter:shentu':
        if (activeOrSelf && v.n > 0) vec[base + 58] = (v.n > 7 ? 7 : v.n) / 7;
        break;
      case 'counter:niming':
        if (activeOrSelf && v.n > 0) vec[base + 59] = (v.n > 5 ? 5 : v.n) * 0.2;
        break;
      case 'counter:huanggu':
        if (activeOrSelf && v.n > 0) vec[base + 60] = (v.n > 5 ? 5 : v.n) * 0.2;
        break;
      case 'gamma:critGuard':
        if (activeOrSelf && v.a === 1) vec[base + 61] = 1;
        break;
      case 'counter:starDial':
        if (v.n > 0) vec[base + 94] = (v.n > 12 ? 12 : v.n) / 12;
        break;
      case 'star:dialGuard':
        if (activeOrSelf && (v.l ?? 0) > 0) vec[base + 95] = 1;
        break;
      case 'star:returning':
        if (v.a === 1) vec[base + 96] = 1;
        break;
      case 'counter:heroGlory':
        if (v.n > 0) vec[base + 97] = (v.n > 5 ? 5 : v.n) * 0.2;
        break;
      case 'counter:fengxie':
        if (v.n > 0) vec[base + 100] = clamp(v.n * 0.25, 0, 1);
        break;
      case 'counter:liuhunGu':
        if (v.n > 0) vec[base + 101] = clamp(v.n * 0.25, 0, 1);
        break;
      case 'counter:devilCurse':
        if (v.n > 0) vec[base + 102] = clamp(v.n * 0.1, 0, 1);
        break;
      case 'qiao:jinzu':
        if (v.a === 1) vec[base + 103] = 1;
        break;
      case 'qiao:xuanyuan':
        if (v.a === 1) vec[base + 104] = 1;
        break;
      case 'counter:ningjie':
        if (v.n > 0) vec[base + 105] = (v.n > 5 ? 5 : v.n) * 0.2;
        break;
      case 'wudao:state':
        if (activeOrSelf) {
          vec[base + 106] = ((v.n ?? 0) + 1) / 3;
          if (v.p === 1) vec[base + 107] = 1;
        }
        break;
      case 'wuxin:scales': {
        const bits = v.n ?? 0;
        const countTri = ((bits & 1) ? 1 : 0) + ((bits & 2) ? 1 : 0) + ((bits & 4) ? 1 : 0);
        if (countTri > 0) vec[base + 108] = countTri / 3;
        if (activeOrSelf && (bits & 8) && (v.l ?? 0) > 0) vec[base + 109] = 1;
        break;
      }
      case 'xin:hp':
        if (v.a === 1) {
          if (v.n > 0) {
            const denom = v.p ?? f.maxHp;
            vec[base + 110] = clamp(v.n / (denom > 1 ? denom : 1), 0, 1);
          } else {
            vec[base + 110] = -1;
          }
        }
        break;
      case 'leiyi:awaken':
        if (activeOrSelf && v.l > 0) vec[base + 111] = clamp(v.l / 3, 0, 1);
        break;
      case 'xy:form':
        if (v.v === 'shengyu') vec[base + 122] = 1;
        else if (v.v === 'xieyan') vec[base + 122] = -1;
        break;
      case 'xy:marks':
        if (activeOrSelf) {
          if (v.shenggao > 0) vec[base + 123] = clamp(v.shenggao / 3, 0, 1);
          if (v.xiehui > 0) vec[base + 124] = clamp(v.xiehui / 3, 0, 1);
        }
        break;
      case 'iceCurseTurns':
        if (activeOrSelf && v > 0) vec[base + 125] = clamp(v * 0.25, 0, 1);
        break;
      case 'xinghuangProtectActive':
        if (activeOrSelf && v) vec[base + 126] = clamp((ts.xinghuangProtectTurns ?? 1) / 3, 0, 1);
        break;
      case 'suojie:mh':
        if (v.mq > 0) vec[base + 127] = clamp(v.mq / 3, 0, 1);
        if (v.hl > 0) vec[base + 128] = clamp(v.hl / 3, 0, 1);
        break;
      case 'sate:dust':
        if (activeOrSelf && (v.a ?? 0) > 0) vec[base + 129] = 1;
        break;
      case 'ds:compute':
        if (v.n > 0) vec[base + 130] = clamp(v.n * 0.1, 0, 1);
        break;
      case 'kongyuanPoems':
        if (v > 0) vec[base + 131] = clamp(v / 12, 0, 1);
        break;
      case 'xituoWill':
        if (v > 0) vec[base + 132] = clamp(v * 0.05, 0, 1);
        break;
      case 'xituoDestinyShelter':
        if (v) vec[base + 133] = 1;
        break;
      case 'xituo:destinyShelter':
        if (v.a === 1) vec[base + 133] = 1;
        break;
      case 'counter:chiyong':
        if (v.n > 0) vec[base + 134] = clamp(v.n * 0.2, 0, 1);
        break;
      case 'counter:leichen':
        if (v.n > 0) vec[base + 135] = clamp(v.n * 0.25, 0, 1);
        break;
      case 'counter:chenlv':
        if (v.n > 0) vec[base + 136] = clamp(v.n * 0.25, 0, 1);
        break;
      case 'counter:qionghua':
        if (v.n > 0) vec[base + 137] = clamp(v.n * 0.25, 0, 1);
        break;
      case 'counter:yanjiu':
        if (v.n > 0) vec[base + 138] = clamp(v.n / 6, 0, 1);
        break;
      case 'counter:qitun':
        if (v.n > 0) vec[base + 139] = clamp(v.n * 0.2, 0, 1);
        break;
      case 'xuanwu:bafangPerm':
        if (v.a === 1) vec[base + 140] = 1;
        break;
      case 'aiou:duel':
        if (activeOrSelf && v.a === 1) vec[base + 142] = 1;
        break;
      case 'aiou:duelDefeat':
        if (activeOrSelf && v.a === 1) vec[base + 143] = 1;
        break;
      case 'yingzhengSeals':
        if (v > 0) vec[base + 144] = clamp(v / 6, 0, 1);
        break;
      case 'yingzhengJunlinTurns':
        if (activeOrSelf && v > 0) vec[base + 145] = clamp(v / 3, 0, 1);
        break;
      case 'zy:ld':
        if (v.n > 0) vec[base + 146] = clamp(v.n / 7, 0, 1);
        break;
      case 'moruier:cores':
        if (v.n > 0) vec[base + 147] = clamp(v.n / 3, 0, 1);
        break;
      case 'moruier:blessing':
        if (activeOrSelf && v.l > 0) vec[base + 148] = clamp(v.l * 0.25, 0, 1);
        break;
      case 'leoSundial':
        if (v > 0) vec[base + 149] = clamp(v * 0.2, 0, 1);
        break;
      case 'leoZhoubian':
        if (v > 0) vec[base + 150] = clamp(v * 0.2, 0, 1);
        break;
      case 'glThunder':
        if (activeOrSelf && v > 0) vec[base + 151] = clamp(v * 0.2, 0, 1);
        break;
      case 'glRongguang':
        if (v > 0) vec[base + 152] = clamp(v / 3, 0, 1);
        break;
      case 'glBailian':
        if (v > 0) vec[base + 153] = clamp(v / 3, 0, 1);
        break;
      case 'yueying:dongtianji':
        if (v.n > 0) vec[base + 154] = clamp(v.n * 0.2, 0, 1);
        break;
      case 'zax:fifthLocked':
        if (v.a === 1) vec[base + 155] = 1;
        break;
      case 'weiyue:yongjun':
        if (activeOrSelf && v.a === 1) vec[base + 156] = 1;
        break;
      case 'weiyue:jueyuan':
        if (activeOrSelf && v.a === 1) vec[base + 157] = 1;
        break;
      case 'mhwt:bao':
        if (activeOrSelf && v.a === 1) vec[base + 159] = 1;
        break;
      case 'mhwtLyrics':
        if (activeOrSelf && Array.isArray(v) && v.length > 0) vec[base + 160] = clamp(v.length * 0.25, 0, 1);
        break;
      case 'lusiwang:starSea':
        if (activeOrSelf && v.a === 1) vec[base + 161] = clamp((v.l ?? 1) / 3, 0.25, 1);
        break;
      case 'lusiwangReviveUsed':
        if (f.monsterId === 4648 && v) vec[base + 162] = 1;
        break;
      case 'wuwei:guali':
        if (v.n > 0) vec[base + 171] = clamp(v.n / 6, 0, 1);
        break;
      case 'maluoRebirthChecked':
        if (f.monsterId === 3739 && v) vec[base + 172] = 1;
        break;
    }
  }
}

// Cache static self kitBits per moves array (keyed by WeakMap; validates move IDs in O(1))
const _movesKitBitsCache = new WeakMap();
function getFighterKitBits(moves, moveById, data, metaById) {
  if (!moves || !moves.length) return 0;
  const len = moves.length;
  const cached = _movesKitBitsCache.get(moves);
  if (cached && cached.len === len && cached.m0 === moves[0]?.id && (len < 5 || cached.m4 === moves[4]?.id)) {
    return cached.bits;
  }
  let bits = 0;
  for (let i = 0; i < len; i++) {
    const meta = getMoveMetaById(moves[i].id, moveById, data, metaById);
    if (meta) bits |= meta.tagBits;
  }
  _movesKitBitsCache.set(moves, {len, m0: moves[0]?.id, m4: len >= 5 ? moves[4]?.id : 0, bits});
  return bits;
}

// Untouched bench fighter 183-dim cache (keyed by fighter object; bit-identical to full encode).
const _benchFighterObsCache = new WeakMap();

function isCleanUntouchedBenchFighter(f, isActive, castCnt) {
  if (!f || isActive || castCnt !== 0 || f._enteredBattle) return false;
  if (f.monsterId === 4840) return false;
  if (f.hp !== f.maxHp || f.tempMaxHp || f.shield || f.barrier) return false;
  if ((f.effects && f.effects.length > 0) || (f.statuses && f.statuses.length > 0)) return false;
  if (f.traitState) return false;
  if (
    f.attackImmuneHits || f.attackImmuneTurns ||
    f.attackDamageImmuneHits || f.attackDamageImmuneTurns ||
    f.mustCritHits || f.mustCritTurns ||
    f.turnsOnField || f.lastAttackTaken
  ) return false;
  const st = f.stages;
  if (st && (st.atk || st.def || st.spAtk || st.spDef || st.accuracy || st.spd)) return false;
  return true;
}

function encodeFighterInto(f, isSelf, isActive, activeFoe, vec, base, opts = null) {
  const preZeroed = Boolean(opts?.preZeroed);
  if (!preZeroed) vec.fill(0, base, base + FIGHTER_DIM);
  if (!f) return;
  const liveMode = opts?.obsMode === 'live';
  const revealed = isSelf || isActive || !liveMode || Boolean(opts?.revealed);

  // Unseen opponent bench monster in live Fog-of-War mode:
  // Identity, HP, stats, resistances, and buffs are hidden; only alive status + loading-screen suit are visible!
  if (!isSelf && liveMode && !revealed) {
    if (f.hp > 0) {
      vec[base + 2] = 1; // alive ball visible
      vec[base + 3] = 1.0; // unknown HP defaults to full if alive
    }
    const suitId = f.equipment?.suit?.id ?? null;
    if (suitId === 'chenxi_zhixing') vec[base + 64] = 1;
    else if (suitId === 'yingyi_caijue') vec[base + 65] = 1;
    return;
  }

  const castCnt = opts?.castCount ?? 0;
  const cleanBench = (isSelf || !liveMode) && isCleanUntouchedBenchFighter(f, isActive, castCnt);
  const benchSlotKey = isSelf ? (liveMode ? 0 : 1) : 2;
  if (cleanBench) {
    const slots = _benchFighterObsCache.get(f);
    const cached = slots ? slots[benchSlotKey] : null;
    if (
      cached
      && cached.hp === f.hp
      && cached.maxHp === f.maxHp
      && cached.type === f.type
    ) {
      vec.set(cached.vec, base);
      // Re-evaluate dynamic plugin channels [175..182] in case state-dependent plugin hooks change
      _spiritObsCtx.state = opts?.state ?? null;
      _spiritObsCtx.side = opts?.side ?? -1;
      _spiritObsCtx.isSelf = isSelf;
      _spiritObsCtx.isActive = false;
      _spiritObsCtx.liveMode = liveMode;
      vec[base + 175] = 0; vec[base + 176] = 0; vec[base + 177] = 0;
      vec[base + 179] = 0; vec[base + 180] = 0; vec[base + 181] = 0; vec[base + 182] = 0;
      if (observeSpiritPlugin(f, _spiritObsCtx, _spiritObsOut)) {
        if (_spiritObsOut.reviveAvailable) vec[base + 175] = clamp(_spiritObsOut.reviveAvailable, 0, 1);
        if (_spiritObsOut.reflectActive) vec[base + 176] = clamp(_spiritObsOut.reflectActive, 0, 1);
        if (_spiritObsOut.storedCounterDmg) vec[base + 177] = clamp(_spiritObsOut.storedCounterDmg, 0, 1);
        if (_spiritObsOut.s0) vec[base + 179] = clamp(_spiritObsOut.s0, -1, 1);
        if (_spiritObsOut.s1) vec[base + 180] = clamp(_spiritObsOut.s1, -1, 1);
        if (_spiritObsOut.s2) vec[base + 181] = clamp(_spiritObsOut.s2, -1, 1);
        if (_spiritObsOut.s3) vec[base + 182] = clamp(_spiritObsOut.s3, -1, 1);
      }
      return;
    }
  }

  const activeOrSelf = isSelf || isActive;
  // Core identity & vitality [0..6]
  const hpVal = (!isSelf && liveMode && !isActive && opts?.lastSeenHp != null) ? opts.lastSeenHp : f.hp;
  const maxHpVal = (!isSelf && liveMode && !isActive && opts?.lastSeenMaxHp != null) ? opts.lastSeenMaxHp : f.maxHp;
  if (isSelf) vec[base + 0] = 1;
  if (isActive) vec[base + 1] = 1;
  if (f.hp > 0) vec[base + 2] = 1;
  vec[base + 3] = clamp(hpVal / (maxHpVal > 1 ? maxHpVal : 1), 0, 1);
  vec[base + 4] = clamp(maxHpVal * 0.001, 0, 2);
  if (activeOrSelf) {
    const sh = f.shield ?? 0;
    const br = f.barrier ?? 0;
    if (sh > 0) vec[base + 5] = clamp(sh * 0.001, 0, 2);
    if (br > 0) vec[base + 6] = clamp(br * 0.001, 0, 2);
  }

  // Panel stats [7..11]
  const panelStats = (!isSelf && liveMode)
    ? getPublicNeutralStats(opts?.monsterById?.get(f.monsterId))
    : f.stats;
  vec[base + 7] = clamp(panelStats.atk * 0.002, 0, 2);
  vec[base + 8] = clamp(panelStats.def * 0.002, 0, 2);
  vec[base + 9] = clamp(panelStats.spAtk * 0.002, 0, 2);
  vec[base + 10] = clamp(panelStats.spDef * 0.002, 0, 2);
  vec[base + 11] = clamp(panelStats.spd * 0.002, 0, 2);

  // 6 Stat stages [12..17]: STAT_KEYS = ['atk', 'def', 'spAtk', 'spDef', 'accuracy', 'spd']
  if (activeOrSelf) {
    const st = f.stages;
    if (st) {
      if (st.atk) vec[base + 12] = clamp(st.atk / 6, -1, 1);
      if (st.def) vec[base + 13] = clamp(st.def / 6, -1, 1);
      if (st.spAtk) vec[base + 14] = clamp(st.spAtk / 6, -1, 1);
      if (st.spDef) vec[base + 15] = clamp(st.spDef / 6, -1, 1);
      if (st.accuracy) vec[base + 16] = clamp(st.accuracy / 6, -1, 1);
      if (st.spd) vec[base + 17] = clamp(st.spd / 6, -1, 1);
    }
  }

  // Single-pass scan over effects (eliminates hasStatusImmunity, wuzhuTurns, weiqieTurns duplicate scans)
  const fx = activeOrSelf ? f.effects : null;
  let chargeImm = 0;
  let moonTurns = 0;
  let has821 = 0;
  let hasStatImm = false;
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
  let wuzhuT = 0;
  let hasWuzhu = false;
  let weiqieT = 0;
  let hasWeiqie = false;
  let hasSwitchBlock = false;
  let hasMysticEntrySeal = false;

  if (fx && fx.length) {
    for (let i = 0; i < fx.length; i++) {
      const e = fx[i];
      if (!e) continue;
      const spec = e.spec;
      const op = spec?.op;
      const turns = e.turns;
      const turnsOk = turns == null || turns > 0;
      const remT = turns == null ? 4 : (turns > 0 ? turns : 0);
      if (!e.delay) {
        if (turnsOk) {
          if (e.id === 48 || op === 'immuneStatus') {
            hasStatImm = true;
            if (remT > immStatusTurns) immStatusTurns = remT;
          } else if (e.id === 191 || e.immuneStatus) {
            if (remT > immStatusTurns) immStatusTurns = remT;
          }
          if (!hasLiangjie && op === 'liangjie') { hasLiangjie = true; liangjieTurns = turns ?? 0; }
          if (!hasBafang && op === 'bafangZhenwudi') { hasBafang = true; bafangTurns = turns ?? 2; }
          if (op === 'dihuangTao') hasDihuangTao = true;
          if (!hasWuzhu && op === 'wuzhu') { hasWuzhu = true; wuzhuT = turns ?? 0; }
          if (!hasWeiqie && op === 'weiqie') { hasWeiqie = true; weiqieT = turns ?? 0; }
          if (op === 'switchBlock') hasSwitchBlock = true;
          if (op === 'blockAttackStatusAndStatDown') hasMysticEntrySeal = true;
        }
        if (op === 'immuneStatusCharges') chargeImm += (spec.left ?? 0);
        if (turns > 0 && op === 'moonNight' && moonTurns === 0) moonTurns = turns;
      }
      if (liveMode) continue;
      if (!e.delay && turnsOk) {
        if (e.reflectStatus || (op === 'reflectStatusCharges' && (spec.left ?? 0) > 0)) {
          hasReflectStatus = 1;
          if (remT > reflectStatusTurns) reflectStatusTurns = remT;
        }
        if (op === 'evade' || op === 'evadeOrCounterStatus') hasEvade = 1;
        else if (op === 'blockStatus') {
          hasBlockStatus = 1;
          if (remT > blockStatusTurns) blockStatusTurns = remT;
        }
      }
      if (e.id === 821 && turnsOk) has821 = 1;

      if (turnsOk && (spec?.left == null || spec.left > 0)) {
        if (isTurnHealAura(e)) {
          const rem = turns == null ? 4 : turns;
          if (rem > maxHealTurns) maxHealTurns = rem;
        }
        if (op === 'healDealt') hasHealDealt = 1;
        if (op === 'healBlock') hasHealBlock = 1;
        if (op === 'blockAttack' && !spec?.actsOn) {
          hasBlockAtk = 1;
          if (remT > blockAtkTurns) blockAtkTurns = remT;
        }
        if (op === 'damageReflect') hasDmgReflect = 1;
        if (op === 'outgoingMul' && !spec?.actsOn && Number.isFinite(spec?.a) && spec.a > 0) {
          outMul *= spec.a;
          if (remT > outMulTurns) outMulTurns = remT;
        }
        if (op === 'priority' && !spec?.actsOn && Number.isFinite(spec?.a)) auraPrio += spec.a;
        if (
          op === 'fixed' || op === 'fixedAura' || op === 'hpAtkPctDamage' ||
          (op === 'customSkillAura' && typeof spec?.kind === 'string' && /fixed|true|pink/i.test(spec.kind))
        ) hasTurnFixed = 1;
        if ((op === 'stageVec' || op === 'stageOps' || op === 'turnEndStage' || op === 'turnEndReflectDown') && !spec?.foe) {
          hasTurnStage = 1;
        }
        if ((e.kind === 'round' || e.kind === 'turn') && !e.countBased && !e.origin && e.id !== 821) clearableCnt++;
      }
    }
  }

  // Guard / Aura / Protection flags [18..27]
  let atkImmRem = 0;
  if (!liveMode && activeOrSelf) {
    const aih = f.attackImmuneHits ?? 0;
    const ait = f.attackImmuneTurns ?? 0;
    const adih = f.attackDamageImmuneHits ?? 0;
    const adit = f.attackDamageImmuneTurns ?? 0;
    if (aih > 0 || ait > 0) vec[base + 18] = 1;
    if (adih > 0 || adit > 0) vec[base + 19] = 1;
    if ((f.mustCritHits ?? 0) > 0 || (f.mustCritTurns ?? 0) > 0) vec[base + 20] = 1;
    atkImmRem = aih;
    if (ait > atkImmRem) atkImmRem = ait;
    if (adih > atkImmRem) atkImmRem = adih;
    if (adit > atkImmRem) atkImmRem = adit;
    if (has821) vec[base + 21] = 1;
    if (hasReflectStatus) vec[base + 24] = 1;
    if (hasEvade) vec[base + 25] = 1;
    if (hasBlockStatus) vec[base + 26] = 1;
  }
  const xingliLowPp = f.monsterId === 4840 ? visibleXingliLowPp(f, activeFoe, isSelf, isActive, liveMode) : false;
  if (activeOrSelf && (hasStatImm || (isActive && xingliLowPp))) vec[base + 22] = 1;
  if (chargeImm > 0) vec[base + 23] = clamp(chargeImm / 3, 0, 1);
  if (moonTurns > 0) vec[base + 27] = clamp(moonTurns * 0.2, 0, 1);

  // Single-pass scan over statuses: fills [28..55], [90..92], [163..170], and universal control turns [173..174]
  const statuses = activeOrSelf ? f.statuses : null;
  let maxCtrlTurns = 0;
  let hasRestrictedCtrl = hasSwitchBlock;
  if (statuses && statuses.length) {
    for (let i = 0; i < statuses.length; i++) {
      const s = statuses[i];
      const sid = s.id;
      const t = s.turns;
      const def = STATUS_DEFS[sid];
      if (def?.control) {
        const ct = t == null ? 1 : (t > 0 ? t : 0);
        if (ct > maxCtrlTurns) maxCtrlTurns = ct;
      }
      if (def?.blocksSwitch || def?.restricted) hasRestrictedCtrl = true;
      if (sid >= 1 && sid <= MAX_STATUS_ID) {
        vec[base + 28 + sid - 1] = t == null ? 1 : clamp(t * 0.25, 0.2, 1);
      } else if (sid === 29) {
        vec[base + 90] = clamp((t == null ? 2 : t) * 0.25, 0, 1);
      } else if (sid === 31) {
        vec[base + 91] = clamp((t == null ? 1 : t) * 0.5, 0, 1);
      } else if (sid === 33) {
        vec[base + 92] = clamp((t == null ? 2 : t) * 0.25, 0, 1);
      } else {
        const off = EXTRA_STATUS_OFFSET.get(sid);
        if (off !== undefined) {
          vec[base + 163 + off] = t == null ? 1 : clamp(t * 0.25, 0.2, 1);
        }
      }
    }
  }
  if (maxCtrlTurns > 0) vec[base + 173] = clamp(maxCtrlTurns * 0.25, 0, 1);
  if (activeOrSelf && hasRestrictedCtrl) vec[base + 174] = 1;

  // Universal simulator-plugin-driven state channels [175..182] (zero spirit-ID hardcoding in encoder)
  _spiritObsCtx.state = opts?.state ?? null;
  _spiritObsCtx.side = opts?.side ?? -1;
  _spiritObsCtx.isSelf = isSelf;
  _spiritObsCtx.isActive = isActive;
  _spiritObsCtx.liveMode = liveMode;
  if (observeSpiritPlugin(f, _spiritObsCtx, _spiritObsOut)) {
    if (_spiritObsOut.reviveAvailable) vec[base + 175] = clamp(_spiritObsOut.reviveAvailable, 0, 1);
    if (_spiritObsOut.reflectActive) vec[base + 176] = clamp(_spiritObsOut.reflectActive, 0, 1);
    if (_spiritObsOut.storedCounterDmg) vec[base + 177] = clamp(_spiritObsOut.storedCounterDmg, 0, 1);
    if (_spiritObsOut.s0) vec[base + 179] = clamp(_spiritObsOut.s0, -1, 1);
    if (_spiritObsOut.s1) vec[base + 180] = clamp(_spiritObsOut.s1, -1, 1);
    if (_spiritObsOut.s2) vec[base + 181] = clamp(_spiritObsOut.s2, -1, 1);
    if (_spiritObsOut.s3) vec[base + 182] = clamp(_spiritObsOut.s3, -1, 1);
  }
  // Cross-spirit target suppression/penalty mark [178] (连诛 / 入魅 / 登场封属压制)
  if (activeOrSelf) {
    let debuffMark = 0;
    const lianzhu = f.traitState?.['counter:lianzhu']?.n ?? 0;
    if (lianzhu > 0) debuffMark = clamp(lianzhu * 0.25, 0, 1);
    if (hasMysticEntrySeal && debuffMark < 0.5) debuffMark = 0.5;
    if (f.traitState?.mxCharmed) debuffMark = 1;
    if (debuffMark > 0) vec[base + 178] = debuffMark;
  }

  // Exclusive soul / field state [56..63] (traitState parts filled in `if (ts)` below)
  if (activeOrSelf) {
    const tof = f.turnsOnField ?? 0;
    if (tof > 0) vec[base + 56] = clamp(tof * 0.1, 0, 1);
    const lat = f.lastAttackTaken ?? 0;
    if (lat > 0) vec[base + 63] = clamp(lat * 0.001, 0, 2);
  }
  if (f.type === 223) vec[base + 62] = 1;

  // Build-awareness features [64..71]: 2 suit one-hot + 6 core resistances [8, 7, 6, 5, 16, 20]
  const suitId = f.equipment?.suit?.id ?? null;
  if (suitId === 'chenxi_zhixing') vec[base + 64] = 1;
  else if (suitId === 'yingyi_caijue') vec[base + 65] = 1;
  const res = f.resistance;
  if (res) {
    const byId = res.byStatusId;
    const pri = res.primary;
    const sec = res.secondary;
    const priPct = res.primaryPct ?? 55;
    const secPct = res.secondaryPct ?? 18;
    const othPct = res.otherPct ?? 5;
    const inv55 = 1 / 55;
    let p0 = byId && byId[8] != null ? byId[8] : (pri === 8 ? priPct : (sec === 8 ? secPct : othPct));
    let p1 = byId && byId[7] != null ? byId[7] : (pri === 7 ? priPct : (sec === 7 ? secPct : othPct));
    let p2 = byId && byId[6] != null ? byId[6] : (pri === 6 ? priPct : (sec === 6 ? secPct : othPct));
    let p3 = byId && byId[5] != null ? byId[5] : (pri === 5 ? priPct : (sec === 5 ? secPct : othPct));
    let p4 = byId && byId[16] != null ? byId[16] : (pri === 16 ? priPct : (sec === 16 ? secPct : othPct));
    let p5 = byId && byId[20] != null ? byId[20] : (pri === 20 ? priPct : (sec === 20 ? secPct : othPct));
    vec[base + 66] = clamp(p0 * inv55, 0, 1);
    vec[base + 67] = clamp(p1 * inv55, 0, 1);
    vec[base + 68] = clamp(p2 * inv55, 0, 1);
    vec[base + 69] = clamp(p3 * inv55, 0, 1);
    vec[base + 70] = clamp(p4 * inv55, 0, 1);
    vec[base + 71] = clamp(p5 * inv55, 0, 1);
  }

  // Round-class & turn-healing visibility [72..81] (oracle-only; strictly 0 in liveMode)
  if (!liveMode) {
    if (isActive && activeFoe && activeFoe.effects && activeFoe.effects.length) {
      const foeFx = activeFoe.effects;
      for (let i = 0; i < foeFx.length; i++) {
        const e = foeFx[i];
        if (!e || e.spec?.actsOn !== 'foe') continue;
        const turns = e.turns;
        if ((turns != null && turns <= 0) || (e.spec.left != null && e.spec.left <= 0)) continue;
        const op = e.spec.op;
        const remT = turns == null ? 4 : (turns > 0 ? turns : 0);
        if (op === 'blockAttack') {
          hasBlockAtk = 1;
          if (remT > blockAtkTurns) blockAtkTurns = remT;
        }
        if (op === 'outgoingMul' && Number.isFinite(e.spec.a) && e.spec.a > 0) {
          outMul *= e.spec.a;
          if (remT > outMulTurns) outMulTurns = remT;
        }
        if (op === 'priority' && Number.isFinite(e.spec.a)) auraPrio += e.spec.a;
      }
    }
    if (maxHealTurns > 0) vec[base + 72] = clamp(maxHealTurns * 0.25, 0, 1);
    if (hasHealDealt) vec[base + 73] = 1;
    if (hasHealBlock) vec[base + 74] = 1;
    if (hasBlockAtk) vec[base + 75] = 1;
    if (hasDmgReflect) vec[base + 76] = 1;
    if (outMul !== 1) vec[base + 77] = clamp(Math.log2(outMul > 0.125 ? outMul : 0.125) * 0.5, -1, 1);
    if (auraPrio !== 0) vec[base + 78] = clamp(auraPrio / 3, -1, 1);
    if (hasTurnFixed) vec[base + 79] = 1;
    if (hasTurnStage) vec[base + 80] = 1;
    if (clearableCnt > 0) vec[base + 81] = clamp(clearableCnt * 0.2, 0, 1);
  }

  // Live visibility & precise Buff remaining-turn counts [82..89]
  vec[base + 82] = 1; // isRevealed = 1
  if (immStatusTurns > 0) vec[base + 83] = clamp(immStatusTurns * 0.2, 0, 1);
  if (!liveMode) {
    if (reflectStatusTurns > 0) vec[base + 84] = clamp(reflectStatusTurns * 0.2, 0, 1);
    if (blockStatusTurns > 0) vec[base + 85] = clamp(blockStatusTurns * 0.25, 0, 1);
    if (blockAtkTurns > 0) vec[base + 86] = clamp(blockAtkTurns * 0.25, 0, 1);
    if (atkImmRem > 0) vec[base + 87] = clamp(atkImmRem / 3, 0, 1);
    if (outMulTurns > 0) vec[base + 88] = clamp(outMulTurns * 0.25, 0, 1);
  }
  if (!isSelf && isActive) {
    const osr = opts?.observedSpeedRel ?? 0;
    if (osr !== 0) vec[base + 89] = osr;
  }

  // Non-traitState effects in [93, 98, 99, 140, 141, 158]
  if (liangjieTurns > 0) vec[base + 93] = clamp(liangjieTurns / 3, 0, 1);
  if (activeOrSelf) {
    if (wuzhuT > 0) vec[base + 98] = clamp(wuzhuT * 0.2, 0, 1);
    if (weiqieT > 0) vec[base + 99] = clamp(weiqieT / 3, 0, 1);
    if (xingliLowPp) vec[base + 158] = 1;
  }
  if (hasBafang) vec[base + 140] = clamp(bafangTurns * 0.25, 0.25, 1);
  if (hasDihuangTao) vec[base + 141] = 1;

  // Known/revealed move semantic toolkit [112..120] + castCount [121]
  let kitBits = 0;
  const moveById = opts?.moveById;
  const metaById = opts?.metaById;
  if (isSelf || !liveMode) {
    kitBits = getFighterKitBits(f.moves, moveById, opts?.data, metaById);
  } else if (opts?.revealedMoveSet && opts.revealedMoveSet.size > 0) {
    for (const id of opts.revealedMoveSet) {
      const meta = getMoveMetaById(id, moveById, opts?.data, metaById);
      if (meta) kitBits |= meta.tagBits;
    }
  }
  if (kitBits) {
    if (kitBits & 1) vec[base + 112] = 1;
    if (kitBits & 2) vec[base + 113] = 1;
    if (kitBits & 4) vec[base + 114] = 1;
    if (kitBits & 8) vec[base + 115] = 1;
    if (kitBits & 16) vec[base + 116] = 1;
    if (kitBits & 32) vec[base + 117] = 1;
    if (kitBits & 64) vec[base + 118] = 1;
    if (kitBits & 128) vec[base + 119] = 1;
    if (kitBits & 256) vec[base + 120] = 1;
  }
  const cc = opts?.castCount ?? 0;
  if (cc > 0) vec[base + 121] = clamp(cc * 0.05, 0, 1);

  // Fast-path: ALL remaining 55+ features read ONLY `f.traitState`!
  // Iterate only keys present on `ts` via `encodeTraitStateInto` (typically 0..3 iterations vs 55 hash lookups).
  const ts = f.traitState;
  if (ts) encodeTraitStateInto(f, ts, activeOrSelf, vec, base);

  if (cleanBench) {
    const snap = new Float32Array(FIGHTER_DIM);
    snap.set(vec.subarray(base, base + FIGHTER_DIM));
    let slots = _benchFighterObsCache.get(f);
    if (!slots) {
      slots = [null, null, null];
      _benchFighterObsCache.set(f, slots);
    }
    slots[benchSlotKey] = {
      hp: f.hp,
      maxHp: f.maxHp,
      type: f.type,
      vec: snap,
    };
  }
}

function hasAnyPosStage(stages) {
  if (!stages) return false;
  return (stages.atk > 0 || stages.def > 0 || stages.spAtk > 0 || stages.spDef > 0 || stages.accuracy > 0 || stages.spd > 0);
}

// Compute attacker-side static preview multipliers once per fighter (hoisted outside move loops!)
function computeAttackerBaseMult(f) {
  let mult = 1;
  const st = f.statuses;
  if (st && st.length) {
    for (let i = 0; i < st.length; i++) {
      if (st[i].id === 29) { mult *= 1.3; break; } // 星赐 +30%
    }
  }
  const fx = f.effects;
  if (fx && fx.length) {
    if (weiqieTurns(f) > 0) mult *= 0.4; // 威怯 -60%
    if (f.hp * 2 < f.maxHp && wuzhuTurns(f) > 0) mult *= 0.5; // 武诛低半血 -50%
  }
  if (f.monsterId === 4510 && f.traitState?.['weiyue:yongjun']?.a === 1) mult *= 1.5; // 卫岳 拥君之盾 +50%
  if (f.monsterId === 4840) mult *= 1.15; // 霞冠·星礼 基础+15%
  return mult;
}

// Compute defender-side static preview multipliers once per fighter (hoisted outside move loops!)
function computeDefenderBaseMult(t) {
  let mult = 1;
  const fx = t.effects;
  if (fx && fx.length && t.hp * 2 > t.maxHp && wuzhuTurns(t) > 0) mult *= 1.5; // 武诛高半血 +50%
  if (t.monsterId === 4840) mult *= 0.85; // 霞冠·星礼 基础-15%
  if (t.monsterId === 4853) {
    const lyrics = t.traitState?.mhwtLyrics;
    if (Array.isArray(lyrics) && lyrics.length > 0) {
      const r = 1 - 0.15 * (lyrics.length < 4 ? lyrics.length : 4);
      mult *= (r > 0.25 ? r : 0.25); // 梅赫维特 唱词减伤
    }
  }
  return mult;
}

function previewDamageFast(
  self, target, meta, data, slot,
  atkStatVal, defStatVal, atkBaseMult, defBaseMult,
  targetHasDialGuard, hardMul, offCharMul,
  selfHasPosStage, selfWeiyueYongjun, selfIsXingliShield,
  out,
) {
  const seFlags = meta.seFlags;
  const effectiveMoveType = (self.type === 223 && (seFlags & (SE_2603 | SE_2468))) ? 223 : meta.type;
  const factor = effectiveness(effectiveMoveType, target.type, data);
  const stab = stabMultiplier(self.type, effectiveMoveType, data);
  let power = meta.power;
  if (power === 0) {
    if (seFlags & SE_1470) power = 160;
    if (seFlags & SE_2468) {
      const layers = shentuLayers(self);
      const lim = layers < 7 ? layers : 7;
      for (let i = 0; i < lim; i++) power += SHENTU_POWERS[i] * 0.25;
    }
    if (self.monsterId === 4661 && (meta.id === 37460 || (meta.id >= 13739 && meta.id <= 13744))) {
      power = 170 + 50 * wuweiGualiLayers(self);
    }
  }
  const gemEffects = slot?.gemId ? resolveGemEffects(slot.gemId, data?.gems) : null;
  if (gemEffects?.length && power > 0) {
    for (let i = 0; i < gemEffects.length; i++) {
      const bonus = GEM_POWER_BONUS[gemEffects[i].id];
      if (bonus) power += bonus;
    }
  }
  if (power <= 0 || factor === 0) {
    out.dmg = 0; out.afterShield = 0; out.factor = factor; out.stab = stab;
    return;
  }
  let mult = atkBaseMult * defBaseMult;
  if (targetHasDialGuard && !(seFlags & SE_2503)) mult *= 0.01;
  if (selfWeiyueYongjun && (seFlags & SE_1976)) mult *= 2;
  if (selfIsXingliShield && (seFlags & SE_2100)) mult *= 2;
  if (gemEffects?.length) {
    for (let i = 0; i < gemEffects.length; i++) {
      const ge = gemEffects[i];
      if (ge.id === 1707 && factor > 1) mult *= 1 + (ge.args?.[0] ?? 0) / 100;
      else if (ge.id === 2183 && selfHasPosStage) mult *= 1 + (ge.args?.[0] ?? 0) / 100;
      else if (ge.id === 2215 && slot?.maxPp > 0) {
        const spentSteps = Math.floor(((slot.maxPp - (slot.pp ?? slot.maxPp)) * 5) / slot.maxPp);
        if (spentSteps > 0) mult *= 1 + (spentSteps * (ge.args?.[0] ?? 0)) / 100;
      }
    }
  }
  const raw = Math.floor(attackRollRaw(self.level ?? 100, power, atkStatVal, defStatVal, factor, stab, 236 / 255, mult) * hardMul * offCharMul);
  const sh = target.shield ?? 0;
  out.dmg = raw;
  out.afterShield = raw > sh ? raw - sh : 0;
  out.factor = factor;
  out.stab = stab;
}

const _tmpPrev = {dmg: 0, afterShield: 0, factor: 1, stab: 1};

/** Deterministic expected attack damage preview (AlphaDefect engine-computed consequence). */
export function previewAttackDamage(self, target, move, data, slot = null) {
  if (!move) return {dmg: 0, afterShield: 0, factor: 1, stab: 1};
  const meta = getMoveMeta(move);
  const cat = meta.cat;
  if (cat !== 1 && cat !== 2) return {dmg: 0, afterShield: 0, factor: 1, stab: 1};
  if (hasSubjugated(self)) return {dmg: 0, afterShield: 0, factor: 1, stab: 1};
  const atk = attackStat(self, cat === 1 ? 'atk' : 'spAtk', target);
  const def = defenseStat(target, cat === 1 ? 'def' : 'spDef', false, self);
  const out = {dmg: 0, afterShield: 0, factor: 1, stab: 1};
  previewDamageFast(
    self, target, meta, data, slot,
    atk, def,
    computeAttackerBaseMult(self),
    computeDefenderBaseMult(target),
    (target.traitState?.['star:dialGuard']?.l ?? 0) > 0,
    characteristicHardnessMul(target),
    characteristicOffenseMul(self, cat),
    hasAnyPosStage(self.stages),
    self.monsterId === 4510 && self.traitState?.['weiyue:yongjun']?.a === 1,
    self.monsterId === 4840 && (self.shield ?? 0) > 0,
    out,
  );
  return out;
}

/** Matchup summary for candidate fighter `cand` vs `foe` (used for switch-in token features & bot heuristics). */
export function previewMatchup(cand, foe, data, moveById) {
  const metaById = getMetaCacheForMoveMap(moveById);
  let bestOffFactor = 1;
  let bestCandDmg = 0;
  const candMoves = cand.moves;
  if (candMoves?.length && !hasSubjugated(cand)) {
    let candAtk = -1, candSpAtk = -1, foeDef = -1, foeSpDef = -1;
    const candBaseMult = computeAttackerBaseMult(cand);
    const foeDefBaseMult = computeDefenderBaseMult(foe);
    const foeDialGuard = (foe.traitState?.['star:dialGuard']?.l ?? 0) > 0;
    const foeHardMul = characteristicHardnessMul(foe);
    const candOff1 = characteristicOffenseMul(cand, 1);
    const candOff2 = characteristicOffenseMul(cand, 2);
    const candPosStage = hasAnyPosStage(cand.stages);
    const candWeiyue = cand.monsterId === 4510 && cand.traitState?.['weiyue:yongjun']?.a === 1;
    const candXingliSh = cand.monsterId === 4840 && (cand.shield ?? 0) > 0;
    for (let i = 0; i < candMoves.length; i++) {
      const slot = candMoves[i];
      if (slot.pp <= 0) continue;
      const meta = getMoveMetaById(slot.id, moveById, data, metaById);
      if (!meta) continue;
      const cat = meta.cat;
      if (cat !== 1 && cat !== 2) continue;
      const atkVal = cat === 1
        ? (candAtk < 0 ? (candAtk = attackStat(cand, 'atk', foe)) : candAtk)
        : (candSpAtk < 0 ? (candSpAtk = attackStat(cand, 'spAtk', foe)) : candSpAtk);
      const defVal = cat === 1
        ? (foeDef < 0 ? (foeDef = defenseStat(foe, 'def', false, cand)) : foeDef)
        : (foeSpDef < 0 ? (foeSpDef = defenseStat(foe, 'spDef', false, cand)) : foeSpDef);
      previewDamageFast(
        cand, foe, meta, data, slot,
        atkVal, defVal, candBaseMult, foeDefBaseMult, foeDialGuard, foeHardMul,
        cat === 1 ? candOff1 : candOff2,
        candPosStage, candWeiyue, candXingliSh,
        _tmpPrev,
      );
      if (_tmpPrev.factor > bestOffFactor) bestOffFactor = _tmpPrev.factor;
      if (_tmpPrev.dmg > bestCandDmg) bestCandDmg = _tmpPrev.dmg;
    }
  }
  let worstDefFactor = 1;
  let worstFoeDmg = 0;
  const foeMoves = foe.moves;
  if (foeMoves?.length && !hasSubjugated(foe)) {
    let foeAtk = -1, foeSpAtk = -1, candDef = -1, candSpDef = -1;
    const foeBaseMult = computeAttackerBaseMult(foe);
    const candDefBaseMult = computeDefenderBaseMult(cand);
    const candDialGuard = (cand.traitState?.['star:dialGuard']?.l ?? 0) > 0;
    const candHardMul = characteristicHardnessMul(cand);
    const foeOff1 = characteristicOffenseMul(foe, 1);
    const foeOff2 = characteristicOffenseMul(foe, 2);
    const foePosStage = hasAnyPosStage(foe.stages);
    const foeWeiyue = foe.monsterId === 4510 && foe.traitState?.['weiyue:yongjun']?.a === 1;
    const foeXingliSh = foe.monsterId === 4840 && (foe.shield ?? 0) > 0;
    for (let i = 0; i < foeMoves.length; i++) {
      const slot = foeMoves[i];
      if (slot.pp <= 0) continue;
      const meta = getMoveMetaById(slot.id, moveById, data, metaById);
      if (!meta) continue;
      const cat = meta.cat;
      if (cat !== 1 && cat !== 2) continue;
      const atkVal = cat === 1
        ? (foeAtk < 0 ? (foeAtk = attackStat(foe, 'atk', cand)) : foeAtk)
        : (foeSpAtk < 0 ? (foeSpAtk = attackStat(foe, 'spAtk', cand)) : foeSpAtk);
      const defVal = cat === 1
        ? (candDef < 0 ? (candDef = defenseStat(cand, 'def', false, foe)) : candDef)
        : (candSpDef < 0 ? (candSpDef = defenseStat(cand, 'spDef', false, foe)) : candSpDef);
      previewDamageFast(
        foe, cand, meta, data, slot,
        atkVal, defVal, foeBaseMult, candDefBaseMult, candDialGuard, candHardMul,
        cat === 1 ? foeOff1 : foeOff2,
        foePosStage, foeWeiyue, foeXingliSh,
        _tmpPrev,
      );
      if (_tmpPrev.factor > worstDefFactor) worstDefFactor = _tmpPrev.factor;
      if (_tmpPrev.dmg > worstFoeDmg) worstFoeDmg = _tmpPrev.dmg;
    }
  }
  return {bestOffFactor, bestCandDmg, worstDefFactor, worstFoeDmg};
}

export function sideNeedsAction(state, side) {
  if (state.result) return false;
  if (state.phase === 'switch') return Boolean(state.pendingSwitch?.[side]);
  return true;
}

function fastCanUseSlot(f, slot) {
  if (!slot || slot.locked) return false;
  if (slot.pp > 0 && !slot.fifth) return true;
  return canUseMoveSlot(f, slot);
}

/**
 * Zero-allocation legal action mask filler.
 * Writes `1/0` (for TypedArray) or `true/false` (for JS Array) into `outMask[outBase..outBase+numActions-1]`.
 * If `outRegSlots` (Array length 5) is supplied, fills `[0..3]=regular move slots`, `[4]=fifth move slot`.
 * Returns `numActions`.
 */
export function fillLegalActionMask(state, side, teamSize = null, outMask = null, outBase = 0, outRegSlots = null) {
  const hasTeams = isTeamBattle(state);
  const K = teamSize ?? (hasTeams ? state.teams[side].length : 1);
  const numActions = numActionsForTeamSize(K);
  const isArr = Array.isArray(outMask);
  const T = isArr ? true : 1;
  const F = isArr ? false : 0;
  for (let i = 0; i < numActions; i++) outMask[outBase + i] = F;

  if (outRegSlots) {
    outRegSlots[0] = null;
    outRegSlots[1] = null;
    outRegSlots[2] = null;
    outRegSlots[3] = null;
    outRegSlots[4] = null;
    const f = state.fighters[side];
    if (f?.moves) {
      let rc = 0;
      const mv = f.moves;
      for (let i = 0; i < mv.length; i++) {
        const m = mv[i];
        if (m.fifth) { if (!outRegSlots[4]) outRegSlots[4] = m; }
        else if (rc < 4) outRegSlots[rc++] = m;
      }
    }
  }

  if (state.result) {
    outMask[outBase + 5] = T;
    return numActions;
  }
  if (state.phase === 'switch') {
    if (state.pendingSwitch?.[side]) {
      const forced = legalSwitchSlots(state, side, {forced: true});
      let any = false;
      for (let i = 0; i < forced.length; i++) {
        const slot = forced[i];
        if (7 + slot < numActions) {
          outMask[outBase + 7 + slot] = T;
          any = true;
        }
      }
      if (!any) outMask[outBase + 5] = T;
    } else {
      outMask[outBase + 5] = T;
    }
    return numActions;
  }

  const f = state.fighters[side];
  if (outRegSlots) {
    for (let i = 0; i < 4; i++) {
      if (outRegSlots[i] && fastCanUseSlot(f, outRegSlots[i])) outMask[outBase + i] = T;
    }
    if (outRegSlots[4] && fastCanUseSlot(f, outRegSlots[4])) outMask[outBase + 4] = T;
  } else {
    const mv = f.moves;
    let rc = 0;
    let fifthChecked = false;
    for (let i = 0; i < mv.length; i++) {
      const m = mv[i];
      if (m.fifth) {
        if (!fifthChecked) {
          fifthChecked = true;
          if (fastCanUseSlot(f, m)) outMask[outBase + 4] = T;
        }
      } else if (rc < 4) {
        if (fastCanUseSlot(f, m)) outMask[outBase + rc] = T;
        rc++;
      }
    }
  }
  outMask[outBase + 5] = T;
  outMask[outBase + 6] = T;
  if (K > 1 && hasTeams) {
    const sw = legalSwitchSlots(state, side, {forced: false});
    for (let i = 0; i < sw.length; i++) {
      const slot = sw[i];
      if (7 + slot < numActions) outMask[outBase + 7 + slot] = T;
    }
  }
  return numActions;
}

export function getLegalActionMask(state, side, teamSize = null) {
  const K = teamSize ?? (isTeamBattle(state) ? state.teams[side].length : 1);
  const numActions = numActionsForTeamSize(K);
  const mask = new Array(numActions);
  fillLegalActionMask(state, side, K, mask, 0, null);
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
  const mv = f.moves;
  if (actionIdx === 4) {
    for (let i = 0; i < mv.length; i++) {
      if (mv[i].fifth) {
        if (fastCanUseSlot(f, mv[i])) return mv[i].id;
        break;
      }
    }
  } else if (actionIdx >= 0 && actionIdx < 4) {
    let rc = 0;
    for (let i = 0; i < mv.length; i++) {
      if (!mv[i].fifth) {
        if (rc === actionIdx) {
          if (fastCanUseSlot(f, mv[i])) return mv[i].id;
          break;
        }
        rc++;
      }
    }
  }
  for (let i = 0; i < mv.length; i++) {
    if (fastCanUseSlot(f, mv[i])) return mv[i].id;
  }
  return {type: 'item', item: 'pp'};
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

// Reusable fixed-shape proxy for active foe in live FOW mode (eliminates 32-key {...foe} spread!)
const _foeProxy = {
  monsterId: 0,
  type: 0,
  level: 100,
  hp: 0,
  maxHp: 1,
  shield: 0,
  stats: null,
  stages: null,
  statuses: null,
  effects: null,
  traitState: null,
  characteristic: undefined,
  highAtk: false,
  traits: null,
  soul: null,
  moves: null,
};

const _scratchPublicFoeEffects = [];
const PUBLIC_FOE_EFFECT_OPS = new Set([
  'immuneStatus',
  'immuneStatusCharges',
  'liangjie',
  'weiqie',
  'wuzhu',
  'dihuangTao',
  'bafangZhenwudi',
  'moonNight',
  'switchBlock',
  'blockAttackStatusAndStatDown',
]);

function filterPublicFoeEffects(effects) {
  _scratchPublicFoeEffects.length = 0;
  if (!Array.isArray(effects) || !effects.length) return _scratchPublicFoeEffects;
  for (let i = 0; i < effects.length; i++) {
    const e = effects[i];
    if (!e) continue;
    const op = e.spec?.op;
    if (e.id === 48 || e.immuneStatus || e.signId != null || (op && PUBLIC_FOE_EFFECT_OPS.has(op))) {
      _scratchPublicFoeEffects.push(e);
    }
  }
  return _scratchPublicFoeEffects;
}

function populateFoeProxy(foe, pubStats, proxyMoves) {
  _foeProxy.monsterId = foe.monsterId;
  _foeProxy.type = foe.type;
  _foeProxy.level = foe.level;
  _foeProxy.hp = foe.hp;
  _foeProxy.maxHp = foe.maxHp;
  _foeProxy.shield = foe.shield;
  _foeProxy.stats = pubStats;
  _foeProxy.stages = foe.stages;
  _foeProxy.statuses = foe.statuses;
  _foeProxy.effects = filterPublicFoeEffects(foe.effects);
  _foeProxy.traitState = foe.traitState;
  // Live Fog-of-War: opponent's hidden characteristic (坚硬/强袭/精神/精准) is not observable.
  _foeProxy.characteristic = undefined;
  _foeProxy.highAtk = foe.highAtk;
  _foeProxy.traits = foe.traits;
  _foeProxy.soul = foe.soul;
  _foeProxy.moves = proxyMoves;
  return _foeProxy;
}

// Reusable scratch buffers for encodeObservationInto (single-threaded JS, never re-entered)
const _scratchRegSlots = [null, null, null, null, null];
const _scratchFoeAtkMoves = new Array(8);
const _scratchFoeAtkSlots = new Array(8);

function resolveFoeAttackMoves(previewFoe, moveById, data, metaById) {
  const moves = previewFoe.moves;
  let count = 0;
  if (!moves || !moves.length) return 0;
  for (let i = 0; i < moves.length && count < 8; i++) {
    const slot = moves[i];
    if (slot.pp <= 0) continue;
    const meta = getMoveMetaById(slot.id, moveById, data, metaById);
    if (!meta || (meta.cat !== 1 && meta.cat !== 2)) continue;
    _scratchFoeAtkMoves[count] = meta;
    _scratchFoeAtkSlots[count] = slot;
    count++;
  }
  return count;
}

function encodeActionsSection(
  state, side, K, numActions, self, foe, previewFoe, selfTeam, selfAct,
  selfSpd, foeSpdRef, obsSpeedRel, isLive,
  data, moveVocab, moveById, metaById,
  views, envIdx, preZeroed, reuseMaskFromViews, copySlotsFromLiveViews,
  isPure = false, disableSwitch = false,
) {
  const mOut = views.mask;
  const mBase = envIdx * numActions;
  const aOut = views.actions;
  const aEnvBase = envIdx * numActions * ACTION_DIM;
  const mvIdOut = views.moveIds;
  const mvIdBase = envIdx * numActions;

  if (reuseMaskFromViews) {
    // Copy mask & moveIds from liveViews and populate _scratchRegSlots once
    mOut.set(reuseMaskFromViews.mask.subarray(mBase, mBase + numActions), mBase);
    mvIdOut.set(reuseMaskFromViews.moveIds.subarray(mvIdBase, mvIdBase + numActions), mvIdBase);
    _scratchRegSlots[0] = null; _scratchRegSlots[1] = null; _scratchRegSlots[2] = null;
    _scratchRegSlots[3] = null; _scratchRegSlots[4] = null;
    let rc = 0;
    const smv = self.moves;
    for (let i = 0; i < smv.length; i++) {
      const m = smv[i];
      if (m.fifth) { if (!_scratchRegSlots[4]) _scratchRegSlots[4] = m; }
      else if (rc < 4) _scratchRegSlots[rc++] = m;
    }
  } else {
    fillLegalActionMask(state, side, K, mOut, mBase, _scratchRegSlots);
    if (disableSwitch && state.phase !== 'switch') {
      let anyLegal = false;
      for (let a = 0; a < 7 && a < numActions; a++) {
        if (mOut[mBase + a]) anyLegal = true;
      }
      for (let a = 7; a < numActions; a++) mOut[mBase + a] = 0;
      if (!anyLegal && numActions > 5) mOut[mBase + 5] = 1;
    }
  }

  // Bulk-zero the entire action slice in 1 contiguous SIMD memset when not preZeroed
  if (!preZeroed) {
    aOut.fill(0, aEnvBase, aEnvBase + numActions * ACTION_DIM);
    if (!reuseMaskFromViews) mvIdOut.fill(0, mvIdBase, mvIdBase + numActions);
  }

  // Single-pass scan over foe.effects (eliminates 4 separate .some() / hasStatusImmunity loops!)
  let foeHasStatImmFx = false;
  let foeHasEffect45 = false;
  let foeHasEffect51 = false;
  let foeHasMirrorStage = false;
  const foeFxArr = foe.effects;
  const foeFxLen = foeFxArr ? foeFxArr.length : 0;
  for (let i = 0; i < foeFxLen; i++) {
    const e = foeFxArr[i];
    if (!e) continue;
    const t = e.turns;
    const turnsOk = t == null || t > 0;
    if (!isLive && t > 0) {
      if (e.id === 45) foeHasEffect45 = true;
      else if (e.id === 51) foeHasEffect51 = true;
    }
    if (!e.delay && turnsOk) {
      if (e.id === 48 || e.spec?.op === 'immuneStatus') foeHasStatImmFx = true;
      else if (!isLive && e.spec?.op === 'mirrorStage') foeHasMirrorStage = true;
    }
  }

  const foeStatusImm = foeHasStatImmFx || (foe.monsterId === 4840 && visibleXingliLowPp(foe, self, false, true, isLive));
  const foeHasEffects = isLive ? foeStatusImm : foeFxLen > 0;
  const foeHasPosStage = hasAnyPosStage(foe.stages);
  const selfOverclock = hasOverclock(self);
  const selfAccMul = fastAccuracyMul(self);

  // Hoist active foe & self preview invariants ONCE outside all 65 move/switch damage previews!
  const foeStateArg = (previewFoe === _foeProxy && foe.monsterId === 4258) ? null : state;
  const foeSubjugated = hasSubjugated(foe);
  const foeAtkBaseMult = foeSubjugated ? 0 : computeAttackerBaseMult(previewFoe);
  const foeDefBaseMult = computeDefenderBaseMult(previewFoe);
  const foeDialGuard = (foe.traitState?.['star:dialGuard']?.l ?? 0) > 0;
  const foeHardMul = isLive ? 1 : fastHardnessMul(foe);
  const foeOff1 = isLive ? 1 : fastOffenseMul1(foe);
  const foeOff2 = isLive ? 1 : fastOffenseMul2(foe);
  const foePosStage = foeHasPosStage;
  const foeWeiyue = foe.monsterId === 4510 && foe.traitState?.['weiyue:yongjun']?.a === 1;
  const foeXingliSh = foe.monsterId === 4840 && (foe.shield ?? 0) > 0;
  const foeHpDenom = foe.hp > 1 ? foe.hp : 1;
  const foeMaxHpDenom = foe.maxHp > 1 ? foe.maxHp : 1;

  // When foe doesn't copy opponent base stats (45/51) or mirror stages, foe's atk/spAtk/def/spDef are invariant across all cand!
  const foeStatCanCache = !foeHasEffect45 && !foeHasEffect51 && !foeHasMirrorStage && foe.monsterId !== 4510;
  let cachedFoeDef = -1, cachedFoeSpDef = -1, cachedFoeAtk = -1, cachedFoeSpAtk = -1;
  let foeAtkMoveCount = -1;

  // Hoist self active attacker invariants for moves 0..4 (and reuse for switch slot k === selfAct!)
  const selfSubjugated = hasSubjugated(self);
  const selfAtkBaseMult = selfSubjugated ? 0 : computeAttackerBaseMult(self);
  const selfOff1 = fastOffenseMul1(self);
  const selfOff2 = fastOffenseMul2(self);
  const selfPosStage = hasAnyPosStage(self.stages);
  const selfWeiyue = self.monsterId === 4510 && self.traitState?.['weiyue:yongjun']?.a === 1;
  const selfXingliSh = self.monsterId === 4840 && (self.shield ?? 0) > 0;
  const selfWeiyueJueyuan = self.traitState?.['weiyue:jueyuan']?.a === 1;
  const foeMhwtBao = foe.traitState?.['mhwt:bao']?.a === 1;
  const selfIs4355Low = self.monsterId === 4355 && self.hp * 2 < (self.maxHp > 1 ? self.maxHp : 1);
  let selfAtk = -1, selfSpAtk = -1;
  let selfDefVsFoe = -1, selfSpDefVsFoe = -1;
  let selfBestOffFactor = 1, selfBestCandDmg = 0;

  for (let a = 0; a < numActions; a++) {
    const aBase = aEnvBase + a * ACTION_DIM;
    if (copySlotsFromLiveViews && (a === 5 || a === 6)) {
      aOut.set(copySlotsFromLiveViews.actions.subarray(aBase, aBase + ACTION_DIM), aBase);
      continue;
    }
    const isLegal = mOut[mBase + a];
    aOut[aBase + 0] = isLegal;

    if (a < 5) {
      const slot = _scratchRegSlots[a];
      const meta = slot ? getMoveMetaById(slot.id, moveById, data, metaById) : null;
      if (slot && meta) {
        if (!reuseMaskFromViews) mvIdOut[mvIdBase + a] = moveVocab.get(meta.id) ?? 0;
        const cat = meta.cat;
        const seFlags = meta.seFlags;
        const gemEffects = slot.gemId ? resolveGemEffects(slot.gemId, data?.gems) : null;
        let gemPow = 0, gemPrio = 0, gemBonusDmg = 0, gemTagBits = 0;
        if (gemEffects?.length) {
          for (let g = 0; g < gemEffects.length; g++) {
            const ge = gemEffects[g];
            const gid = ge.id;
            const pb = GEM_POWER_BONUS[gid];
            if (pb && (cat === 1 || cat === 2) && meta.power > 0) gemPow += pb;
            else if (GEM_JI_FENG[gid] && self.hp < GEM_JI_FENG[gid]) gemPrio += 1;
            else if (GEM_XUN_LEI[gid] && foe.hp < GEM_XUN_LEI[gid]) gemPrio += 1;
            else if (gid === 1528 || gid === 29) { gemBonusDmg += ge.args?.[0] ?? 0; gemTagBits |= 256; }
            else if (gid === 756 || gid === 10 || gid === 22) gemTagBits |= 4;
            else if (gid === 4) gemTagBits |= 32;
            else if (gid === 2516 || gid === 2522 || gid === 2523) gemTagBits |= 128;
          }
        }
        let b14Prio = 0;
        if ((seFlags & SE_1976) && selfWeiyue) b14Prio += 1;
        if ((seFlags & SE_1977) && selfWeiyueJueyuan) b14Prio += 1;
        if ((seFlags & SE_2382) && foeMhwtBao) b14Prio += 1;
        if (selfIs4355Low) b14Prio += 1;
        const effPrio = meta.prio + (selfOverclock ? 1 : 0) + gemPrio + b14Prio;

        if (cat === 1) aOut[aBase + 1] = 1;
        else if (cat === 2) aOut[aBase + 2] = 1;
        else if (cat === 4) aOut[aBase + 3] = 1;
        if (a === 4) aOut[aBase + 6] = 1;
        let effPower = meta.power + gemPow;
        if (meta.power === 0 && self.monsterId === 4661 && (meta.id === 37460 || (meta.id >= 13739 && meta.id <= 13744))) {
          effPower = 170 + 50 * wuweiGualiLayers(self) + gemPow;
        }
        aOut[aBase + 7] = clamp(effPower / 160, 0, 3);
        aOut[aBase + 8] = clamp(effPrio * 0.2, -1, 1);
        const effAcc = meta.acc * selfAccMul;
        aOut[aBase + 9] = clamp((effAcc < 100 ? effAcc : 100) * 0.01, 0, 1);
        aOut[aBase + 10] = meta.mustHit;
        aOut[aBase + 11] = clamp(slot.pp / meta.maxPp, 0, 1);
        if (slot.pp <= 1) aOut[aBase + 12] = 1;

        let pDmg = 0, pAfter = 0, pFactor = 1, pStab = 1;
        if (isPure) {
          // Pure zero-prior mode: keep ONLY exact type-chart effectiveness & STAB; skip all approx damage/KO/speed heuristics!
          if ((cat === 1 || cat === 2) && !selfSubjugated) {
            const effectiveMoveType = (self.type === 223 && (seFlags & (SE_2603 | SE_2468))) ? 223 : meta.type;
            pFactor = effectiveness(effectiveMoveType, foe.type, data);
            pStab = stabMultiplier(self.type, effectiveMoveType, data);
          }
          aOut[aBase + 13] = clamp(pFactor * 0.25, 0, 1);
          if (pStab > 1) aOut[aBase + 14] = 1;
        } else {
          if ((cat === 1 || cat === 2) && !selfSubjugated) {
            const atkVal = cat === 1
              ? (selfAtk < 0 ? (selfAtk = attackStat(self, 'atk', previewFoe, false, state)) : selfAtk)
              : (selfSpAtk < 0 ? (selfSpAtk = attackStat(self, 'spAtk', previewFoe, false, state)) : selfSpAtk);
            let defVal;
            if (cat === 1) {
              if (foeStatCanCache && !(self.effects?.length)) {
                defVal = cachedFoeDef < 0 ? (cachedFoeDef = defenseStat(previewFoe, 'def', false, self, false, 0, foeStateArg)) : cachedFoeDef;
              } else {
                defVal = selfDefVsFoe < 0 ? (selfDefVsFoe = defenseStat(previewFoe, 'def', false, self, false, 0, foeStateArg)) : selfDefVsFoe;
              }
            } else {
              if (foeStatCanCache && !(self.effects?.length)) {
                defVal = cachedFoeSpDef < 0 ? (cachedFoeSpDef = defenseStat(previewFoe, 'spDef', false, self, false, 0, foeStateArg)) : cachedFoeSpDef;
              } else {
                defVal = selfSpDefVsFoe < 0 ? (selfSpDefVsFoe = defenseStat(previewFoe, 'spDef', false, self, false, 0, foeStateArg)) : selfSpDefVsFoe;
              }
            }
            previewDamageFast(
              self, previewFoe, meta, data, slot,
              atkVal, defVal, selfAtkBaseMult, foeDefBaseMult, foeDialGuard, foeHardMul,
              cat === 1 ? selfOff1 : selfOff2,
              selfPosStage, selfWeiyue, selfXingliSh,
              _tmpPrev,
            );
            previewSpiritMoveDamage(self, previewFoe, meta, state, _tmpPrev);
            pDmg = _tmpPrev.dmg;
            pAfter = _tmpPrev.afterShield;
            pFactor = _tmpPrev.factor;
            pStab = _tmpPrev.stab;
            if (slot.pp > 0) {
              if (pFactor > selfBestOffFactor) selfBestOffFactor = pFactor;
              if (pDmg > selfBestCandDmg) selfBestCandDmg = pDmg;
            }
          }
          const totalDmg = pDmg + gemBonusDmg;
          const totalAfterShield = pAfter + gemBonusDmg;
          aOut[aBase + 13] = clamp(pFactor * 0.25, 0, 1);
          if (pStab > 1) aOut[aBase + 14] = 1;
          aOut[aBase + 15] = clamp(totalDmg / foeHpDenom, 0, 2);
          aOut[aBase + 16] = clamp(totalDmg / foeMaxHpDenom, 0, 2);
          aOut[aBase + 17] = clamp(totalAfterShield / foeHpDenom, 0, 2);
          if (totalAfterShield >= foe.hp && totalDmg > 0) aOut[aBase + 18] = 1;
          aOut[aBase + 19] = effPrio > 0 ? 1 : (obsSpeedRel > 0 ? 0.5 : (selfSpd > foeSpdRef ? 0.25 : 0));
        }

        const bits = meta.tagBits | gemTagBits;
        if (bits) {
          const b0 = (bits & 1) ? 1 : 0;
          const b1 = (bits & 2) ? 1 : 0;
          const b2 = (bits & 4) ? 1 : 0;
          aOut[aBase + 20] = b0;
          aOut[aBase + 21] = b1;
          aOut[aBase + 22] = b2;
          if (bits & 8) aOut[aBase + 23] = 1;
          if (bits & 16) aOut[aBase + 24] = 1;
          if (bits & 32) aOut[aBase + 25] = 1;
          if (bits & 64) aOut[aBase + 26] = 1;
          if (bits & 128) aOut[aBase + 27] = 1;
          if (bits & 256) aOut[aBase + 28] = 1;
          if (!isPure) {
            if (b0 && foeHasEffects) aOut[aBase + 29] = 1;
            if (b1 && foeHasPosStage) aOut[aBase + 30] = 1;
            if (b2 && !foeStatusImm) aOut[aBase + 31] = 1;
          }
        }
      }
    } else if (a === 5) {
      aOut[aBase + 4] = 1;
      const missing = self.maxHp > self.hp ? self.maxHp - self.hp : 0;
      aOut[aBase + 15] = clamp((missing < 250 ? missing : 250) / (self.maxHp > 1 ? self.maxHp : 1), 0, 1);
      if (!isPure && self.hp < self.maxHp * 0.4) aOut[aBase + 16] = 1;
    } else if (a === 6) {
      aOut[aBase + 5] = 1;
      let zeroCount = 0, lowCount = 0;
      const mlen = self.moves.length;
      for (let i = 0; i < mlen; i++) {
        const pp = self.moves[i].pp;
        if (pp === 0) zeroCount++;
        if (pp <= 1) lowCount++;
      }
      const invLen = 1 / (mlen > 1 ? mlen : 1);
      aOut[aBase + 15] = zeroCount * invLen;
      aOut[aBase + 16] = lowCount * invLen;
    } else {
      const k = a - 7;
      const cand = selfTeam[k];
      aOut[aBase + 32] = 1;
      if (state.phase === 'switch') aOut[aBase + 33] = 1;
      if (cand && cand.hp > 0) {
        const cMoves = cand.moves;
        const cLen = cMoves.length;
        let ppSum = 0;
        if (isPure) {
          // Pure zero-prior mode: objective candidate HP/slot/PP only (zero switch damage/KO/safe-switch heuristics!)
          for (let i = 0; i < cLen; i++) {
            const meta = getMoveMetaById(cMoves[i].id, moveById, data, metaById);
            ppSum += cMoves[i].pp / (meta ? meta.maxPp : 5);
          }
          const ppAvg = ppSum / (cLen > 1 ? cLen : 1);
          aOut[aBase + 7] = clamp(cand.hp / (cand.maxHp > 1 ? cand.maxHp : 1), 0, 1);
          aOut[aBase + 10] = k / (K > 2 ? K - 1 : 1);
          aOut[aBase + 11] = clamp(ppAvg, 0, 1);
        } else {
          let bestOffFactor = 1;
          let bestCandDmg = 0;

          if (k === selfAct) {
            // Reuse already-computed attack previews from slots 0..4!
            bestOffFactor = selfBestOffFactor;
            bestCandDmg = selfBestCandDmg;
            for (let i = 0; i < cLen; i++) {
              const meta = getMoveMetaById(cMoves[i].id, moveById, data, metaById);
              ppSum += cMoves[i].pp / (meta ? meta.maxPp : 5);
            }
          } else {
            const candSubjugated = hasSubjugated(cand);
            let candAtk = -1, candSpAtk = -1;
            let candBaseMult = -1, candOff1 = 1, candOff2 = 1, candPosStage = false, candWeiyue = false, candXingliSh = false;
            const candHasFx = Boolean(cand.effects?.length);
            let localFoeDef = -1, localFoeSpDef = -1;
            for (let i = 0; i < cLen; i++) {
              const slot = cMoves[i];
              const meta = getMoveMetaById(slot.id, moveById, data, metaById);
              ppSum += slot.pp / (meta ? meta.maxPp : 5);
              if (!meta || slot.pp <= 0 || candSubjugated) continue;
              const cat = meta.cat;
              if (cat !== 1 && cat !== 2) continue;
              if (candBaseMult < 0) {
                candBaseMult = computeAttackerBaseMult(cand);
                candOff1 = fastOffenseMul1(cand);
                candOff2 = fastOffenseMul2(cand);
                candPosStage = hasAnyPosStage(cand.stages);
                candWeiyue = cand.monsterId === 4510 && cand.traitState?.['weiyue:yongjun']?.a === 1;
                candXingliSh = cand.monsterId === 4840 && (cand.shield ?? 0) > 0;
              }
              const atkVal = cat === 1
                ? (candAtk < 0 ? (candAtk = attackStat(cand, 'atk', previewFoe, false, state)) : candAtk)
                : (candSpAtk < 0 ? (candSpAtk = attackStat(cand, 'spAtk', previewFoe, false, state)) : candSpAtk);
              let defVal;
              if (cat === 1) {
                if (foeStatCanCache && !candHasFx) {
                  defVal = cachedFoeDef < 0 ? (cachedFoeDef = defenseStat(previewFoe, 'def', false, cand, false, 0, foeStateArg)) : cachedFoeDef;
                } else {
                  defVal = localFoeDef < 0 ? (localFoeDef = defenseStat(previewFoe, 'def', false, cand, false, 0, foeStateArg)) : localFoeDef;
                }
              } else {
                if (foeStatCanCache && !candHasFx) {
                  defVal = cachedFoeSpDef < 0 ? (cachedFoeSpDef = defenseStat(previewFoe, 'spDef', false, cand, false, 0, foeStateArg)) : cachedFoeSpDef;
                } else {
                  defVal = localFoeSpDef < 0 ? (localFoeSpDef = defenseStat(previewFoe, 'spDef', false, cand, false, 0, foeStateArg)) : localFoeSpDef;
                }
              }
              previewDamageFast(
                cand, previewFoe, meta, data, slot,
                atkVal, defVal, candBaseMult, foeDefBaseMult, foeDialGuard, foeHardMul,
                cat === 1 ? candOff1 : candOff2,
                candPosStage, candWeiyue, candXingliSh,
                _tmpPrev,
              );
              if (_tmpPrev.factor > bestOffFactor) bestOffFactor = _tmpPrev.factor;
              if (_tmpPrev.dmg > bestCandDmg) bestCandDmg = _tmpPrev.dmg;
            }
          }

          // Foe attacking candidate (uses pre-filtered _scratchFoeAtkMoves + cached foeAtk/foeSpAtk!)
          let worstDefFactor = 1;
          let worstFoeDmg = 0;
          if (!foeSubjugated) {
            if (foeAtkMoveCount < 0) {
              foeAtkMoveCount = resolveFoeAttackMoves(previewFoe, moveById, data, metaById);
            }
            if (foeAtkMoveCount > 0) {
              const candDefBaseMult = computeDefenderBaseMult(cand);
              const candDialGuard = (cand.traitState?.['star:dialGuard']?.l ?? 0) > 0;
              const candHardMul = fastHardnessMul(cand);
              const candHasFx = Boolean(cand.effects?.length);
              let candDef = -1, candSpDef = -1;
              let localFoeAtk = -1, localFoeSpAtk = -1;
              for (let i = 0; i < foeAtkMoveCount; i++) {
                const meta = _scratchFoeAtkMoves[i];
                const slot = _scratchFoeAtkSlots[i];
                const cat = meta.cat;
                let atkVal;
                if (cat === 1) {
                  if (foeStatCanCache && !candHasFx) {
                    atkVal = cachedFoeAtk < 0 ? (cachedFoeAtk = attackStat(previewFoe, 'atk', cand, false, foeStateArg)) : cachedFoeAtk;
                  } else {
                    atkVal = localFoeAtk < 0 ? (localFoeAtk = attackStat(previewFoe, 'atk', cand, false, foeStateArg)) : localFoeAtk;
                  }
                } else {
                  if (foeStatCanCache && !candHasFx) {
                    atkVal = cachedFoeSpAtk < 0 ? (cachedFoeSpAtk = attackStat(previewFoe, 'spAtk', cand, false, foeStateArg)) : cachedFoeSpAtk;
                  } else {
                    atkVal = localFoeSpAtk < 0 ? (localFoeSpAtk = attackStat(previewFoe, 'spAtk', cand, false, foeStateArg)) : localFoeSpAtk;
                  }
                }
                const defVal = cat === 1
                  ? (candDef < 0 ? (candDef = defenseStat(cand, 'def', false, previewFoe, false, 0, state)) : candDef)
                  : (candSpDef < 0 ? (candSpDef = defenseStat(cand, 'spDef', false, previewFoe, false, 0, state)) : candSpDef);
                previewDamageFast(
                  previewFoe, cand, meta, data, slot,
                  atkVal, defVal, foeAtkBaseMult, candDefBaseMult, candDialGuard, candHardMul,
                  cat === 1 ? foeOff1 : foeOff2,
                  foePosStage, foeWeiyue, foeXingliSh,
                  _tmpPrev,
                );
                if (_tmpPrev.factor > worstDefFactor) worstDefFactor = _tmpPrev.factor;
                if (_tmpPrev.dmg > worstFoeDmg) worstFoeDmg = _tmpPrev.dmg;
              }
            }
          }

          const ppAvg = ppSum / (cLen > 1 ? cLen : 1);
          aOut[aBase + 7] = clamp(cand.hp / (cand.maxHp > 1 ? cand.maxHp : 1), 0, 1);
          if (cand.stats.spd > foeSpdRef) aOut[aBase + 8] = 1;
          aOut[aBase + 9] = clamp(cand.stats.spd / (foeSpdRef > 1 ? foeSpdRef : 1) - 1, -1, 1);
          aOut[aBase + 10] = k / (K > 2 ? K - 1 : 1);
          aOut[aBase + 11] = clamp(ppAvg, 0, 1);
          aOut[aBase + 13] = clamp(bestOffFactor * 0.25, 0, 1);
          aOut[aBase + 14] = clamp(worstDefFactor * 0.25, 0, 1);
          aOut[aBase + 15] = clamp(bestCandDmg / foeHpDenom, 0, 2);
          aOut[aBase + 16] = clamp(worstFoeDmg / (cand.hp > 1 ? cand.hp : 1), 0, 2);
          if (bestCandDmg >= foe.hp && bestCandDmg > 0) aOut[aBase + 17] = 1;
          if (worstFoeDmg < cand.hp * 0.5) aOut[aBase + 18] = 1;
          if (foeHasPosStage) aOut[aBase + 19] = 1;
        }
      }
    }
  }
}

function findTreeSeaOwner(team, treeEntry) {
  if (!Array.isArray(team) || !team.length) return null;
  if (treeEntry?.ownerId != null) {
    for (let i = 0; i < team.length; i++) {
      if (team[i] && team[i].monsterId === treeEntry.ownerId) return team[i];
    }
  }
  for (let i = 0; i < team.length; i++) {
    if (team[i] && team[i].monsterId === 3739) return team[i];
  }
  return treeEntry?.owner ?? null;
}

function treeSeaPoolFrac(owner, tempMaxHp) {
  if (!owner || owner.hp <= 0 || tempMaxHp <= 0) return 0;
  const effMax = owner.maxHp + (owner.tempMaxHp || 0);
  // Support both simulator (maxHp=base, tempMaxHp=delta) and unsplit live maxHp=base+delta
  const baseMax = (owner.tempMaxHp || 0) > 0
    ? owner.maxHp
    : (Math.abs(Math.floor((effMax - tempMaxHp) * 0.21) - tempMaxHp) <= 2 ? effMax - tempMaxHp : owner.maxHp);
  return clamp((owner.hp - baseMax) / tempMaxHp, 0, 1);
}

function canCopySelfFighterLiveToOracle(f, isActive) {
  if (!f || isActive) return false;
  if (f.monsterId === 4840) return false;
  if (f.effects && f.effects.length > 0) return false;
  if ((f.attackImmuneHits ?? 0) > 0 || (f.attackImmuneTurns ?? 0) > 0) return false;
  if ((f.attackDamageImmuneHits ?? 0) > 0 || (f.attackDamageImmuneTurns ?? 0) > 0) return false;
  if ((f.mustCritHits ?? 0) > 0 || (f.mustCritTurns ?? 0) > 0) return false;
  return true;
}

export function encodeObservationInto(
  state,
  side,
  {data, monsterVocab, moveVocab, moveById, monsterById = null, publicMoveIdsByMonster = null, teamSize = null, obsMode = 'live', obsStyle = 'legacy', disableSwitch = false},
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
  const metaById = getMetaCacheForMoveMap(moveById);

  // Resolve monster lookup lazily if caller didn't pre-build monsterById
  let monMap = monsterById;
  if (!monMap && isLive && data?.monsters) {
    if (!data._monsterByIdCache) {
      data._monsterByIdCache = new Map(data.monsters.map(m => [m.ID, m]));
    }
    monMap = data._monsterByIdCache;
  }

  // Build a zero-leak public proxy of active `foe` in live mode (reuses fixed-shape _foeProxy!)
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
    previewFoe = populateFoeProxy(foe, pubStats, proxyMoves);
    const rawRel = liveView?.speedRel ? (liveView.speedRel.get(slotPairKey(selfAct, foeAct)) ?? 0) : 0;
    const mySpdSt = self.stages?.spd ?? 0;
    if (rawRel > 0 && mySpdSt >= foeSpdStage) obsSpeedRel = 1;
    else if (rawRel < 0 && mySpdSt <= foeSpdStage) obsSpeedRel = -1;
    else if (mySpdSt - foeSpdStage >= 2) obsSpeedRel = 1;
    else if (foeSpdStage - mySpdSt >= 2) obsSpeedRel = -1;
  } else {
    foeSpdRef = actingSpeed(foe, self, state);
    obsSpeedRel = selfSpd > foeSpdRef ? 1 : selfSpd < foeSpdRef ? -1 : 0;
  }

  // 1. Global context [42]
  const gOut = views.global;
  const gBase = envIdx * GLOBAL_DIM;
  let selfAlive = 0, foeAlive = 0, selfHpSum = 0, foeHpSum = 0;
  let selfHasWuji = 0, foeWujiKnown = 0;
  for (let k = 0; k < selfTeam.length; k++) {
    const f = selfTeam[k];
    if (f.hp > 0) {
      selfAlive++;
      selfHpSum += f.hp / (f.maxHp > 1 ? f.maxHp : 1);
    }
    if (f.monsterId === 4800) selfHasWuji = 1;
  }
  const lvRev = liveView?.revealed;
  const lvHp = liveView?.lastSeenHp;
  const lvMaxHp = liveView?.lastSeenMaxHp;
  for (let k = 0; k < foeTeam.length; k++) {
    const f = foeTeam[k];
    const isAct = k === foeAct;
    const isRev = !isLive || isAct || Boolean(lvRev?.[k]);
    if (f.hp > 0) foeAlive++;
    if (!isLive || isAct) {
      if (f.hp > 0) foeHpSum += f.hp / (f.maxHp > 1 ? f.maxHp : 1);
    } else if (f.hp <= 0) {
      // +0
    } else if (lvRev?.[k]) {
      const h = lvHp[k];
      if (h > 0) foeHpSum += h / (lvMaxHp[k] > 1 ? lvMaxHp[k] : 1);
    } else {
      foeHpSum += 1.0;
    }
    if (isRev && f.monsterId === 4800) foeWujiKnown = 1;
  }
  if (!foeWujiKnown && isLive && self.statuses?.length) {
    const st = self.statuses;
    for (let i = 0; i < st.length; i++) {
      if (st[i].id === 31) { foeWujiKnown = 1; break; }
    }
  }
  const invK = 1 / (K > 1 ? K : 1);
  const round = state.round ?? 0;

  gOut[gBase + 0] = clamp(round / maxRounds, 0, 1);
  gOut[gBase + 1] = clamp((maxRounds - round) / maxRounds, 0, 1);
  gOut[gBase + 2] = (isLive && state.challengerKnown === false)
    ? 0.5
    : ((state.challenger ?? 0) === side ? 1 : 0);
  gOut[gBase + 3] = clamp((state.prevRoundFixedDmg ?? 0) * 0.001, 0, 2);
  gOut[gBase + 4] = clamp(self.hp / (self.maxHp > 1 ? self.maxHp : 1) - foe.hp / (foe.maxHp > 1 ? foe.maxHp : 1), -1, 1);
  gOut[gBase + 5] = obsSpeedRel;
  gOut[gBase + 6] = clamp(selfSpd / (foeSpdRef > 1 ? foeSpdRef : 1) - 1, -1, 1);
  gOut[gBase + 7] = selfAlive * invK;
  gOut[gBase + 8] = foeAlive * invK;
  gOut[gBase + 9] = selfHpSum * invK;
  gOut[gBase + 10] = foeHpSum * invK;
  gOut[gBase + 11] = state.phase === 'switch' ? 1 : 0;
  gOut[gBase + 12] = hasOverclock(self) ? 1 : 0;
  gOut[gBase + 13] = hasSubjugated(foe) ? 1 : 0;

  // Previous-turn public combat log features [14..23]
  const lt = liveView?.lastTurn;
  if (lt) {
    gOut[gBase + 14] = lt.hasPrev ?? 0;
    gOut[gBase + 15] = lt.selfWentFirst ?? 0;
    gOut[gBase + 16] = lt.equalPrioRace ?? 0;
    gOut[gBase + 17] = lt.foePhys ?? 0;
    gOut[gBase + 18] = lt.foeSpec ?? 0;
    gOut[gBase + 19] = lt.foeStatus ?? 0;
    gOut[gBase + 20] = lt.foeSwitchOrItem ?? 0;
    gOut[gBase + 21] = clamp(lt.foeMovePrio ?? 0, -1, 1);
    gOut[gBase + 22] = clamp(lt.foeDmgDealtRatio ?? 0, 0, 2);
    gOut[gBase + 23] = clamp(lt.selfDmgDealtRatio ?? 0, 0, 2);
  } else {
    gOut.fill(0, gBase + 14, gBase + 24);
  }

  // Team-level public sideState features [24..41]
  const selfSs = state.sideState?.[side];
  const foeSs = state.sideState?.[1 - side];
  gOut[gBase + 24] = (selfSs?.huangyuBoostPct ?? 0) > 0 ? 1 : 0;
  gOut[gBase + 25] = (foeSs?.huangyuBoostPct ?? 0) > 0 ? 1 : 0;
  gOut[gBase + 26] = selfSs?.goldenWanxiang ? 1 : 0;
  gOut[gBase + 27] = foeSs?.goldenWanxiang ? 1 : 0;
  gOut[gBase + 28] = clamp((selfSs?.xinMarkTurns ?? 0) / 3, 0, 1);
  gOut[gBase + 29] = clamp((foeSs?.xinMarkTurns ?? 0) / 3, 0, 1);
  gOut[gBase + 30] = selfSs?.starKeeper?.active ? clamp((selfSs.starKeeper.energy ?? 0) * 0.001, 0, 2) : 0;
  gOut[gBase + 31] = foeSs?.starKeeper?.active ? clamp((foeSs.starKeeper.energy ?? 0) * 0.001, 0, 2) : 0;
  gOut[gBase + 32] = selfHasWuji;
  gOut[gBase + 33] = foeWujiKnown;
  gOut[gBase + 34] = clamp((selfSs?.pishenFeathers ?? 0) / 7, 0, 1);
  gOut[gBase + 35] = clamp((foeSs?.pishenFeathers ?? 0) / 7, 0, 1);
  gOut[gBase + 36] = clamp(countTruthyVals(selfSs?.wuxing) * 0.25, 0, 1);
  gOut[gBase + 37] = clamp(countTruthyVals(foeSs?.wuxing) * 0.25, 0, 1);
  gOut[gBase + 38] = clamp(countTruthyVals(selfSs?.oscarBlessings) / 3, 0, 1);
  gOut[gBase + 39] = clamp(countTruthyVals(foeSs?.oscarBlessings) / 3, 0, 1);
  gOut[gBase + 40] = clamp((selfSs?.shenhun?.items?.length ?? 0) * 0.25, 0, 1);
  gOut[gBase + 41] = clamp((foeSs?.shenhun?.items?.length ?? 0) * 0.25, 0, 1);

  // Team-level Endless Tree Sea (#3739 玛洛迪斯 苍茫树海) features [42..45]
  // [42..43]: active & tier strength (Sign 143 sp_value / 420, public in live FOW)
  // [44..45]: remaining temp HP pool fraction (exact for self/active/oracle; 0.5 for hidden live bench foe)
  const selfTree = state.treeSea?.[side];
  const foeTree = state.treeSea?.[1 - side];
  if (selfTree?.active) {
    const owner = findTreeSeaOwner(selfTeam, selfTree);
    const tMax = Math.max(0, Number(selfTree.tempMaxHp || owner?.tempMaxHp || owner?.traitState?.maluo2190TempMaxHp || 0));
    gOut[gBase + 42] = clamp((tMax > 0 ? tMax : 210) / 420, 0.25, 1);
    gOut[gBase + 44] = treeSeaPoolFrac(owner, tMax);
  } else {
    gOut[gBase + 42] = 0;
    gOut[gBase + 44] = 0;
  }
  if (foeTree?.active) {
    const owner = findTreeSeaOwner(foeTeam, foeTree);
    const tMax = Math.max(0, Number(foeTree.tempMaxHp || owner?.tempMaxHp || owner?.traitState?.maluo2190TempMaxHp || 0));
    gOut[gBase + 43] = clamp((tMax > 0 ? tMax : 210) / 420, 0.25, 1);
    gOut[gBase + 45] = (!isLive || owner === foe) ? treeSeaPoolFrac(owner, tMax) : 0.5;
  } else {
    gOut[gBase + 43] = 0;
    gOut[gBase + 45] = 0;
  }
  // Next-entry inherited shield/barrier [46..47] (e.g. 4676 神觉·米斯迪克自爆传盾)
  const selfNextBuf = (selfSs?.nextShield ?? 0) + (selfSs?.nextBarrier ?? 0);
  const foeNextBuf = (foeSs?.nextShield ?? 0) + (foeSs?.nextBarrier ?? 0);
  gOut[gBase + 46] = selfNextBuf > 0 ? clamp(selfNextBuf * 0.001, 0, 2) : 0;
  gOut[gBase + 47] = foeNextBuf > 0 ? clamp(foeNextBuf * 0.001, 0, 2) : 0;

  // 2. Fighter tokens [2*K, FIGHTER_DIM] + fighter_ids [2*K]
  const preZeroed = Boolean(views._preZeroed);
  const fOut = views.fighters;
  const fIdOut = views.fighterIds;
  const fBase = envIdx * numFighters * FIGHTER_DIM;
  const fIdBase = envIdx * numFighters;
  if (!preZeroed) fOut.fill(0, fBase, fBase + numFighters * FIGHTER_DIM);

  _selfFighterOpts.obsMode = obsMode;
  _selfFighterOpts.state = state;
  _selfFighterOpts.side = side;
  _selfFighterOpts.monsterById = monMap;
  _selfFighterOpts.moveById = moveById;
  _selfFighterOpts.metaById = metaById;
  _selfFighterOpts.data = data;
  _selfFighterOpts.preZeroed = true;
  const selfCasts = liveView?.selfCastCounts;
  for (let k = 0; k < K; k++) {
    const f = selfTeam[k] ?? null;
    _selfFighterOpts.castCount = selfCasts ? (selfCasts[k] ?? 0) : 0;
    encodeFighterInto(f, true, k === selfAct, foe, fOut, fBase + k * FIGHTER_DIM, _selfFighterOpts);
    fIdOut[fIdBase + k] = f ? (monsterVocab.get(f.monsterId) ?? 0) : 0;
  }

  _foeFighterOpts.obsMode = obsMode;
  _foeFighterOpts.state = state;
  _foeFighterOpts.side = 1 - side;
  _foeFighterOpts.monsterById = monMap;
  _foeFighterOpts.moveById = moveById;
  _foeFighterOpts.metaById = metaById;
  _foeFighterOpts.data = data;
  _foeFighterOpts.preZeroed = true;
  const foeRevMoves = liveView?.revealedMoves;
  const foeCasts = liveView?.foeCastCounts;
  for (let k = 0; k < K; k++) {
    const f = foeTeam[k] ?? null;
    const isAct = k === foeAct;
    const isRev = !isLive || isAct || Boolean(lvRev?.[k]);
    _foeFighterOpts.revealed = isRev;
    _foeFighterOpts.lastSeenHp = lvHp ? lvHp[k] : undefined;
    _foeFighterOpts.lastSeenMaxHp = lvMaxHp ? lvMaxHp[k] : undefined;
    _foeFighterOpts.observedSpeedRel = isAct ? obsSpeedRel : 0;
    _foeFighterOpts.revealedMoveSet = foeRevMoves ? (foeRevMoves[k] ?? null) : null;
    _foeFighterOpts.castCount = isRev && foeCasts ? (foeCasts[k] ?? 0) : 0;
    encodeFighterInto(f, false, isAct, self, fOut, fBase + (K + k) * FIGHTER_DIM, _foeFighterOpts);
    fIdOut[fIdBase + K + k] = (f && isRev) ? (monsterVocab.get(f.monsterId) ?? 0) : 0;
  }

  // 3. Action candidate tokens [numActions, 34] + move_ids [numActions] + mask [numActions]
  encodeActionsSection(
    state, side, K, numActions, self, foe, previewFoe, selfTeam, selfAct,
    selfSpd, foeSpdRef, obsSpeedRel, isLive,
    data, moveVocab, moveById, metaById,
    views, envIdx, preZeroed, null, null,
    obsStyle === 'pure', Boolean(disableSwitch),
  );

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
    if (Array.isArray(histList) && histList.length > 0) {
      const cnt = histList.length < HISTORY_LEN ? histList.length : HISTORY_LEN;
      const invSlotDenom = 1 / (K > 2 ? K - 1 : 1);
      const invHistLen = 1 / HISTORY_LEN;
      for (let h = 0; h < cnt; h++) {
        const rec = histList[h];
        if (!rec || !rec.valid) continue;
        const hb = hEnvBase + h * HISTORY_DIM;
        const hib = hIdEnvBase + h * HISTORY_ID_DIM;
        hOut[hb + 0] = 1;
        hOut[hb + 1] = (h + 1) * invHistLen;
        const mk = Number(rec.myActKind ?? 3);
        if (mk >= 0 && mk < 4) hOut[hb + 2 + mk] = 1;
        const fk = Number(rec.foeActKind ?? 3);
        if (fk >= 0 && fk < 4) hOut[hb + 6 + fk] = 1;
        hOut[hb + 10] = Number(rec.selfWentFirst ?? 0);
        hOut[hb + 11] = Number(rec.equalPrioRace ?? 0);
        hOut[hb + 12] = clamp(Number(rec.selfDmgRatio ?? 0), 0, 2);
        hOut[hb + 13] = clamp(Number(rec.foeDmgRatio ?? 0), 0, 2);
        if (rec.selfDied) hOut[hb + 14] = 1;
        if (rec.foeDied) hOut[hb + 15] = 1;
        if (K > 1) {
          hOut[hb + 16] = clamp(Number(rec.mySlot ?? 0) * invSlotDenom, 0, 1);
          hOut[hb + 17] = clamp(Number(rec.foeSlot ?? 0) * invSlotDenom, 0, 1);
        }
        if (rec.mySkillFailed) hOut[hb + 18] = 1;
        if (rec.foeSkillFailed) hOut[hb + 19] = 1;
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
 * Shared-prefix dual-view encoder for PPO `--privileged-obs`.
 * Assumes `liveViews[envIdx]` was just populated by `encodeObservationInto(..., obsMode: 'live')`.
 * Copies 100%-identical slices (`history`, `historyIds`, `mask`, `needAction`, `moveIds`,
 * unchanged self bench fighters, potion actions 5..6, and shared global fields) directly from
 * `liveViews` and encodes only oracle-divergent fields — guaranteed bit-identical Float32 output!
 */
export function encodeOracleFromLiveInto(
  state,
  side,
  oracleCtx,
  liveViews,
  oracleViews,
  envIdx,
  liveView = null,
) {
  const {data, monsterVocab, moveVocab, moveById, monsterById = null, teamSize = null} = oracleCtx;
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
  const metaById = getMetaCacheForMoveMap(moveById);
  const preZeroed = Boolean(oracleViews._preZeroed);

  // 1. Copy global[0..41] from liveViews, then overwrite the 4 oracle-divergent indices [5, 6, 10, 33]
  const gBase = envIdx * GLOBAL_DIM;
  const gOut = oracleViews.global;
  gOut.set(liveViews.global.subarray(gBase, gBase + GLOBAL_DIM), gBase);

  const selfSpd = actingSpeed(self, foe, state);
  const foeSpdRef = actingSpeed(foe, self, state);
  const obsSpeedRel = selfSpd > foeSpdRef ? 1 : selfSpd < foeSpdRef ? -1 : 0;
  let foeHpSum = 0;
  let foeWujiKnown = 0;
  for (let k = 0; k < foeTeam.length; k++) {
    const f = foeTeam[k];
    if (f.hp > 0) foeHpSum += f.hp / (f.maxHp > 1 ? f.maxHp : 1);
    if (f.monsterId === 4800) foeWujiKnown = 1;
  }
  gOut[gBase + 2] = (state.challenger ?? 0) === side ? 1 : 0;
  gOut[gBase + 5] = obsSpeedRel;
  gOut[gBase + 6] = clamp(selfSpd / (foeSpdRef > 1 ? foeSpdRef : 1) - 1, -1, 1);
  gOut[gBase + 10] = foeHpSum / (K > 1 ? K : 1);
  gOut[gBase + 33] = foeWujiKnown;
  const foeTreeOracle = state.treeSea?.[1 - side];
  if (foeTreeOracle?.active) {
    const owner = findTreeSeaOwner(foeTeam, foeTreeOracle);
    const tMax = Math.max(0, Number(foeTreeOracle.tempMaxHp || owner?.tempMaxHp || owner?.traitState?.maluo2190TempMaxHp || 0));
    gOut[gBase + 45] = treeSeaPoolFrac(owner, tMax);
  } else {
    gOut[gBase + 45] = 0;
  }

  // 2. Fighter tokens: copy unchanged self bench fighters directly; re-encode active self & all foe fighters
  const fOut = oracleViews.fighters;
  const liveFOut = liveViews.fighters;
  const fIdOut = oracleViews.fighterIds;
  const fBase = envIdx * numFighters * FIGHTER_DIM;
  const fIdBase = envIdx * numFighters;
  fIdOut.set(liveViews.fighterIds.subarray(fIdBase, fIdBase + K), fIdBase);

  _selfFighterOpts.obsMode = 'oracle';
  _selfFighterOpts.state = state;
  _selfFighterOpts.side = side;
  _selfFighterOpts.monsterById = monsterById;
  _selfFighterOpts.moveById = moveById;
  _selfFighterOpts.metaById = metaById;
  _selfFighterOpts.data = data;
  _selfFighterOpts.preZeroed = preZeroed;
  const selfCasts = liveView?.selfCastCounts;
  for (let k = 0; k < K; k++) {
    const f = selfTeam[k] ?? null;
    const off = fBase + k * FIGHTER_DIM;
    if (canCopySelfFighterLiveToOracle(f, k === selfAct)) {
      fOut.set(liveFOut.subarray(off, off + FIGHTER_DIM), off);
    } else {
      _selfFighterOpts.castCount = selfCasts ? (selfCasts[k] ?? 0) : 0;
      encodeFighterInto(f, true, k === selfAct, foe, fOut, off, _selfFighterOpts);
    }
  }

  _foeFighterOpts.obsMode = 'oracle';
  _foeFighterOpts.state = state;
  _foeFighterOpts.side = 1 - side;
  _foeFighterOpts.monsterById = monsterById;
  _foeFighterOpts.moveById = moveById;
  _foeFighterOpts.metaById = metaById;
  _foeFighterOpts.data = data;
  _foeFighterOpts.preZeroed = preZeroed;
  const lvHp = liveView?.lastSeenHp;
  const lvMaxHp = liveView?.lastSeenMaxHp;
  const foeRevMoves = liveView?.revealedMoves;
  const foeCasts = liveView?.foeCastCounts;
  for (let k = 0; k < K; k++) {
    const f = foeTeam[k] ?? null;
    const isAct = k === foeAct;
    _foeFighterOpts.revealed = true;
    _foeFighterOpts.lastSeenHp = lvHp ? lvHp[k] : undefined;
    _foeFighterOpts.lastSeenMaxHp = lvMaxHp ? lvMaxHp[k] : undefined;
    _foeFighterOpts.observedSpeedRel = isAct ? obsSpeedRel : 0;
    _foeFighterOpts.revealedMoveSet = foeRevMoves ? (foeRevMoves[k] ?? null) : null;
    _foeFighterOpts.castCount = foeCasts ? (foeCasts[k] ?? 0) : 0;
    encodeFighterInto(f, false, isAct, self, fOut, fBase + (K + k) * FIGHTER_DIM, _foeFighterOpts);
    fIdOut[fIdBase + K + k] = f ? (monsterVocab.get(f.monsterId) ?? 0) : 0;
  }

  // 3. Actions: reuse mask, moveIds, and potion slots 5..6 directly from liveViews
  encodeActionsSection(
    state, side, K, numActions, self, foe, foe, selfTeam, selfAct,
    selfSpd, foeSpdRef, obsSpeedRel, false,
    data, moveVocab, moveById, metaById,
    oracleViews, envIdx, preZeroed, liveViews, liveViews,
    oracleCtx?.obsStyle === 'pure', Boolean(oracleCtx?.disableSwitch),
  );

  // 4. Copy history, historyIds, and needAction directly from liveViews (100% identical!)
  if (oracleViews.history && oracleViews.historyIds && liveViews.history && liveViews.historyIds) {
    const hBase = envIdx * HISTORY_LEN * HISTORY_DIM;
    const hiBase = envIdx * HISTORY_LEN * HISTORY_ID_DIM;
    oracleViews.history.set(liveViews.history.subarray(hBase, hBase + HISTORY_LEN * HISTORY_DIM), hBase);
    oracleViews.historyIds.set(liveViews.historyIds.subarray(hiBase, hiBase + HISTORY_LEN * HISTORY_ID_DIM), hiBase);
  }
  oracleViews.needAction[envIdx] = liveViews.needAction[envIdx];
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
    _preZeroed: true,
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
