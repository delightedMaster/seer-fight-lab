// Consolidated test suite: strategy.test.mjs, strategy-search.test.mjs, strategy-mcts.test.mjs, autoplay.test.mjs
import test, {describe} from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {createBattle, stepBattle, cloneBattleState} from '../../engine.mjs';
import {legalActions, solveMatrix, analyzeStrategy, rolloutCells, partitionCells, mergeCells, assembleStrategy, expectedDamage, trialSchedule} from '../../strategy.mjs';
import {evaluateStateValue, expectedStepState, eliminateDominated, pruneLegalActions, searchTurnReport, planBattleWithSearch, DEFAULT_SEARCH_OPTIONS} from '../../strategy-search.mjs';
import {mainLineActions, samplePolicyIndex, chooseFromStrategy, canReuseStrategyReport, runAutoPlayLoop, estimateRemainingMs, formatEta, branchLineCandidates, mergeBranchCandidates, roundActionStats, simulateActionLine, coerceReplayActions, summarizeBranchDisplay, summarizeBranchDisplayForSide, perspectiveOutcomes, isBranchingRound} from '../../autoplay.mjs';
import {mctsTurnReport, planBattleWithMcts} from '../../strategy-mcts.mjs';
import {makeBattleRecord, replayBattleRecord} from '../../records.mjs';

describe('strategy', () => {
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
      const worker=new Worker(new URL('../../strategy-worker.mjs',import.meta.url));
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
});

describe('strategy-search', () => {
function miniBattle() {
  const boost = {
    ID: 10,
    Name: '强化',
    Category: 4,
    Type: 1,
    Power: 0,
    Priority: 0,
    MaxPP: 10,
    Accuracy: 100,
    MustHit: true,
    SideEffect: [4],
    SideEffectArg: [2, 100, 2],
  };
  const blast = {
    ID: 11,
    Name: '大招',
    Category: 2,
    Type: 1,
    Power: 120,
    Priority: 0,
    MaxPP: 10,
    Accuracy: 100,
    MustHit: true,
    SideEffect: [],
    SideEffectArg: [],
  };
  const poke = {
    ID: 12,
    Name: '弱攻',
    Category: 2,
    Type: 1,
    Power: 20,
    Priority: 0,
    MaxPP: 10,
    Accuracy: 100,
    MustHit: true,
    SideEffect: [],
    SideEffectArg: [],
  };
  const wait = {
    ID: 13,
    Name: '撞击',
    Category: 1,
    Type: 1,
    Power: 10,
    Priority: 0,
    MaxPP: 10,
    Accuracy: 100,
    MustHit: true,
    SideEffect: [],
    SideEffectArg: [],
  };
  const stats = { hp: 200, atk: 80, def: 80, spAtk: 120, spDef: 80, spd: 100 };
  const data = {
    moves: [boost, blast, poke, wait],
    effects: [{ id: 4, argsNum: 3, info: '能力' }],
    types: [{ id: 1, en: ['grass'] }],
    relations: [{ type: 'grass', Opponent: [{ type: 'grass', multiple: 1 }] }],
    monsters: [
      { ID: 1, DefName: 'A', Type: 1, stats, regularMoveIds: [10, 11, 12, 13], fifthMoveIds: [] },
      { ID: 2, DefName: 'B', Type: 1, stats: { ...stats, spd: 50 }, regularMoveIds: [12, 13, 10, 11], fifthMoveIds: [] },
    ],
  };
  const state = createBattle(
    {
      seed: 1,
      fighters: [
        { monsterId: 1, moveIds: [10, 11, 12, 13], stats },
        { monsterId: 2, moveIds: [12, 13, 10, 11], stats: { ...stats, spd: 50 } },
      ],
    },
    data
  );
  return { state, data };
}

test('eliminateDominated removes weak row', () => {
  const matrix = [[0.3, 0.3], [0.6, 0.6]];
  const { keepA } = eliminateDominated(matrix);
  assert.deepEqual(keepA, [false, true]);
});

test('eliminateDominated keeps better column for side B (minimizer)', () => {
  const matrix = [[0.9, 0.4], [0.85, 0.35]];
  const { keepB } = eliminateDominated(matrix);
  assert.deepEqual(keepB, [false, true]);
});

test('search is deterministic for same seed and depth', () => {
  const { state, data } = miniBattle();
  const options = { fixedDepth: 2, seed: 42, timeBudgetMs: null, nodeBudget: 4000 };
  const a = searchTurnReport(state, data, options);
  const b = searchTurnReport(state, data, options);
  assert.deepEqual(a.matrix, b.matrix);
  assert.deepEqual(a.policies, b.policies);
  assert.equal(a.searchStats.nodes, b.searchStats.nodes);
});

test('deeper search favors setup before spam in synthetic matchup', () => {
  const { state, data } = miniBattle();
  state.fighters[1].hp = 400;
  state.fighters[1].maxHp = 400;
  const shallow = searchTurnReport(state, data, { fixedDepth: 1, seed: 7, timeBudgetMs: null, nodeBudget: 30000 });
  const deep = searchTurnReport(state, data, { fixedDepth: 3, seed: 7, timeBudgetMs: null, nodeBudget: 30000 });
  const boostIdx = deep.actions[0].indexOf(10);
  const blastIdx = deep.actions[0].indexOf(11);
  assert.ok(boostIdx >= 0 && blastIdx >= 0);
  const mean = (row) => row.reduce((a, b) => a + b, 0) / row.length;
  assert.equal(shallow.searchDepth, 1);
  assert.equal(deep.searchDepth, 3);
  assert.ok(mean(shallow.matrix[blastIdx]) > mean(shallow.matrix[boostIdx]));
  assert.ok(mean(deep.matrix[boostIdx]) > mean(deep.matrix[blastIdx]));
});

test('evaluateStateValue prefers ahead HP', () => {
  const { state, data } = miniBattle();
  state.fighters[0].hp = 180;
  state.fighters[1].hp = 40;
  const v = evaluateStateValue(state, data);
  assert.ok(v > 0.55);
});

test('search stage changes use game indices: 4 speed, 5 accuracy', () => {
  const { state, data } = miniBattle();
  const speed = {
    ID: 14, Name: '加速', Category: 4, Type: 1, Power: 0, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [4], SideEffectArg: [4, 100, 2],
  };
  const aim = {
    ID: 15, Name: '聚焦', Category: 4, Type: 1, Power: 0, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [4], SideEffectArg: [5, 100, 1],
  };
  data.moves.push(speed, aim);
  state.fighters[0].moves.push({ id: 14, pp: 10, fifth: false }, { id: 15, pp: 10, fifth: false });
  const sped = expectedStepState(state, [14, 12], data);
  assert.equal(sped.fighters[0].stages.spd, 2);
  assert.equal(sped.fighters[0].stages.accuracy, 0);
  const aimed = expectedStepState(state, [15, 12], data);
  assert.equal(aimed.fighters[0].stages.accuracy, 1);
  assert.equal(aimed.fighters[0].stages.spd, 0);
  state.fighters[0].stages.spd = 6;
  assert.equal(pruneLegalActions(state, 0, data).includes(14), false);
  assert.equal(pruneLegalActions(state, 0, data).includes(15), true);
  state.fighters[0].stages.spd = 0;
  state.fighters[0].stages.accuracy = 6;
  assert.equal(pruneLegalActions(state, 0, data).includes(15), false);
  assert.equal(pruneLegalActions(state, 0, data).includes(14), true);
});

test('search step matches engine priority, speed ties, recoil, and effect 39/52', () => {
  const { state, data } = miniBattle();
  state.fighters[0].hp = 1;
  state.fighters[1].hp = 1;
  state.fighters[0].stats.spd = 50;
  state.fighters[1].stats.spd = 200;
  const priorityMove = {
    ID: 16, Name: '先制', Category: 2, Type: 1, Power: 200, Priority: 3, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [], SideEffectArg: [],
  };
  data.moves.push(priorityMove);
  state.fighters[0].moves[0] = { id: 16, pp: 10, fifth: false };
  const byPriority = expectedStepState(state, [16, 11], data);
  const enginePriority = stepBattle(state, [16, 11], data);
  assert.equal(byPriority.result, 'A');
  assert.equal(enginePriority.result, 'A');

  const tied = miniBattle();
  tied.state.fighters[0].hp = 1;
  tied.state.fighters[1].hp = 1;
  tied.state.fighters[1].stats.spd = 100;
  tied.state.fighters[1].stages.spd = 0;
  const searched = expectedStepState(tied.state, [11, 11], tied.data);
  const played = stepBattle(tied.state, [11, 11], tied.data);
  assert.equal(searched.result, played.result);
  assert.equal(searched.fighters[0].hp <= 0, played.fighters[0].hp <= 0);

  const recoil = miniBattle();
  const bite = {
    ID: 17, Name: '反伤', Category: 2, Type: 1, Power: 80, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [6], SideEffectArg: [1],
  };
  recoil.data.moves.push(bite);
  recoil.data.effects.push({ id: 6, argsNum: 1, info: '反伤' });
  recoil.state.fighters[0].moves[0] = { id: 17, pp: 10, fifth: false };
  recoil.state.fighters[0].hp = 20;
  recoil.state.fighters[0].stats.spd = 200;
  recoil.state.fighters[1].hp = 400;
  recoil.state.fighters[1].maxHp = 400;
  const recoiled = expectedStepState(recoil.state, [17, 11], recoil.data);
  assert.equal(recoiled.fighters[0].hp, 0);
  assert.ok(recoiled.fighters[1].hp < recoiled.fighters[1].maxHp);
  assert.equal(recoiled.fighters[1].moves.find((slot) => slot.id === 11).pp, 10);

  const drain = miniBattle();
  const sap = {
    ID: 18, Name: '干扰', Category: 4, Type: 1, Power: 0, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [39], SideEffectArg: [100, 20],
  };
  drain.data.moves.push(sap);
  drain.data.effects.push({ id: 39, argsNum: 2, info: 'PP' });
  drain.state.fighters[0].moves[0] = { id: 18, pp: 10, fifth: false };
  drain.state.fighters[0].stats.spd = 180;
  drain.state.fighters[1].stats.spd = 40;
  drain.state.fighters[1].moves.forEach((slot) => { slot.pp = 1; });
  const drained = expectedStepState(drain.state, [18, 11], drain.data);
  assert.equal(drained.fighters[0].hp, drain.state.fighters[0].hp);
  assert.ok(drained.fighters[1].moves.every((slot) => slot.pp === 0));
  // Slower caster of SE#39 does not preempt a faster foe's 1-PP attack (skillEffect timing).
  drain.state.fighters[0].hp = 1000;
  drain.state.fighters[0].maxHp = 1000;
  drain.state.fighters[0].stats.spd = 40;
  drain.state.fighters[1].stats.spd = 180;
  const slowDrained = expectedStepState(drain.state, [18, 11], drain.data);
  assert.ok(slowDrained.fighters[0].hp < drain.state.fighters[0].hp);
  assert.ok(slowDrained.fighters[1].moves.every((slot) => slot.pp === 0));

  const veil = miniBattle();
  const swing = {
    ID: 19, Name: '非必中', Category: 2, Type: 1, Power: 80, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: false, SideEffect: [], SideEffectArg: [],
  };
  veil.data.moves.push(swing);
  veil.state.fighters[1].moves[0] = { id: 19, pp: 8, fifth: false };
  veil.state.fighters[0].effects = [{ id: 52, kind: 'turn', turns: 2, gate: 'skill', born: 0, spec: { op: 'foeForceMiss' } }];
  veil.state.fighters[0].stats.spd = 200;
  veil.state.fighters[1].stats.spd = 40;
  const missed = expectedStepState(veil.state, [12, 19], veil.data);
  assert.equal(missed.fighters[0].hp, veil.state.fighters[0].hp);
  assert.equal(missed.fighters[1].moves.find((slot) => slot.id === 19).pp, 7);

  const aura = miniBattle();
  aura.state.fighters[1].hp = 600;
  aura.state.fighters[1].maxHp = 600;
  aura.state.fighters[0].effects = [{
    id: 53, kind: 'turn', turns: 2, gate: 'skill', born: 0, spec: { op: 'outgoingMul', a: 2, attacksOnly: true },
  }];
  const plainState = miniBattle().state;
  plainState.fighters[1].hp = 600;
  plainState.fighters[1].maxHp = 600;
  const doubled = expectedStepState(aura.state, [11, 12], aura.data);
  const plain = expectedStepState(plainState, [11, 12], aura.data);
  assert.ok(plain.fighters[1].hp - doubled.fighters[1].hp > 20);
});

test('legacy stepBattle unchanged when search only plans', () => {
  const { state, data } = miniBattle();
  const before = stepBattle(state, [11, 12], data);
  planBattleWithSearch(state, data, { fixedDepth: 1, seed: 1 }, { mainLineActions });
  const after = stepBattle(state, [11, 12], data);
  assert.deepEqual(before, after);
});

test('searchTurnReport and planBattleWithSearch split or pin challenger identity (#40)', () => {
  const stats = { hp: 50, atk: 200, def: 50, spAtk: 100, spDef: 50, spd: 100 };
  const moves = [1, 2, 3, 4].map((ID) => ({ ID, Name: '猛击' + ID, Category: 1, Type: 1, MaxPP: 10, Power: 120, Priority: 0, MustHit: true, Accuracy: 100, SideEffect: [], SideEffectArg: [] }));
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

  const split = searchTurnReport(state, data, { fixedDepth: 2, seed: 5, timeBudgetMs: null, nodeBudget: 2000 });
  assert.equal(split.challengerMode, 'split');
  assert.deepEqual(split.identityCounts, [500, 500]);
  assert.equal(split.byIdentity[0].outcomes.win, 0);
  assert.equal(split.byIdentity[1].outcomes.win, 1);
  assert.ok(Math.abs(split.outcomes.win - 0.5) < 1e-6);

  const pinned0 = searchTurnReport(state, data, { fixedDepth: 2, seed: 5, challenger: 0, timeBudgetMs: null, nodeBudget: 2000 });
  assert.equal(pinned0.challengerMode, 0);
  assert.equal(pinned0.byIdentity[0].outcomes.win, 0);
  assert.equal(pinned0.byIdentity[1].outcomes, null);
  assert.equal(pinned0.outcomes.win, 0);

  const pinned1 = searchTurnReport(state, data, { fixedDepth: 2, seed: 5, challenger: 1, timeBudgetMs: null, nodeBudget: 2000 });
  assert.equal(pinned1.challengerMode, 1);
  assert.equal(pinned1.byIdentity[1].outcomes.win, 1);
  assert.equal(pinned1.byIdentity[0].outcomes, null);
  assert.equal(pinned1.outcomes.win, 1);

  const planSplit = planBattleWithSearch(state, data, { fixedDepth: 1, seed: 5 }, { mainLineActions });
  assert.equal(planSplit.challengerMode, 'split');
  assert.ok(planSplit.rounds[0].order.identityDependent);
  assert.match(planSplit.rounds[0].order.label, /视挑战方身份而定/);

  const planFixed = planBattleWithSearch(state, data, { fixedDepth: 1, seed: 5, challenger: 1 }, { mainLineActions });
  assert.equal(planFixed.challengerMode, 1);
  assert.equal(planFixed.rounds[0].order.first, 0);
});

test('search directly executes real stepBattle mechanics (clear buffs 33, hit block 46, heal 43)', () => {
  const { state, data } = miniBattle();
  const clearMove = {
    ID: 20, Name: '消强', Category: 1, Type: 1, Power: 70, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [33], SideEffectArg: [],
  };
  const guardMove = {
    ID: 21, Name: '神盾', Category: 4, Type: 1, Power: 0, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [46], SideEffectArg: [1],
  };
  const healMove = {
    ID: 22, Name: '再生', Category: 4, Type: 1, Power: 0, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [43], SideEffectArg: [2],
  };
  data.moves.push(clearMove, guardMove, healMove);
  data.effects.push(
    { id: 33, argsNum: 0, info: '消除强化' },
    { id: 46, argsNum: 1, info: '抵挡攻击' },
    { id: 43, argsNum: 1, info: '恢复体力' },
  );
  state.fighters[0].moves[0] = { id: 20, pp: 10, fifth: false };
  state.fighters[0].moves[1] = { id: 21, pp: 10, fifth: false };
  state.fighters[0].moves[2] = { id: 22, pp: 10, fifth: false };
  state.fighters[1].stages.spAtk = 4;
  state.fighters[0].hp = 80;

  const afterClear = expectedStepState(state, [20, 12], data);
  assert.equal(afterClear.fighters[1].stages.spAtk, 0);

  const afterGuard = expectedStepState(state, [21, 11], data);
  assert.equal(afterGuard.fighters[0].hp, 80);

  const afterHeal = expectedStepState(state, [22, 10], data);
  assert.equal(afterHeal.fighters[0].hp, 180);
});
});

describe('strategy-mcts', () => {
function miniBattle() {
  const boost = {
    ID: 10, Name: '强化', Category: 4, Type: 1, Power: 0, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [4], SideEffectArg: [2, 100, 2],
  };
  const blast = {
    ID: 11, Name: '大招', Category: 2, Type: 1, Power: 120, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [], SideEffectArg: [],
  };
  const poke = {
    ID: 12, Name: '弱攻', Category: 2, Type: 1, Power: 20, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [], SideEffectArg: [],
  };
  const wait = {
    ID: 13, Name: '撞击', Category: 1, Type: 1, Power: 10, Priority: 0, MaxPP: 10,
    Accuracy: 100, MustHit: true, SideEffect: [], SideEffectArg: [],
  };
  const stats = { hp: 200, atk: 80, def: 80, spAtk: 120, spDef: 80, spd: 100 };
  const data = {
    moves: [boost, blast, poke, wait],
    effects: [{ id: 4, argsNum: 3, info: '能力' }],
    types: [{ id: 1, en: ['grass'] }],
    relations: [{ type: 'grass', Opponent: [{ type: 'grass', multiple: 1 }] }],
    monsters: [
      { ID: 1, DefName: 'A', Type: 1, stats, regularMoveIds: [10, 11, 12, 13], fifthMoveIds: [] },
      { ID: 2, DefName: 'B', Type: 1, stats: { ...stats, spd: 50 }, regularMoveIds: [12, 13, 10, 11], fifthMoveIds: [] },
    ],
  };
  const state = createBattle(
    {
      seed: 1,
      fighters: [
        { monsterId: 1, moveIds: [10, 11, 12, 13], stats },
        { monsterId: 2, moveIds: [12, 13, 10, 11], stats: { ...stats, spd: 50 } },
      ],
    },
    data
  );
  return { state, data };
}

test('SM-MCTS is deterministic for same seed and simulations', () => {
  const { state, data } = miniBattle();
  const options = { simulations: 120, maxDepth: 4, seed: 42, timeBudgetMs: null };
  const a = mctsTurnReport(state, data, options);
  const b = mctsTurnReport(state, data, options);
  assert.deepEqual(a.matrix, b.matrix);
  assert.deepEqual(a.policies, b.policies);
  assert.equal(a.searchStats.simulations, b.searchStats.simulations);
});

test('SM-MCTS discovers multi-turn setup over unboosted spam against tanky opponent', () => {
  const { state, data } = miniBattle();
  state.fighters[1].hp = 400;
  state.fighters[1].maxHp = 400;
  const report = mctsTurnReport(state, data, { simulations: 300, maxDepth: 5, seed: 7, timeBudgetMs: null });
  const boostIdx = report.actions[0].indexOf(10);
  const blastIdx = report.actions[0].indexOf(11);
  assert.ok(boostIdx >= 0 && blastIdx >= 0);
  const mean = (row) => row.reduce((a, b) => a + b, 0) / row.length;
  assert.ok(mean(report.matrix[boostIdx]) > mean(report.matrix[blastIdx]));
});

test('SM-MCTS does not mutate input state or leak battle RNG', () => {
  const { state, data } = miniBattle();
  const before = stepBattle(state, [11, 12], data);
  planBattleWithMcts(state, data, { simulations: 80, maxDepth: 3, seed: 1, timeBudgetMs: null }, { mainLineActions });
  const after = stepBattle(state, [11, 12], data);
  assert.deepEqual(before, after);
});
});

describe('autoplay', () => {
function fixture() {
  const moves = [1, 2, 3, 4].map((ID) => ({
    ID,
    Name: '技能' + ID,
    Category: 4,
    Type: 1,
    MaxPP: 10,
    Power: 0,
    Priority: 0,
    MustHit: true,
    Accuracy: 100,
    SideEffect: ID === 1 ? [29] : [],
    SideEffectArg: ID === 1 ? [120] : [],
  }));
  const stats = { hp: 100, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100 };
  const data = {
    moves,
    effects: [{ id: 29, argsNum: 1, info: '固定伤害' }],
    types: [{ id: 1, en: ['normal'] }],
    relations: [{ type: 'normal', Opponent: [{ type: 'normal', multiple: 1 }] }],
    monsters: [1, 2].map((ID) => ({
      ID,
      DefName: '精灵' + ID,
      Type: 1,
      stats,
      regularMoveIds: [1, 2, 3, 4],
      fifthMoveIds: [],
    })),
  };
  const state = createBattle(
    {
      seed: 1,
      fighters: [
        { monsterId: 1, moveIds: [1, 2, 3, 4], stats },
        { monsterId: 2, moveIds: [1, 2, 3, 4], stats: { ...stats, spd: 50 } },
      ],
    },
    data
  );
  return { state, data };
}

function mockReport(overrides = {}) {
  return {
    actions: [[1, 2], [3, 4]],
    policies: [[0.7, 0.3], [0.6, 0.4]],
    matrix: [[0.9, 0.4], [0.5, 0.5]],
    cells: [
      [{ win: 8, draw: 0, loss: 0 }, { win: 4, draw: 0, loss: 4 }],
      [{ win: 4, draw: 0, loss: 4 }, { win: 0, draw: 8, loss: 0 }],
    ],
    samples: 8,
    round: 0,
    seed: 1,
    ...overrides,
  };
}

test('samplePolicyIndex follows cumulative probabilities', () => {
  assert.equal(samplePolicyIndex([0.25, 0.25, 0.5], () => 0), 0);
  assert.equal(samplePolicyIndex([0.25, 0.25, 0.5], () => 0.24), 0);
  assert.equal(samplePolicyIndex([0.25, 0.25, 0.5], () => 0.26), 1);
  assert.equal(samplePolicyIndex([0.25, 0.25, 0.5], () => 0.99), 2);
});

test('chooseFromStrategy clones the sampled action objects', () => {
  const result = {
    actions: [[1, 2], [3, 4]],
    policies: [[1, 0], [0, 1]],
  };
  const chosen = chooseFromStrategy(result, () => 0);
  assert.deepEqual(chosen, [1, 3]);
  chosen[0] = 99;
  assert.equal(result.actions[0][0], 1);
});

test('mainLineActions picks highest policy mass per side', () => {
  const main = mainLineActions(mockReport());
  assert.deepEqual(main, [1, 3]);
});

test('mainLineActions keeps highest-mass status move when it tops the policy', () => {
  const report = {
    actions: [[1, 2], [3]],
    policies: [[0.08, 0.92], [1]],
    matrix: [[0.4], [0.85]],
    cells: [[[0, 0, 0]], [[0, 0, 0]]],
    samples: 1,
  };
  const main = mainLineActions(report, null, null);
  assert.equal(main[0], 2);
});

test('mainLineActions breaks uniform policy ties using damage potential not list order', () => {
  const { state, data } = fixture();
  const report = {
    actions: [[10001, 10002, 10012], [10004]],
    policies: [[1 / 3, 1 / 3, 1 / 3], [1]],
    matrix: [[0.5], [0.5], [0.9]],
    cells: [[[0, 0, 0]], [[0, 0, 0]], [[0, 0, 0]]],
    samples: 1,
  };
  const main = mainLineActions(report, state, data);
  assert.equal(main[0], 10012);
});

test('branchLineCandidates adds single-round deviations only', () => {
  const plan = {
    line: [[1, 3], [2, 4]],
    rounds: [
      { round: 1, report: mockReport({ policies: [[0.7, 0.3], [1, 0]] }) },
      { round: 2, report: mockReport({ policies: [[1, 0], [0.6, 0.4]] }) },
    ],
  };
  const candidates = branchLineCandidates(plan, 0.25);
  assert.equal(candidates[0].kind, 'main');
  assert.ok(candidates.some((c) => c.kind === 'branch' && c.round === 1));
  assert.ok(candidates.some((c) => c.kind === 'branch' && c.round === 2));
  assert.ok(candidates.length <= 4);
});

test('isBranchingRound respects threshold', () => {
  assert.ok(isBranchingRound(mockReport(), 0.25));
  assert.ok(!isBranchingRound(mockReport({ policies: [[1, 0], [1, 0]] }), 0.25));
});

test('roundActionStats computes marginal win rates from matrix cells', () => {
  const stats = roundActionStats(mockReport());
  assert.ok(stats.a[0].aWin > stats.a[1].aWin);
  assert.ok(Math.abs(stats.a[0].p - 0.7) < 1e-9);
});

test('simulateActionLine is deterministic for fixed seed', () => {
  const { state, data } = fixture();
  const line = [[1, 1]];
  const a = simulateActionLine(state, data, line, { repetitions: 16, seed: 99 });
  const b = simulateActionLine(state, data, line, { repetitions: 16, seed: 99 });
  assert.deepEqual(a.outcomes, b.outcomes);
  assert.deepEqual(a.trialSeeds, b.trialSeeds);
});

test('coerceReplayActions leaves planned moves when PP is available', () => {
  const { state, data } = fixture();
  const planned = [1, 2];
  assert.deepEqual(coerceReplayActions(state, planned, data), planned);
});

test('simulateActionLine coerces exhausted scripted moves during replay', () => {
  const { state, data } = fixture();
  state.fighters[0].moves.find((m) => m.id === 1).pp = 0;
  const coerced = coerceReplayActions(state, [1, 1], data);
  assert.notEqual(coerced[0], 1);
  assert.ok(
    Number.isInteger(coerced[0]) || coerced[0]?.item === 'pp',
    'expected another skill or PP potion'
  );
  const result = simulateActionLine(state, data, [[1, 1]], { repetitions: 8, seed: 9 });
  assert.equal(result.repetitions, 8);
  assert.ok(result.outcomes.win + result.outcomes.draw + result.outcomes.loss === 1);
});

test('mergeBranchCandidates merges overlapping Wilson intervals', () => {
  const mk = (id, win, n) => ({
    id,
    kind: 'branch',
    label: id,
    mass: 0.3,
    aggregate: {
      outcomes: { win, draw: 0, loss: 1 - win },
      ci: {
        win: { low: win - 0.05, high: win + 0.05 },
        draw: { low: 0, high: 0 },
        loss: { low: 0, high: 1 },
      },
    },
  });
  const merged = mergeBranchCandidates([mk('a', 0.5, 32), mk('b', 0.52, 32)]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].mergedIds.length, 2);
});

test('perspectiveOutcomes maps B-side win rate from aggregate loss', () => {
  const agg = {
    outcomes: { win: 0.6, draw: 0.1, loss: 0.3 },
    ci: { win: { low: 0.5, high: 0.7 }, loss: { low: 0.2, high: 0.4 }, draw: { low: 0, high: 0.2 } },
  };
  assert.equal(perspectiveOutcomes(agg, 1).win, 0.3);
  assert.equal(perspectiveOutcomes(agg, 0).win, 0.6);
});

test('summarizeBranchDisplayForSide only includes branches for that side', () => {
  const mk = (id, side, win) => ({
    id,
    kind: 'branch',
    side,
    label: id,
    mass: 0.3,
    aggregate: {
      outcomes: { win, draw: 0, loss: 1 - win },
      ci: {
        win: { low: win - 0.02, high: win + 0.02 },
        draw: { low: 0, high: 0 },
        loss: { low: 0, high: 1 },
      },
    },
  });
  const evaluated = [
    { id: 'main', kind: 'main', aggregate: mk('main', 0, 0.5).aggregate },
    mk('a1', 0, 0.45),
    mk('b1', 1, 0.55),
  ];
  const aView = summarizeBranchDisplayForSide(evaluated, 0, { topN: 3 });
  const bView = summarizeBranchDisplayForSide(evaluated, 1, { topN: 3 });
  assert.equal(aView.topBranches.length, 1);
  assert.equal(bView.topBranches.length, 1);
  assert.equal(aView.topBranches[0].side, 0);
  assert.equal(bView.topBranches[0].side, 1);
});

test('summarizeBranchDisplay keeps top three branch buckets', () => {
  const mk = (id, win) => ({
    id,
    kind: id === 'main' ? 'main' : 'branch',
    side: 0,
    label: id,
    mass: 0.2,
    aggregate: {
      outcomes: { win, draw: 0, loss: 1 - win },
      ci: {
        win: { low: win - 0.01, high: win + 0.01 },
        draw: { low: 0, high: 0 },
        loss: { low: 0, high: 1 },
      },
    },
  });
  const evaluated = ['main', 'b1', 'b2', 'b3', 'b4', 'b5'].map((id, i) =>
    mk(id, 0.9 - i * 0.05)
  );
  const { topBranches, restSummary } = summarizeBranchDisplay(evaluated, { topN: 3 });
  assert.equal(topBranches.length, 3);
  assert.ok(restSummary && restSummary.count >= 1);
});

test('formatEta does not print sub-second milliseconds as seconds', () => {
  assert.equal(formatEta(null), '');
  assert.equal(formatEta(500), '不到 1 秒');
  assert.equal(formatEta(999), '不到 1 秒');
  assert.equal(formatEta(1000), '约 1 秒剩余');
  assert.equal(formatEta(59_400), '约 59 秒剩余');
  assert.equal(formatEta(60_000), '约 1 分钟剩余');
});

test('canReuseStrategyReport matches round-adjusted analysis seed', () => {
  const battle = { round: 2 };
  const report = { round: 2, samples: 8, seed: (20261009 + 2) >>> 0, approximate: false };
  assert.ok(canReuseStrategyReport(report, battle, { samples: 8, seed: 20261009, approximate: false }));
  assert.ok(!canReuseStrategyReport(report, battle, { samples: 32, seed: 20261009, approximate: false }));
});

test('runAutoPlayLoop steps battle until result and records each turn', async () => {
  const { state, data } = fixture();
  let battle = state;
  const { roundLog } = await runAutoPlayLoop({
    getBattle: () => battle,
    shouldContinue: () => true,
    analyze: async () => ({
      actions: [[1], [1]],
      policies: [[1], [1]],
      outcomes: { win: 1, draw: 0, loss: 0 },
      round: battle.round,
    }),
    step: (submitted) => {
      battle = stepBattle(battle, submitted, data);
    },
  });
  assert.ok(battle.result);
  assert.ok(roundLog.length >= 1);
});

test('estimateRemainingMs averages completed turn durations', () => {
  assert.equal(estimateRemainingMs({ completedTurnMs: [], roundsDone: 0 }), null);
  assert.equal(
    estimateRemainingMs({ completedTurnMs: [1000, 2000], roundsDone: 2, maxRounds: 10 }),
    8 * 1500
  );
});

test('simulateActionLine splits challenger identity evenly, handles odd reps, and maps perspectiveOutcomes (#40)', () => {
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

  const even = simulateActionLine(state, data, [[1, 1]], { repetitions: 10, seed: 55 });
  assert.equal(even.challengerMode, 'split');
  assert.deepEqual(even.identityCounts, [5, 5]);
  assert.equal(even.oddChallenger, null);
  assert.equal(even.outcomes.win, 0.5);
  assert.equal(even.byIdentity[0].outcomes.win, 0);
  assert.equal(even.byIdentity[1].outcomes.win, 1);

  const viewA = perspectiveOutcomes(even, 0);
  const viewB = perspectiveOutcomes(even, 1);
  assert.equal(viewA.byIdentity[0].role, 'challenger');
  assert.equal(viewA.byIdentity[0].outcomes.win, 0);
  assert.equal(viewA.byIdentity[1].role, 'challenged');
  assert.equal(viewA.byIdentity[1].outcomes.win, 1);
  // For side B: B is challenger when challenger === 1 (where B loses), and B is challenged when challenger === 0 (where B wins).
  assert.equal(viewB.byIdentity[0].role, 'challenger');
  assert.equal(viewB.byIdentity[0].outcomes.win, 0);
  assert.equal(viewB.byIdentity[1].role, 'challenged');
  assert.equal(viewB.byIdentity[1].outcomes.win, 1);

  const odd = simulateActionLine(state, data, [[1, 1]], { repetitions: 5, seed: 55 });
  assert.equal(odd.challengerMode, 'split');
  assert.ok(odd.oddChallenger === 0 || odd.oddChallenger === 1);
  assert.equal(odd.identityCounts[odd.oddChallenger], 3);
  assert.equal(odd.identityCounts[1 - odd.oddChallenger], 2);

  const fixed = simulateActionLine(state, data, [[1, 1]], { repetitions: 6, seed: 55, challenger: 1 });
  assert.equal(fixed.challengerMode, 1);
  assert.deepEqual(fixed.identityCounts, [0, 6]);
  assert.equal(fixed.outcomes.win, 1);

  assert.ok(!canReuseStrategyReport({ round: 0, samples: 8, seed: 20261009, approximate: false, challengerMode: 0 }, { round: 0 }, { samples: 8, seed: 20261009, approximate: false, challenger: 'split' }));
});

test('makeBattleRecord includes challenger identity and remains replayable (#40)', () => {
  const { state, data } = fixture();
  const initialUnknown = {
    seed: 1,
    fighters: [
      { monsterId: 1, moveIds: [1, 2, 3, 4], stats: state.fighters[0].stats },
      { monsterId: 2, moveIds: [1, 2, 3, 4], stats: state.fighters[1].stats },
    ],
  };
  const bUnknown = createBattle(initialUnknown, data);
  const recUnknown = makeBattleRecord(initialUnknown, [[1, 1]], stepBattle(bUnknown, [1, 1], data), data);
  assert.equal(recUnknown.challenger, 1);
  assert.equal(recUnknown.identity.source, 'seed');
  assert.equal(recUnknown.identity.challengerSide, 'B');
  assert.match(recUnknown.identity.label, /未知身份/);
  assert.equal(replayBattleRecord(recUnknown, data).challenger, 1);

  const initialFixed = { ...initialUnknown, challenger: 0 };
  const bFixed = createBattle(initialFixed, data);
  const recFixed = makeBattleRecord(initialFixed, [[1, 1]], stepBattle(bFixed, [1, 1], data), data);
  assert.equal(recFixed.challenger, 0);
  assert.equal(recFixed.identity.source, 'fixed');
  assert.equal(recFixed.identity.challengerSide, 'A');
  assert.match(recFixed.identity.label, /手动指定/);
  assert.equal(replayBattleRecord(recFixed, data).challenger, 0);
});
});
