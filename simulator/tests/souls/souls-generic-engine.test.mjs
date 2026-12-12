// Consolidated test suite: soul-batch-two.test.mjs, soul-batch-engine.test.mjs, soul-batch-windows.test.mjs, soul-batches-combined.test.mjs, soul-batch-stat-bonus.test.mjs, soul-batch-37.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Worker} from 'node:worker_threads';
import {compileSoulText, compatibleDescriptions} from '../../souls/compile.mjs';
import {buildSoulCatalog} from '../../souls/catalog.mjs';
import {soulCoverage} from '../../audit-souls.mjs';
import {createBattle, stepBattle, cloneBattleState, battleRandom, attackStat, addBarrier} from '../../engine.mjs';
import {makeBattleRecord, replayBattleRecord} from '../../records.mjs';
import {analyzeStrategy, legalActions, partitionCells, compactData, assembleStrategy, mergeCells, expectedDamage} from '../../strategy.mjs';
import {validateTraits, traitApprox, HOOKS} from '../../traits/index.mjs';
import {WINDOW_CONVENTION} from '../../souls/grammar-windows.mjs';
import {loadSoulData} from '../../data.mjs';

describe('soul-batch-two', () => {
const report=JSON.parse(fs.readFileSync(new URL('../../../docs/soul-coverage.json',import.meta.url),'utf8'));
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

test('opponent item grants first-strike right; miss counts as acted-first while control skips action flow',()=>{
  const item=fixture(392,{slow:true});assert.equal(pink(stepBattle(item.state,[3,{type:'item',item:'hp'}],item.data)),0);
  // 对手未命中属于已进入出手流程（先出手），后手方仍算后出手 -> 触发 392 粉伤
  const missed=fixture(392,{slow:true});
  Object.assign(missed.data.moves[0],{Accuracy:0,MustHit:0});
  assert.equal(pink(stepBattle(missed.state,[3,1],missed.data)),1);
  // 时点一览 §4：对手获先手权但被害怕控住跳过出手流程（未实际先出手），后手方不满足后出手条件 -> 不触发 392 粉伤
  const controlled=fixture(392,{slow:true});
  controlled.state.fighters[1].statuses=[{id:7,turns:2}];
  assert.equal(pink(stepBattle(controlled.state,[3,1],controlled.data)),0);
});

test('a defeated actor cannot execute its pending ordered effect, and beforeSkill fear triggers before lethal damage',()=>{
  const x=fixture(392,{slow:true});x.state.fighters[0].hp=1;
  const next=stepBattle(x.state,[3,1],x.data);assert.equal(next.result,'B');assert.equal(pink(next),0);
  const recoil=fixture(392,{slow:true});recoil.state.fighters[0].hp=1;
  Object.assign(recoil.data.moves[0],{SideEffect:[6],SideEffectArg:[1]});
  const dead=stepBattle(recoil.state,[1,3],recoil.data);assert.equal(dead.result,'B');assert.equal(pink(dead),0);
  // 时点一览 §5.1 + 华尔兹原文：魂印「先出手时 100% 使对手害怕」在命中前（beforeSkill）结算，早于本次攻击造成致死伤害，且未命中时也触发
  const raw=buildSoulCatalog([{Id:2,petId:[3032],tips:'先出手时100%使对手害怕'}],[]);
  const y=fixture(392);y.data.soulCatalog=raw;y.initial.fighters[0].soul.id='effectIcon:2';y.state=createBattle(y.initial,y.data);y.state.fighters[1].hp=1;
  const killed=stepBattle(y.state,[1,3],y.data);assert.equal(killed.fighters[1].statuses.length,1);
  const missCase=fixture(392);missCase.data.soulCatalog=raw;missCase.initial.fighters[0].soul.id='effectIcon:2';
  Object.assign(missCase.data.moves[0],{Accuracy:0,MustHit:0});
  missCase.state=createBattle(missCase.initial,missCase.data);
  const missed=stepBattle(missCase.state,[1,3],missCase.data);assert.equal(missed.fighters[1].statuses.some(s=>s.id===7),true);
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
      const w=new Worker(new URL('../../strategy-worker.mjs',import.meta.url));workers.push(w);w.on('error',reject);
      w.on('message',m=>{if(m.ready)w.postMessage({id,state:x.state,data:compactData(x.state,x.data),options,pairs});else if(m.error)reject(Error(m.error));else if(m.partial)resolve(m.partial);});
    })));
    assert.deepEqual(assembleStrategy(x.state,actions,mergeCells(actions,parts),options),direct);
  }finally{await Promise.all(workers.map(w=>w.terminate()));}
});
});

describe('soul-batch-engine', () => {
// Batch 5: engine mechanisms (rebirth, lethal survival, no-damage turns, heal block, timed shield, forced-crit chain,
// stat-up counting, skill lockout, spirit damage formula, power edits). See docs/soul-batch-engine.md.

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const STATUS_MOVE_PINK = {SideEffect: [29], SideEffectArg: [100]};

function makeData(moveOverrides = {}, catalog = null) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0, Type: 1, MaxPP: 40, Accuracy: 100, MustHit: 1,
    Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [], ...(ID === 4 ? STATUS_MOVE_PINK : {}), ...(moveOverrides[ID] ?? {}),
  }));
  return {
    moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [1, 2].map(ID => ({ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []})),
    soulCatalog: catalog,
  };
}

// side 0 is faster by default. `souls` are description strings compiled through the real catalog; `traits` are raw nodes.
function lab({souls = [null, null], traits = [null, null], stats = [{}, {}], hp = [null, null], moves = {}, seed = 1, boss, spd = [150, 100], maxRounds = 12} = {}) {
  const rows = souls.map((tips, i) => tips && {Id: 9001 + i, petId: [i + 1], tips});
  const catalog = buildSoulCatalog(rows.filter(Boolean), []);
  for (const def of catalog.definitions) assert.equal(def.support, 'model', `${def.description}: ${def.reason}`);
  const data = makeData(moves, catalog);
  const fighters = [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4], stats: {...BASE, spd: spd[i], ...stats[i]},
    ...(souls[i] ? {soul: {mode: 'model', id: `effectIcon:${9001 + i}`}} : {}),
    ...(traits[i] ? {traits: traits[i]} : {}),
  }));
  const initial = {seed, maxRounds, fighters, ...(boss != null ? {boss} : {})};
  const state = createBattle(initial, data);
  hp.forEach((value, i) => { if (value != null) state.fighters[i].hp = value; });
  return {data, initial, state};
}
const texts = state => state.events.map(e => e.text);
const REBIRTH_TEXT = '100%重生一次,重生时清除敌我双方的能力上升和下降状态';
const hasLog = (state, part) => texts(state).some(t => t.includes(part));

// ---------------------------------------------------------------------------------------------------------------
// Grammar
// ---------------------------------------------------------------------------------------------------------------
const UNLOCKED = [
  ['受到致死攻击时50%概率重生，重生同时清除双方能力提升、下降状态', 'rebirth-on-ko'],
  ['100%重生一次，重生时清除敌我双方的能力上升和下降状态', 'rebirth-on-ko'],
  ['100%重生一次,重生时清除敌我双方的能力上升和下降状态,重生后2回合内所有技能威力提升50%', 'rebirth-on-ko'],
  ['受到致死攻击时若对手体力不足1/4残留1点体力（boss无效）', 'survive-lethal-hit'],
  ['出战时，若首回合受到致命伤害则保留1点体力', 'survive-lethal-hit'],
  ['若回合内没有受到伤害，则恢复100点体力', 'no-damage-this-turn'],
  ['若本回合没有受到伤害，则下回合受到的伤害减少100点', 'no-damage-this-turn'],
  ['首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。', 'timed-shield'],
  ['登场后,第一次攻击必定致命一击;若攻击技能未造成致命一击或未造成伤害则下回合必定致命一击;', 'forced-crit-chain'],
  ['自身每处于一种能力提升状态则附加50点固定伤害,若未触发则每回合{吸取}对手200点{体力}', 'stat-up-count-scaling'],
  ['若每回合对手先出手，则50%使对手技能失效 （boss无效）', 'skill-disable'],
  ['若对手处于烧伤状态，则对手释放的所有属性技能失效', 'skill-disable'],
  ['5%概率令对手属性技能失效', 'skill-disable'],
  ['造成伤害的30%恢复自身体力;50%概率使对手的属性技能失效（boss无效）', 'skill-disable'],
  ['在战斗中 攻击和特攻等于其中较高的一项；|登场3回合内无视对手的防御和特防能力提升状态', 'spirit-damage-formula'],
  ['在战斗中 攻击和特攻等于其中较高的一项', 'spirit-damage-formula'],
  ['回合开始时,若对方血量高于自身,则本回合内自身技能威力提升30%,对方技能威力下降20%(BOSS无效)', 'power-modifier'],
  // Synthetic variants of the same grammar (no catalog entry has these exact words).
  ['先出手时对手本回合无法通过自身技能恢复自身体力（boss无效）', 'heal-block'],
  ['攻击技能随机附加15~35点威力', 'power-modifier'],
  ['首次上场,对手当回合技能失效', 'skill-disable'],
  ['登场时获得80点护罩，持续2回合', 'timed-shield'],
  ['受到致命伤害时有2次机会残留1点体力', 'survive-lethal-hit'],
  ['受到致命伤害时保留1点体力', 'survive-lethal-hit'],
];

test('batch-5 grammar compiles to parameterised, validated rules carrying explicit conventions', () => {
  for (const [text, family] of UNLOCKED) {
    const out = compileSoulText(text);
    assert.equal(out.supported, true, text);
    assert.ok(out.families.includes(family), `${text} -> ${out.families}`);
    assert.ok(out.assumptions.length > 0, `${text} must carry its conventions (support: model)`);
    validateTraits(out.rules);
    assert.deepEqual(JSON.parse(JSON.stringify(out.rules)), out.rules);
  }
  assert.equal(compileSoulText('30%概率重生').supported, false); // only the documented wordings; no silent paraphrase
  assert.equal(compileSoulText('受到致死攻击时25%概率重生，重生同时清除双方能力提升、下降状态').rules[0].actions[0].chancePercent, 25);
  assert.equal(compileSoulText('先出手时对手本回合无法通过自身技能恢复自身体力').rules[0].if[0].value, true);
  assert.equal(compileSoulText('受到致命伤害时有3次机会残留1点体力').rules[0].n, 3);
  assert.equal(compileSoulText('若本回合没有受到伤害，则下回合受到的伤害减少37点').rules[0].then[0].actions[0].n, 37);
  assert.equal(compileSoulText('自身每处于一种能力提升状态则附加7点固定伤害,若未触发则每回合吸取对手9点体力').rules[0].perStat, 7);
});

test('BOSS qualifiers are applied clause-locally to the new rules', () => {
  const survive = compileSoulText('受到致死攻击时若对手体力不足1/4残留1点体力（boss无效）');
  assert.deepEqual(survive.rules[0].if, [{op: 'affectedBoss', value: 0}]);
  const mixed = compileSoulText('造成伤害的30%恢复自身体力;50%概率使对手的属性技能失效（boss无效）');
  assert.equal(mixed.rules.length, 2);
  assert.equal(mixed.rules[0].op, 'heal'); // heal clause keeps working against BOSS
  assert.equal(mixed.rules[1].if[0].op, 'affectedBoss');
});

test('keywords stay gated unless a whole clause is modelled; teammate revival and glory-energy layers remain unsupported', () => {
  const still = [
    '自身被击败后有50%概率随机复活出战背包内已被击败的1只精灵（无法复活重生之翼，boss有效）',
    '自身可以储存最多5层神耀能量，神耀能量的层数越多，获得的效果越多',
    '九尾重生',
    '重生后2回合内所有技能威力提升50%',
    '100%重生两次,重生时清除敌我双方的能力上升和下降状态',
    '受到致命伤害时有1次机会残留2点体力',
    '登场后,第一次攻击必定致命一击;若攻击技能未造成致命一击则下回合必定致命一击;',
  ];
  for (const text of still) assert.equal(compileSoulText(text).supported, false, text);
  // Existing batches are untouched: gated words outside an engine clause are still refused.
  for (const text of ['首次登场时攻击+1', '下回合攻击+1', '当回合免疫异常状态', '回合内攻击+1', '组合加成：攻击+1', '获得5层护盾'])
    assert.equal(compileSoulText(text).supported, false, text);
});

test('catalog marks every batch-5 entry as model with its conventions and keeps the rest unsupported', () => {
  const rows = UNLOCKED.map(([tips], i) => ({Id: 9100 + i, petId: [900 + i], tips}));
  const catalog = buildSoulCatalog(rows, []);
  for (const def of catalog.definitions) {
    assert.equal(def.support, 'model', def.description);
    assert.ok(def.assumptions.length > 0);
    assert.equal(def.calibrated, false);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Rebirth
// ---------------------------------------------------------------------------------------------------------------
test('rebirth restores full HP once, clears both sides stat stages, keeps statuses and ends the battle on the second fall', () => {
  const x = lab({souls: [null, REBIRTH_TEXT], hp: [null, 1]});
  x.state.fighters[0].stages.atk = 2; x.state.fighters[0].stages.spd = -1;
  x.state.fighters[1].stages.def = 3; x.state.fighters[1].statuses = [{id: 5, turns: 3}];
  x.state.fighters[1].stages.spDef = -2;
  const next = stepBattle(x.state, [1, 3], x.data);
  assert.equal(next.result, null);
  assert.equal(next.fighters[1].hp, 1000);
  for (const f of next.fighters) assert.ok(Object.values(f.stages).every(v => v === 0));
  assert.equal(next.fighters[1].statuses.length, 1); // statuses are outside the documented clearing
  assert.ok(hasLog(next, '重生'));
  next.fighters[1].hp = 1;
  const second = stepBattle(next, [1, 3], x.data);
  assert.equal(second.fighters[1].hp, 0);
  assert.equal(second.result, 'A');
});

test('probabilistic rebirth uses the battle rng: same seed same outcome, about the stated rate, nothing consumed on failure', () => {
  let reborn = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const x = lab({souls: [null, '受到致死攻击时50%概率重生，重生同时清除双方能力提升、下降状态'], hp: [null, 1], seed});
    const a = stepBattle(x.state, [1, 3], x.data);
    assert.deepEqual(a, stepBattle(x.state, [1, 3], x.data));
    if (a.result === null) reborn++; else assert.equal(a.result, 'A');
  }
  assert.ok(reborn > 110 && reborn < 190, String(reborn));
});

test('skill endure (68) and shields resolve before rebirth; recoil death and multi-hit interact predictably', () => {
  const endure = lab({souls: [null, REBIRTH_TEXT], hp: [null, 5]});
  endure.state.fighters[1].effects = [{id: 68, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'incoming', endure: true}}];
  const kept = stepBattle(endure.state, [1, 3], endure.data);
  assert.equal(kept.fighters[1].hp, 1); assert.ok(!hasLog(kept, '重生'));
  const shielded = lab({souls: [null, REBIRTH_TEXT], hp: [null, 5]});
  shielded.state.fighters[1].shield = 9999;
  const absorbed = stepBattle(shielded.state, [1, 3], shielded.data);
  assert.equal(absorbed.fighters[1].hp, 5); assert.ok(!hasLog(absorbed, '重生'));
  // The attacker's own recoil death can also be reborn (any lethal source).
  const recoil = lab({souls: [REBIRTH_TEXT, null], hp: [1, null], moves: {1: {SideEffect: [6], SideEffectArg: [1]}}});
  const survived = stepBattle(recoil.state, [1, 3], recoil.data);
  assert.equal(survived.result, null); assert.equal(survived.fighters[0].hp, 1000);
  // Status damage is a lethal source too (any source triggers rebirth).
  const dot = lab({souls: [null, REBIRTH_TEXT], hp: [null, 1]});
  dot.state.fighters[1].statuses = [{id: 3, turns: 3}];
  const burned = stepBattle(dot.state, [3, 3], dot.data);
  assert.equal(burned.result, null); assert.ok(burned.fighters[1].hp > 900);
  // Multi-hit: the remaining hits do not land on the reborn target.
  const multi = lab({souls: [null, REBIRTH_TEXT], hp: [null, 1], moves: {1: {AtkNum: 3}}});
  const m = stepBattle(multi.state, [1, 3], multi.data);
  assert.equal(m.fighters[1].hp, 1000);
  assert.equal(texts(m).filter(t => t.includes('段）')).length, 1);
});

test('rebirth ignores BOSS mode unless the clause says so', () => {
  const plain = lab({souls: [null, REBIRTH_TEXT], hp: [null, 1], boss: 1});
  assert.equal(stepBattle(plain.state, [1, 3], plain.data).result, null);
  const gated = lab({souls: [null, REBIRTH_TEXT + '（BOSS无效）'], hp: [null, 1], boss: 1});
  assert.equal(stepBattle(gated.state, [1, 3], gated.data).result, 'A');
  const off = lab({souls: [null, REBIRTH_TEXT + '（BOSS无效）'], hp: [null, 1], boss: 0});
  assert.equal(stepBattle(off.state, [1, 3], off.data).result, null);
});

test('rebirth power window: the rebirth round\'s remainder is plain; the next 2 full rounds get 50 percent more power', () => {
  // #34: reborn before acting in that round → that action is unboosted (REBIRTH_POWER_ASSUMPTION).
  const early = lab({souls: [null, '100%重生一次,重生时清除敌我双方的能力上升和下降状态,重生后2回合内所有技能威力提升50%'], hp: [null, 1], seed: 3});
  const control = cloneBattleState(early.state);
  control.fighters[1].traits = undefined; control.fighters[1].traitState = undefined;
  const reborn = stepBattle(early.state, [1, 1], early.data); // A (faster) kills B; B is reborn and still attacks this round
  assert.equal(reborn.result, null);
  control.fighters[1].hp = 1000;
  const plain = stepBattle(control, [1, 1], early.data);
  const lossA = st => 1000 - st.fighters[0].hp;
  assert.ok(lossA(reborn) > 0);
  assert.equal(lossA(reborn), lossA(plain), 'rebirth-round attack is not boosted');
  // The next round is boosted.
  const next = stepBattle(reborn, [3, 1], early.data), nextPlain = stepBattle(plain, [3, 1], early.data);
  assert.ok(reborn.fighters[0].hp - next.fighters[0].hp > (plain.fighters[0].hp - nextPlain.fighters[0].hp) * 1.3);
});

test('rebirth power window: three rounds counting from the fall, 50 percent more power then back to normal', () => {
  const x = lab({souls: [null, '100%重生一次,重生时清除敌我双方的能力上升和下降状态,重生后2回合内所有技能威力提升50%'], hp: [null, 1], seed: 3});
  let state = stepBattle(x.state, [3, 3], x.data); // A waits with a status move; B is not hurt: no rebirth yet
  assert.equal(state.fighters[1].hp, 1);
  state = stepBattle(state, [1, 3], x.data); // A kills B, B is reborn
  assert.equal(state.result, null);
  const ratios = [];
  for (let round = 0; round < 3; round++) { // rebirth round (remainder) + 2 full rounds: the third full round here is plain
    const control = cloneBattleState(state);
    control.fighters[1].traits = undefined; control.fighters[1].traitState = undefined;
    const withWindow = stepBattle(state, [3, 1], x.data);
    const without = stepBattle(control, [3, 1], x.data);
    ratios.push([1000 - withWindow.fighters[0].hp, 1000 - without.fighters[0].hp]);
    state = withWindow; state.fighters[0].hp = 1000;
  }
  assert.ok(ratios[0][0] > ratios[0][1] * 1.3, JSON.stringify(ratios));
  assert.ok(ratios[1][0] > ratios[1][1] * 1.3, JSON.stringify(ratios));
  assert.equal(ratios[2][0], ratios[2][1], JSON.stringify(ratios));
});

// ---------------------------------------------------------------------------------------------------------------
// Survive lethal
// ---------------------------------------------------------------------------------------------------------------
test('lethal survival leaves 1 HP after shields and skill endure; counted wording limits the number of saves', () => {
  const once = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 20]});
  // Parsing uses the exact catalog wording; this synthetic count wording is validated through the node form too.
  const saved = stepBattle(once.state, [1, 3], once.data);
  assert.equal(saved.fighters[1].hp, 1); assert.equal(saved.result, null); assert.ok(hasLog(saved, '保留 1 点体力'));
  const dead = stepBattle(saved, [1, 3], once.data);
  assert.equal(dead.fighters[1].hp, 0); assert.equal(dead.result, 'A');
  // Shield absorbs some, remainder is still lethal -> saved. Full absorption -> no trigger and no charge used.
  const partial = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 20]});
  partial.state.fighters[1].shield = 10;
  assert.equal(stepBattle(partial.state, [1, 3], partial.data).fighters[1].hp, 1);
  const full = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 20]});
  full.state.fighters[1].shield = 9999;
  const kept = stepBattle(full.state, [1, 3], full.data);
  assert.equal(kept.fighters[1].hp, 20); assert.ok(!hasLog(kept, '保留'));
  const after = stepBattle({...kept, fighters: kept.fighters.map((f, i) => i === 1 ? {...f, shield: 0} : f)}, [1, 3], full.data);
  assert.equal(after.fighters[1].hp, 1); // the charge was still available
});

test('lethal survival does not stop fixed damage, recoil or status damage; a deeper skill endure is respected', () => {
  const dot = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 1]});
  dot.state.fighters[1].statuses = [{id: 3, turns: 3}];
  assert.equal(stepBattle(dot.state, [3, 3], dot.data).fighters[1].hp, 0);
  const pink = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 50]});
  assert.equal(stepBattle(pink.state, [4, 3], pink.data).fighters[1].hp, 0);
  const deeper = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 50]});
  deeper.state.fighters[1].effects = [{id: 506, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'incoming', endure: 30}}];
  const out = stepBattle(deeper.state, [1, 3], deeper.data);
  assert.equal(out.fighters[1].hp, 30);
});

// 2026-11-05: multi-hit is one damage formula ×N (official note L99), resolved as one strike.
test('survival treats a multi-hit attack as one strike (unlimited and counted both save it once)', () => {
  const unlimited = lab({souls: [null, '受到致死攻击时若对手体力不足1/4残留1点体力'], hp: [150, 20], moves: {1: {AtkNum: 3}}});
  const a = stepBattle(unlimited.state, [1, 3], unlimited.data);
  assert.equal(a.fighters[1].hp, 1); assert.equal(a.result, null);
  assert.equal(texts(a).filter(t => t.includes('保留 1 点体力')).length, 1);
  const healthy = lab({souls: [null, '受到致死攻击时若对手体力不足1/4残留1点体力'], hp: [900, 20]});
  assert.equal(stepBattle(healthy.state, [1, 3], healthy.data).fighters[1].hp, 0); // foe not below a quarter
  const bossOff = lab({souls: [null, '受到致死攻击时若对手体力不足1/4残留1点体力（boss无效）'], hp: [150, 20], boss: 1});
  assert.equal(stepBattle(bossOff.state, [1, 3], bossOff.data).fighters[1].hp, 0);
  const counted = lab({souls: [null, '受到致命伤害时有1次机会残留1点体力'], hp: [null, 20], moves: {1: {AtkNum: 3}}});
  assert.equal(stepBattle(counted.state, [1, 3], counted.data).fighters[1].hp, 1);
});

test('first-turn survival only protects round one', () => {
  const x = lab({souls: [null, '出战时，若首回合受到致命伤害则保留1点体力'], hp: [null, 20]});
  assert.equal(stepBattle(x.state, [1, 3], x.data).fighters[1].hp, 1);
  const late = lab({souls: [null, '出战时，若首回合受到致命伤害则保留1点体力'], hp: [null, 5000]});
  late.state.fighters[1].maxHp = 5000;
  let state = stepBattle(late.state, [3, 3], late.data);
  state.fighters[1].hp = 20;
  assert.equal(stepBattle(state, [1, 3], late.data).fighters[1].hp, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// No-damage turns
// ---------------------------------------------------------------------------------------------------------------
test('an undamaged round heals at turn end; any HP loss (attack, fixed, status) cancels it; a fully absorbed hit does not count', () => {
  const text = '若回合内没有受到伤害，则恢复100点体力';
  const calm = lab({souls: [null, text], hp: [null, 500]});
  assert.equal(stepBattle(calm.state, [3, 3], calm.data).fighters[1].hp, 600);
  const hit = lab({souls: [null, text], hp: [null, 500]});
  const struck = stepBattle(hit.state, [1, 3], hit.data);
  assert.ok(struck.fighters[1].hp < 500);
  const pink = lab({souls: [null, text], hp: [null, 500]});
  assert.equal(stepBattle(pink.state, [4, 3], pink.data).fighters[1].hp, 400);
  const shield = lab({souls: [null, text], hp: [null, 500]});
  shield.state.fighters[1].shield = 9999;
  assert.equal(stepBattle(shield.state, [1, 3], shield.data).fighters[1].hp, 600);
  const poison = lab({souls: [null, text], hp: [null, 500]});
  poison.state.fighters[1].statuses = [{id: 3, turns: 3}];
  assert.ok(stepBattle(poison.state, [3, 3], poison.data).fighters[1].hp < 500);
  // The mark is per round: damage in round 1 does not block round 2's heal.
  const later = stepBattle(hit.state, [1, 3], hit.data);
  later.fighters[1].hp = 500;
  assert.equal(stepBattle(later, [3, 3], hit.data).fighters[1].hp, 600);
});

test('flat damage reduction arms next round after an undamaged round and re-arms while rounds stay undamaged', () => {
  const text = '若本回合没有受到伤害，则下回合受到的伤害减少100点';
  const x = lab({souls: [null, text], stats: [{atk: 400}, {}]});
  const damageOf = (state, action, data) => 1000 - stepBattle(state, action, data).fighters[1].hp;
  const control = lab({stats: [{atk: 400}, {}]});
  const base = damageOf(control.state, [1, 3], control.data);
  assert.ok(base > 150);
  assert.equal(damageOf(x.state, [1, 3], x.data), base); // round 1 is unprotected: the condition is evaluated at its end
  const calm = stepBattle(x.state, [3, 3], x.data); // undamaged round arms round 2
  const armed = stepBattle(calm, [1, 3], x.data);
  const ref = lab({stats: [{atk: 400}, {}]}); const refCalm = stepBattle(ref.state, [3, 3], ref.data);
  const unarmed = stepBattle(refCalm, [1, 3], ref.data);
  assert.equal(1000 - armed.fighters[1].hp, 1000 - unarmed.fighters[1].hp - 100);
  // Round 2 was damaged: round 3 is not protected.
  const third = stepBattle(armed, [1, 3], x.data), thirdRef = stepBattle(unarmed, [1, 3], ref.data);
  assert.equal(third.fighters[1].hp - armed.fighters[1].hp, thirdRef.fighters[1].hp - unarmed.fighters[1].hp);
  // Multi-hit: one strike ×N, so the flat reduction applies once to the total (2026-11-05, official note L99).
  const multi = lab({souls: [null, text], stats: [{atk: 400}, {}], moves: {1: {AtkNum: 2}}});
  const mCalm = stepBattle(multi.state, [3, 3], multi.data);
  const mRef = lab({stats: [{atk: 400}, {}], moves: {1: {AtkNum: 2}}}); const mRefCalm = stepBattle(mRef.state, [3, 3], mRef.data);
  const mHit = stepBattle(mCalm, [1, 3], multi.data), mRefHit = stepBattle(mRefCalm, [1, 3], mRef.data);
  assert.equal(1000 - mHit.fighters[1].hp, 1000 - mRefHit.fighters[1].hp - 100);
});

// ---------------------------------------------------------------------------------------------------------------
// Heal block
// ---------------------------------------------------------------------------------------------------------------
test('heal block stops the foe skill healing for the rest of the round only', () => {
  const heal = {3: {SideEffect: [43], SideEffectArg: [2]}};
  const text = '先出手时对手本回合无法通过自身技能恢复自身体力（boss无效）';
  const x = lab({souls: [text, null], hp: [null, 400], moves: heal});
  const blocked = stepBattle(x.state, [3, 3], x.data);
  assert.equal(blocked.fighters[1].hp, 400); assert.ok(hasLog(blocked, '无法通过技能恢复体力'));
  // Next round A drinks a potion (no skill, so no new block): B heals again.
  const free = stepBattle(blocked, [{type: 'item', item: 'hp'}, 3], x.data);
  assert.equal(free.fighters[1].hp, 900);
  // Slower holder does not trigger "先出手".
  const slow = lab({souls: [text, null], hp: [null, 400], moves: heal, spd: [50, 100]});
  assert.equal(stepBattle(slow.state, [3, 3], slow.data).fighters[1].hp, 900);
  // BOSS-excluded clause, and potions / soul healing are outside the block.
  const boss = lab({souls: [text, null], hp: [null, 400], moves: heal, boss: 1});
  assert.equal(stepBattle(boss.state, [3, 3], boss.data).fighters[1].hp, 900);
  const potion = lab({souls: [text, null], hp: [null, 400], moves: heal});
  assert.equal(stepBattle(potion.state, [3, {type: 'item', item: 'hp'}], potion.data).fighters[1].hp, 650);
  const soulHeal = lab({souls: [text, null], traits: [null, [{hook: 'turnEnd', op: 'heal', flat: 50}]], hp: [null, 400], moves: heal});
  assert.equal(stepBattle(soulHeal.state, [3, 3], soulHeal.data).fighters[1].hp, 450);
  // Lifesteal skills (effect 1) are skill healing too: the blocked holder-foe gains nothing.
  const drain = lab({souls: [text, null], hp: [null, 400], moves: {1: {SideEffect: [1], SideEffectArg: []}}});
  const dr = stepBattle(drain.state, [3, 1], drain.data);
  const unblocked = lab({hp: [null, 400], moves: {1: {SideEffect: [1], SideEffectArg: []}}});
  const fr = stepBattle(unblocked.state, [3, 1], unblocked.data);
  assert.ok(fr.fighters[1].hp > dr.fighters[1].hp);
});

// ---------------------------------------------------------------------------------------------------------------
// Timed shield
// ---------------------------------------------------------------------------------------------------------------
test('a timed shield lasts exactly N rounds, absorbs while it lasts and never refills what was broken', () => {
  const x = lab({souls: ['首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。', null]});
  assert.equal(x.state.fighters[0].shield, 150);
  const r1 = stepBattle(x.state, [3, 3], x.data); assert.equal(r1.fighters[0].shield, 150);
  const r2 = stepBattle(r1, [3, 3], x.data); assert.equal(r2.fighters[0].shield, 150);
  const r3 = stepBattle(r2, [3, 3], x.data); assert.equal(r3.fighters[0].shield, 0);
  assert.equal(Object.keys(r3.fighters[0].traitState ?? {}).filter(k => k.startsWith('tshield')).length, 0);
  // Broken early: nothing comes back, and expiry removes only what is left.
  const hit = stepBattle(x.state, [3, 1], x.data);
  assert.ok(hit.fighters[0].shield < 150);
  assert.equal(hit.fighters[0].hp, 1000);
  // Other shield sources in the pool survive expiry.
  const pool = lab({souls: ['首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。', null]});
  pool.state.fighters[0].shield += 100;
  let s = pool.state; for (let i = 0; i < 3; i++) s = stepBattle(s, [3, 3], pool.data);
  assert.equal(s.fighters[0].shield, 100);
  // Barrier variant and hooked grant: counts from the round it is gained.
  const barrier = lab({souls: ['回合开始时获得80点护罩，持续2回合', null]});
  const b1 = stepBattle(barrier.state, [3, 3], barrier.data), b2 = stepBattle(b1, [3, 3], barrier.data);
  assert.equal(b1.fighters[0].barrier > 0, true); assert.equal(b2.fighters[0].barrier > 0, true);
  const b3 = stepBattle(b2, [3, 3], barrier.data);
  assert.equal(b3.fighters[0].barrier, 80); // re-granted every turn start by the hook, the old one expired
});

// ---------------------------------------------------------------------------------------------------------------
// Forced crit chain
// ---------------------------------------------------------------------------------------------------------------
test('first attack always crits; a crit that deals damage ends the chain, a non-damaging attack re-arms it', () => {
  const text = '登场后,第一次攻击必定致命一击;若攻击技能未造成致命一击或未造成伤害则下回合必定致命一击;';
  let secondCrits = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const x = lab({souls: [text, null], seed});
    const first = stepBattle(x.state, [1, 3], x.data);
    assert.ok(hasLog(first, '打出致命一击'), `seed ${seed}`);
    const second = stepBattle(first, [1, 3], x.data);
    if (texts(second).slice(first.events.length).some(t => t.includes('打出致命一击'))) secondCrits++;
  }
  assert.ok(secondCrits < 20, String(secondCrits)); // natural 1/16 only
  // An attack that does no damage keeps the chain: attack immunity on the foe.
  for (let seed = 1; seed <= 20; seed++) {
    const x = lab({souls: [text, null], seed});
    x.state.fighters[1].attackImmuneHits = 1;
    const first = stepBattle(x.state, [1, 3], x.data);
    assert.equal(first.fighters[1].hp, 1000);
    const second = stepBattle(first, [1, 3], x.data);
    assert.ok(texts(second).slice(first.events.length).some(t => t.includes('打出致命一击')), `seed ${seed}`);
  }
  // Status moves and misses neither consume nor arm; the first real attack still crits.
  const wait = lab({souls: [text, null], seed: 5});
  const calm = stepBattle(wait.state, [3, 3], wait.data);
  assert.ok(hasLog(stepBattle(calm, [1, 3], wait.data), '打出致命一击'));
  const miss = lab({souls: [text, null], seed: 5, moves: {1: {MustHit: 0, Accuracy: 0}}});
  const missed = stepBattle(miss.state, [1, 3], miss.data);
  miss.data.moves[0].Accuracy = 100; miss.data.moves[0].MustHit = 1;
  assert.ok(texts(stepBattle(missed, [1, 3], miss.data)).some(t => t.includes('打出致命一击')));
  // Multi-hit: one crit check for the whole ×N strike (2026-11-05, official note L99).
  const multi = lab({souls: [text, null], seed: 9, moves: {1: {AtkNum: 3}}});
  assert.equal(texts(stepBattle(multi.state, [1, 3], multi.data)).filter(t => t.includes('打出致命一击')).length, 1);
});

// ---------------------------------------------------------------------------------------------------------------
// Stat-up counting
// ---------------------------------------------------------------------------------------------------------------
test('fixed damage scales with the number of boosted stats; with none, the turn-end drain applies instead', () => {
  const text = '自身每处于一种能力提升状态则附加50点固定伤害,若未触发则每回合{吸取}对手200点{体力}';
  const base = lab({souls: [text, null], hp: [500, null]});
  const plain = lab({stats: [{}, {}]});
  const drain = stepBattle(base.state, [3, 3], base.data);
  assert.equal(drain.fighters[1].hp, 800); assert.equal(drain.fighters[0].hp, 700);
  const boosted = lab({souls: [text, null], hp: [500, null]});
  Object.assign(boosted.state.fighters[0].stages, {atk: 1, spd: 2, def: -1, accuracy: 1});
  const ref = lab({});
  const hit = stepBattle(boosted.state, [1, 3], boosted.data);
  const refHit = stepBattle(ref.state, [1, 3], ref.data);
  // Three boosted kinds (atk, spd, accuracy): 150 extra fixed damage; stage-boosted atk changes the red part, so compare via the log.
  assert.ok(texts(hit).some(t => t.includes('受到特性造成的 150 点伤害')), texts(hit).join('|'));
  assert.equal(hit.fighters[0].hp, 500); // boosted: no drain heal
  assert.ok(refHit.fighters[1].hp > 0 && plain.state);
  // Barrier absorbs fixed damage; shield does not.
  const barrier = lab({souls: [text, null]});
  barrier.state.fighters[0].stages.atk = 1; barrier.state.fighters[1].barrier = 30; barrier.state.fighters[1].shield = 0;
  const b = stepBattle(barrier.state, [3, 3], barrier.data);
  assert.equal(b.fighters[1].barrier, 30); // status move: afterAttack does not run, and boosted: no drain
  const bh = stepBattle(barrier.state, [1, 3], barrier.data);
  assert.ok(texts(bh).some(t => t.includes('受到特性造成的 20 点伤害'))); assert.equal(bh.fighters[1].barrier, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// Skill lockout
// ---------------------------------------------------------------------------------------------------------------
test('opponent-first lockout voids every skill the foe uses, at the stated rate, after PP is paid', () => {
  const sure = lab({souls: [null, '若每回合对手先出手，则100%使对手技能失效'], hp: [null, null]});
  const voided = stepBattle(sure.state, [1, 1], sure.data);
  assert.equal(voided.fighters[1].hp, 1000); assert.ok(hasLog(voided, '因对手魂印失效'));
  assert.equal(voided.fighters[0].moves[0].pp, 39); // PP is paid
  assert.ok(voided.fighters[1].hp === 1000 && voided.fighters[0].hp < 1000);
  // Attack skills too, not only attribute skills; the holder itself is unaffected.
  const status = stepBattle(sure.state, [4, 4], sure.data);
  assert.equal(status.fighters[1].hp, 1000); // A's status move is voided
  assert.equal(status.fighters[0].hp, 900); // the holder's own status move lands
  // Holder faster: the condition (foe moved first) is false.
  const fast = lab({souls: [null, '若每回合对手先出手，则100%使对手技能失效'], spd: [50, 100]});
  assert.ok(stepBattle(fast.state, [1, 1], fast.data).fighters[1].hp < 1000);
  // 50 percent rate, BOSS exclusion, determinism.
  let hits = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const x = lab({souls: [null, '若每回合对手先出手，则50%使对手技能失效 （boss无效）'], seed});
    const out = stepBattle(x.state, [1, 3], x.data);
    assert.deepEqual(out, stepBattle(x.state, [1, 3], x.data));
    if (out.fighters[1].hp < 1000) hits++;
  }
  assert.ok(hits > 110 && hits < 190, String(hits));
  const boss = lab({souls: [null, '若每回合对手先出手，则50%使对手技能失效 （boss无效）'], boss: 1});
  assert.ok(stepBattle(boss.state, [1, 3], boss.data).fighters[1].hp < 1000);
});

test('status-skill lockout depends on the foe state and leaves attack skills alone', () => {
  const x = lab({souls: [null, '若对手处于烧伤状态，则对手释放的所有属性技能失效']});
  x.state.fighters[0].statuses = [{id: 3, turns: 3}];
  const blocked = stepBattle(x.state, [4, 3], x.data);
  assert.equal(blocked.fighters[1].hp, 1000);
  const attack = stepBattle(x.state, [1, 3], x.data);
  assert.ok(attack.fighters[1].hp < 1000);
  const healthy = lab({souls: [null, '若对手处于烧伤状态，则对手释放的所有属性技能失效']});
  assert.equal(stepBattle(healthy.state, [4, 3], healthy.data).fighters[1].hp, 900);
  const chance = lab({souls: [null, '100%概率令对手属性技能失效']});
  assert.equal(stepBattle(chance.state, [4, 3], chance.data).fighters[1].hp, 1000);
  assert.ok(stepBattle(chance.state, [1, 3], chance.data).fighters[1].hp < 1000);
  // Order of effects: a voided status move does not trigger its on-use side effects (e.g. effect 29 damage above).
  const first = lab({souls: [null, '首次上场,对手当回合技能失效']});
  const r1 = stepBattle(first.state, [1, 3], first.data);
  assert.equal(r1.fighters[1].hp, 1000);
  assert.ok(stepBattle(r1, [1, 3], first.data).fighters[1].hp < 1000);
});

// ---------------------------------------------------------------------------------------------------------------
// Spirit damage formula
// ---------------------------------------------------------------------------------------------------------------
test('attack and special attack both use the higher panel stat; stages stay per stat and the planner mirrors it', () => {
  const soul = lab({souls: [('在战斗中 攻击和特攻等于其中较高的一项'), null], stats: [{atk: 100, spAtk: 300}, {}]});
  const panel = lab({stats: [{atk: 300, spAtk: 300}, {}]});
  for (const move of [1, 2]) {
    assert.equal(stepBattle(soul.state, [move, 3], soul.data).fighters[1].hp, stepBattle(panel.state, [move, 3], panel.data).fighters[1].hp);
  }
  soul.state.fighters[0].stages.atk = 2; panel.state.fighters[0].stages.atk = 2;
  assert.equal(stepBattle(soul.state, [1, 3], soul.data).fighters[1].hp, stepBattle(panel.state, [1, 3], panel.data).fighters[1].hp);
  assert.equal(attackStat(soul.state.fighters[0], 'atk', soul.state.fighters[1]), 300 * 2);
  // Planner mirror: expectedDamage reads the same attackStat.
  const plain = lab({stats: [{atk: 100, spAtk: 300}, {}]});
  const planned = expectedDamage(soul.state.fighters[0], soul.state.fighters[1], soul.data.moves[1], soul.data, soul.state);
  const unplanned = expectedDamage(plain.state.fighters[0], plain.state.fighters[1], plain.data.moves[0], plain.data, plain.state);
  assert.ok(planned.strikeDamage > unplanned.strikeDamage * 2);
});

test('ignoring foe defence boosts holds for the entry window only and never ignores drops', () => {
  const text = '登场3回合内无视对手的防御和特防能力提升状态';
  const x = lab({souls: [text, null]});
  x.state.fighters[1].stages.def = 6;
  const control = lab({});
  const expected = stepBattle(control.state, [1, 3], control.data).fighters[1].hp;
  let state = x.state;
  for (let round = 1; round <= 3; round++) {
    state.fighters[1].stages.def = 6; // a previous crit may have cleared the boost
    const next = stepBattle(state, [1, 3], x.data);
    const base = cloneBattleState(state); base.fighters[1].stages.def = 0;
    assert.equal(next.fighters[1].hp, stepBattle(base, [1, 3], x.data).fighters[1].hp, `round ${round}`);
    state = next; state.fighters[1].hp = 1000;
  }
  state.fighters[1].stages.def = 6;
  const fourth = stepBattle(state, [1, 3], x.data);
  assert.ok(fourth.fighters[1].hp > 1000 - 25, String(fourth.fighters[1].hp)); // +6 def: the boost counts again after the window
  assert.ok(expected < 1000);
  const drop = lab({souls: [text, null]}); drop.state.fighters[1].stages.def = -2;
  const dropCtl = lab({}); dropCtl.state.fighters[1].stages.def = -2;
  assert.equal(stepBattle(drop.state, [1, 3], drop.data).fighters[1].hp, stepBattle(dropCtl.state, [1, 3], dropCtl.data).fighters[1].hp);
  const planned = expectedDamage(x.state.fighters[0], x.state.fighters[1], x.data.moves[0], x.data, x.state);
  const noSoul = lab({}); noSoul.state.fighters[1].stages.def = 6;
  assert.ok(planned.strikeDamage > expectedDamage(noSoul.state.fighters[0], noSoul.state.fighters[1], noSoul.data.moves[0], noSoul.data, noSoul.state).strikeDamage * 3);
});

// ---------------------------------------------------------------------------------------------------------------
// Power edits
// ---------------------------------------------------------------------------------------------------------------
test('turn-start power swing applies to both sides for one round, only when the foe has more HP, and not against BOSS', () => {
  const text = '回合开始时,若对方血量高于自身,则本回合内自身技能威力提升30%,对方技能威力下降20%(BOSS无效)';
  const x = lab({souls: [text, null], hp: [500, null]});
  const mine = lab({hp: [500, null], moves: {1: {Power: 52}}}); // 40 * 1.3
  const foes = lab({hp: [500, null], moves: {1: {Power: 32}}}); // 40 * 0.8
  const out = stepBattle(x.state, [1, 1], x.data);
  const ctrl = stepBattle(mine.state, [1, 1], mine.data);
  assert.equal(out.fighters[1].hp, ctrl.fighters[1].hp);
  // Foe damage is reduced: compare against a control whose attacker simply has power 32 (A moves first in both).
  const slowSoul = lab({souls: [null, text], hp: [null, 500], spd: [150, 100]});
  const slowCtrl = lab({hp: [null, 500], moves: {1: {Power: 32}}});
  const slowOut = stepBattle(slowSoul.state, [1, 3], slowSoul.data);
  assert.equal(slowOut.fighters[1].hp, stepBattle(slowCtrl.state, [1, 3], slowCtrl.data).fighters[1].hp + 0);
  assert.ok(foes.state);
  // The holder has more HP: nothing happens. BOSS: nothing happens.
  const ahead = lab({souls: [text, null], hp: [null, 500]});
  const plain = lab({hp: [null, 500]});
  assert.equal(stepBattle(ahead.state, [1, 3], ahead.data).fighters[1].hp, stepBattle(plain.state, [1, 3], plain.data).fighters[1].hp);
  const boss = lab({souls: [text, null], hp: [500, null], boss: 1});
  const bossPlain = lab({hp: [500, null]});
  assert.equal(stepBattle(boss.state, [1, 3], boss.data).fighters[1].hp, stepBattle(bossPlain.state, [1, 3], bossPlain.data).fighters[1].hp);
  // Planner mirror: foe power reduction lowers the expected damage of the attacker.
  const swung = stepBattle(lab({souls: [null, text], hp: [null, 500]}).state, [3, 3], slowSoul.data);
  const attacker = swung.fighters[0], holder = swung.fighters[1];
  const reduced = expectedDamage(attacker, holder, slowSoul.data.moves[0], slowSoul.data, swung);
  const unreduced = expectedDamage(attacker, { ...holder, traits: [] }, slowSoul.data.moves[0], slowSoul.data, swung);
  assert.ok(reduced.dealt <= unreduced.dealt);
});

test('random power add is uniform in range, deterministic per seed and only touches damaging attack skills', () => {
  const x0 = lab({souls: ['攻击技能随机附加15~35点威力', null]});
  const seen = new Set();
  for (let seed = 1; seed <= 200; seed++) {
    const x = lab({souls: ['攻击技能随机附加15~35点威力', null], seed});
    const out = stepBattle(x.state, [1, 3], x.data);
    assert.deepEqual(out, stepBattle(x.state, [1, 3], x.data));
    const extra = Number(texts(out).find(t => t.includes('技能威力 +')).match(/\+(\d+)/)[1]);
    assert.ok(extra >= 15 && extra <= 35, String(extra)); seen.add(extra);
    // Equivalent to a plain attack of that power that has consumed one extra random draw.
    const control = lab({seed, moves: {1: {Power: 40 + extra}}});
    battleRandom(control.state);
    assert.equal(out.fighters[1].hp, stepBattle(control.state, [1, 3], control.data).fighters[1].hp, `seed ${seed}`);
  }
  assert.ok(seen.size >= 15, String(seen.size));
  assert.equal(texts(stepBattle(x0.state, [3, 3], x0.data)).filter(t => t.includes('技能威力')).length, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// Clone, replay, export and strategy
// ---------------------------------------------------------------------------------------------------------------
// Scenarios are driven only by actions and panels (no hand-edited HP), so the exported record replays them.
const SCENARIOS = [
  [REBIRTH_TEXT, {}], [REBIRTH_TEXT + ',重生后2回合内所有技能威力提升50%', {}],
  ['受到致命伤害时有1次机会残留1点体力', {}], ['出战时，若首回合受到致命伤害则保留1点体力', {panel: {hp: 100, atk: 400}}],
  ['若回合内没有受到伤害，则恢复100点体力', {}], ['若本回合没有受到伤害，则下回合受到的伤害减少100点', {}],
  ['先出手时对手本回合无法通过自身技能恢复自身体力', {moves: {3: {SideEffect: [43], SideEffectArg: [2]}}}],
  ['首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。', {}],
  ['登场后,第一次攻击必定致命一击;若攻击技能未造成致命一击或未造成伤害则下回合必定致命一击;', {}],
  ['自身每处于一种能力提升状态则附加50点固定伤害,若未触发则每回合吸取对手200点体力', {panel: {hp: 700}, moves: {3: {SideEffect: [4], SideEffectArg: [0, 100, 2]}}}],
  ['若每回合对手先出手，则50%使对手技能失效', {}], ['若对手处于烧伤状态，则对手释放的所有属性技能失效', {}],
  ['在战斗中 攻击和特攻等于其中较高的一项；|登场3回合内无视对手的防御和特防能力提升状态', {spAtk: 300}],
  ['回合开始时,若对方血量高于自身,则本回合内自身技能威力提升30%,对方技能威力下降20%', {}],
  ['攻击技能随机附加15~35点威力', {}],
];

// A log fragment each scenario must produce for at least one holder side, so the scripts really exercise the rule.
const MARKERS = new Map([
  [REBIRTH_TEXT, '重生，体力'], ['受到致命伤害时有1次机会残留1点体力', '魂印令其保留'], ['出战时，若首回合受到致命伤害则保留1点体力', '魂印令其保留'],
  ['若回合内没有受到伤害，则恢复100点体力', '因特性恢复'], ['先出手时对手本回合无法通过自身技能恢复自身体力', '无法通过技能恢复体力'],
  ['首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。', '获得 150 点护盾'],
  ['登场后,第一次攻击必定致命一击;若攻击技能未造成致命一击或未造成伤害则下回合必定致命一击;', '打出致命一击'],
  ['自身每处于一种能力提升状态则附加50点固定伤害,若未触发则每回合吸取对手200点体力', '受到特性造成的'],
  ['若每回合对手先出手，则50%使对手技能失效', '因对手魂印失效'], ['攻击技能随机附加15~35点威力', '技能威力 +'],
]);

test('every batch-5 mechanism clones independently, replays from an exported record and matches the structuredClone path', () => {
  for (const [text, options] of SCENARIOS) {
    let fired = !MARKERS.has(text);
    for (const holder of [0, 1]) {
      const souls = holder === 0 ? [text, null] : [null, text];
      const panel = {hp: 200, atk: 150, ...options.panel};
      const stats = [0, 1].map(i => ({...panel, ...(i === holder && options.spAtk ? {spAtk: options.spAtk} : {})}));
      const x = lab({moves: options.moves, souls, stats});
      let state = x.state; const actions = [];
      const script = [[1, 1], [3, 3], [2, 4], [1, 3], [{type: 'item', item: 'hp'}, 1], [1, 1], [3, 1], [4, 2]];
      for (const action of script) {
        if (state.result) break;
        const before = structuredClone(state), next = stepBattle(state, action, x.data);
        actions.push(action);
        assert.deepEqual(state, before, text);
        assert.deepEqual(next, stepBattle(state, action, x.data, structuredClone), `${text} holder ${holder} step ${actions.length}`);
        const copied = cloneBattleState(next);
        assert.deepEqual(copied, structuredClone(next));
        copied.fighters[0].traitState = {...(copied.fighters[0].traitState ?? {}), poke: {k: 'x', a: 0, p: 0, l: 0, b: 0, e: 0}};
        assert.equal(next.fighters[0].traitState?.poke, undefined);
        state = next;
      }
      const saved = JSON.parse(JSON.stringify(makeBattleRecord(x.initial, actions, state, x.data)));
      assert.deepEqual(replayBattleRecord(saved, {...x.data, soulCatalog: null}), state, text);
      assert.ok(saved.battle.limitations.some(l => l.warnings.some(w => w.includes('约定') || w.includes('模型'))), text);
      if (MARKERS.has(text) && texts(state).some(t => t.includes(MARKERS.get(text)))) fired = true;
    }
    assert.ok(fired, `scenario never exercised its rule: ${text}`);
  }
});

test('approximate planning paths accept every new primitive on every hook without throwing or mutating', () => {
  for (const [text, options] of SCENARIOS) {
    const x = lab({moves: options.moves, souls: [text, text]});
    const before = structuredClone(x.state);
    for (const hook of HOOKS) {
      for (const side of [0, 1]) {
        const out = traitApprox(x.state.fighters[side], x.state.fighters[1 - side], hook, x.state, {move: x.data.moves[0], power: 40});
        assert.ok(Number.isFinite(out.outgoingMul) && Number.isFinite(out.foePowerMul), `${text} ${hook}`);
      }
    }
    assert.deepEqual(x.state, before, text);
  }
});

test('soul battles use the exact standard continuation for strategy; a Worker shard reproduces the direct result', async () => {
  const x = lab({souls: [REBIRTH_TEXT, '若每回合对手先出手，则50%使对手技能失效'], hp: [null, 5]});
  const state = x.state; state.round = 8;
  const options = {samples: 1, seed: 7, iterations: 40, approximate: true};
  const before = structuredClone(state);
  const direct = await analyzeStrategy(state, x.data, options), cloned = await analyzeStrategy(state, x.data, {...options, clone: structuredClone});
  assert.deepEqual(direct, cloned); assert.deepEqual(state, before);
  assert.equal(direct.approximate, false);
  assert.ok(direct.souls.every(s => s.mode === 'model' && s.assumptions.length));
  const actions = [legalActions(state, 0), legalActions(state, 1)], chunks = partitionCells(actions[0].length, actions[1].length, 2), workers = [];
  try {
    const parts = await Promise.all(chunks.map((pairs, id) => new Promise((resolve, reject) => {
      const w = new Worker(new URL('../../strategy-worker.mjs', import.meta.url)); workers.push(w); w.on('error', reject);
      w.on('message', m => { if (m.ready) w.postMessage({id, state, data: compactData(state, x.data), options, pairs}); else if (m.error) reject(Error(m.error)); else if (m.partial) resolve(m.partial); });
    })));
    assert.deepEqual(assembleStrategy(state, actions, mergeCells(actions, parts), options), direct);
  } finally { await Promise.all(workers.map(w => w.terminate())); }
});

test('search transition: damagedThisRound sees the expected HP loss of the simulated round (潘多拉 #33)', async () => {
  const {expectedStepState} = await import('../../strategy-search.mjs');
  const text = '若回合内没有受到伤害，则恢复100点体力';
  // Hit by an attack in the simulated round: no heal, matching the engine.
  const hit = lab({souls: [text, null], hp: [500, null]});
  const real = stepBattle(hit.state, [3, 1], hit.data);
  const predicted = expectedStepState(hit.state, [3, 1], hit.data);
  assert.ok(real.fighters[0].hp < 500, 'the holder takes damage');
  assert.ok(predicted.fighters[0].hp < 500, 'search must not add the no-damage heal on a damaged round');
  // Untouched round (foe uses a status move): the heal applies in both.
  const calm = lab({souls: [text, null], hp: [500, null], moves: {4: {SideEffect: [], SideEffectArg: []}}});
  assert.equal(stepBattle(calm.state, [3, 4], calm.data).fighters[0].hp, 600);
  assert.equal(expectedStepState(calm.state, [3, 4], calm.data).fighters[0].hp, 600);
});
});

describe('soul-batch-windows', () => {
// One soul per source row. The description texts are the short effectIcon texts of the batch-four rows.
function fixture(tips, {boss = 0, spdA = 150, spdB = 50, seed = 7, hp = 1000, foeHp = 1000} = {}) {
  const catalog = buildSoulCatalog([{Id: 9001, petId: [901], tips}], []);
  const def = catalog.definitions[0];
  const stats = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 40 : 0, Type: 1,
    MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {soulCatalog: catalog, moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [901, 1].map(ID => ({ID, DefName: String(ID), Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const initial = {seed, boss, fighters: [
    {monsterId: 901, stats: {...stats, spd: spdA}, moveIds: [1, 2, 3, 4], soul: {mode: def.support, id: def.id}},
    {monsterId: 1, stats: {...stats, spd: spdB}, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]};
  const state = createBattle(initial, data);
  state.fighters[0].hp = hp;
  state.fighters[1].hp = foeHp;
  return {data, initial, state, def, catalog};
}
const roundEvents = (state, round, needle) => state.events.filter(e => e.round === round && e.text.includes(needle));
const pinkEvents = (state, round) => roundEvents(state, round, '受到特性造成的');

test('batch-four grammar is closed: window words are accepted only with a supported body', () => {
  assert.match(WINDOW_CONVENTION, /第 1 回合/);
  const supported = [
    ['开场两回合内所有直接攻击都会使对手防御-1', 'attack-rider', 'entry-window'],
    ['开场2回合内所有直接攻击都将额外附带30%概率使对手冻伤', 'attack-rider'],
    ['首次登场3回合内所有直接攻击附加50点固定伤害', 'attack-rider'],
    ['登场3回合内受到攻击则对手能力增强效果消失', 'hit-trigger'],
    ['登场2回合内不会陷入能力下降状态', 'stage-immunity'],
    ['登场3回合内所有攻击造成伤害30%将恢复体力', 'attack-damage-heal'],
    ['首次上场前两回合免疫并反弹异常状态（每场战斗只能触发一次）；每次受到伤害时双防+1', 'status-reflect-window'],
    ['首次出战时可以抵挡两次攻击伤害（boss无效）', 'hit-guard-count'],
  ];
  for (const [text] of supported) assert.equal(compileSoulText(text).supported, true, text);
  // Any unmatched clause keeps the whole description unsupported, even if another clause matches.
  for (const text of ['开场两回合内所有直接攻击都会使对手防御-1；未知奖励', '开场两回合内所有直接攻击都会使对手防御-1；所有攻击伤害提升5%',
    '登场两回合内使对手属性技能无效'])
    assert.equal(compileSoulText(text).supported, false, text);
});

test('gate narrowing keeps the still-unsupported markers blocked', () => {
  // 组合加成 version labels are resolved by #27 (soul-team-defaults.test.mjs).
  for (const text of ['首次登场时复活一次', '重生之翼复活背包队友',
    '神耀能量层数越多获得越多效果', '替换为其他效果', '下回合所有技能先制+2', 
    '回合结束时恢复250点体力；累计层数+1', '未触发时恢复100点体力'])
    assert.equal(compileSoulText(text).supported, false, text);
});

test('entry window parses to an onEntry duration of N rounds, counted from the entry round', () => {
  const r = compileSoulText('开场两回合内所有直接攻击都会使对手防御-1');
  assert.equal(r.supported, true);
  assert.equal(r.rules.length, 1);
  assert.deepEqual(r.rules[0], {hook: 'onEntry', duration: 'nTurns', n: 2, actions: [
    {hook: 'afterAttack', op: 'stage', target: 'foe', stat: 'def', delta: -1}]});
  assert.equal(compileSoulText('首次登场3回合内所有直接攻击附加50点固定伤害').rules[0].n, 3);
  assert.equal(compileSoulText('首次上场前两回合免疫并反弹异常状态（每场战斗只能触发一次）').rules[0].args[0], 2);
  assert.equal(compileSoulText('首次上场前两回合免疫并反弹异常状态（每场战斗只能触发一次）').rules[0].effectId, 191);
});

test('direct-attack riders need a window and carry the per-move assumption; only complete windows stay complete', () => {
  const rider = compileSoulText('开场2回合内所有直接攻击都将额外附带30%概率使对手冻伤');
  assert.equal(rider.assumptions.length, 1);
  assert.match(rider.assumptions[0], /多段攻击按整招计一次/);
  assert.deepEqual(rider.rules[0].actions[0], {hook: 'afterAttack', op: 'inflict', target: 'foe', status: '冻伤', chance: 30});
  assert.equal(compileSoulText('所有直接攻击都会使对手防御-1').supported, false, 'a rider without a window is not permanent');
  assert.equal(compileSoulText('登场2回合内不会陷入能力下降状态').assumptions.length, 0);
  assert.equal(compileSoulText('登场3回合内受到攻击则对手能力增强效果消失').assumptions.length, 0);
  assert.equal(compileSoulText('每次受到伤害时双防+1').assumptions.length, 1);
  assert.equal(compileSoulText('首次出战时可以抵挡两次攻击伤害').assumptions.length, 1);
});

test('the window counts the entry round as round 1: rounds 1 and 2 apply, round 3 does not', () => {
  const {data, state} = fixture('开场两回合内所有直接攻击都会使对手防御-1', {spdA: 150, spdB: 50});
  let s = stepBattle(state, [1, 3], data);
  assert.equal(s.fighters[1].stages.def, -1, 'round 1 is inside the window');
  s = stepBattle(s, [1, 3], data);
  assert.equal(s.fighters[1].stages.def, -2, 'round 2 is still inside the window');
  s = stepBattle(s, [1, 3], data);
  assert.equal(s.fighters[1].stages.def, -2, 'round 3 is outside the window');
  s = stepBattle(s, [1, 3], data);
  assert.equal(s.fighters[1].stages.def, -2, 'later rounds stay outside');
});

test('a three-round window applies a fixed-damage rider in rounds 1 to 3 only', () => {
  const {data, state} = fixture('首次登场3回合内所有直接攻击附加50点固定伤害');
  let s = state;
  for (let round = 1; round <= 4; round++) s = stepBattle(s, [1, 3], data);
  for (const round of [1, 2, 3]) assert.equal(pinkEvents(s, round).length, 1, `round ${round} in window`);
  assert.equal(pinkEvents(s, 4).length, 0, 'round 4 is outside the window');
  assert.ok(pinkEvents(s, 1)[0].text.includes('50 点'));
});

test('a window grants immunity to stat drops only while it is open', () => {
  const {data, state} = fixture('登场2回合内不会陷入能力下降状态');
  // The foe's damaging move 2 applies effect 5 (stat 1 = def) to its target, the soul holder, at 100%.
  data.moves[1] = {...data.moves[1], SideEffect: [5], SideEffectArg: [1, 100, -1]};
  let s = state;
  for (const round of [1, 2]) {
    s = stepBattle(s, [3, 2], data);
    assert.equal(s.fighters[0].stages.def, 0, `round ${round} blocks the drop`);
  }
  s = stepBattle(s, [3, 2], data);
  assert.equal(s.fighters[0].stages.def, -1, 'round 3 is outside the window');
});

test('a hit trigger clears the foe stat rise on being attacked only inside the window', () => {
  const {data, state} = fixture('登场2回合内受到攻击则对手能力增强效果消失');
  let s = state;
  s.fighters[1].stages.atk = 2;
  s = stepBattle(s, [3, 2], data);
  assert.equal(s.fighters[1].stages.atk, 0, 'round 1: being hit clears the foe atk rise');
  s.fighters[1].stages.atk = 2;
  s = stepBattle(s, [3, 2], data);
  assert.equal(s.fighters[1].stages.atk, 0, 'round 2: still inside the window');
  s.fighters[1].stages.atk = 2;
  s = stepBattle(s, [3, 2], data);
  assert.equal(s.fighters[1].stages.atk, 2, 'round 3 is outside the window');
});

test('window lifesteal recovers 30% of each landed attack for two rounds only', () => {
  const {data, state} = fixture('登场2回合内所有攻击造成伤害30%将恢复体力', {hp: 500});
  let s = state;
  for (const round of [1, 2, 3]) {
    const mine = s.fighters[0].hp, before = s.fighters[1].hp;
    s = stepBattle(s, [1, 3], data);
    const dealt = before - s.fighters[1].hp;
    assert.ok(dealt > 0, `round ${round} lands`);
    const expected = round <= 2 ? Math.min(1000, mine + Math.floor(dealt * 0.3)) : mine;
    assert.equal(s.fighters[0].hp, expected, `round ${round} heal`);
  }
});

test('status reflect from the entry window bounces foe statuses for two rounds, then expires', () => {
  const {data, state} = fixture('首次上场前两回合免疫并反弹异常状态（每场战斗只能触发一次）');
  data.moves[3] = {...data.moves[3], SideEffect: [11], SideEffectArg: [100]};
  let s = state;
  s = stepBattle(s, [3, 4], data);
  assert.equal(s.fighters[0].statuses.some(x => x.id === 1), false, 'round 1 reflected to the foe');
  assert.equal(s.fighters[1].statuses.some(x => x.id === 1), true, 'round 1 status lands on the foe');
  s = stepBattle(s, [3, 4], data);
  assert.equal(s.fighters[0].statuses.some(x => x.id === 1), false, 'round 2 still reflected');
  s = stepBattle(s, [3, 4], data);
  assert.equal(s.fighters[0].statuses.some(x => x.id === 1), true, 'round 3 is outside the window and the status lands');
});

test('hit guard counts only damaging hits and is boss-gated by its predicate', () => {
  const {data, state} = fixture('首次出战时可以抵挡两次攻击伤害（boss无效）');
  let s = state;
  const hp = [];
  for (let round = 1; round <= 3; round++) {
    s = stepBattle(s, [3, 1], data);
    hp.push(s.fighters[0].hp);
  }
  assert.equal(hp[0], 1000, 'first hit blocked');
  assert.equal(hp[1], 1000, 'second hit blocked');
  assert.ok(hp[2] < 1000, 'third hit lands');
  const boss = fixture('首次出战时可以抵挡两次攻击伤害（boss无效）', {boss: 1});
  const bossHit = stepBattle(boss.state, [3, 1], boss.data);
  assert.ok(bossHit.fighters[0].hp < 1000, 'boss ignores the guard');
});

test('batch-four windows reproduce identically through the soul catalog clone and replay path', () => {
  const {data, initial, state} = fixture('开场两回合内所有直接攻击都会使对手防御-1');
  const next = stepBattle(state, [1, 3], data);
  assert.deepEqual(cloneBattleState(state), structuredClone(state));
  const record = makeBattleRecord(initial, [[1, 3]], next, data);
  assert.ok(record.soulCatalog.definitions[0].rules);
  assert.equal(replayBattleRecord(record, data).fighters[1].stages.def, -1);
});

test('real-source rows: support decisions for the batch-four window entries', () => {
  // [monster id, effectIcon id, short description, expected support]
  const rows = [
    [2452, 11, '开场两回合内所有直接攻击都会使对手防御-1', 'model'],
    [2453, 12, '开场两回合内所有直接攻击都会使对手防御-1', 'model'],
    [2458, 14, '开场2回合内所有直接攻击都将额外附带30%概率使对手冻伤', 'model'],
    [2459, 15, '开场2回合内所有直接攻击都将额外附带30%概率使对手冻伤', 'model'],
    [2499, 30, '登场3回合内受到攻击则对手能力增强效果消失', 'complete'],
    [2509, 31, '登场3回合内所有攻击造成伤害30%将恢复体力', 'model'],
    [2521, 36, '登场2回合内不会陷入能力下降状态', 'complete'],
    [2476, 50, '登场2回合内不会陷入能力下降状态', 'complete'],
    [2422, 51, '首次登场3回合内所有直接攻击附加50点固定伤害', 'model'],
    [2800, 164, '首次上场前两回合免疫并反弹异常状态（每场战斗只能触发一次）；每次受到伤害时双防+1', 'model'],
    [2868, 200, '首次出战时可以抵挡两次攻击伤害（boss无效）', 'model'],
  ];
  const catalog = buildSoulCatalog(rows.map(([monsterId, icon, tips]) => ({Id: icon, petId: [monsterId], tips})), []);
  rows.forEach(([monsterId, icon, tips, support]) => {
    const def = catalog.definitions.find(d => d.monsterId === monsterId && d.effectIconId === icon);
    assert.equal(def.support, support, tips);
  });
  assert.equal(catalog.definitions.filter(d => d.support !== 'unsupported').length, rows.length);
});
});

describe('soul-batches-combined', () => {
// Souls that only parse once several batch grammars are present together.

test('a panel bonus combines with a damage clause from another batch', () => {
  const r = compileSoulText('速度+10；造成的伤害增加5%');
  assert.equal(r.supported, true);
  assert.deepEqual(r.families, ['permanent-stat-bonus', 'outgoing-damage-increase']);
  assert.deepEqual(r.rules[0], {op: 'permanentStat', bonus: {spd: 10}});
});

test('an untimed 每回合 foe HP reduction resolves at turn end with both conventions', () => {
  const r = compileSoulText('每回合减少对手1/6最大HP');
  assert.equal(r.supported, true);
  assert.equal(r.rules[0].hook, 'turnEnd');
  assert.equal(r.rules[0].fractionOfMax, 6);
  assert.equal(r.assumptions.length, 2);
});

test('a panel bonus wrapped in a condition by the timed grammar stays unsupported', () => {
  for (const text of ['速度+10（boss无效）', '攻击+1（boss无效）']) assert.equal(compileSoulText(text).supported, false, text);
});

test('untyped 附加N点伤害 is fixed damage after an attack, with or without 时 before the body', () => {
  for (const [text, cond] of [['若对手处于冻伤状态，则附加100点伤害', {op: 'hasStatus', who: 'foe', id: 2, present: true}],
    ['对手处于能力下降 附加100点伤害', {op: 'hasStatus', who: 'foe', kind: 'statDown', present: true}]]) {
    const r = compileSoulText(text);
    assert.equal(r.supported, true, text);
    assert.deepEqual(r.rules, [{hook: 'afterAttack', if: [cond], then: [{op: 'dealDamage', fixed: 100, channel: 'fixed', target: 'foe'}]}], text);
    assert.equal(r.assumptions.length, 1, text);
  }
});

test('batch-5 engine clauses combine with batch-2 attack-status and own a timed first-entry shield', () => {
  const lethal = compileSoulText('每次使用攻击技能都有30%概率令对手害怕；受到致命伤害时有1次机会残留1点体力（boss无效）');
  assert.equal(lethal.supported, true);
  assert.deepEqual(lethal.families, ['attack-status', 'survive-lethal-hit']);
  const shield = compileSoulText('首次出场时带有能抵挡150点伤害的护盾，该护盾持续3回合。');
  assert.equal(shield.supported, true);
});

test('the engine grammar keeps its own 若…则… condition instead of the damage prefix', () => {
  assert.equal(compileSoulText('若对手处于烧伤状态，则对手释放的所有属性技能失效').supported, true);
});

test('engine skill lockout combines with a 每回合 stage clause; an entry window wraps ignore-foe-up', () => {
  const lock = compileSoulText('若对手处于烧伤状态则对手无法使用属性技能（boss无效）；每回合攻击+1、速度+1');
  assert.equal(lock.supported, true);
  assert.deepEqual(lock.families, ['skill-disable', 'timed-stage']);
  const ignore = compileSoulText('登场3回合内无视对手的防御和特防能力提升状态');
  assert.equal(ignore.supported, true);
  assert.equal(ignore.rules[0].duration, 'nTurns');
});
});

describe('soul-batch-stat-bonus', () => {
const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const PET = 1001;

function definition(text) {
  return buildSoulCatalog([{Id: 9100, petId: [PET], tips: text}], []).definitions[0];
}

function setup(text, {mode = 'complete', stats = BASE} = {}) {
  const catalog = buildSoulCatalog([{Id: 9100, petId: [PET], tips: text}], []);
  const entry = catalog.definitions[0];
  const moves = [1, 2, 3, 4].map(ID => ({ID, Name: '技能' + ID, Type: 1, Category: ID === 1 ? 1 : 4, Power: ID === 1 ? 40 : 0,
    MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: []}));
  const data = {soulCatalog: catalog, moves, effects: [], types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [PET, 2].map(ID => ({ID, DefName: String(ID), Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const initial = {seed: 7, fighters: [
    {monsterId: PET, stats, moveIds: [1, 2, 3, 4], soul: {mode, id: entry.id}},
    {monsterId: 2, stats, moveIds: [1, 2, 3, 4], soul: {mode: 'off'}},
  ]};
  return {data, initial, entry, state: createBattle(initial, data)};
}

test('parses a whole permanent panel bonus into literal parameters', () => {
  const r = compileSoulText('体力+15、攻击+10、防御+10、特防+10、速度+10、特攻+10');
  assert.equal(r.supported, true);
  assert.deepEqual(r.families, ['permanent-stat-bonus']);
  assert.deepEqual(r.rules, [{op: 'permanentStat', bonus: {hp: 15, atk: 10, def: 10, spDef: 10, spd: 10, spAtk: 10}}]);
  assert.deepEqual(compileSoulText('体力+40 防御+16 特防+16').rules[0].bonus, {hp: 40, def: 16, spDef: 16});
  assert.deepEqual(compileSoulText('特攻+10,体力+10').rules[0].bonus, {spAtk: 10, hp: 10});
  assert.deepEqual(compileSoulText('攻击+15，特防+5').rules[0].bonus, {atk: 15, spDef: 5});
});

test('six-stat shorthand, N点XX值 phrasing and the 常驻 header all compile to panel bonuses', () => {
  assert.deepEqual(compileSoulText('六项能力值全部+5').rules[0].bonus,
    {hp: 5, atk: 5, def: 5, spAtk: 5, spDef: 5, spd: 5});
  assert.deepEqual(compileSoulText('在战斗中增加自身60点速度值、60点体力值、40点攻击值').rules[0].bonus,
    {spd: 60, hp: 60, atk: 40});
  const header = compileSoulText('常驻效果：\n体力+40 防御+16 特防+16');
  assert.equal(header.supported, true);
  assert.deepEqual(header.rules[0].bonus, {hp: 40, def: 16, spDef: 16});
});

test('max HP cap bonuses are a separate family that raises only hp', () => {
  const r = compileSoulText('增加250点体力上限');
  assert.equal(r.supported, true);
  assert.deepEqual(r.families, ['max-hp-bonus']);
  assert.deepEqual(r.rules[0].bonus, {hp: 250});
  const named = compileSoulText('血狼一族（体力上限+50）');
  assert.deepEqual(named.families, ['max-hp-bonus']);
  assert.deepEqual(named.rules[0].bonus, {hp: 50});
});

test('species labels before 专属特性 are dropped, the numbers are not', () => {
  const r = compileSoulText('天府星守护者阿苏亚专属特性 攻击+10，防御+10');
  assert.equal(r.supported, true);
  assert.deepEqual(r.rules[0].bonus, {atk: 10, def: 10});
  assert.deepEqual(compileSoulText('法里德专属特性  防御+10 特防+10').rules[0].bonus, {def: 10, spDef: 10});
});

test('catalog marks plain panel bonuses complete and keeps the rule in the definition', () => {
  const entry = definition('体力+15、攻击+10、防御+10、特防+10、速度+10、特攻+10');
  assert.equal(entry.support, 'complete');
  assert.deepEqual(entry.families, ['permanent-stat-bonus']);
  assert.deepEqual(entry.assumptions, []);
  assert.equal(entry.rules[0].op, 'permanentStat');
});

test('the 进化 label marks an upgraded tier, not a battle condition, so the bonus is complete', () => {
  const entry = definition('天府星守护者阿苏亚专属特性 进化 攻击+10 速度+10 防御+10 特防+10');
  assert.equal(entry.support, 'complete');
  assert.deepEqual(entry.requirements, []);
  assert.deepEqual(entry.assumptions, []);
  assert.deepEqual(entry.rules[0], {op: 'permanentStat', bonus: {atk: 10, spd: 10, def: 10, spDef: 10}});
});

test('the 创世六神兵合体特效 label was activated once and written into the soul, so the bonus is complete', () => {
  const entry = definition('创世六神兵合体特效，六项能力值全部+5');
  assert.equal(entry.support, 'complete');
  assert.deepEqual(entry.rules[0].bonus, {hp: 5, atk: 5, def: 5, spAtk: 5, spDef: 5, spd: 5});
});

test('timed, conditional, partner, combination and mixed clauses stay unsupported', () => {
  for (const text of [
    '体力+20、防御+10、特防+10、速度+10、特攻+10,每当中秋节和每个月的12日，它将爆发出惊人的力量！',
    '登场时体力+10',                                          // timed panel change is not a passive bonus
    '速度+10（boss无效）',                                    // a boss exclusion cannot be honored on a passive bonus
    '攻击+10，队友速度+10',                                    // teammate scope
    '攻击+10，攻击+5',                                        // duplicate stat
    '速度-10',                                               // debuff is not a bonus here
    '体力+0',
  ]) {
    assert.equal(compileSoulText(text).supported, false, text);
    assert.equal(definition(text).support, 'unsupported', text);
  }
});

test('boss-effective annotation is unconditional, boss-ineffective is not supported', () => {
  assert.deepEqual(compileSoulText('速度+10（boss有效）').rules[0].bonus, {spd: 10});
  assert.deepEqual(compileSoulText('速度+10（boss有效）').rules[0].if, undefined);
});

test('the panel is raised and the starting HP follows the raised max HP', () => {
  const {state} = setup('体力+15、攻击+10、防御+10、特防+10、速度+10、特攻+10');
  const f = state.fighters[0];
  assert.deepEqual(f.stats, {hp: 1015, atk: 110, def: 110, spAtk: 110, spDef: 110, spd: 110});
  assert.equal(f.maxHp, 1015);
  assert.equal(f.hp, 1015);
  assert.equal(state.fighters[1].maxHp, 1000);
});

test('max HP cap bonus raises max HP and current HP together', () => {
  const {state} = setup('增加250点体力上限');
  assert.equal(state.fighters[0].maxHp, 1250);
  assert.equal(state.fighters[0].hp, 1250);
  assert.equal(state.fighters[0].stats.atk, 100);
});

test('the raised attack changes real damage, not only the displayed panel', () => {
  const soul = setup('攻击+100', {mode: 'complete'});
  const off = structuredClone(soul.initial);
  off.fighters[0].soul = {mode: 'off'};
  const plainFoe = stepBattle(createBattle(off, soul.data), [1, 1], soul.data).fighters[1].hp;
  const boostedFoe = stepBattle(soul.state, [1, 1], soul.data).fighters[1].hp;
  assert.ok(boostedFoe < plainFoe, 'a +100 attack bonus must deal more damage than no bonus');
});

test('an evolved-tier bonus runs in complete mode without a form warning', () => {
  const text = '天府星守护者阿苏亚专属特性 进化 攻击+10 速度+10 防御+10 特防+10';
  const {state} = setup(text, {mode: 'complete'});
  assert.equal(state.fighters[0].stats.atk, 110);
  assert.ok(!state.limitations.some(l => l.kind === 'soul-input'));
});
});

describe('soul-batch-37', () => {
// Issue #37: remaining 15 engine-tractable 1-2999 soul mechanics (96, 99, 116, 125, 128, 129, 145, 151, 170,
// 309, 335, 337, 349, 360, 373).

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const FEAR = 7, BURN = 3, SHISHEN = 15;
const hasAnyStatus = f => (f.statuses || []).length > 0;
const hasStatus = (f, id) => (f.statuses || []).some(s => s.id === id);

const TEXT = {
  96: '每次自身使用回血技能都会使自身防御＋1，特防＋1',
  99: '天邪龙王 30%的概率将本回合受到的伤害转化为自身体力（对BOSS无效)',
  116: '若本回合自身造成的攻击伤害为0，则本战斗阶段结束时{吸取}对手最大{体力}的1/3',
  125: '每回合若自身的属性技能失效，则自身受到的伤害不会超过270',
  128: '首次登场前2回合受到致命伤害残留1点HP，首次登场前2回合免疫异常状态',
  '128_long': '限定效果（每场战斗限1次）：\r\n登场时：\r\n2回合内受到致命伤害都保留1点体力\r\n2回合内免疫异常状态',
  129: '每次使用攻击技能都有100%概率使对手在战斗阶段结束时减少1/5最大HP',
  145: '自身体力高于1/2时每次使用攻击技能附加100点固定伤害；体力低于1/2时自身恢复能力翻倍',
  151: '若对手先出手则立即减少1/3HP（boss无效）；若自己先出手则造成的伤害提升20%',
  170: '对手无法强化自己(中途参战直接消除对手能力提升效果）（boss无效）',
  309: '无视任何伤害限制效果；对方若使用属性技能则自身恢复1/2最大HP',
  335: '若对手处于烧伤状态,则无法进行能力提升并且每回合{吸取}对手1/4最大{体力}',
  337: '首次上场,对手当回合技能失效并翻转对手能力提升状态（BOSS无效）',
  349: '攻击技能随机附加15~35点威力;若对对手造成伤害超过250,则2回合内免疫并反弹异常状态(当回合生效)',
  360: '出场时所有攻击技能都有30%概率令对手害怕, 自身每战斗一回合概率增加5%(boss无效);|战斗后下场时令下一只登场精灵免疫首回合异常状态,受到的第一次伤害不超过250(包括正常切换和死亡切换);|所有特殊攻击必定命中',
  373: '所有对于速度能力的强化同时应用于体力(刻印,学习力);回合开始时,若自身体力高于对手则免疫受到的异常状态;回合开始时,若自身体力低于对手则减少50%受到的攻击伤害(包括固定伤害)',
};

function makeData(moveOverrides = {}, catalog = null, {monsters, mintmarks} = {}) {
  const moves = [1, 2, 3, 4].map(ID => ({
    ID, Name: '技能' + ID, Category: ID <= 2 ? ID : 4, Power: ID <= 2 ? 120 : 0, Type: 1, MaxPP: 40,
    Accuracy: 100, MustHit: 0, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [],
    ...(moveOverrides[ID] ?? {}),
  }));
  return {
    moves,
    effects: [],
    types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: monsters ?? [1, 2].map(ID => ({
      ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: [],
    })),
    ...(mintmarks ? {mintmarks} : {}),
    soulCatalog: catalog,
  };
}

function battle({souls = [null, null], moves = {}, boss, seed = 1, spd = [150, 100], hp = [null, null],
  stats = [{}, {}], stages = [{}, {}], statuses = [[], []], monsterProps = [{}, {}], fighterProps = [{}, {}],
  mintmarks = null} = {}) {
  const rows = souls.map((tips, i) => tips && {Id: 9370 + i, petId: [i + 1], tips});
  const catalog = buildSoulCatalog(rows.filter(Boolean), []);
  const monsters = [1, 2].map(ID => ({
    ID, DefName: '精灵' + ID, Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: [],
    ...monsterProps[ID - 1],
  }));
  const data = makeData(moves, catalog, {monsters, mintmarks});
  const fighters = [0, 1].map(i => ({
    monsterId: i + 1, moveIds: [1, 2, 3, 4],
    stats: {...BASE, spd: spd[i], ...stats[i]},
    ...(souls[i] ? {soul: {mode: compileSoulText(souls[i]).assumptions?.length ? 'model' : 'complete', id: `effectIcon:${9370 + i}`}} : {}),
    ...fighterProps[i],
  }));
  const state = createBattle({seed, maxRounds: 12, fighters, ...(boss != null ? {boss} : {})}, data);
  hp.forEach((v, i) => { if (v != null) state.fighters[i].hp = v; });
  stages.forEach((st, i) => Object.assign(state.fighters[i].stages, st));
  statuses.forEach((list, i) => { state.fighters[i].statuses = list.map(([id, turns]) => ({id, turns})); });
  return {data, state};
}

// ---------------------------------------------------------------------------------------------------------------
// Catalog compilation, short/long equivalence, and coverage
// ---------------------------------------------------------------------------------------------------------------
test('all 15 target souls compile with explicit assumptions, 128 long agrees, and 1-2999 drops to 38 unsupported', () => {
  for (const [id, text] of Object.entries(TEXT)) {
    if (id === '128_long') continue;
    const compiled = compileSoulText(text);
    assert.equal(compiled.supported, true, `icon ${id} compiles`);
    assert.ok(compiled.assumptions.length > 0, `icon ${id} declares explicit assumptions`);
  }
  assert.equal(compatibleDescriptions(compileSoulText(TEXT[128]).rules, compileSoulText(TEXT['128_long']).rules), true);

  const soulData = loadSoulData();
  const cov = soulCoverage(soulData);
  const in1to2999Unsupported = soulData.definitions.filter(d => d.support === 'unsupported' && d.monsterId >= 1 && d.monsterId <= 2999);
  assert.equal(in1to2999Unsupported.length, 13);
  const byId = new Set(cov.model.map(d => d.id));
  for (const id of [96, 99, 116, 125, 128, 129, 145, 151, 170, 309, 335, 337, 349, 360, 373]) {
    assert.equal(byId.has(`effectIcon:${id}`), true, `effectIcon:${id} in catalog model`);
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Individual mechanic tests (15 icons)
// ---------------------------------------------------------------------------------------------------------------
test('96: Category 4 heal move (even at full HP) and attack drain move trigger def+1, spDef+1; plain move does not', () => {
  const moves = {
    1: {Power: 80, SideEffect: [101], SideEffectArg: [50]}, // physical attack + 50% drain
    2: {Power: 80},                                          // plain special attack
    3: {Category: 4, SideEffect: [466], SideEffectArg: [200]}, // status heal +200
    4: {Category: 4, SideEffect: [4], SideEffectArg: [0, 100, 1]}, // status move self atk+1 (no heal)
  };
  // Status heal at full HP still triggers
  const fullHeal = battle({souls: [TEXT[96], null], moves});
  const sHeal = stepBattle(fullHeal.state, [3, 4], fullHeal.data);
  assert.equal(sHeal.fighters[0].stages.def, 1);
  assert.equal(sHeal.fighters[0].stages.spDef, 1);

  // Attack drain triggers
  const drainAtk = battle({souls: [TEXT[96], null], moves});
  const sDrain = stepBattle(drainAtk.state, [1, 4], drainAtk.data);
  assert.equal(sDrain.fighters[0].stages.def, 1);
  assert.equal(sDrain.fighters[0].stages.spDef, 1);

  // Non-heal move does NOT trigger
  const nonHeal = battle({souls: [TEXT[96], null], moves});
  let sNo = stepBattle(nonHeal.state, [2, 4], nonHeal.data);
  sNo = stepBattle(sNo, [4, 4], nonHeal.data);
  assert.equal(sNo.fighters[0].stages.def, 0);
  assert.equal(sNo.fighters[0].stages.spDef, 0);
});

test('99: 30% chance converts round damage taken to HP at turnEnd; BOSS blocks it', () => {
  let converted = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const b = battle({souls: [TEXT[99], null], seed, moves: {3: {Category: 4}}});
    const base = battle({souls: [null, null], seed, moves: {3: {Category: 4}}});
    const next = stepBattle(b.state, [3, 1], b.data);
    const ref = stepBattle(base.state, [3, 1], base.data);
    const taken = 1000 - ref.fighters[0].hp;
    assert.ok(taken > 0);
    if (next.fighters[0].hp === 1000) converted++;
    else assert.equal(next.fighters[0].hp, ref.fighters[0].hp);
  }
  assert.ok(converted > 1 && converted < 20, `30% convert hits=${converted}/30`);

  for (let seed = 1; seed <= 12; seed++) {
    const bossRun = battle({souls: [TEXT[99], null], seed, boss: 1, moves: {3: {Category: 4}}});
    const refRun = battle({souls: [null, null], seed, boss: 1, moves: {3: {Category: 4}}});
    assert.equal(stepBattle(bossRun.state, [3, 1], bossRun.data).fighters[0].hp,
      stepBattle(refRun.state, [3, 1], refRun.data).fighters[0].hp);
  }
});

test('116: drains 1/3 foe maxHP at turnEnd when self attack damage dealt this round is 0, but not when attack hits', () => {
  // Using status move -> roundAttackDealt === 0 -> drains 333
  const statusRound = battle({souls: [TEXT[116], null], hp: [500, 1000]});
  const s1 = stepBattle(statusRound.state, [3, 3], statusRound.data);
  assert.equal(s1.fighters[1].hp, 1000 - 333);
  assert.equal(s1.fighters[0].hp, 500 + 333);

  // Missed attack -> roundAttackDealt === 0 -> drains 333
  const missRound = battle({souls: [TEXT[116], null], hp: [500, 1000], moves: {1: {Accuracy: 0}}});
  const s2 = stepBattle(missRound.state, [1, 3], missRound.data);
  assert.equal(s2.fighters[1].hp, 1000 - 333);

  // Landed attack -> dealt > 0 -> no drain
  const hitRound = battle({souls: [TEXT[116], null], hp: [500, 1000]});
  const s3 = stepBattle(hitRound.state, [1, 3], hitRound.data);
  assert.equal(s3.fighters[0].hp, 500);
});

test('125 & 309: failed Category 4 move caps incoming attack AND fixed damage at 270; 309 ignoreDamageCap pierces it and heals on foe status', () => {
  // Side 0 acts first with status move 3; foe (side 1) negates round 1 with 337 -> side 0 status skill fails -> foe's subsequent attack + fixed are capped at 270!
  const strongFoeMove = {1: {Power: 300, SideEffect: [29], SideEffectArg: [400]}}; // high attack + 400 fixed
  const capped = battle({
    souls: [TEXT[125], TEXT[337]],
    spd: [200, 100],
    moves: strongFoeMove,
    stats: [{def: 20, spDef: 20}, {atk: 400}],
  });
  const sCap = stepBattle(capped.state, [3, 1], capped.data);
  // Attack capped at 270 + fixed 400 capped at 270 => 540 total loss (1000 -> 460)
  assert.equal(sCap.fighters[0].hp, 1000 - 270 - 270);

  // Pure attack hit capped at 270
  const pureAtk = battle({
    souls: [TEXT[125], TEXT[337]],
    spd: [200, 100],
    moves: {1: {Power: 300}},
    stats: [{def: 20, spDef: 20}, {atk: 400}],
  });
  const sPure = stepBattle(pureAtk.state, [3, 1], pureAtk.data);
  assert.equal(1000 - sPure.fighters[0].hp, 270);

  // Shishen status blocking (50% chance) also triggers 125 cap whenever it cancels move 3
  let shishenCapped = 0, shishenUncapped = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const shishen = battle({
      souls: [TEXT[125], null],
      seed,
      spd: [200, 100],
      moves: {1: {Power: 300}},
      stats: [{def: 20, spDef: 20}, {atk: 400}],
      statuses: [[[SHISHEN, 2]], []],
    });
    const sShi = stepBattle(shishen.state, [3, 1], shishen.data);
    if (sShi.events.some(e => e.text.includes('因失神，属性技能无效'))) {
      assert.equal(1000 - sShi.fighters[0].hp, 270);
      shishenCapped++;
    } else {
      assert.ok(1000 - sShi.fighters[0].hp > 270);
      shishenUncapped++;
    }
  }
  assert.ok(shishenCapped > 0 && shishenUncapped > 0, `capped=${shishenCapped}, uncapped=${shishenUncapped}`);

  // 309 ignoreDamageCap bypasses 125's 270 attack cap, AND 309 heals 1/2 maxHP when foe uses status move
  const pierced = battle({
    souls: [TEXT[125], `${TEXT[309]};${TEXT[337]}`],
    spd: [200, 100],
    hp: [1000, 400],
    moves: {1: {Power: 300}},
    stats: [{def: 20, spDef: 20}, {atk: 400}],
  });
  const sPierce = stepBattle(pierced.state, [3, 1], pierced.data);
  assert.ok(1000 - sPierce.fighters[0].hp > 270, '309 pierces 270 cap');
  assert.equal(sPierce.fighters[1].hp, 900, '309 heals 500 HP on foe Category 4 move');
});

test('128: survives lethal hits and blocks statuses for turns 1-2, expires turn 3', () => {
  const b = battle({
    souls: [TEXT[128], null],
    moves: {1: {Power: 400}, 3: {Category: 4, SideEffect: [10], SideEffectArg: [100]}},
    stats: [{def: 20}, {atk: 400}],
    spd: [100, 150],
  });
  let s = stepBattle(b.state, [4, 1], b.data); // Round 1: survives lethal at 1 HP
  assert.equal(s.fighters[0].hp, 1);
  s = stepBattle(s, [4, 3], b.data); // Round 2: still immune to status
  assert.equal(hasAnyStatus(s.fighters[0]), false);
  s = stepBattle(s, [4, 3], b.data); // Round 3: window expired -> inflicted
  assert.equal(hasAnyStatus(s.fighters[0]), true);
});

test('129: attack queues 1/5 foe maxHP pink cut settled at turnEnd and barrier-absorbable', () => {
  const b = battle({souls: [TEXT[129], null], moves: {1: {Power: 1}}});
  const base = battle({souls: [null, null], moves: {1: {Power: 1}}});
  const sb = stepBattle(b.state, [1, 3], b.data);
  const sBase = stepBattle(base.state, [1, 3], base.data);
  assert.equal(sBase.fighters[1].hp - sb.fighters[1].hp, 200);

  // Barrier absorbs turnEnd pink cut
  const shielded = battle({souls: [TEXT[129], null], moves: {1: {Power: 1}}});
  addBarrier(shielded.state.fighters[1], 150, () => {});
  const sSh = stepBattle(shielded.state, [1, 3], shielded.data);
  assert.equal(sSh.fighters[1].barrier, 0);
  assert.equal(sSh.fighters[1].hp, sBase.fighters[1].hp - 50);
});

test('145: >1/2 HP deals 100 fixed damage per attack; <1/2 HP doubles skill, trait, and potion heals (reading HP before heal)', () => {
  const above = battle({souls: [TEXT[145], null], hp: [600, 1000]});
  const aboveRef = battle({souls: [null, null], hp: [600, 1000]});
  const sAbove = stepBattle(above.state, [1, 3], above.data);
  const sAboveRef = stepBattle(aboveRef.state, [1, 3], aboveRef.data);
  assert.equal(sAboveRef.fighters[1].hp - sAbove.fighters[1].hp, 100);

  // Below 1/2 HP (400 < 500): potion heals 500 (250 * 2), reading HP BEFORE heal
  const potionRun = battle({souls: [TEXT[145], null], hp: [400, 1000]});
  const sPotion = stepBattle(potionRun.state, [{type: 'item', item: 'hp'}, 3], potionRun.data);
  assert.equal(sPotion.fighters[0].hp, 900);

  // Skill heal move doubles from 150 -> 300 when below 1/2 HP
  const skillHeal = battle({souls: [TEXT[145], null], hp: [400, 1000], moves: {3: {Category: 4, SideEffect: [466], SideEffectArg: [150]}}});
  const sSkill = stepBattle(skillHeal.state, [3, 4], skillHeal.data);
  assert.equal(sSkill.fighters[0].hp, 700);
});

test('151: turnOrder deals immediate 1/3 foe maxHP when foe acts first (BOSS disables); self first grants +20% outgoing', () => {
  // Foe acts first -> foe immediately loses 333 HP BEFORE hitting holder
  const slowHolder = battle({souls: [TEXT[151], null], spd: [100, 200]});
  const sSlow = stepBattle(slowHolder.state, [3, 3], slowHolder.data);
  assert.equal(sSlow.fighters[1].hp, 1000 - 333);

  // BOSS = 1 disables 1/3 HP penalty
  const bossRun = battle({souls: [TEXT[151], null], spd: [100, 200], boss: 1});
  const sBoss = stepBattle(bossRun.state, [3, 3], bossRun.data);
  assert.equal(sBoss.fighters[1].hp, 1000);

  // Self acts first -> +20% outgoing damage
  const fast = battle({souls: [TEXT[151], null], spd: [200, 100], seed: 3});
  const ref = battle({souls: [null, null], spd: [200, 100], seed: 3});
  const sFast = stepBattle(fast.state, [1, 3], fast.data);
  const sRef = stepBattle(ref.state, [1, 3], ref.data);
  const dmgBoosted = 1000 - sFast.fighters[1].hp;
  const dmgPlain = 1000 - sRef.fighters[1].hp;
  assert.ok(dmgBoosted > dmgPlain && Math.abs(dmgBoosted - Math.floor(dmgPlain * 1.2)) <= 2,
    `${dmgBoosted} vs 1.2x ${dmgPlain}`);
});

test('170 & 335: blockFoeStatUp blocks all foe stat raises (while allowing drops); 170 clears on entry, 335 gates on burn and drains', () => {
  const moves = {
    3: {Category: 4, SideEffect: [4], SideEffectArg: [0, 100, 2]}, // self atk+2
    4: {Category: 4, SideEffect: [5], SideEffectArg: [0, 100, -1]}, // target atk-1
  };
  // Entry clear tested by checking an enemy that raises stages via its own onEntry trait before 170 (side 0 raises atk+2, side 1 has 170)
  const entryClear = battle({
    souls: ['登场时攻击+2', TEXT[170]],
    moves,
  });
  assert.equal(entryClear.state.fighters[0].stages.atk, 0, '170 clears existing/entry statUp on entry');

  const b170 = battle({souls: [TEXT[170], null], moves});
  const sBlocked = stepBattle(b170.state, [3, 3], b170.data); // foe tries atk+2 -> blocked (holder self atk+2 works)
  assert.equal(sBlocked.fighters[0].stages.atk, 2);
  assert.equal(sBlocked.fighters[1].stages.atk, 0, 'foe atk+2 blocked by 170');

  // Stat drop on foe still applies
  const sDrop = stepBattle(b170.state, [4, 4], b170.data);
  assert.equal(sDrop.fighters[1].stages.atk, -1, 'drops still apply');

  // BOSS = 1 disables 170
  const boss170 = battle({souls: [TEXT[170], null], boss: 1, moves});
  const sBoss = stepBattle(boss170.state, [3, 3], boss170.data);
  assert.equal(sBoss.fighters[1].stages.atk, 2);

  // 335: gated on foe burn -> blocks foe statUp AND drains 1/4 maxHP (250) at turnEnd
  const unburned = battle({souls: [TEXT[335], null], moves, hp: [500, 1000]});
  const sUnb = stepBattle(unburned.state, [3, 3], unburned.data);
  assert.equal(sUnb.fighters[1].stages.atk, 2);
  assert.equal(sUnb.fighters[0].hp, 500);

  const burned = battle({souls: [TEXT[335], null], moves, hp: [500, 1000], statuses: [[], [[BURN, 3]]]});
  const sBurn = stepBattle(burned.state, [3, 3], burned.data);
  assert.equal(sBurn.fighters[1].stages.atk, 0, '335 blocks foe atk+2 while burned');
  assert.equal(sBurn.fighters[0].hp, 500 + 250, '335 drains 250');
});

test('337: round 1 negates foe skill and flips foe positive stages on entry (respects BOSS=1)', () => {
  // Side 0 raises atk+2 & def-1 via traits at onEntry; side 1 has 337 -> side 1 flips side 0's atk+2 to -2 while leaving def-1 intact!
  const b = battle({
    souls: ['登场时攻击+2，防御-1', TEXT[337]],
  });
  assert.deepEqual(b.state.fighters[0].stages, {atk: -2, def: -1, spAtk: 0, spDef: 0, spd: 0, accuracy: 0});
  let s = stepBattle(b.state, [1, 3], b.data); // Round 1: side 0's attack negated by side 1's 337
  assert.equal(s.fighters[1].hp, 1000);
  s = stepBattle(s, [1, 3], b.data); // Round 2: side 0 hits normally
  assert.ok(s.fighters[1].hp < 1000);

  const boss = battle({souls: ['登场时攻击+2', TEXT[337]], boss: 1});
  assert.equal(boss.state.fighters[0].stages.atk, 2);
  const sBoss = stepBattle(boss.state, [1, 3], boss.data);
  assert.ok(sBoss.fighters[1].hp < 1000);
});

test('349: attack damage > 250 grants 2-turn reflect/immunity (effectId 191) affecting same-round foe AND next full round', () => {
  const moves = {
    1: {Power: 250}, // ~400-500 dmg when atk=200 vs def=100 (> 250, leaves hp=2500 foe alive to retaliate same round)
    3: {Category: 4, SideEffect: [10], SideEffectArg: [100]}, // 100% status
  };
  const b = battle({souls: [TEXT[349], null], moves, stats: [{atk: 200}, {hp: 2500, def: 100}], hp: [1000, 2500], spd: [150, 100]});
  let s = stepBattle(b.state, [1, 3], b.data); // holder hits > 250, foe follows SAME round -> reflected!
  assert.ok(2500 - s.fighters[1].hp > 250);
  assert.equal(hasAnyStatus(s.fighters[0]), false);
  assert.equal(hasAnyStatus(s.fighters[1]), true);
  // Round 2: second turn of window -> still reflects/immune!
  s.fighters[1].statuses = [];
  s = stepBattle(s, [4, 3], b.data);
  assert.equal(hasAnyStatus(s.fighters[0]), false);
  assert.equal(hasAnyStatus(s.fighters[1]), true);
  // Round 3: window expired (clear R2's reflected paralysis so foe can act) -> holder gets inflicted
  s.fighters[1].statuses = [];
  s = stepBattle(s, [4, 3], b.data);
  assert.equal(hasAnyStatus(s.fighters[0]), true);
});

test('360: entry 30% fear ramps +5% per round (disabled on BOSS) and special attacks sure-hit', () => {
  const sureHit = battle({souls: [TEXT[360], null], moves: {2: {Category: 2, Power: 100, Accuracy: 0}}});
  const sHit = stepBattle(sureHit.state, [2, 3], sureHit.data);
  assert.ok(sHit.fighters[1].hp < 1000);

  const b = battle({souls: [TEXT[360], null]});
  assert.equal(b.state.fighters[0].traitState['cnt:fearChance'].v, 30);
  const s1 = stepBattle(b.state, [3, 3], b.data);
  assert.equal(s1.fighters[0].traitState['cnt:fearChance'].v, 35);

  const boss = battle({souls: [TEXT[360], null], boss: 1});
  const sBoss = stepBattle(boss.state, [3, 3], boss.data);
  assert.equal(sBoss.fighters[0].traitState?.['cnt:fearChance']?.v ?? 0, 0);

  let hitsR1 = 0, hitsR10 = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const r1 = battle({souls: [TEXT[360], null], seed, moves: {1: {Power: 1}}});
    const sR1 = stepBattle(r1.state, [1, 3], r1.data);
    if (hasStatus(sR1.fighters[1], FEAR)) hitsR1++;

    const r10 = battle({souls: [TEXT[360], null], seed, moves: {1: {Power: 1}}});
    let sR10 = r10.state;
    for (let k = 0; k < 10; k++) {
      sR10 = stepBattle(sR10, [3, 3], r10.data);
      sR10.fighters[1].statuses = [];
    }
    sR10 = stepBattle(sR10, [1, 3], r10.data);
    if (hasStatus(sR10.fighters[1], FEAR)) hitsR10++;
  }
  assert.ok(hitsR1 > 0 && hitsR10 > hitsR1, `r1=${hitsR1}, r10=${hitsR10}`);
});

test('373: speedBuildToHp adds speed mintmark+EV bonus to HP; turnStart grants status immunity if hp>foe and -50% incoming atk+fixed if hp<foe', async () => {
  // Default top speed mintmark fallback is +32 HP when monster has no explicit mintmark override
  const bPreset = battle({souls: [TEXT[373], null]});
  assert.equal(bPreset.state.fighters[0].maxHp, 1032);
  // Explicit evs.spd also included: 32 + floor(252/4) = +95 HP
  const bEv = battle({souls: [TEXT[373], null], fighterProps: [{evs: {spd: 252}}, {}]});
  assert.equal(bEv.state.fighters[0].maxHp, 1095);
  // mintmarkOverride: 'none' disables mintmark speed portion
  const bNone = battle({souls: [TEXT[373], null], fighterProps: [{mintmarkOverride: 'none'}, {}]});
  assert.equal(bNone.state.fighters[0].maxHp, 1000);

  const moves = {
    1: {Power: 100, SideEffect: [29], SideEffectArg: [200]}, // attack + 200 fixed
    3: {Category: 4, SideEffect: [10], SideEffectArg: [100]},
  };
  const highHp = battle({souls: [TEXT[373], null], hp: [900, 700], fighterProps: [{mintmarkOverride: 'none'}, {}], moves});
  const sHigh = stepBattle(highHp.state, [4, 3], highHp.data);
  assert.equal(hasAnyStatus(sHigh.fighters[0]), false, 'hp > foe grants status immunity');

  const lowHp = battle({souls: [TEXT[373], null], hp: [500, 900], fighterProps: [{mintmarkOverride: 'none'}, {}], moves, seed: 3});
  const lowRef = battle({souls: [null, null], hp: [500, 900], moves, seed: 3});
  const sLow = stepBattle(lowHp.state, [4, 1], lowHp.data);
  const sLowRef = stepBattle(lowRef.state, [4, 1], lowRef.data);
  const lossLow = 500 - sLow.fighters[0].hp;
  const lossRef = 500 - sLowRef.fighters[0].hp;
  assert.ok(Math.abs(lossLow - Math.floor(lossRef * 0.5)) <= 2, `halved incoming atk+fixed: ${lossLow} vs ${lossRef}`);
  const strat = await analyzeStrategy(lowHp.state, lowHp.data, {samples: 1, seed: 3, iterations: 20, approximate: true});
  assert.ok(strat.actions.length > 0);
});

test('all 15 souls survive cloneBattleState cleanly without mutating original state', () => {
  for (const id of [96, 99, 116, 125, 128, 129, 145, 151, 170, 309, 335, 337, 349, 360, 373]) {
    const b = battle({souls: [TEXT[id], null], fighterProps: [{mintmarkOverride: 'none'}, {}]});
    const snap = cloneBattleState(b.state);
    const next = stepBattle(b.state, [1, 1], b.data);
    assert.equal(snap.round, 0);
    assert.equal(next.round, 1);
    assert.equal(snap.fighters[0].hp, 1000);
  }
});
});
