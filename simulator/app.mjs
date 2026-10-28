import {createBattle,stepBattle,GAME_STAT_NAMES,RULE_VERSION,canUseExperimental,experimentalPlan} from '/engine.mjs';
import {compactData,legalActions,partitionCells,mergeCells,assembleStrategy} from '/strategy.mjs';
import {makeBattleRecord} from '/records.mjs';
const $=id=>document.getElementById(id),el=(tag,text,cls)=>{const x=document.createElement(tag);if(text!==undefined)x.textContent=text;if(cls)x.className=cls;return x;};
let data,battle,initial,actions=[null,null],history=[];const config=[];
let strategyPool=null,analysisReject,lastStrategy,analysisBusy=false,autoPlaying=false,analysisId=0;
const statLabels={hp:'体力',atk:'攻击',def:'防御',spAtk:'特攻',spDef:'特防',spd:'速度'};
function error(e){$('error').textContent=e?.message||'';}
const mode=()=>$('experimental').checked?'experimental':'strict';
const allowed=(move,monsterId)=>move.support.ok||canUseExperimental(monsterId,mode());
const limitations=(move,monsterId)=>canUseExperimental(monsterId,mode())?experimentalPlan(move,data).warnings:move.support.reasons;
function effectsText(move){let pos=0,known=true;return (move.SideEffect||[]).map(id=>{const info=data.effects.find(e=>e.id===id);if(!info){known=false;const mw=data.supplemental?.supplementalEffects.find(e=>e.effectId===id);return mw?`MW 原始说明：${mw.description}（参数未确认）`:`效果 ${id}（说明待补充）`;}if(!known)return info.info+'（参数位置待确认）';const values=(move.SideEffectArg||[]).slice(pos,pos+info.argsNum);pos+=info.argsNum;return info.info.replace(/\{(\d+)\}/g,(_,n)=>[4,5].includes(id)&&Number(n)===0?GAME_STAT_NAMES[values[0]]:values[n]??'?');}).join('；')||'无附加效果';}
function renderConfig(i,id){
  const panel=$('config'+i);panel.replaceChildren();const side=i?'B':'A';panel.append(el('div',side+' 方 · 选择精灵','side'));
  const search=el('input');search.placeholder='搜索精灵名称或编号';search.setAttribute('aria-label',side+' 方精灵搜索');
  const select=el('select');select.setAttribute('aria-label',side+' 方精灵');panel.append(search,select);
  const selectable=data.monsters.filter(m=>(canUseExperimental(m.ID,mode())||data.types.find(t=>t.id===m.Type)) && m.moveIds.length);
  function options(q=''){select.replaceChildren();for(const m of selectable.filter(m=>m.ID===id||m.DefName.includes(q)||String(m.ID)===q)){const o=el('option',`${m.DefName} · #${m.ID}`);o.value=m.ID;select.append(o);}select.value=id;}
  options();search.addEventListener('input',()=>options(search.value.trim()));select.addEventListener('change',()=>renderConfig(i,Number(select.value)));
  const m=data.monsters.find(m=>m.ID===id);config[i]={monsterId:id,stats:{...m.stats},level:100,moveIds:[]};
  panel.append(el('p',`${data.types.find(t=>t.id===m.Type)?.cn}系 · #${id}`));
  const genderLabel=el('label','性别'),genderSelect=el('select');genderSelect.setAttribute('aria-label',side+' 方性别');
  for(const [value,name] of [['','未设置（相关条件不触发）'],['male','雄性'],['female','雌性']]){const o=el('option',name);o.value=value;genderSelect.append(o);}
  genderSelect.addEventListener('change',()=>{if(genderSelect.value)config[i].gender=genderSelect.value;else delete config[i].gender;});
  genderLabel.append(genderSelect);panel.append(genderLabel);
  const soulLabel=el('label','魂印版本'),soulSelect=el('select');soulSelect.setAttribute('aria-label',side+' 方魂印版本');
  const off=el('option','关闭魂印');off.value='';soulSelect.append(off);
  for(const soul of m.souls||[]){const o=el('option',`#${soul.effectIconId} · ${soul.support==='complete'?'已实现':soul.support==='model'?'实验（含待核对约定）':'待支持'} · ${soul.description.slice(0,45)}`);o.value=soul.id;o.disabled=!['complete','model'].includes(soul.support);soulSelect.append(o);}
  const soulInfo=el('p',undefined,'warning');
  const updateSoul=()=>{const soul=(m.souls||[]).find(s=>s.id===soulSelect.value);config[i].soul=soul?{mode:soul.support,id:soul.id}:{mode:'off'};
    soulInfo.textContent=soul?`${soul.description}（${soul.support==='model'?'实验实现，含待核对约定':'按说明实现'}，尚未实战校准）${(soul.assumptions??[]).join('；')}${soul.requirements?.includes('foe.gender')?'；需设置对手性别，未设置时相关条件不触发。':''}`:data.soulCatalog?.available?'本局不模拟该精灵的魂印；待支持版本不能启用。':data.soulCatalog?.reason||'魂印数据未加载';};
  const supported=(m.souls||[]).filter(s=>s.support==='complete');if(supported.length===1)soulSelect.value=supported[0].id;
  soulSelect.addEventListener('change',updateSoul);updateSoul();soulLabel.append(soulSelect);panel.append(soulLabel,soulInfo);
  if(m.souls?.length){const details=el('details'),summary=el('summary',`魂印说明与支持范围（${m.souls.length} 个版本）`);details.append(summary);
    for(const soul of m.souls)details.append(el('p',`#${soul.effectIconId}：${soul.description} · ${soul.support==='complete'?'已实现，未实战校准':soul.support==='model'?'实验实现：'+soul.assumptions.join('；'):soul.reason}`));panel.append(details);}
  const stats=el('div',undefined,'stats');
  for(const [key,name] of Object.entries(statLabels)){const label=el('label',name),input=el('input');input.type='number';input.min=1;input.max=100000;input.step=1;input.value=m.stats[key];input.addEventListener('input',()=>config[i].stats[key]=Number(input.value));label.append(input);stats.append(label);}panel.append(stats);
  const count=el('p','普通技能：已选 0 / 4','count');panel.append(count);const list=el('div',undefined,'skill-list');
  const moves=m.regularMoveIds.map(id=>data.moves.find(s=>s.ID===id)).filter(Boolean).sort((a,b)=>Number(b.support.ok)-Number(a.support.ok)||b.Power-a.Power||a.ID-b.ID);
  const defaults=new Set(moves.filter(x=>allowed(x,id)).slice(0,4).map(x=>x.ID));
  for(const move of moves){const usable=allowed(move,id),warnings=limitations(move,id);const row=el('div',undefined,'skill-row'+(usable?'':' unsupported')),check=el('input');check.type='checkbox';check.id=`skill-${i}-${move.ID}`;check.disabled=!usable;check.checked=defaults.has(move.ID);if(check.checked)config[i].moveIds.push(move.ID);
    const label=el('label',move.Name);label.htmlFor=check.id;label.append(el('small',`${{1:'物理',2:'特殊',4:'属性'}[move.Category]||'未知'} · 威力 ${move.Power} · PP ${move.MaxPP} · 先制 ${move.Priority}`));label.append(el('small',effectsText(move)));if(warnings.length)label.append(el('small',(usable?'实验限制：':'暂不可用：')+warnings.join('；'),'warning'));
    check.addEventListener('change',()=>{if(check.checked&&config[i].moveIds.filter(id=>m.regularMoveIds.includes(id)).length>=4){check.checked=false;return error(Error('普通技能最多携带四个'));}config[i].moveIds=check.checked?[...config[i].moveIds,move.ID]:config[i].moveIds.filter(id=>id!==move.ID);count.textContent=`普通技能：已选 ${config[i].moveIds.filter(id=>m.regularMoveIds.includes(id)).length} / 4`;error();});row.append(check,label);list.append(row);
  }count.textContent=`普通技能：已选 ${defaults.size} / 4`;panel.append(list);if(defaults.size<4)panel.append(el('p','该精灵目前不足四个可结算普通技能，请选择其他精灵。'));
  const fifthLabel=el('label','第五技能（独立槽）'),fifthSelect=el('select');fifthSelect.setAttribute('aria-label',side+' 方第五技能');const none=el('option',m.fifthMoveIds.length?'不携带第五技能':'该精灵没有第五技能');none.value='';fifthSelect.append(none);
  for(const id of m.fifthMoveIds){const move=data.moves.find(s=>s.ID===id);if(!move)continue;const option=el('option',move.Name+(move.support.ok?'':allowed(move,m.ID)?' · 实验':' · 暂不支持'));option.value=id;option.disabled=!allowed(move,m.ID);fifthSelect.append(option);}
  const fifthInfo=el('p',undefined,'warning');
  fifthSelect.disabled=!m.fifthMoveIds.length;fifthSelect.addEventListener('change',()=>{config[i].moveIds=config[i].moveIds.filter(id=>!m.fifthMoveIds.includes(id));const selected=Number(fifthSelect.value);if(selected)config[i].moveIds.push(selected);const move=data.moves.find(x=>x.ID===selected);fifthInfo.textContent=move?[effectsText(move),...limitations(move,m.ID)].join('；'):'';error();});fifthLabel.append(fifthSelect);panel.append(fifthLabel,fifthInfo);
}
function renderBattle(){
  $('battle-mode').textContent=battle.mode==='experimental'?'实验模式：未实现效果会跳过，胜负仅代表这个简化模型。':'严格模式：仅允许当前引擎已支持的技能。';
  $('limitations').replaceChildren();if(battle.limitations.length){const details=el('details'),summary=el('summary',`查看规则限制与校准说明（${battle.limitations.length} 项）`);details.append(summary);for(const entry of battle.limitations)details.append(el('p',`${entry.side?'B':'A'} 方「${entry.name}」：${entry.warnings.join('；')}`));$('limitations').append(details);}
  $('fighters').replaceChildren();$('round').textContent=battle.result?`第 ${battle.round} 回合 · 对局结束`:`第 ${battle.round+1} 回合 / 10`;
  battle.fighters.forEach((f,i)=>{
    const panel=el('div',undefined,'card '+(i?'b':'a'));panel.append(el('div',(i?'B':'A')+' 方','side'),el('h2',f.name));
    if(f.soul)panel.append(el('p',f.soul.mode!=='off'?`魂印${f.soul.mode==='model'?'（实验）':''}：${f.soul.description}`:'魂印：已关闭'));
    const bar=el('div',undefined,'hp'),fill=el('div');fill.style.width=(100*f.hp/f.maxHp)+'%';bar.append(fill);panel.append(bar);
    const hp=el('div',undefined,'hp-text');hp.append(el('span',`体力 ${f.hp} / ${f.maxHp}`),el('span',data.types.find(t=>t.id===f.type)?.cn+'系'));panel.append(hp);
    const guards=[];
    if(f.shield>0)guards.push(`护盾 ${f.shield}`);
    if(f.barrier>0)guards.push(`护罩 ${f.barrier}`);
    if(f.attackImmuneHits>0)guards.push(`免疫攻击 ${f.attackImmuneHits}次`);
    if(f.attackImmuneTurns>0)guards.push(`免疫攻击 ${f.attackImmuneTurns}回合`);
    if(f.attackDamageImmuneHits>0)guards.push(`免疫攻击伤害 ${f.attackDamageImmuneHits}次`);
    if(f.attackDamageImmuneTurns>0)guards.push(`免疫攻击伤害 ${f.attackDamageImmuneTurns}回合`);
    if(f.mustCritHits>0)guards.push(`必暴 ${f.mustCritHits}次`);
    if(f.mustCritTurns>0)guards.push(`必暴 ${f.mustCritTurns}回合`);
    if(guards.length)panel.append(el('p',guards.join(' · ')));
    panel.append(el('p',Object.entries(f.stages).filter(([,v])=>v).map(([k,v])=>`${statLabels[k]||'命中'} ${v>0?'+':''}${v}`).join(' · ')||'能力等级无变化'));
    if(!actions[i]?.item&&!f.moves.some(s=>s.id===actions[i]&&s.pp>0))actions[i]=f.moves.find(s=>s.pp>0)?.id??null;
    for(const slot of f.moves){const move=data.moves.find(m=>m.ID===slot.id),warnings=f.experimental?experimentalPlan(move,data).warnings:[],button=el('button',move.Name+(slot.fifth?' · 第五技能':'')+(warnings.length?' · 实验':''),'move-button'+(slot.id===actions[i]?' active':''));button.append(el('small',`PP ${slot.pp} / ${move.MaxPP}`));button.title=[effectsText(move),...warnings].join('；');button.disabled=slot.pp===0||!!battle.result;button.addEventListener('click',()=>{actions[i]=slot.id;renderBattle();});panel.append(button);}
    panel.append(el('p','药品 · 不限次数 · 使用后本回合不出招'));
    for(const [item,name] of [['hp','体力药 · 回复 250 HP'],['pp','PP 药 · 全技能回复 20 PP']]) {const button=el('button',name,'move-button'+(actions[i]?.item===item?' active':''));button.disabled=!!battle.result;button.addEventListener('click',()=>{actions[i]={type:'item',item};renderBattle();});panel.append(button);}
    $('fighters').append(panel);
  });
  $('step').disabled=!!battle.result||autoPlaying;$('result').textContent=battle.result==='draw'?'战平':battle.result?`${battle.result} 方获胜`:'';
  updateStrategyControls();
  $('log').replaceChildren();let round=0;for(const event of battle.events){if(round!==event.round){round=event.round;$('log').append(el('li',`第 ${round} 回合`,'round'));}$('log').append(el('li',event.text));}$('log').scrollTop=$('log').scrollHeight;
}
function actionName(action){return action===null?'等待':typeof action==='object'?action.item==='hp'?'体力药 +250 HP':'PP 药 · 全技能 +20 PP':data.moves.find(m=>m.ID===action)?.Name||String(action);}
const percent=x=>(x*100).toFixed(1)+'%';
function updateStrategyControls(){
  $('analyze').disabled=analysisBusy||autoPlaying||!!battle?.result;
  $('auto-play').disabled=analysisBusy||autoPlaying||!!battle?.result;
  $('strategy-samples').disabled=analysisBusy||autoPlaying;$('strategy-seed').disabled=analysisBusy||autoPlaying;
  $('strategy-approximate').disabled=analysisBusy||autoPlaying;
  $('strategy-stop').hidden=!analysisBusy&&!autoPlaying;
}
function terminatePool(){if(!strategyPool)return;for(const worker of strategyPool)worker.terminate();strategyPool=null;}
function cancelStrategy(clear=true){
  analysisId++;autoPlaying=false;terminatePool();analysisBusy=false;
    if(analysisReject){const stopped=Error('策略模拟已停止');stopped.name='AbortError';analysisReject(stopped);analysisReject=null;}
  if(clear){lastStrategy=null;$('strategy-output').replaceChildren();}
  $('strategy-status').textContent=battle?.result?'对局已结束':'等待分析';updateStrategyControls();
}
function samplePolicy(probabilities){let r=Math.random();for(let i=0;i<probabilities.length;i++){r-=probabilities[i];if(r<=0)return i;}return probabilities.length-1;}
function chooseStrategy(result){return result.actions.map((choices,side)=>structuredClone(choices[samplePolicy(result.policies[side])]));}
function downloadJson(report,name){const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));const a=el('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function renderStrategy(result){
  const output=$('strategy-output');output.replaceChildren();
  const summary=el('div',undefined,'strategy-summary');
  summary.append(el('strong',`预估结果：A 胜 ${percent(result.outcomes.win)} · 战平 ${percent(result.outcomes.draw)} · B 胜 ${percent(result.outcomes.loss)}`));
  if(result.approximate)summary.append(el('p','快速近似：后续回合按期望伤害估计，没有逐步模拟。下面的比例和胜率与标准分析不同。','warning'));
  if(result.fallbackReason)summary.append(el('p',result.fallbackReason,'warning'));
  summary.append(el('p',`完成 ${result.simulations.toLocaleString()} 次对局模拟，每组 ${result.samples} 次。双方均采用下面的混合策略。`));
  summary.append(el('p',result.notice,'warning'));output.append(summary);
  if(result.limitations.length)output.append(el('p',`本次对局有 ${result.limitations.length} 项规则限制或校准说明，详情见上方对局限制。`,'warning'));
  if(Math.max(...result.matrix.flat())-Math.min(...result.matrix.flat())<0.000001)output.append(el('p','所有行动组合的采样得分相同，目前无法区分优劣；下面给出均匀使用比例。','warning'));
  const columns=el('div',undefined,'columns');
  result.actions.forEach((choices,side)=>{
    const card=el('div',undefined,'card '+(side?'b':'a'));card.append(el('h2',`${side?'B':'A'} 方 · 建议使用比例`));
    choices.map((action,i)=>({action,p:result.policies[side][i]})).sort((a,b)=>b.p-a.p).forEach(({action,p})=>{
      const row=el('div',undefined,'policy-row');row.append(el('span',actionName(action)),el('strong',percent(p)));
      const bar=el('div',undefined,'policy-bar'),fill=el('div');fill.style.width=percent(p);bar.append(fill);row.append(bar);card.append(row);
    });columns.append(card);
  });output.append(columns);
  const buttons=el('div',undefined,'strategy-actions'),apply=el('button','按比例选定双方行动'),save=el('button','导出策略报告','quiet');
  apply.disabled=autoPlaying;apply.addEventListener('click',()=>{actions=chooseStrategy(result);renderBattle();error();});
  save.addEventListener('click',()=>downloadJson({...result,state:battle},'seer-strategy-report.json'));buttons.append(apply,save);output.append(buttons);
  const details=el('details'),heading=el('summary','查看行动组合与分析依据');details.append(heading);
  details.append(el('p',`A 方得分 = 胜率 + ½ 平局率。对当前采样矩阵，双方最优反制对应的得分范围 ${percent(result.lower)}–${percent(result.upper)}，求解差距 ${(100*result.gap).toFixed(2)} 个百分点。这个差距不包含采样误差。`));
  details.append(el('p',result.continuation));
  const wrap=el('div',undefined,'matrix-scroll'),table=el('table'),head=el('tr');head.append(el('th','A 行动 ↓ / B 行动 →'));result.actions[1].forEach(a=>head.append(el('th',actionName(a))));const thead=el('thead');thead.append(head);table.append(thead);const tbody=el('tbody');
  result.matrix.forEach((row,i)=>{const tr=el('tr');tr.append(el('th',actionName(result.actions[0][i])));row.forEach((score,j)=>{const cell=el('td',percent(score)),c=result.cells[i][j];cell.title=`A 胜 ${c.win} 次 / 平 ${c.draw} 次 / B 胜 ${c.loss} 次`;tr.append(cell);});tbody.append(tr);});table.append(tbody);wrap.append(table);details.append(wrap);output.append(details);
}
function workerCount(){const n=navigator.hardwareConcurrency;return Number.isInteger(n)&&n>0?n:1;}
function ensurePool(size){
  if(strategyPool?.length===size)return strategyPool;
  terminatePool();strategyPool=Array.from({length:size},()=>new Worker('/strategy-worker.mjs',{type:'module'}));return strategyPool;
}
function runAnalysis(){
  if(!battle||battle.result)return Promise.reject(Error('对局已经结束'));
  const samples=Number($('strategy-samples').value),seed=Number($('strategy-seed').value),approximate=$('strategy-approximate').checked;
  if(!Number.isInteger(seed)||seed<0||seed>0xffffffff)return Promise.reject(Error('分析种子需为 0–4294967295 的整数'));
  const sides=[legalActions(battle,0),legalActions(battle,1)];
  const analysisSeed=(seed+battle.round)>>>0,options={samples,seed:analysisSeed,iterations:4000,approximate};
  const chunks=partitionCells(sides[0].length,sides[1].length,workerCount()),total=sides[0].length*sides[1].length*samples;
  analysisBusy=true;updateStrategyControls();$('strategy-status').textContent=`正在用 ${chunks.length} 个线程比较双方行动…`;
  const id=++analysisId,pool=ensurePool(chunks.length),catalog=compactData(battle,data);
  return new Promise((resolve,reject)=>{
    analysisReject=reject;
    let settled=false,remaining=chunks.length;const partials=new Array(chunks.length),progress=chunks.map(()=>0);
    const finish=(err,result)=>{if(settled||id!==analysisId)return;settled=true;if(err)terminatePool();analysisBusy=false;analysisReject=null;updateStrategyControls();if(err){$('strategy-status').textContent='分析失败';reject(Error(err));}else{lastStrategy=result;$('strategy-status').textContent=`第 ${result.round+1} 回合分析完成`;renderStrategy(result);resolve(result);}};
    pool.forEach((worker,index)=>{
      worker.onmessage=({data:message})=>{
        if(message.id!==id||id!==analysisId||settled)return;
        if(message.progress){progress[index]=message.progress.completed;const completed=progress.reduce((sum,n)=>sum+n,0);$('strategy-status').textContent=`正在用 ${chunks.length} 个线程模拟 ${completed.toLocaleString()} / ${total.toLocaleString()} 次`;return;}
        if(message.error)return finish(message.error);
        partials[index]=message.partial;remaining--;
        if(remaining>0)return;
        try{finish(null,assembleStrategy(battle,sides,mergeCells(sides,partials),options));}
        catch(error){finish(error.message);}
      };
      worker.onerror=event=>finish(event.message||'策略分析失败');
      worker.postMessage({id,state:battle,data:catalog,options,pairs:chunks[index]});
    });
  });
}
function advance(submitted){battle=stepBattle(battle,submitted,data);history.push(structuredClone(submitted));actions=actions.map(a=>a?.item?null:a);lastStrategy=null;$('strategy-output').replaceChildren();$('strategy-status').textContent=battle.result?'对局已结束':'局面已变化，请重新分析';error();renderBattle();}
$('analyze').addEventListener('click',async()=>{try{error();await runAnalysis();}catch(e){if(e.name!=='AbortError')error(e);}});
$('strategy-stop').addEventListener('click',()=>{cancelStrategy(false);$('strategy-status').textContent='已停止；保留已完成回合';renderBattle();});
$('auto-play').addEventListener('click',async()=>{
  autoPlaying=true;updateStrategyControls();renderBattle();
  try{error();while(autoPlaying&&!battle.result){const approximate=$('strategy-approximate').checked;const reusable=lastStrategy?.round===battle.round&&lastStrategy.samples===Number($('strategy-samples').value)&&lastStrategy.seed===((Number($('strategy-seed').value)+battle.round)>>>0)&&!!lastStrategy.approximate===approximate;const result=reusable?lastStrategy:await runAnalysis();if(!autoPlaying)break;advance(chooseStrategy(result));await new Promise(resolve=>setTimeout(resolve,0));}}
  catch(e){if(e.name!=='AbortError')error(e);}finally{autoPlaying=false;updateStrategyControls();renderBattle();}
});
function example(){error();$('configs').replaceChildren();for(let i=0;i<2;i++){const p=el('div',undefined,'card '+(i?'b':'a'));p.id='config'+i;$('configs').append(p);renderConfig(i,[3,6][i]);}}
$('example').addEventListener('click',example);
$('experimental').addEventListener('change',example);
$('start').addEventListener('click',()=>{try{initial={mode:mode(),seed:Number($('seed').value),fighters:structuredClone(config)};battle=createBattle(initial,data);cancelStrategy();history=[];actions=[null,null];$('setup').hidden=true;$('arena').hidden=false;error();renderBattle();}catch(e){error(e);}});
$('step').addEventListener('click',()=>{try{cancelStrategy();advance(structuredClone(actions));}catch(e){error(e);}});
$('reset').addEventListener('click',()=>{cancelStrategy();$('setup').hidden=false;$('arena').hidden=true;error();});
$('export').addEventListener('click',()=>downloadJson(makeBattleRecord(initial,history,battle,data),'seer-battle-record.json'));
try{data=await fetch('/api/catalog').then(r=>{if(!r.ok)throw Error('配置加载失败');return r.json();});example();}catch(e){error(e);$('start').disabled=true;}

