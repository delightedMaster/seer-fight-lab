// Extra timed-family wording for souls (batch two). compile.mjs calls this only after the
// closed clause grammar rejects a clause, so every existing form keeps its old meaning.
// A condition prefix becomes an ordinary predicate; an unlisted wording returns null.

export const TURN_END_ASSUMPTION = '源说明未写“每回合”的时点，按现有引擎的回合结束时点（turnEnd）结算，与“每回合结束时”相同。';
export const DIRECT_ATTACK_ASSUMPTION = '“直接攻击”按攻击技能（物理/特殊攻击）理解，与“攻击”同为攻击技能成功结算后的时点；状态技能不触发。';
export const UNTYPED_DAMAGE_ASSUMPTION = '源说明写“附加N点伤害”而未写“固定”，按固定伤害（粉伤管线）处理；未写时点，按攻击技能成功结算后附加，状态技能不触发。';
export const HIT_ASSUMPTION = '“受到攻击”按攻击技能命中自身且自身仍存活后的时点结算（afterHit）；未命中、状态技能及自身已倒下时不触发。';

const STATUS_NAMES = ['中毒','冻伤','烧伤','流血','麻痹','疲惫','害怕','睡眠','石化','混乱','衰弱','寄生','感染','束缚','失神','冰封','瘫痪','失明','易燃','焚烬','诅咒','烈焰诅咒','致命诅咒','虚弱诅咒','沉默'];
// Inflictable set matches the closed grammar; other statuses are only readable as conditions.
const INFLICTABLE = STATUS_NAMES.slice(0, 10);
const STATUS_ID = new Map(STATUS_NAMES.map((name, i) => [name, i + 1]));
const alt = names => names.join('|');
const INFLICT = `(${alt(INFLICTABLE)})`;
const CONDITION_STATUS = new RegExp(`^(对手|自身)?(不)?(?:处于)?(${alt(STATUS_NAMES)})(?:状态)?$`);
const ATTACK_STATUS = new RegExp(`^(?:每次攻击|每次直接攻击|每次使用攻击技能|使用攻击技能时|自身攻击类技能)(?:都有|有|都会)?(?:(\\d+)%)?(?:的)?(?:概率)?(?:令|使)对手${INFLICT}(?:(\\d+)回合)?$`);
const CLEAR_WHAT = {'回合类效果':'turnEffect','能力提升状态':'statUp','能力下降状态':'statDown','异常状态':'status','护盾':'shield','护罩':'barrier'};
// Each form lists the prefix and the body; the body is parsed after the condition is removed.
const CONDITION_FORMS = [/^若(.+?)(?:时)?[，,]?则(.+)$/, /^若(.+?)[，,](.+)$/, /^(.+?)时[，,]?(?:则)?(.+)$/,
  // Source text sometimes drops 时 before the body: “对手处于能力下降附加100点伤害”.
  /^((?:对手|自身)不?处于(?:能力提升|能力下降|异常)(?:状态)?)(附加.+)$/];

const whoOf = word => (word === '对手' ? {who: 'foe'} : {});

function parseCondition(text) {
  let m;
  if ((m = text.match(/^(对手|自身)?(不)?处于(能力提升|能力下降)(?:状态)?$/)))
    return {op: 'hasStatus', ...whoOf(m[1]), kind: m[3] === '能力提升' ? 'statUp' : 'statDown', present: !m[2]};
  if ((m = text.match(/^(对手|自身)?(不)?处于异常状态$/)))
    return {op: 'hasStatus', ...whoOf(m[1]), present: !m[2]};
  if ((m = text.match(CONDITION_STATUS)))
    return {op: 'hasStatus', ...whoOf(m[1]), id: STATUS_ID.get(m[3]), present: !m[2]};
  if ((m = text.match(/^(对手|自身)?体力(?:低于|少于|小于)(?:最大体力的)?1\/(\d+)$/)))
    return {op: 'hpBelow', ...whoOf(m[1]), fraction: Number(m[2]), compare: 'lt'};
  if ((m = text.match(/^(对手|自身)?满体力值?$/)))
    return {op: 'hpBelow', ...whoOf(m[1]), percent: 100, compare: 'eq'};
  return null;
}

function splitCondition(text) {
  for (const form of CONDITION_FORMS) {
    const m = text.match(form);
    if (!m) continue;
    const predicate = parseCondition(m[1]);
    if (predicate) return {predicate, body: m[2]};
  }
  return null;
}

// Wording whose own trigger is part of the phrase (每次攻击, 受到攻击, 攻击造成的伤害) and
// therefore needs no separate timing word. Returns null when not matched.
function triggerAtom(text) {
  let m;
  if ((m = text.match(ATTACK_STATUS))) {
    const direct = text.includes('直接攻击');
    return {family: 'attack-status', assumptions: direct ? [DIRECT_ATTACK_ASSUMPTION] : [], rules: [{
      hook: 'afterAttack', op: 'inflict', target: 'foe', status: m[2], chance: m[1] != null ? Number(m[1]) : 100,
      ...(m[3] != null ? {turns: Number(m[3])} : {}),
    }]};
  }
  if ((m = text.match(new RegExp(`^每次攻击对手(\\d+)%(?:的)?概率${INFLICT}$`))))
    return {family: 'attack-status', rules: [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: m[2], chance: Number(m[1])}]};
  if ((m = text.match(new RegExp(`^受到攻击(\\d+)%(?:的)?概率(?:令|使)对手${INFLICT}$`))))
    return {family: 'timed-status', assumptions: [HIT_ASSUMPTION], rules: [{hook: 'afterHit', op: 'inflict', target: 'foe', status: m[2], chance: Number(m[1])}]};
  if ((m = text.match(/^受到攻击将?(消除|解除)(对手|自身)(能力提升状态|能力下降状态|异常状态|护盾|护罩|回合类效果)$/)))
    return {family: 'timed-clear', assumptions: [HIT_ASSUMPTION], rules: [{hook: 'afterHit', op: 'clearEffect', target: m[2] === '对手' ? 'foe' : 'self', what: CLEAR_WHAT[m[3]]}]};
  if ((m = text.match(/^附加(\d+)点伤害$/)))
    return {family: 'attack-fixed-damage', assumptions: [UNTYPED_DAMAGE_ASSUMPTION], rules: [{hook: 'afterAttack', op: 'dealDamage', fixed: Number(m[1]), channel: 'fixed', target: 'foe'}]};
  if ((m = text.match(/^(?:所有)?攻击技能造成的伤害的(\d+)%恢复自身体力$/)))
    return {family: 'attack-damage-heal', rules: [{hook: 'afterAttackDamage', op: 'heal', ofDamage: Number(m[1])}]};
  return null;
}

function bodyAtom(text, hook) {
  let m;
  if (!hook) return null;
  if ((m = text.match(/^恢复(?:自身)?(\d+)(?:点)?(?:体力|HP|hp)(?:体力)?$/)))
    return {family: 'timed-heal', rules: [{hook, op: 'heal', flat: Number(m[1])}]};
  if ((m = text.match(/^恢复(?:自身)?(?:最大体力的|最大HP的)?1\/(\d+)(?:最大)?(?:体力值|体力|HP|hp)$/)))
    return {family: 'timed-heal', rules: [{hook, op: 'heal', fraction: Number(m[1])}]};
  if ((m = text.match(/^附加(\d+)点?固定伤害$/)))
    return {family: 'timed-fixed-damage', rules: [{hook, op: 'dealDamage', fixed: Number(m[1]), channel: 'fixed', target: 'foe'}]};
  if ((m = text.match(new RegExp(`^(?:令|使)?对手${INFLICT}$`))))
    return {family: 'timed-status', rules: [{hook, op: 'inflict', target: 'foe', status: m[1], chance: 100}]};
  return null;
}

function timedAtom(text, hook, base) {
  // Passive immunity has no timing word; it is accepted here and rejected by the caller if timed.
  if (text === '免疫能力下降类技能') return {family: 'stage-immunity', rules: [{op: 'immuneStatus', kind: 'statDown'}]};
  return triggerAtom(text) ?? bodyAtom(text, hook);
}

// Returns null unless the clause is wholly recognised. Output has the same shape as compile.mjs clause().
export function timedClause(source, inheritedHook, base) {
  let text = source;
  const predicates = [], assumptions = [];
  if (text.startsWith('效果：')) text = text.slice(3);
  const boss = text.match(/（boss(无效|有效)）$/);
  if (boss) {
    text = text.slice(0, -boss[0].length);
    if (boss[1] === '无效') predicates.push({op: 'affectedBoss', value: 0});
  }
  const split = splitCondition(text);
  if (split) {
    predicates.push(split.predicate);
    text = split.body;
  }
  let hook = inheritedHook;
  if (/^每回合(?!开始|结束)/.test(text)) {
    if (hook) return null;
    hook = 'turnEnd';
    text = text.slice(3);
    assumptions.push(TURN_END_ASSUMPTION);
  }
  const ordered = text.match(/^(先|后)(?:出)?手(?:时)?[，,]?(.+)$/);
  if (ordered) {
    if (hook) return null;
    hook = 'afterSkill';
    predicates.push({op: 'movedFirst', value: ordered[1] === '先'});
    assumptions.push(base.orderAssumption);
    text = ordered[2];
  }
  if (!text) return null;
  const body = base.clause(text, hook) ?? timedAtom(text, hook, base);
  if (!body) return null;
  if (hook && body.rules.some(node => node.hook !== hook)) return null;
  return {
    family: body.family,
    rules: body.rules.map(node => base.conditional(node, predicates)),
    assumptions: [...(body.assumptions ?? []), ...assumptions],
  };
}
