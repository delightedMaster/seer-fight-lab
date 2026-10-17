import {stepBattle} from './engine.mjs';
export const STRATEGY_VERSION='matrix-rollout-0.1';
const item=name=>({type:'item',item:name});
export function legalActions(state,side){
  if(state.result)return [];
  const moves=state.fighters[side].moves.filter(m=>m.pp>0).map(m=>m.id);
  return [...(moves.length?moves:[null]),item('hp'),item('pp')];
}
// Average regret matching solves a simultaneous zero-sum matrix game approximately.
export function solveMatrix(matrix,iterations=2500){
  if(!Number.isInteger(iterations)||iterations<1||iterations>100000)throw Error('策略求解次数无效');
  const n=matrix.length,m=matrix[0]?.length;
  if(!n||!m||matrix.some(row=>row.length!==m||row.some(x=>!Number.isFinite(x))))throw Error('策略收益矩阵无效');
  const ra=Array(n).fill(0),rb=Array(m).fill(0),sa=Array(n).fill(0),sb=Array(m).fill(0);
  const policy=r=>{const positive=r.map(x=>Math.max(0,x)),sum=positive.reduce((a,b)=>a+b,0);return positive.map(x=>sum?x/sum:1/r.length);};
  for(let k=0;k<iterations;k++){
    const a=policy(ra),b=policy(rb),va=matrix.map(row=>row.reduce((s,x,j)=>s+x*b[j],0)),vb=Array.from({length:m},(_,j)=>matrix.reduce((s,row,i)=>s+row[j]*a[i],0));
    const value=a.reduce((s,p,i)=>s+p*va[i],0);
    for(let i=0;i<n;i++){ra[i]+=va[i]-value;sa[i]+=a[i];}
    for(let j=0;j<m;j++){rb[j]+=value-vb[j];sb[j]+=b[j];}
  }
  const a=sa.map(x=>x/iterations),b=sb.map(x=>x/iterations);
  const lower=Math.min(...Array.from({length:m},(_,j)=>matrix.reduce((s,row,i)=>s+row[j]*a[i],0)));
  const upper=Math.max(...matrix.map(row=>row.reduce((s,x,j)=>s+x*b[j],0)));
  const value=matrix.reduce((s,row,i)=>s+a[i]*row.reduce((v,x,j)=>v+x*b[j],0),0);
  return {a,b,value,lower,upper,gap:upper-lower};
}
function rng(seed){let value=seed>>>0;return ()=>{value=(value+0x6D2B79F5)>>>0;let t=value;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};}
function sample(probabilities,random){let r=random();for(let i=0;i<probabilities.length;i++){r-=probabilities[i];if(r<=0)return i;}return probabilities.length-1;}
export function compactData(state,data){
  const ids=new Set(state.fighters.flatMap(f=>f.moves.map(m=>m.id))),moves=data.moves.filter(m=>ids.has(m.ID)),effects=new Set(moves.flatMap(m=>m.SideEffect||[]));
  return {...data,moves,monsters:data.monsters.filter(m=>state.fighters.some(f=>f.monsterId===m.ID)),effects:data.effects.filter(e=>effects.has(e.id))};
}
const outcome=s=>s.result==='A'?1:s.result==='B'?0:0.5;
function tacticalValue(s){
  if(s.result)return outcome(s);
  const [a,b]=s.fighters;
  const health=(a.hp/a.maxHp-b.hp/b.maxHp)*0.34;
  const stages=Object.values(a.stages).reduce((s,x)=>s+x,0)-Object.values(b.stages).reduce((s,x)=>s+x,0);
  const pp=f=>f.moves.reduce((s,m)=>s+Math.min(5,m.pp),0);
  return Math.max(0.02,Math.min(0.98,0.5+health+Math.tanh(stages/6)*0.1+(pp(a)-pp(b))*0.002));
}
function cleanStep(state,actions,data){const next=stepBattle(state,actions,data);next.events=[];return next;}
// Later rounds use a sampled one-round game; its frontier score is explicitly heuristic.
function continuation(state,data,random){
  const a=legalActions(state,0),b=legalActions(state,1),seed=Math.floor(random()*0x100000000);
  const probe={...state,rng:seed,events:[]};
  const matrix=a.map(x=>b.map(y=>tacticalValue(cleanStep(probe,[x,y],data))));
  const strategy=solveMatrix(matrix,160);
  return [a[sample(strategy.a,random)],b[sample(strategy.b,random)]];
}
export async function analyzeStrategy(state,source,{samples=16,seed=20261009,iterations=4000,onProgress=()=>{},yieldControl=async()=>{}}={}){
  if(state.result)throw Error('对局已经结束，无法分析下一回合');
  if(!Number.isInteger(samples)||samples<1||samples>256)throw Error('每组采样次数需为 1–256');
  if(!Number.isInteger(seed)||seed<0||seed>0xffffffff)throw Error('分析种子无效');
  const data=compactData(state,source),a=legalActions(state,0),b=legalActions(state,1),random=rng(seed);
  const cells=a.map(()=>b.map(()=>({win:0,draw:0,loss:0}))),total=a.length*b.length*samples;let completed=0;
  // Common random numbers compare different first actions under the same random seeds.
  const seeds=Array.from({length:samples},()=>Math.floor(random()*0x100000000));
  for(let i=0;i<a.length;i++)for(let j=0;j<b.length;j++){
    for(const trial of seeds){
      const rollRandom=rng(trial);let simulated=cleanStep({...state,rng:trial,events:[]},[a[i],b[j]],data);
      while(!simulated.result)simulated=cleanStep(simulated,continuation(simulated,data,rollRandom),data);
      cells[i][j][simulated.result==='A'?'win':simulated.result==='B'?'loss':'draw']++;completed++;
    }
    onProgress({completed,total});await yieldControl();
  }
  const matrix=cells.map(row=>row.map(c=>(c.win+c.draw/2)/samples)),solution=solveMatrix(matrix,iterations);
  const aggregate={win:0,draw:0,loss:0};
  for(let i=0;i<a.length;i++)for(let j=0;j<b.length;j++)for(const key of Object.keys(aggregate))aggregate[key]+=solution.a[i]*solution.b[j]*cells[i][j][key]/samples;
  return {version:STRATEGY_VERSION,rules:state.rules,round:state.round,seed,samples,simulations:total,actions:[a,b],policies:[solution.a,solution.b],matrix,cells,outcomes:aggregate,
    value:solution.value,lower:solution.lower,upper:solution.upper,gap:solution.gap,
    continuation:'后续回合按单回合战术评分计算双方混合策略；评分包含体力、能力等级与可用 PP。',
    limitations:state.limitations||[],notice:'这是当前引擎与后续战术策略下的采样估计，不是完整十回合最优解或真实游戏胜率。矩阵求解差距不包含采样误差。'};
}
