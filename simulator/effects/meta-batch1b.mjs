// Meta Top 20 Batch 1B skill SideEffects (战之狂热·英卡洛斯 3586, 圣光灵神 3311, 乔列尼德 3524).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {pickObservedStageKeys} from '../kernel/observed-reconcile.mjs';
import {clearStagesDetailed, copyStages} from '../kernel/stage-pipeline.mjs';
import {
  STAT_KEYS, applyOutgoingAmp, clearFoeStatUps, clearStageSign, hasStatUp, addStage, drainFrom, isBenchActive, registerShieldBreakHandler, breakShield,
} from './ops.mjs';
import {
  STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient,
  clearStatuses,
} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';
import {takeFoeUp, reverseFoeUp, clearSelfDown} from './conditional-stage.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';

export const META_BATCH1B_SHAPES = {
  // 战之狂热·英卡洛斯 (3586)
  511: 'cfp',
  970: 'i',
  922: 't',
  1336: 'tp',
  1017: '',
  1751: 'nncD',
  1337: 'cDD',
  // 圣光灵神 (3311)
  1774: '',
  1756: 'cDn',
  2611: '',
  2617: '',
  2618: '',
  2616: 'cDt',
  2615: 'tcD',
  2613: 'ffn',
  2621: 'd',
  2603: '',
  2614: '',
  2612: 'nn',
  1307: 'n',
  2620: '',
  523: 'vvvvvv',
  1128: 'n',
  2610: '',
  2468: '',
  // 乔列尼德 (3524)
  2329: '',
  2332: 't',
  2330: 'p',
  2171: 'n',
  2327: 'fD',
  872: 't',
  1234: 'n',
  1930: 'nnn',
  2337: 'nn',
  2331: '',
  1837: 'cDn',
  2334: 't',
  2333: 'np',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = idx => engineStatusFromClient(idx);
const NON_RESTRICTED_STATUS_IDS = STATUS_LISTS[176].names.map(name => eng(CLIENT_STATUS_NAMES.indexOf(name)));
// 2468 神诏之诀别 7 个前置技能的基础威力
const SHENTU_SKILL_POWERS = [90, 150, 0, 80, 150, 90, 160];

export function shentuLayers(fighter) {
  return Math.max(0, Math.min(7, fighter?.traitState?.['counter:shentu']?.n ?? 0));
}

export function shentuUnlockedLayers(fighter) {
  return Math.max(
    shentuLayers(fighter),
    Math.max(0, Math.min(7, fighter?.traitState?.['counter:shentuMax']?.n ?? 0)),
  );
}

export function gainShentuLayers(fighter, delta, log) {
  if (!fighter || !(delta > 0)) return 0;
  if (!fighter.traitState) fighter.traitState = {};
  const rec = fighter.traitState['counter:shentu'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  const before = rec.n ?? 0;
  rec.n = Math.min(7, before + delta);
  fighter.traitState['counter:shentu'] = rec;
  const gained = rec.n - before;
  const maxRec = fighter.traitState['counter:shentuMax'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  const prevMax = Math.max(maxRec.n ?? 0, before);
  maxRec.n = Math.min(7, Math.max(prevMax + gained, rec.n));
  fighter.traitState['counter:shentuMax'] = maxRec;
  if (gained > 0) log?.(`${fighter.name} 获得 ${gained} 层神途之熠（当前 ${rec.n} 层）`);
  return gained;
}

export function nimingLayers(fighter) {
  return Math.max(0, Math.min(5, fighter?.traitState?.['counter:niming']?.n ?? 0));
}

export function gainNimingLayers(fighter, delta, log) {
  if (!fighter || !(delta > 0)) return 0;
  if (!fighter.traitState) fighter.traitState = {};
  const rec = fighter.traitState['counter:niming'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  const before = rec.n ?? 0;
  rec.n = Math.min(5, before + delta);
  fighter.traitState['counter:niming'] = rec;
  const gained = rec.n - before;
  if (gained > 0) log?.(`${fighter.name} 获得 ${gained} 层逆命之威（当前 ${rec.n} 层）`);
  return gained;
}

export function huangguLayers(fighter) {
  return Math.max(0, Math.min(5, fighter?.traitState?.['counter:huanggu']?.n ?? 0));
}

export function gainHuangguLayers(target, delta, log) {
  if (!target || !(delta > 0)) return 0;
  if (!target.traitState) target.traitState = {};
  const rec = target.traitState['counter:huanggu'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  const before = rec.n ?? 0;
  rec.n = Math.min(5, before + delta);
  target.traitState['counter:huanggu'] = rec;
  const gained = rec.n - before;
  if (gained > 0) log?.(`${target.name} 被附加 ${gained} 层荒古之慑（当前 ${rec.n} 层）`);
  return gained;
}

/** Fired when shield hits 0 from > 0 (effect 1751, 1752, and 混沌地王莱茵哈特 1985). */
export function procShieldBreakAuras(fighter, foe, ctx) {
  if (!fighter) return false;
  let fired = false;
  // 混沌地王莱茵哈特 (3516) 魂印：护盾被击破附 1/3 粉伤 + 下次受攻-50%
  if (fighter.monsterId === 3516 && fighter.hp > 0 && (ctx.state?.boss ?? 0) === 0) {
    const dealt = (foe && foe.hp > 0)
      ? ctx.damage(foe, ctx.applyPink(foe, Math.floor(foe.maxHp / 3)), {channel: 'percent', source: fighter})
      : 0;
    fighter.effects.push({
      id: 1985, kind: 'turn', turns: null, hits: 1, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'incoming', kind: 'attack', pct: 50},
    });
    ctx.log?.(`${fighter.name} 护盾被击破，附加 ${dealt} 点百分比伤害且下次受攻减伤 50%`);
    fired = true;
  }
  if (!foe || foe.hp <= 0 || !fighter.effects?.length) return fired;
  const drainBreaks = fighter.effects.filter(e => !e.delay && e.spec?.op === 'onShieldBreakDrainPp');
  if (drainBreaks.length) {
    fighter.effects = fighter.effects.filter(e => e.spec?.op !== 'onShieldBreakDrainPp');
    for (const fx of drainBreaks) {
      const {removed: lost} = drainFrom({...ctx, self: fighter}, foe, fx.spec.drain, 'fixed');
      const avail = (foe.moves || []).filter(m => m.pp > 0);
      for (let i = 0; i < fx.spec.ppZero && avail.length; i++) {
        const j = Math.floor(ctx.random() * avail.length);
        avail.splice(j, 1)[0].pp = 0;
      }
      ctx.log?.(`${fighter.name} 护盾消失，吸取 ${lost} 体力并令对手随机 ${fx.spec.ppZero} 技能 PP 归零`);
      fired = true;
    }
  }
  const matching = fighter.effects.filter(e => !e.delay && e.spec?.op === 'onShieldBreak');
  if (!matching.length) return fired;
  fighter.effects = fighter.effects.filter(e => e.spec?.op !== 'onShieldBreak');
  for (const fx of matching) {
    const {fixed, chance, statusId} = fx.spec;
    if (fixed > 0) {
      const dealt = ctx.damage(foe, ctx.applyPink(foe, fixed), {channel: 'fixed', source: fighter});
      ctx.log(`${fighter.name} 的护盾消失，对 ${foe.name} 造成 ${dealt} 点固定伤害`);
      fired = true;
    }
    if (statusId != null && foe.hp > 0 && rollStatusChance(ctx, chance, {attacker: fighter, victim: foe})) {
      putStatus({...ctx, self: fighter, target: foe}, 'foe', statusId);
      fired = true;
    }
  }
  return fired;
}

registerShieldBreakHandler(procShieldBreakAuras);

export function buildMetaBatch1B(h, {clearedRound}) {
  const defs = new Map();
  const def = (id, label, hooks, apply, extra = {}) => defs.set(id, {hooks, label, apply, ...extra});

  // ---- 战之狂热·英卡洛斯 (3586) ----
  def(511, '概率威力翻倍，低血提升概率', ['power'], (c, a) => {
    const low = c.self.hp < c.self.maxHp / a[1];
    const chance = Math.min(100, a[0] + (low ? a[2] : 0));
    if (!roll(c, chance)) return false;
    c.power *= 2;
    c.log(`${c.self.name} 触发威力翻倍（概率 ${chance}%）`);
    return true;
  });

  def(970, '双倍反转对手能力提升，成功下回合先制+N，失败则消除', ['afterAttack'], (c, a) => {
    const got = reverseFoeUp({...c, h});
    if (Object.keys(got).length) {
      // Double the negative inversion: reverseFoeUp turned +v into -v; drop by another -v (clamped to -6)
      const extraVec = ['atk', 'def', 'spAtk', 'spDef', 'spd', 'accuracy'].map(k => -(got[k] ?? 0));
      h.applyStageVector(c, c.target, extraVec);
      c.self.nextPriority = (c.self.nextPriority ?? 0) + a[0];
      c.log(`${c.self.name} 双倍反转成功，下回合先制+${a[0]}`);
      return true;
    }
    if (clearFoeStatUps(c, c.target).changed) {
      c.log(`${c.target.name} 反转失败，能力提升被消除`);
      return true;
    }
    return false;
  });

  def(922, 'N回合内每回合结束后解除并反馈自身能力下降', ['afterAttack'], (c, a) => {
    h.grantTurn(c.self, 922, a[0], {spec: {op: 'turnEndReflectDown'}});
    h.announceTurn(c, c.self, 922, a[0]);
    return true;
  });

  def(1336, 'N回合内每次使用技能附加体力与攻击总和百分比伤害', ['afterAttack'], (c, a) => {
    h.grantTurn(c.self, 1336, a[0], {gate: 'skill', born: c.round, spec: {op: 'hpAtkPctDamage', pct: a[1]}});
    h.announceTurn(c, c.self, 1336, a[0]);
    return true;
  });

  def(1017, '消耗自身所有护盾值造成等量固定伤害', ['afterAttack'], (c) => {
    const amt = c.self.shield ?? 0;
    if (!(amt > 0)) return false;
    breakShield(c.self, c.target, c, { triggerBreak: false });
    const dealt = h.hurt(c, c.target, {fixed: amt}, 'fixed');
    c.log(`${c.self.name} 消耗全部 ${amt} 点护盾，造成 ${dealt} 点固定伤害`);
    procShieldBreakAuras(c.self, c.target, c);
    return dealt > 0;
  });

  def(1751, '获得护盾，护盾消失时造成固定伤害并概率异常', ['afterAttack'], (c, a) => {
    c.addShield(c.self, a[0]);
    c.self.effects.push({
      id: 1751, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true,
      spec: {op: 'onShieldBreak', fixed: a[1], chance: a[2], statusId: eng(a[3])},
    });
    return true;
  });

  def(1337, '高血概率异常，未触发则消除对手回合类效果', ['skillEffect'], (c, a) => {
    const triggered = c.self.hp > c.target.hp && rollStatusChance(c, a[0]) && putStatus(c, 'foe', eng(a[1]));
    if (triggered) return true;
    return clearedRound(c);
  });

  // ---- 圣光灵神 (3311) ----
  def(1774, '对手使用攻击技能时自身额外先制+1', ['priority'], (c) => {
    if (c.foeMove && [1, 2].includes(Number(c.foeMove.Category))) {
      c.priorityAdd += 1;
      return true;
    }
    return false;
  });

  def(1756, '消除回合类效果，成功概率异常，否则下N次对手属性技能无效', ['skillEffect'], (c, a) => {
    const {cleared, blocked} = c.clearRound(c.target);
    if (!cleared && !blocked) return false;
    if (cleared && rollStatusChance(c, a[0]) && putStatus(c, 'foe', eng(a[1]))) return true;
    h.grantTurn(c.self, 1756, null, {countBased: true, spec: {op: 'blockStatus', chance: 100, actsOn: 'foe', left: a[2]}});
    c.log(`${c.target.name} 下 ${a[2]} 次属性技能无效`);
    return true;
  });

  for (const id of [2611, 2617, 2618]) {
    def(id, '本场战斗首次生效时获得2层神途之熠', ['afterAttack'], (c) => {
      if (!c.self.traitState) c.self.traitState = {};
      const key = `once:${id}`;
      if (c.self.traitState[key]?.a === 1) return false;
      c.self.traitState[key] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      return gainShentuLayers(c.self, 2, c.log) > 0;
    });
  }

  def(2616, '概率异常，未触发则对手N回合内属性技能无效', ['afterAttack'], (c, a) => {
    if (rollStatusChance(c, a[0]) && putStatus(c, 'foe', eng(a[1]))) return true;
    h.grantTurn(c.self, 2616, a[2], {spec: {op: 'blockStatus', chance: 100, actsOn: 'foe'}});
    h.announceTurn(c, c.target, 2616, a[2]);
    return true;
  });

  def(2615, 'N回合概率闪避，对手攻击命中时令对手异常', ['afterAttack', 'trigger'], (c, a) => {
    if (c.hook !== 'trigger') {
      h.grantTurn(c.self, 2615, a[0], {spec: {op: 'evade', dodge: a[1], category: null, on: 'evadeFailed', id: 2615, args: a.slice()}});
      h.announceTurn(c, c.self, 2615, a[0]);
      return true;
    }
    return putStatus(c, 'foe', eng(a[2]));
  });

  def(2613, '回复1/N体力，低血翻倍，满血改为回复己方全体固定体力', ['afterAttack'], (c, a) => {
    if (c.self.hp >= c.self.maxHp) {
      let healedCount = 0;
      const side = c.side ?? c.state?.fighters?.indexOf(c.self);
      const team = side >= 0 ? c.state?.teams?.[side] : null;
      if (Array.isArray(team)) {
        for (const mate of team) {
          if (!mate || mate.hp <= 0) continue;
          const before = mate.hp;
          mate.hp = Math.min(mate.maxHp, mate.hp + a[2]);
          if (mate.hp > before) healedCount++;
        }
      }
      c.log(`${c.self.name} 体力已满，改为恢复己方全体 ${a[2]} 点体力${healedCount > 0 ? `（${healedCount} 只队友受益）` : ''}`);
      return true;
    }
    const mult = c.self.hp < c.self.maxHp / a[1] ? 2 : 1;
    const gained = h.skillHeal(c, c.self, Math.floor((c.self.maxHp / a[0]) * mult));
    c.log(`${c.self.name} 恢复 ${gained} 点体力`);
    return gained > 0;
  });

  def(2621, '全属性+N，任一方异常时翻倍并解除自身异常', ['afterAttack'], (c, a) => {
    const anyStatus = (c.self.statuses?.length ?? 0) > 0 || (c.target.statuses?.length ?? 0) > 0;
    const mult = anyStatus ? 2 : 1;
    let changed = h.buffAll(c, a[0] * mult, c.self);
    if (anyStatus && c.self.statuses?.length) {
      clearStatuses(c.self, c);
      c.log(`${c.self.name} 解除了自身全部异常状态`);
      changed = true;
    }
    return changed;
  });

  def(2603, '神灵系时技能转化为神灵系且无视对手先制', ['power'], () => true);

  def(2614, '造成的攻击伤害不低于180', [], () => true, {damageFloor: () => 180});

  def(2612, '消除双方能力提升与下降，每消除项附加固定伤害', ['afterAttack'], (c, a) => {
    let count = 0;
    const selfRes = clearStagesDetailed(c.self, 'both', { ignoreLock: false, trackClearedCount: false });
    count += selfRes.clearedKeys.length;
    const foeUp = clearFoeStatUps(c, c.target);
    count += foeUp.count;
    const foeDown = clearStagesDetailed(c.target, 'down', { ignoreLock: false, trackClearedCount: false });
    count += foeDown.clearedKeys.length;
    if (!count) return false;
    const fixed = Math.floor(count / Math.max(1, a[0])) * a[1];
    const dealt = fixed > 0 ? h.hurt(c, c.target, {fixed}, 'fixed') : 0;
    c.log(`消除双方共 ${count} 项能力变化，附加 ${dealt} 点固定伤害`);
    return true;
  });

  def(1307, '未击败对手则回复己方所有不在场精灵体力', ['afterAttack', 'unbeatenEnd'], (c, a) => {
    if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 1307, a, 'noko');
    if (c.target.hp <= 0) return false;
    let healedCount = 0;
    const side = c.side ?? c.state?.fighters?.indexOf(c.self);
    const team = side >= 0 ? c.state?.teams?.[side] : null;
    if (Array.isArray(team)) {
      for (const mate of team) {
        if (!isBenchActive(mate) || mate === c.self) continue;
        const before = mate.hp;
        mate.hp = Math.min(mate.maxHp, mate.hp + a[0]);
        if (mate.hp > before) healedCount++;
      }
    }
    c.log(`未击败对手，己方后排精灵恢复 ${a[0]} 点体力${healedCount > 0 ? `（${healedCount} 只队友受益）` : ''}`);
    return true;
  });

  def(2620, '击败对手时获得2层神途之熠', ['afterAttack'], (c) => {
    if (!(c.targetHpBefore > 0 && c.target.hp <= 0)) return false;
    return gainShentuLayers(c.self, 2, c.log) > 0;
  });

  def(523, '攻击结束时改变自身能力等级', ['afterAttack'], (c, a) => h.applyStageVector(c, c.self, a.slice(0, 6)));

  def(1128, '击败对手则令对手下N次攻击技能无效', ['afterAttack', 'unbeatenEnd'], (c, a) => {
    if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 1128, a, 'ko');
    if (!(c.targetHpBefore > 0 && c.target.hp <= 0)) return false;
    h.grantTurn(c.self, 1128, null, {countBased: true, spec: {op: 'blockAttack', chance: 100, actsOn: 'foe', left: a[0]}});
    c.log(`击败对手，对方下 ${a[0]} 次攻击技能无效`);
    return true;
  });

  def(2610, '储存神途之熠（上限7层，受致死伤害获1层）', ['power'], () => true);

  def(2468, '按神途之熠层数叠加7个前序技能25%威力与效果', ['priority', 'power', 'afterAttack'], (c) => {
    const layers = shentuUnlockedLayers(c.self);
    if (layers <= 0) return false;
    if (c.hook === 'priority') {
      // 4层 诛魔杀阵 (610 [1]): 遇到天敌时先制+1
      if (layers >= 4 && c.foeCounters === true) {
        c.priorityAdd += 1;
        return true;
      }
      return false;
    }
    if (c.hook === 'power') {
      let total = 0;
      for (let i = 0; i < Math.min(layers, SHENTU_SKILL_POWERS.length); i++) {
        total += SHENTU_SKILL_POWERS[i] * 0.25;
      }
      c.power = Math.floor(total);
      // 2层 圣世锋芒斩 (609 [7]): 若对手疲惫，技能威力翻倍
      const tiredId = eng(7);
      if (layers >= 2 && tiredId && (c.target?.statuses || []).some(s => s.id === tiredId)) {
        c.power *= 2;
      }
      return c.power > 0;
    }
    const grantImmuneRound = (turns) => {
      c.self.effects = (c.self.effects || []).filter(e => e.id !== 48);
      const created = c.createRound
        ? c.createRound(48, [turns])
        : {id: 48, kind: 'round', turns, hits: null, shield: null, bind: 'self'};
      c.self.effects.push(created);
      c.log(`${c.self.name} 获得 ${turns} 回合免疫异常状态`);
    };
    // 1层 辟邪斩 (48 [2], 33 []): 2回合免疫异常 + 消除对手能力提升
    if (layers >= 1) {
      grantImmuneRound(2);
      const upCount = STAT_KEYS.filter(k => (c.target.stages?.[k] ?? 0) > 0).length;
      if (clearStageSign(c.target, 'up')) {
        c.log(`${c.target.name} 的能力提升被清除`);
        if (upCount > 0) procStatUpClearedAuras(c.target, c.self, upCount, c);
      }
    }
    // 2层 圣世锋芒斩 (609 [7]): 已在 power 钩子结算（对手疲惫时威力翻倍）
    // 3层 神圣领域 (433 [3,1,0,0,0,1,1], 491 [2,50], 690 [3]): 3回合每回合攻/速/命+1 + 2回合减伤50% + 下3回合强消封属
    if (layers >= 3) {
      h.skillGate(c, 433, 3, {op: 'stageVec', vec: [1, 0, 0, 0, 1, 1]});
      h.grantTurn(c.self, 491, 2, {spec: {op: 'incoming', kind: 'attack', pct: 50}});
      h.delayedAura(c, 690, 3, {op: 'onStatUpClearedBlockStatusSkill', blockTurns: 2}, c.self);
    }
    // 4层 诛魔杀阵 (807 [], 776 [2], 610 [1]): 附加对手上次伤害等额固伤 + 下2回合攻击伤害翻倍（610 已在 priority 钩子结算）
    if (layers >= 4) {
      const lastAmt = c.target.lastDamageDealt ?? 0;
      if (lastAmt > 0 && c.target.hp > 0) {
        const n = h.hurt(c, c.target, {fixed: lastAmt}, 'fixed');
        c.log(`${c.target.name} 受到对手上次造成伤害等额的固定伤害 ${n} 点`);
      }
      h.delayedAura(c, 776, 2, {op: 'outgoingMul', a: 2, attacksOnly: true, extra: true}, c.self);
    }
    // 5层 光辉审判 (125 [2,250], 626 [1,1]): 2回合被攻击伤害上限250 + 随机1项能力+1
    if (layers >= 5) {
      h.grantTurn(c.self, 125, 2, {spec: {op: 'incoming', kind: 'attack', cap: 250}});
      const [pickedStat] = pickObservedStageKeys(c, c.self, STAT_KEYS, 1, 1);
      if (pickedStat) {
        addStage(c.self, pickedStat, 1);
        c.log(`${c.self.name} 的 1 项能力变化 +1`);
      }
    }
    // 6层 王凌盛世 (1124 [2,100], 48 [3]): 消回合成功则下2回合额外增伤100% + 3回合免疫异常
    if (layers >= 6) {
      if (clearedRound(c)) {
        h.delayedAura(c, 1124, 2, {op: 'outgoingMul', a: 2, attacksOnly: true, extra: true}, c.self);
      }
      grantImmuneRound(3);
    }
    // 7层 神诏之救赎 (679 [3], 523 [1,0,0,0,0,0], 1128 [1]): 3回合禁疗 + 攻击+1 + 击败令对手下1次攻击技无效
    if (layers >= 7) {
      h.grantTurn(c.target, 679, 3, {bind: 'foe', spec: {op: 'healBlock'}});
      h.applyStageVector(c, c.self, [1, 0, 0, 0, 0, 0]);
      if (c.targetHpBefore > 0 && c.target.hp <= 0) {
        h.grantTurn(c.self, 1128, null, {countBased: true, spec: {op: 'blockAttack', chance: 100, actsOn: 'foe', left: 1}});
        c.log('击败对手，对方下 1 次攻击技能无效');
      }
    }
    return true;
  });

  // ---- 乔列尼德 (3524) ----
  def(2329, '复制对手能力等级，总和增加获逆命之威，否则附加荒古之慑', ['afterAttack'], (c) => {
    const beforeSum = STAT_KEYS.reduce((s, k) => s + c.self.stages[k], 0);
    copyStages(c.target, c.self);
    const afterSum = STAT_KEYS.reduce((s, k) => s + c.self.stages[k], 0);
    c.log(`${c.self.name} 复制了 ${c.target.name} 的能力等级`);
    if (afterSum > beforeSum) {
      gainNimingLayers(c.self, 1, c.log);
    } else {
      const n = nimingLayers(c.self);
      if (n > 0) gainHuangguLayers(c.target, n, c.log);
    }
    return true;
  });

  def(2332, '解除自身异常状态，成功则下N回合对手无法主动切换精灵', ['afterAttack'], (c, a) => {
    if (!c.self.statuses?.length) return false;
    clearStatuses(c.self, c);
    c.log(`${c.self.name} 解除了自身全部异常状态`);
    h.delayedAura(c, 2332, a[0], {op: 'switchBlock'}, c.target);
    return true;
  });

  def(2330, '附加上回合双方所受固定伤害之和百分比伤害', ['afterAttack'], (c, a) => {
    const sum = (c.state?.prevRoundFixedDmg ?? 0);
    const amount = Math.floor((sum * a[0]) / 100);
    if (!(amount > 0)) return false;
    const dealt = h.applyPink(c, c.target, amount);
    c.log(`${c.target.name} 受到上回合固伤之和 ${a[0]}% 的 ${dealt} 点百分比伤害`);
    return dealt > 0;
  });

  def(2171, '自身每1级能力下降吸取固定体力，对手强化时翻倍', ['afterAttack'], (c, a) => {
    let downLevels = 0;
    for (const k of STAT_KEYS) if (c.self.stages[k] < 0) downLevels += -c.self.stages[k];
    if (!downLevels) return false;
    const foeHadUp = Boolean(c.foeHadStatUpBeforeSkill || hasStatUp(c.target));
    const mult = foeHadUp ? 2 : 1;
    const {removed, gained} = h.skillDrain(c, c.target, downLevels * a[0] * mult, 'fixed');
    h.logDrain(c, removed, gained);
    return removed > 0 || gained > 0;
  });

  def(2327, '无视对手能力提升，成功则吸取1/N体力且未满血令对手异常', ['afterAttack'], (c, a) => {
    if (!Boolean(c.foeHadStatUpBeforeSkill || hasStatUp(c.target))) return false;
    const {removed, gained} = h.skillDrain(c, c.target, Math.floor(c.target.maxHp / a[0]));
    h.logDrain(c, removed, gained);
    if (c.self.hp < c.self.maxHp) putStatus(c, 'foe', eng(a[1]));
    return true;
  });

  def(872, '吸取对手能力提升，成功则N回合内对手属性技能无效', ['afterAttack'], (c, a) => {
    const got = takeFoeUp({...c, h});
    const count = Object.keys(got).length;
    if (!count) return false;
    procStatUpClearedAuras(c.target, c.self, count, c);
    h.grantTurn(c.self, 872, a[0], {spec: {op: 'blockStatus', chance: 100, actsOn: 'foe'}});
    h.announceTurn(c, c.target, 872, a[0]);
    return true;
  });

  def(1234, '消除对手回合类效果，成功则对手全属性下降', ['skillEffect'], (c, a) => {
    if (!clearedRound(c)) return false;
    return h.buffAll(c, -a[0], c.target);
  });

  def(1930, '自身每有N级先制连击次数+M，最高连击K次', ['hitCount'], () => true, {
    hitCount: (args, _rand, prio = 0) => Math.min(args[2], 1 + Math.floor(Math.max(0, prio) / Math.max(1, args[0])) * args[1]),
  });

  def(2337, '造成攻击伤害高于N时随机附加M种非限制类异常', ['afterAttack'], (c, a) => {
    if (!(c.dealt > a[0])) return false;
    let applied = false;
    const picks = h.pickSome(NON_RESTRICTED_STATUS_IDS, Math.min(a[1], NON_RESTRICTED_STATUS_IDS.length), c.random);
    for (const sid of picks) applied = putStatus(c, 'foe', sid) || applied;
    return applied;
  });

  def(2331, '无视攻击免疫，成功则消除对手回合类效果', ['skillEffect'], (c) => {
    if (!c.ignoredAttackImmune) return false;
    return clearedRound(c);
  }, {ignoreAttackImmune: true});

  def(1837, '概率异常，未触发则令自身全属性下降', ['afterAttack'], (c, a) => {
    if (rollStatusChance(c, a[0]) && putStatus(c, 'foe', eng(a[1]))) return true;
    return h.buffAll(c, -a[2], c.self);
  });

  def(2334, '打出致命一击时下N回合免疫受到的攻击', ['afterAttack'], (c, a) => {
    if (!c.crit) return false;
    c.grantAttackImmune(c.self, {turns: a[0] + 1});
    return true;
  });

  def(2333, '击败对手按荒古之慑增上限并回满血，未击败则回已损体力百分比', ['afterAttack'], (c, a) => {
    if (c.targetHpBefore > 0 && c.target.hp <= 0) {
      const layers = huangguLayers(c.target);
      if (layers > 0) c.self.maxHp += layers * a[0];
      const gained = h.skillHeal(c, c.self, c.self.maxHp - c.self.hp);
      c.log(`${c.self.name} 击败对手，体力上限+${layers * a[0]} 并恢复 ${gained} 点体力`);
      return true;
    }
    const lost = c.self.maxHp - c.self.hp;
    const gained = h.skillHeal(c, c.self, Math.floor((lost * a[1]) / 100));
    c.log(`${c.self.name} 未击败对手，恢复已损失体力 ${a[1]}%（${gained} 点）`);
    return gained > 0;
  });

  return defs;
}

registerRule(RULE_CHANNELS.IGNORE_FOE_PRIORITY, 'b1:effect2603',
  ({ self, move }) => Boolean(move?.SideEffect?.includes(2603) && self?.type === 223),
  { priority: 20 });
