import fs from 'node:fs';
import assert from 'node:assert/strict';
import {loadData} from './data.mjs';
import {createBattle,stepBattle,skillPools,support,defaultStats,experimentalPlan,RULE_VERSION} from './engine.mjs';
const data=loadData(),pets=data.monsters.filter(m=>m.ID<3000);
const moves=new Map(data.moves.map(m=>[m.ID,m]));
const owners=new Map();let associations=0;
for(const monster of pets){const pools=skillPools(monster);for(const id of [...pools.regular,...pools.fifth]){associations++;if(!owners.has(id))owners.set(id,{monster,pools});}}
const report={rules:RULE_VERSION,scope:'1 <= monster.ID < 3000',monsterRecords:pets.length,skillAssociations:associations,
  uniqueSkills:owners.size,strictSupported:0,experimentalTested:0,limitations:[],failures:[]};
const enemy={monsterId:6,stats:{hp:100000,atk:208,def:212,spAtk:258,spDef:238,spd:166},moveIds:[10004,20002,10005,10018]};
for(const [id,{monster,pools}] of owners){
  const move=moves.get(id);
  try{
    const regular=pools.fifth.includes(id)?pools.regular.slice(0,4):[id,...pools.regular.filter(x=>x!==id).slice(0,3)];
    const fighter={monsterId:monster.ID,stats:{...defaultStats(monster),hp:100000},moveIds:[...regular,...(pools.fifth.includes(id)?[id]:[])]};
    const initial={mode:'experimental',seed:20261009,fighters:[fighter,enemy]};
    const before=createBattle(initial,data),after=stepBattle(before,[id,{type:'item',item:'hp'}],data);
    assert.equal(after.round,1);assert.equal(after.fighters[0].moves.find(x=>x.id===id).pp,move.MaxPP-1);
    assert.ok(after.events.some(e=>e.side===0&&e.moveId===id));
    for(const f of after.fighters){assert.ok(Number.isFinite(f.hp)&&f.hp>=0&&f.hp<=f.maxHp);assert.ok(Object.values(f.stages).every(Number.isFinite));}
    report.experimentalTested++;
    if(support(move,data).ok)report.strictSupported++;
    const plan=experimentalPlan(move,data);if(plan.warnings.length)report.limitations.push({skillId:id,name:move.Name,warnings:plan.warnings});
  }catch(e){report.failures.push({skillId:id,monsterId:monster.ID,error:e.message});}
}
fs.writeFileSync(new URL('../docs/skill-coverage.json',import.meta.url),JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,limitations:report.limitations.length,failures:report.failures.slice(0,10)},null,2));
if(report.failures.length)process.exitCode=1;
