// Experimental rules: all battle semantics require comparison with real game logs.
import {
  isControlled, hasPriorityBlock, blocksFifthSkill, tickStatusesOnOpponentActionStart,
  tickStatusesOnRoundEnd, maybeWakeFromSleep, maybeConvertFlammable, tickStatusDurations,
  modifyAccuracyForStatus, modifyOutgoingPowerForStatus,
  modifyIncomingAttackForStatus, blindCancelsAttack, shishenCancelsStatusMove,
} from './statuses.mjs';
import {STAT_KEYS, STAT_NAMES} from './effects/ops.mjs';
import {
  SKILL_EFFECTS, applySkillHook, skillEffectIgnoresShield, skillEffectIgnoresAttack, skillCritChance,
  beginRoundAuras, hasSkillAura, procSkillAuras, procOnUse, auraPriority, moveHasPriorityHook, movePriorityAdd,
  auraOutgoingMul, ppCost, hasOnHitAura, procOnHit, skillHitCount, attackDamageFloor, turnEffectLabel,
} from './effects/registry.mjs';
import {emit, beginTraitTurn, endTraitTurn, traitBlocks, traitMustCrit, cloneTraitState, validateTraits} from './traits/index.mjs';
import {traitsForIcons} from './traits/effect-map.mjs';

export const RULE_VERSION = 'base-lab-0.9';
export {STAT_NAMES};
export const MAX_MONSTER_ID = 5000;
export const EXPERIMENTAL_MONSTER_LIMIT = 3000;
// Round-class / lasting effects + status inflict + guard / damage SideEffects.
const ARGS = new Map([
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
  // N 回合包装、先制/伤害光环、嵌套、多段，以及新技能里常见的直接效果。
  [9,2],[31,2],[57,2],[60,2],[77,2],[85,0],[93,2],[101,1],[164,3],[191,1],
  [433,7],[440,2],[447,1],[450,2],[456,1],[481,2],[532,2],[585,6],[597,2],[598,2],
  [679,1],[683,2],[693,2],[697,0],[707,3],[749,2],[776,1],[797,1],[843,2],[881,0],
  [885,1],[925,1],[946,1],[962,1],[986,1],[1001,1],[1048,1],[1084,1],[1220,1],
]);
for (const [id, width] of ARGS) {
  const def = SKILL_EFFECTS.get(id);
  if (!def) throw Error(`效果 ${id} 未注册`);
  def.width = width;
}
const ROUND_CLASS_IDS = new Set([44,46,47,48,49,50,821]);
const ROUND_EFFECT_LABEL = {
  44: '特攻伤害减半',
  46: '抵挡攻击',
  47: '免疫能力下降',
  48: '免疫异常状态',
  49: '抵挡伤害',
  50: '物攻伤害减半',
  821: '回合类效果不可消除',
};
const POSITIVE_INT_EFFECTS = new Set([58,436,514,570,831,847,906,972,1204,1315,1342,1528,1844,2301]);

function validateNested(id, values) {
  const childId = id === 433 ? values[1] : values[0];
  const start = id === 433 ? 2 : 1;
  if (!Number.isInteger(childId) || !ARGS.has(childId)) throw Error(`未支持嵌套效果 ${childId}`);
  const width = ARGS.get(childId);
  if (start + width > values.length) throw Error('嵌套效果参数超出包装宽度');
  parseEffects({SideEffect: [childId], SideEffectArg: values.slice(start, start + width)});
}

function validateBatch(id, values) {
  const turnsFirst = [57, 60, 77, 164, 191, 433, 440, 481, 532, 597, 679, 693, 707, 776, 797, 843];
  if (turnsFirst.includes(id) && (!Number.isInteger(values[0]) || values[0] <= 0)) throw Error('回合类效果参数无效');
  if ([57, 532, 597].includes(id) && !(values[1] > 0)) throw Error('效果分母无效');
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
  if ([101, 1048, 925, 986].includes(id) && !(values[0] >= 0)) throw Error('伤害比例无效');
  if (id === 1084 && (!Number.isInteger(values[0]) || values[0] < 0)) throw Error('固定伤害无效');
  if (id === 585 || id === 433) validateNested(id, values);
}

export function parseEffects(move) {
  const args = move.SideEffectArg || []; let offset=0; const effects=[];
  for (const id of move.SideEffect || []) {
    if (!ARGS.has(id)) throw Error(`未支持效果 ${id}`);
    const count=ARGS.get(id), values=args.slice(offset,offset+count); offset+=count;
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
    validateBatch(id, values);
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
export function support(move, data) {
  try {
    if(![1,2,4].includes(move.Category)) throw Error(`未支持技能分类 ${move.Category}`);
    if(!data.types.find(t=>t.id===move.Type)) throw Error('技能属性未知');
    for(const key of ['FriendSideEffect','FriendSideEffectArg']) if(move[key]?.length) throw Error('队友效果尚未实现');
    const specialNames={AtkType:'技能目标选择',ordinary:'特殊技能模式'};
    for(const key of Object.keys(specialNames)) if(move[key]) throw Error(`${specialNames[key]}尚未实现`);
    if(move.AtkNum!=null && move.AtkNum!==0 && (!Number.isInteger(move.AtkNum) || move.AtkNum<1)) throw Error('特殊攻击次数无效');
    if(move.CritRate!=null && (!Number.isFinite(Number(move.CritRate)) || Number(move.CritRate)<0)) throw Error('致命一击参数无效');
    parseEffects(move); return {ok:true,reasons:[]};
  } catch(e) {return {ok:false,reasons:[e.message]};}
}
// Skip unsupported effects explicitly. Never guess parameter widths for unknown IDs.
export function experimentalPlan(move,data) {
  if(!move) throw Error('技能数据缺失');
  const warnings=[],effects=[];
  if(![1,2,4].includes(move.Category)) warnings.push('未知技能类别：不计算基础伤害');
  if(!data.types.find(t=>t.id===move.Type)) throw Error('技能属性未知');
  const fields={AtkType:'特殊目标选择：仅按效果文字中的自身/对手处理',ordinary:'特殊技能模式：只执行基础规则'};
  for(const [key,label] of Object.entries(fields)) if(move[key]) warnings.push(label);
  if(move.FriendSideEffect?.length||move.FriendSideEffectArg?.length) warnings.push('队友效果：未结算');
  const args=move.SideEffectArg||[];let offset=0,positionKnown=true;
  for(const id of move.SideEffect||[]) {
    const definition=data.effects.find(e=>e.id===id);
    const description=definition?.info||data.supplemental?.supplementalEffects.find(e=>e.effectId===id)?.description||'说明缺失';
    const count=ARGS.get(id)??definition?.argsNum;
    if(!positionKnown||!Number.isInteger(count)||count<0) {
      positionKnown=false;warnings.push(`效果 ${id} 未结算（参数位置未确认）：${description}`);continue;
    }
    const values=args.slice(offset,offset+count);offset+=count;
    if(!ARGS.has(id)) {const rendered=description.replace(/\{(\d+)\}/g,(_,n)=>values[n]??'?');warnings.push(`效果 ${id} 未结算：${rendered}`);continue;}
    try {effects.push(...parseEffects({...move,SideEffect:[id],SideEffectArg:values}));}
    catch(e) {warnings.push(`效果 ${id} 未结算（${e.message}）：${description}`);}
  }
  if(positionKnown&&offset!==args.length) {effects.length=0;warnings.push('效果参数总数不匹配：本技能全部附加效果未结算');}
  if(move.Power===0&&[1,2].includes(move.Category)&&warnings.length) warnings.push('零威力攻击的特殊伤害未实现时，本技能可能不造成伤害');
  return {effects,warnings};
}
export function canUseExperimental(monsterId,mode) {return mode==='experimental' && monsterId>=1 && monsterId<EXPERIMENTAL_MONSTER_LIMIT;}
export function learnedIds(monster) {
  const pools=skillPools(monster);return [...pools.regular,...pools.fifth];
}
export function skillPools(monster) {
  if(Array.isArray(monster.regularMoveIds) && Array.isArray(monster.fifthMoveIds)) return {regular:[...monster.regularMoveIds],fifth:[...monster.fifthMoveIds]};
  const collect=(sources)=>{const ids = new Set();
  const walk = x=>{if(Array.isArray(x)) x.forEach(walk); else if(x && typeof x==='object') {if(Number.isInteger(x.ID)) ids.add(x.ID); Object.values(x).filter(v=>v && typeof v==='object').forEach(walk);}};
  sources.forEach(walk);return [...ids];};
  const fifth=collect([monster.ExtraMoves,monster.SpExtraMoves]);
  const regular=collect([monster.LearnableMoves,monster.Move]).filter(id=>!fifth.includes(id));
  return {regular,fifth};
}
export function defaultStats(monster) {
  if(monster.stats) return {...monster.stats};
  // Level 100, IV 31, no EV/nature/equipment; this is a suggested editable panel.
  return {hp:2*monster.HP+141,atk:2*monster.Atk+36,def:2*monster.Def+36,
    spAtk:2*monster.SpAtk+36,spDef:2*monster.SpDef+36,spd:2*monster.Spd+36};
}

function describeRoundEffect(effect) {
  const label = ROUND_EFFECT_LABEL[effect.id] || `效果${effect.id}`;
  if (effect.turns != null) return `${label}（剩余 ${effect.turns} 回合）`;
  if (effect.hits != null) return `${label}（剩余 ${effect.hits} 次）`;
  if (effect.shield != null) return `${label}（剩余 ${effect.shield} 点）`;
  return label;
}

export function createRoundEffect(id, args) {
  if (!ROUND_CLASS_IDS.has(id)) throw Error(`效果 ${id} 不是已建模的回合类效果`);
  if (id === 46) return {id, kind: 'round', turns: null, hits: args[0], shield: null};
  if (id === 49) return {id, kind: 'round', turns: null, hits: null, shield: args[0]};
  // 821: client note says duration is increased by 1 when applied.
  const turns = id === 821 ? args[0] + 1 : args[0];
  return {id, kind: 'round', turns, hits: null, shield: null};
}

export function hasRoundProtect(fighter) {
  return fighter.effects.some(e => e.id === 821 && (e.turns == null || e.turns > 0));
}

export function clearRoundEffects(fighter, {force = false} = {}) {
  if (!force && hasRoundProtect(fighter)) return {cleared: 0, blocked: true, removed: []};
  const removed = fighter.effects.filter(e => e.kind === 'round');
  fighter.effects = fighter.effects.filter(e => e.kind !== 'round');
  return {cleared: removed.length, blocked: false, removed};
}

export function tickRoundEffects(fighters, log) {
  for (const fighter of fighters) {
    const next = [];
    for (const effect of fighter.effects) {
      if (effect.kind === 'turn') {
        if (effect.delay || effect.turns == null) { next.push(effect); continue; }
        const turns = effect.turns - 1;
        if (turns <= 0) log(`${fighter.name} 的${turnEffectLabel(effect.id)}结束`);
        else next.push({...effect, turns});
        continue;
      }
      if (effect.kind !== 'round' || effect.turns == null) { next.push(effect); continue; }
      const turns = effect.turns - 1;
      if (turns <= 0) log(`${fighter.name} 的${ROUND_EFFECT_LABEL[effect.id] || `效果${effect.id}`}结束`);
      else next.push({...effect, turns});
    }
    fighter.effects = next;
  }
}

function ensureGuardFields(fighter) {
  if (fighter.shield == null) fighter.shield = 0;
  if (fighter.barrier == null) fighter.barrier = 0;
  if (fighter.attackImmuneHits == null) fighter.attackImmuneHits = 0;
  if (fighter.attackImmuneTurns == null) fighter.attackImmuneTurns = 0;
  if (fighter.attackDamageImmuneHits == null) fighter.attackDamageImmuneHits = 0;
  if (fighter.attackDamageImmuneTurns == null) fighter.attackDamageImmuneTurns = 0;
  if (fighter.mustCritHits == null) fighter.mustCritHits = 0;
  if (fighter.mustCritTurns == null) fighter.mustCritTurns = 0;
}

export function addShield(fighter, amount, log) {
  ensureGuardFields(fighter);
  const gained = Math.max(0, Math.floor(amount));
  fighter.shield += gained;
  log(`${fighter.name} 获得 ${gained} 点护盾（当前 ${fighter.shield}）`);
  return gained;
}

export function addBarrier(fighter, amount, log) {
  ensureGuardFields(fighter);
  const gained = Math.max(0, Math.floor(amount));
  fighter.barrier += gained;
  log(`${fighter.name} 获得 ${gained} 点护罩（当前 ${fighter.barrier}）`);
  return gained;
}

export function clearShieldBarrier(fighter, log, label = '护盾与护罩') {
  ensureGuardFields(fighter);
  const had = fighter.shield > 0 || fighter.barrier > 0;
  const cleared = {shield: fighter.shield, barrier: fighter.barrier};
  fighter.shield = 0;
  fighter.barrier = 0;
  if (had) log(`${fighter.name} 的${label}被消除（护盾 ${cleared.shield} / 护罩 ${cleared.barrier}）`);
  else log(`${fighter.name} 没有可消除的护盾或护罩`);
  return cleared;
}

export function grantAttackImmune(fighter, {hits = 0, turns = 0} = {}, log) {
  ensureGuardFields(fighter);
  if (hits > 0) {
    fighter.attackImmuneHits += hits;
    log(`${fighter.name} 获得免疫攻击（剩余 ${fighter.attackImmuneHits} 次）`);
  }
  if (turns > 0) {
    fighter.attackImmuneTurns = Math.max(fighter.attackImmuneTurns, turns);
    log(`${fighter.name} 获得免疫攻击（剩余 ${fighter.attackImmuneTurns} 回合）`);
  }
}

export function grantAttackDamageImmune(fighter, {hits = 0, turns = 0} = {}, log) {
  ensureGuardFields(fighter);
  if (hits > 0) {
    fighter.attackDamageImmuneHits += hits;
    log(`${fighter.name} 获得免疫攻击伤害（剩余 ${fighter.attackDamageImmuneHits} 次）`);
  }
  if (turns > 0) {
    fighter.attackDamageImmuneTurns = Math.max(fighter.attackDamageImmuneTurns, turns);
    log(`${fighter.name} 获得免疫攻击伤害（剩余 ${fighter.attackDamageImmuneTurns} 回合）`);
  }
}

export function grantMustCrit(fighter, {hits = 0, turns = 0} = {}, log) {
  ensureGuardFields(fighter);
  if (hits > 0) {
    fighter.mustCritHits += hits;
    log(`${fighter.name} 下 ${fighter.mustCritHits} 次攻击必定致命一击`);
  }
  if (turns > 0) {
    fighter.mustCritTurns = Math.max(fighter.mustCritTurns, turns);
    log(`${fighter.name} 下 ${fighter.mustCritTurns} 回合攻击必定致命一击`);
  }
}

function consumeAttackImmune(target, log) {
  ensureGuardFields(target);
  if (target.attackImmuneHits > 0) {
    target.attackImmuneHits -= 1;
    log(`${target.name} 免疫了一次攻击（剩余 ${target.attackImmuneHits} 次）`);
    return true;
  }
  if (target.attackImmuneTurns > 0) {
    log(`${target.name} 免疫攻击生效`);
    return true;
  }
  return false;
}

function consumeAttackDamageImmune(target, log) {
  ensureGuardFields(target);
  if (target.attackDamageImmuneHits > 0) {
    target.attackDamageImmuneHits -= 1;
    log(`${target.name} 免疫了本次攻击伤害（剩余 ${target.attackDamageImmuneHits} 次）`);
    return true;
  }
  if (target.attackDamageImmuneTurns > 0) {
    log(`${target.name} 免疫攻击伤害生效`);
    return true;
  }
  return false;
}

function absorbResource(target, field, amount, label, log) {
  ensureGuardFields(target);
  if (target[field] <= 0 || amount <= 0) return amount;
  const absorbed = Math.min(target[field], amount);
  target[field] -= absorbed;
  log(`${target.name} 的${label}吸收 ${absorbed} 点（剩余 ${target[field]}）`);
  return amount - absorbed;
}

export function tickGuardTimers(fighters, log) {
  for (const fighter of fighters) {
    ensureGuardFields(fighter);
    const timers = [
      ['attackImmuneTurns', '免疫攻击'],
      ['attackDamageImmuneTurns', '免疫攻击伤害'],
      ['mustCritTurns', '必定致命一击'],
    ];
    for (const [key, label] of timers) {
      if (fighter[key] <= 0) continue;
      fighter[key] -= 1;
      if (fighter[key] <= 0) log(`${fighter.name} 的${label}结束`);
    }
  }
}

/**
 * 致命一击率：攻击技能基础 1/16；CritRate>0 时按 CritRate/16（字段即致命值）。
 * 效果 1315 取 max(基础, 百分比)；58/1204 的必定暴击另走 mustCrit。抗性未建模。
 */
export function critChance(move, effects = []) {
  if (![1, 2].includes(move.Category)) return 0;
  const fromEffect = skillCritChance(effects);
  const baseUnits = Number(move.CritRate);
  const units = Number.isFinite(baseUnits) && baseUnits > 0 ? baseUnits : 1;
  const base = units / 16;
  if (fromEffect == null) return base;
  return Math.max(base, fromEffect);
}

export function takeMustCrit(fighter) {
  ensureGuardFields(fighter);
  if (fighter.mustCritHits > 0) {
    fighter.mustCritHits -= 1;
    return true;
  }
  return fighter.mustCritTurns > 0;
}

export function applyCritDefenseBreak(target, moveCategory, log) {
  if (moveCategory === 1 && target.stages.def > 0) {
    target.stages.def = 0;
    log(`${target.name} 因致命一击，防御强化被清除`);
  } else if (moveCategory === 2 && target.stages.spDef > 0) {
    target.stages.spDef = 0;
    log(`${target.name} 因致命一击，特防强化被清除`);
  }
}

// 红伤管线：免疫攻击 → 次数抵挡(46) → 免疫攻击伤害 → 物/特减半 → 点数抵挡(49) → 护盾。
// options.ignoreShield：效果 1568 无视护盾（仍受 49 与免疫影响，实验假设）。
export function applyIncomingAttack(target, amount, moveCategory, log, options = {}) {
  ensureGuardFields(target);
  let dealt = Math.max(0, Math.floor(amount));
  if (dealt > 0 && !options.ignoreAttackImmune && consumeAttackImmune(target, log)) return 0;
  const hitGuard = target.effects.find(e => e.id === 46 && e.hits > 0);
  if (hitGuard && dealt > 0) {
    hitGuard.hits -= 1;
    log(`${target.name} 抵挡了一次攻击（剩余 ${hitGuard.hits} 次）`);
    if (hitGuard.hits <= 0) target.effects = target.effects.filter(e => e !== hitGuard);
    return 0;
  }
  if (dealt > 0 && consumeAttackDamageImmune(target, log)) return 0;
  if (moveCategory === 2 && target.effects.some(e => e.id === 44 && e.turns > 0)) {
    dealt = Math.floor(dealt / 2);
    log(`${target.name} 的特攻减半生效`);
  }
  if (moveCategory === 1 && target.effects.some(e => e.id === 50 && e.turns > 0)) {
    dealt = Math.floor(dealt / 2);
    log(`${target.name} 的物攻减半生效`);
  }
  const pointGuard = target.effects.find(e => e.id === 49 && e.shield > 0);
  if (pointGuard && dealt > 0) {
    const absorbed = Math.min(pointGuard.shield, dealt);
    pointGuard.shield -= absorbed;
    dealt -= absorbed;
    log(`${target.name} 的伤害护盾吸收 ${absorbed} 点（剩余 ${pointGuard.shield}）`);
    if (pointGuard.shield <= 0) target.effects = target.effects.filter(e => e !== pointGuard);
  }
  if (!options.ignoreShield) dealt = absorbResource(target, 'shield', dealt, '护盾', log);
  return dealt;
}

/** 粉伤（固定 / 百分比）：只吃护罩，不吃护盾与攻击免疫。 */
export function applyPinkDamage(target, amount, log) {
  ensureGuardFields(target);
  return absorbResource(target, 'barrier', Math.max(0, Math.floor(amount)), '护罩', log);
}

/** 真实伤害：无视护盾、护罩与攻击类免疫。 */
export function applyTrueDamage(_target, amount) {
  return Math.max(0, Math.floor(amount));
}

export function canApplyStageChange(fighter, delta) {
  if (delta >= 0) return true;
  return !fighter.effects.some(e => e.id === 47 && e.turns > 0);
}

function fighter(config,data,mode) {
  if(!Number.isInteger(config.monsterId)||config.monsterId<1||config.monsterId>MAX_MONSTER_ID) throw Error('仅支持序号 1–5000 的精灵（含圣灵谱尼）');
  const monster=data.monsters.find(m=>m.ID===config.monsterId);
  if(!monster) throw Error('精灵不存在');
  const experimental=canUseExperimental(monster.ID,mode);
  if(!data.types.find(t=>t.id===monster.Type)) throw Error('精灵属性未知');
  const stats=config.stats || defaultStats(monster);
  for(const key of ['hp','atk','def','spAtk','spDef','spd']) if(!Number.isInteger(stats[key]) || stats[key]<1 || stats[key]>100000) throw Error(`面板 ${key} 需为 1–100000 的整数`);
  const level=config.level ?? 100;
  if(!Number.isInteger(level)||level<1||level>100) throw Error('等级需为 1–100');
  if(!Array.isArray(config.moveIds)||![4,5].includes(config.moveIds.length)||new Set(config.moveIds).size!==config.moveIds.length) throw Error('每方需携带四个不同普通技能，可另加一个第五技能');
  const pools=skillPools(monster);
  if(config.moveIds.filter(id=>pools.regular.includes(id)).length!==4 || config.moveIds.filter(id=>pools.fifth.includes(id)).length!==config.moveIds.length-4) throw Error('需选四个普通技能；第五槽只能携带该精灵的第五技能');
  const learned=new Set(learnedIds(monster));
  const moves=config.moveIds.map(id=>{
    if(!learned.has(id)) throw Error(`${monster.DefName} 未列出技能 ${id}`);
    const move=data.moves.find(m=>m.ID===id);
    if(!move) throw Error(`技能 ${id} 不存在`);
    const check=support(move,data); if(!experimental&&!check.ok) throw Error(`${move.Name}：${check.reasons.join('；')}`);
    if(!Number.isInteger(move.MaxPP)||move.MaxPP<=0) throw Error('技能 PP 无效');
    return {id,pp:move.MaxPP,fifth:pools.fifth.includes(id)};
  });
  const fighterState={
    monsterId:monster.ID,name:monster.DefName,type:monster.Type,experimental,level,stats:{...stats},
    hp:stats.hp,maxHp:stats.hp,stages:Object.fromEntries(STAT_KEYS.map(k=>[k,0])),moves,effects:[],statuses:[],
    shield:0,barrier:0,
    attackImmuneHits:0,attackImmuneTurns:0,attackDamageImmuneHits:0,attackDamageImmuneTurns:0,
    mustCritHits:0,mustCritTurns:0,
  };
  let traits=null;
  if(Array.isArray(config.traits)&&config.traits.length) traits=config.traits;
  else if(config.effectIconIds?.length){
    if(!data.traitEffectMap) throw Error('特性映射缺失');
    const nodes=traitsForIcons(data.traitEffectMap,config.effectIconIds);
    if(nodes.length) traits=nodes;
  }
  if(traits){validateTraits(traits);fighterState.traits=traits;}
  if(config.gender!=null){
    if(!['male','female'].includes(config.gender)) throw Error('性别无效');
    fighterState.gender=config.gender;
  }
  if(config.isAdv!=null){
    if(config.isAdv!==0&&config.isAdv!==1) throw Error('isAdv 无效');
    fighterState.isAdv=config.isAdv;
  }
  return fighterState;
}
export function createBattle(config,data) {
  if(!Array.isArray(config.fighters)||config.fighters.length!==2) throw Error('需要双方配置');
  if(!Number.isInteger(config.seed)||config.seed<0||config.seed>0xffffffff) throw Error('种子需为 0–4294967295 的整数');
  const mode=config.mode??'strict';if(!['strict','experimental'].includes(mode)) throw Error('模拟模式无效');
  const fighters=config.fighters.map(c=>fighter(c,data,mode));
  const limitations=fighters.flatMap((f,side)=>f.moves.flatMap(slot=>{const move=data.moves.find(m=>m.ID===slot.id),plan=f.experimental?experimentalPlan(move,data):{warnings:[]};return plan.warnings.length?[{side,name:move.Name,moveId:move.ID,warnings:plan.warnings,rawEffects:{ids:move.SideEffect,args:move.SideEffectArg},unimplementedFields:{AtkNum:move.AtkNum,AtkType:move.AtkType,CritRate:move.CritRate,ordinary:move.ordinary,FriendSideEffect:move.FriendSideEffect,FriendSideEffectArg:move.FriendSideEffectArg}}]:[];}));
  const battle={rules:RULE_VERSION,mode,limitations,round:0,rng:config.seed>>>0,result:null,fighters,events:[]};
  if(config.boss!=null){
    if(![0,1,2].includes(config.boss)) throw Error('affectedBoss 无效');
    battle.boss=config.boss;
  }
  if(fighters.some(f=>f.traits?.length)) runEntry(battle);
  return battle;
}
function runEntry(state) {
  const events=[];
  const log=(text,detail={})=>events.push({round:0,text,...detail});
  const seen=new Set();
  const note=(f)=>{
    if(f.hp>0||seen.has(f)) return;
    seen.add(f);
    if(!f.traits?.length) return;
    emit('onKo', effectContext(state, log, hurt, f, state.fighters.find(other=>other!==f), {}), f.traits);
  };
  const damage=(f,n)=>{const actual=hurt(f,n); if(actual>0&&f.hp<=0) note(f); return actual;};
  for(let i=0;i<2;i++) if(state.fighters[i].traits?.length) emit('onEntry', effectContext(state, log, damage, state.fighters[i], state.fighters[1-i], {}), state.fighters[i].traits);
  state.events.push(...events);
}
function random(state) {state.rng=(state.rng+0x6D2B79F5)>>>0; let t=state.rng; t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;}
const scale=n=>n>=0?(2+n)/2:2/(2-n);
const stat=(f,k)=>f.stats[k]*scale(f.stages[k]);
// Unity TypeXMLInfo.getRelationsPow / getDivisor, same branches as MW TypeRelationTool.
// Both 2 → 4; any 0 → (x+y)/4; otherwise (x+y)/2.
// 赛尔号手游 wiki averages the attacker components first for dual-vs-dual. Do not swap:
// that turns 圣灵·超能 vs 电·火 from 1.5 into 2.5.
export function combineRelation(x,y) {
  if(x===2&&y===2) return 4;
  if(x===0||y===0) return (x+y)/4;
  return (x+y)/2;
}
export function effectiveness(attackType,defendType,data) {
  const a=data.types.find(t=>t.id===attackType),b=data.types.find(t=>t.id===defendType);
  if(!a||!b||![1,2].includes(a.en.length)||![1,2].includes(b.en.length)) throw Error('属性数据缺失或无效');
  const relation=(x,y)=>{const factor=data.relations.find(r=>r.type===x)?.Opponent.find(o=>o.type===y)?.multiple;
    if(!Number.isFinite(factor)) throw Error('克制关系缺失');return factor;};
  if(a.en.length===1&&b.en.length===1) return relation(a.en[0],b.en[0]);
  if(a.en.length===1) return combineRelation(relation(a.en[0],b.en[0]),relation(a.en[0],b.en[1]));
  const against=y=>combineRelation(relation(a.en[0],y),relation(a.en[1],y));
  return b.en.length===1?against(b.en[0]):(against(b.en[0])+against(b.en[1]))/2;
}
// 1.5 when the move is the pet's own type, or a dual pet uses either component single type.
// A single-type pet does not get STAB from a dual move that merely contains its type.
export function stabMultiplier(attackerType,moveType,data) {
  const pet=data.types.find(t=>t.id===attackerType),move=data.types.find(t=>t.id===moveType);
  if(!pet||!move||![1,2].includes(pet.en.length)||![1,2].includes(move.en.length)) throw Error('属性数据缺失或无效');
  if(attackerType===moveType) return 1.5;
  if(pet.en.length===2&&move.en.length===1&&pet.en.includes(move.en[0])) return 1.5;
  return 1;
}
// Hand-written copy of the battle graph. structuredClone of this state was most of stepBattle.
// Effects and statuses are flat records; events get a new array because the engine only appends.
export function cloneBattleState(state) {
  const src=state.fighters,fighters=new Array(src.length);
  for(let i=0;i<src.length;i++){
    const f=src[i],stats=f.stats,stages=f.stages,srcMoves=f.moves,srcEffects=f.effects||[],srcStatuses=f.statuses||[];
    const moves=new Array(srcMoves.length),effects=new Array(srcEffects.length),statuses=new Array(srcStatuses.length);
    for(let m=0;m<srcMoves.length;m++){const mv=srcMoves[m];moves[m]={id:mv.id,pp:mv.pp,fifth:mv.fifth};}
    for(let e=0;e<srcEffects.length;e++){
      const fx=srcEffects[e];
      const copy={id:fx.id,kind:fx.kind,turns:fx.turns,hits:fx.hits,shield:fx.shield};
      if(fx.spec) copy.spec=copyEffectSpec(fx.spec);
      if(fx.delay) copy.delay=fx.delay;
      if(fx.gate) copy.gate=fx.gate;
      if(fx.born!=null) copy.born=fx.born;
      if(fx.reflectStatus) copy.reflectStatus=true;
      effects[e]=copy;
    }
    for(let s=0;s<srcStatuses.length;s++){const st=srcStatuses[s];statuses[s]={id:st.id,turns:st.turns};}
    fighters[i]={
      monsterId:f.monsterId,name:f.name,type:f.type,experimental:f.experimental,level:f.level,
      stats:{hp:stats.hp,atk:stats.atk,def:stats.def,spAtk:stats.spAtk,spDef:stats.spDef,spd:stats.spd},
      hp:f.hp,maxHp:f.maxHp,
      stages:{atk:stages.atk,def:stages.def,spAtk:stages.spAtk,spDef:stages.spDef,accuracy:stages.accuracy,spd:stages.spd},
      moves,effects,statuses,
      shield:f.shield,barrier:f.barrier,
      attackImmuneHits:f.attackImmuneHits,attackImmuneTurns:f.attackImmuneTurns,
      attackDamageImmuneHits:f.attackDamageImmuneHits,attackDamageImmuneTurns:f.attackDamageImmuneTurns,
      mustCritHits:f.mustCritHits,mustCritTurns:f.mustCritTurns,
    };
    if(f.traits) fighters[i].traits=f.traits;
    if(f.traitState) fighters[i].traitState=cloneTraitState(f.traitState);
    if(f.gender!=null) fighters[i].gender=f.gender;
    if(f.isAdv!=null) fighters[i].isAdv=f.isAdv;
    if(f.nextPriority) fighters[i].nextPriority=f.nextPriority;
    if(f.moveStreak) fighters[i].moveStreak={id:f.moveStreak.id,n:f.moveStreak.n};
  }
  const copy={rules:state.rules,mode:state.mode,limitations:state.limitations,round:state.round,rng:state.rng,result:state.result,fighters,events:state.events.slice()};
  if(state.boss!=null) copy.boss=state.boss;
  return copy;
}
function copyEffectSpec(spec) {
  const copy={};
  for(const key of ['op','a','b','c','attacksOnly','childId','childArgs']){
    if(spec[key]==null) continue;
    copy[key]=key==='childArgs'?spec.childArgs.slice():spec[key];
  }
  return copy;
}
function hurt(f,n){const actual=Math.min(f.hp,Math.max(0,Math.floor(n)));f.hp-=actual;return actual;}
function restore(f,n){const actual=Math.min(f.maxHp-f.hp,Math.max(0,Math.floor(n)));f.hp+=actual;return actual;}
function effectContext(state, log, damage, self, target, extra) {
  return {
    state, self, foe:target, target,
    boss:state.boss??0, round:state.round,
    side:extra.side??state.fighters.indexOf(self),
    turnIndex:extra.turnIndex??0,
    move:extra.move??null, dealt:extra.dealt??0, hit:extra.hit??false, crit:extra.crit??false,
    targetHpBefore:extra.targetHpBefore,
    movedFirst:extra.movedFirst??false, power:extra.power??0,
    outgoingMul:1, incomingMul:1, priorityAdd:0, mustCritChance:null, extraCritRate:null, healTotal:0,
    lastTriggered:null, approx:false,
    random:()=>random(state), heal:restore, damage, log,
    addShield:(f,n)=>addShield(f,n,log), addBarrier:(f,n)=>addBarrier(f,n,log),
    clearShieldBarrier:f=>clearShieldBarrier(f,log),
    grantAttackImmune:(f,spec)=>grantAttackImmune(f,spec,log),
    grantAttackDamageImmune:(f,spec)=>grantAttackDamageImmune(f,spec,log),
    grantMustCrit:(f,spec)=>grantMustCrit(f,spec,log),
    createRound:createRoundEffect, clearRound:f=>clearRoundEffects(f), describeRound:describeRoundEffect,
    canStage:canApplyStageChange,
    applyPink:(f,n)=>applyPinkDamage(f,n,log), applyTrue:(f,n)=>applyTrueDamage(f,n),
    blocksStatus:(victim,id)=>traitBlocks(victim, victim===self?target:self, state, 'status', id),
    blocksStatDown:victim=>traitBlocks(victim, victim===self?target:self, state, 'statDown'),
  };
}
// `clone` defaults to the fast copy. Pass structuredClone to reproduce the previous stepBattle byte-for-byte.
export function stepBattle(previous,actions,data,clone=cloneBattleState) {
  if(previous.fighters.some(f=>f.monsterId>MAX_MONSTER_ID)) throw Error('对局包含序号大于 5000 的精灵，请重新配置');
  if(previous.result) throw Error('对局已经结束');
  if(previous.fighters.length!==2) throw Error('需要双方配置');
  const state=clone(previous),fs=state.fighters;
  for (const f of fs) {
    if (!Array.isArray(f.effects)) f.effects = [];
    if (!Array.isArray(f.statuses)) f.statuses = [];
    ensureGuardFields(f);
  }
  if(!Array.isArray(actions)||actions.length!==2) throw Error('需要同时提交双方行动');
  const selected=actions.map((id,i)=>{
    if(id && typeof id==='object') {
      if(id.type!=='item'||!['hp','pp'].includes(id.item)||Object.keys(id).some(k=>!['type','item'].includes(k))) throw Error('药品行动无效，吃药回合不能同时选择技能');
      return {item:id.item};
    }
    if(id===null) {if(fs[i].moves.some(m=>m.pp>0)) throw Error('有可用技能时不能等待');return null;}
    const slot=fs[i].moves.find(m=>m.id===id); if(!slot||slot.pp<=0) throw Error('技能未携带或 PP 不足');
    const move=data.moves.find(m=>m.ID===id);if(!fs[i].experimental&&!support(move,data).ok) throw Error('技能规则尚未支持');return move;
  });
  state.round++; const events=[];const log=(text,detail={})=>events.push({round:state.round,text,...detail});
  const fainted=new Set();
  function noteKo(f){
    if(f.hp>0||fainted.has(f)||!f.traits?.length) return;
    fainted.add(f);
    emit('onKo', effectContext(state, log, damage, f, fs[1-fs.indexOf(f)], {}), f.traits);
  }
  function damage(f,n){const actual=hurt(f,n); if(actual>0&&f.hp<=0) noteKo(f); return actual;}
  function heal(f,n){return restore(f,n);}
  beginTraitTurn(fs);
  for(const f of fs) if(f.traits?.length) emit('turnStart', effectContext(state, log, damage, f, fs[1-fs.indexOf(f)], {}), f.traits);
  beginRoundAuras(fs, state.round, fighter => effectContext(state, log, damage, fighter, fs[1 - fs.indexOf(fighter)], {}));
  // Items occupy the whole action and resolve before skills; two items resolve in side order.
  let order=[0,1];
  const priority=selected.map((m,i)=>{
    if (m?.item) return Infinity;
    if (m && hasPriorityBlock(fs[i])) return -999;
    let value=m?.Priority ?? -999;
    if(m && fs[i].nextPriority){value+=fs[i].nextPriority; delete fs[i].nextPriority;}
    if(m && !m.item){
      const bonus=auraPriority(fs[i], m);
      if(bonus) value+=bonus;
      if(moveHasPriorityHook(m)){
        const ctx=effectContext(state, log, damage, fs[i], fs[1-i], {move:m, side:i});
        const fromMove=movePriorityAdd(m, ctx);
        if(fromMove) value+=fromMove;
      }
    }
    if(m && fs[i].traits?.length){
      const ctx=effectContext(state, log, damage, fs[i], fs[1-i], {move:m, side:i});
      emit('priority', ctx, fs[i].traits);
      value+=ctx.priorityAdd;
    }
    return value;
  });
  if(selected.every(m=>m?.item)) { /* no random tie break needed for independent recovery */ }
  else
  if(priority[0]<priority[1] || (priority[0]===priority[1] && (stat(fs[0],'spd')<stat(fs[1],'spd') || (stat(fs[0],'spd')===stat(fs[1],'spd') && random(state)<0.5)))) order=[1,0];
  for(let turn=0;turn<2;turn++) {
    const i=order[turn],self=fs[i],target=fs[1-i],move=selected[i];
    if(self.hp<=0||target.hp<=0) break;
    // 「对手行动开始时」：当前行动者是对方的对手，先结算对方身上的毒/烧等。
    tickStatusesOnOpponentActionStart(target, self, {damage, heal, random:()=>random(state), log});
    if(self.hp<=0||target.hp<=0) break;
    if(!move) {log(`${self.name} 的技能 PP 已耗尽，本回合等待`);continue;}
    if(move.item==='hp') {log(`${self.name} 使用体力药，恢复 ${heal(self,250)} HP（本回合不出招）`,{side:i,item:'hp'});continue;}
    if(move.item==='pp') {
      const restored=self.moves.map(slot=>{const max=data.moves.find(m=>m.ID===slot.id).MaxPP,amount=Math.min(20,max-slot.pp);slot.pp+=amount;return {moveId:slot.id,amount};});
      log(`${self.name} 使用 PP 药，全部携带技能各恢复最多 20 PP（本回合不出招）`,{side:i,item:'pp',restored});continue;
    }
    if (isControlled(self)) {
      log(`${self.name} 处于控制类异常，本回合无法出招`,{side:i});
      continue;
    }
    const slot = self.moves.find(s=>s.id===move.ID);
    if (slot?.fifth && blocksFifthSkill(self)) {
      log(`${self.name} 处于沉默，第五技能无法使用`);
      continue;
    }
    const cost = ppCost(target);
    if (cost === 1) slot.pp--;
    else slot.pp = Math.max(0, slot.pp - cost);
    log(`${self.name} 使用「${move.Name}」`,{side:i,moveId:move.ID});
    const plan=self.experimental?experimentalPlan(move,data):{effects:parseEffects(move),warnings:[]};
    const effects=plan.effects;
    for(const warning of plan.warnings) log(`实验限制：${warning}`,{side:i,moveId:move.ID,kind:'limitation'});
    if (effects.some(effect => SKILL_EFFECTS.get(effect.id)?.hooks.includes('onUse')))
      procOnUse(effects, effectContext(state, log, damage, self, target, {turnIndex:turn, move, side:i}));
    if (hasSkillAura(self))
      procSkillAuras(self, effectContext(state, log, damage, self, target, {turnIndex:turn, move, side:i, movedFirst:order[0]===i}));
    if (self.hp<=0 || target.hp<=0) continue;
    if (shishenCancelsStatusMove(self, move, () => random(state), log)) continue;
    const hitChance = modifyAccuracyForStatus(self, move, Math.min(100, move.Accuracy * scale(self.stages.accuracy)));
    if(!move.MustHit && random(state)*100>=hitChance) {log('未命中');continue;}
    if (blindCancelsAttack(self, move, () => random(state), log)) continue;
    const strike=effectContext(state, log, damage, self, target, {turnIndex:turn, move, side:i, power:modifyOutgoingPowerForStatus(self, move, move.Power), movedFirst:order[0]===i});
    applySkillHook('power', effects, strike);
    applySkillHook('outgoing', effects, strike);
    const auraMul = auraOutgoingMul(self, move);
    if (auraMul !== 1) strike.outgoingMul *= auraMul;
    if(self.traits?.length) emit('modifyOutgoing', strike, self.traits);
    const power=strike.power;
    const outgoingMul=strike.outgoingMul;
    let dealt=0;
    let critHit=false;
    let attackResolved=false;
    const ignoreShield = skillEffectIgnoresShield(effects);
    const ignoreAttackImmune = skillEffectIgnoresAttack(effects);
    const hpBeforeHit = target.hp;
    const striking = [1,2].includes(move.Category) && power>0;
    const hitCount = striking ? skillHitCount(move, effects, ()=>random(state)) : 1;
    if(striking && hitCount===1) {
      const factor=effectiveness(move.Type,target.type,data);
      const same=stabMultiplier(self.type,move.Type,data);
      const atk=stat(self,move.Category===1?'atk':'spAtk'),def=stat(target,move.Category===1?'def':'spDef');
      const roll=(217+Math.floor(random(state)*39))/255;
      let raw=((self.level*0.4+2)*power*atk/def/50+2)*factor*same*roll;
      if(outgoingMul!==1) raw*=outgoingMul;
      let incoming = factor===0 ? 0 : Math.max(1, Math.floor(raw));
      incoming = Math.floor(modifyIncomingAttackForStatus(target, incoming, move.Category));
      if(target.traits?.length){
        const incomingCtx=effectContext(state, log, damage, target, self, {turnIndex:turn, move, side:1-i, movedFirst:order[0]===1-i});
        emit('modifyIncoming', incomingCtx, target.traits);
        if(incomingCtx.incomingMul!==1) incoming=Math.max(0, Math.floor(incoming*incomingCtx.incomingMul));
      }
      critHit = takeMustCrit(self);
      if (!critHit) {
        let chance = critChance(move, effects);
        if (strike.extraCritRate != null) chance = Math.max(chance, strike.extraCritRate);
        if (chance > 0) critHit = random(state) < chance;
      }
      if (!critHit && self.traits?.length) {
        const forced = traitMustCrit(self, target, state);
        const noted = strike.mustCritChance;
        const traitCrit = forced == null ? noted : noted == null ? forced : Math.max(forced, noted);
        if (traitCrit >= 100) critHit = true;
        else if (traitCrit > 0 && random(state) * 100 < traitCrit) critHit = true;
      }
      if (critHit && incoming > 0) {
        incoming = Math.floor(incoming * 2);
        log(`${self.name} 打出致命一击`);
      }
      const floorN = attackDamageFloor(effects);
      if (floorN > 0 && incoming > 0) incoming = Math.max(incoming, floorN);
      dealt = damage(target, applyIncomingAttack(target, incoming, move.Category, log, {ignoreShield, ignoreAttackImmune}));
      attackResolved = true;
      log(`${target.name} 受到 ${dealt} 点伤害（克制 ×${factor}${critHit?' · 致命一击':''}）`,{damage:dealt,factor,roll,crit:critHit});
      if (critHit) applyCritDefenseBreak(target, move.Category, log);
    } else if (striking) {
      const factor=effectiveness(move.Type,target.type,data);
      const same=stabMultiplier(self.type,move.Type,data);
      const atk=stat(self,move.Category===1?'atk':'spAtk'),def=stat(target,move.Category===1?'def':'spDef');
      const floorN = attackDamageFloor(effects);
      for (let hit = 0; hit < hitCount && target.hp > 0; hit++) {
        const roll=(217+Math.floor(random(state)*39))/255;
        let raw=((self.level*0.4+2)*power*atk/def/50+2)*factor*same*roll;
        if(outgoingMul!==1) raw*=outgoingMul;
        let incoming = factor===0 ? 0 : Math.max(1, Math.floor(raw));
        incoming = Math.floor(modifyIncomingAttackForStatus(target, incoming, move.Category));
        if(target.traits?.length){
          const incomingCtx=effectContext(state, log, damage, target, self, {turnIndex:turn, move, side:1-i, movedFirst:order[0]===1-i});
          emit('modifyIncoming', incomingCtx, target.traits);
          if(incomingCtx.incomingMul!==1) incoming=Math.max(0, Math.floor(incoming*incomingCtx.incomingMul));
        }
        let hitCrit = takeMustCrit(self);
        if (!hitCrit) {
          let chance = critChance(move, effects);
          if (strike.extraCritRate != null) chance = Math.max(chance, strike.extraCritRate);
          if (chance > 0) hitCrit = random(state) < chance;
        }
        if (!hitCrit && self.traits?.length) {
          const forced = traitMustCrit(self, target, state);
          const noted = strike.mustCritChance;
          const traitCrit = forced == null ? noted : noted == null ? forced : Math.max(forced, noted);
          if (traitCrit >= 100) hitCrit = true;
          else if (traitCrit > 0 && random(state) * 100 < traitCrit) hitCrit = true;
        }
        if (hitCrit && incoming > 0) {
          incoming = Math.floor(incoming * 2);
          log(`${self.name} 打出致命一击`);
        }
        if (floorN > 0 && incoming > 0) incoming = Math.max(incoming, floorN);
        const part = damage(target, applyIncomingAttack(target, incoming, move.Category, log, {ignoreShield, ignoreAttackImmune}));
        dealt += part;
        if (hitCrit) critHit = true;
        log(`${target.name} 受到 ${part} 点伤害（克制 ×${factor}${hitCrit?' · 致命一击':''} · 第 ${hit + 1}/${hitCount} 段）`,{damage:part,factor,roll,crit:hitCrit});
        if (hitCrit) applyCritDefenseBreak(target, move.Category, log);
      }
      attackResolved = true;
    } else if ([1, 2].includes(move.Category)) {
      attackResolved = true;
    }
    if (attackResolved && [1, 2].includes(move.Category) && hasOnHitAura(target))
      procOnHit(target, effectContext(state, log, damage, target, self, {turnIndex:turn, move, side:1-i, movedFirst:order[0]===1-i}));
    if (attackResolved) {
      maybeWakeFromSleep(target, move, log);
      maybeConvertFlammable(target, move, data, log);
    }
    const actx=effectContext(state, log, damage, self, target, {turnIndex:turn, move, side:i, dealt, crit:critHit, hit:attackResolved, movedFirst:order[0]===i, targetHpBefore:hpBeforeHit});
    applySkillHook('afterAttack', effects, actx);
    if(self.traits?.length) emit('afterAttack', actx, self.traits);
  }
  if (fs.every(f => f.hp > 0)) {
    for(const f of fs) if(f.traits?.length) emit('turnEnd', effectContext(state, log, damage, f, fs[1-fs.indexOf(f)], {}), f.traits);
    endTraitTurn(fs, state.round);
    if (fs.every(f => f.hp > 0)) {
      tickStatusesOnRoundEnd(fs, {damage, log});
      tickRoundEffects(fs, log);
      tickGuardTimers(fs, log);
      tickStatusDurations(fs, {damage, heal, random: () => random(state), log});
    }
  }
  if(fs[0].hp<=0 && fs[1].hp<=0) state.result='draw';
  else if(fs[0].hp<=0) state.result='B'; else if(fs[1].hp<=0) state.result='A';
  else if(state.round>=10) state.result='draw';
  if(state.result) log(state.result==='draw'?'对局结束：战平':`对局结束：${state.result} 方获胜`);
  state.events.push(...events);return state;
}
