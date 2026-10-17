const fs=require('fs');
const path=require('path');
const assert=require('assert/strict');
const crypto=require('crypto');
const dir=path.resolve(__dirname,'../data/client-decoded');
const source=path.resolve(__dirname,'../data/client-extracted');
const rows=(o)=>{if(Array.isArray(o))return o;if(o&&typeof o==='object')for(const v of Object.values(o)){const result=rows(v);if(result)return result;}return null;};
const load=(n)=>rows(JSON.parse(fs.readFileSync(path.join(dir,n+'.json'),'utf8')).data);
const summary=JSON.parse(fs.readFileSync(path.join(dir,'summary.json'),'utf8'));
for(const entry of summary){assert.equal(entry.status,'decoded');assert.equal(entry.sourceBytes,entry.bytesConsumed);assert.equal(entry.roundtripExact,true);assert.equal(entry.sha256,crypto.createHash('sha256').update(fs.readFileSync(path.join(source,entry.name+'.bytes'))).digest('hex'));}
function index(name,key){const a=load(name);assert.equal(new Set(a.map(x=>x[key])).size,a.length,'Duplicate IDs in '+name);return new Map(a.map(x=>[x[key],x]));}
const monsters=index('monsters','ID'),skills=index('moves','ID'),effects=index('skill_effect','id'),petEffects=index('petEffectIcon','id'),types=index('skillTypes','id');
// Known simple records also confirm labels/order, beyond reversible byte encoding.
const seed=monsters.get(1),tackle=skills.get(10001),absorb=skills.get(10002);
assert.equal(seed.DefName,'布布种子');assert.deepEqual([seed.HP,seed.Atk,seed.Def,seed.SpAtk,seed.SpDef,seed.Spd],[55,69,65,45,55,31]);
assert.equal(tackle.Name,'撞击');assert.equal(tackle.Power,35);assert.equal(tackle.MaxPP,35);assert.equal(tackle.Accuracy,95);
assert.equal(absorb.Name,'吸取');assert.deepEqual(absorb.SideEffect,[1]);assert.equal(effects.get(1).info,'给予对方损伤的一半会恢复自己的体力');
const missing={monsterSkills:[],skillEffects:[],skillTypes:[],petEffectMonsters:[]};
function skillRefs(mon){const refs=[];for(const group of ['LearnableMoves','ExtraMoves','ShowExtraMoves','SpExtraMoves'])for(const [sub,arr] of Object.entries(mon[group]||{}))for(const entry of arr||[])refs.push({group,sub,...entry});if(mon.Move)refs.push({group:'Move',...mon.Move});return refs;}
for(const mon of monsters.values())for(const ref of skillRefs(mon))if(ref.ID!==0&&!skills.has(ref.ID))missing.monsterSkills.push({monsterId:mon.ID,...ref});
for(const skill of skills.values()){
 for(const side of ['SideEffect','FriendSideEffect'])for(const id of skill[side]||[])if(!effects.has(id))missing.skillEffects.push({skillId:skill.ID,field:side,effectId:id});
 if(!types.has(skill.Type))missing.skillTypes.push({skillId:skill.ID,type:skill.Type});
}
for(const e of petEffects.values())if(!monsters.has(e.petid))missing.petEffectMonsters.push({id:e.id,petid:e.petid});
const examples=[1,2987].map(id=>{const mon=monsters.get(id);return {
 monster:mon,
 typeDefinition:types.get(mon.Type),
 skills:skillRefs(mon).map(ref=>({reference:ref,definition:skills.get(ref.ID)||null})),
 petEffects:[...petEffects.values()].filter(e=>e.petid===id)
};});
fs.writeFileSync(path.join(dir,'examples.json'),JSON.stringify({note:'Static client definitions and ID joins; not an executable battle engine. Preserve all effect variants; no default soul/advance variant is selected.',examples},null,2)+'\n');
const report={tables:summary.length,bytes:summary.reduce((s,x)=>s+x.sourceBytes,0),allBytesConsumed:true,allRoundtripsExact:true,sourceHashesVerified:true,knownRecordChecksPassed:true,uniqueIds:{monsters:monsters.size,skills:skills.size,skillEffects:effects.size,petEffects:petEffects.size},referenceAudit:Object.fromEntries(Object.entries(missing).map(([key,a])=>[key,{count:a.length,examples:a.slice(0,10)}]))};
const supplementalPath=path.resolve(dir,'../mw-effects/supplemental-effects.json');
if(fs.existsSync(supplementalPath)){
 const supplemental=JSON.parse(fs.readFileSync(supplementalPath,'utf8'));
 const ids=new Set(supplemental.supplementalEffects.map(e=>e.effectId));
 const remaining=missing.skillEffects.filter(e=>!ids.has(e.effectId));
 report.supplementalDescriptionCoverage={source:supplementalPath,recoveredEffectIds:[...ids],coveredReferences:missing.skillEffects.length-remaining.length,remainingReferences:remaining,gameplayValidated:false};
}
fs.writeFileSync(path.join(dir,'validation.json'),JSON.stringify(report,null,2)+'\n');
fs.writeFileSync(path.join(dir,'unresolved-references.json'),JSON.stringify(missing,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
