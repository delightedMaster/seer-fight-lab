// Meta Top 20 Batch 1A skill SideEffects (圣甲·盖亚 3056, 艾夏拉 3673, 伽玛星魂 3896, 柯尔霍德 3432 + shared Top 20 primitives).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {
  STAT_KEYS, applyOutgoingAmp, clearMoveSlotsPp, hasStatUp,
} from './ops.mjs';
import {
  STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient, reduceStatusTurns,
} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
import {takeFoeUp, clearSelfDown} from './conditional-stage.mjs';
import {peiteOnStatUpClearedOrStolen} from '../traits/meta-ops-b11b.mjs';

export const META_BATCH1_SHAPES = {
  // 圣甲·盖亚 (3056)
  859: 'f',
  826: 'n',
  901: 'vvvvvv',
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
  // 柯尔霍德 (3432)
  1231: 'cDf',
  871: 'tn',
  2001: 'cSt',
  2504: '',
  2578: '',
  2579: 'ncDcD',
  2577: 'DDn',
  2590: 'pp',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = idx => engineStatusFromClient(idx);
const RANDOM_STATUS_IDS = STATUS_LISTS[176].names.map(name => eng(CLIENT_STATUS_NAMES.indexOf(name)));

export function mirrorCount(fighter) {
  return Math.max(0, Math.min(4, fighter?.traitState?.['counter:mirror']?.n ?? 0));
}

export function grantImmuneStatusCharges(h, c, fighter, id, count) {
  if (!(count > 0)) return false;
  h.grantTurn(fighter, id, null, {spec: {op: 'immuneStatusCharges', left: count}});
  c.log(`${fighter.name} 免疫下 ${count} 次受到的异常状态`);
  return true;
}

export function grantMoonNight(h, c, target, owner, turns) {
  if (!(turns > 0)) return false;
  const existing = (target.effects || []).find(e => e.spec?.op === 'moonNight');
  if (existing) {
    existing.turns = Math.max(existing.turns ?? 0, turns);
    existing.spec.ownerId = owner.monsterId;
  } else {
    target.effects.push({
      id: 2579,
      kind: 'turn',
      turns,
      hits: null,
      shield: null,
      bind: 'target',
      spec: {op: 'moonNight', celestialKind: 'moon', ownerId: owner.monsterId},
    });
  }
  c.log(`${target.name} 被附加 ${turns} 回合没夜之月`);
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
  // 逆魂·佩特菲德进阶 (4163 / 1690): 能力提升被消除或吸取则 100% 石化，未触发则消对手回合 + 1/3 护盾
  if (peiteOnStatUpClearedOrStolen(victim, attacker, clearedCount, ctx)) {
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

export function buildMetaBatch1(h, {clearedRound}) {
  const defs = new Map();
  const def = (id, label, hooks, apply) => defs.set(id, {hooks, label, apply});

  // ---- 圣甲·盖亚 (3056) ----
  def(859, '吸取能力提升，成功则扣减最大体力百分比', ['afterAttack'], (c, a) => {
    const got = takeFoeUp({...c, h});
    const removedCount = Object.keys(got).length;
    if (!removedCount) return false;
    procStatUpClearedAuras(c.target, c.self, removedCount, c);
    const n = h.applyPink(c, c.target, c.target.maxHp / a[0]);
    c.log(`${c.target.name} 失去 ${n} 点体力`);
    return true;
  });

  def(826, '击败对手时为下只出战精灵随机附加异常', ['afterAttack'], (c, a) => {
    if (!(c.targetHpBefore > 0 && c.target.hp <= 0)) return false;
    const count = Math.max(1, Math.min(RANDOM_STATUS_IDS.length, a[0]));
    const picks = h.pickSome(RANDOM_STATUS_IDS, count, c.random);
    if (c.state) {
      if (!c.state.pendingNextEntryStatuses) c.state.pendingNextEntryStatuses = [];
      c.state.pendingNextEntryStatuses.push({targetSide: 1 - c.side, statusIds: picks});
    }
    const names = picks.map(id => STATUS_DEFS[id]?.name ?? `异常${id}`).join('、');
    c.log(`击败对手，对方下只出战精灵将陷入${names}（单挑对局已结束）`);
    return true;
  });

  def(901, '消除回合类效果，成功则提升自身能力', ['skillEffect'], (c, a) => {
    if (!clearedRound(c)) return false;
    return h.applyStageVector(c, c.self, a.slice(0, 6));
  });

  // ---- 艾夏拉 (3673) & 共享高复用原语 ----
  def(928, '消除回合类效果，成功则免疫下N次异常', ['skillEffect'], (c, a) => {
    if (!clearedRound(c)) return false;
    return grantImmuneStatusCharges(h, c, c.self, 928, a[0]);
  });

  def(1440, '免疫下N次受到的异常状态', ['afterAttack'], (c, a) => {
    return grantImmuneStatusCharges(h, c, c.self, 1440, a[0]);
  });

  def(1700, '解除自身能力下降，成功则免疫下N次异常', ['afterAttack'], (c, a) => {
    const got = clearSelfDown({...c, h});
    if (!Object.keys(got).length) return false;
    return grantImmuneStatusCharges(h, c, c.self, 1700, a[0]);
  });

  def(710, '解除自身能力下降，成功则N回合免疫能力下降', ['afterAttack'], (c, a) => {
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

  // ---- 柯尔霍德 (3432) ----
  def(1231, '概率异常，未触发则附加最大体力百分比伤害', ['afterAttack'], (c, a) => {
    if (rollStatusChance(c, a[0]) && putStatus(c, 'foe', eng(a[1]))) return true;
    const n = h.applyPink(c, c.target, c.target.maxHp / a[2]);
    c.log(`${c.target.name} 受到 ${n} 点百分比伤害`);
    return n > 0;
  });

  def(871, '下N回合攻击伤害不低于保底值', ['afterAttack'], (c, a) => {
    return h.delayedAura(c, 871, a[0], {op: 'damageFloor', floor: a[1]}, c.self);
  });

  def(2001, '对手强化时消除回合类效果并概率附加指定回合异常', ['skillEffect'], (c, a) => {
    if (!hasStatUp(c.target)) return false;
    clearedRound(c);
    if (!rollStatusChance(c, a[0])) return false;
    return putStatus(c, 'foe', eng(a[1]), a[2]);
  });

  def(2504, '无视对手正先制，命中后本次在场失效', ['afterAttack'], (c) => {
    if (!c.self.traitState) c.self.traitState = {};
    c.self.traitState['used:2504'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
    return true;
  });

  def(2578, '将对方的月类星体转移至己方', ['afterAttack'], (c) => {
    const moons = (c.target.effects || []).filter(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.celestialKind === 'moon');
    if (!moons.length) return false;
    c.target.effects = c.target.effects.filter(e => !moons.includes(e));
    for (const moon of moons) {
      c.self.effects.push({...moon, bind: 'self', spec: {...moon.spec}});
    }
    c.log(`${c.self.name} 将对方的月类星体转移至己方`);
    return true;
  });

  def(2579, '双方异常回合减N并触发异常或没夜之月', ['afterAttack'], (c, a) => {
    const endCtx = {damage: c.damage, random: c.random, log: c.log, canStage: c.canStage};
    const selfReduced = reduceStatusTurns(c.self, a[0], endCtx);
    const foeReduced = reduceStatusTurns(c.target, a[0], endCtx);
    let applied = false;
    if (selfReduced && rollStatusChance(c, a[1])) applied = putStatus(c, 'foe', eng(a[2])) || applied;
    if (foeReduced && rollStatusChance(c, a[3])) applied = putStatus(c, 'foe', eng(a[4])) || applied;
    if (!selfReduced && !foeReduced) {
      const turns = 1 + mirrorCount(c.self);
      applied = grantMoonNight(h, c, c.target, c.self, turns) || applied;
    }
    return selfReduced || foeReduced || applied;
  });

  def(2577, '对手处于指定状态时监控另一状态结束归零体力', ['afterAttack'], (c, a) => {
    const reqId = eng(a[0]);
    const watchId = eng(a[1]);
    if (!(c.target.statuses || []).some(s => s.id === reqId)) return false;
    h.grantTurn(c.target, 2577, 5, {spec: {op: 'statusExpireKill', statusId: watchId, targetHp: a[2]}});
    c.log(`${c.target.name} 在 5 回合内若${STATUS_DEFS[watchId]?.name}结束，体力值将归 ${a[2]}`);
    return true;
  });

  def(2590, '按弥沦之镜吸取对手体力并等比增伤', ['outgoing', 'afterAttack'], (c, a) => {
    const pct = a[0] + mirrorCount(c.self) * a[1];
    if (c.hook === 'outgoing') {
      return applyOutgoingAmp(c, pct, {extra: true});
    }
    const amount = Math.floor((c.target.maxHp * pct) / 100);
    const {removed, gained} = h.skillDrain(c, c.target, amount);
    h.logDrain(c, removed, gained);
    return removed > 0 || gained > 0;
  });

  return defs;
}

registerRule(RULE_CHANNELS.IGNORE_FOE_PRIORITY, 'b1:effect2504',
  ({ self, move, foePriority }) => Boolean(move?.SideEffect?.includes(2504) && !self?.traitState?.['used:2504']?.a && foePriority > 0),
  { priority: 10 });
