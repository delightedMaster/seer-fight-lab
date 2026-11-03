// Batch-four grammar: entry windows, direct-attack riders, hit triggers and hit guards.
// Closed like compile.mjs: a body that does not match returns null, so the whole clause stays unsupported.
// Bodies that belong to other batches (减伤, 增伤, 威力, 每回合回复, 组合, 重生, 保命) are not matched here.

export const WINDOW_CONVENTION = '窗口从登场时点所在回合起算，记为第 1 回合：“N回合内”“前N回合”表示第 1 至第 N 回合（含）生效，第 N+1 回合起失效。登场时点在战斗开始时结算一次，“首次”与“每场战斗只能触发一次”因此不需要额外条件。';
export const ATTACK_RIDER_ASSUMPTION = '“直接攻击”的附加效果在每次攻击技能命中后结算一次，多段攻击按整招计一次而不按段计；护盾或护罩完全吸收、目标免疫的命中也计为命中。具体游戏是否如此待实战核对。';
export const HIT_DAMAGE_ASSUMPTION = '“每次受到伤害”按攻击实际造成的 HP 损失计；护盾、护罩完全吸收或 0 伤害的命中不触发。具体游戏是否如此待实战核对。';
export const HIT_GUARD_ASSUMPTION = '“抵挡 N 次攻击伤害”只对实际造成伤害的攻击计次；完全被护盾吸收、免疫或 0 伤害的攻击不消耗次数（与技能效果 46 一致）。具体游戏是否如此待实战核对。';

const CHINESE_COUNT = {一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5};
const STAT_WORDS = {攻击: 'atk', 防御: 'def', 特攻: 'spAtk', 特防: 'spDef', 速度: 'spd', 命中: 'accuracy', 双防: 'bothDefenses'};
const STATUS_WORDS = ['中毒', '冻伤', '烧伤', '流血', '麻痹', '疲惫', '害怕', '睡眠', '石化', '混乱'];
const STAT_ALT = Object.keys(STAT_WORDS).join('|');
const STATUS_ALT = STATUS_WORDS.join('|');
const COUNT_ALT = '\\d+|[一二两三四五]';
const TIMING = '(?:开场|登场|上场|出场|出战)';

function count(token) {
  if (/^\d+$/.test(token)) return Number(token);
  return CHINESE_COUNT[token] ?? null;
}

// Window body: an effect that lasts only while the window is open. Returns hook-bearing nodes.
function windowBody(body, deps) {
  let m;
  if ((m = body.match(new RegExp(`^所有直接攻击(?:都)?会使对手(${STAT_ALT})([+-]\\d+)$`)))) {
    return {family: 'attack-rider', assumptions: [ATTACK_RIDER_ASSUMPTION],
      nodes: [{hook: 'afterAttack', op: 'stage', target: 'foe', stat: STAT_WORDS[m[1]], delta: Number(m[2])}]};
  }
  if ((m = body.match(new RegExp(`^所有直接攻击(?:都)?将额外附带(\\d+)%概率使对手(${STATUS_ALT})$`)))) {
    return {family: 'attack-rider', assumptions: [ATTACK_RIDER_ASSUMPTION],
      nodes: [{hook: 'afterAttack', op: 'inflict', target: 'foe', status: m[2], chance: Number(m[1])}]};
  }
  if ((m = body.match(/^所有直接攻击附加(\d+)点固定伤害$/))) {
    return {family: 'attack-rider', assumptions: [ATTACK_RIDER_ASSUMPTION],
      nodes: [{hook: 'afterAttack', op: 'dealDamage', fixed: Number(m[1]), channel: 'fixed', target: 'foe'}]};
  }
  if ((m = body.match(/^所有攻击造成伤害(\d+)%将恢复体力$/))) {
    return {family: 'attack-damage-heal', assumptions: [deps.damageHealAssumption],
      nodes: [{hook: 'afterAttackDamage', op: 'heal', ofDamage: Number(m[1])}]};
  }
  // Batch 29 step 5: "首次上场两回合免疫异常状态" (same shape as the 首回合 immunity in grammar-timed).
  if ((m = body.match(/^免疫(?:所有)?异常状态$/))) {
    return {family: 'status-immunity', assumptions: [], nodes: [{op: 'immuneStatus'}]};
  }
  if (body === '受到攻击则对手能力增强效果消失') {
    return {family: 'hit-trigger', assumptions: [],
      nodes: [{hook: 'afterHit', op: 'clearEffect', target: 'foe', what: 'statUp'}]};
  }
  if (body === '不会陷入能力下降状态') {
    return {family: 'stage-immunity', assumptions: [], nodes: [{op: 'immuneStatus', kind: 'statDown'}]};
  }
  return null;
}

// Standalone triggers: permanent, so only events with their own timing word qualify.
function standaloneBody(text) {
  let m;
  const hit = windowBody(text, {});
  if (hit?.family === 'hit-trigger') return hit;
  if ((m = text.match(new RegExp(`^每次受到伤害时(?:自身)?(${STAT_ALT})([+-]\\d+)$`)))) {
    return {family: 'hit-trigger', assumptions: [HIT_DAMAGE_ASSUMPTION],
      nodes: [{hook: 'afterDamage', op: 'stage', target: 'self', stat: STAT_WORDS[m[1]], delta: Number(m[2])}]};
  }
  return null;
}

/**
 * Parses one clause that starts with a window or an on-entry timing word. Returns
 * {family, rules, assumptions} or null. Predicates (boss/condition) are applied by the caller.
 */
export function windowClause(text, deps = {}) {
  let m;
  // "开场两回合内…" / "首次上场前两回合…": N rounds counted from the entry round.
  if ((m = text.match(new RegExp(`^(?:首次)?${TIMING}(?:后|前)?(${COUNT_ALT})回合(?:内)?(.+)$`)))) {
    const n = count(m[1]);
    if (!Number.isInteger(n) || n < 1) return null;
    const body = m[2];
    // 效果 191 is the engine's own 免疫并反弹异常 grant with a turn count. It needs no duration wrapper.
    if (/^免疫并反弹异常状态(?:（每场战斗只能触发一次）)?$/.test(body)) {
      return {family: 'status-reflect-window', assumptions: [], rules: [{hook: 'onEntry', effectId: 191, args: [n]}]};
    }
    const bodyParts = windowBody(body, deps);
    if (!bodyParts) return null;
    return {family: bodyParts.family, assumptions: bodyParts.assumptions,
      rules: [{hook: 'onEntry', duration: 'nTurns', n, actions: bodyParts.nodes}]};
  }
  // "首次出战时可以抵挡两次攻击伤害": on-entry only, no window.
  if ((m = text.match(new RegExp(`^(?:首次)?${TIMING}时(.+)$`)))) {
    const guard = m[1].match(new RegExp(`^可以抵挡(${COUNT_ALT})次攻击伤害$`));
    if (!guard) return null;
    const n = count(guard[1]);
    if (!Number.isInteger(n) || n < 1) return null;
    return {family: 'hit-guard-count', assumptions: [HIT_GUARD_ASSUMPTION], rules: [{hook: 'onEntry', effectId: 46, args: [n]}]};
  }
  const standalone = standaloneBody(text);
  if (standalone) return {family: standalone.family, assumptions: standalone.assumptions, rules: standalone.nodes};
  return null;
}
