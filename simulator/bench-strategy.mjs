// Wall-clock comparison of the strategy solver on one synthetic matchup.
// legacy: previous stepBattle, which structuredClone'd the whole state.
// default: handwritten clone, still one thread.
// parallel: first-turn cells on a worker pool (cold, then a second job on the same threads).
// approximate: opt-in closed-form continuation. It is not expected to match the others.
import {performance} from 'node:perf_hooks';
import {Worker} from 'node:worker_threads';
import {availableParallelism} from 'node:os';
import {createBattle, stepBattle, cloneBattleState} from './engine.mjs';
import {analyzeStrategy, legalActions, partitionCells, mergeCells, assembleStrategy} from './strategy.mjs';

function fixture(){
  const moves=[1,2,3,4,5].map(ID=>({ID,Name:'技能'+ID,Category:ID===3?4:ID===2?2:1,Type:1,MaxPP:15,Power:ID===3?0:50,Priority:ID===4?1:0,MustHit:ID!==5,Accuracy:90,SideEffect:ID===1?[29]:ID===3?[44]:[],SideEffectArg:ID===1?[16]:ID===3?[3]:[]}));
  const stats={hp:320,atk:170,def:140,spAtk:160,spDef:150,spd:155};
  const data={moves,effects:[{id:29,argsNum:1,info:'固定'},{id:44,argsNum:1,info:'减半'}],types:[{id:1,en:['normal']}],relations:[{type:'normal',Opponent:[{type:'normal',multiple:1}]}],monsters:[1,2].map(ID=>({ID,DefName:'精灵'+ID,Type:1,stats,regularMoveIds:[1,2,3,4],fifthMoveIds:[5]}))};
  const state=createBattle({seed:3,mode:'experimental',fighters:[{monsterId:1,moveIds:[1,2,3,4,5],stats},{monsterId:2,moveIds:[1,2,3,4,5],stats:{...stats,spd:110}}]},data);
  state.fighters[0].effects=[{id:44,kind:'round',turns:3,hits:null,shield:null,bind:'self'}];
  state.fighters[1].statuses=[{id:1,turns:null}];
  state.events=[{round:0,text:'开局',side:0}];
  return {state,data};
}

function pool(workers){
  const threads=Array.from({length:workers},()=>new Worker(new URL('./strategy-worker.mjs',import.meta.url)));
  let job=0;
  return {
    async run(state,data,options){
      const actions=[legalActions(state,0),legalActions(state,1)];
      const chunks=partitionCells(actions[0].length,actions[1].length,threads.length);
      const id=++job,started=performance.now();
      const partials=await Promise.all(chunks.map((pairs,index)=>new Promise((resolve,reject)=>{
        const worker=threads[index];
        const onMessage=message=>{
          if(message.ready){worker.postMessage({id,state,data,options,pairs});return;}
          if(message.id!==id||message.progress)return;
          worker.off('message',onMessage);
          if(message.error)reject(new Error(message.error));else resolve(message.partial);
        };
        worker.on('message',onMessage);
        worker.on('error',reject);
        if(id>1)worker.postMessage({id,state,data,options,pairs});
      })));
      return {result:assembleStrategy(state,actions,mergeCells(actions,partials),options),ms:performance.now()-started,workers:chunks.length};
    },
    close(){for(const worker of threads)worker.terminate();},
  };
}

function row(label,ms){console.log(`${label.padEnd(32)} ${ms.toFixed(1).padStart(8)} ms`);}

const {state,data}=fixture();
let rich=state;
for(let i=0;i<3&&!rich.result;i++)rich=stepBattle(rich,[1,2],data);
const n=4000;let t=performance.now();
for(let i=0;i<n;i++)structuredClone(rich);const structuredUs=(performance.now()-t)/n*1000;
t=performance.now();for(let i=0;i<n;i++)cloneBattleState(rich);const fastUs=(performance.now()-t)/n*1000;
console.log(`clone structuredClone         ${structuredUs.toFixed(2).padStart(8)} µs`);
console.log(`clone handwritten             ${fastUs.toFixed(2).padStart(8)} µs  (${(structuredUs/fastUs).toFixed(2)}×)`);

const samples=8,seed=20261009,options={samples,seed,iterations:4000};
console.log(`\n${legalActions(state,0).length}×${legalActions(state,1).length} actions, ${samples} samples/cell, seed ${seed}, ${availableParallelism()} hardware threads`);
await analyzeStrategy(state,data,{...options,samples:1});
t=performance.now();const legacy=await analyzeStrategy(state,data,{...options,clone:structuredClone});const legacyMs=performance.now()-t;row('legacy structuredClone',legacyMs);
t=performance.now();const fast=await analyzeStrategy(state,data,options);const fastMs=performance.now()-t;row('default fast clone',fastMs);
const threads=pool(availableParallelism());
const cold=await threads.run(state,data,options);row(`parallel cold ×${cold.workers}`,cold.ms);
const warm=await threads.run(state,data,options);row(`parallel warm ×${warm.workers}`,warm.ms);
threads.close();
t=performance.now();const approximate=await analyzeStrategy(state,data,{...options,approximate:true});const approximateMs=performance.now()-t;row('approximate continuation',approximateMs);

const same=JSON.stringify(fast)===JSON.stringify(legacy);
const parallelSame=JSON.stringify(cold.result)===JSON.stringify(fast)&&JSON.stringify(warm.result)===JSON.stringify(fast);
console.log(`\nfast clone matches legacy     ${same?'yes':'NO'}`);
console.log(`parallel matches default      ${parallelSame?'yes':'NO'}`);
console.log(`vs legacy: fast ${(legacyMs/fastMs).toFixed(2)}×, warm parallel ${(legacyMs/warm.ms).toFixed(2)}×, approximate ${(legacyMs/approximateMs).toFixed(2)}×`);
console.log(`vs fast clone: warm parallel ${(fastMs/warm.ms).toFixed(2)}×`);
if(!same||!parallelSame)process.exit(1);
