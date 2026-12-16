import {createBattle,stepBattle,cloneBattleState,GAME_STAT_NAMES,RULE_VERSION,canUseExperimental,experimentalPlan} from '/engine.mjs';
import {compactData,legalActions,partitionCells,mergeCells,assembleStrategy} from '/strategy.mjs';
import {chooseFromStrategy,canReuseStrategyReport,runBattleSimulation,estimateRemainingMs,formatEta,roundActionStats,perspectiveOutcomes,summarizeBranchDisplayForSide} from '/autoplay.mjs';
import {searchTurnReport} from '/strategy-search.mjs';
import {mctsTurnReport} from '/strategy-mcts.mjs';
import {describeMoveEffects} from '/effects/validation.mjs';
import {makeBattleRecord} from '/records.mjs';
import {defaultRegularMoveIds} from '/default-moves.mjs';
import {buildPresetStats,MINTMARKS_HOLY_WAR_ALPHA,NATURES} from '/stat-presets.mjs';
import {listSuits,listGoggles,listGemFamilies} from '/equipment/index.mjs';
import {DEFAULT_SOUL_ID_BY_MONSTER} from '/souls/catalog.mjs';
const $=id=>document.getElementById(id),el=(tag,text,cls)=>{const x=document.createElement(tag);if(text!==undefined)x.textContent=text;if(cls)x.className=cls;return x;};
let data,battle,initial,actions=[null,null],history=[];const SLOT_COUNT=6;const DEFAULT_TEAM_IDS=[[4186,3311,4000,4946,3788,3673],[4766,4950,3432,4800,3586,3516]];const config=[[],[]];let editingSlot=[0,0];
let strategyPool=null,analysisReject,lastStrategy,analysisBusy=false,autoPlaying=false,analysisId=0,autoPlayTurnMs=[],lastSimulation=null;
const statLabels={hp:'体力',atk:'攻击',def:'防御',spAtk:'特攻',spDef:'特防',spd:'速度'};
function error(e){$('error').textContent=e?.message||'';}
const mode=()=>$('experimental').checked?'experimental':'strict';
const allowed=(move,monsterId)=>move.support.ok||canUseExperimental(monsterId,mode());
const limitations=(move,monsterId)=>canUseExperimental(monsterId,mode())?experimentalPlan(move,data).warnings:move.support.reasons;
function effectsText(move){return describeMoveEffects(move,{effects:data.effects,supplementalEffects:data.supplemental?.supplementalEffects,statNames:GAME_STAT_NAMES});}
function defaultSoulFor(monster,poolSoulId=null){
  const preferredPool=poolSoulId&&(monster.souls||[]).find(s=>s.id===poolSoulId&&['complete','model'].includes(s.support));
  if(preferredPool)return preferredPool;
  const preferredDefault=DEFAULT_SOUL_ID_BY_MONSTER.get(monster.ID);
  const preferred=preferredDefault&&(monster.souls||[]).find(s=>s.id===preferredDefault&&['complete','model'].includes(s.support));
  if(preferred)return preferred;
  const supported=(monster.souls||[]).filter(s=>s.support==='complete');
  return supported.length===1?supported[0]:null;
}
function poolEntries(){
  return (data.pool||[]).map(p=>({...p,monster:data.monsters.find(m=>m.ID===p.id)}))
    .filter(entry=>entry.monster&&(canUseExperimental(entry.monster.ID,mode())||data.types.find(t=>t.id===entry.monster.Type))&&entry.monster.moveIds.length);
}
function createFighterConfig(side,slot,id){
  const m=data.monsters.find(x=>x.ID===id);
  if(!m)throw Error(`精灵 ${id} 不存在`);
  if(data.pool?.length&&!data.pool.some(p=>p.id===id))throw Error('仅可选择 75 只环境池中的精灵');
  const entry=(data.pool||[]).find(p=>p.id===id);
  const loadout=data.loadouts?.[String(id)];
  const defaults=data.loadoutDefaults||{};
  const equipment={
    suit:listSuits().some(s=>s.id===defaults.suit)?defaults.suit:null,
    goggles:listGoggles().some(g=>g.id===defaults.goggles)?defaults.goggles:null,
    title:null,
    gems:{},
  };
  const allowedMove=move=>allowed(move,id);
  let moveIds=[];
  if(loadout?.moves){
    const candidates=[...(loadout.moves.regular||[]),...(loadout.moves.fifth!=null?[loadout.moves.fifth]:[])];
    const usableMoves=candidates.map(mid=>data.moves.find(x=>x.ID===Number(mid))).filter(mv=>mv&&allowedMove(mv));
    const regular=usableMoves.filter(mv=>m.regularMoveIds.includes(mv.ID)).slice(0,4);
    const fifth=usableMoves.find(mv=>m.fifthMoveIds.includes(mv.ID));
    if(regular.length===4)moveIds=[...regular.map(mv=>mv.ID),...(fifth?[fifth.ID]:[])];
  }
  if(!moveIds.length){
    moveIds=defaultRegularMoveIds(m,data,{allowed:allowedMove}).slice(0,4);
    const loadoutFifth=loadout?.moves?.fifth!=null?data.moves.find(x=>x.ID===Number(loadout.moves.fifth)):null;
    if(loadoutFifth&&allowedMove(loadoutFifth)&&m.fifthMoveIds.includes(loadoutFifth.ID))moveIds.push(loadoutFifth.ID);
  }
  const selectedMoveIds=new Set(moveIds);
  for(const [mid,gid] of Object.entries(loadout?.gems||{})){
    if(!selectedMoveIds.has(Number(mid))||Object.keys(equipment.gems).length>=3)continue;
    if((data.gems||[]).some(g=>Number(g.ID)===Number(gid)))equipment.gems[Number(mid)]=Number(gid);
  }
  const cfg={monsterId:id,useStatPreset:true,mintmarkOverride:'auto',natureOverride:'auto',level:100,moveIds,equipment};
  const soul=defaultSoulFor(m,entry?.soulId);
  cfg.soul=soul?{mode:soul.support,id:soul.id}:{mode:'off'};
  if(loadout?.characteristic)cfg.characteristic=loadout.characteristic;
  cfg.stats=buildPresetStats(m,{mode:'pvp',equipment});
  return cfg;
}
function renderTeamSide(side){
  const wrap=$('team'+side);if(!wrap)return;
  wrap.replaceChildren();
  const sideLabel=side?'B':'A';
  wrap.append(el('div',`${sideLabel} 方 · 75 池满编 6 只（槽位 1 为首发，1v1 单挑）`,'side'));
  const slotBar=el('div',undefined,'team-slots');slotBar.setAttribute('role','tablist');slotBar.setAttribute('aria-label',`${sideLabel} 方队伍槽位`);
  for(let slot=0;slot<SLOT_COUNT;slot++){
    const cfg=config[side][slot];
    const m=data.monsters.find(x=>x.ID===cfg.monsterId);
    const button=el('button',`${slot+1}${slot===0?' · 首发':' · 候补'} ${m.DefName}`,'slot-tab'+(slot===editingSlot[side]?' active':''));
    button.type='button';button.setAttribute('role','tab');button.setAttribute('aria-selected',slot===editingSlot[side]?'true':'false');
    button.addEventListener('click',()=>{editingSlot[side]=slot;renderTeamSide(side);});
    slotBar.append(button);
  }
  wrap.append(slotBar);
  const editor=el('div');editor.id='config'+side;wrap.append(editor);
  renderConfig(side,editingSlot[side]);
}
function renderConfig(side,slot){
  const panel=$('config'+side);if(!panel)return;panel.replaceChildren();
  const cfg=config[side][slot],id=cfg.monsterId,m=data.monsters.find(x=>x.ID===id),sideLabel=side?'B':'A';
  panel.append(el('div',`${sideLabel} 方 · 槽位 ${slot+1}${slot===0?'（首发单挑）':'（候补：仅背包/魂印/团队光环联动）'} · 75 只环境池`,'side'));
  const search=el('input');search.placeholder='搜索 75 只环境池精灵名称或编号';search.setAttribute('aria-label',`${sideLabel} 方精灵搜索（槽位 ${slot+1}）`);
  const select=el('select');select.setAttribute('aria-label',`${sideLabel} 方精灵（槽位 ${slot+1}）`);panel.append(search,select);
  const selectable=poolEntries();
  function options(q=''){
    select.replaceChildren();
    for(const entry of selectable.filter(entry=>entry.id===id||entry.monster.DefName.includes(q)||String(entry.id)===q)){
      const tag=entry.limit?` · ${entry.limit}`:entry.rank?` · 池#${entry.rank}`:'';
      const o=el('option',`${entry.monster.DefName} · #${entry.id}${tag}`);o.value=entry.id;select.append(o);
    }
    select.value=id;
  }
  options();search.addEventListener('input',()=>options(search.value.trim()));
  select.addEventListener('change',()=>{
    const nextId=Number(select.value);
    if(nextId===cfg.monsterId)return;
    config[side][slot]=createFighterConfig(side,slot,nextId);
    renderTeamSide(side);error();
  });
  const poolEntry=(data.pool||[]).find(p=>p.id===id);
  panel.append(el('p',`${data.types.find(t=>t.id===m.Type)?.cn}系 · #${id}${poolEntry?` · 75 池 #${poolEntry.rank}${poolEntry.limit?` · ${poolEntry.limit}`:''}`:''}`));
  const genderLabel=el('label','性别'),genderSelect=el('select');genderSelect.setAttribute('aria-label',`${sideLabel} 方性别（槽位 ${slot+1}）`);
  for(const [value,name] of [['','未设置（相关条件不触发）'],['male','雄性'],['female','雌性']]){const o=el('option',name);o.value=value;genderSelect.append(o);}
  genderSelect.value=cfg.gender??'';genderSelect.addEventListener('change',()=>{if(genderSelect.value)cfg.gender=genderSelect.value;else delete cfg.gender;});genderLabel.append(genderSelect);panel.append(genderLabel);
  const soulLabel=el('label','魂印版本'),soulSelect=el('select');soulSelect.setAttribute('aria-label',`${sideLabel} 方魂印版本（槽位 ${slot+1}）`);
  const off=el('option','关闭魂印');off.value='';soulSelect.append(off);
  for(const soul of m.souls||[]){const o=el('option',`#${soul.effectIconId} · ${soul.support==='complete'?'已实现':soul.support==='model'?'实验（含待核对约定）':'待支持'} · ${soul.description.slice(0,45)}`);o.value=soul.id;o.disabled=!['complete','model'].includes(soul.support);soulSelect.append(o);}
  const soulInfo=el('p',undefined,'warning');
  const updateSoul=()=>{const soul=(m.souls||[]).find(s=>s.id===soulSelect.value);cfg.soul=soul?{mode:soul.support,id:soul.id}:{mode:'off'};
    soulInfo.textContent=soul?`${soul.description}（${soul.families?.includes('no-battle-effect')?'无战斗效果，仅界面信息':soul.families?.includes('no-single-battle-effect')?'单挑中无效果（只影响下一只出场精灵）':soul.support==='model'?'实验实现，含待核对约定':'按说明实现'}，尚未实战校准）${(soul.assumptions??[]).join('；')}${soul.requirements?.includes('foe.gender')?'；需设置对手性别，未设置时相关条件不触发。':''}`:data.soulCatalog?.available?'本局不模拟该精灵的魂印；待支持版本不能启用。':data.soulCatalog?.reason||'魂印数据未加载';};
  const currentSoul=cfg.soul&&cfg.soul.mode!=='off'?(m.souls||[]).find(s=>s.id===cfg.soul.id):null;
  soulSelect.value=currentSoul?currentSoul.id:'';
  soulSelect.addEventListener('change',updateSoul);updateSoul();soulLabel.append(soulSelect);panel.append(soulLabel,soulInfo);
  if(m.souls?.length){const details=el('details'),summary=el('summary',`魂印说明与支持范围（${m.souls.length} 个版本）`);details.append(summary);
    for(const soul of m.souls)details.append(el('p',`#${soul.effectIconId}：${soul.description} · ${soul.support==='complete'?'已实现，未实战校准':soul.support==='model'?'实验实现：'+soul.assumptions.join('；'):soul.reason}`));panel.append(details);}
  const statInputs=new Map();
  const writeStats=()=>{for(const [key,input] of statInputs)input.value=cfg.stats?.[key]??'';};
  const applyPresetStats=()=>{
    const base=data.monsters.find(x=>x.ID===cfg.monsterId)||m;
    cfg.stats=buildPresetStats(base,{
      mode:cfg.useStatPreset?'pvp':'plain',
      mintmarkId:cfg.mintmarkOverride==='auto'?undefined:cfg.mintmarkOverride==='none'?null:cfg.mintmarkOverride,
      natureId:cfg.natureOverride==='auto'?undefined:cfg.natureOverride==='none'?null:cfg.natureOverride,
      equipment:cfg.equipment,
    });
    writeStats();
  };
  const presetLabel=el('label',undefined,'mode-choice'),presetCheck=el('input');presetCheck.type='checkbox';presetCheck.checked=cfg.useStatPreset;
  presetCheck.addEventListener('change',()=>{cfg.useStatPreset=presetCheck.checked;applyPresetStats();});
  presetLabel.append(presetCheck,el('span','标准养成（个体31 + 性格 + 圣战α刻印）'));panel.append(presetLabel);
  const mintLabel=el('label','刻印'),mintSelect=el('select');
  for(const [value,text] of [['auto',`自动（物攻≥特攻→锋α，否则舞α）`],['none','无刻印'],...Object.values(MINTMARKS_HOLY_WAR_ALPHA).map(x=>[x.id,x.name])]){const o=el('option',text);o.value=value;mintSelect.append(o);}
  mintSelect.value=cfg.mintmarkOverride;mintSelect.addEventListener('change',()=>{cfg.mintmarkOverride=mintSelect.value;applyPresetStats();});mintLabel.append(mintSelect);panel.append(mintLabel);
  const natureLabel=el('label','性格'),natureSelect=el('select');
  for(const [value,text] of [['auto',`自动（+高攻项 -另一攻）`],['none','无性格修正'],...NATURES.map(n=>[n.id,`${n.name} +${statLabels[n.up]} -${statLabels[n.down]}`])]){const o=el('option',text);o.value=value;natureSelect.append(o);}
  natureSelect.value=cfg.natureOverride;natureSelect.addEventListener('change',()=>{cfg.natureOverride=natureSelect.value;applyPresetStats();});natureLabel.append(natureSelect);panel.append(natureLabel);
  const suitLabel=el('label','套装'),suitSelect=el('select');suitSelect.setAttribute('aria-label',`${sideLabel} 方套装（槽位 ${slot+1}）`);
  const suitNone=el('option','无套装');suitNone.value='';suitSelect.append(suitNone);
  for(const suit of listSuits()){const bonusParts=Object.entries(statLabels).filter(([k])=>suit.bonus[k]).map(([k,n])=>`${n}+${suit.bonus[k]}`).join(' ');const o=el('option',`${suit.name}（${bonusParts}）`);o.value=suit.id;suitSelect.append(o);}
  suitSelect.value=cfg.equipment?.suit??'';
  const suitInfo=el('p',undefined,'warning');
  const gogglesLabel=el('label','目镜'),gogglesSelect=el('select');gogglesSelect.setAttribute('aria-label',`${sideLabel} 方目镜（槽位 ${slot+1}）`);
  const gogglesNone=el('option','无目镜');gogglesNone.value='';gogglesSelect.append(gogglesNone);
  for(const goggles of listGoggles()){const o=el('option',`${goggles.name}（攻击+${goggles.bonus.atk??0} 特攻+${goggles.bonus.spAtk??0} 体力+${goggles.bonus.hp??0}）`);o.value=goggles.id;gogglesSelect.append(o);}
  gogglesSelect.value=cfg.equipment?.goggles??'';
  const updateEquipmentInfo=()=>{
    const suit=listSuits().find(s=>s.id===suitSelect.value);
    const goggles=listGoggles().find(g=>g.id===gogglesSelect.value);
    const lines=[];
    if(suit) lines.push(`${suit.pieces.join('、')}。${suit.description} 战斗效果的约定写在对局限制说明里。`);
    if(goggles) lines.push(`${goggles.name}：${goggles.description} 仅加面板，没有战斗效果。`);
    if(!lines.length) lines.push('未装备套装或目镜。称号（例如能力称号「神话」：防御+25、特防+25、体力+100）尚未结算。');
    suitInfo.textContent=lines.join(' ');
  };
  const syncEquipment=()=>{
    cfg.equipment={suit:suitSelect.value||null,goggles:gogglesSelect.value||null,title:null,gems:cfg.equipment?.gems??{}};
    updateEquipmentInfo();applyPresetStats();
  };
  suitSelect.addEventListener('change',syncEquipment);gogglesSelect.addEventListener('change',syncEquipment);
  suitLabel.append(suitSelect);gogglesLabel.append(gogglesSelect);panel.append(suitLabel,gogglesLabel,suitInfo);
  const stats=el('div',undefined,'stats');
  for(const [key,name] of Object.entries(statLabels)){const label=el('label',name),input=el('input');input.type='number';input.min=1;input.max=100000;input.step=1;input.value=cfg.stats?.[key]??'';statInputs.set(key,input);input.addEventListener('input',()=>{cfg.useStatPreset=false;presetCheck.checked=false;cfg.stats[key]=Number(input.value);});label.append(input);stats.append(label);}
  if(cfg.useStatPreset&&!cfg.stats)applyPresetStats();else{updateEquipmentInfo();writeStats();}
  panel.append(stats);
  const count=el('p','普通技能：已选 0 / 4','count');panel.append(count);const list=el('div',undefined,'skill-list');
  const moves=m.regularMoveIds.map(id=>data.moves.find(s=>s.ID===id)).filter(Boolean).sort((a,b)=>Number(b.support.ok)-Number(a.support.ok)||b.Power-a.Power||a.ID-b.ID);
  const gemFamilies=listGemFamilies(data.gems);
  for(const move of moves){const usable=allowed(move,id),warnings=limitations(move,id);const row=el('div',undefined,'skill-row'+(usable?'':' unsupported')),check=el('input');check.type='checkbox';check.id=`skill-${side}-${slot}-${move.ID}`;check.disabled=!usable;check.checked=cfg.moveIds.includes(move.ID);
    const label=el('label',move.Name);label.htmlFor=check.id;label.append(el('small',`${{1:'物理',2:'特殊',4:'属性'}[move.Category]||'未知'} · 威力 ${move.Power} · PP ${move.MaxPP} · 先制 ${move.Priority}`));label.append(el('small',effectsText(move)));if(warnings.length)label.append(el('small',(usable?'实验限制：':'暂不可用：')+warnings.join('；'),'warning'));
    const gemSelect=el('select',undefined,'gem-select');gemSelect.setAttribute('aria-label',`${move.Name} 宝石槽`);const gemNone=el('option','无宝石');gemNone.value='';gemSelect.append(gemNone);
    for(const fam of gemFamilies){const group=document.createElement('optgroup');group.label=fam.name+(fam.pvpOnly?'（仅PVP）':'');for(const g of fam.tiers){const o=el('option',g.name);o.value=g.id;o.title=g.description;group.append(o);}gemSelect.append(group);}
    const currentGem=cfg.equipment.gems[move.ID];if(currentGem!=null)gemSelect.value=String(currentGem);
    gemSelect.disabled=!usable||!check.checked;
    gemSelect.addEventListener('change',()=>{if(gemSelect.value)cfg.equipment.gems[move.ID]=Number(gemSelect.value);else delete cfg.equipment.gems[move.ID];error();});
    check.addEventListener('change',()=>{if(check.checked&&cfg.moveIds.filter(mid=>m.regularMoveIds.includes(mid)).length>=4){check.checked=false;return error(Error('普通技能最多携带四个'));}cfg.moveIds=check.checked?[...cfg.moveIds,move.ID]:cfg.moveIds.filter(mid=>mid!==move.ID);gemSelect.disabled=!usable||!check.checked;if(!check.checked){gemSelect.value='';delete cfg.equipment.gems[move.ID];}count.textContent=`普通技能：已选 ${cfg.moveIds.filter(mid=>m.regularMoveIds.includes(mid)).length} / 4`;error();});row.append(check,label,gemSelect);list.append(row);
  }
  const selectedRegular=cfg.moveIds.filter(mid=>m.regularMoveIds.includes(mid));
  count.textContent=`普通技能：已选 ${selectedRegular.length} / 4`;panel.append(list);if(selectedRegular.length<4)panel.append(el('p','该精灵目前不足四个可结算普通技能，请选择其他精灵。'));
  const fifthLabel=el('label','第五技能（独立槽 · 不可镶嵌宝石）'),fifthSelect=el('select');fifthSelect.setAttribute('aria-label',`${sideLabel} 方第五技能（槽位 ${slot+1}）`);const none=el('option',m.fifthMoveIds.length?'不携带第五技能':'该精灵没有第五技能');none.value='';fifthSelect.append(none);
  for(const mid of m.fifthMoveIds){const move=data.moves.find(s=>s.ID===mid);if(!move)continue;const option=el('option',move.Name+(move.support.ok?'':allowed(move,m.ID)?' · 实验':' · 暂不支持'));option.value=mid;option.disabled=!allowed(move,m.ID);fifthSelect.append(option);}
  const currentFifth=cfg.moveIds.find(mid=>m.fifthMoveIds.includes(mid));
  fifthSelect.value=currentFifth!=null?String(currentFifth):'';
  const fifthInfo=el('p',undefined,'warning');
  fifthSelect.disabled=!m.fifthMoveIds.length;fifthSelect.addEventListener('change',()=>{cfg.moveIds=cfg.moveIds.filter(mid=>!m.fifthMoveIds.includes(mid));const selected=Number(fifthSelect.value);if(selected)cfg.moveIds.push(selected);const move=data.moves.find(x=>x.ID===selected);fifthInfo.textContent=move?[effectsText(move),...limitations(move,m.ID)].join('；'):'';error();});
  const currentFifthMove=data.moves.find(x=>x.ID===currentFifth);fifthInfo.textContent=currentFifthMove?[effectsText(currentFifthMove),...limitations(currentFifthMove,m.ID)].join('；'):'';
  fifthLabel.append(fifthSelect);panel.append(fifthLabel,fifthInfo);
}
function renderBattle(){
  const idNote=initial?.challenger===0||initial?.challenger===1
    ? `我方（A 方）身份：${battle.challenger===0?'挑战方':'被挑战方'}。`
    : `我方（A 方）身份：未知（手动对局按种子为${battle.challenger===0?'挑战方':'被挑战方'}；策略模拟将按挑战方 / 被挑战方各半采样）。`;
  $('battle-mode').textContent=(battle.mode==='experimental'?'实验模式：未实现效果会跳过，胜负仅代表这个简化模型。':'严格模式：仅允许当前引擎已支持的技能。')+' '+idNote;
  $('limitations').replaceChildren();if(battle.limitations.length){const details=el('details'),summary=el('summary',`查看规则限制与校准说明（${battle.limitations.length} 项）`);details.append(summary);for(const entry of battle.limitations)details.append(el('p',`${entry.side?'B':'A'} 方${entry.slot!=null?`槽位 ${entry.slot+1} `:''}「${entry.name}」：${entry.warnings.join('；')}`));$('limitations').append(details);}
  $('fighters').replaceChildren();$('round').textContent=battle.result?`第 ${battle.round} 回合 · 对局结束`:`第 ${battle.round+1} 回合 / ${battle.maxRounds}`;
  battle.fighters.forEach((f,i)=>{
    const panel=el('div',undefined,'card '+(i?'b':'a'));panel.append(el('div',`${i?'B':'A'} 方 · ${battle.challenger===i?'挑战方':'被挑战方'} · 首发`,'side'),el('h2',f.name));
    if(battle.teams?.[i]){
      const roster=el('details',undefined,'team-roster');roster.append(el('summary',`满编队伍（${battle.teams[i].length} 只 · 1v1 首发，其余提供背包/魂印/团队光环联动）`));
      const ol=el('ol');battle.teams[i].forEach((member,slot)=>{ol.append(el('li',`${slot+1}${slot===0?' · 首发':''} ${member.name}${slot===0?'':` · HP ${member.hp}/${member.maxHp}`}`));});roster.append(ol);panel.append(roster);
    }
    if(f.soul)panel.append(el('p',f.soul.mode!=='off'?`魂印${f.soul.mode==='model'?'（实验）':''}：${f.soul.description}`:'魂印：已关闭'));
    if(f.equipment?.suit)panel.append(el('p',`套装：${f.equipment.suit.name}`));
    if(f.equipment?.goggles)panel.append(el('p',`目镜：${f.equipment.goggles.name}`));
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
    for(const slot of f.moves){const move=data.moves.find(m=>m.ID===slot.id),gem=f.equipment?.gems?.[slot.id],warnings=f.experimental?experimentalPlan(move,data).warnings:[],button=el('button',move.Name+(slot.fifth?' · 第五技能':'')+(gem?` · ${gem.name}`:'')+(warnings.length?' · 实验':''),'move-button'+(slot.id===actions[i]?' active':''));button.append(el('small',`PP ${slot.pp} / ${move.MaxPP}`));button.title=[effectsText(move),gem?.description,...warnings].filter(Boolean).join('；');button.disabled=slot.pp===0||!!battle.result;button.addEventListener('click',()=>{actions[i]=slot.id;renderBattle();});panel.append(button);}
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
  $('strategy-legacy-planner').disabled=analysisBusy||autoPlaying;
  if($('strategy-planner'))$('strategy-planner').disabled=analysisBusy||autoPlaying||$('strategy-legacy-planner').checked;
  $('auto-play-reps').disabled=analysisBusy||autoPlaying;$('auto-play-branch-threshold').disabled=analysisBusy||autoPlaying;
  $('strategy-stop').hidden=!analysisBusy&&!autoPlaying;
}
function terminatePool(){if(!strategyPool)return;for(const worker of strategyPool)worker.terminate();strategyPool=null;}
function cancelStrategy(clear=true){
  analysisId++;autoPlaying=false;autoPlayTurnMs=[];terminatePool();analysisBusy=false;
    if(analysisReject){const stopped=Error('策略模拟已停止');stopped.name='AbortError';analysisReject(stopped);analysisReject=null;}
  if(clear){lastStrategy=null;$('strategy-output').replaceChildren();setAutoPlayPanelVisible(false);}
  $('strategy-status').textContent=battle?.result?'对局已结束':'等待分析';updateStrategyControls();
}
const battleChallengerMode=()=>initial?.challenger===0||initial?.challenger===1?initial.challenger:'split';
function identityMeta(){
  const c=battle?.challenger??0;
  const source=initial?.challenger===0||initial?.challenger===1?'fixed':'seed';
  return {challenger:c,mode:battleChallengerMode(),source,label:`A 方为${c===0?'挑战方':'被挑战方'}，B 方为${c===1?'挑战方':'被挑战方'}`};
}
function strategyOptions(){return{samples:Number($('strategy-samples').value),seed:Number($('strategy-seed').value),approximate:$('strategy-approximate').checked,challenger:battleChallengerMode()};}
function plannerOptions(){const mode=$('strategy-legacy-planner').checked?'legacy-rollout':($('strategy-planner')?.value||'mcts');return{planner:mode,searchOptions:{seed:Number($('strategy-seed').value),challenger:battleChallengerMode()}};}
function setAutoPlayPanelVisible(show){$('auto-play-panel').hidden=!show;}
function renderAutoPlayProgress({round,phase,analysisText,etaMs}){
  setAutoPlayPanelVisible(true);$('strategy-output').replaceChildren();
  const panel=$('auto-play-panel');panel.replaceChildren();
  panel.append(el('p',`自动对战进行中 · 第 ${round} 回合 / 10`,'auto-play-heading'));
  const status=el('p',analysisText||'准备分析…');status.id='auto-play-phase';panel.append(status);
  if(etaMs!=null)panel.append(el('p',formatEta(etaMs),'auto-play-eta'));
  const bar=el('div',undefined,'auto-play-bar'),fill=el('div');fill.style.width=Math.min(100,round*10)+'%';bar.append(fill);panel.append(bar);
}
function formatOutcomeWithCiForSide(agg,reps,side){
  const p=perspectiveOutcomes(agg,side);
  return `胜 ${percent(p.win)}（95% 区间 ${percent(p.ciSelf.low)}–${percent(p.ciSelf.high)}）· 平 ${percent(p.draw)} · 负 ${percent(p.loss)} · ${reps} 次重复`;
}
function renderRoundDrilldownForSide(roundEntry,side){
  const stats=roundActionStats(roundEntry.report);
  const key=side?'b':'a';
  const wrap=el('div',undefined,'round-drilldown');
  for(const row of stats[key]){
    const selfWin=side?row.bWin:row.aWin,selfLoss=side?row.aWin:row.bWin;
    wrap.append(el('p',`${actionName(row.action)} · 混合比例 ${percent(row.p)} · 固定我方行动、对手仍按混合：胜 ${percent(selfWin)} / 平 ${percent(row.draw)} / 负 ${percent(selfLoss)}`));
  }
  return wrap;
}
function renderPetSimulationPanel({side,plan,display,repetitions,branchThreshold,startState}){
  const panel=el('div',undefined,'pet-panel card '+(side?'b':'a'));
  const self=startState.fighters[side],opp=startState.fighters[1-side];
  const sig=display?.main;
  panel.append(el('h2',`${self.name}（${side?'B':'A'} 方）视角`));
  panel.append(el('p',`下方为主线：每回合选用本方混合策略中概率最高的行动；对手按同期分析的主线行动。胜负为重复 ${repetitions} 局、共用随机种子后的平均（已扣除暴击/伤害等波动）。`));
  if(sig){
    panel.append(el('p',`主线整局：${formatOutcomeWithCiForSide(sig.aggregate,repetitions,side)}`,'auto-play-heading'));
    const pOut=perspectiveOutcomes(sig.aggregate,side);
    if(sig.aggregate.challengerMode==='split'&&pOut.byIdentity){
      for(const entry of pOut.byIdentity){
        if(!entry)continue;
        const roleName=entry.role==='challenger'?'作为挑战方':'作为被挑战方';
        panel.append(el('p',entry.count>0&&entry.outcomes
          ? `${roleName}（${entry.count} 局）：胜 ${percent(entry.outcomes.win)}（95% 区间 ${percent(entry.ciSelf.low)}–${percent(entry.ciSelf.high)}）· 平 ${percent(entry.outcomes.draw)} · 负 ${percent(entry.outcomes.loss)}`
          : `${roleName}（0 局）：本次未采样`));
      }
      if(repetitions%2===1&&sig.aggregate.oddChallenger!=null){
        const oddRole=sig.aggregate.oddChallenger===side?'挑战方':'被挑战方';
        panel.append(el('p',`提示：重复局数为奇数（${repetitions} 局），前 ${repetitions-1} 局两种身份各半，最后 1 局随机分配为「${oddRole}」。`,'warning'));
      }
    }else if(sig.aggregate.challengerMode===0||sig.aggregate.challengerMode===1){
      panel.append(el('p',`身份设定：本方为${sig.aggregate.challengerMode===side?'挑战方':'被挑战方'}（全部 ${repetitions} 局）。`));
    }
  }
  const timeline=el('ol',undefined,'auto-play-log');
  for(const entry of plan.rounds){
    const myAction=entry.main[side],oppAction=entry.main[1-side];
    const li=el('li');
    li.append(el('strong',`第 ${entry.round} 回合`));
    li.append(el('span',` · 我方 ${actionName(myAction)} · 对手 ${actionName(oppAction)}`));
    li.append(el('span',` · ${entry.order.label}`));
    const myBranches=entry.branches[side];
    if(myBranches.length>=2)li.append(el('span',` · 本方有 ${myBranches.length} 个显著备选`,'warning'));
    const drill=el('details');
    drill.append(el('summary',`第 ${entry.round} 回合 · 我方各行动比例与期望胜负`));
    drill.append(renderRoundDrilldownForSide(entry,side));
    li.append(drill);
    timeline.append(li);
  }
  panel.append(timeline);
  const branchBlock=el('details',undefined,'branch-panel');
  branchBlock.append(el('summary',`本方分支（默认折叠 · 最多 3 条，按 ${opp.name} 对局下我方胜率排序）`));
  branchBlock.open=false;
  for(const branch of display?.topBranches??[]){
    const bOut=perspectiveOutcomes(branch.aggregate,side);
    let extra='';
    if(branch.aggregate?.challengerMode==='split'&&bOut.byIdentity?.every(e=>e?.count>0&&e.outcomes)){
      extra=`（挑战方胜 ${percent(bOut.byIdentity[0].outcomes.win)} / 被挑战方胜 ${percent(bOut.byIdentity[1].outcomes.win)}）`;
    }
    branchBlock.append(el('p',`${branch.label}：${formatOutcomeWithCiForSide(branch.aggregate,repetitions,side)}${extra}`));
  }
  if(display?.restSummary){
    const rs=display.restSummary;
    branchBlock.append(el('p',`另有 ${rs.count} 条本方分支已合并摘要：概率质量约 ${percent(rs.mass)}，平均我方胜率约 ${percent(rs.avgWin)}`));
  }
  if(!(display?.topBranches?.length))branchBlock.append(el('p','无达到阈值的本方分支，或与主线在置信区间内无显著差异。'));
  panel.append(branchBlock);
  return panel;
}
function renderSimulationResult({plan,evaluated,displayBySide,repetitions,branchThreshold,startState}){
  setAutoPlayPanelVisible(false);
  const output=$('strategy-output');output.replaceChildren();
  const head=el('div',undefined,'strategy-summary');
  head.append(el('strong','策略结构 + 随机性平均结果'));
  head.append(el('p',`分精灵查看各自推荐主线与胜率；随机性通过对固定行动脚本重复 ${repetitions} 局（默认 10，可配置）取平均。不会改写左侧当前对局。`));
  output.append(head);
  const tabs=el('div',undefined,'pet-tabs'),panels=el('div',undefined,'pet-panels');
  const petPanels=[];
  for(let side=0;side<2;side++){
    const f=startState.fighters[side];
    const tab=el('button',`${f.name}（${side?'B':'A'}）`,'pet-tab'+(side?' b':''));
    const display=displayBySide?.[side]??summarizeBranchDisplayForSide(evaluated??[],side);
    const content=renderPetSimulationPanel({side,plan,display,repetitions,branchThreshold,startState});
    content.hidden=side!==0;
    petPanels.push(content);
    tab.addEventListener('click',()=>{
      tabs.querySelectorAll('.pet-tab').forEach((t,i)=>t.classList.toggle('active',i===side));
      petPanels.forEach((p,i)=>{p.hidden=i!==side;});
    });
    if(side===0)tab.classList.add('active');
    tabs.append(tab);panels.append(content);
  }
  output.append(tabs,panels);
  const buttons=el('div',undefined,'strategy-actions');
  const showReport=el('button','查看最后一回合矩阵分析');
  showReport.addEventListener('click',()=>{if(plan.rounds.length)renderStrategy(plan.rounds.at(-1).report);});
  const save=el('button','导出模拟报告','quiet');
  save.addEventListener('click',()=>downloadJson({...lastSimulation,identity:identityMeta(),startState},'seer-battle-simulation.json'));
  buttons.append(showReport,save);output.append(buttons);
}
function downloadJson(report,name){const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));const a=el('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function renderStrategy(result){
  const output=$('strategy-output');output.replaceChildren();
  const summary=el('div',undefined,'strategy-summary');
  summary.append(el('strong',`预估结果（首发 ${battle?.fighters?.[0]?.name??'A'} vs ${battle?.fighters?.[1]?.name??'B'}）：A 胜 ${percent(result.outcomes.win)} · 战平 ${percent(result.outcomes.draw)} · B 胜 ${percent(result.outcomes.loss)}`));
  if(result.challengerMode==='split'&&result.byIdentity){
    for(const entry of result.byIdentity){
      const label=entry.challenger===0?'A 为挑战方':'A 为被挑战方';
      summary.append(el('p',entry.count>0&&entry.outcomes
        ? `${label}（每组 ${entry.count} 次）：A 胜 ${percent(entry.outcomes.win)} · 战平 ${percent(entry.outcomes.draw)} · B 胜 ${percent(entry.outcomes.loss)}`
        : `${label}（0 次）：本次未采样`));
    }
    if(result.samples%2===1&&result.oddChallenger!=null){
      summary.append(el('p',`提示：采样次数为奇数（${result.samples} 次），前 ${result.samples-1} 次两种身份各半，最后 1 次随机分配为「A 为${result.oddChallenger===0?'挑战方':'被挑战方'}」。`,'warning'));
    }
  }else if(result.challengerMode===0||result.challengerMode===1){
    summary.append(el('p',`身份设定：A 为${result.challengerMode===0?'挑战方':'被挑战方'}（全部 ${result.samples} 次均以此身份采样）。`));
  }
  if(result.approximate)summary.append(el('p','快速近似：后续回合按期望伤害估计，没有逐步模拟。下面的比例和胜率与标准分析不同。','warning'));
  if(result.fallbackReason)summary.append(el('p',result.fallbackReason,'warning'));
  summary.append(el('p',`完成 ${result.simulations.toLocaleString()} 次对局模拟，每组 ${result.samples} 次。双方均采用下面的混合策略。`));
  summary.append(el('p',result.notice,'warning'));output.append(summary);
  const topPolicyAction=(side)=>{
    let best=0;result.policies[side].forEach((p,i)=>{if(p>result.policies[side][best])best=i;});
    return {action:result.actions[side][best],p:result.policies[side][best]};
  };
  const bestResponseAction=(side)=>{
    const oppPolicy=result.policies[1-side];
    let best=0,bestScore=-Infinity;
    result.actions[side].forEach((_,i)=>{
      let score=0;
      for(let j=0;j<oppPolicy.length;j++){
        const value=side===0?result.matrix[i][j]:1-result.matrix[i][j];
        score+=value*oppPolicy[j];
      }
      if(score>bestScore){bestScore=score;best=i;}
    });
    return {action:result.actions[side][best],score:bestScore};
  };
  const solver=el('div',undefined,'duel-solver');
  solver.append(el('h2','两只首发精灵 · 胜率与双方最优出招'));
  solver.append(el('p','求解器：SM-MCTS（同步蒙特卡洛树搜索）· 每方按均衡混合策略出招；后排 5 只仅参与背包/魂印/团队光环联动，不切换上场。'));
  const solverCards=el('div',undefined,'columns');
  for(let side=0;side<2;side++){
    const name=battle?.fighters?.[side]?.name??(side?'B':'A');
    const top=topPolicyAction(side),response=bestResponseAction(side);
    const card=el('div',undefined,'card '+(side?'b':'a'));
    card.append(el('h2',`${side?'B':'A'} 方 · ${name}`));
    card.append(el('p',`预估胜率 ${percent(side===0?result.value:1-result.value)}（含平局折半；A 方得分 ${percent(result.value)}）`,'auto-play-heading'));
    card.append(el('p',`均衡最优出招：${actionName(top.action)}（混合比例 ${percent(top.p)}）`));
    card.append(el('p',`针对对手均衡混合策略的最佳应对：${actionName(response.action)}（预估胜率 ${percent(response.score)}）`));
    solverCards.append(card);
  }
  solver.append(solverCards);output.append(solver);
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
  apply.disabled=autoPlaying;apply.addEventListener('click',()=>{actions=chooseFromStrategy(result);renderBattle();error();});
  save.addEventListener('click',()=>downloadJson({...result,identity:identityMeta(),state:battle},'seer-strategy-report.json'));buttons.append(apply,save);output.append(buttons);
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
function runAnalysis({render=true,statusPrefix='',battleState=null}={}){
  const subject=battleState??battle;
  if(!subject||subject.result)return Promise.reject(Error('对局已经结束'));
  const {samples,seed,approximate,challenger}=strategyOptions();
  if(!Number.isInteger(seed)||seed<0||seed>0xffffffff)return Promise.reject(Error('分析种子需为 0–4294967295 的整数'));
  const {planner}=plannerOptions();
  const analysisSeed=(seed+subject.round)>>>0;
  const statusBase=statusPrefix||'';
  const setStatus=text=>{$('strategy-status').textContent=statusBase+text;};
  if(planner==='mcts'||planner==='global-search'){
    analysisBusy=true;updateStrategyControls();
    setStatus(`正在使用 ${planner==='mcts'?'同步 MCTS (SM-MCTS)':'多回合矩阵搜索'} 分析当前局面…`);
    return new Promise((resolve,reject)=>{
      setTimeout(()=>{
        try{
          const catalog=compactData(subject,data);
          const simCount=samples<=8?200:samples<=32?400:800;
          const result=planner==='mcts'
            ? mctsTurnReport(subject,catalog,{simulations:simCount,seed:analysisSeed,challenger})
            : searchTurnReport(subject,catalog,{seed:analysisSeed,challenger});
          analysisBusy=false;updateStrategyControls();
          lastStrategy=result;
          if(render&&!autoPlaying){setStatus(`第 ${result.round+1} 回合分析完成（${planner==='mcts'?'SM-MCTS':'多回合矩阵搜索'}）`);renderStrategy(result);}
          else if(!autoPlaying)setStatus(`第 ${result.round+1} 回合分析完成`);
          resolve(result);
        }catch(err){
          analysisBusy=false;updateStrategyControls();setStatus('分析失败');reject(err);
        }
      },0);
    });
  }
  const sides=[legalActions(subject,0),legalActions(subject,1)];
  const options={samples,seed:analysisSeed,iterations:4000,approximate,challenger};
  const chunks=partitionCells(sides[0].length,sides[1].length,workerCount()),total=sides[0].length*sides[1].length*samples;
  analysisBusy=true;updateStrategyControls();setStatus(`正在用 ${chunks.length} 个线程比较双方行动…`);
  const id=++analysisId,pool=ensurePool(chunks.length),catalog=compactData(subject,data);
  const turnStarted=performance.now();
  return new Promise((resolve,reject)=>{
    analysisReject=reject;
    let settled=false,remaining=chunks.length;const partials=new Array(chunks.length),progress=chunks.map(()=>0);
    const finish=(err,result)=>{if(settled||id!==analysisId)return;settled=true;if(err)terminatePool();analysisBusy=false;analysisReject=null;updateStrategyControls();
      if(err){setStatus('分析失败');reject(Error(err));return;}
      lastStrategy=result;
      if(autoPlaying)autoPlayTurnMs.push(performance.now()-turnStarted);
      if(render&&!autoPlaying){setStatus(`第 ${result.round+1} 回合分析完成`);renderStrategy(result);}
      else if(!autoPlaying)setStatus(`第 ${result.round+1} 回合分析完成`);
      resolve(result);};
    pool.forEach((worker,index)=>{
      worker.onmessage=({data:message})=>{
        if(message.id!==id||id!==analysisId||settled)return;
        if(message.progress){progress[index]=message.progress.completed;const completed=progress.reduce((sum,n)=>sum+n,0);
          const analysisText=`分析中 · ${chunks.length} 线程 · 模拟 ${completed.toLocaleString()} / ${total.toLocaleString()} 次`;
          setStatus(analysisText);
          if(autoPlaying){const eta=estimateRemainingMs({completedTurnMs:autoPlayTurnMs,roundsDone:subject.round,maxRounds:10});renderAutoPlayProgress({round:subject.round+1,phase:'analyzing',analysisText,etaMs:eta});}
          return;}
        if(message.error)return finish(message.error);
        partials[index]=message.partial;remaining--;
        if(remaining>0)return;
        try{finish(null,assembleStrategy(subject,sides,mergeCells(sides,partials),options));}
        catch(error){finish(error.message);}
      };
      worker.onerror=event=>finish(event.message||'策略分析失败');
      worker.postMessage({id,state:subject,data:catalog,options,pairs:chunks[index]});
    });
  });
}
function advance(submitted,{duringAutoPlay=false}={}){battle=stepBattle(battle,submitted,data);history.push(structuredClone(submitted));actions=actions.map(a=>a?.item?null:a);lastStrategy=null;
  if(!duringAutoPlay){$('strategy-output').replaceChildren();$('strategy-status').textContent=battle.result?'对局已结束':'局面已变化，请重新分析';}
  error();renderBattle();}
$('analyze').addEventListener('click',async()=>{try{error();await runAnalysis();}catch(e){if(e.name!=='AbortError')error(e);}});
$('strategy-stop').addEventListener('click',()=>{const wasAuto=autoPlaying;cancelStrategy(false);if(!wasAuto)$('strategy-status').textContent='已停止；保留已完成回合';renderBattle();});
$('auto-play').addEventListener('click',async()=>{
  autoPlaying=true;autoPlayTurnMs=[];lastSimulation=null;updateStrategyControls();renderBattle();setAutoPlayPanelVisible(true);
  $('strategy-output').replaceChildren();$('strategy-status').textContent='正在规划行动主线…';
  const startState=cloneBattleState(battle);
  const repetitions=Number($('auto-play-reps').value);
  const branchThreshold=Number($('auto-play-branch-threshold').value)/100;
  const monteCarloSeed=((Number($('strategy-seed').value)+Number($('seed').value))>>>0);
  try{
    error();
    const opts=strategyOptions();
    const {planner,searchOptions}=plannerOptions();
    const result=await runBattleSimulation({
      startState,
      data,
      shouldContinue:()=>autoPlaying,
      repetitions,
      monteCarloSeed,
      branchThreshold,
      planner,
      searchOptions,
      challenger:opts.challenger,
      analyze:async virtual=>{
        const prefix=`第 ${virtual.round+1} 回合 · `;
        const reusable=canReuseStrategyReport(lastStrategy,virtual,opts);
        return reusable?lastStrategy:await runAnalysis({render:false,statusPrefix:prefix,battleState:virtual});
      },
      onProgress:p=>{
        if(p.stage==='plan'&&p.phase==='plan-analyzing'){
          const eta=estimateRemainingMs({completedTurnMs:autoPlayTurnMs,roundsDone:p.round-1,maxRounds:10});
          renderAutoPlayProgress({round:p.round,analysisText:'规划主线：分析本回合收益矩阵…',etaMs:eta});
          $('strategy-status').textContent=`规划 · 第 ${p.round} 回合`;
        }
        if(p.stage==='monte-carlo'&&p.phase==='line'){
          $('strategy-status').textContent=`随机性平均 · 线路 ${p.index}/${p.total} · 每条 ${repetitions} 局`;
          renderAutoPlayProgress({round:planProgressRound(p),analysisText:`对行动脚本做 Monte Carlo（${p.index}/${p.total}）…`});
        }
      },
    });
    if(!autoPlaying&&!result.plan.line.length)return;
    lastSimulation={...result,repetitions,branchThreshold,monteCarloSeed,startState};
    $('strategy-status').textContent=autoPlaying?'模拟完成':'已停止';
    if(result.displayBySide)renderSimulationResult({...result,repetitions,branchThreshold,startState});
  }
  catch(e){if(e.name!=='AbortError')error(e);else setAutoPlayPanelVisible(false);}
  finally{autoPlaying=false;updateStrategyControls();renderBattle();}
});
function planProgressRound(p){return p.round??10;}
function example(){error();$('configs').replaceChildren();for(let side=0;side<2;side++){const p=el('div',undefined,'card '+(side?'b':'a'));p.id='team'+side;$('configs').append(p);config[side]=DEFAULT_TEAM_IDS[side].map((id,slot)=>createFighterConfig(side,slot,id));editingSlot[side]=0;renderTeamSide(side);}}
$('example').addEventListener('click',example);
$('experimental').addEventListener('change',example);
$('start').addEventListener('click',()=>{try{initial={mode:mode(),seed:Number($('seed').value),teams:structuredClone(config),active:[0,0],duelOnly:true};const id=$('challenger').value;if(id==='0'||id==='1')initial.challenger=Number(id);battle=createBattle(initial,data);cancelStrategy();history=[];actions=[null,null];$('setup').hidden=true;$('arena').hidden=false;error();renderBattle();}catch(e){error(e);}});
$('step').addEventListener('click',()=>{try{cancelStrategy();advance(structuredClone(actions));}catch(e){error(e);}});
$('reset').addEventListener('click',()=>{cancelStrategy();$('setup').hidden=false;$('arena').hidden=true;error();});
$('export').addEventListener('click',()=>downloadJson(makeBattleRecord(initial,history,battle,data),'seer-battle-record.json'));
try{data=await fetch('/api/catalog').then(r=>{if(!r.ok)throw Error('配置加载失败');return r.json();});example();}catch(e){error(e);$('start').disabled=true;}

