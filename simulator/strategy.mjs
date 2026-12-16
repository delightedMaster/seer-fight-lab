import {stepBattle, effectiveness, strikeEffectiveness, parseEffects, stabMultiplier, stageMultiplier, accuracyStageMultiplier, stagedStat, actingSpeed, attackStat, defenseStat, attackRollRaw, actingOrder, challengerOf, bothForcedFirst, peekBattleRandom, isVariablePower, getMoveById} from './engine.mjs';
import {isControlled, hasPriorityBlock, blocksFifthSkill, incomingStatusAmpMultipliers, modifyOutgoingPowerForStatus} from './statuses.mjs';
import {traitApprox, traitHasPassive} from './traits/index.mjs';
import {auraOutgoingEntries, auraIgnoresFoeUp, auraPriority, foeAuraForcesMiss, moveHasPriorityHook, movePriorityAdd, applySkillHook, effectsHaveHook, attackDamageFloor, consumeOutgoingAuraCharges, gemPowerBonus, gemAccuracyModifier, attackMoveBlockedByAura, convertAttackDamageActive} from './effects/registry.mjs';
import {
  resolveGemEffects, GEM_NI_MING,
  characteristicHardnessMul, characteristicOffenseMul, characteristicAccuracyMul,
} from './equipment/index.mjs';
import {incomingAdjust, enduresLethal, missAvoidance, sureHitAura} from './effects/conditional-defense.mjs';
import {computeAmpPhase, computeAmpExtraPhase, halvingMultiplier, foeReductionAuraMul} from './damage-pipeline.mjs';
import {forcedFirst, FORCED_FIRST_BONUS} from './effects/conditional-crit-priority.mjs';
import {hasStatUp, GAME_STAT_KEYS} from './effects/ops.mjs';
import {IGNORE_FOE_UP_IDS} from './effects/conditional-stage.mjs';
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
  const ra=new Array(n).fill(0),rb=new Array(m).fill(0),sa=new Array(n).fill(0),sb=new Array(m).fill(0);
  const a=new Array(n),b=new Array(m),va=new Array(n),vb=new Array(m);
  const invN=1/n,invM=1/m;
  for(let k=0;k<iterations;k++){
    let sumA=0,sumB=0;
    for(let i=0;i<n;i++){const p=ra[i]>0?ra[i]:0;a[i]=p;sumA+=p;}
    if(sumA>0){for(let i=0;i<n;i++)a[i]/=sumA;}else{for(let i=0;i<n;i++)a[i]=invN;}
    for(let j=0;j<m;j++){const p=rb[j]>0?rb[j]:0;b[j]=p;sumB+=p;}
    if(sumB>0){for(let j=0;j<m;j++)b[j]/=sumB;}else{for(let j=0;j<m;j++)b[j]=invM;}
    let value=0;
    for(let i=0;i<n;i++){
      const row=matrix[i];let s=0;
      for(let j=0;j<m;j++)s+=row[j]*b[j];
      va[i]=s;value+=a[i]*s;
    }
    for(let j=0;j<m;j++){
      let s=0;
      for(let i=0;i<n;i++)s+=matrix[i][j]*a[i];
      vb[j]=s;
    }
    for(let i=0;i<n;i++){ra[i]+=va[i]-value;sa[i]+=a[i];}
    for(let j=0;j<m;j++){rb[j]+=value-vb[j];sb[j]+=b[j];}
  }
  const polA=sa.map(x=>x/iterations),polB=sb.map(x=>x/iterations);
  const lower=Math.min(...Array.from({length:m},(_,j)=>matrix.reduce((s,row,i)=>s+row[j]*polA[i],0)));
  const upper=Math.max(...matrix.map(row=>row.reduce((s,x,j)=>s+x*polB[j],0)));
  const value=matrix.reduce((s,row,i)=>s+polA[i]*row.reduce((v,x,j)=>v+x*polB[j],0),0);
  return {a:polA,b:polB,value,lower,upper,gap:upper-lower};
}
function rng(seed){let value=seed>>>0;return ()=>{value=(value+0x6D2B79F5)>>>0;let t=value;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};}
function sample(probabilities,random){let r=random();for(let i=0;i<probabilities.length;i++){r-=probabilities[i];if(r<=0)return i;}return probabilities.length-1;}
export function compactData(state,data){
  if(data._compacted)return data;
  // Include the full configured roster (bench included) so team/bag/soul hooks can read
  // every member's species/moves even though a duelOnly battle only fields the two leads.
  const roster=Array.isArray(state.teams)?state.teams.flat():state.fighters;
  const ids=new Set(roster.flatMap(f=>f.moves.map(m=>m.id))),moves=data.moves.filter(m=>ids.has(m.ID)),effects=new Set(moves.flatMap(m=>m.SideEffect||[]));
  const gemIds=new Set(roster.flatMap(f=>f.moves.map(m=>m.gemId).filter(Boolean)));
  const visit=nodes=>{for(const n of nodes||[]){if(n.effectId!=null)effects.add(n.effectId);visit(n.then);visit(n.else);visit(n.actions);}};
  roster.forEach(f=>visit(f.traits));
  const compact={...data,moves,monsters:data.monsters.filter(m=>roster.some(f=>f.monsterId===m.ID)),effects:data.effects.filter(e=>effects.has(e.id)),_compacted:true};
  if(data.gems)compact.gems=data.gems.filter(g=>gemIds.has(g.ID));
  if(data.soulCatalog)compact.soulCatalog={...data.soulCatalog,definitions:data.soulCatalog.definitions.filter(d=>roster.some(f=>f.monsterId===d.monsterId&&f.soul?.id===d.id))};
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
function moveById(data,id){return getMoveById(data,id);}
function knownEffects(move){try{return parseEffects(move);}catch{return [];}}
/** Expected base power before burn/status halving; accounts for zero-power random/variable attacks (61/70/118/604). */
export function effectiveMovePower(move, self = null) {
  let power = move?.Power || 0;
  for (const e of knownEffects(move)) {
    if (e.id === 61) power = 100;
    else if (e.id === 70) power = 185;
    else if (e.id === 118) power = (e.args[0] + e.args[1]) / 2;
    else if (e.id === 604) {
      const n = self?.moveStreak?.id === move.ID ? self.moveStreak.n + 1 : 1;
      power = Math.min(e.args[3], (e.args[0] + e.args[1]) / 2 + (n - 1) * e.args[2]);
    }
  }
  return power;
}
function expectedHitCount(effects, move) {
  for (const e of effects) {
    if (e.id === 31 && e.args?.length >= 2) return (e.args[0] + e.args[1]) / 2;
  }
  const n = move?.AtkNum;
  if (Number.isInteger(n) && n > 1) return n;
  return 1;
}
function expectedHitProbability(move, self, sure = false, gemAcc = {hitPct: 0, ignoreDrop: 0}) {
  if (!move || move.MustHit || sure) return 1;
  if (![1, 2, 4].includes(move.Category)) return 1;
  const rawAccStage = self.stages.accuracy || 0;
  const effStage = gemAcc.ignoreDrop > 0 && rawAccStage < 0 ? Math.min(0, rawAccStage + gemAcc.ignoreDrop) : rawAccStage;
  return Math.min(1, Math.max(0, (move.Accuracy * characteristicAccuracyMul(self) * accuracyStageMultiplier(effStage) + gemAcc.hitPct) / 100));
}
// Multi-hit moves run the attack pipeline once on total base damage (perHit * hitCount) per #41,
// so 1-hit blocks (46 / attackImmuneHits), point shields (49), and resource shields apply once.
// Charges (left) are spent on a copy so that only a committed step changes the real effects.
function probeOf(target) {
  const isIncoming = (e) => e.spec?.op === 'incoming';
  if (!target.effects?.some(isIncoming)) return target;
  return {...target, effects: target.effects.map((e) => (isIncoming(e) ? {...e, spec: {...e.spec}} : e))};
}
function applyStrikeGuards(totalAmount, target, effects, commit, move, adjustOpts = {}) {
  if ((target.attackImmuneTurns || 0) > 0 || (target.attackDamageImmuneTurns || 0) > 0) return 0;
  const ignoreShield = adjustOpts.ignoreShield || effects.some((e) => e.id === 1568 || (e.id === 2079 && (target.shield || 0) > 0));
  const probe = probeOf(target);
  const blockFx = target.effects?.find((e) => e.id === 46 && e.hits > 0);
  const pointFx = target.effects?.find((e) => e.id === 49 && e.shield > 0);
  let immuneLeft = target.attackImmuneHits || 0;
  let blocksLeft = blockFx?.hits || 0;
  let damageImmuneLeft = target.attackDamageImmuneHits || 0;
  let pointLeft = pointFx?.shield || 0;
  let resourceLeft = ignoreShield ? 0 : (target.shield || 0);
  let total = 0;
  if (immuneLeft > 0) immuneLeft -= 1;
  else if (blocksLeft > 0) blocksLeft -= 1;
  else if (damageImmuneLeft > 0) damageImmuneLeft -= 1;
  else {
    let d = incomingAdjust(probe, {kind: 'attack', amount: totalAmount, move, ...adjustOpts});
    if (pointLeft > 0 && d > 0) {
      const absorbed = Math.min(pointLeft, d);
      pointLeft -= absorbed;
      d -= absorbed;
    }
    if (resourceLeft > 0 && d > 0) {
      const absorbed = Math.min(resourceLeft, d);
      resourceLeft -= absorbed;
      d -= absorbed;
    }
    total = Math.max(0, d);
  }
  if (commit) {
    if (probe !== target) target.effects = probe.effects;
    if (target.attackImmuneHits) target.attackImmuneHits = Math.max(0, immuneLeft);
    if (target.attackDamageImmuneHits) target.attackDamageImmuneHits = Math.max(0, damageImmuneLeft);
    if (blockFx) {
      blockFx.hits = Math.max(0, blocksLeft);
      if (blockFx.hits <= 0) target.effects = target.effects.filter((e) => e !== blockFx);
    }
    if (pointFx) {
      pointFx.shield = pointLeft;
      if (pointFx.shield <= 0) target.effects = target.effects.filter((e) => e !== pointFx);
    }
    if (!ignoreShield) target.shield = resourceLeft;
  }
  return total;
}
// Closed form of the attack roll: E[floor(U*39)] = 19, so E[roll] = 236/255. No battle step.
// 1860 / 2000 / 2072 / 2170 set mustHit through the 'accuracy' hook; evaluated with the same hook as the engine.
function accuracyMustHit(effects,self,target){
  if(!effectsHaveHook(effects,'accuracy'))return false;
  const ctx={self,target,mustHit:false,priorityAdd:0,log(){},random:()=>0.5};
  applySkillHook('accuracy',effects,ctx);
  return ctx.mustHit===true;
}
function spendsPp(fighter,action){
  if(!Number.isInteger(action)||isControlled(fighter))return false;
  const slot=fighter.moves.find(m=>m.id===action);
  return !(slot?.fifth&&blocksFifthSkill(fighter));
}
const noBlow = () => ({dealt:0, heal:0, recoil:0, strikeDamage:0, attacked:false, connected:false});
export function actionPriorityValue(state, action, side, data, {commitNext = false, random = null, foeAction = null} = {}) {
  if (action?.item) return Infinity;
  const fighter = state.fighters[side];
  const move = Number.isInteger(action) ? moveById(data, action) : null;
  let value = move?.Priority ?? -999;
  if (!move) return value;
  if (fighter.nextPriority) {
    value += fighter.nextPriority;
    if (commitNext) delete fighter.nextPriority;
  }
  const bonus = auraPriority(fighter, move, state.fighters[1 - side]);
  if (bonus) value += bonus;
  let tier = forcedFirst(fighter, move);
  const slot = fighter.moves.find(m => m.id === action);
  const gemEffects = resolveGemEffects(slot?.gemId, data?.gems);
  if (moveHasPriorityHook(move)) {
    const foe = state.fighters[1 - side];
    // approx: a percent priority chance (482) counts as taken when its chance is at least 50.
    const foeMove = Number.isInteger(foeAction) ? moveById(data, foeAction) : null;
    const ctx = {self: fighter, target: foe, foe, move, slot, foeMove, priorityAdd: 0, random: random || (() => 0), log() {}, approx: true};
    Object.defineProperty(ctx, 'foeCounters', {get: () => effectiveness(foe.type, fighter.type, data) > 1});
    const fromMove = movePriorityAdd(move, ctx);
    if (fromMove) value += fromMove;
    tier = Math.max(tier, ctx.forcedTier ?? 0);
  }
  if (effectsHaveHook(gemEffects, 'priority')) {
    const foe = state.fighters[1 - side];
    const ctx = {self: fighter, target: foe, foe, move, slot, priorityAdd: 0, random: random || (() => 0), log() {}, approx: true};
    applySkillHook('priority', gemEffects, ctx);
    value += ctx.priorityAdd;
  }
  value += FORCED_FIRST_BONUS * tier;
  // Batch 29: the move is passed so move-scoped priority (attack-only, first round) is predicted like the engine.
  if (fighter.traits?.length) value += traitApprox(fighter, state.fighters[1 - side], 'priority', state, {move, nextRound: true}).priorityAdd;
  if (hasPriorityBlock(fighter, state.fighters[1 - side]) && value > 0) value = 0;
  return value;
}
/** Effect 39: expected PP after the round-start drain, and the chance each side still has PP to act. Does not mutate. */
export function roundStartExpectation(fighters, actions, data) {
  const pp = fighters.map((f) => f.moves.map((m) => m.pp));
  const act = [1, 1];
  for (let side = 0; side < 2; side++) {
    if (!Number.isInteger(actions[side])) continue;
    const move = moveById(data, actions[side]);
    const drain = move && knownEffects(move).find((e) => e.id === 39);
    if (!drain) continue;
    const chance = Math.min(1, Math.max(0, drain.args[0] / 100));
    const amount = drain.args[1];
    const foe = 1 - side;
    const foeAction = actions[foe];
    for (let s = 0; s < pp[foe].length; s++) {
      const before = pp[foe][s];
      pp[foe][s] = before - Math.min(before, amount * chance);
      const slot = fighters[foe].moves[s];
      if (Number.isInteger(foeAction) && slot.id === foeAction) {
        const survive = before <= 0 ? 0 : before > amount ? 1 : (1 - chance);
        act[foe] = Math.min(act[foe], survive);
      }
    }
  }
  return {act, pp};
}
export function expectedDamage(self,target,move,data,state,extra={}){
  if(!move||isControlled(self))return noBlow();
  const slot=self.moves.find(s=>s.id===move.ID);
  if(slot?.fifth&&blocksFifthSkill(self))return noBlow();
  if(attackMoveBlockedByAura(self,move,null,target))return noBlow();
  const effects=knownEffects(move);
  const gemEffects=resolveGemEffects(slot?.gemId, data?.gems);
  const allEffects=gemEffects.length?[...effects,...gemEffects]:effects;
  const gemAcc=gemAccuracyModifier(gemEffects, (state?.boss ?? 0) !== 0);
  // Defender-held evasion (426 / 78 / 432 ...) and attacker-held sure hits (81, 1860 ...), as in engine.mjs.
  // Batch 29 (approx): soul hit modifiers for the round about to be played, mirroring traitHitModifiers in engine.mjs.
  const soulMust=Boolean(state&&self.traits?.length&&traitApprox(self,target,'hitCheck',state,{move,nextRound:true}).mustHit);
  const soulDef=state&&target.traits?.length?traitApprox(target,self,'defendHit',state,{move,nextRound:true}):{dodgePct:0,hitDelta:0};
  const sure=Boolean(move.MustHit)||accuracyMustHit(effects,self,target)||sureHitAura(self,move)||soulMust;
  const missDodge=missAvoidance(target,move);
  const avoidDodge=soulDef.dodgePct?Math.min(100,missDodge+soulDef.dodgePct):missDodge;
  if(extra.forceMiss && !sure)return noBlow();
  // 7: can only hit when the foe has more HP than the user (approx: a miss otherwise).
  if(effects.some(e=>e.id===7) && !(target.hp>self.hp))return noBlow();
  const hitProb=sure?1:Math.max(0,expectedHitProbability(move,self,false,gemAcc)+soulDef.hitDelta/100)*(1-avoidDodge/100);
  const hitCount=expectedHitCount(effects,move);
  const streakSelf={...self,moveStreak:self.moveStreak?.id===move.ID?{id:move.ID,n:self.moveStreak.n+1}:{id:move.ID,n:1}};
  const powerCtx={
    hook:'power',self:streakSelf,target,move,slot,power:move.Power||0,noWeak:false,approx:true,
    turnIndex:extra.movedFirst===true?0:extra.movedFirst===false?1:null,
    movedFirst:extra.movedFirst??null,random:()=>0.5,log(){},
  };
  Object.defineProperty(powerCtx,'foeCounters',{get:()=>effectiveness(target.type,self.type,data)>1});
  for(const e of effects){
    if(e.id===61) powerCtx.power=100;
    else if(e.id===70) powerCtx.power=185;
    else if(e.id===118) powerCtx.power=(e.args[0]+e.args[1])/2;
    else if(e.id===604){
      const n=streakSelf.moveStreak.n;
      powerCtx.power=Math.min(e.args[3],(e.args[0]+e.args[1])/2+(n-1)*e.args[2]);
    }else if(e.id===1129){
      const chance=Math.min(100,e.args[0]*(hasStatUp(self)?2:1))/100;
      powerCtx.power*=1+chance*(e.args[1]-1);
    }else{
      applySkillHook('power',[e],powerCtx);
    }
  }
  let power=powerCtx.power;
  const noWeak=powerCtx.noWeak===true;
  const variablePower=isVariablePower(move,move.Power||0,power);
  if(!variablePower) power=modifyOutgoingPowerForStatus(self,move,power);
  const approxExtra={move,power,nextRound:true,armDurations:extra.armDurations===true,commitCharges:extra.commitCharges===true};
  const auraEntries=auraOutgoingEntries(self, move, target);
  let traitOutgoingMul=1, foePowerMul=1, incomingMul=1, traitHeal=0, attackBonus=0, defIgnorePct=0;
  const ignoreFoeUp=auraIgnoresFoeUp(self)||effects.some(e=>IGNORE_FOE_UP_IDS.has(e.id))||Boolean(state&&traitHasPassive(self,target,state,'ignoreFoeUp'));
  if(state&&self.traits?.length){
    const out=traitApprox(self,target,'modifyOutgoing',state,approxExtra);
    defIgnorePct=out.defIgnorePct;
    if(!variablePower){
      traitOutgoingMul*=out.outgoingMul;
      // Power multipliers (威力乘区) from traits enter the attack roll below unless 变威力 suppresses them.
      if(out.power!=null&&out.power!==approxExtra.power){power=out.power;approxExtra.power=out.power;}
    }
    traitHeal+=out.heal;
  }
  if(state&&target.traits?.length){
    // The attacking move is passed so move-conditional reductions (e.g. 先制技能伤害减少, 353) are planned like settled.
    incomingMul=traitApprox(target,self,'modifyIncoming',state,{move}).incomingMul;
    // Batch 5: the defender's soul can lower this attacker's skill power (damage is linear in power).
    foePowerMul=traitApprox(target,self,'modifyFoeOutgoing',state).foePowerMul;
  }
  const gemFlatPower=!variablePower&&[1,2].includes(move.Category)&&(move.Power||0)>0?gemPowerBonus(gemEffects):0;
  if(gemFlatPower) power+=gemFlatPower;
  let ampAddPct=0, ampExtraMuls=[], rawOutgoingMul=1;
  let outIgnoreShield=false, outIgnoreCap=false, outEnduresFoe=false;
  if(effectsHaveHook(allEffects,'outgoing')){
    const outCtx={
      hook:'outgoing',state,self,target,move,slot,power,movedFirst:extra.movedFirst??null,
      variablePower,
      ampAddPct:0,ampExtraMuls:[],outgoingMul:1,
      ignoreShield:false,ignoreDamageCap:false,enduresFoe:false,
      log(){},random:()=>1,
    };
    Object.defineProperty(outCtx,'foeCounters',{get:()=>effectiveness(target.type,self.type,data)>1});
    Object.defineProperty(outCtx,'rawFactor',{get:()=>[1,2].includes(Number(move.Category))?effectiveness(move.Type,target.type,data):1});
    applySkillHook('outgoing',allEffects,outCtx);
    ampAddPct=outCtx.ampAddPct;
    ampExtraMuls=outCtx.ampExtraMuls;
    const trackedAmpMul=(1+ampAddPct/100)*ampExtraMuls.reduce((a,b)=>a*b,1);
    rawOutgoingMul=trackedAmpMul>0?outCtx.outgoingMul/trackedAmpMul:1;
    outIgnoreShield=outCtx.ignoreShield===true;
    outIgnoreCap=outCtx.ignoreDamageCap===true;
    outEnduresFoe=outCtx.enduresFoe===true;
  }
  let dealt=0,strike=0;
  if([1,2].includes(move.Category)&&power>0){
    // 760 (approx): a weak relation counts as neutral when the move carries it; 逆命宝石 blends weak -> 1.
    let factor=strikeEffectiveness({noWeak},move.Type,target.type,data);
    if(factor>0&&factor<1&&!variablePower){
      for(const ge of gemEffects){
        const niMing=GEM_NI_MING[ge.id];
        if(niMing){const p=niMing/100; factor=factor*(1-p)+p;}
      }
    }
    if(factor!==0){
      const stab=stabMultiplier(self.type,move.Type,data);
      const atk=attackStat(self,move.Category===1?'atk':'spAtk',target),def=defenseStat(target,move.Category===1?'def':'spDef',ignoreFoeUp,self)*(1-defIgnorePct/100);
      let perHit=attackRollRaw(self.level, power, atk, def, factor, stab, 236/255, foePowerMul);
      perHit=Math.max(1, perHit);
      let totalBase=perHit*hitCount;
      totalBase=computeAmpPhase(totalBase, {ampAddPct, variablePower, auraEntries, traitOutgoingMul, rawOutgoingMul}).amount;
      totalBase=computeAmpExtraPhase(totalBase, {ampExtraMuls, auraEntries, statusMuls: incomingStatusAmpMultipliers(target, move.Category)});
      const charHardMul = characteristicHardnessMul(target);
      if (charHardMul !== 1) totalBase = Math.max(0, Math.floor(totalBase * charHardMul));
      const charOffMul = characteristicOffenseMul(self, move.Category);
      if (charOffMul !== 1) totalBase = Math.max(0, Math.floor(totalBase * charOffMul));
      const reduceMul=incomingMul * halvingMultiplier(target, move.Category, move.Type, data?.types) * foeReductionAuraMul(auraEntries);
      const commit=extra.commitCharges===true && hitProb>=1;
      const landed=enduresLethal(target, applyStrikeGuards(totalBase, target, effects, commit, move, {
        extraMul: reduceMul,
        floor: attackDamageFloor(effects),
        ignoreCap: outIgnoreCap || effects.some(e => e.id === 697) || Boolean(state && traitHasPassive(self, target, state, 'ignoreDamageCap')),
        ignoreShield: outIgnoreShield,
      }), {attackerEndure: outEnduresFoe || effects.some((e)=>e.id===8)});
      if(commit) consumeOutgoingAuraCharges(self, move);
      if([1,2].includes(move.Category)&&convertAttackDamageActive(target)){strike=0;dealt=0;}
      else{strike=landed;dealt=landed*(sure?1:hitProb);}
    }
  }
  // afterAttack traits see the foe's HP after this strike (estimate), and their damage counts like other trait damage.
  if(state&&self.traits?.length){
    // Batch 29 r2: the threshold riders compare the expected strike with the foe's HP before the strike.
    const after=traitApprox(self,target,'afterAttack',state,{...approxExtra,targetHpAfter:Math.max(0,target.hp-strike),targetHpBefore:target.hp,attackDealt:strike});
    traitHeal+=after.heal;
    // 15% quiet-round bonus is an afterAttack trait. Status moves do not emit afterAttack.
    if([1,2].includes(move.Category)) attackBonus+=(after.bonusDamage||0)*(sure?1:hitProb);
  }
  let recoil=0;
  if(state&&target.traits?.length&&strike>0){
    // afterDamage receives the HP the defender actually lost (approx: the landed estimate, capped by its HP).
    const back=traitApprox(target,self,'afterDamage',state,{...approxExtra,strikeDamage:strike,dealt:Math.min(strike,target.hp)});
    const backAfter=traitApprox(target,self,'afterFoeAction',state,{...approxExtra,strikeDamage:strike,dealt:Math.min(strike,target.hp)});
    recoil=((back.bonusDamage||0)+(backAfter.bonusDamage||0))*(sure?1:hitProb);
  }
  const attackDealt=dealt;
  let pink=0,heal=0;
  for(const e of allEffects){
    const a=e.args;
    if(e.id===93)pink+=(a[0]/100)*a[1]*hitProb;
    else if(e.id===11)pink+=(a[0]/100)*hitProb*(target.maxHp/8);
    else if(e.id===29)pink+=a[0];
    else if(e.id===1528)dealt+=a[0];
    else if(e.id===1706&&(state?.boss??0)===0&&[1,2].includes(move.Category)&&strike===0){const amt=Math.floor(target.maxHp*a[0]/100);dealt+=amt*hitProb;heal+=amt*hitProb;}
    // Batch 9 (approx): kill chance counts as the foe's remaining HP times the chance (1318/1591/1673 roll first, then their alternative).
    else if(e.id===36||e.id===1318||e.id===1591)dealt+=target.hp*a[0]/100*hitProb;
    else if(e.id===1673)dealt+=target.hp*a[0]/100*hitProb+Math.max(0,a[1]-attackDealt)*(1-a[0]/100)*hitProb;
    else if(e.id===1282)dealt+=a[0]*hitProb;
    else if(e.id===423)dealt+=Math.floor(defenseStat(target,'def',ignoreFoeUp,self))*hitProb;
    else if(e.id===593)pink+=stagedStat(a[0]===0?self:target,GAME_STAT_KEYS[a[1]])*a[2]/100*hitProb;
    else if(e.id===7)dealt+=Math.max(0,target.hp-self.hp)*hitProb;
    else if(e.id===831)pink+=self.maxHp*a[0]/100;
    else if(e.id===906)pink+=target.maxHp*a[0]/100;
    else if(e.id===436)pink+=(self.maxHp-self.hp)*a[0]/100;
    else if(e.id===514||e.id===1844)pink+=(target.maxHp-target.hp)*a[0]/100;
    else if(e.id===807)pink+=(target.lastDamageDealt??0)*hitProb;
    else if(e.id===6)recoil+=attackDealt/a[0];
    else if(e.id===1)heal+=attackDealt/2;
    else if(e.id===43)heal+=self.maxHp/a[0];
  }
  if(pink>0)pink=incomingAdjust(probeOf(target),{kind:'pink',amount:pink});
  if(target.barrier>0)pink=Math.max(0,pink-target.barrier);
  return {dealt:Math.max(0,dealt+pink+attackBonus),heal:heal+traitHeal,recoil,strikeDamage:strike,attacked:strike>0,connected:hitProb>0};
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
  const priority=actions.map((action,i)=>actionPriorityValue(state, action, i, data, {foeAction: actions[1-i]}));
  const bothItems=actions.every(action=>action?.item);
  const move0=actionA && !actionA.item && actionA.switch==null ? moveById(data,actionA) : null;
  const move1=actionB && !actionB.item && actionB.switch==null ? moveById(data,actionB) : null;
  const spd0=actingSpeed(state.fighters[0],state.fighters[1],state,move1), spd1=actingSpeed(state.fighters[1],state.fighters[0],state,move0);
  const tied=!bothItems && priority[0]===priority[1] && spd0===spd1 && !bothForcedFirst(priority[0],priority[1]);
  const order=actingOrder(priority[0], priority[1], spd0, spd1, bothItems, tied ? peekBattleRandom(state) : 1, challengerOf(state));
  const opening=roundStartExpectation(state.fighters, actions, data);
  for(const i of order){
    if(hp[0]<=0||hp[1]<=0)break;
    const action=actions[i],self=state.fighters[i],foe=1-i;
    if(!action)continue;
    if(action.item==='hp'){hp[i]=Math.min(self.maxHp,hp[i]+250);continue;}
    if(action.item==='pp')continue;
    if(opening.act[i]<=0)continue;
    const move=moveById(data,action);
    if(!move)continue;
    const blow=expectedDamage(self,state.fighters[foe],move,data,state,{forceMiss:foeAuraForcesMiss(state.fighters[foe], order[0], foe),movedFirst:order[0]===i});
    const scale=opening.act[i];
    hp[foe]=Math.max(0,hp[foe]-blow.dealt*scale);
    if(blow.recoil) hp[i]=Math.max(0,hp[i]-blow.recoil*scale);
    heal[i]+=blow.heal*scale;
  }
  for(let i=0;i<2;i++)hp[i]=Math.max(0,Math.min(state.fighters[i].maxHp,hp[i]+heal[i]));
  if(hp[0]<=0&&hp[1]<=0)return 0.5;
  if(hp[0]<=0)return 0;
  if(hp[1]<=0)return 1;
  const [a,b]=state.fighters;
  const health=(hp[0]/a.maxHp-hp[1]/b.maxHp)*0.34;
  const stages=Object.values(a.stages).reduce((s,x)=>s+x,0)-Object.values(b.stages).reduce((s,x)=>s+x,0);
  const ppScore=(side,action)=>{
    const fighter=state.fighters[side];
    let total=0;
    for(let s=0;s<fighter.moves.length;s++){
      let value=opening.pp[side][s];
      const slot=fighter.moves[s];
      if(action?.item==='pp'){
        const move=moveById(data, slot.id);
        if(move) value=Math.min(move.MaxPP, value+Math.min(20, move.MaxPP-value));
      } else if(opening.act[side]>0 && spendsPp(fighter, action) && slot.id===action){
        value=Math.max(0, value-opening.act[side]);
      }
      total+=Math.min(5, value);
    }
    return total;
  };
  return Math.max(0.02,Math.min(0.98,0.5+health+Math.tanh(stages/6)*0.1+(ppScore(0,actionA)-ppScore(1,actionB))*0.002));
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
export function resolveChallengerOption(challenger){
  if(challenger===0||challenger===1)return challenger;
  if(challenger==null||challenger==='split'||challenger==='unknown')return 'split';
  throw Error('挑战方选项无效');
}
/** Per-trial RNG seeds and challenger assignment (#40); even pairs alternate 0/1, odd tail is random. */
export function trialSchedule(samples,seed=20261009,challenger){
  const mode=resolveChallengerOption(challenger),random=rng(seed>>>0);
  const seeds=Array.from({length:samples},()=>Math.floor(random()*0x100000000));
  let oddChallenger=null,challengers;
  if(mode==='split'){
    const paired=samples-(samples%2);
    if(samples%2===1)oddChallenger=random()<0.5?0:1;
    challengers=Array.from({length:samples},(_,k)=>k<paired?k%2:oddChallenger);
  }else{
    challengers=Array(samples).fill(mode);
  }
  return {mode,seeds,challengers,oddChallenger};
}
const emptyCell=()=>({win:0,draw:0,loss:0,byIdentity:[{win:0,draw:0,loss:0,n:0},{win:0,draw:0,loss:0,n:0}]});
export function mergeCells(actions,partials){
  const cells=actions[0].map(()=>actions[1].map(()=>emptyCell()));
  for(const partial of partials)for(let i=0;i<cells.length;i++)for(let j=0;j<cells[i].length;j++){
    const c=partial.cells[i][j],dst=cells[i][j];
    dst.win+=c.win;dst.draw+=c.draw;dst.loss+=c.loss;
    if(c.byIdentity)for(let id=0;id<2;id++){
      const src=c.byIdentity[id],d=dst.byIdentity[id];
      if(!src)continue;
      d.win+=src.win;d.draw+=src.draw;d.loss+=src.loss;d.n+=src.n;
    }
  }
  return cells;
}
export async function rolloutCells(state,source,{samples=16,seed=20261009,pairs=null,onProgress=()=>{},yieldControl=async()=>{},clone,approximate=false,challenger}={}){
  validateAnalysis(state,samples,seed);
  const data=compactData(state,source),a=legalActions(state,0),b=legalActions(state,1);
  const schedule=trialSchedule(samples,seed,challenger);
  const selected=pairs??partitionCells(a.length,b.length,1).flat();
  const cells=a.map(()=>b.map(()=>emptyCell())),total=selected.length*samples;let completed=0;
  const effective=strategyMode(state,approximate);
  const choose=effective.approximate?continuationExpected:(s,d,r)=>continuation(s,d,r,clone);
  for(const [i,j] of selected){
    for(let k=0;k<samples;k++){
      const trial=schedule.seeds[k],trialChallenger=schedule.challengers[k],rollRandom=rng(trial);
      let simulated=cleanStep({...state,rng:trial,challenger:trialChallenger,events:[]},[a[i],b[j]],data,clone);
      while(!simulated.result)simulated=cleanStep(simulated,choose(simulated,data,rollRandom),data,clone);
      const outcomeKey=simulated.result==='A'?'win':simulated.result==='B'?'loss':'draw';
      cells[i][j][outcomeKey]++;
      cells[i][j].byIdentity[trialChallenger][outcomeKey]++;
      cells[i][j].byIdentity[trialChallenger].n++;
      completed++;
    }
    onProgress({completed,total});await yieldControl();
  }
  return {actions:[a,b],cells,completed,total,challengerMode:schedule.mode,oddChallenger:schedule.oddChallenger};
}
export function assembleStrategy(state,actions,cells,{samples,seed=20261009,iterations=4000,approximate=false,challenger}={}){
  const schedule=trialSchedule(samples,seed,challenger);
  const matrix=cells.map(row=>row.map(c=>(c.win+c.draw/2)/samples)),solution=solveMatrix(matrix,iterations);
  const aggregate={win:0,draw:0,loss:0};
  for(let i=0;i<actions[0].length;i++)for(let j=0;j<actions[1].length;j++)for(const key of Object.keys(aggregate))aggregate[key]+=solution.a[i]*solution.b[j]*cells[i][j][key]/samples;
  const sampleCell=cells[0]?.[0];
  const identityCounts=sampleCell?.byIdentity
    ? [sampleCell.byIdentity[0].n,sampleCell.byIdentity[1].n]
    : [schedule.challengers.filter(c=>c===0).length,schedule.challengers.filter(c=>c===1).length];
  const byIdentity=[0,1].map(c=>{
    const count=identityCounts[c];
    if(!count)return {challenger:c,count:0,outcomes:null};
    const outcomes={win:0,draw:0,loss:0};
    for(let i=0;i<actions[0].length;i++)for(let j=0;j<actions[1].length;j++){
      const bucket=cells[i][j].byIdentity?.[c];
      if(!bucket)continue;
      const weight=solution.a[i]*solution.b[j]/count;
      outcomes.win+=weight*bucket.win;outcomes.draw+=weight*bucket.draw;outcomes.loss+=weight*bucket.loss;
    }
    return {challenger:c,count,outcomes};
  });
  const simulations=actions[0].length*actions[1].length*samples;
  const report={version:STRATEGY_VERSION,rules:state.rules,round:state.round,seed,samples,simulations,actions,policies:[solution.a,solution.b],matrix,cells,outcomes:aggregate,
    challengerMode:schedule.mode,identityCounts,oddChallenger:schedule.oddChallenger,byIdentity,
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
export async function analyzeStrategy(state,source,{samples=16,seed=20261009,iterations=4000,onProgress=()=>{},yieldControl=async()=>{},clone,approximate=false,challenger}={}){
  const evaluated=await rolloutCells(state,source,{samples,seed,onProgress,yieldControl,clone,approximate,challenger});
  return assembleStrategy(state,evaluated.actions,evaluated.cells,{samples,seed,iterations,approximate,challenger});
}

