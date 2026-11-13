import test from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {createBattle, stepBattle, cloneBattleState} from './engine.mjs';
import {legalActions, solveMatrix, analyzeStrategy, rolloutCells, partitionCells, mergeCells, assembleStrategy, expectedDamage, trialSchedule} from './strategy.mjs';
function fixture(){
  const moves=[1,2,3,4].map(ID=>({ID,Name:'技能'+ID,Category:4,Type:1,MaxPP:10,Power:0,Priority:0,MustHit:true,Accuracy:100,SideEffect:ID===1?[29]:[],SideEffectArg:ID===1?[120]:[]}));
  const stats={hp:100,atk:100,def:100,spAtk:100,spDef:100,spd:100};
  const data={moves,effects:[{id:29,argsNum:1,info:'固定伤害'}],types:[{id:1,en:['normal']}],relations:[{type:'normal',Opponent:[{type:'normal',multiple:1}]}],monsters:[1,2].map(ID=>({ID,DefName:'精灵'+ID,Type:1,stats,regularMoveIds:[1,2,3,4],fifthMoveIds:[]}))};
  const state=createBattle({seed:1,fighters:[{monsterId:1,moveIds:[1,2,3,4],stats},{monsterId:2,moveIds:[1,2,3,4],stats:{...stats,spd:50}}]},data);return {state,data};
}
test('matrix solver recovers matching pennies mixed strategies and a small counterplay gap',()=>{
  const s=solveMatrix([[1,0],[0,1]],5000);
  assert.ok(Math.abs(s.a[0]-0.5)<0.02);assert.ok(Math.abs(s.b[0]-0.5)<0.02);assert.ok(s.gap<0.02);
  const r=solveMatrix([[0.5,0,1],[1,0.5,0],[0,1,0.5]],5000);
  r.a.forEach(x=>assert.ok(Math.abs(x-1/3)<0.02));assert.ok(r.gap<0.02);
});
test('matrix solver selects dominant actions and rejects invalid inputs',()=>{
  const s=solveMatrix([[0.1,0.2],[0.8,0.9]],5000);assert.ok(s.a[1]>0.99);assert.ok(s.b[0]>0.99);assert.ok(s.gap<0.01);
  assert.throws(()=>solveMatrix([[NaN]]));assert.throws(()=>solveMatrix([[1],[1,2]]));assert.throws(()=>solveMatrix([[1]],0));
});
test('legal actions include both unlimited items, all usable moves, and waiting only at zero PP',()=>{
  const {state}=fixture();assert.equal(legalActions(state,0).length,6);assert.ok(!legalActions(state,0).includes(null));
  state.fighters[0].moves.push({id:5,pp:3,fifth:true});assert.equal(legalActions(state,0).length,7);assert.ok(legalActions(state,0).includes(5));
  state.fighters[0].moves.forEach(m=>m.pp=0);assert.deepEqual(legalActions(state,0),[null,{type:'item',item:'hp'},{type:'item',item:'pp'}]);state.result='draw';assert.deepEqual(legalActions(state,0),[]);
});
test('last-round analysis selects a guaranteed lethal action without mutating battle or leaking its RNG',async()=>{
  const {state,data}=fixture();state.round=9;const before=structuredClone(state);
  const result=await analyzeStrategy(state,data,{samples:4,seed:42});assert.deepEqual(state,before);
  assert.ok(result.policies[0][0]>0.99);assert.ok(result.outcomes.win>0.99);assert.equal(result.simulations,144);
  for(const row of result.cells)for(const c of row)assert.equal(c.win+c.draw+c.loss,4);
  const changed={...state,rng:987654321};assert.deepEqual(await analyzeStrategy(changed,data,{samples:4,seed:42}),result);
});
test('ten-round survival is a draw and not rewarded for leftover HP',async()=>{
  const {state,data}=fixture();state.round=9;data.moves[0].SideEffect=[];data.moves[0].SideEffectArg=[];
  state.fighters[0].hp=20;state.fighters[1].hp=80;
  const result=await analyzeStrategy(state,data,{samples:2});assert.equal(result.outcomes.win,0);assert.equal(result.outcomes.loss,0);assert.ok(Math.abs(result.outcomes.draw-1)<1e-9);result.matrix.flat().forEach(x=>assert.equal(x,0.5));
});
test('analysis reproduces full rollouts, reports progress and carries experimental limitations',async()=>{
  const {state,data}=fixture();state.fighters.forEach(f=>f.moves[0].pp=0);state.limitations=[{name:'测试',warnings:['未结算']}];
  const progress=[];const options={samples:2,seed:17,onProgress:p=>progress.push(p)};
  const a=await analyzeStrategy(state,data,options),b=await analyzeStrategy(state,data,{samples:2,seed:17});assert.deepEqual(a,b);assert.deepEqual(a.limitations,state.limitations);assert.equal(progress.at(-1).completed,a.simulations);assert.equal(progress.at(-1).total,a.simulations);
  assert.ok(Math.abs(Object.values(a.outcomes).reduce((s,x)=>s+x,0)-1)<1e-8);
  assert.ok(a.policies.every(p=>Math.abs(p.reduce((s,x)=>s+x,0)-1)<1e-8));
  await assert.rejects(analyzeStrategy({...state,result:'draw'},data));await assert.rejects(analyzeStrategy(state,data,{samples:0}));
});
function longFixture(){
  const moves=[1,2,3,4].map(ID=>({ID,Name:'技能'+ID,Category:ID===3?4:ID===2?2:1,Type:1,MaxPP:12,Power:ID===3?0:48,Priority:ID===4?1:0,MustHit:ID!==4,Accuracy:85,SideEffect:ID===1?[29,11]:ID===3?[4,44]:[],SideEffectArg:ID===1?[18,100]:ID===3?[0,100,1,2]:[]}));
  const stats={hp:260,atk:160,def:130,spAtk:150,spDef:140,spd:150};
  const data={moves,effects:[{id:29,argsNum:1,info:'固定'},{id:11,argsNum:1,info:'中毒'},{id:4,argsNum:3,info:'能力'},{id:44,argsNum:1,info:'减半'}],types:[{id:1,en:['normal']}],relations:[{type:'normal',Opponent:[{type:'normal',multiple:1}]}],monsters:[1,2].map(ID=>({ID,DefName:'精灵'+ID,Type:1,stats,regularMoveIds:[1,2,3,4],fifthMoveIds:[]}))};
  const state=createBattle({seed:3,mode:'experimental',fighters:[{monsterId:1,moveIds:[1,2,3,4],stats},{monsterId:2,moveIds:[1,2,3,4],stats:{...stats,spd:90,hp:240}}]},data);
  state.limitations=[{name:'测试',warnings:['未结算'],rawEffects:{ids:[29],args:[18]}}];
  state.fighters[0].effects=[{id:44,kind:'round',turns:2,hits:null,shield:null},{id:49,kind:'round',turns:null,hits:null,shield:25}];
  state.fighters[1].statuses=[{id:1,turns:null},{id:6,turns:2}];
  state.fighters[0].stages.atk=1;state.fighters[1].stages.def=-1;state.fighters[0].shield=15;state.fighters[1].barrier=10;
  state.events=[{round:0,text:'开局',side:0,restored:[{moveId:1,amount:0}]}];
  return {state,data};
}
test('fast battle clone matches structuredClone values and does not share mutated records',()=>{
  const {state,data}=longFixture();
  const played=stepBattle(state,[3,1],data);
  const fast=cloneBattleState(played),legacy=structuredClone(played);
  assert.deepEqual(fast,legacy);
  assert.notEqual(fast.fighters,played.fighters);assert.notEqual(fast.fighters[0],played.fighters[0]);
  assert.notEqual(fast.fighters[0].stats,played.fighters[0].stats);assert.notEqual(fast.fighters[0].stages,played.fighters[0].stages);
  assert.notEqual(fast.fighters[0].moves,played.fighters[0].moves);assert.notEqual(fast.fighters[0].moves[0],played.fighters[0].moves[0]);
  assert.notEqual(fast.fighters[0].effects,played.fighters[0].effects);assert.notEqual(fast.fighters[0].effects[0],played.fighters[0].effects[0]);
  assert.notEqual(fast.fighters[1].statuses,played.fighters[1].statuses);assert.notEqual(fast.fighters[1].statuses[0],played.fighters[1].statuses[0]);
  assert.notEqual(fast.events,played.events);
  const before=structuredClone(played);
  fast.fighters[0].hp=1;fast.fighters[0].stats.atk=1;fast.fighters[0].stages.atk=6;fast.fighters[0].moves[0].pp=0;
  fast.fighters[0].effects[0].turns=9;fast.fighters[1].statuses[0].turns=9;fast.fighters[0].shield=99;fast.events.push({round:2,text:'新'});
  assert.deepEqual(played,before);
});
test('default strategy path matches the structuredClone implementation bit for bit',async()=>{
  const {state,data}=longFixture();
  const options={samples:1,seed:20261009,iterations:400};
  const modern=await analyzeStrategy(state,data,options);
  const legacy=await analyzeStrategy(state,data,{...options,clone:structuredClone});
  assert.deepEqual(modern,legacy);
  assert.equal(modern.approximate,undefined);
  assert.equal(modern.continuation,'后续回合按单回合战术评分计算双方混合策略；评分包含体力、能力等级与可用 PP。');
  let fast=state,old=state;
  for(let turn=0;turn<4&&!fast.result;turn++){
    const action=[legalActions(fast,0)[0],legalActions(fast,1)[1]];
    const nextFast=stepBattle(fast,action,data),nextOld=stepBattle(old,action,data,structuredClone);
    assert.deepEqual(nextFast,nextOld);fast=nextFast;old=nextOld;
  }
});
test('merged cell partitions match the full analysis for every worker count',async()=>{
  const {state,data}=longFixture();
  const options={samples:1,seed:99,iterations:300};
  const full=await analyzeStrategy(state,data,options);
  for(const workers of [1,2,3,8]){
    const chunks=partitionCells(full.actions[0].length,full.actions[1].length,workers);
    assert.equal(chunks.length,Math.min(workers,full.actions[0].length*full.actions[1].length));
    const partials=await Promise.all(chunks.map(pairs=>rolloutCells(state,data,{samples:options.samples,seed:options.seed,pairs})));
    const merged=assembleStrategy(state,full.actions,mergeCells(full.actions,partials),options);
    assert.deepEqual(merged,full);
  }
});
function analyzeWithWorkers(state,data,workers,options){
  const actions=[legalActions(state,0),legalActions(state,1)];
  const chunks=partitionCells(actions[0].length,actions[1].length,workers);
  return new Promise((resolve,reject)=>{
    const partials=new Array(chunks.length);let pending=chunks.length;
    for(let index=0;index<chunks.length;index++){
      const worker=new Worker(new URL('./strategy-worker.mjs',import.meta.url));
      const payload={id:index+1,state,data,options,pairs:chunks[index]};
      worker.on('message',message=>{
        if(message.ready){worker.postMessage(payload);return;}
        if(message.progress)return;
        worker.terminate();
        if(message.error){reject(new Error(message.error));return;}
        partials[index]=message.partial;
        if(--pending===0)resolve(assembleStrategy(state,actions,mergeCells(actions,partials),options));
      });
      worker.on('error',reject);
    }
  });
}
test('worker pool results do not depend on the worker count',async()=>{
  const {state,data}=longFixture();
  const options={samples:1,seed:99,iterations:300};
  const direct=await analyzeStrategy(state,data,options);
  const one=await analyzeWithWorkers(state,data,1,options);
  const three=await analyzeWithWorkers(state,data,3,options);
  assert.deepEqual(one,direct);assert.deepEqual(three,direct);
});
test('expectedDamage models multi-hit, fixed damage after hit, and poison', () => {
  const stats = { hp: 320, atk: 120, def: 100, spAtk: 150, spDef: 100, spd: 100 };
  const data = {
    moves: [
      { ID: 1, Category: 2, Type: 1, Power: 80, Accuracy: 100, MustHit: true, SideEffect: [31], SideEffectArg: [2, 4] },
      { ID: 2, Category: 2, Type: 1, Power: 60, Accuracy: 100, MustHit: true, SideEffect: [93], SideEffectArg: [100, 400] },
      { ID: 3, Category: 2, Type: 1, Power: 40, Accuracy: 100, MustHit: true, SideEffect: [11], SideEffectArg: [100] },
    ],
    effects: [{ id: 31, argsNum: 2 }, { id: 93, argsNum: 2 }, { id: 11, argsNum: 1 }],
    types: [{ id: 1, en: ['n'] }],
    relations: [{ type: 'n', Opponent: [{ type: 'n', multiple: 1 }] }],
    monsters: [{ ID: 1, Type: 1, stats }],
  };
  const self = { level: 100, type: 1, stats, stages: { atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0 }, moves: [{ id: 1, pp: 5 }, { id: 2, pp: 5 }, { id: 3, pp: 5 }], maxHp: 320, hp: 320, effects: [], traits: [] };
  const target = { level: 100, type: 1, stats, stages: { atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0 }, maxHp: 320, hp: 320, shield: 0, barrier: 0, effects: [], traits: [] };
  const multi = expectedDamage(self, target, data.moves[0], data, null);
  const single = expectedDamage(self, target, { ...data.moves[0], SideEffect: [], SideEffectArg: [] }, data, null);
  assert.ok(multi.dealt > single.dealt * 2.5);
  const fixed = expectedDamage(self, target, data.moves[1], data, null);
  assert.ok(fixed.dealt >= 400);
  const poison = expectedDamage(self, target, data.moves[2], data, null);
  assert.ok(poison.dealt >= 40);
});

test('expectedDamage absorbs shields per hit and does not multiply leftover shield', () => {
  const stats = { hp: 800, atk: 100, def: 100, spAtk: 160, spDef: 100, spd: 100 };
  const stages = { atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0 };
  const data = {
    moves: [
      { ID: 1, Category: 2, Type: 1, Power: 80, Accuracy: 100, MustHit: true, SideEffect: [31], SideEffectArg: [2, 2] },
      { ID: 2, Category: 2, Type: 1, Power: 80, Accuracy: 100, MustHit: true, SideEffect: [], SideEffectArg: [] },
      { ID: 3, Category: 1, Type: 7, Power: 80, Accuracy: 100, MustHit: true, SideEffect: [35], SideEffectArg: [] },
      { ID: 4, Category: 2, Type: 1, Power: 80, Accuracy: 100, MustHit: true, SideEffect: [6], SideEffectArg: [4] },
    ],
    effects: [{ id: 31, argsNum: 2 }, { id: 35, argsNum: 0 }, { id: 6, argsNum: 1 }],
    types: [{ id: 1, en: ['n'] }, { id: 7, en: ['fire'] }],
    relations: [{ type: 'n', Opponent: [{ type: 'n', multiple: 1 }] }, { type: 'fire', Opponent: [{ type: 'n', multiple: 1 }] }],
    monsters: [{ ID: 1, Type: 1, stats }],
  };
  const self = { level: 100, type: 1, stats, stages, moves: [{ id: 1, pp: 5 }], maxHp: 800, hp: 800, effects: [], traits: [] };
  const target = { level: 100, type: 1, stats, stages: { ...stages }, maxHp: 800, hp: 800, shield: 0, barrier: 0, effects: [], traits: [] };
  const one = expectedDamage(self, target, data.moves[1], data, null);
  const shielded = { ...target, shield: 30, effects: [{ id: 49, kind: 'round', turns: null, hits: null, shield: 10 }] };
  const two = expectedDamage(self, shielded, data.moves[0], data, null);
  assert.equal(two.dealt, one.dealt * 2 - 40);
  assert.ok(Math.abs(two.dealt - (one.dealt - 40) * 2) > 1);
  const blocked = { ...target, effects: [{ id: 46, kind: 'round', turns: null, hits: 1, shield: null }] };
  const afterBlock = expectedDamage(self, blocked, data.moves[0], data, null);
  // Multi-hit moves settle as one combined strike (#41), so a 1-hit block absorbs the entire move.
  assert.equal(afterBlock.dealt, 0);
  const punished = { ...target, stages: { ...stages, spAtk: 2, spDef: 1, spd: 1 } };
  const plainPunish = expectedDamage({ ...self, stages: { ...stages } }, target, data.moves[2], data, null);
  const buffedPunish = expectedDamage(self, punished, data.moves[2], data, null);
  assert.ok(buffedPunish.dealt > plainPunish.dealt);
  const burning = { ...target, effects: [{ id: 41, kind: 'round', turns: 2, hits: null, shield: null }] };
  const fire = expectedDamage(self, burning, data.moves[2], data, null);
  const open = expectedDamage(self, target, data.moves[2], data, null);
  assert.ok(fire.dealt < open.dealt);
  assert.ok(fire.dealt > open.dealt * 0.4);
  const recoil = expectedDamage(self, target, data.moves[3], data, null);
  assert.equal(recoil.heal, 0);
  assert.equal(recoil.recoil, recoil.dealt / 4);
});

test('approximate continuation is opt-in, deterministic, and labeled as a different result',async()=>{
  const {state,data}=longFixture();
  const options={samples:1,seed:11,iterations:200};
  const exact=await analyzeStrategy(state,data,options);
  const approx=await analyzeStrategy(state,data,{...options,approximate:true});
  const again=await analyzeStrategy(state,data,{...options,approximate:true});
  assert.deepEqual(approx,again);
  assert.equal(approx.approximate,true);
  assert.notEqual(approx.continuation,exact.continuation);
  assert.match(approx.notice,/快速近似/);
  assert.ok(approx.matrix.flat().some((v,i,a)=>v!==exact.matrix.flat()[i]) || approx.continuation!==exact.continuation);
  assert.ok(approx.policies.every(p=>Math.abs(p.reduce((s,x)=>s+x,0)-1)<1e-8));
});

test('expectedDamage mirrors #41 variable power (burn, generic vs extra boosts) and single-pass multi-hit', () => {
  const stats = { hp: 800, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 200 };
  const stages = { atk: 0, def: 0, spAtk: 0, spDef: 0, accuracy: 0, spd: 0 };
  const data = {
    moves: [
      { ID: 1, Category: 1, Type: 1, Power: 100, Accuracy: 100, MustHit: true, SideEffect: [], SideEffectArg: [] },
      { ID: 2, Category: 1, Type: 1, Power: 100, Accuracy: 100, MustHit: true, SideEffect: [2], SideEffectArg: [] },
      { ID: 3, Category: 1, Type: 1, Power: 0, Accuracy: 100, MustHit: true, SideEffect: [61], SideEffectArg: [] },
      { ID: 4, Category: 1, Type: 1, Power: 80, Accuracy: 100, MustHit: true, AtkNum: 2, SideEffect: [], SideEffectArg: [] },
    ],
    effects: [{ id: 2, argsNum: 0 }, { id: 61, argsNum: 0 }],
    types: [{ id: 1, en: ['n'] }],
    relations: [{ type: 'n', Opponent: [{ type: 'n', multiple: 1 }] }],
    monsters: [{ ID: 1, Type: 1, stats }],
  };
  const burnedSelf = { level: 100, type: 1, stats, stages, moves: [{ id: 1, pp: 5 }, { id: 2, pp: 5 }, { id: 3, pp: 5 }, { id: 4, pp: 5 }], maxHp: 800, hp: 800, effects: [], traits: [], statuses: [{ id: 3, turns: 3 }] };
  const cleanSelf = { ...burnedSelf, statuses: [] };
  const target = { level: 100, type: 1, stats, stages: { ...stages }, maxHp: 800, hp: 800, shield: 0, barrier: 0, effects: [], traits: [], statuses: [] };
  const lowTarget = { ...target, hp: 300 };

  // Fixed power is halved by burn; variable power (effect 2 at <50% HP, and effect 61) is NOT halved.
  const normalClean = expectedDamage(cleanSelf, target, data.moves[0], data, null);
  const normalBurn = expectedDamage(burnedSelf, target, data.moves[0], data, null);
  assert.ok(normalBurn.dealt < normalClean.dealt * 0.6);

  const varLowClean = expectedDamage(cleanSelf, lowTarget, data.moves[1], data, null);
  const varLowBurn = expectedDamage(burnedSelf, lowTarget, data.moves[1], data, null);
  assert.equal(varLowBurn.dealt, varLowClean.dealt);

  const zeroVarClean = expectedDamage(cleanSelf, target, data.moves[2], data, null);
  const zeroVarBurn = expectedDamage(burnedSelf, target, data.moves[2], data, null);
  assert.equal(zeroVarBurn.dealt, zeroVarClean.dealt);
  assert.equal(zeroVarClean.dealt, normalClean.dealt);

  // Under variable power: generic boost aura (776 = 2x, AMP) is suppressed, while extra aura (693 / 1179, AMP_EXTRA) applies.
  const ampSelf = {
    ...cleanSelf,
    effects: [
      { id: 776, kind: 'turn', turns: 2, spec: { op: 'outgoingMul', a: 2, attacksOnly: true } },
      { id: 693, kind: 'turn', turns: 2, spec: { op: 'outgoingMul', a: 1.5, attacksOnly: true, extra: true } },
    ],
  };
  const normalAmp = expectedDamage(ampSelf, target, data.moves[0], data, null);
  const varAmp = expectedDamage(ampSelf, target, data.moves[2], data, null);
  assert.equal(normalAmp.dealt, Math.floor(Math.floor(normalClean.dealt * 2) * 1.5));
  assert.equal(varAmp.dealt, Math.floor(zeroVarClean.dealt * 1.5));

  // Multi-hit commits 1179 count-based outgoing aura ONCE per move and applies incoming flat reduction ONCE.
  const chargeSelf = {
    ...cleanSelf,
    effects: [{ id: 1179, kind: 'turn', turns: null, countBased: true, spec: { op: 'outgoingMul', a: 1.5, attacksOnly: true, extra: true, left: 1 } }],
  };
  const boostedMulti = expectedDamage(chargeSelf, target, data.moves[3], data, null, { commitCharges: true });
  assert.equal(chargeSelf.effects.length, 0);
  const flatTarget = { ...target, effects: [{ id: 408, kind: 'turn', turns: 2, spec: { op: 'incoming', kind: 'attack', flat: 50 } }] };
  const oneHit = expectedDamage(cleanSelf, target, { ...data.moves[3], AtkNum: 1 }, data, null);
  const twoHitsFlat = expectedDamage(cleanSelf, flatTarget, data.moves[3], data, null);
  assert.equal(twoHitsFlat.dealt, oneHit.dealt * 2 - 50);
  assert.ok(boostedMulti.dealt > oneHit.dealt * 2);
});

test('rolloutCells splits challenger identity evenly for even samples, randomly assigns odd tail, and respects pinned challenger (#40)', async () => {
  const scheduleEven = trialSchedule(10, 42);
  assert.equal(scheduleEven.mode, 'split');
  assert.equal(scheduleEven.oddChallenger, null);
  assert.deepEqual(scheduleEven.challengers, [0, 1, 0, 1, 0, 1, 0, 1, 0, 1]);

  const scheduleOdd = trialSchedule(5, 42);
  assert.equal(scheduleOdd.mode, 'split');
  assert.ok(scheduleOdd.oddChallenger === 0 || scheduleOdd.oddChallenger === 1);
  assert.deepEqual(scheduleOdd.challengers.slice(0, 4), [0, 1, 0, 1]);
  assert.equal(scheduleOdd.challengers[4], scheduleOdd.oddChallenger);

  const moves = [1, 2, 3, 4].map((ID) => ({ ID, Name: '猛击' + ID, Category: 1, Type: 1, MaxPP: 10, Power: 120, Priority: 0, MustHit: true, Accuracy: 100, SideEffect: [], SideEffectArg: [] }));
  const stats = { hp: 50, atk: 200, def: 50, spAtk: 100, spDef: 50, spd: 100 };
  const data = {
    moves,
    effects: [],
    types: [{ id: 1, en: ['normal'] }],
    relations: [{ type: 'normal', Opponent: [{ type: 'normal', multiple: 1 }] }],
    monsters: [1, 2].map((ID) => ({ ID, DefName: '精灵' + ID, Type: 1, stats, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: [] })),
  };
  const state = createBattle({
    seed: 10,
    mode: 'experimental',
    fighters: [
      { monsterId: 1, moveIds: [1, 2, 3, 4], stats },
      { monsterId: 2, moveIds: [1, 2, 3, 4], stats },
    ],
  }, data);
  const forcedAura = { id: 694, kind: 'turn', turns: 3, hits: null, shield: null, spec: { op: 'forceFirst', attacksOnly: true, tier: 1 } };
  state.fighters.forEach((f) => { f.effects = [{ ...forcedAura }]; });

  // Under same-tier 必先, challenged side (1 - challenger) acts first and OHKOs.
  const splitEven = await analyzeStrategy(state, data, { samples: 10, seed: 77, iterations: 2000 });
  assert.equal(splitEven.challengerMode, 'split');
  assert.deepEqual(splitEven.identityCounts, [5, 5]);
  assert.equal(splitEven.oddChallenger, null);
  assert.deepEqual(splitEven.cells[0][0].byIdentity, [
    { win: 0, draw: 0, loss: 5, n: 5 },
    { win: 5, draw: 0, loss: 0, n: 5 },
  ]);
  assert.ok(splitEven.byIdentity[0].outcomes.win < 0.01);
  assert.ok(splitEven.byIdentity[1].outcomes.win > 0.99);
  assert.ok(Math.abs(splitEven.outcomes.win - 0.5) < 0.01);

  const splitOdd = await analyzeStrategy(state, data, { samples: 5, seed: 77, iterations: 400 });
  assert.equal(splitOdd.challengerMode, 'split');
  assert.ok(splitOdd.oddChallenger === 0 || splitOdd.oddChallenger === 1);
  assert.equal(splitOdd.identityCounts[0] + splitOdd.identityCounts[1], 5);
  assert.equal(splitOdd.identityCounts[splitOdd.oddChallenger], 3);
  assert.equal(splitOdd.identityCounts[1 - splitOdd.oddChallenger], 2);
  const workerOdd = await analyzeWithWorkers(state, data, 2, { samples: 5, seed: 77, iterations: 400 });
  assert.deepEqual(workerOdd, splitOdd);

  const pinnedA = await analyzeStrategy(state, data, { samples: 6, seed: 77, iterations: 400, challenger: 0 });
  assert.equal(pinnedA.challengerMode, 0);
  assert.deepEqual(pinnedA.identityCounts, [6, 0]);
  assert.equal(pinnedA.byIdentity[1].outcomes, null);
  assert.ok(pinnedA.outcomes.win < 0.01 && pinnedA.outcomes.loss > 0.99);

  const pinnedB = await analyzeStrategy(state, data, { samples: 6, seed: 77, iterations: 400, challenger: 1 });
  assert.equal(pinnedB.challengerMode, 1);
  assert.deepEqual(pinnedB.identityCounts, [0, 6]);
  assert.equal(pinnedB.byIdentity[0].outcomes, null);
  assert.ok(pinnedB.outcomes.win > 0.99 && pinnedB.outcomes.loss < 0.01);
});
