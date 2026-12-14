// Parameter widths and validation shared by skills and soul rules.
import {GAME_STAT_NAMES} from './ops.mjs';
import {SHAPES, validateConditional} from './conditional.mjs';

export const EFFECT_ARGS = new Map([
  [1,0],[2,0],[3,0],[4,3],[5,3],[6,1],[21,3],[29,1],[30,0],[31,2],[32,1],[33,0],[35,0],[37,2],[39,2],[40,0],[41,2],[42,2],[43,1],[52,1],[53,2],[54,2],[88,2],[174,5],
  [10,1],[11,1],[12,1],[14,1],[15,1],[16,1],[20,2],[22,2],
  [94,1],[99,1],[103,1],[114,1],[641,1],
  [44,1],[45,1],[46,1],[47,1],[48,1],[49,1],[50,1],[51,1],[180,0],[821,1],[856,1],
  // 护盾 / 护罩 / 真伤 / 百分比 / 免疫 / 致命一击 / 刻印宝石
  [58,1],[436,1],[514,1],[570,1],[831,1],[847,1],[906,3],[972,1],
  [1204,1],[1315,1],[1342,1],[1528,1],[1568,0],[1844,1],[1989,0],[2301,1],
  [543,1],[1703,1],[1704,1],[1705,1],[1706,1],[1707,1],[2215,1],[2216,1],[2516,2],[2522,2],[2523,2],
  [1402,0],[1403,0],[1404,0],[1405,0],[1406,0],[1407,0],[1408,0],[1409,0],[1410,0],[1411,0],
  [1712,0],[1713,0],[1714,0],[1715,0],[1716,0],
  [1912,0],[1913,0],[1914,0],[1915,0],[1916,0],[1917,0],[1918,0],[1919,0],[1920,0],[1921,0],
  [2184,0],[2185,0],[2186,0],[2187,0],[2188,0],
  [2511,0],[2512,0],[2513,0],[2514,0],[2515,0],
  [2517,0],[2518,0],[2519,0],[2520,0],[2521,0],
  // Trait sentences that map onto one skill effect. Widths follow the public effect pages.
  [102,0],[466,1],[471,1],[499,1],[505,1],[521,0],[583,1],[626,2],[691,1],[699,0],
  [846,2],[870,1],[963,1],[977,2],[1005,1],[1145,1],[1148,2],[1254,0],[1925,1],[1938,1],[2181,0],[2183,1],
  // N 回合包装、先制/伤害光环、能力向量、多段，以及新技能里常见的直接效果。
  [9,2],[57,2],[60,2],[77,2],[85,0],[93,2],[101,1],[164,3],[191,1],
  [433,7],[440,2],[448,7],[447,1],[450,2],[456,1],[481,2],[532,2],[585,6],[597,2],[598,2],
  [679,1],[683,2],[693,2],[697,0],[707,3],[749,2],[776,1],[797,1],[807,0],[843,2],[860,1],[862,1],[863,1],[864,2],[865,1],[866,2],[881,0],
  [885,1],[925,1],[946,1],[962,1],[986,1],[1001,1],[1048,1],[1084,1],[1220,1],
]);

for (const [id, shape] of Object.entries(SHAPES)) EFFECT_ARGS.set(Number(id), shape.length);

const VALID_SHAPE_CODES = new Set([...'ctsnSpDfdibvqKwAP']);

/**
 * Dynamically register a skill SideEffect argument shape (used by spirit plugins).
 * @param {number} id
 * @param {string} shape
 */
export function registerEffectShape(id, shape) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) throw Error(`Invalid SideEffect id: ${id}`);
  if (typeof shape !== 'string') throw Error(`SideEffect ${numId} shape must be a string`);
  for (const ch of shape) {
    if (!VALID_SHAPE_CODES.has(ch)) throw Error(`SideEffect ${numId} has unknown shape code '${ch}'`);
  }
  SHAPES[numId] = shape;
  EFFECT_ARGS.set(numId, shape.length);
}

/**
 * Remove a dynamically registered SideEffect argument shape (for isolated tests / plugin unload).
 * @param {number} id
 */
export function unregisterEffectShape(id) {
  const numId = Number(id);
  delete SHAPES[numId];
  EFFECT_ARGS.delete(numId);
}

const POSITIVE_INT_EFFECTS = new Set([58,436,514,570,831,847,906,972,1204,1315,1342,1528,1844,2301]);

// paramType 0：六项能力等级（攻、防、特攻、特防、速度、命中），见 effectInfo.param。
function validateStageVector(vec) {
  if (vec.length !== 6 || vec.some(v => !Number.isInteger(v) || v < -6 || v > 6)) throw Error('能力等级向量无效');
}

function validateBatch(id, values) {
  const turnsFirst = [57, 60, 77, 164, 191, 433, 440, 448, 481, 532, 597, 679, 693, 707, 776, 797, 843, 863, 864];
  if (turnsFirst.includes(id) && (!Number.isInteger(values[0]) || values[0] <= 0)) throw Error('回合类效果参数无效');
  if ([57, 532, 597, 864].includes(id) && !(values[1] > 0)) throw Error('效果分母无效');
  if (id === 707 && (!(values[1] > 0) || !(values[2] > 0))) throw Error('效果分母无效');
  if (id === 77 && (!Number.isInteger(values[1]) || values[1] < 0)) throw Error('效果参数无效');
  if (id === 60 && (!Number.isInteger(values[1]) || values[1] < 0)) throw Error('固定伤害无效');
  if ([843, 481].includes(id) && !Number.isInteger(values[1])) throw Error('先制参数无效');
  if (id === 693 && !(values[1] >= 0)) throw Error('伤害比例无效');
  if (id === 440 && (!Number.isInteger(values[1]) || values[1] <= 0)) throw Error('PP 倍数无效');
  if (id === 164 && (values[1] < 0 || values[1] > 100 || !Number.isInteger(values[2]) || values[2] < 0)) throw Error('受击反制参数无效');
  if (id === 9 && (!Number.isInteger(values[0]) || values[0] < 0 || !Number.isInteger(values[1]) || values[1] <= 0)) throw Error('威力参数无效');
  if (id === 31 && (!Number.isInteger(values[0]) || !Number.isInteger(values[1]) || values[0] < 1 || values[1] < values[0])) throw Error('攻击次数无效');
  if ([683, 450].includes(id) && (!Number.isInteger(values[0]) || !Number.isInteger(values[1]) || values[1] < values[0] || values[0] < 0)) throw Error('区间无效');
  if (id === 456 && (!Number.isInteger(values[0]) || values[0] <= 0)) throw Error('效果参数无效');
  if (id === 447 && (!Number.isInteger(values[0]) || values[0] < 0)) throw Error('效果参数无效');
  if (id === 749 && (values[0] < 0 || values[0] > 100 || !Number.isInteger(values[1]))) throw Error('能力变化参数超出范围');
  if ([93, 598].includes(id) && (values[0] < 0 || values[0] > 100)) throw Error('概率无效');
  if (id === 93 && (!Number.isInteger(values[1]) || values[1] < 0)) throw Error('固定伤害无效');
  if (id === 598 && (!Number.isInteger(values[1]) || values[1] <= 0)) throw Error('效果参数无效');
  if ([1001, 946, 885, 962].includes(id) && !Number.isInteger(values[0])) throw Error('能力变化参数超出范围');
  if (id === 1220 && (!Number.isInteger(values[0]) || values[0] <= 0)) throw Error('回合类效果参数无效');
  if (id === 118 && (values[0] < 0 || values[1] < values[0])) throw Error('随机威力区间无效');
  if (id === 604 && (values[0] < 0 || values[1] < values[0] || values[2] < 0 || values[3] < 0)) throw Error('随机威力参数无效');
  if ([101, 1048, 925, 986].includes(id) && !(values[0] >= 0)) throw Error('伤害比例无效');
  if (id === 1084 && (!Number.isInteger(values[0]) || values[0] < 0)) throw Error('固定伤害无效');
  if ([860, 865].includes(id) && (!Number.isInteger(values[0]) || values[0] < 0)) throw Error('效果参数无效');
  if (id === 862 && (!Number.isInteger(values[0]) || values[0] < 0)) throw Error('威力参数无效');
  if (id === 866 && (!Number.isInteger(values[0]) || values[0] < 0 || !Number.isInteger(values[1]) || values[1] < 0)) throw Error('效果参数无效');
  if (id === 585) validateStageVector(values);
  if (id === 433 || id === 448) validateStageVector(values.slice(1));
}

/**
 * UI text for one move's SideEffects.
 * Effect 41 is always "[minRounds, maxRounds]" rounds of fire-damage halving,
 * including when the client effect row is missing (those five ids often are).
 */
export function describeMoveEffects(move, {effects = [], supplementalEffects = [], statNames = GAME_STAT_NAMES} = {}) {
  let pos = 0;
  let known = true;
  const parts = (move?.SideEffect || []).map((id) => {
    const info = effects.find((e) => e.id === id);
    const width = Number.isInteger(info?.argsNum) ? info.argsNum : EFFECT_ARGS.has(id) ? EFFECT_ARGS.get(id) : null;
    const values = Number.isInteger(width) ? (move.SideEffectArg || []).slice(pos, pos + width) : [];
    if (Number.isInteger(width)) pos += width;
    if (id === 41 && values.length >= 2) return `${values[0]}~${values[1]}回合，受到的火系攻击伤害减半`;
    if (!info) {
      known = false;
      const mw = supplementalEffects.find((e) => e.effectId === id);
      return mw ? `MW 原始说明：${mw.description}（参数未确认）` : `效果 ${id}（说明待补充）`;
    }
    if (!known) return `${info.info}（参数位置待确认）`;
    return info.info.replace(/\{(\d+)\}/g, (_, n) => (
      [4, 5].includes(id) && Number(n) === 0 ? (statNames[values[0]] ?? '?') : (values[n] ?? '?')
    ));
  });
  return parts.join('；') || '无附加效果';
}

export function parseEffects(move) {
  const args = move.SideEffectArg || []; let offset=0; const effects=[];
  for (const id of move.SideEffect || []) {
    if (!EFFECT_ARGS.has(id)) throw Error(`未支持效果 ${id}`);
    const count=EFFECT_ARGS.get(id), values=args.slice(offset,offset+count); offset+=count;
    if(values.length!==count || values.some(x=>!Number.isFinite(x))) throw Error('效果参数不完整');
    if(id===37 && (values[0]<=0 || values[1]<=0)) throw Error('威力条件参数无效');
    if(id===42 && (!Number.isInteger(values[1]) || values[1]<=0)) throw Error('效果参数无效');
    if(id===21 && (!Number.isInteger(values[0]) || !Number.isInteger(values[1]) || values[1]<values[0] || values[0]<=0 || !Number.isInteger(values[2]) || values[2]<=0)) throw Error('反弹参数无效');
    if(id===41 && (!Number.isInteger(values[0]) || !Number.isInteger(values[1]) || values[1]<values[0] || values[0]<=0)) throw Error('回合参数无效');
    if(id===174 && (!Number.isInteger(values[0]) || values[0]<=0 || !Number.isInteger(values[1]) || values[1]<0 || values[1]>5 || !Number.isInteger(values[3]) || values[3]<0 || values[3]>100 || !Number.isInteger(values[4]))) throw Error('效果 174 参数无效');
    if(id===88 && (values[0]<0 || values[0]>100 || values[1]<=0)) throw Error('概率或倍率无效');
    if(id===32 && (!Number.isInteger(values[0]) || values[0]<=0)) throw Error('回合类效果参数无效');
    if(id===52 && (!Number.isInteger(values[0]) || values[0]<=0)) throw Error('回合类效果参数无效');
    if(id===53 && (!Number.isInteger(values[0]) || values[0]<=0 || values[1]<=0)) throw Error('伤害倍率参数无效');
    if(id===54 && (!Number.isInteger(values[0]) || values[0]<=0 || values[1]<=0)) throw Error('伤害倍率参数无效');
    if(id===39 && (values[0]<0 || values[0]>100 || !Number.isInteger(values[1]) || values[1]<=0)) throw Error('PP 干扰参数无效');
    if([4,5].includes(id) && (!Number.isInteger(values[0]) || values[0]<0 || values[0]>5 || values[1]<0 || values[1]>100 || !Number.isInteger(values[2]))) throw Error('能力变化参数超出范围');
    if([6,43,856,1925,963,1005].includes(id) && values[0]<=0) throw Error('效果分母无效');
    if(id===977 && (values[0]<=0 || values[1]<=0)) throw Error('效果分母无效');
    if([466,870,1938,471,499,583].includes(id) && (!Number.isInteger(values[0]) || values[0]<=0)) throw Error('效果参数无效');
    if(id===1145 && !Number.isInteger(values[0])) throw Error('能力变化参数超出范围');
    if(id===2183 && !Number.isFinite(values[0])) throw Error('伤害比例无效');
    if([543,1703,1704,1705].includes(id) && (!Number.isFinite(values[0]) || values[0]<0 || values[0]>100)) throw Error('宝石概率无效');
    if([1706,1707,2215,2216].includes(id) && (!Number.isFinite(values[0]) || values[0]<0)) throw Error('宝石参数无效');
    if([2516,2522,2523].includes(id) && (!Number.isFinite(values[0]) || values[0]<0 || !Number.isFinite(values[1]) || values[1]<0)) throw Error('宝石参数无效');
    if([691,846].includes(id) && (values[0]<0 || values[0]>100)) throw Error('概率无效');
    if(id===846 && (!Number.isInteger(values[1]) || values[1]<=0)) throw Error('异常个数无效');
    if(id===626 && (!Number.isInteger(values[0]) || values[0]<=0 || values[0]>6 || !Number.isInteger(values[1]))) throw Error('能力变化参数超出范围');
    if(id===1148 && (!Number.isInteger(values[0]) || !Number.isInteger(values[1]) || values[1]<values[0] || values[0]<0)) throw Error('吸取区间无效');
    validateBatch(id, values);
    if(SHAPES[id]!=null) validateConditional(id, values);
    if(id===505 && (values[0]<0 || values[0]>1000)) throw Error('吸取比例无效');
    if([44,45,46,47,48,49,50,51,821].includes(id) && (!Number.isInteger(values[0]) || values[0]<=0)) throw Error('回合类效果参数无效');
    if([10,11,12,14,15,16,94,99,103,114,641].includes(id) && (values[0]<0 || values[0]>100)) throw Error('异常概率无效');
    if([20,22].includes(id) && (values[0]<0 || values[0]>100 || !Number.isInteger(values[1]) || values[1]<=0)) throw Error('疲惫参数无效');
    if(id===29 && values[0]<0) throw Error('固定伤害无效');
    if(POSITIVE_INT_EFFECTS.has(id)) {
      if(id===906) {
        if(!Number.isInteger(values[0]) || values[0]<=0 || values[1]<0 || values[2]<values[0]) throw Error('百分比伤害参数无效');
      } else if(id===1315) {
        if(values[0]<0 || values[0]>100) throw Error('致命一击概率无效');
      } else if(!Number.isInteger(values[0]) || values[0]<=0) throw Error('效果参数无效');
    }
    effects.push({id,args:values});
  }
  // Move 38541 (战·神破天闪) has a known trailing redundant client arg [2, 3, 3] for [760, 779, 1776, 2574, 1156] (expected 2 args).
  if (offset !== args.length && !(move.ID === 38541 && offset === 2 && args.length === 3)) {
    throw Error('效果参数数量不匹配');
  }
  return effects;
}
