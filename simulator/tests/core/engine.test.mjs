import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from '../../data.mjs';
import {createBattle,stepBattle,support,parseEffects,effectiveness,learnedIds,skillPools,experimentalPlan,canUseExperimental} from '../../engine.mjs';
const data=loadData();
const config=()=>({seed:20261009,fighters:[{monsterId:3,moveIds:[10001,10002,10012,10014]},{monsterId:6,moveIds:[10004,20002,10005,10018]}]});
test('client data supports the example and has grass vs water multiplier',()=>{const s=createBattle(config(),data);assert.equal(s.fighters.length,2);assert.equal(effectiveness(1,2,data),2);assert.equal(effectiveness(2,1,data),0.5);});
test('dual effectiveness preserves double weakness, immunity handling and grouping order',()=>{
  const d={types:[{id:1,en:['a']},{id:2,en:['b']},{id:3,en:['c']},{id:4,en:['d']},{id:5,en:['a','b']},{id:6,en:['c','d']}],
    relations:[{type:'a',Opponent:[{type:'c',multiple:2},{type:'d',multiple:0}]},{type:'b',Opponent:[{type:'c',multiple:2},{type:'d',multiple:0.5}]}]};
  assert.equal(effectiveness(5,3,d),4);
  assert.equal(effectiveness(1,6,d),0.5);
  assert.equal(effectiveness(5,4,d),0.125);
  assert.equal(effectiveness(5,6,d),2.0625);
  assert.throws(()=>effectiveness(99,6,d),/属性数据/);
  d.relations[0].Opponent.pop();assert.throws(()=>effectiveness(1,6,d),/克制关系缺失/);
});
test('seed and inputs reproduce whole battles without mutating prior state',()=>{
  const run=()=>{let s=createBattle(config(),data);while(!s.result){let before=JSON.stringify(s);let next=stepBattle(s,[10014,10004],data);assert.equal(JSON.stringify(s),before);s=next;}return s;};assert.deepEqual(run(),run());
});
test('priority takes precedence over speed and knockout cancels second action',()=>{
  const d=structuredClone(data);let a=d.moves.find(m=>m.ID===10001);a.Priority=10;a.Power=10000;a.MustHit=1;
  let s=createBattle(config(),d);s.fighters[0].stats.spd=1;s.fighters[1].stats.spd=10000;const pp=s.fighters[1].moves[0].pp;
  s=stepBattle(s,[10001,10004],d);assert.equal(s.result,'A');assert.equal(s.fighters[1].moves[0].pp,pp);assert.equal(s.events.filter(e=>e.moveId).length,1);
});
test('ten fully completed rounds are a draw regardless of remaining health',()=>{
  const d=structuredClone(data);for(const id of [10001,10004]){const m=d.moves.find(m=>m.ID===id);m.Power=0;m.SideEffect=null;m.SideEffectArg=null;m.MustHit=1;}
  let s=createBattle(config(),d);s.fighters[0].hp=10;for(let i=0;i<10;i++)s=stepBattle(s,[10001,10004],d);
  assert.equal(s.round,10);assert.equal(s.result,'draw');assert.throws(()=>stepBattle(s,[10001,10004],d),/结束/);
});
test('unknown effects and mismatched argument arrays fail closed',()=>{
  const base=data.moves[0];assert.equal(support({...base,SideEffect:[174]},data).ok,false);
  assert.throws(()=>parseEffects({...base,SideEffect:[4],SideEffectArg:[0,100]}),/不完整/);
  assert.throws(()=>parseEffects({...base,SideEffect:null,SideEffectArg:[1]}),/不匹配/);
  assert.deepEqual(parseEffects({...base,SideEffect:[4,43],SideEffectArg:[0,100,2,4]}),[{id:4,args:[0,100,2]},{id:43,args:[4]}]);
});
test('invalid panels, seed, roster and foreign moves are rejected',()=>{
  let c=config();c.fighters[0].stats={hp:0};assert.throws(()=>createBattle(c,data),/面板/);
  c=config();c.seed=-1;assert.throws(()=>createBattle(c,data),/种子/);
  c=config();c.fighters[0].moveIds[0]=10004;assert.throws(()=>createBattle(c,data),/普通技能/);
  c=config();c.fighters.pop();assert.throws(()=>createBattle(c,data),/双方/);
});
test('PP legality is checked before either action and exhaustion permits waiting',()=>{
  let s=createBattle(config(),data);s.fighters[0].moves[0].pp=0;assert.throws(()=>stepBattle(s,[10001,10004],data),/PP/);
  assert.throws(()=>stepBattle(s,[null,10004],data),/等待/);s.fighters[0].moves.forEach(m=>m.pp=0);s=stepBattle(s,[null,10004],data);assert.ok(s.events.some(e=>e.text.includes('等待')));
});
test('drain restores actual inflicted damage and caps at max health',()=>{
  const d=structuredClone(data);const m=d.moves.find(m=>m.ID===10002);m.MustHit=1;m.Priority=20;
  let s=createBattle(config(),d);s.fighters[0].hp=s.fighters[0].maxHp-1;s.fighters[1].hp=3;s=stepBattle(s,[10002,10004],d);
  assert.equal(s.fighters[0].hp,s.fighters[0].maxHp);assert.ok(s.events.some(e=>e.text.includes('恢复 1')));
});
test('stage changes respect bounds and affect speed on subsequent turns',()=>{
  const d=structuredClone(data);const m=d.moves.find(m=>m.ID===10001);m.Power=0;m.MustHit=1;m.SideEffect=[4];m.SideEffectArg=[4,100,20];
  let s=createBattle(config(),d);s=stepBattle(s,[10001,20002],d);assert.equal(s.fighters[0].stages.spd,6);
  s=stepBattle(s,[10001,20002],d);assert.equal(s.events.filter(e=>e.round===2&&e.moveId)[0].side,0);
});
test('recoil and damage resolve with anti-mutual-KO keeping acting side at 1 HP',()=>{
  const d=structuredClone(data);const m=d.moves.find(m=>m.ID===10001);m.Power=10000;m.Priority=20;m.MustHit=1;m.SideEffect=[6];m.SideEffectArg=[1];
  let s=createBattle(config(),d);s.fighters.forEach(f=>f.hp=1);s=stepBattle(s,[10001,10004],d);
  assert.equal(s.fighters[0].hp,1);assert.equal(s.fighters[1].hp,0);assert.equal(s.result,'A');
});
test('an action transcript replays to the identical final state',()=>{
  const c=config(),actions=[];let s=createBattle(c,data);while(!s.result){const a=[10012,10004];actions.push(a);s=stepBattle(s,a,data);}
  const replay=actions.reduce((state,a)=>stepBattle(state,a,data),createBattle(c,data));assert.deepEqual(replay,s);
});
test('all supported local moves have fully parsed parameters',()=>{let count=0;for(const m of data.moves){if(support(m,data).ok){parseEffects(m);count++;}}assert.ok(count>100);assert.ok(learnedIds(data.monsters[0]).includes(10001));});
test('browser catalog normalization preserves move legality and panel data',()=>{
  const normalized={...data,monsters:data.monsters.map(m=>({ID:m.ID,DefName:m.DefName,Type:m.Type,regularMoveIds:skillPools(m).regular,fifthMoveIds:skillPools(m).fifth}))};
  const c=config(),original=createBattle(c,data);c.fighters.forEach((f,i)=>f.stats=original.fighters[i].stats);
  assert.deepEqual(createBattle(c,normalized),original);
});
test('four normal slots cannot be replaced with a fifth normal skill',()=>{
  const c=config();c.fighters[0].moveIds.push(10016);assert.throws(()=>createBattle(c,data),/第五槽/);
  assert.deepEqual(skillPools(data.monsters.find(m=>m.ID===3)).fifth,[]);
  assert.ok(skillPools(data.monsters.find(m=>m.ID===300)).fifth.includes(18099));
});
test('fifth skill occupies a separate optional slot and cannot take a normal slot',()=>{
  const d=structuredClone(data);d.monsters.find(m=>m.ID===3).ExtraMoves={Move:[{ID:10016}]};
  const c=config();c.fighters[0].moveIds.push(10016);let s=createBattle(c,d);assert.equal(s.fighters[0].moves[4].fifth,true);
  s=stepBattle(s,[10016,10004],d);assert.equal(s.fighters[0].moves[4].pp,9);
  c.fighters[0].moveIds=[10001,10002,10012,10016];assert.throws(()=>createBattle(c,d),/普通技能/);
});
const item=name=>({type:'item',item:name});
test('HP item heals 250 with a cap and consumes the whole action without PP',()=>{
  let s=createBattle(config(),data);s.fighters[0].hp=1;const pp=s.fighters[0].moves.map(m=>m.pp);
  s=stepBattle(s,[item('hp'),item('pp')],data);assert.equal(s.fighters[0].hp,251);assert.deepEqual(s.fighters[0].moves.map(m=>m.pp),pp);assert.equal(s.events.filter(e=>e.moveId).length,0);
  s=stepBattle(s,[item('hp'),item('hp')],data);assert.equal(s.fighters[0].hp,s.fighters[0].maxHp);assert.equal(s.round,2);
});
test('PP item restores all equipped moves including fifth and permits use at zero PP',()=>{
  const d=structuredClone(data);d.monsters.find(m=>m.ID===3).ExtraMoves={Move:[{ID:10016}]};const c=config();c.fighters[0].moveIds.push(10016);
  let s=createBattle(c,d);s.fighters[0].moves.forEach(m=>m.pp=0);s=stepBattle(s,[item('pp'),item('hp')],d);
  assert.deepEqual(s.fighters[0].moves.map(m=>m.pp),[20,20,15,10,10]);
  s=stepBattle(s,[item('pp'),item('hp')],d);assert.deepEqual(s.fighters[0].moves.map(m=>m.pp),[35,25,15,10,10]);
});
test('items resolve before enemy skill and do not prevent enemy attack',()=>{
  const d=structuredClone(data);const m=d.moves.find(m=>m.ID===10004);m.MustHit=1;m.Power=10;m.Priority=999;
  let s=createBattle(config(),d);s.fighters[0].hp=1;s=stepBattle(s,[item('hp'),10004],d);
  assert.equal(s.events[0].item,'hp');assert.equal(s.events.filter(e=>e.moveId).length,1);assert.ok(s.fighters[0].hp>0&&s.fighters[0].hp<251);
});
test('invalid or combined item and skill actions are rejected atomically',()=>{
  const s=createBattle(config(),data),before=JSON.stringify(s);
  assert.throws(()=>stepBattle(s,[{...item('hp'),moveId:10001},10004],data),/不能同时/);
  assert.throws(()=>stepBattle(s,[item('unknown'),10004],data),/药品行动/);assert.equal(JSON.stringify(s),before);
});
test('unlimited items still obey ten round draw and replay deterministically',()=>{
  let s=createBattle(config(),data);const actions=Array.from({length:10},()=>[item('hp'),item('pp')]);for(const a of actions)s=stepBattle(s,a,data);
  assert.equal(s.result,'draw');assert.equal(s.round,10);assert.deepEqual(actions.reduce((s,a)=>stepBattle(s,a,data),createBattle(config(),data)),s);
});
test('experimental mode allows unsupported status skills and explicitly records skipped effects',()=>{
  const c=config();c.mode='experimental';c.fighters[0].moveIds[0]=20007;
  const s=createBattle(c,data);assert.ok(s.limitations.some(x=>x.moveId===20007));
  const next=stepBattle(s,[20007,item('hp')],data);assert.ok(next.events.some(e=>e.kind==='limitation'&&e.text.includes('13')));
  assert.equal(next.fighters[0].moves[0].pp,9);assert.equal(next.fighters[1].hp,next.fighters[1].maxHp);
  delete c.mode;assert.throws(()=>createBattle(c,data),/未支持/);
});
test('unknown effect with known width does not shift later supported effect parameters',()=>{
  // 13 仍有已知 argsNum=1 但未接入引擎；其后的 4 必须还能正确切片参数。
  const move={...data.moves[0],SideEffect:[13,4],SideEffectArg:[3,0,100,2]};
  const plan=experimentalPlan(move,data);assert.deepEqual(plan.effects,[{id:4,args:[0,100,2]}]);assert.ok(plan.warnings.some(s=>s.includes('13')));
});
test('unknown parameter width skips subsequent effects instead of guessing',()=>{
  // 9999 未在 EFFECT_ARGS 登记，客户端也无 argsNum，用于固定「宽度未知」分支（勿换成已登记 ID 如 31）。
  const move={...data.moves[0],SideEffect:[9999,4],SideEffectArg:[2,5,0,100,2]};
  const plan=experimentalPlan(move,data);assert.deepEqual(plan.effects,[]);assert.ok(plan.warnings.some(s=>s.includes('效果 4 未结算')&&s.includes('参数位置未确认')));
});
test('dual type creatures keep recovered effectiveness and no longer warn that STAB is unknown',()=>{
  const d=structuredClone(data),m=d.monsters.find(m=>m.ID===3);m.Type=21;
  const c=config();c.mode='experimental';const s=createBattle(c,d);
  assert.ok(!s.limitations.some(e=>JSON.stringify(e).includes('本系加成尚未确认')));
  const next=stepBattle(s,[10014,10004],d);assert.ok(next.events.some(e=>e.damage!==undefined&&e.factor===effectiveness(data.moves.find(m=>m.ID===10004).Type,21,d)));
  assert.ok(!next.events.some(e=>e.text.includes('本系加成尚未确认')||e.text.includes('克制暂按')));
  delete c.mode;assert.doesNotThrow(()=>createBattle(c,d));
});
test('experimental admission covers IDs up to 5000 and retains four normal slots',()=>{
  const d=structuredClone(data);d.monsters=d.monsters.filter(m=>m.ID!==3000);d.monsters.push({...d.monsters.find(m=>m.ID===3),ID:3000});
  const c=config();c.mode='experimental';c.fighters[0].monsterId=3000;c.fighters[0].moveIds[0]=20007;
  assert.doesNotThrow(()=>createBattle(c,d));
  c.mode='strict';assert.throws(()=>createBattle(c,d),/未支持/);c.mode='experimental';
  assert.equal(canUseExperimental(5000,'experimental'),true);assert.equal(canUseExperimental(5001,'experimental'),false);
  c.fighters[0].monsterId=3;c.fighters[0].moveIds.push(10016);
  assert.throws(()=>createBattle(c,d),/第五槽/);
});
