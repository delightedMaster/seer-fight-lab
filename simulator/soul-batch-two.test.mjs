import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Worker} from 'node:worker_threads';
import {compileSoulText} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {soulCoverage} from './audit-souls.mjs';
import {createBattle,stepBattle,cloneBattleState} from './engine.mjs';
import {makeBattleRecord,replayBattleRecord} from './records.mjs';
import {analyzeStrategy,legalActions,partitionCells,compactData,assembleStrategy,mergeCells} from './strategy.mjs';

const report=JSON.parse(fs.readFileSync(new URL('../docs/soul-coverage.json',import.meta.url),'utf8'));
const rows=report.model;
// One effectIcon row can belong to several pets; group them so each icon id appears once.
const byIcon=new Map();
for(const d of rows){const Id=Number(d.id.split(':')[1]);if(!byIcon.has(Id))byIcon.set(Id,{Id,petId:[],tips:d.description});byIcon.get(Id).petId.push(d.monsterId);}
const catalog=buildSoulCatalog([...byIcon.values()],[]);
function fixture(id=413,{slow=false,seed=11,boss=0}={}){
  const stats={hp:1000,atk:100,def:100,spAtk:100,spDef:100,spd:100};
  const moves=[1,2,3,4].map(ID=>({ID,Name:'技能'+ID,Category:ID<=2?ID:4,Power:ID<=2?40:0,Type:1,MaxPP:20,Accuracy:100,MustHit:1,Priority:0,CritRate:0,SideEffect:ID===4?[29]:[],SideEffectArg:ID===4?[100]:[]}));
  const entry=rows.find(d=>d.id==='effectIcon:'+id);
  const data={soulCatalog:catalog,moves,effects:[],types:[{id:1,en:['normal']}],relations:[{type:'normal',Opponent:[{type:'normal',multiple:1}]}],monsters:[entry.monsterId,1].map(ID=>({ID,DefName:String(ID),Type:1,stats,regularMoveIds:[1,2,3,4],fifthMoveIds:[]}))};
  const initial={seed,boss,fighters:[{monsterId:entry.monsterId,stats:{...stats,spd:slow?50:150},moveIds:[1,2,3,4],soul:{mode:'model',id:entry.id}},{monsterId:1,stats,moveIds:[1,2,3,4],soul:{mode:'off'}}]};
  return {data,initial,state:createBattle(initial,data)};
}
const messages=state=>state.events.map(e=>e.text);
const pink=state=>messages(state).filter(t=>t.includes('受到特性造成的')).length;
const heals=state=>messages(state).filter(t=>t.includes('因特性恢复'));

test('second-batch models require explicit selection and carry assumptions into state and export',()=>{
  const x=fixture();assert.equal(x.state.fighters[0].soul.mode,'model');
  assert.ok(x.state.limitations.some(l=>l.warnings.some(w=>w.includes('不含护盾吸收'))));
  const wrong=structuredClone(x.initial);wrong.fighters[0].soul.mode='complete';
  assert.throws(()=>createBattle(wrong,x.data),/显式选择 model/);
  wrong.fighters[0].soul={mode:'off'};assert.equal(createBattle(wrong,x.data).fighters[0].traits,undefined);
  assert.ok(makeBattleRecord(x.initial,[],x.state,x.data).soulCatalog.definitions[0].assumptions.length);
  assert.deepEqual(cloneBattleState(x.state),structuredClone(x.state));
});

test('new grammar remains parameterized and rejects unknown scope, activation and passive order leakage',()=>{
  const c=buildSoulCatalog([{Id:9001,petId:[900],tips:'造成伤害的37%恢复自身体力'}],[]);
  assert.equal(c.definitions[0].support,'model');assert.equal(c.definitions[0].rules[0].ofDamage,37);
  assert.deepEqual(compileSoulText('攻击造成的伤害的37%恢复自身体力').assumptions,[]);
  for(const text of ['造成所有伤害的40%恢复自身体力','受到伤害的40%恢复自身体力','造成伤害的40%恢复自身体力；未知奖励',
    '回合结束时造成伤害的40%恢复自身体力','先出手时免疫异常状态','先出手时攻击伤害提升50%',
    '先出手时30%使对手害怕；后出手时下回合附加150点固定伤害'])assert.equal(compileSoulText(text).supported,false,text);
  const raw=[{Id:1,petId:[1],tips:'造成伤害的40%恢复自身体力'}];
  const conflict=buildSoulCatalog(raw,[{id:1,petid:1,effecticonid:1,Desc:'造成伤害的30%恢复自身体力'}]);
  assert.equal(conflict.definitions[0].support,'unsupported');assert.deepEqual(conflict.definitions[0].rules,[]);
  const longAssumption=buildSoulCatalog([{...raw[0],tips:'攻击造成的伤害的40%恢复自身体力'}],[{id:1,petid:1,effecticonid:1,Desc:raw[0].tips}]);
  assert.equal(longAssumption.definitions[0].support,'model');
});

test('lifesteal uses actual physical and special attack HP loss with flooring and an HP cap',()=>{
  for(const move of [1,2]){
    const x=fixture();x.state.fighters[0].hp=500;
    const next=stepBattle(x.state,[move,3],x.data),dealt=1000-next.fighters[1].hp;
    assert.equal(next.fighters[0].hp,500+Math.floor(dealt*.4));assert.equal(heals(next).length,1);
  }
  const cap=fixture();cap.state.fighters[0].hp=999;
  assert.equal(stepBattle(cap.state,[1,3],cap.data).fighters[0].hp,1000);
});

// 2026-11-05: multi-hit is one damage formula ×N (official note L99), resolved as one strike.
test('lifesteal uses the ×N total and fires once after a multi-hit attack',()=>{
  const x=fixture();x.state.fighters[0].hp=500;x.data.moves[0].AtkNum=3;
  const next=stepBattle(x.state,[1,3],x.data),dealt=1000-next.fighters[1].hp;
  assert.ok(dealt>0);
  assert.equal(next.fighters[0].hp,500+Math.floor(dealt*.4));
  assert.equal(heals(next).length,1);
  assert.equal(next.events.filter(e=>e.hits===3).length,1);
  const ko=fixture();ko.state.fighters[0].hp=500;ko.state.fighters[1].hp=30;ko.data.moves[0].AtkNum=3;
  const killed=stepBattle(ko.state,[1,3],ko.data);
  assert.equal(killed.fighters[1].hp,0);
  assert.equal(killed.fighters[0].hp,500+Math.floor(30*.4));
  assert.equal(heals(killed).length,1);
});

test('lifesteal excludes shield absorption and overkill and is zero on attack immunity',()=>{
  for(const shield of [20,10000]){
    const x=fixture();x.state.fighters[0].hp=500;x.state.fighters[1].shield=shield;
    const next=stepBattle(x.state,[1,3],x.data),loss=1000-next.fighters[1].hp;
    assert.equal(next.fighters[0].hp,500+Math.floor(loss*.4));
    if(shield===10000)assert.equal(heals(next).length,0);
  }
  const over=fixture();over.state.fighters[0].hp=500;over.state.fighters[1].hp=17;
  const killed=stepBattle(over.state,[1,3],over.data);assert.equal(killed.fighters[0].hp,506);assert.equal(killed.result,'A');
  const dot=fixture();dot.state.fighters[0].hp=500;dot.state.fighters[1].statuses=[{id:3,turns:2}];
  const ticked=stepBattle(dot.state,[3,3],dot.data);assert.ok(ticked.fighters[1].hp<1000);assert.equal(ticked.fighters[0].hp,500);assert.equal(heals(ticked).length,0);
  const immune=fixture();immune.state.fighters[0].hp=500;immune.state.fighters[1].attackImmuneHits=1;
  assert.equal(stepBattle(immune.state,[1,3],immune.data).fighters[0].hp,500);
});

test('pink, true, zero-power and attribute damage do not enter attack lifesteal',()=>{
  const x=fixture();x.state.fighters[0].hp=500;
  Object.assign(x.data.moves[0],{SideEffect:[29,1528],SideEffectArg:[100,50]});
  const next=stepBattle(x.state,[1,3],x.data),red=1000-next.fighters[1].hp-150;
  assert.equal(next.fighters[0].hp,500+Math.floor(red*.4));assert.equal(heals(next).length,1);
  for(const zeroAttack of [false,true]){
    const f=fixture();f.state.fighters[0].hp=500;
    if(zeroAttack)Object.assign(f.data.moves[3],{Category:1,Power:0});
    const played=stepBattle(f.state,[4,3],f.data);assert.equal(played.fighters[1].hp,900);assert.equal(played.fighters[0].hp,500);assert.equal(heals(played).length,0);
  }
});

test('recovery occurs before skill recoil; fatal recoil cannot be undone by a later soul heal',()=>{
  const x=fixture();x.state.fighters[0].hp=1;
  Object.assign(x.data.moves[0],{SideEffect:[6],SideEffectArg:[1]});
  const next=stepBattle(x.state,[1,3],x.data),log=messages(next);
  assert.equal(next.fighters[0].hp,0);assert.equal(next.result,'B');
  assert.ok(log.findIndex(t=>t.includes('因特性恢复'))<log.findIndex(t=>t.includes('反伤')));
});

test('misses, control and own item actions do not trigger damage healing or ordered soul effects',()=>{
  for(const id of [413,392])for(const cause of ['miss','controlled','item','wait']){
    const x=fixture(id,{slow:true});x.state.fighters[0].hp=500;
    if(cause==='miss')Object.assign(x.data.moves[0],{MustHit:0,Accuracy:0});
    if(cause==='controlled')x.state.fighters[0].statuses=[{id:7,turns:2}];
    if(cause==='wait')x.state.fighters[0].moves.forEach(m=>m.pp=0);
    const next=stepBattle(x.state,[cause==='wait'?null:cause==='item'?{type:'item',item:'hp'}:1,3],x.data);
    assert.equal(heals(next).length,0);assert.equal(pink(next),0);
    assert.equal(next.fighters[0].hp,cause==='item'?750:500);
  }
});

test('first-move fear uses 30 percent, also triggers on attribute skills and respects BOSS/immunity',()=>{
  let count=0;
  for(let seed=1;seed<=400;seed++){
    const x=fixture(392,{seed}),next=stepBattle(x.state,[3,3],x.data);
    if(next.fighters[1].statuses.some(s=>s.id===7)){
      count++;assert.equal(next.fighters[1].moves.find(m=>m.id===3).pp,20);
    }
    assert.equal(pink(next),0);
  }
  assert.ok(count>90&&count<150,String(count));
  for(const cause of ['boss','immune']){
    const x=fixture(392,{boss:cause==='boss'?1:0});
    if(cause==='immune')x.state.fighters[1].traits=[{op:'immuneStatus'}];
    const next=stepBattle(x.state,[3,3],x.data);assert.equal(next.fighters[1].statuses.length,0);
  }
});

test('late-move fixed damage respects barriers, bypasses shields and keeps the clause-local BOSS scope',()=>{
  for(const boss of [0,1]){
    const x=fixture(392,{slow:true,boss});x.state.fighters[1].shield=300;x.state.fighters[1].barrier=100;
    const next=stepBattle(x.state,[3,3],x.data);assert.equal(next.fighters[1].hp,950);assert.equal(next.fighters[1].barrier,0);assert.equal(next.fighters[1].shield,300);assert.equal(pink(next),1);
  }
});

test('ordered conditions follow priority then speed and break equal-speed ties reproducibly',()=>{
  const x=fixture(392);x.data.moves[1].Priority=3;
  assert.equal(pink(stepBattle(x.state,[3,2],x.data)),1); // Slower opponent uses priority.
  const y=fixture(392,{slow:true});y.data.moves[2].Priority=4;
  assert.equal(pink(stepBattle(y.state,[3,2],y.data)),0);
  const results=new Set();
  for(let seed=1;seed<=30;seed++){
    const z=fixture(392,{seed});z.state.fighters[0].stats.spd=100;
    const next=stepBattle(z.state,[3,3],z.data);assert.deepEqual(next,stepBattle(z.state,[3,3],z.data));results.add(pink(next));
  }
  assert.deepEqual([...results].sort(),[0,1]);
});

test('opponent item grants first-strike right; miss or control retains scheduled-order model',()=>{
  const item=fixture(392,{slow:true});assert.equal(pink(stepBattle(item.state,[3,{type:'item',item:'hp'}],item.data)),0);
  for(const cause of ['miss','controlled']){
    const x=fixture(392,{slow:true});
    if(cause==='miss')Object.assign(x.data.moves[0],{Accuracy:0,MustHit:0});
    else x.state.fighters[1].statuses=[{id:7,turns:2}];
    assert.equal(pink(stepBattle(x.state,[3,1],x.data)),1);
  }
});

test('a defeated actor cannot execute its pending ordered effect, and fear is not added to a defeated target',()=>{
  const x=fixture(392,{slow:true});x.state.fighters[0].hp=1;
  const next=stepBattle(x.state,[3,1],x.data);assert.equal(next.result,'B');assert.equal(pink(next),0);
  const recoil=fixture(392,{slow:true});recoil.state.fighters[0].hp=1;
  Object.assign(recoil.data.moves[0],{SideEffect:[6],SideEffectArg:[1]});
  const dead=stepBattle(recoil.state,[1,3],recoil.data);assert.equal(dead.result,'B');assert.equal(pink(dead),0);
  const raw=buildSoulCatalog([{Id:2,petId:[3032],tips:'先出手时100%使对手害怕'}],[]);
  const y=fixture(392);y.data.soulCatalog=raw;y.initial.fighters[0].soul.id='effectIcon:2';y.state=createBattle(y.initial,y.data);y.state.fighters[1].hp=1;
  const killed=stepBattle(y.state,[1,3],y.data);assert.equal(killed.fighters[1].statuses.length,0);
});

test('the reusable rules also cover the full crit/heal and stage/clear variants',()=>{
  const crit=fixture(205);crit.state.fighters[0].hp=500;
  const hit=stepBattle(crit.state,[1,3],crit.data);assert.equal(hit.fighters[0].hp,500+Math.floor((1000-hit.fighters[1].hp)*.4));
  const stage=fixture(429);assert.equal(stepBattle(stage.state,[3,3],stage.data).fighters[0].stages.atk,2);
  const clear=fixture(429,{slow:true});clear.state.fighters[1].effects=[{id:44,turns:3,kind:'round'}];
  assert.equal(stepBattle(clear.state,[3,3],clear.data).fighters[1].effects.length,0);
  const boss=fixture(429,{slow:true,boss:1});boss.state.fighters[1].effects=[{id:44,turns:3,kind:'round'}];
  assert.equal(stepBattle(boss.state,[3,3],boss.data).fighters[1].effects.length,1);
});

test('every model variant preserves clone independence and replays exported assumptions without the live catalog',()=>{
  for(const row of rows){
    const x=fixture(Number(row.id.split(':')[1]));let state=x.state;const actions=[];
    for(let i=0;i<10&&!state.result;i++){
      // PP-draining souls (#29) can empty a planned move; fall back to the first legal action for that side.
      const planned=i%3===0?[1,1]:i%3===1?[3,3]:[{type:'item',item:'hp'},4];
      const action=planned.map((a,side)=>typeof a==='number'&&!legalActions(state,side).includes(a)?legalActions(state,side)[0]:a);
      const before=structuredClone(state),next=stepBattle(state,action,x.data);actions.push(action);
      assert.deepEqual(state,before);assert.deepEqual(next,stepBattle(state,action,x.data,structuredClone));state=next;
      const copied=cloneBattleState(state);assert.deepEqual(copied,structuredClone(state));copied.fighters[0].hp=0;assert.notEqual(state.fighters[0].hp,0);
    }
    const saved=JSON.parse(JSON.stringify(makeBattleRecord(x.initial,actions,state,x.data)));
    assert.deepEqual(replayBattleRecord(saved,{...x.data,soulCatalog:null}),state);
    assert.ok(saved.battle.limitations.some(l=>l.warnings.some(w=>w.includes('模型')||w.includes('约定'))));
  }
  const coverage=soulCoverage(catalog);assert.equal(coverage.modelVariants,report.modelVariants);assert.equal(coverage.supportedVariants,0);
});

test('model souls retain exact strategy, fallback, metadata and real Worker partition reproducibility',async()=>{
  const x=fixture(413),y=fixture(392);
  x.data.monsters[1]=y.data.monsters[0];x.initial.fighters[1]=y.initial.fighters[0];
  x.state=createBattle(x.initial,x.data);x.state.round=8;
  const options={samples:1,seed:7,iterations:60,approximate:true},before=structuredClone(x.state);
  const direct=await analyzeStrategy(x.state,x.data,options),cloned=await analyzeStrategy(x.state,x.data,{...options,clone:structuredClone});
  assert.deepEqual(direct,cloned);assert.deepEqual(x.state,before);assert.equal(direct.approximate,false);assert.ok(direct.souls.every(s=>s.mode==='model'&&s.assumptions.length));
  const actions=[legalActions(x.state,0),legalActions(x.state,1)],chunks=partitionCells(actions[0].length,actions[1].length,2),workers=[];
  try{
    const parts=await Promise.all(chunks.map((pairs,id)=>new Promise((resolve,reject)=>{
      const w=new Worker(new URL('./strategy-worker.mjs',import.meta.url));workers.push(w);w.on('error',reject);
      w.on('message',m=>{if(m.ready)w.postMessage({id,state:x.state,data:compactData(x.state,x.data),options,pairs});else if(m.error)reject(Error(m.error));else if(m.partial)resolve(m.partial);});
    })));
    assert.deepEqual(assembleStrategy(x.state,actions,mergeCells(actions,parts),options),direct);
  }finally{await Promise.all(workers.map(w=>w.terminate()));}
});
