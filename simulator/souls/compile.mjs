// Closed, whole-description grammar. Every clause must match; no NLP candidate
// or unmatched remainder is executable. All numbers remain literal parameters.
import {validateTraits} from '../traits/index.mjs';
import {parsePermanentStat, PERMANENT_STAT_OP} from './grammar-stat-bonus.mjs';
import {timedClause} from './grammar-timed.mjs';
import {damageAtom, damagePrefix, triggerClause, stripSoulNamePrefix} from './grammar-damage.mjs';
import {windowClause} from './grammar-windows.mjs';
import {engineAtom} from './grammar-engine.mjs';
import {statusAtom} from './grammar-status.mjs'; // batch 29r2 group D: status and ability-event forms
import {immunityAtom} from './grammar-immunity.mjs'; // batch 29 round 2 group B: immunity forms
import {newFamilyAtom} from './grammar-new.mjs'; // batch 29 step 3 families
import {miscAtom, joinedClause} from './grammar-misc.mjs'; // batch 29 step 5 misc forms and comma-joined clauses
import {stripVersionLabels, teamClause} from './grammar-team.mjs';
import {damageR2Atom, scopeBossParts} from './grammar-damage-r2.mjs'; // batch 29 r2 damage forms and boss scope
import {statefulAtom} from './grammar-stateful.mjs'; // batch 29 round 2: counters and next-turn windows
import {finalAtom, FULL_HP_TURN_ASSUMPTION} from './grammar-final.mjs'; // batch 29 round 2 closing forms (soul-rules-8)
import {r3Atom} from './grammar-r3.mjs'; // issue #37 souls (soul-rules-10)
import {compileGlorySoul, classicSoulAtom} from './grammar-glory.mjs'; // issue #38 souls
import {compileMetaBatch1Soul} from './grammar-meta-batch1.mjs'; // meta top 20 batch 1 souls
import {compileMetaBatch2Soul} from './grammar-meta-batch2.mjs'; // meta top 20 batch 2 souls
import {compileMetaBatch3Soul} from './grammar-meta-batch3.mjs'; // meta BP batch 3 souls
import {compileMetaBatch4Soul} from './grammar-meta-batch4.mjs'; // meta Top 30 batch 4 souls
import {compileMetaBatch5Soul} from './grammar-meta-batch5.mjs'; // 圣光灵神SP (13311) soul
import {compileMetaBatch7Soul} from './grammar-meta-batch7.mjs'; // meta batch 7 souls
import {compileMetaBatch8Soul} from './grammar-meta-batch8.mjs'; // meta batch 8 souls (4947, 4661)
import {compileMetaBatch9Soul} from './grammar-meta-batch9.mjs'; // meta batch 9 sparring souls (4599, 3414, 3613, 4421, 4354, 4554)
import {compileMetaBatch10Soul} from './grammar-meta-batch10.mjs'; // meta batch 10 souls (5000, 3577, 3986, 3739, 4808, 4125, 4004)
import {compileMetaBatch11Soul} from './grammar-meta-batch11.mjs'; // meta batch 11 sparring souls (4444, 4258, 4644, 4921, 4468, 4717, 4163)
import {compileMetaBatch12Soul} from './grammar-meta-batch12.mjs'; // meta batch 12 sparring souls (4749, 3291, 4732, 4942, 4586, 3407, 4622, 4761)
import {compileMetaBatch13Soul} from './grammar-meta-batch13.mjs'; // meta batch 13 sparring souls (4358, 3886, 3507)
import {compileMetaBatch14Soul} from './grammar-meta-batch14.mjs'; // meta batch 14 sparring souls (4510, 4840, 4853, 4355, 4648)

const statusNames = ['中毒','冻伤','烧伤','流血','麻痹','疲惫','害怕','睡眠','石化','混乱','衰弱','寄生','感染','束缚','失神','冰封','瘫痪','失明','易燃','焚烬','诅咒','烈焰诅咒','致命诅咒','虚弱诅咒','沉默'];
export const DAMAGE_HEAL_ASSUMPTION = '源说明未区分伤害类型；本模型只按攻击直接造成的实际 HP 损失回血，在技能附加效果前结算，不含护盾吸收、溢出伤害、粉伤、真伤及异常跳伤。';
export const EXECUTE_ASSUMPTION = '秒杀按技能效果 691 结算：攻击技能结算后按概率造成等同对手当前体力的真实伤害。';
export const ORDER_ASSUMPTION = '先后出手按本回合实际出手三态（movedFirst：先出手 / 后出手 / 未实际出手）判断，属性技能也可触发，吃药、等待与被控不触发；非伤害类条款（异常、回血、能力变化、清效果、禁疗、免控等）在命中前（beforeSkill，未命中或被对手魂印无效也触发）结算，固伤/百分比伤害类条款在命中后（afterSkill）结算。';
export const FIRST_PRIORITY_ASSUMPTION = '“先手 / 后手”按本回合先手权判定（时点一览 §4，hasFirstPriority）在 turnOrder 节点结算，获得先手权即为先手方，被控但未放弃出手时仍按先手权判定。';
const statNames = {攻击:'atk',防御:'def',特攻:'spAtk',特防:'spDef',速度:'spd',命中:'accuracy',双防:'bothDefenses',全属性:'all'};
const timings = new Map([
  ['登场时','onEntry'],['出场时','onEntry'],['出战时','onEntry'],
  ['回合开始时','turnStart'],['每回合开始时','turnStart'],['每个回合开始时','turnStart'],
  ['回合结束时','turnEnd'],['每回合结束时','turnEnd'],['每个回合结束时','turnEnd'],
  ['战斗阶段结束时','turnEnd'],['每个战斗阶段结束时','turnEnd'],['战阶结束时','turnEnd'],
]);
// Display-only effects (UI information, no battle settlement). A soul made only of these compiles to no rules and is
// complete with family 'no-battle-effect'. Closed list: add a wording only after confirming it never affects a battle.
const DISPLAY_ONLY = [/^永久看穿敌方精灵血量$/];
// Batch 29 r2 (decision 2026-11-03): clauses that only act on the NEXT fighter sent out. A single battle ends at the
// first KO, so these never settle; they are complete with family 'no-single-battle-effect' (wording in app.mjs).
const SINGLE_BATTLE_ONLY_TEAM = [
  /^若击败中毒的对手[，,]则下一个出场的对手也进入中毒状态$/,
  /^死亡时下一只出战精灵继承自己的能力提升状态$/,
  /^战斗后下场时令下一只登场精灵免疫首回合异常状态[，,]受到的第一次伤害不超过250（包括正常切换和死亡切换）$/,
];
const BATTLE_ONCE_HEADER = '限定效果（每场战斗限1次）：';
const headers = new Map([
  ['常驻效果：',null],['触发效果：',null],['回合开始效果：','turnStart'],['回合结束效果：','turnEnd'],
  ['战阶结束效果：','turnEnd'],['登场效果：','onEntry'],['登场时：','onEntry'],
]);

export function normalizeSoulText(text) {
  return String(text??'').replace(/<[^>]*>/g,'')
    .replace(/\[\/?(?:color|b|sprite)[^\]]*\]/g,'')
    .replace(/[{}]/g,'').replace(/\r/g,'').replace(/[\t \u3000]/g,'')
    .replace(/％/g,'%').replace(/＋/g,'+').replace(/[−－]/g,'-')
    .replace(/BOSS/gi,'boss').replace(/\(/g,'（').replace(/\)/g,'）').trim();
}

function conditional(node, predicates) {
  if(!predicates.length)return node;
  const {hook,...body}=node;
  return {...(hook?{hook}:{}),if:predicates,then:[body]};
}

function stageActions(text, hook) {
  if(!hook||!text)return null;
  const targetMatch=text.match(/^(?:(?:令|使)?(自身|对手))?(.+)$/);
  const target=targetMatch[1]==='对手'?'foe':'self';
  const body=targetMatch[2];
  let parts=body.split(/[，、,]/),last=parts.at(-1).match(/([+-]\d+)$/);
  if(!last)return null;
  // A shared sign applies to a plain attribute list, not to arbitrary prose.
  const shared=parts.slice(0,-1).every(p=>Object.hasOwn(statNames,p));
  if(shared)parts=parts.map(p=>Object.hasOwn(statNames,p)?p+last[1]:p);
  const rules=[];
  for(const part of parts){
    const m=part.match(/^(攻击|防御|特攻|特防|速度|命中|双防|全属性)([+-]\d+)$/);
    if(!m)return null;
    rules.push({hook,op:'stage',target,stat:statNames[m[1]],delta:Number(m[2])});
  }
  return rules;
}

function atom(text, inheritedHook) {
  let hook=inheritedHook;
  for(const [word,value] of [...timings].sort((a,b)=>b[0].length-a[0].length))if(text.startsWith(word)){
    hook=value;text=text.slice(word.length).replace(/^[，,:：]/,'');break;
  }
  const engine=engineAtom(text,hook);if(engine)return engine; // batch 5 engine mechanisms (grammar-engine.mjs)
  const status=statusAtom(text,hook);if(status)return status; // batch 29r2 group D (grammar-status.mjs)
  const r2Damage=damageR2Atom(text,hook);if(r2Damage)return r2Damage; // batch 29 r2 damage forms (grammar-damage-r2.mjs)
  const immunity=immunityAtom(text,hook);if(immunity)return immunity; // batch 29 r2 group B immunity (grammar-immunity.mjs)
  const stateful=statefulAtom(text,hook);if(stateful)return stateful; // batch 29 round 2 (grammar-stateful.mjs)
  const final=finalAtom(text,hook);if(final)return final; // batch 29 round 2 closing forms (grammar-final.mjs)
  const r3=r3Atom(text,hook);if(r3)return r3; // issue #37 forms (grammar-r3.mjs)
  const classic=classicSoulAtom(text,hook);if(classic)return classic; // issue #38 forms (grammar-glory.mjs)
  const fresh=newFamilyAtom(text,hook);if(fresh)return fresh; // batch 29 step 3 families (grammar-new.mjs)
  let m;
  if((m=text.match(/^(?:自身)?(?:受到的所有|受到的|受到)攻击伤害减少(\d+)%$/)))
    return {family:'attack-reduction',rules:[{hook:'modifyIncoming',op:'mulIncoming',pct:-Number(m[1])}]};
  if((m=text.match(/^减少(\d+)%来自(雄性|雌性)精灵的攻击伤害$/)))
    return {family:'gender-attack-reduction',rules:[conditional({hook:'modifyIncoming',op:'mulIncoming',pct:-Number(m[1])},[{op:'gender',value:m[2]==='雄性'?'male':'female'}])]};
  if((m=text.match(/^(?:自身)?(?:造成的)?攻击伤害(?:提升|提高|增加)(\d+)%$/)))
    return {family:'attack-increase',rules:[{hook:'modifyOutgoing',op:'mulOutgoing',pct:Number(m[1])}]};
  // 100% immunity is deterministic. Lower percentages require a separate
  // attempt-time random-immunity mechanic and must not become unconditional.
  text=text.replace(/^100%(?:概率)?(?=免疫)/,'');
  if(/^(?:天生)?免疫(?:受到的|所有)?异常状态和(?:所有)?能力下降状态$/.test(text))
    return {family:'combined-immunity',rules:[{op:'immuneStatus'},{op:'immuneStatus',kind:'statDown'}]};
  if(/^(?:天生)?免疫(?:所有|受到的)?能力下降(?:状态)?$/.test(text))
    return {family:'stage-immunity',rules:[{op:'immuneStatus',kind:'statDown'}]};
  if(/^(?:天生)?免疫(?:所有|受到的)?异常状态$/.test(text))
    return {family:'status-immunity',rules:[{op:'immuneStatus'}]};
  if((m=text.match(/^(?:天生)?免疫(中毒|冻伤|烧伤|流血|麻痹|疲惫|害怕|睡眠|石化|混乱)(?:状态)?$/)))
    return {family:'status-immunity',rules:[{op:'immuneStatus',status:statusNames.indexOf(m[1])+1}]};
  if((m=text.match(/^(?:每次攻击|使用攻击技能)(\d+)%(?:的概率)?(?:令|使)对手(中毒|冻伤|烧伤|流血|麻痹|疲惫|害怕|睡眠|石化|混乱)$/)))
    return {family:'attack-status',rules:[{hook:'afterAttack',op:'inflict',target:'foe',status:m[2],chance:Number(m[1])}]};
  if((m=text.match(/^攻击时有(\d+)%的概率秒杀对手$/)))
    return {family:'attack-execute',assumptions:[EXECUTE_ASSUMPTION],rules:[{hook:'afterAttack',op:'dealDamage',target:'foe',channel:'trueDamage',fractionOfCurrent:1,chance:Number(m[1])}]};
  if((m=text.match(/^攻击时有(\d+)%的概率(?:(?:令|使|另)对手(中毒|冻伤|烧伤|流血|麻痹|疲惫|害怕|睡眠|石化|混乱)|(中毒|冻伤|烧伤|流血|麻痹|疲惫|害怕|睡眠|石化|混乱)对手)$/)))
    return {family:'attack-status',rules:[{hook:'afterAttack',op:'inflict',target:'foe',status:m[2]??m[3],chance:Number(m[1])}]};
  if((m=text.match(/^(\d+)%(?:概率)?打出致命一击$/)))
    return {family:'critical-chance',rules:[{op:'mustCrit',chancePercent:Number(m[1])}]};
  if((m=text.match(/^(攻击造成的伤害|造成伤害)的(\d+)%恢复自身体力$/)))
    return {family:'attack-damage-heal',rules:[{hook:'afterAttackDamage',op:'heal',ofDamage:Number(m[2])}],
      assumptions:m[1]==='造成伤害'?[DAMAGE_HEAL_ASSUMPTION]:[]};
  const damage=damageAtom(text,hook);
  if(damage)return damage;
  const misc=miscAtom(text,hook); // batch 29 step 5 whole-clause forms (grammar-misc.mjs)
  if(misc)return misc;
  if(!hook)return parsePermanentStat(text);
  let actions=stageActions(text,hook);
  if(actions)return {family:'timed-stage',rules:actions};
  if((m=text.match(/^恢复(?:自身)?(?:最大体力的?1\/(\d+)|(\d+)点体力|最大体力的?(\d+)%)$/))){
    const spec=m[1]?{fraction:Number(m[1])}:m[2]?{flat:Number(m[2])}:{percentMax:Number(m[3])};
    return {family:'timed-heal',rules:[{hook,op:'heal',...spec}]};
  }
  if(text==='恢复自身全部体力')return {family:'timed-heal',rules:[{hook,op:'heal',full:true}]};
  if((m=text.match(/^吸取对手(?:(\d+)点体力|最大体力的?1\/(\d+))$/)))
    return {family:'timed-drain',rules:[{hook,op:'drain',...(m[1]?{flat:Number(m[1])}:{fraction:Number(m[2])})}]};
  if((m=text.match(/^(?:令|使)?对手(\d+)%(?:概率)?(中毒|冻伤|烧伤|流血|麻痹|疲惫|害怕|睡眠|石化|混乱)$/)))
    return {family:'timed-status',rules:[{hook,op:'inflict',target:'foe',status:m[2],chance:Number(m[1])}]};
  if((m=text.match(/^(\d+)%(?:概率)?(?:令|使)对手(中毒|冻伤|烧伤|流血|麻痹|疲惫|害怕|睡眠|石化|混乱)$/)))
    return {family:'timed-status',rules:[{hook,op:'inflict',target:'foe',status:m[2],chance:Number(m[1])}]};
  if((m=text.match(/^(?:获得|为自身附加)(\d+)点(护盾|护罩)$/)))
    return {family:'timed-shield',rules:[{hook,op:'shield',points:Number(m[1]),kind:m[2]==='护罩'?'barrier':'shield'}]};
  if((m=text.match(/^(消除|解除)(对手|自身)(回合类效果|能力提升状态|能力下降状态|异常状态|护盾|护罩)$/))){
    const what={'回合类效果':'turnEffect','能力提升状态':'statUp','能力下降状态':'statDown','异常状态':'status','护盾':'shield','护罩':'barrier'}[m[3]];
    return {family:'timed-clear',rules:[{hook,op:'clearEffect',target:m[2]==='对手'?'foe':'self',what}]};
  }
  if((m=text.match(/^附加(\d+)点固定伤害$/)))return {family:'timed-fixed-damage',rules:[{hook,op:'dealDamage',fixed:Number(m[1]),channel:'fixed',target:'foe'}]};
  if((m=text.match(/^附加对手最大体力的?(?:(\d+)%|1\/(\d+))的?百分比伤害$/)))
    return {family:'timed-percent-damage',rules:[{hook,op:'dealDamage',percentMax:m[1]?Number(m[1]):100/Number(m[2]),channel:'percent',target:'foe'}]};
  return null;
}

function clause(text, inheritedHook) {
  const predicates=[];
  const boss=text.match(/（(?:对)?boss(无效|有效)）$/);
  if(boss){text=text.slice(0,-boss[0].length);if(boss[1]==='无效')predicates.push({op:'affectedBoss',value:0});}
  const windowed=windowClause(text,{damageHealAssumption:DAMAGE_HEAL_ASSUMPTION});
  if(windowed)return {...windowed,rules:windowed.rules.map(node=>conditional(node,predicates))};
  let hook=inheritedHook;
  for(const [word,value] of [...timings].sort((a,b)=>b[0].length-a[0].length))if(text.startsWith(word)){
    hook=value;text=text.slice(word.length).replace(/^[，,:：]/,'');break;
  }
  let m, ordered=false;
  if((m=text.match(/^(先|后)出手时(.+)$/))){
    if(hook)return null;
    ordered=true;hook='afterSkill';predicates.push({op:'movedFirst',value:m[1]==='先'});text=m[2];
    // Only explicit effects with this timing are allowed, not permanent modifiers.
  }
  // 69: 满体力时对手防御-N is a turn-start effect (decision: 每回合开始时 check), recorded as a model assumption.
  const wrapAssumptions=[];
  if(!hook&&(m=text.match(/^满体力时(对手(?:攻击|防御|特攻|特防|速度|命中|双防|全属性)[+-]\d+)$/))){hook='turnStart';predicates.push({op:'hpBelow',percent:100,compare:'eq'});text=m[1];wrapAssumptions.push(FULL_HP_TURN_ASSUMPTION);}
  if((m=text.match(/^(?:自身)?满体力时(.+)$/))){predicates.push({op:'hpBelow',percent:100,compare:'eq'});text=m[1];}
  else if((m=text.match(/^(?:自身)?体力(?:低于|小于)(?:最大体力的)?1\/(\d+)时(.+)$/))){predicates.push({op:'hpBelow',fraction:Number(m[1]),compare:'lt'});text=m[2];}
  else if((m=text.match(/^若对手不处于能力提升状态则(.+)$/))){predicates.push({op:'hasStatus',who:'foe',kind:'statUp',present:false});text=m[1];}
  // A whole-clause grammar (e.g. the engine grammar's own 若…则… form) wins over stripping a damage prefix.
  const damagePre=damagePrefix(text);
  const whole=damagePre?atom(text,hook):null;
  if(damagePre&&!whole){predicates.push(...damagePre.predicates);text=damagePre.rest;}
  const parsed=whole??atom(text,hook);
  if(!parsed)return null;
  // A permanent panel bonus has no timing or activation; a condition on it cannot be honored.
  if(predicates.length&&parsed.rules.some(n=>n.op===PERMANENT_STAT_OP))return null;
  // A timed immunity/must-crit needs a duration; it cannot become a permanent passive.
  if(hook&&!parsed.engine&&parsed.rules.some(n=>n.hook!==hook))return null;
  // 按《时点一览》§5.1 与华尔兹原文：魂印「先/后出手时」的非伤害类条款在命中前（beforeSkill，miss/被无效也触发）结算，
  // 固伤/百分比伤害类条款继续留在命中后（afterSkill）。
  const ORDERED_BEFORE_SKILL_FAMILIES=new Set(['timed-status','timed-heal','timed-stage','timed-clear','timed-shield','heal-block','timed-status-immunity','stateful-speed']);
  const rewriteHook=(node)=> {
    const out={...node};
    if(out.hook==='afterSkill') out.hook='beforeSkill';
    if(Array.isArray(out.then)) out.then=out.then.map(rewriteHook);
    if(Array.isArray(out.else)) out.else=out.else.map(rewriteHook);
    if(Array.isArray(out.actions)) out.actions=out.actions.map(rewriteHook);
    return out;
  };
  const finalRules=(ordered&&ORDERED_BEFORE_SKILL_FAMILIES.has(parsed.family))
    ? parsed.rules.map(rewriteHook)
    : parsed.rules;
  return {...parsed,assumptions:[...(parsed.assumptions??[]),...(ordered?[ORDER_ASSUMPTION]:[]),...wrapAssumptions],rules:finalRules.map(node=>conditional(node,predicates))};
}

// The panel bonus is applied once at battle start from top-level nodes only; a timed or
// conditional wrapper (e.g. a stripped （boss无效） suffix) would be silently ignored, so reject it.
function guardPanel(parsed) {
  if(!parsed)return null;
  return parsed.rules.some(n=>n.op!==PERMANENT_STAT_OP&&JSON.stringify(n).includes(`"op":"${PERMANENT_STAT_OP}"`))?null:parsed;
}

// #34「使用」包括 miss：「使用技能时 / 使用攻击技能 / 所有技能 / 每次使用技能」概率附加异常或能力变化，以及「每回合若自身后出手」
// 降 PP，在出手流程「命中前」结算（beforeSkill：扣 PP 之后、命中判定之前；被对手魂印无效时也触发）。攻击限定的改为
// beforeSkill + attackMove。需要命中或伤害的条款（固定伤害、造成伤害高于 N、吸血）不在此列，仍在命中后结算。
const USE_FAMILIES=new Set(['skill-status-inflict','skill-stage-chance','attack-status','foe-pp-reduce']);
const USE_WORDS=/使用(?:所有|攻击|属性)?技能|所有(?:攻击)?技能/;
const MOVED_SECOND_PP=/^每回合若自身后出手/;
function toBeforeSkill(node){
  if(node.hook==='afterSkill')return {...node,hook:'beforeSkill'};
  if(node.hook!=='afterAttack')return node;
  const {hook,...rest}=node;
  if(rest.if)return {...rest,hook:'beforeSkill',if:[{op:'attackMove'},...rest.if]};
  return {hook:'beforeSkill',if:[{op:'attackMove'}],then:[rest]};
}
function useTiming(part,parsed){
  if(!USE_FAMILIES.has(parsed.family))return parsed;
  const pp=parsed.family==='foe-pp-reduce';
  if(pp?!(MOVED_SECOND_PP.test(part)||USE_WORDS.test(part)):!USE_WORDS.test(part))return parsed;
  if(!parsed.rules.some(n=>n.hook==='afterSkill'||n.hook==='afterAttack'))return parsed;
  // A confirmed rule (user, #34), not a modelling guess: no extra assumption, so a 'complete' soul stays complete.
  return {...parsed,rules:parsed.rules.map(toBeforeSkill)};
}

export function compileSoulText(source) {
  const text=stripSoulNamePrefix(stripVersionLabels(normalizeSoulText(source))); // batch 29 step 2: leading monster names
  if(!text)return {supported:false,reason:'魂印说明为空',rules:[],families:[]};
  const glory=compileGlorySoul(text);
  if(glory){
    try{validateTraits(glory.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return glory;
  }
  const meta1=compileMetaBatch1Soul(text);
  if(meta1){
    try{validateTraits(meta1.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta1;
  }
  const meta2=compileMetaBatch2Soul(text);
  if(meta2){
    try{validateTraits(meta2.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta2;
  }
  const meta3=compileMetaBatch3Soul(text);
  if(meta3){
    try{validateTraits(meta3.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta3;
  }
  const meta4=compileMetaBatch4Soul(text);
  if(meta4){
    try{validateTraits(meta4.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta4;
  }
  const meta5=compileMetaBatch5Soul(text);
  if(meta5){
    try{validateTraits(meta5.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta5;
  }
  const meta7=compileMetaBatch7Soul(text);
  if(meta7){
    try{validateTraits(meta7.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta7;
  }
  const meta8=compileMetaBatch8Soul(text);
  if(meta8){
    try{validateTraits(meta8.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta8;
  }
  const meta9=compileMetaBatch9Soul(text);
  if(meta9){
    try{validateTraits(meta9.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta9;
  }
  const meta10=compileMetaBatch10Soul(text);
  if(meta10){
    try{validateTraits(meta10.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta10;
  }
  const meta11=compileMetaBatch11Soul(text);
  if(meta11){
    try{validateTraits(meta11.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta11;
  }
  const meta12=compileMetaBatch12Soul(text);
  if(meta12){
    try{validateTraits(meta12.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta12;
  }
  const meta13=compileMetaBatch13Soul(text);
  if(meta13){
    try{validateTraits(meta13.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta13;
  }
  const meta14=compileMetaBatch14Soul(text);
  if(meta14){
    try{validateTraits(meta14.rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
    return meta14;
  }
  // These markers change scope/activation. Never discard them as formatting. A clause containing one is only
  // executable when the engine grammar (grammar-engine.mjs, `engine: true`) models it explicitly.
  const gated=/组合加成|限定|下回合|当回合|下\d+次|层|复活|重生|替换|未触发/;
  const gateReason={supported:false,reason:'含未支持的限定、持续、组合或专属机制',rules:[],families:[]};
  // A leading list marker (①, ②…) numbers a clause and carries no meaning; strip it per clause.
  const parts=text.replace(/[，,](?=死亡时反弹)/g,';').replace(/[，,](?=(?:回合开始时|战斗阶段结束时|回合结束时|满体力时|对手处于|自身处于|受到伤害减少|每当中秋节))/g,';').split(/[;；。|\r\n]+/).filter(Boolean).map(p=>p.replace(/^[\u2460-\u2469]/,''));
  const rules=[],families=new Set(),assumptions=new Set();let inheritedHook=null,battleOnce=false;
  for(const part of scopeBossParts(parts,p=>headers.has(p)||p===BATTLE_ONCE_HEADER)){ // batch 29 r2: standalone boss qualifiers join their clauses
    if(part===BATTLE_ONCE_HEADER){inheritedHook=null;battleOnce=true;continue;}
    if(headers.has(part)){inheritedHook=headers.get(part);if(part!=='登场时：'&&part!=='登场效果：')battleOnce=false;continue;}
    if(DISPLAY_ONLY.some(re=>re.test(part))){families.add('no-battle-effect');continue;}
    if(SINGLE_BATTLE_ONLY_TEAM.some(re=>re.test(part))){families.add('no-single-battle-effect');continue;}
    const team=teamClause(part); // #27 bag/teammate defaults (grammar-team.mjs)
    if(team?.skip)continue;
    if(team){
      const inner=clause(team.text,inheritedHook)??guardPanel(timedClause(team.text,inheritedHook,{clause,conditional,orderAssumption:ORDER_ASSUMPTION,firstPriorityAssumption:FIRST_PRIORITY_ASSUMPTION}));
      if(!inner)return {supported:false,reason:`未完整解析：${team.text}`,rules:[],families:[]};
      if(battleOnce&&inner.rules.some(r=>r.hook!=='onEntry'))return gateReason;
      rules.push(...inner.rules);families.add(inner.family);for(const note of [...(inner.assumptions??[]),...team.assumptions])assumptions.add(note);
      continue;
    }
    const parsed=clause(part,inheritedHook)??guardPanel(timedClause(part,inheritedHook,{clause,conditional,orderAssumption:ORDER_ASSUMPTION,firstPriorityAssumption:FIRST_PRIORITY_ASSUMPTION}))??triggerClause(part,inheritedHook);
    if(!parsed){
      // Batch 29 step 5: "A，B" is accepted only when each half compiles on its own (grammar-misc.mjs joinedClause).
      // Halves compile without the header's inherited timing, so only untimed context may be split.
      const joined=inheritedHook?null:joinedClause(part,compileSoulText);
      if(joined){
        if(battleOnce&&joined.rules.some(r=>r.hook!=='onEntry'))return gateReason;
        rules.push(...joined.rules);joined.families.forEach(f=>families.add(f));for(const note of joined.assumptions)assumptions.add(note);continue;
      }
      return gated.test(text)?gateReason:{supported:false,reason:`未完整解析：${part}`,rules:[],families:[]};
    }
    if(gated.test(part)&&!parsed.engine)return gateReason;
    const timed=useTiming(part,parsed);
    if(battleOnce&&timed.rules.some(r=>r.hook!=='onEntry'))return gateReason;
    rules.push(...timed.rules);families.add(timed.family);for(const note of timed.assumptions??[])assumptions.add(note);
  }
  if(!rules.length&&!families.has('no-battle-effect')&&!families.has('no-single-battle-effect'))return {supported:false,reason:'没有可执行的完整规则',rules:[],families:[]};
  try{validateTraits(rules);}catch(e){return {supported:false,reason:`规则参数无效：${e.message}`,rules:[],families:[]};}
  return {supported:true,rules,families:[...families],assumptions:[...assumptions]};
}

function canonical(value) {
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
export function sameRules(a,b) {return JSON.stringify(canonical(a))===JSON.stringify(canonical(b));}

export function compatibleDescriptions(primary, secondary) {
  if(sameRules(primary,secondary))return true;
  // Long display text may omit a BOSS qualifier present in the primary source.
  // Keep the primary qualifier; never remove HP, gender or activation conditions.
  const withoutBoss=node=>{
    if(Array.isArray(node))return node.map(withoutBoss);
    if(!node||typeof node!=='object')return node;
    if(node.if){
      const predicates=node.if.filter(p=>p.op!=='affectedBoss');
      if(!predicates.length&&!node.else&&node.then.length===1)return {...(node.hook?{hook:node.hook}:{}),...withoutBoss(node.then[0])};
      return {...node,if:predicates,then:withoutBoss(node.then),...(node.else?{else:withoutBoss(node.else)}:{})};
    }
    return node;
  };
  return sameRules(withoutBoss(primary),secondary);
}

export function ruleRequirements(nodes) {
  const found=new Set();
  const walk=list=>{for(const n of list){if(n.if?.some(p=>p.op==='gender'))found.add('foe.gender');for(const key of ['then','else','actions'])if(n[key])walk(n[key]);}};
  walk(nodes);return [...found];
}
