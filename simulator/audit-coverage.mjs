import fs from 'node:fs';
import assert from 'node:assert/strict';
import {loadData} from './data.mjs';
import {createBattle,stepBattle,skillPools,support,defaultStats,experimentalPlan,canUseExperimental,RULE_VERSION,MAX_MONSTER_ID} from './engine.mjs';
import {classifyEffectText,familyLabel} from './effect-families.mjs';
import {SELF_PP_RESTORE_IDS} from './effects/conditional-heal.mjs';

// Effects that legitimately put PP back on (or zero out) the slot that was just used.
// 1237 zeroes every move's PP (the used one included); 2295 consumes all PP of the used move (魔王咒怨).
// 1655 (turn-end PP restore), 2274 (full PP restore), 2493 (PP restore + true dmg), 2591 (un-KO PP restore).
// 2218 with client status 33 (星赐) restores 2 PP to all skills at round end.
const PP_RESTORE_EFFECTS=new Set([598,1237,1655,2274,2295,2493,2591,...SELF_PP_RESTORE_IDS]);
const adjustsUsedMovePp=e=>PP_RESTORE_EFFECTS.has(e.id)||(e.id===2218&&e.args?.[1]===33);
const RANGES=[{key:'1-2999',min:1,max:2999},{key:'3000-'+MAX_MONSTER_ID,min:3000,max:MAX_MONSTER_ID}];
const UNSETTLED=/^效果 (\d+) 未结算(?:（[^）]*）)?：(.*)$/;

const data=loadData(),moves=new Map(data.moves.map(m=>[m.ID,m]));
const enemy={monsterId:6,stats:{hp:100000,atk:208,def:212,spAtk:258,spDef:238,spd:166},moveIds:[10004,20002,10005,10018]};

// One round with the skill against a dummy. Pets from 3000 on only have strict mode, so their
// strict-unsupported skills (or ones without three strict fillers) are counted from the static plan only (`staticOnly`).
function smoke(id,monster,pools,move,mode){
  // Strict mode rejects the whole loadout if any filler is unsupported, so fillers must be strict too.
  const fillers=mode==='strict'?strictFillers(id,pools):pools.regular.filter(x=>x!==id);
  const regular=pools.fifth.includes(id)?fillers.slice(0,4):[id,...fillers.slice(0,3)];
  const fighter={monsterId:monster.ID,stats:{...defaultStats(monster),hp:100000},moveIds:[...regular,...(pools.fifth.includes(id)?[id]:[])]};
  const before=createBattle({mode,seed:20261009,fighters:[fighter,enemy]},data);
  const after=stepBattle(before,[id,{type:'item',item:'hp'}],data);
  assert.equal(after.round,1);
  const pp=after.fighters[0].moves.find(x=>x.id===id).pp;
  const plan=experimentalPlan(move,data);
  if(plan.effects.some(adjustsUsedMovePp)) assert.ok(pp>=0&&pp<=move.MaxPP,`PP ${pp} 超出 0–${move.MaxPP}`);
  else assert.equal(pp,move.MaxPP-1);
  assert.ok(after.events.some(e=>e.side===0&&e.moveId===id));
  for(const f of after.fighters){
    assert.ok(Number.isFinite(f.hp)&&f.hp>=0&&f.hp<=f.maxHp);
    assert.ok(Object.values(f.stages).every(Number.isFinite));
    assert.ok(f.moves.every(slot=>slot.pp>=0&&slot.pp<=(slot.maxPp??Infinity)),'PP 超出上限');
  }
  return plan;
}

function strictFillers(id,pools){return pools.regular.filter(x=>x!==id&&moves.has(x)&&support(moves.get(x),data).ok);}
// A strict battle needs four distinct supported regular skills (the skill itself counts unless it is fifth).
function strictLoadout(id,pools){return strictFillers(id,pools).length>=(pools.fifth.includes(id)?4:3);}

function auditRange(range){
  const pets=data.monsters.filter(m=>m.ID>=range.min&&m.ID<=range.max);
  const owners=new Map();let associations=0;
  for(const monster of pets){
    const pools=skillPools(monster);
    for(const id of [...pools.regular,...pools.fifth]){associations++;if(!owners.has(id)&&moves.has(id))owners.set(id,{monster,pools});}
  }
  const out={scope:`${range.min} <= monster.ID <= ${range.max}`,monsterRecords:pets.length,skillAssociations:associations,
    uniqueSkills:owners.size,played:0,staticOnly:0,invalidPp:[],strictSupported:0,limitedSkills:0,families:{},topUnsettled:[],limitations:[],failures:[]};
  const effects=new Map(),families=new Map();
  for(const [id,{monster,pools}] of owners){
    const move=moves.get(id);
    try{
      // Client rows with MaxPP 0 cannot be equipped in any mode; list them instead of failing.
      if(!(Number.isInteger(move.MaxPP)&&move.MaxPP>0)){out.invalidPp.push(id);continue;}
      const strict=support(move,data).ok;
      if(strict)out.strictSupported++;
      let plan;
      if(canUseExperimental(monster.ID,'experimental')){plan=smoke(id,monster,pools,move,'experimental');out.played++;}
      else if(strict&&strictLoadout(id,pools)){plan=smoke(id,monster,pools,move,'strict');out.played++;}
      else{plan=experimentalPlan(move,data);out.staticOnly++;}  // only if the experimental range is narrowed again
      if(!plan.warnings.length)continue;
      out.limitedSkills++;
      const unsettled=[],notes=[];
      for(const w of plan.warnings){const m=w.match(UNSETTLED);if(m)unsettled.push(+m[1]);else notes.push(w);}
      out.limitations.push(notes.length?[id,unsettled,notes]:[id,unsettled]);
      const seen=new Set();
      for(const w of plan.warnings){
        const m=w.match(UNSETTLED);
        const key=m?`effect:${m[1]}`:`note:${w}`;
        if(seen.has(key))continue;seen.add(key);
        const text=m?m[2]:w;
        const family=m?classifyEffectText(text):'other';
        const row=effects.get(key)??{effectId:m?+m[1]:null,text,family,skills:0};
        row.skills++;effects.set(key,row);
        const fam=families.get(family)??{label:familyLabel(family),effectIds:new Set(),skills:new Set()};
        if(m)fam.effectIds.add(+m[1]);fam.skills.add(id);families.set(family,fam);
      }
    }catch(e){out.failures.push({skillId:id,monsterId:monster.ID,error:e.message});}
  }
  for(const [k,v] of [...families].sort((a,b)=>b[1].skills.size-a[1].skills.size))
    out.families[k]={label:v.label,effects:v.effectIds.size,skills:v.skills.size};
  out.topUnsettled=[...effects.values()].sort((a,b)=>b.skills-a.skills).slice(0,200);
  return out;
}

const report={rules:RULE_VERSION,ranges:{}};
for(const range of RANGES)report.ranges[range.key]=auditRange(range);
// Summary stays readable for review. The per-skill list goes to its own compact file as
// [skillId, unsettledEffectIds, otherNotes?]; effect texts are in the summary's topUnsettled.
const limitations={rules:report.rules,ranges:{}};
for(const [k,r] of Object.entries(report.ranges)){limitations.ranges[k]=r.limitations;delete r.limitations;}
fs.writeFileSync(new URL('../docs/skill-coverage.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
fs.writeFileSync(new URL('../docs/skill-limitations.json',import.meta.url),JSON.stringify(limitations)+'\n');

const summary={};
for(const [k,r] of Object.entries(report.ranges)){
  summary[k]={uniqueSkills:r.uniqueSkills,played:r.played,staticOnly:r.staticOnly,invalidPp:r.invalidPp,strictSupported:r.strictSupported,limitedSkills:r.limitedSkills,
    failures:r.failures.slice(0,10),families:Object.fromEntries(Object.entries(r.families).map(([f,v])=>[`${f} ${v.label}`,`${v.skills} 技能 / ${v.effects} 效果`]))};
}
console.log(JSON.stringify({rules:report.rules,ranges:summary},null,2));
if(Object.values(report.ranges).some(r=>r.failures.length))process.exitCode=1;
