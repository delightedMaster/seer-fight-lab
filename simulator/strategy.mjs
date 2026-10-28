import {stepBattle, effectiveness, parseEffects, stabMultiplier} from './engine.mjs';
import {isControlled, hasPriorityBlock, blocksFifthSkill} from './statuses.mjs';
import {traitApprox} from './traits/index.mjs';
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
  const visit=nodes=>{for(const n of nodes||[]){if(n.effectId!=null)effects.add(n.effectId);visit(n.then);visit(n.else);visit(n.actions);}};
  state.fighters.forEach(f=>visit(f.traits));
  const compact={...data,moves,monsters:data.monsters.filter(m=>state.fighters.some(f=>f.monsterId===m.ID)),effects:data.effects.filter(e=>effects.has(e.id))};
  if(data.soulCatalog)compact.soulCatalog={...data.soulCatalog,definitions:data.soulCatalog.definitions.filter(d=>state.fighters.some(f=>f.monsterId===d.monsterId&&f.soul?.id===d.id))};
  return compact;
}
// Until the closed-form evaluator supports every soul rule, use the standard
// continuation for soul battles rather than silently omitting their mechanics.
export function strategyMode(state, approximate) {
  const fallback=Boolean(approximate && state.fighters.some(f=>f.traits?.length));
  return {approximate:Boolean(approximate)&&!fallback, fallback};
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
function cleanStep(state,actions,data,clone){const next=stepBattle(state,actions,data,clone);next.events=[];return next;}
// Later rounds use a sampled one-round game; its frontier score is explicitly heuristic.
function continuation(state,data,random,clone){
  const a=legalActions(state,0),b=legalActions(state,1),seed=Math.floor(random()*0x100000000);
  const probe={...state,rng:seed,events:[]};
  const matrix=a.map(x=>b.map(y=>tacticalValue(cleanStep(probe,[x,y],data,clone))));
  const strategy=solveMatrix(matrix,160);
  return [a[sample(strategy.a,random)],b[sample(strategy.b,random)]];
}
const scale=n=>n>=0?(2+n)/2:2/(2-n);
const statOf=(f,k)=>f.stats[k]*scale(f.stages[k]||0);
function moveById(data,id){return data.moves.find(m=>m.ID===id);}
function knownEffects(move){try{return parseEffects(move);}catch{return [];}}
function expectedHitCount(effects, move) {
  for (const e of effects) {
    if (e.id === 31 && e.args?.length >= 2) return (e.args[0] + e.args[1]) / 2;
  }
  const n = move?.AtkNum;
  if (Number.isInteger(n) && n > 1) return n;
  return 1;
}
function expectedHitProbability(move, self) {
  if (!move || move.MustHit) return 1;
  if (![1, 2, 4].includes(move.Category)) return 1;
  return Math.min(1, Math.max(0, move.Accuracy * scale(self.stages.accuracy || 0) / 100));
}
// Closed form of the attack roll: E[floor(U*39)] = 19, so E[roll] = 236/255. No battle step.
function spendsPp(fighter,action){
  if(!Number.isInteger(action)||isControlled(fighter))return false;
  const slot=fighter.moves.find(m=>m.id===action);
  return !(slot?.fifth&&blocksFifthSkill(fighter));
}
export function expectedDamage(self,target,move,data,state,extra={}){
  if(!move||isControlled(self))return {dealt:0,heal:0,recoil:0,strikeDamage:0,attacked:false};
  const slot=self.moves.find(s=>s.id===move.ID);
  if(slot?.fifth&&blocksFifthSkill(self))return {dealt:0,heal:0,recoil:0,strikeDamage:0,attacked:false};
  const effects=knownEffects(move);
  const hitProb=expectedHitProbability(move,self);
  const hitCount=expectedHitCount(effects,move);
  let power=move.Power||0;
  if(target.hp<target.maxHp/2&&effects.some(e=>e.id===2))power*=2;
  const approxExtra={move,power,armDurations:extra.armDurations===true,commitCharges:extra.commitCharges===true};
  let outgoingMul=1,incomingMul=1,traitHeal=0,attackBonus=0;
  if(state&&self.traits?.length){
    const out=traitApprox(self,target,'modifyOutgoing',state,approxExtra);
    outgoingMul=out.outgoingMul;
    const after=traitApprox(self,target,'afterAttack',state,approxExtra);
    traitHeal+=out.heal+after.heal;
    // 15% quiet-round bonus is an afterAttack trait. Status moves do not emit afterAttack.
    if([1,2].includes(move.Category)) attackBonus+=(after.bonusDamage||0)*(move.MustHit?1:hitProb);
  }
  if(state&&target.traits?.length) incomingMul=traitApprox(target,self,'modifyIncoming',state).incomingMul;
  let dealt=0,strike=0;
  if([1,2].includes(move.Category)&&power>0){
    if(target.attackImmuneHits>0||target.attackImmuneTurns>0)dealt=0;
    else {
      const factor=effectiveness(move.Type,target.type,data);
      if(factor!==0){
        const stab=stabMultiplier(self.type,move.Type,data);
        const atk=statOf(self,move.Category===1?'atk':'spAtk'),def=statOf(target,move.Category===1?'def':'spDef');
        let raw=((self.level*0.4+2)*power*atk/def/50+2)*factor*stab*(236/255);
        if(outgoingMul!==1) raw*=outgoingMul;
        dealt=Math.max(1,raw);
        if(incomingMul!==1) dealt=Math.max(0,dealt*incomingMul);
        // Connecting-hit size for suit thresholds: same pipeline, but a hit that landed (hitProb = 1).
        strike=dealt;
        if(move.Category===2&&target.effects?.some(e=>e.id===44&&e.turns>0))strike*=0.5;
        if(move.Category===1&&target.effects?.some(e=>e.id===50&&e.turns>0))strike*=0.5;
        if(hitCount>1)strike*=hitCount;
        const guardHit=target.effects?.find(e=>e.id===49&&e.shield>0);
        if(guardHit)strike=Math.max(0,strike-guardHit.shield);
        if(!effects.some(e=>e.id===1568)&&target.shield>0)strike=Math.max(0,strike-target.shield);
        if(!move.MustHit)dealt*=hitProb;
        if(move.Category===2&&target.effects?.some(e=>e.id===44&&e.turns>0))dealt*=0.5;
        if(move.Category===1&&target.effects?.some(e=>e.id===50&&e.turns>0))dealt*=0.5;
        const guard=target.effects?.find(e=>e.id===49&&e.shield>0);
        if(guard)dealt=Math.max(0,dealt-guard.shield);
        if(!effects.some(e=>e.id===1568)&&target.shield>0)dealt=Math.max(0,dealt-target.shield);
        if(hitCount>1)dealt*=hitCount;
      }
    }
  }
  let recoil=0;
  if(state&&target.traits?.length&&strike>0){
    const back=traitApprox(target,self,'afterDamage',state,{...approxExtra,strikeDamage:strike});
    recoil=(back.bonusDamage||0)*(move.MustHit?1:hitProb);
  }
  let pink=0,heal=0;
  for(const e of effects){
    const a=e.args;
    if(e.id===93)pink+=(a[0]/100)*a[1]*hitProb;
    else if(e.id===11)pink+=(a[0]/100)*hitProb*(target.maxHp/8);
    else if(e.id===29)pink+=a[0];
    else if(e.id===1528)dealt+=a[0];
    else if(e.id===831)pink+=self.maxHp*a[0]/100;
    else if(e.id===906)pink+=target.maxHp*a[0]/100;
    else if(e.id===436)pink+=(self.maxHp-self.hp)*a[0]/100;
    else if(e.id===514||e.id===1844)pink+=(target.maxHp-target.hp)*a[0]/100;
    else if(e.id===6)heal-=dealt/a[0];
    else if(e.id===1)heal+=dealt/2;
    else if(e.id===43)heal+=self.maxHp/a[0];
  }
  if(target.barrier>0)pink=Math.max(0,pink-target.barrier);
  return {dealt:Math.max(0,dealt+pink+attackBonus),heal:heal+traitHeal,recoil,strikeDamage:strike,attacked:strike>0};
}
export function projectedScore(state,data,actionA,actionB){
  const hp=[state.fighters[0].hp,state.fighters[1].hp];
  for(let i=0;i<2;i++){
    const fighter=state.fighters[i];
    if(!fighter.traits?.length) continue;
    const gained=traitApprox(fighter,state.fighters[1-i],'turnStart',state).heal;
    if(gained) hp[i]=Math.min(fighter.maxHp,hp[i]+gained);
  }
  const heal=[0,0];
  const actions=[actionA,actionB];
  const priority=actions.map((action,i)=>{
    if(action?.item)return Infinity;
    if(Number.isInteger(action)&&hasPriorityBlock(state.fighters[i]))return -999;
    let value=Number.isInteger(action)?(moveById(data,action)?.Priority??-999):-999;
    const fighter=state.fighters[i];
    if(Number.isInteger(action)&&fighter.nextPriority) value+=fighter.nextPriority;
    if(Number.isInteger(action)&&fighter.traits?.length) value+=traitApprox(fighter,state.fighters[1-i],'priority',state).priorityAdd;
    return value;
  });
  let order=[0,1];
  const bothItems=actions.every(action=>action?.item);
  if(!bothItems&&(priority[0]<priority[1]||(priority[0]===priority[1]&&statOf(state.fighters[0],'spd')<statOf(state.fighters[1],'spd'))))order=[1,0];
  for(const i of order){
    if(hp[0]<=0||hp[1]<=0)break;
    const action=actions[i],self=state.fighters[i],foe=1-i;
    if(!action)continue;
    if(action.item==='hp'){hp[i]=Math.min(self.maxHp,hp[i]+250);continue;}
    if(action.item==='pp')continue;
    const move=moveById(data,action);
    if(!move)continue;
    const blow=expectedDamage(self,state.fighters[foe],move,data,state);
    hp[foe]=Math.max(0,hp[foe]-blow.dealt);
    if(blow.recoil) hp[i]=Math.max(0,hp[i]-blow.recoil);
    heal[i]+=blow.heal;
  }
  for(let i=0;i<2;i++)hp[i]=Math.max(0,Math.min(state.fighters[i].maxHp,hp[i]+heal[i]));
  if(hp[0]<=0&&hp[1]<=0)return 0.5;
  if(hp[0]<=0)return 0;
  if(hp[1]<=0)return 1;
  const [a,b]=state.fighters;
  const health=(hp[0]/a.maxHp-hp[1]/b.maxHp)*0.34;
  const stages=Object.values(a.stages).reduce((s,x)=>s+x,0)-Object.values(b.stages).reduce((s,x)=>s+x,0);
  const pp=f=>f.moves.reduce((s,m)=>s+Math.min(5,m.pp),0);
  const ppDelta=(f,action)=>{
    if(action?.item==='pp')return f.moves.reduce((s,m)=>s+Math.min(5,m.pp+20)-Math.min(5,m.pp),0);
    if(!spendsPp(f,action))return 0;
    const slot=f.moves.find(m=>m.id===action);
    return slot?Math.min(5,Math.max(0,slot.pp-1))-Math.min(5,slot.pp):0;
  };
  return Math.max(0.02,Math.min(0.98,0.5+health+Math.tanh(stages/6)*0.1+(pp(a)+ppDelta(a,actionA)-pp(b)-ppDelta(b,actionB))*0.002));
}
// One matrix-vector step from a uniform belief. Not regret matching, and not the default path.
function closedFormPolicy(matrix){
  const n=matrix.length,m=matrix[0].length,a0=1/n,b0=1/m;
  const va=matrix.map(row=>row.reduce((s,x)=>s+x*b0,0));
  const vb=Array.from({length:m},(_,j)=>matrix.reduce((s,row)=>s+row[j]*a0,0));
  const value=va.reduce((s,x)=>s+x*a0,0);
  const policy=r=>{const positive=r.map(x=>Math.max(0,x)),sum=positive.reduce((s,x)=>s+x,0);return positive.map(x=>sum?x/sum:1/r.length);};
  return {a:policy(va.map(v=>v-value)),b:policy(vb.map(v=>value-v))};
}
function continuationExpected(state,data,random){
  const a=legalActions(state,0),b=legalActions(state,1);
  const matrix=a.map(x=>b.map(y=>projectedScore(state,data,x,y)));
  const strategy=closedFormPolicy(matrix);
  return [a[sample(strategy.a,random)],b[sample(strategy.b,random)]];
}
function validateAnalysis(state,samples,seed){
  if(state.result)throw Error('对局已经结束，无法分析下一回合');
  if(!Number.isInteger(samples)||samples<1||samples>256)throw Error('每组采样次数需为 1–256');
  if(!Number.isInteger(seed)||seed<0||seed>0xffffffff)throw Error('分析种子无效');
}
// Round-robin so a cell's inputs depend only on its index, not on how many workers exist.
export function partitionCells(rows,cols,workers){
  const pairs=[];
  for(let i=0;i<rows;i++)for(let j=0;j<cols;j++)pairs.push([i,j]);
  const n=Math.max(1,Math.min(workers||1,pairs.length));
  const chunks=Array.from({length:n},()=>[]);
  for(let k=0;k<pairs.length;k++)chunks[k%n].push(pairs[k]);
  return chunks;
}
export function mergeCells(actions,partials){
  const cells=actions[0].map(()=>actions[1].map(()=>({win:0,draw:0,loss:0})));
  for(const partial of partials)for(let i=0;i<cells.length;i++)for(let j=0;j<cells[i].length;j++){
    const c=partial.cells[i][j];cells[i][j].win+=c.win;cells[i][j].draw+=c.draw;cells[i][j].loss+=c.loss;
  }
  return cells;
}
export async function rolloutCells(state,source,{samples=16,seed=20261009,pairs=null,onProgress=()=>{},yieldControl=async()=>{},clone,approximate=false}={}){
  validateAnalysis(state,samples,seed);
  const data=compactData(state,source),a=legalActions(state,0),b=legalActions(state,1),random=rng(seed);
  const selected=pairs??partitionCells(a.length,b.length,1).flat();
  const cells=a.map(()=>b.map(()=>({win:0,draw:0,loss:0}))),total=selected.length*samples;let completed=0;
  // Common random numbers compare different first actions under the same random seeds.
  const seeds=Array.from({length:samples},()=>Math.floor(random()*0x100000000));
  const effective=strategyMode(state,approximate);
  const choose=effective.approximate?continuationExpected:(s,d,r)=>continuation(s,d,r,clone);
  for(const [i,j] of selected){
    for(const trial of seeds){
      const rollRandom=rng(trial);let simulated=cleanStep({...state,rng:trial,events:[]},[a[i],b[j]],data,clone);
      while(!simulated.result)simulated=cleanStep(simulated,choose(simulated,data,rollRandom),data,clone);
      cells[i][j][simulated.result==='A'?'win':simulated.result==='B'?'loss':'draw']++;completed++;
    }
    onProgress({completed,total});await yieldControl();
  }
  return {actions:[a,b],cells,completed,total};
}
export function assembleStrategy(state,actions,cells,{samples,seed,iterations=4000,approximate=false}={}){
  const matrix=cells.map(row=>row.map(c=>(c.win+c.draw/2)/samples)),solution=solveMatrix(matrix,iterations);
  const aggregate={win:0,draw:0,loss:0};
  for(let i=0;i<actions[0].length;i++)for(let j=0;j<actions[1].length;j++)for(const key of Object.keys(aggregate))aggregate[key]+=solution.a[i]*solution.b[j]*cells[i][j][key]/samples;
  const simulations=actions[0].length*actions[1].length*samples;
  const report={version:STRATEGY_VERSION,rules:state.rules,round:state.round,seed,samples,simulations,actions,policies:[solution.a,solution.b],matrix,cells,outcomes:aggregate,
    value:solution.value,lower:solution.lower,upper:solution.upper,gap:solution.gap,
    continuation:'后续回合按单回合战术评分计算双方混合策略；评分包含体力、能力等级与可用 PP。',
    limitations:state.limitations||[],notice:'这是当前引擎与后续战术策略下的采样估计，不是完整十回合最优解或真实游戏胜率。矩阵求解差距不包含采样误差。'};
  const effective=strategyMode(state,approximate);
  if(effective.fallback){
    report.approximate=false;report.approximateRequested=true;report.fallbackReason='当前对局启用了魂印，已回退标准续算，避免近似评分遗漏魂印机制。';
  }
  if(state.fighters.some(f=>f.soul)) report.souls=state.fighters.map(f=>f.soul??null);
  if(effective.approximate){
    report.approximate=true;
    report.continuation='后续回合用期望伤害的闭式估计选择行动（不逐步模拟后续对局，也不做多轮遗憾匹配）。这是近似，和标准分析的结果不同。';
    report.notice='快速近似模式：后续回合没有逐步模拟。下面的比例和胜率与标准分析不同，不是完整十回合最优解或真实游戏胜率。';
  }
  return report;
}
export async function analyzeStrategy(state,source,{samples=16,seed=20261009,iterations=4000,onProgress=()=>{},yieldControl=async()=>{},clone,approximate=false}={}){
  const evaluated=await rolloutCells(state,source,{samples,seed,onProgress,yieldControl,clone,approximate});
  return assembleStrategy(state,evaluated.actions,evaluated.cells,{samples,seed,iterations,approximate});
}

