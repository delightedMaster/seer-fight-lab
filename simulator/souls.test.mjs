import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {loadData, loadSoulData} from './data.mjs';
import {buildCatalog} from './catalog.mjs';
import {createBattle, stepBattle, cloneBattleState, clearRoundEffects} from './engine.mjs';
import {makeBattleRecord, replayBattleRecord} from './records.mjs';
import {traitsForIcons} from './traits/effect-map.mjs';
import {analyzeStrategy, legalActions, compactData, partitionCells, mergeCells, assembleStrategy} from './strategy.mjs';
import {invokeSkillEffect} from './effects/registry.mjs';

// Exact source texts/ids from seer-data-lab c0bc740; synthetic stats and moves
// keep mechanism tests independent of the 18+ MB monster/move dictionaries.
const icons = [
  {Id:1,petId:[2419],tips:'受到的所有攻击伤害减少10%',isAdv:0,intensify:0,to:0},
  {Id:147,petId:[2766],tips:'免疫能力下降（boss无效）',isAdv:0,intensify:0,to:0},
  {Id:1684,petId:[4475],tips:'回合开始时令自身全属性+1，战斗阶段结束时令对手全属性-1（boss无效）',isAdv:0,intensify:0,to:0},
  {Id:23,petId:[2479],tips:'减少20%来自雄性精灵的攻击伤害',isAdv:0,intensify:0,to:24},
  {Id:24,petId:[2479],tips:'减少25%来自雄性精灵的攻击伤害',isAdv:0,intensify:1,to:0},
  {Id:25,petId:[2496],tips:'50%概率免疫异常状态',isAdv:0,intensify:0,to:0},
];
const long = [{id:892,petid:4475,effecticonid:1684,isAdv:0,
  Desc:'回合开始效果：\r\n回合开始时令自身全属性+1\r\n\r\n战阶结束效果：\r\n战斗阶段结束时令对手全属性-1'}];

function fixture(a=4475,b=2766,{souls=true}={}) {
  const stats={hp:1000,atk:100,def:100,spAtk:100,spDef:100,spd:50};
  const moves=[1,2,3,4].map(ID=>({ID,Name:'技能'+ID,Category:ID===1?1:4,Type:1,MaxPP:20,Power:ID===1?40:0,Priority:0,MustHit:1,Accuracy:100,CritRate:0,
    SideEffect:ID===2?[5]:ID===4?[180]:[],SideEffectArg:ID===2?[0,100,-1]:[]}));
  const data={moves,effects:[],types:[{id:1,en:['normal']}],relations:[{type:'normal',Opponent:[{type:'normal',multiple:1}]}],
    monsters:[2419,2766,4475,2479,2496].map(ID=>({ID,DefName:String(ID),Type:1,stats,regularMoveIds:[1,2,3,4],fifthMoveIds:[]})),
    soulCatalog:buildSoulCatalog(icons,long)};
  const initial={seed:11,fighters:[a,b].map((monsterId,i)=>({monsterId,moveIds:[1,2,3,4],stats:{...stats,spd:i===0?40:50},
    ...(souls?{soul:{mode:'complete',id:'effectIcon:'+({2419:1,2766:147,4475:1684}[monsterId])}}:{})}))};
  return {data,initial,state:createBattle(initial,data)};
}

test('real source joins keep one soul per variant, deduplicate long text, and quarantine conflicts',()=>{
  const catalog=buildSoulCatalog(icons,long);
  const ami=catalog.definitions.filter(d=>d.monsterId===4475);
  assert.equal(ami.length,1);assert.equal(ami[0].sources.length,2);assert.equal(ami[0].rules.length,2);
  assert.equal(catalog.definitions.filter(d=>d.support==='complete').length,5);
  assert.equal(catalog.definitions.filter(d=>d.monsterId===2479).length,2);
  assert.ok(catalog.definitions.filter(d=>d.monsterId===2479).every(d=>d.support==='complete'));
  const conflict=buildSoulCatalog(icons,[{...long[0],petid:999}]);
  assert.match(conflict.definitions.find(d=>d.monsterId===999).reason,/冲突/);
  const changed=buildSoulCatalog(icons.map(r=>r.Id===1?{...r,tips:'受到的所有攻击伤害减少20%'}:r),long);
  assert.equal(changed.definitions.find(d=>d.id==='effectIcon:1').rules[0].pct,-20);
  assert.throws(()=>traitsForIcons({traits:[{source:'effectIcon',id:1,sentences:[]}]},[1]),/文本候选/);
  assert.throws(()=>traitsForIcons({entries:[]},[1]),/没有可执行规则/);
});

test('loadData reads the real two-table shapes and browser catalog retains selectable souls',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'seer-soul-'));
  try {
    fs.mkdirSync(path.join(root,'client-decoded'));
    const write=(n,j)=>fs.writeFileSync(path.join(root,'client-decoded',n+'.json'),JSON.stringify(j));
    const {data}=fixture();
    write('monsters',{data:{Monsters:{Monster:data.monsters}}});
    write('moves',{data:{MovesTbl:{Moves:{Move:data.moves}}}});
    write('skillTypes',{data:{root:{item:data.types}}});
    write('typesRelation',{data:{Root:{Relation:data.relations}}});
    write('skill_effect',{data:{data:data.effects}});
    write('effectIcon',{data:{root:{effect:icons}}});
    write('petEffectIcon',{data:{data:long}});
    const loaded=loadData({dataRoot:root});
    assert.equal(loaded.soulCatalog.available,true);
    const browser=buildCatalog(loaded);
    assert.equal(browser.monsters.find(m=>m.ID===4475).souls.length,1);
    const {initial}=fixture();
    assert.deepEqual(createBattle(initial,loaded),createBattle(initial,browser));
    fs.unlinkSync(path.join(root,'client-decoded','petEffectIcon.json'));
    assert.equal(loadSoulData(root).available,false);
    assert.throws(()=>createBattle(initial,loadData({dataRoot:root})),/数据缺失/);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('soul selection rejects foreign/unsupported variants and records explicit off mode',()=>{
  const {data,initial}=fixture();
  const invalid=structuredClone(initial);invalid.fighters[0].soul.id='effectIcon:147';
  assert.throws(()=>createBattle(invalid,data),/没有所选/);
  invalid.fighters[0].monsterId=2496;invalid.fighters[0].soul.id='effectIcon:25';
  assert.throws(()=>createBattle(invalid,data),/未完整解析/);
  const off=structuredClone(initial);off.fighters.forEach(f=>f.soul={mode:'off'});
  const state=createBattle(off,data);assert.equal(state.fighters[0].traits,undefined);
  assert.ok(state.limitations.every(l=>l.warnings[0].includes('关闭')));
  const legacy=fixture(2419,2766,{souls:false});assert.equal(legacy.state.fighters[0].soul,undefined);
});

test('塔西姆 reduces attack damage only, before shield absorption, with no pink-damage reduction',()=>{
  const x=fixture(2766,2419),plain=structuredClone(x.initial);plain.fighters[1].soul={mode:'off'};
  const baseline=stepBattle(createBattle(plain,x.data),[1,3],x.data);
  const red=1000-baseline.fighters[1].hp;
  const reduced=stepBattle(x.state,[1,3],x.data);
  assert.equal(1000-reduced.fighters[1].hp,Math.floor(red*0.9));
  x.state.fighters[1].shield=20;
  const shielded=stepBattle(x.state,[1,3],x.data);
  assert.equal(1000-shielded.fighters[1].hp,Math.max(0,Math.floor(red*0.9)-20));
  x.data.moves[2].SideEffect=[29];x.data.moves[2].SideEffectArg=[100];
  x.state.fighters[1].shield=0;
  assert.equal(stepBattle(x.state,[3,3],x.data).fighters[1].hp,900);
});

test('阿谜 fires each rule once, including item turns, and start-of-turn speed affects this turn',()=>{
  const {state,data}=fixture(4475,2419);
  const next=stepBattle(state,[3,3],data);
  assert.ok(Object.values(next.fighters[0].stages).every(v=>v===1));
  assert.ok(Object.values(next.fighters[1].stages).every(v=>v===-1));
  assert.equal(next.events.find(e=>e.moveId).side,0);
  const items=stepBattle(next,[{type:'item',item:'hp'},{type:'item',item:'pp'}],data);
  assert.ok(Object.values(items.fighters[0].stages).every(v=>v===2));
  assert.ok(Object.values(items.fighters[1].stages).every(v=>v===-2));
  items.round=9;
  const last=stepBattle(items,[3,3],data);
  assert.equal(last.result,'draw');assert.equal(last.fighters[0].stages.atk,3);
});

test('天狐 immunity blocks skill, soul and status-expiry stage drops, and survives round-effect removal',()=>{
  const {state,data}=fixture();
  const first=stepBattle(state,[2,4],data);
  assert.ok(Object.values(first.fighters[1].stages).every(v=>v===0));
  const x=fixture(2766,2419);x.state.fighters[0].statuses=[{id:13,turns:1}];
  assert.equal(clearRoundEffects(x.state.fighters[0]).cleared,0);
  const expired=stepBattle(x.state,[3,3],x.data);
  assert.equal(expired.fighters[0].stages.atk,0);assert.equal(expired.fighters[0].stages.spAtk,0);
  const boss=structuredClone(x.initial);boss.boss=1;
  assert.equal(stepBattle(createBattle(boss,x.data),[3,2],x.data).fighters[0].stages.atk,-1);
});

test('registered-effect failure, immunity and no-op clears feed untriggered without crossing hooks',()=>{
  for(const blocked of [false,true]) {
    const x=fixture(2419,2766,{souls:false});
    x.initial.fighters[0].traits=[{hook:'afterSkill',effectId:12,args:[blocked?100:0]},
      {hook:'afterSkill',if:[{op:'untriggered'}],then:[{op:'heal',flat:7}]}];
    if(blocked)x.initial.fighters[1].traits=[{op:'immuneStatus',status:3}];
    const state=createBattle(x.initial,x.data);state.fighters[0].hp=100;
    const next=stepBattle(state,[3,3],x.data);
    assert.equal(next.fighters[0].hp,107);assert.equal(next.fighters[1].statuses.length,0);
  }
  const x=fixture(2419,2766,{souls:false});
  x.initial.fighters[0].traits=[{hook:'afterSkill',effectId:180,args:[]},
    {hook:'afterSkill',if:[{op:'untriggered'}],then:[{op:'heal',flat:9}]}];
  const state=createBattle(x.initial,x.data);state.fighters[0].hp=100;
  assert.equal(stepBattle(state,[3,3],x.data).fighters[0].hp,109);
});

test('attack and received-damage hooks do not fire on status moves/items or shield-absorbed damage',()=>{
  const x=fixture(2419,2766,{souls:false});
  x.initial.fighters[0].traits=[{hook:'afterAttack',op:'heal',flat:7}];
  x.initial.fighters[1].traits=[{hook:'afterDamage',op:'stage',stat:'atk',delta:1}];
  const state=createBattle(x.initial,x.data);state.fighters[0].hp=100;
  assert.equal(stepBattle(state,[3,3],x.data).fighters[0].hp,100);
  assert.equal(stepBattle(state,[{type:'item',item:'pp'},3],x.data).fighters[0].hp,100);
  const attacked=stepBattle(state,[1,3],x.data);assert.equal(attacked.fighters[0].hp,107);assert.equal(attacked.fighters[1].stages.atk,1);
  state.fighters[1].shield=1000;
  assert.equal(stepBattle(state,[1,3],x.data).fighters[1].stages.atk,0);
});

test('invalid rules fail during configuration, before producing non-finite battle state',()=>{
  const x=fixture(2419,2766,{souls:false});
  for(const node of [{hook:'turnStart',effectId:43,args:[]},{hook:'turnStart',effectId:43,args:[0]},
    {hook:'turnStart',op:'heal',flat:NaN},{hook:'turnStart',op:'stage',stat:'spa',delta:1},
    {hook:'turnStart',op:'stage',target:'opponent',stat:'atk',delta:1},
    {hook:'turnStart',if:[{op:'hpBelow',fraction:0}],then:[]}]) {
    x.initial.fighters[0].traits=[node];assert.throws(()=>createBattle(x.initial,x.data));
  }
  const result=invokeSkillEffect(12,[0],{self:{},target:{},random:()=>0.5,log:()=>{}});
  assert.deepEqual(result,{processed:true,succeeded:false,reason:'chance'});
  const existing=invokeSkillEffect(12,[100],{self:{},target:{name:'T',effects:[],statuses:[{id:3,turns:null}]},random:()=>0,log:()=>{}});
  assert.equal(existing.succeeded,false);assert.equal(existing.reason,'already-present');
});

test('frozen definitions cannot be mutated and clone branches have independent duration state',()=>{
  const x=fixture(2419,2766,{souls:false});
  x.initial.fighters[0].traits=[{hook:'afterSkill',duration:'thisTurn',actions:[{hook:'turnEnd',op:'heal',flat:7}]}];
  const state=createBattle(x.initial,x.data);state.fighters[0].hp=100;
  const played=stepBattle(state,[3,3],x.data),copy=cloneBattleState(played);
  assert.deepEqual(copy,structuredClone(played));
  copy.fighters[0].traitState['0'].l=99;assert.notEqual(played.fighters[0].traitState['0'].l,99);
  assert.throws(()=>state.fighters[0].traits[0].actions.push({op:'heal',flat:1}),TypeError);
  x.initial.fighters[0].traits[0].actions[0].flat=999;
  assert.equal(stepBattle(state,[3,3],x.data).fighters[0].hp,107);
});

test('record replay embeds selected rules and survives later catalog changes',()=>{
  const {initial,state,data}=fixture();
  const actions=[[3,3],[{type:'item',item:'hp'},3],[1,3]];
  const final=actions.reduce((s,a)=>stepBattle(s,a,data),state);
  const record=JSON.parse(JSON.stringify(makeBattleRecord(initial,actions,final,data)));
  assert.deepEqual(replayBattleRecord(record,{...data,soulCatalog:null}),final);
  assert.equal(record.soulCatalog.definitions.length,2);
  assert.equal(record.initial.fighters[0].soul.id,'effectIcon:1684');
  assert.throws(()=>replayBattleRecord({...record,rules:'old'},data),/规则版本/);
});

test('soul strategy falls back from approximate mode, matches clone implementations, and retains dependencies',async()=>{
  const {state,data}=fixture();state.round=8;
  const before=structuredClone(state),options={samples:1,seed:33,iterations:80};
  const standard=await analyzeStrategy(state,data,options);
  const requested=await analyzeStrategy(state,data,{...options,approximate:true});
  const cloned=await analyzeStrategy(state,data,{...options,clone:structuredClone});
  assert.deepEqual(standard,cloned);assert.deepEqual(standard.cells,requested.cells);
  assert.equal(requested.approximate,false);assert.match(requested.fallbackReason,/魂印/);
  assert.deepEqual(state,before);assert.equal(standard.souls[0].id,'effectIcon:1684');
  const compact=compactData(state,data);assert.equal(compact.soulCatalog.definitions.length,2);
  state.fighters[0]={...state.fighters[0],traits:[{hook:'afterSkill',effectId:43,args:[4]}]};
  data.effects=[{id:43,argsNum:1}];
  assert.equal(compactData(state,data).effects[0].id,43);
});

test('real Worker partitions reproduce soul battle strategy including fallback metadata',async()=>{
  const {state,data}=fixture();state.round=8;
  const options={samples:1,seed:7,iterations:60,approximate:true};
  const direct=await analyzeStrategy(state,data,options);
  const actions=[legalActions(state,0),legalActions(state,1)],chunks=partitionCells(actions[0].length,actions[1].length,2);
  const workers=[];
  try {
    const partials=await Promise.all(chunks.map((pairs,index)=>new Promise((resolve,reject)=>{
      const worker=new Worker(new URL('./strategy-worker.mjs',import.meta.url));workers.push(worker);
      worker.on('error',reject);worker.on('message',m=>{
        if(m.ready)worker.postMessage({id:index,state,data:compactData(state,data),options,pairs});
        else if(m.error)reject(Error(m.error));else if(m.partial)resolve(m.partial);
      });
    })));
    const merged=assembleStrategy(state,actions,mergeCells(actions,partials),options);
    assert.deepEqual(merged,direct);
  } finally {await Promise.all(workers.map(w=>w.terminate()));}
});
