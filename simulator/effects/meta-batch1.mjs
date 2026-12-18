// Meta Top 20 Batch 1A skill SideEffects (圣甲·盖亚 3056, 艾夏拉 3673, 伽玛星魂 3896, 柯尔霍德 3432 + shared Top 20 primitives).
import {RULE_CHANNELS, registerRule, runRuleHooks} from '../kernel/rule-center.mjs';
import {
  STAT_KEYS, applyOutgoingAmp, clearMoveSlotsPp, hasStatUp, registerStatUpClearedHandler,
} from './ops.mjs';
import {procSpecStatUpCleared} from './spec-op-handlers.mjs';
import {
  STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient, reduceStatusTurns,
} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
import {takeFoeUp, clearSelfDown} from './conditional-stage.mjs';

export const META_BATCH1_SHAPES = {
  // 艾夏拉 (3673) & 共享高复用原语
  928: 'n',
  1440: 'n',
  1700: 'n',
  710: 't',
  1322: 'tcDn',
  1235: 'tcn',
  1365: 'cDpp',
  // 伽玛星魂 (3896)
  1474: 'tn',
  1242: 'cpcp',
  1470: '',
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
  // 混沌地王莱茵哈特 (3516): 能力提升被消除/吸取时获 1 层封邪之嶂 + 400 护盾
  if (victim.monsterId === 3516 && victim.hp > 0 && (ctx.state?.boss ?? 0) === 0) {
    if (!victim.traitState) victim.traitState = {};
    const fx = victim.traitState['counter:fengxie'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
    if (fx.n < 4) fx.n += 1;
    victim.traitState['counter:fengxie'] = fx;
    ctx.addShield?.(victim, 400);
    ctx.log?.(`${victim.name} 能力提升被消除，获得 1 层封邪之嶂（${fx.n}/4）与 400 点护盾`);
    fired = true;
  }
  // 同步通知已注册的消强反应规则（如 #4163 逆魂·佩特菲德等独立插件）
  if (runRuleHooks(RULE_CHANNELS.ON_STAT_UP_CLEARED, {victim, attacker, clearedCount, ctx})) {
    fired = true;
  }
  for (const fx of [...(victim.effects || [])]) {
    if (fx.delay || (fx.turns != null && fx.turns <= 0)) continue;
    if (fx.spec?.op === 'onStatUpClearedDrain') {
      const denom = Math.max(1, fx.spec.denom ?? 3);
      const amt = Math.floor(attacker.maxHp / denom);
      if (amt > 0) {
        const dealt = ctx.damage(attacker, ctx.applyPink ? ctx.applyPink(attacker, amt) : amt, {channel: 'percent', source: victim});
        const healed = victim.hp > 0 ? (ctx.heal?.(victim, amt) ?? 0) : 0;
        ctx.log?.(`${victim.name} 能力提升被消除，吸取 ${attacker.name} ${dealt} 点体力（恢复 ${healed} 点）`);
        fired = true;
      }
      continue;
    }
    if (fx.spec?.op === 'onStatUpClearedPink') {
      const dealt = ctx.damage(attacker, ctx.applyPink(attacker, Math.floor(attacker.maxHp / fx.spec.frac)), {channel: 'percent', source: victim});
      ctx.log(`${victim.name} 能力提升被消除，附加 ${dealt} 点百分比伤害`);
      fired = true;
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
    if (total > 0) {
      const dealt = ctx.damage(attacker, ctx.applyPink(attacker, total), {channel: 'fixed', source: victim});
      ctx.log(`${victim.name} 能力提升被消除 ${clearedCount} 项，附加 ${dealt} 点固定伤害`);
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
      h.grantTurn(c.self, 1322, a[0], {spec: {op: 'trigger', on: 'hit', triggerOnMiss: true, id: 1322, args: a.slice()}});
      h.announceTurn(c, c.self, 1322, a[0]);
      return true;
    }
    if (rollStatusChance(c, a[1]) && putStatus(c, 'foe', eng(a[2]))) return true;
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

  def(1365, '命中后概率异常，已损体力按比例提升概率', ['afterAttack'], (c, a) => {
    const lostPct = Math.floor(((c.self.maxHp - c.self.hp) * 100) / c.self.maxHp);
    const steps = a[2] > 0 ? Math.floor(lostPct / a[2]) : 0;
    const baseChance = Math.min(100, a[0] + steps * a[3]);
    if (!rollStatusChance(c, baseChance)) {
      c.log(`异常未触发（基础概率 ${baseChance}%）`);
      return false;
    }
    return putStatus(c, 'foe', eng(a[1]));
  });

  // ---- 伽玛星魂 (3896) ----
  def(1474, 'N回合内能力提升被消除时按项数附加固伤', ['afterAttack'], (c, a) => {
    h.grantTurn(c.self, 1474, a[0], {spec: {op: 'onStatUpCleared', fixedPerStat: a[1]}});
    h.announceTurn(c, c.self, 1474, a[0]);
    return true;
  });

  def(1242, '概率伤害翻倍，未触发则下次概率与倍率递增', ['outgoing'], (c, a) => {
    if (!c.self.traitState) c.self.traitState = {};
    const rec = c.self.traitState['ramp:1242'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
    const misses = rec.n ?? 0;
    const chance = Math.min(100, a[0] + misses * a[2]);
    const mult = misses > 0 ? a[3] : a[1];
    if (roll(c, chance)) {
      rec.n = 0;
      c.self.traitState['ramp:1242'] = rec;
      c.log(`${c.self.name} 触发 ${mult} 倍伤害（概率 ${chance}%）`);
      return applyOutgoingAmp(c, (mult - 1) * 100, {extra: true});
    }
    rec.n = misses + 1;
    c.self.traitState['ramp:1242'] = rec;
    c.log(`${c.self.name} 翻倍未触发，下次概率提升至 ${Math.min(100, a[0] + rec.n * a[2])}%（${a[3]}倍）`);
    return false;
  });

  def(1470, '天赋值越高技能威力越大', ['power'], (c) => {
    const iv = Number.isInteger(c.self.iv) ? c.self.iv : 31;
    c.power = Math.max(1, Math.floor((180 * iv) / 31));
    return true;
  });

  // ---- 共享 SE (871) ----
  def(871, '下N回合攻击伤害不低于保底值', ['afterAttack'], (c, a) => {
    return h.delayedAura(c, 871, a[0], {op: 'damageFloor', floor: a[1]}, c.self);
  });

  return defs;
}

