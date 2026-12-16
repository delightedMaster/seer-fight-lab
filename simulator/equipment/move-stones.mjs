/**
 * Skill Stone catalog (`data/client-decoded/move_stones.json`, 21 attributes × D/C/B/A/S = 105 records).
 *
 * Synthetic Move ID encoding (`900000+`, guaranteed disjoint from `moves.json` <= 49999):
 *   moveId = 900000 + stoneId * 100 + (category === 2 ? 10 : 0) + effectId
 *   - stoneId  : 1..105 (official `move_stones.json` ID; S-rank = 5, 10, ..., 105)
 *   - category : 1 (物理) or 2 (特殊); auto-selected from monster's dominant attack stat if unspecified
 *   - effectId : 1..7 (`MoveEffect` slot; default 1 = signature elemental effect)
 *
 * Peak default 3-stone pool: 神秘石之力-S (70), 机械石之力-S (30), 电石之力-S (25).
 */
const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node);
let fs = null;
let path = null;
let fileURLToPath = null;
if (IS_NODE) {
  fs = (await import('node:fs')).default;
  path = (await import('node:path')).default;
  ({fileURLToPath} = await import('node:url'));
}

export const MOVE_STONE_ID_BASE = 900000;
export const MOVE_STONE_ID_MAX = 999999;
// Live Seer server Skill Stone ID range: 100000..299999
//   category = Math.floor(id / 100000) (1 = physical, 2 = special)
//   effectId = Math.floor((id % 100000) / 1000) || 1 (0 -> default slot 1, 1..7)
//   stoneId  = id % 1000 (1..105 in move_stones.json)
export const LIVE_MOVE_STONE_ID_MIN = 100001;
export const LIVE_MOVE_STONE_ID_MAX = 299999;

export const PEAK_SKILL_STONE_KEYS = Object.freeze(['shenmi_s', 'jixie_s', 'dian_s']);

export const PEAK_SKILL_STONES = Object.freeze({
  shenmi_s: {key: 'shenmi_s', stoneId: 70, name: '神秘石之力-S', shortName: '神秘-S', type: 14},
  jixie_s:  {key: 'jixie_s',  stoneId: 30, name: '机械石之力-S', shortName: '机械-S', type: 6},
  dian_s:   {key: 'dian_s',   stoneId: 25, name: '电石之力-S',   shortName: '电-S',   type: 5},
});

const FALLBACK_STONES = [
  {
    ID: 25, Name: '电石之力-S', Type: 5, Power: 160, MaxPP: 2, Accuracy: 100,
    MoveEffect: [
      {ID: 1, SideEffect: [10], SideEffectArg: [10]},
      {ID: 2, SideEffect: [4], SideEffectArg: [0, 15, 1]},
      {ID: 3, SideEffect: [4], SideEffectArg: [1, 15, 1]},
      {ID: 4, SideEffect: [4], SideEffectArg: [2, 15, 1]},
      {ID: 5, SideEffect: [4], SideEffectArg: [3, 15, 1]},
      {ID: 6, SideEffect: [4], SideEffectArg: [4, 15, 1]},
      {ID: 7, SideEffect: [4], SideEffectArg: [5, 15, 1]},
    ],
  },
  {
    ID: 30, Name: '机械石之力-S', Type: 6, Power: 160, MaxPP: 2, Accuracy: 100,
    MoveEffect: [
      {ID: 1, SideEffect: [5, 5], SideEffectArg: [1, 15, -1, 3, 15, -1]},
      {ID: 2, SideEffect: [4], SideEffectArg: [0, 15, 1]},
      {ID: 3, SideEffect: [4], SideEffectArg: [1, 15, 1]},
      {ID: 4, SideEffect: [4], SideEffectArg: [2, 15, 1]},
      {ID: 5, SideEffect: [4], SideEffectArg: [3, 15, 1]},
      {ID: 6, SideEffect: [4], SideEffectArg: [4, 15, 1]},
      {ID: 7, SideEffect: [4], SideEffectArg: [5, 15, 1]},
    ],
  },
  {
    ID: 70, Name: '神秘石之力-S', Type: 14, Power: 160, MaxPP: 2, Accuracy: 100,
    MoveEffect: [
      {ID: 1, SideEffect: [22], SideEffectArg: [10, 1]},
      {ID: 2, SideEffect: [4], SideEffectArg: [0, 15, 1]},
      {ID: 3, SideEffect: [4], SideEffectArg: [1, 15, 1]},
      {ID: 4, SideEffect: [4], SideEffectArg: [2, 15, 1]},
      {ID: 5, SideEffect: [4], SideEffectArg: [3, 15, 1]},
      {ID: 6, SideEffect: [4], SideEffectArg: [4, 15, 1]},
      {ID: 7, SideEffect: [4], SideEffectArg: [5, 15, 1]},
    ],
  },
];

let _cachedStoneMap = null;
const _resolvedMoveCache = new Map();

function loadDefaultStoneMap() {
  if (_cachedStoneMap) return _cachedStoneMap;
  const map = new Map();
  let list = FALLBACK_STONES;
  try {
    if (IS_NODE) {
      const here = path.dirname(fileURLToPath(import.meta.url));
      const jsonPath = path.resolve(here, '../../data/client-decoded/move_stones.json');
      if (fs.existsSync(jsonPath)) {
        const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        const arr = parsed?.data?.MoveStones?.MoveStone;
        if (Array.isArray(arr) && arr.length) list = arr;
      }
    }
  } catch {
    // fallback to built-in Peak S-rank stones
  }
  for (const row of list) map.set(Number(row.ID), row);
  _cachedStoneMap = map;
  return map;
}

export function isMoveStoneMoveId(id) {
  if (!Number.isInteger(id)) return false;
  if (id > MOVE_STONE_ID_BASE && id <= MOVE_STONE_ID_MAX) return true;
  if (id >= LIVE_MOVE_STONE_ID_MIN && id <= LIVE_MOVE_STONE_ID_MAX) {
    const cat = Math.floor(id / 100000);
    const effRaw = Math.floor((id % 100000) / 1000);
    const stoneId = id % 1000;
    return (cat === 1 || cat === 2) && effRaw >= 0 && effRaw <= 7 && stoneId >= 1 && stoneId <= 105;
  }
  return false;
}

export function encodeMoveStoneMoveId(stoneId, category = 1, effectId = 1) {
  const sid = Number(stoneId);
  const cat = Number(category) === 2 ? 2 : 1;
  const eff = Number(effectId);
  if (!Number.isInteger(sid) || sid < 1 || sid > 999) throw Error(`技能石编号无效: ${stoneId}`);
  if (!Number.isInteger(eff) || eff < 1 || eff > 7) throw Error(`技能石附加效果编号无效: ${effectId}`);
  return MOVE_STONE_ID_BASE + sid * 100 + (cat === 2 ? 10 : 0) + eff;
}

export function decodeMoveStoneMoveId(id) {
  if (!isMoveStoneMoveId(id)) return null;
  if (id >= LIVE_MOVE_STONE_ID_MIN && id <= LIVE_MOVE_STONE_ID_MAX) {
    const category = Math.floor(id / 100000) === 2 ? 2 : 1;
    const effRaw = Math.floor((id % 100000) / 1000);
    const effectId = effRaw === 0 ? 1 : effRaw;
    const stoneId = id % 1000;
    return {stoneId, category, effectId};
  }
  const offset = id - MOVE_STONE_ID_BASE;
  const stoneId = Math.floor(offset / 100);
  const rem = offset % 100;
  const catDigit = Math.floor(rem / 10);
  const effectId = rem % 10;
  if (stoneId < 1 || (catDigit !== 0 && catDigit !== 1) || effectId < 1 || effectId > 7) return null;
  return {stoneId, category: catDigit === 1 ? 2 : 1, effectId};
}

export function listMoveStones(customCatalog = null) {
  if (Array.isArray(customCatalog)) return customCatalog;
  return [...loadDefaultStoneMap().values()];
}

export function resolveMoveStoneMove(id, customCatalog = null) {
  const decoded = decodeMoveStoneMoveId(id);
  if (!decoded) return undefined;
  if (!customCatalog && _resolvedMoveCache.has(id)) return _resolvedMoveCache.get(id);
  const row = Array.isArray(customCatalog)
    ? customCatalog.find(s => Number(s.ID) === decoded.stoneId)
    : loadDefaultStoneMap().get(decoded.stoneId);
  if (!row) return undefined;
  const effRow = (row.MoveEffect || []).find(e => Number(e.ID) === decoded.effectId) ?? row.MoveEffect?.[0];
  const move = Object.freeze({
    ID: id,
    Name: row.Name,
    Category: decoded.category,
    Type: Number(row.Type),
    MaxPP: Number(row.MaxPP),
    Power: Number(row.Power),
    Priority: 0,
    MustHit: false,
    Accuracy: Number(row.Accuracy ?? 100),
    CritRate: 1,
    SideEffect: effRow?.SideEffect ? [...effRow.SideEffect] : [],
    SideEffectArg: effRow?.SideEffectArg ? [...effRow.SideEffectArg] : [],
    isMoveStone: true,
    stoneId: decoded.stoneId,
    stoneEffectId: decoded.effectId,
  });
  if (!customCatalog) _resolvedMoveCache.set(id, move);
  return move;
}

/** Resolve a Peak stone key ('shenmi_s' | 'jixie_s' | 'dian_s') or numeric stoneId into a synthetic moveId matching monster's dominant attack stat. */
export function moveStoneIdForMonster(stoneKeyOrId, monster, effectId = 1) {
  const stoneId = typeof stoneKeyOrId === 'string'
    ? PEAK_SKILL_STONES[stoneKeyOrId]?.stoneId
    : Number(stoneKeyOrId);
  if (!stoneId) throw Error(`未知技能石: ${stoneKeyOrId}`);
  const atk = Number(monster?.Atk ?? monster?.plainStats?.atk ?? monster?.stats?.atk ?? 100);
  const spAtk = Number(monster?.SpAtk ?? monster?.plainStats?.spAtk ?? monster?.stats?.spAtk ?? 100);
  const category = atk >= spAtk ? 1 : 2;
  return encodeMoveStoneMoveId(stoneId, category, effectId);
}

/**
 * Generate compact Skill Stone loadout variants for a monster:
 * - Always keeps Priority >= 1 moves (e.g. 先3) untouched.
 * - Replaces at most 1 of the remaining regular slots (0..3) with one of `stoneKeys`.
 * - Typically produces 1 + (2~3 replaceable slots) * 3 stones = 7~10 variants per monster.
 */
export function buildStoneMoveVariants(baseMoveIds, monster, data, stoneKeys = PEAK_SKILL_STONE_KEYS) {
  const getMove = (id) => {
    if (isMoveStoneMoveId(id)) return resolveMoveStoneMove(id, data?.moveStones);
    return data?.moves?.find(m => m.ID === id);
  };
  const variants = [{
    id: 'none',
    stoneKey: null,
    replacedSlot: -1,
    replacedMoveId: null,
    stoneMoveId: null,
    moveIds: baseMoveIds.slice(),
  }];
  const regCount = Math.min(4, baseMoveIds.length);
  for (let slot = 0; slot < regCount; slot++) {
    const oldId = baseMoveIds[slot];
    const oldMove = getMove(oldId);
    if (!oldMove) continue;
    // 先3（Priority >= 3）实战一般不替换；先1及普通槽允许尝试技能石
    if (Number(oldMove.Priority ?? 0) >= 3) continue;
    for (const key of stoneKeys) {
      const stoneMoveId = moveStoneIdForMonster(key, monster, 1);
      const nextIds = baseMoveIds.slice();
      nextIds[slot] = stoneMoveId;
      variants.push({
        id: `slot${slot}_${key}`,
        stoneKey: key,
        replacedSlot: slot,
        replacedMoveId: oldId,
        stoneMoveId,
        moveIds: nextIds,
      });
    }
  }
  return variants;
}
