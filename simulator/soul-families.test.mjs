import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {compileSoulText, compatibleDescriptions} from './souls/compile.mjs';
import {buildSoulCatalog} from './souls/catalog.mjs';
import {soulCoverage} from './audit-souls.mjs';
import {createBattle, stepBattle, cloneBattleState} from './engine.mjs';
import {makeBattleRecord, replayBattleRecord} from './records.mjs';
import {traitBlocks} from './traits/index.mjs';
import {analyzeStrategy} from './strategy.mjs';

const snapshot=JSON.parse(fs.readFileSync(new URL('../docs/soul-coverage.json',import.meta.url),'utf8'));
const byIcon=new Map();
for(const row of snapshot.supported){
  const id=Number(row.id.split(':')[1]);
  if(!byIcon.has(id))byIcon.set(id,{Id:id,tips:row.description,petId:[]});
  byIcon.get(id).petId.push(row.monsterId);
}
const catalog=buildSoulCatalog([...byIcon.values()],[]);

function fixture(entry, {gender, hp, seed=11}={}) {
  const stats={hp:1000,atk:100,def:100,spAtk:100,spDef:100,spd:100};
  const moves=[1,2,3,4].map(ID=>({ID,Name:'技能'+ID,Type:1,Category:ID===1?1:4,Power:ID===1?40:0,MaxPP:20,Accuracy:100,MustHit:1,Priority:0,CritRate:0,
    SideEffect:ID===2?[11,5]:[],SideEffectArg:ID===2?[100,0,100,-1]:[]}));
  const data={moves,effects:[],types:[{id:1,en:['normal']}],relations:[{type:'normal',Opponent:[{type:'normal',multiple:1}]}],
    monsters:[entry.monsterId,1].map(ID=>({ID,DefName:String(ID),Type:1,stats,regularMoveIds:[1,2,3,4],fifthMoveIds:[]})),soulCatalog:catalog};
  const initial={seed,fighters:[{monsterId:entry.monsterId,stats,moveIds:[1,2,3,4],soul:{mode:'complete',id:entry.id}},
    {monsterId:1,stats:{...stats,spd:50},moveIds:[1,2,3,4],soul:{mode:'off'},...(gender?{gender}:{})}]};
  // Only override HP when asked: a panel-bonus soul starts at its raised max HP, and replay rebuilds from `initial`.
  const state=createBattle(initial,data);if(hp!=null)state.fighters[0].hp=hp;
  return {state,initial,data};
}
const entry=id=>snapshot.supported.find(d=>d.id==='effectIcon:'+id);

test('the same mechanism compiles for new ids, pets and numeric parameters without a whitelist',()=>{
  const c=buildSoulCatalog([{Id:9001,petId:[1001,1002],tips:'受到的所有攻击伤害减少23%'}],[]);
  assert.equal(c.definitions.length,2);
  assert.ok(c.definitions.every(d=>d.support==='complete'));
  assert.equal(c.definitions[0].rules[0].pct,-23);
  assert.equal(compileSoulText('回合开始时令对手双防-2').rules[0].stat,'bothDefenses');
  assert.equal(compileSoulText('回合开始时令自身防御、特防+2').rules.length,2);
});

test('whole-source compilation retains conditions and rejects unknown rewards, activation and ambiguous damage scope',()=>{
  // 受到的伤害减少 / 造成的伤害增加 without a range are batch-3 model rules (soul-batch-damage.test.mjs); "所有" stays unsupported.
  for(const text of ['受到所有伤害减少5%',
    '攻击伤害提升2%，受到伤害减少2% 组合加成已激活','满体力时免疫异常状态，免疫能力下降',
    '天生免疫能力下降状态；未知的奖励','回合开始时受到的所有攻击伤害减少10%',
    '回合开始时免疫异常状态','50%概率免疫异常状态','首次登场时恢复300点体力',
    '回合结束时恢复250点体力；累计层数+1','下回合所有技能先制+2']){
    const r=compileSoulText(text);assert.equal(r.supported,false,text);assert.deepEqual(r.rules,[],text);
  }
  const r=compileSoulText('满体力时100%概率免疫异常状态');
  assert.equal(r.rules[0].if[0].compare,'eq');assert.equal(r.rules[0].if[0].percent,100);
  assert.equal(compileSoulText('受到的所有攻击伤害减少101%').supported,false);
  assert.equal(compileSoulText('110%概率打出致命一击').supported,false);
  assert.equal(compileSoulText('回合结束时吸取对手最大体力的1/0').supported,false);
});

test('long text must fully agree; omitted BOSS notes keep primary restrictions and other conditions never disappear',()=>{
  const primary=compileSoulText('免疫能力下降（boss无效）');
  assert.equal(compatibleDescriptions(primary.rules,compileSoulText('常驻效果：\n免疫能力下降').rules),true);
  const raw=[{Id:7,petId:[7],tips:'受到的所有攻击伤害减少20%'}];
  for(const text of ['受到的所有攻击伤害减少10%','限定效果（每场战斗限1次）：\n受到的所有攻击伤害减少20%']){
    const c=buildSoulCatalog(raw,[{id:8,petid:7,effecticonid:7,Desc:text}]);
    assert.equal(c.definitions[0].support,'unsupported');assert.deepEqual(c.definitions[0].rules,[]);
  }
  const hp=compileSoulText('满体力时免疫能力下降');
  assert.equal(compatibleDescriptions(hp.rules,compileSoulText('免疫能力下降').rules),false);
  const timed=compileSoulText('回合结束效果：\n恢复250点体力');
  assert.equal(timed.supported,true);assert.equal(timed.rules[0].hook,'turnEnd');
});

test('gender-dependent variants are exclusive and evaluate the attacker gender; unknown input is visible',()=>{
  const male=fixture(entry(23),{gender:'male'}),female=fixture(entry(23),{gender:'female'}),unknown=fixture(entry(23));
  const m=stepBattle(male.state,[3,1],male.data),f=stepBattle(female.state,[3,1],female.data);
  const base=1000-f.fighters[0].hp;
  assert.equal(1000-m.fighters[0].hp,Math.floor(base*0.8));
  assert.equal(stepBattle(unknown.state,[3,1],unknown.data).fighters[0].hp,f.fighters[0].hp);
  assert.ok(unknown.state.limitations.some(l=>l.kind==='soul-input'&&l.warnings[0].includes('性别')));
  const upgraded=fixture(entry(24),{gender:'male'});
  assert.equal(1000-stepBattle(upgraded.state,[3,1],upgraded.data).fighters[0].hp,Math.floor(base*0.75));
  assert.equal(upgraded.state.fighters[0].traits.length,1);
  assert.equal(makeBattleRecord(male.initial,[],male.state,male.data).initial.fighters[1].gender,'male');
});

test('full-HP immunity switches off after HP loss and keeps separate status/stage immunity',()=>{
  const x=fixture(entry(28));
  assert.equal(traitBlocks(x.state.fighters[0],x.state.fighters[1],x.state,'status',1),true);
  assert.equal(traitBlocks(x.state.fighters[0],x.state.fighters[1],x.state,'statDown'),true);
  const guarded=stepBattle(x.state,[3,2],x.data);
  assert.equal(guarded.fighters[0].statuses.length,0);assert.equal(guarded.fighters[0].stages.atk,0);
  const lost=fixture(entry(28),{hp:999});
  assert.equal(traitBlocks(lost.state.fighters[0],lost.state.fighters[1],lost.state,'status',1),false);
  const open=stepBattle(lost.state,[3,2],lost.data);
  assert.ok(open.fighters[0].statuses.some(s=>s.id===1));assert.equal(open.fighters[0].stages.atk,-1);
  const onlyStatus=fixture(entry(26));
  const status=stepBattle(onlyStatus.state,[3,2],onlyStatus.data);
  assert.equal(status.fighters[0].statuses.length,0);assert.equal(status.fighters[0].stages.atk,-1);
});

test('attack-status patterns require attack skills and preserve probability across seeded battles',()=>{
  let triggered=0;
  for(let seed=1;seed<=400;seed++){
    const x=fixture(entry(73),{seed});
    const next=stepBattle(x.state,[1,3],x.data);
    if(next.fighters[1].statuses.some(s=>s.id===3))triggered++;
    if(seed===1){
      assert.deepEqual(next,stepBattle(x.state,[1,3],x.data));
      assert.equal(stepBattle(x.state,[3,3],x.data).fighters[1].statuses.length,0);
      assert.equal(stepBattle(x.state,[{type:'item',item:'hp'},3],x.data).fighters[1].statuses.length,0);
    }
  }
  assert.ok(triggered>5&&triggered<50,`6% model: ${triggered}/400`);
  const bleed=fixture(entry(66));
  assert.equal(bleed.state.fighters[0].traits[0].status,'流血');
});

test('critical-chance pattern uses one maximum probability, not a second roll layered on the base chance',()=>{
  let critical=0;
  for(let seed=1;seed<=2000;seed++){
    const x=fixture(entry(328),{seed});
    if(stepBattle(x.state,[1,3],x.data).events.some(e=>e.crit))critical++;
  }
  assert.ok(critical>540&&critical<660,`30% model: ${critical}/2000`);
});

test('timed drains restore actual HP lost and preserve stat-up and BOSS conditions',()=>{
  const flat=fixture(entry(411),{hp:700});flat.state.fighters[1].hp=80;
  const end=stepBattle(flat.state,[3,3],flat.data);
  assert.equal(end.fighters[0].hp,780);assert.equal(end.fighters[1].hp,0);assert.equal(end.result,'A');
  const conditional=fixture(entry(573),{hp:500});
  conditional.state.fighters[1].stages.atk=1;
  assert.equal(stepBattle(conditional.state,[3,3],conditional.data).fighters[0].hp,500);
  conditional.state.fighters[1].stages.atk=0;
  assert.equal(stepBattle(conditional.state,[3,3],conditional.data).fighters[0].hp,833);
  const initial={...conditional.initial,boss:1};const state=createBattle(initial,conditional.data);state.fighters[0].hp=500;
  assert.equal(stepBattle(state,[3,3],conditional.data).fighters[0].hp,500);
});

test('coverage snapshot includes only fully supported variants and each survives clone/ten-round/JSON replay checks',()=>{
  const report=soulCoverage(catalog);
  assert.equal(report.supportedPets,snapshot.supportedPets);assert.equal(report.supportedVariants,snapshot.supportedVariants);
  assert.equal(report.calibratedVariants,0);
  for(const entry of snapshot.supported){
    const x=fixture(entry,{gender:'male'});let state=x.state;const actions=[];
    for(let turn=0;turn<10&&!state.result;turn++){
      const action=turn%3===0?[1,3]:turn%3===1?[3,3]:[{type:'item',item:'hp'},{type:'item',item:'pp'}];
      const before=structuredClone(state);state=stepBattle(state,action,x.data);actions.push(action);
      assert.deepEqual(cloneBattleState(state),structuredClone(state));
      assert.deepEqual(stepBattle(before,action,x.data,structuredClone),state);
      for(const f of state.fighters){assert.ok(Number.isFinite(f.hp)&&f.hp>=0&&f.hp<=f.maxHp);assert.ok(Object.values(f.stages).every(Number.isFinite));assert.ok(f.moves.every(m=>Number.isInteger(m.pp)&&m.pp>=0));}
    }
    const record=JSON.parse(JSON.stringify(makeBattleRecord(x.initial,actions,state,x.data)));
    assert.deepEqual(replayBattleRecord(record,{...x.data,soulCatalog:null}),state,entry.description);
    assert.ok(state.result);
  }
});

test('expanded soul strategy stays reproducible with snapshot data and explicit approximate fallback',async()=>{
  const x=fixture(entry(24),{gender:'male'});x.state.round=8;
  const before=structuredClone(x.state),options={samples:1,seed:22,iterations:60};
  const a=await analyzeStrategy(x.state,x.data,options),b=await analyzeStrategy(x.state,x.data,{...options,clone:structuredClone,approximate:true});
  assert.deepEqual(a.cells,b.cells);assert.deepEqual(a.matrix,b.matrix);assert.equal(b.approximate,false);
  assert.equal(a.souls[0].id,'effectIcon:24');assert.deepEqual(before,x.state);
});
