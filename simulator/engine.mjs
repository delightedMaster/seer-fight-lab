// Experimental rules: all battle semantics require comparison with real game logs.
export const RULE_VERSION = 'base-lab-0.4';
export const MAX_MONSTER_ID = 5000;
export const EXPERIMENTAL_MONSTER_LIMIT = 3000;
const ARGS = new Map([[1,0],[2,0],[3,0],[4,3],[5,3],[6,1],[29,1],[30,0],[33,0],[40,0],[43,1]]);
const STAT_KEYS = ['atk','def','spAtk','spDef','accuracy','spd'];
export const STAT_NAMES = ['攻击','防御','特攻','特防','命中','速度'];
export function parseEffects(move) {
  const args = move.SideEffectArg || []; let offset=0; const effects=[];
  for (const id of move.SideEffect || []) {
    if (!ARGS.has(id)) throw Error(`未支持效果 ${id}`);
    const count=ARGS.get(id), values=args.slice(offset,offset+count); offset+=count;
    if(values.length!==count || values.some(x=>!Number.isFinite(x))) throw Error('效果参数不完整');
    if([4,5].includes(id) && (!Number.isInteger(values[0]) || values[0]<0 || values[0]>5 || values[1]<0 || values[1]>100 || !Number.isInteger(values[2]))) throw Error('能力变化参数超出范围');
    if([6,43].includes(id) && values[0]<=0) throw Error('效果分母无效');
    if(id===29 && values[0]<0) throw Error('固定伤害无效');
    effects.push({id,args:values});
  }
  if(offset!==args.length) throw Error('效果参数数量不匹配');
  return effects;
}
export function support(move, data) {
  try {
    if(![1,2,4].includes(move.Category)) throw Error(`未支持技能分类 ${move.Category}`);
    if(!data.types.find(t=>t.id===move.Type)) throw Error('技能属性未知');
    if(data.types.find(t=>t.id===move.Type).en.length!==1) throw Error('双属性招式的本系加成尚未确认');
    for(const key of ['FriendSideEffect','FriendSideEffectArg']) if(move[key]?.length) throw Error('队友效果尚未实现');
    const specialNames={AtkNum:'特殊攻击次数',AtkType:'技能目标选择',CritRate:'暴击加成',ordinary:'特殊技能模式'};
    for(const key of Object.keys(specialNames)) if(move[key]) throw Error(`${specialNames[key]}尚未实现`);
    parseEffects(move); return {ok:true,reasons:[]};
  } catch(e) {return {ok:false,reasons:[e.message]};}
}
// Skip unsupported effects explicitly. Never guess parameter widths for unknown IDs.
export function experimentalPlan(move,data) {
  if(!move) throw Error('技能数据缺失');
  const warnings=[],effects=[];
  if(![1,2,4].includes(move.Category)) warnings.push('未知技能类别：不计算基础伤害');
  if(!data.types.find(t=>t.id===move.Type)) throw Error('技能属性未知');
  if(data.types.find(t=>t.id===move.Type).en.length!==1) warnings.push('双属性招式的本系加成尚未确认：暂按 ×1');
  const fields={AtkNum:'特殊攻击次数：仅计算一次基础攻击',AtkType:'特殊目标选择：仅按效果文字中的自身/对手处理',CritRate:'暴击加成：不计算暴击',ordinary:'特殊技能模式：只执行基础规则'};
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
function fighter(config,data,mode) {
  if(!Number.isInteger(config.monsterId)||config.monsterId<1||config.monsterId>MAX_MONSTER_ID) throw Error('仅支持序号 1–5000 的精灵（含圣灵谱尼）');
  const monster=data.monsters.find(m=>m.ID===config.monsterId);
  if(!monster) throw Error('精灵不存在');
  const experimental=canUseExperimental(monster.ID,mode);
  if(!data.types.find(t=>t.id===monster.Type)) throw Error('精灵属性未知');
  if(!experimental&&data.types.find(t=>t.id===monster.Type).en.length!==1) throw Error('双属性精灵的本系加成尚未确认，需使用实验模式');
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
  return {monsterId:monster.ID,name:monster.DefName,type:monster.Type,experimental,level,stats:{...stats},hp:stats.hp,maxHp:stats.hp,
    stages:Object.fromEntries(STAT_KEYS.map(k=>[k,0])),moves};
}
export function createBattle(config,data) {
  if(!Array.isArray(config.fighters)||config.fighters.length!==2) throw Error('需要双方配置');
  if(!Number.isInteger(config.seed)||config.seed<0||config.seed>0xffffffff) throw Error('种子需为 0–4294967295 的整数');
  const mode=config.mode??'strict';if(!['strict','experimental'].includes(mode)) throw Error('模拟模式无效');
  const fighters=config.fighters.map(c=>fighter(c,data,mode));
  const limitations=fighters.flatMap((f,side)=>{
    const warnings=[];
    if(f.experimental&&data.types.find(t=>t.id===f.type)?.en.length!==1) warnings.push({side,name:f.name,warnings:['双属性精灵的本系加成尚未确认：暂按 ×1']});
    return [...warnings,...f.moves.flatMap(slot=>{const move=data.moves.find(m=>m.ID===slot.id),plan=f.experimental?experimentalPlan(move,data):{warnings:[]};return plan.warnings.length?[{side,name:move.Name,moveId:move.ID,warnings:plan.warnings,rawEffects:{ids:move.SideEffect,args:move.SideEffectArg},unimplementedFields:{AtkNum:move.AtkNum,AtkType:move.AtkType,CritRate:move.CritRate,ordinary:move.ordinary,FriendSideEffect:move.FriendSideEffect,FriendSideEffectArg:move.FriendSideEffectArg}}]:[];})];
  });
  return {rules:RULE_VERSION,mode,limitations,round:0,rng:config.seed>>>0,result:null,fighters,events:[]};
}
function random(state) {state.rng=(state.rng+0x6D2B79F5)>>>0; let t=state.rng; t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;}
const scale=n=>n>=0?(2+n)/2:2/(2-n);
const stat=(f,k)=>f.stats[k]*scale(f.stages[k]);
// Recovered from Unity TypeXMLInfo.getRelationsPow/getDivisor; cross-checked with MW.
export function effectiveness(attackType,defendType,data) {
  const a=data.types.find(t=>t.id===attackType),b=data.types.find(t=>t.id===defendType);
  if(!a||!b||![1,2].includes(a.en.length)||![1,2].includes(b.en.length)) throw Error('属性数据缺失或无效');
  const relation=(x,y)=>{const factor=data.relations.find(r=>r.type===x)?.Opponent.find(o=>o.type===y)?.multiple;
    if(!Number.isFinite(factor)) throw Error('克制关系缺失');return factor;};
  const combine=(x,y)=>(x+y)/(x===2&&y===2?1:x===0||y===0?4:2);
  if(a.en.length===1&&b.en.length===1) return relation(a.en[0],b.en[0]);
  if(a.en.length===1) return combine(relation(a.en[0],b.en[0]),relation(a.en[0],b.en[1]));
  // For dual vs dual, combine the attack components for each defence component first.
  const against=y=>combine(relation(a.en[0],y),relation(a.en[1],y));
  return b.en.length===1?against(b.en[0]):(against(b.en[0])+against(b.en[1]))/2;
}
export function stepBattle(previous,actions,data) {
  if(previous.fighters.some(f=>f.monsterId>MAX_MONSTER_ID)) throw Error('对局包含序号大于 5000 的精灵，请重新配置');
  if(previous.result) throw Error('对局已经结束');
  if(previous.fighters.length!==2) throw Error('需要双方配置');
  const state=structuredClone(previous),fs=state.fighters;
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
  // Items occupy the whole action and resolve before skills; two items resolve in side order.
  let order=[0,1]; const priority=selected.map(m=>m?.item?Infinity:m?.Priority??-999);
  if(selected.every(m=>m?.item)) { /* no random tie break needed for independent recovery */ }
  else
  if(priority[0]<priority[1] || (priority[0]===priority[1] && (stat(fs[0],'spd')<stat(fs[1],'spd') || (stat(fs[0],'spd')===stat(fs[1],'spd') && random(state)<0.5)))) order=[1,0];
  function damage(f,n) {const actual=Math.min(f.hp,Math.max(0,Math.floor(n)));f.hp-=actual;return actual;}
  function heal(f,n) {const actual=Math.min(f.maxHp-f.hp,Math.max(0,Math.floor(n)));f.hp+=actual;return actual;}
  for(let turn=0;turn<2;turn++) {
    const i=order[turn],self=fs[i],target=fs[1-i],move=selected[i];
    if(self.hp<=0||target.hp<=0) break;
    if(!move) {log(`${self.name} 的技能 PP 已耗尽，本回合等待`);continue;}
    if(move.item==='hp') {log(`${self.name} 使用体力药，恢复 ${heal(self,250)} HP（本回合不出招）`,{side:i,item:'hp'});continue;}
    if(move.item==='pp') {
      const restored=self.moves.map(slot=>{const max=data.moves.find(m=>m.ID===slot.id).MaxPP,amount=Math.min(20,max-slot.pp);slot.pp+=amount;return {moveId:slot.id,amount};});
      log(`${self.name} 使用 PP 药，全部携带技能各恢复最多 20 PP（本回合不出招）`,{side:i,item:'pp',restored});continue;
    }
    self.moves.find(s=>s.id===move.ID).pp--;
    log(`${self.name} 使用「${move.Name}」`,{side:i,moveId:move.ID});
    const plan=self.experimental?experimentalPlan(move,data):{effects:parseEffects(move),warnings:[]};
    for(const warning of plan.warnings) log(`实验限制：${warning}`,{side:i,moveId:move.ID,kind:'limitation'});
    if(!move.MustHit && random(state)*100>=Math.min(100,move.Accuracy*scale(self.stages.accuracy))) {log('未命中');continue;}
    const effects=plan.effects;let power=move.Power;
    for(const e of effects) if((e.id===2&&target.hp<target.maxHp/2)||(e.id===30&&turn===1)||(e.id===40&&turn===0)) power*=2;
    let dealt=0;
    if([1,2].includes(move.Category)&&power>0) {
      const factor=effectiveness(move.Type,target.type,data);
      const same=data.types.find(t=>t.id===self.type)?.en.length===1&&move.Type===self.type?1.5:1;
      if(data.types.find(t=>t.id===self.type)?.en.length!==1 && data.types.find(t=>t.id===move.Type)?.en.length===1) log('实验限制：双属性精灵的本系加成尚未确认，暂按 ×1',{kind:'limitation',side:i,moveId:move.ID});
      const atk=stat(self,move.Category===1?'atk':'spAtk'),def=stat(target,move.Category===1?'def':'spDef');
      const roll=(217+Math.floor(random(state)*39))/255;
      const raw=((self.level*0.4+2)*power*atk/def/50+2)*factor*same*roll;
      dealt=damage(target,factor===0?0:Math.max(1,Math.floor(raw)));
      log(`${target.name} 受到 ${dealt} 点伤害（克制 ×${factor}）`,{damage:dealt,factor,roll});
    }
    // Resolve all supported side effects of this action before terminal checks.
    for(const e of effects) {
      const a=e.args;
      if(e.id===1) log(`${self.name} 吸取恢复 ${heal(self,dealt/2)} 点体力`);
      if(e.id===6) log(`${self.name} 受到 ${damage(self,dealt/a[0])} 点反伤`);
      if(e.id===29) log(`${target.name} 受到 ${damage(target,a[0])} 点固定伤害`);
      if(e.id===43) log(`${self.name} 恢复 ${heal(self,self.maxHp/a[0])} 点体力`);
      if([3,33].includes(e.id)) {const f=e.id===3?self:target;for(const k of STAT_KEYS) if(e.id===3?f.stages[k]<0:f.stages[k]>0) f.stages[k]=0;log(`${f.name} 的${e.id===3?'能力下降':'能力提升'}被清除`);}
      if([4,5].includes(e.id) && random(state)*100<a[1]) {const f=e.id===4?self:target,k=STAT_KEYS[a[0]];f.stages[k]=Math.max(-6,Math.min(6,f.stages[k]+a[2]));log(`${f.name} ${STAT_NAMES[a[0]]}等级变为 ${f.stages[k]}`);}
    }
  }
  if(fs[0].hp<=0 && fs[1].hp<=0) state.result='draw';
  else if(fs[0].hp<=0) state.result='B'; else if(fs[1].hp<=0) state.result='A';
  else if(state.round>=10) state.result='draw';
  if(state.result) log(state.result==='draw'?'对局结束：战平':`对局结束：${state.result} 方获胜`);
  state.events.push(...events);return state;
}
