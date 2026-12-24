// Meta Top 20 Batch 1A skill SideEffects (圣甲·盖亚 3056, 艾夏拉 3673, 伽玛星魂 3896, 柯尔霍德 3432 + shared Top 20 primitives).
import {RULE_CHANNELS, registerRule, runRuleHooks, queryRuleAny} from '../kernel/rule-center.mjs';
import {
  STAT_KEYS, addStage, applyOutgoingAmp, clearMoveSlotsPp, hasStatUp, registerStatUpClearedHandler,
} from './ops.mjs';
import {procSpecStatUpCleared} from './spec-op-handlers.mjs';
import {
  STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient, reduceStatusTurns,
} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
import {takeFoeUp, clearSelfDown} from './conditional-stage.mjs';

export const META_BATCH1_SHAPES = {
  // 共享高复用原语（3673/3896 专属 SE 已迁至独立插件）
  928: 'n',
  1440: 'n',
  1700: 'n',
  710: 't',
  1322: 'tcDn',
  1235: 'tcn',
  // 共享 SE (3432/3637/4444)
  871: 'tn',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = idx => engineStatusFromClient(idx);
const RANDOM_STATUS_IDS = STATUS_LISTS[176].names.map(name => eng(CLIENT_STATUS_NAMES.indexOf(name)));

function findSideForTeamImmune(state, fighter, fallbackSide) {
  if (!state) return -1;
  if (fighter) {
    const activeIdx = state.fighters?.indexOf(fighter) ?? -1;
    if (activeIdx >= 0) return activeIdx;
    if (Array.isArray(state.teams)) {
      for (let s = 0; s < 2; s++) {
        if (state.teams[s]?.includes(fighter)) return s;
      }
    }
  }
  return (fallbackSide === 0 || fallbackSide === 1) ? fallbackSide : -1;
}

export function grantImmuneStatusCharges(h, c, fighter, id, count) {
  if (!(count > 0)) return false;
  h.grantTurn(fighter, id, null, {spec: {op: 'immuneStatusCharges', left: count}});
  c.log(`${fighter.name} 免疫下 ${count} 次受到的异常状态`);
  return true;
}

export function grantTeamStatusImmune(h, c, fighter, id, count, {mode = 'max'} = {}) {
  if (!(count > 0)) return false;
  const side = findSideForTeamImmune(c?.state, fighter, c?.side);
  if (c?.state && side >= 0) {
    if (!c.state.sideState) c.state.sideState = [{}, {}];
    const ss = c.state.sideState[side] ?? (c.state.sideState[side] = {});
    const prev = ss.teamImmuneStatusCharges ?? 0;
    ss.teamImmuneStatusCharges = mode === 'max' ? Math.max(prev, count) : prev + count;
    c.log?.(`${fighter.name} 令己方免疫下 ${count} 次受到的异常状态（当前全队 ${ss.teamImmuneStatusCharges} 次）`);
    return true;
  }
  if (h?.grantTurn) {
    h.grantTurn(fighter, id, null, {spec: {op: 'immuneStatusCharges', left: count}});
  } else {
    const existing = (fighter.effects || []).find(e => e.id === id && e.spec?.op === 'immuneStatusCharges');
    if (existing) {
      existing.spec.left = mode === 'max' ? Math.max(existing.spec.left ?? 0, count) : (existing.spec.left ?? 0) + count;
    } else {
      fighter.effects.push({
        id, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true, origin: 'soul',
        spec: {op: 'immuneStatusCharges', left: count},
      });
    }
  }
  c.log?.(`${fighter.name} 免疫下 ${count} 次受到的异常状态`);
  return true;
}

/** Called when an opponent removes `clearedCount` positive stages from `victim`. */
export function procStatUpClearedAuras(victim, attacker, clearedCount, ctx) {
  if (!(clearedCount > 0) || !victim || !attacker || attacker.hp <= 0) return false;
  let fired = false;
  // 同步通知已注册的消强反应规则（如 #3516 混沌地王莱茵哈特、#4163 逆魂·佩特菲德等独立插件）
  if (runRuleHooks(RULE_CHANNELS.ON_STAT_UP_CLEARED, {victim, attacker, clearedCount, ctx})) {
    fired = true;
  }
  for (const fx of [...(victim.effects || [])]) {
    if (fx.delay || (fx.turns != null && fx.turns <= 0)) continue;
    if (fx.spec?.op === 'onStatUpClearedDrain') {
      const denom = Math.max(1, fx.spec.denom ?? 3);
      const amt = Math.floor(attacker.maxHp / denom);
      if (amt > 0 && typeof ctx?.damage === 'function') {
        const dealt = ctx.damage(attacker, ctx.applyPink ? ctx.applyPink(attacker, amt) : amt, {channel: 'percent', source: victim});
        const healed = victim.hp > 0 ? (ctx.heal?.(victim, amt) ?? 0) : 0;
        ctx.log?.(`${victim.name} 能力提升被消除，吸取 ${attacker.name} ${dealt} 点体力（恢复 ${healed} 点）`);
        fired = true;
      }
      continue;
    }
    if (fx.spec?.op === 'onStatUpClearedPink') {
      const rawAmt = Math.floor(attacker.maxHp / fx.spec.frac);
      if (rawAmt > 0 && typeof ctx?.damage === 'function') {
        const dealt = ctx.damage(attacker, ctx.applyPink ? ctx.applyPink(attacker, rawAmt) : rawAmt, {channel: 'percent', source: victim});
        ctx.log?.(`${victim.name} 能力提升被消除，附加 ${dealt} 点百分比伤害`);
        fired = true;
      }
      continue;
    }
    if (fx.spec?.op === 'onStatUpClearedBlockStatusSkill') {
      attacker.effects.push({
        id: fx.id, kind: 'turn', turns: fx.spec.blockTurns ?? 2, hits: null, shield: null, bind: 'target',
        delay: 1, spec: {op: 'blockStatus', chance: 100},
      });
      ctx.log?.(`${victim.name} 能力提升被消除，${attacker.name} 下 ${fx.spec.blockTurns ?? 2} 回合属性技能无效`);
      fired = true;
      continue;
    }
    if (fx.spec?.op !== 'onStatUpCleared') continue;
    const total = clearedCount * fx.spec.fixedPerStat;
    if (total > 0 && typeof ctx?.damage === 'function') {
      const dealt = ctx.damage(attacker, ctx.applyPink ? ctx.applyPink(attacker, total) : total, {channel: 'fixed', source: victim});
      ctx.log?.(`${victim.name} 能力提升被消除 ${clearedCount} 项，附加 ${dealt} 点固定伤害`);
      fired = true;
    }
  }
  return fired;
}

registerStatUpClearedHandler((victim, attacker, count, ctx) => {
  const a = procStatUpClearedAuras(victim, attacker, count, ctx);
  const b = procSpecStatUpCleared(victim, attacker, count, ctx);
  return a || b;
});

// SE#1322: 若本回合未受击/对手出属性技或跳过导致未触发，在战斗阶段末执行补偿（对手全属性 -a[3]）
registerRule(RULE_CHANNELS.ON_ROUND_LIFECYCLE, 'batch1:se1322NoHitComp', ({ phase, state, fs, endOrder, log }) => {
  if (phase !== 'battlePhaseEnd' || !state || !fs) return false;
  const round = state.round ?? 0;
  let any = false;
  for (const holder of endOrder ?? fs) {
    if (!holder || holder.hp <= 0) continue;
    const hSide = fs.indexOf(holder);
    if (hSide < 0) continue;
    const foe = fs[1 - hSide];
    if (!foe || foe.hp <= 0) continue;
    for (const fx of holder.effects || []) {
      if (fx.id !== 1322 || fx.spec?.op !== 'trigger' || fx.delay || (fx.turns != null && fx.turns <= 0)) continue;
      if (fx.spec.lastFiredRound === round) continue;
      // 实机 5/5 场证实：SE#1322「未触发则对手全属性下降」仅在受攻击命中（trigger 时点）未控中时生效，
      // 对手出属性技/切换/用药/跳过时不会在 battlePhaseEnd 补偿降弱。
      if (fx.born != null && fx.born === round) continue;
      if ((holder.lastAttackTakenRound ?? -1) !== round) continue;
      fx.spec.lastFiredRound = round;
      const delta = -(fx.spec.args?.[3] ?? 1);
      if (queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN, { fighter: foe, battle: state })) {
        log?.(`${foe.name} 免疫能力下降，1322 未触发补偿未生效`);
        continue;
      }
      let changed = false;
      for (const k of STAT_KEYS) {
        const before = foe.stages?.[k] ?? 0;
        if (addStage(foe, k, delta) !== before) changed = true;
      }
      if (changed) {
        log?.(`${holder.name} 的 1322 未触发，补偿令 ${foe.name} 全属性 ${delta}`);
        any = true;
      }
    }
  }
  return any;
}, { priority: 50 });

export function buildMetaBatch1(h, {clearedRound}) {
  const defs = new Map();
  const def = (id, label, hooks, apply) => defs.set(id, {hooks, label, apply});

  // ---- 艾夏拉 (3673) & 共享高复用原语 ----
  def(928, '消除回合类效果，成功则免疫下N次异常', ['skillEffect'], (c, a) => {
    if (!clearedRound(c)) return false;
    return grantTeamStatusImmune(h, c, c.self, 928, a[0]);
  });

  def(1440, '免疫下N次受到的异常状态', ['afterAttack'], (c, a) => {
    return grantImmuneStatusCharges(h, c, c.self, 1440, a[0]);
  });

  def(1700, '解除自身能力下降，成功则免疫下N次异常', ['afterAttack'], (c, a) => {
    const got = clearSelfDown({...c, h});
    if (!Object.keys(got).length) return false;
    return grantImmuneStatusCharges(h, c, c.self, 1700, a[0]);
  });

  def(710, '解除自身能力下降，成功则N回合免疫能力下降', ['skillEffect'], (c, a) => {
    const got = clearSelfDown({...c, h});
    if (!Object.keys(got).length) return false;
    h.grantTurn(c.self, 710, a[0], {spec: {op: 'statDownImmune'}});
    h.announceTurn(c, c.self, 710, a[0]);
    return true;
  });

  def(1322, '受击概率异常，未触发则对手全属性下降', ['afterAttack', 'trigger'], (c, a) => {
    if (c.hook !== 'trigger') {
      h.grantTurn(c.self, 1322, a[0], {born: c.state?.round ?? null, spec: {op: 'trigger', on: 'hit', triggerOnMiss: true, id: 1322, args: a.slice(), lastFiredRound: null}});
      h.announceTurn(c, c.self, 1322, a[0]);
      return true;
    }
    const round = c.state?.round ?? c.round;
    const fx = (c.self?.effects || []).find(e => e.id === 1322 && e.spec?.op === 'trigger' && !e.delay && (e.turns == null || e.turns > 0));
    if (fx && round != null) {
      if (fx.spec.lastFiredRound === round) return false;
      fx.spec.lastFiredRound = round;
    }
    if (c.hit !== false && rollStatusChance(c, a[1]) && putStatus(c, 'foe', eng(a[2]))) return true;
    return h.buffAll(c, -a[3], c.target);
  });

  def(1235, 'N回合概率闪避，未触发则对手随机PP归零', ['afterAttack', 'trigger'], (c, a) => {
    if (c.hook !== 'trigger') {
      h.grantTurn(c.self, 1235, a[0], {spec: {op: 'evade', dodge: a[1], category: null, on: 'evadeFailed', id: 1235, args: a.slice()}});
      h.announceTurn(c, c.self, 1235, a[0]);
      return true;
    }
    const available = (c.target.moves || []).filter(m => m.pp > 0);
    if (!available.length) return false;
    const picks = h.pickSome(available, Math.min(a[2], available.length), c.random);
    const changed = clearMoveSlotsPp(c.target, picks, c);
    if (changed) c.log(`${c.target.name} 随机 ${picks.length} 项技能 PP 归零`);
    return changed;
  });

  // ---- 共享 SE (871) ----
  def(871, '下N回合攻击伤害不低于保底值', ['afterAttack'], (c, a) => {
    return h.delayedAura(c, 871, a[0], {op: 'damageFloor', floor: a[1]}, c.self);
  });

  return defs;
}

