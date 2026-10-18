// Parameter widths and validation shared by skills and soul rules.
export const EFFECT_ARGS = new Map([
  [1,0],[2,0],[3,0],[4,3],[5,3],[6,1],[29,1],[30,0],[33,0],[40,0],[43,1],
  [10,1],[11,1],[12,1],[14,1],[15,1],[16,1],[20,2],[22,2],
  [94,1],[99,1],[103,1],[114,1],[641,1],
  [44,1],[46,1],[47,1],[48,1],[49,1],[50,1],[180,0],[821,1],[856,1],
  // 护盾 / 护罩 / 真伤 / 百分比 / 免疫 / 致命一击
  [58,1],[436,1],[514,1],[570,1],[831,1],[847,1],[906,3],[972,1],
  [1204,1],[1315,1],[1342,1],[1528,1],[1568,0],[1844,1],[1989,0],[2301,1],
  // Trait sentences that map onto one skill effect. Widths follow the public effect pages.
  [102,0],[466,1],[471,1],[499,1],[505,1],[521,0],[583,1],[626,2],[691,1],[699,0],
  [846,2],[870,1],[963,1],[977,2],[1005,1],[1145,1],[1148,2],[1254,0],[1925,1],[1938,1],[2181,0],[2183,1],
]);

const POSITIVE_INT_EFFECTS = new Set([58,436,514,570,831,847,906,972,1204,1315,1342,1528,1844,2301]);

export function parseEffects(move) {
  const args = move.SideEffectArg || []; let offset=0; const effects=[];
  for (const id of move.SideEffect || []) {
    if (!EFFECT_ARGS.has(id)) throw Error(`未支持效果 ${id}`);
    const count=EFFECT_ARGS.get(id), values=args.slice(offset,offset+count); offset+=count;
    if(values.length!==count || values.some(x=>!Number.isFinite(x))) throw Error('效果参数不完整');
    if([4,5].includes(id) && (!Number.isInteger(values[0]) || values[0]<0 || values[0]>5 || values[1]<0 || values[1]>100 || !Number.isInteger(values[2]))) throw Error('能力变化参数超出范围');
    if([6,43,856,1925,963,1005].includes(id) && values[0]<=0) throw Error('效果分母无效');
    if(id===977 && (values[0]<=0 || values[1]<=0)) throw Error('效果分母无效');
    if([466,870,1938,471,499,583].includes(id) && (!Number.isInteger(values[0]) || values[0]<=0)) throw Error('效果参数无效');
    if(id===1145 && !Number.isInteger(values[0])) throw Error('能力变化参数超出范围');
    if(id===2183 && !Number.isFinite(values[0])) throw Error('伤害比例无效');
    if([691,846].includes(id) && (values[0]<0 || values[0]>100)) throw Error('概率无效');
    if(id===846 && (!Number.isInteger(values[1]) || values[1]<=0)) throw Error('异常个数无效');
    if(id===626 && (!Number.isInteger(values[0]) || values[0]<=0 || values[0]>6 || !Number.isInteger(values[1]))) throw Error('能力变化参数超出范围');
    if(id===1148 && (!Number.isInteger(values[0]) || !Number.isInteger(values[1]) || values[1]<values[0] || values[0]<0)) throw Error('吸取区间无效');
    if(id===505 && (values[0]<0 || values[0]>1000)) throw Error('吸取比例无效');
    if([44,46,47,48,49,50,821].includes(id) && (!Number.isInteger(values[0]) || values[0]<=0)) throw Error('回合类效果参数无效');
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
  if(offset!==args.length) throw Error('效果参数数量不匹配');
  return effects;
}
