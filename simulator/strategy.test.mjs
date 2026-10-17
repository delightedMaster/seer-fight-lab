import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle} from './engine.mjs';
import {legalActions,solveMatrix,analyzeStrategy} from './strategy.mjs';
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
