// Meta Top 20 Batch 1 soul primitives & predicates (圣甲·盖亚 410, 艾夏拉 959, 伽玛星魂 1959, 柯尔霍德 2150).
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';
import {clearStageSign, applyChanneledDamage, clearMoveSlotsPp, addStage, STAT_KEYS} from '../effects/ops.mjs';
import {registerStayStateKeys} from './spirit-helpers.mjs';

registerStayStateKeys(['qiao:clearRoundAtk', 'qiao:lastCat', 'mark:qiaoFirst', 'mark:qiaoSamePrio']);
import {STATUS_DEFS, applyStatus, applyStatusResult, hasOverclock, hasStatusImmunity} from '../statuses.mjs';
import {mirrorCount} from '../effects/meta-batch1.mjs';
import {shentuLayers, nimingLayers, gainNimingLayers, gainHuangguLayers} from '../effects/meta-batch1b.mjs';

export const META_PASSIVE_OPS = new Set([
  'gammaCritGuardPassive',
  'korhodeMirrorPassive',
  'inkalosTypeCapPassive',
  'qiaolienideNimingPassive',
]);

function ensureState(fighter) {
  if (!fighter.traitState) fighter.traitState = {};
  return fighter.traitState;
}

function addMirrorProgress(fighter, points, log) {
  if (!(points > 0)) return 0;
  const st = ensureState(fighter);
  const pool = st['counter:mirrorPool'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  const mir = st['counter:mirror'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  pool.n = (pool.n ?? 0) + Math.floor(points);
  let gained = 0;
  while (pool.n >= 500 && (mir.n ?? 0) < 4) {
    pool.n -= 500;
    mir.n = (mir.n ?? 0) + 1;
    gained++;
  }
  st['counter:mirrorPool'] = pool;
  st['counter:mirror'] = mir;
  if (gained > 0) log?.(`${fighter.name} 获得 ${gained} 面弥沦之镜（当前 ${mir.n} 面）`);
  return gained;
}

/** Check if fighter has active 伽玛星魂 crit guard (blocks first crit + passive statDown immunity until triggered). */
export function hasGammaCritGuard(fighter) {
  return fighter?.traitState?.['gamma:critGuard']?.a === 1;
}

/** Triggered by engine.mjs when 伽玛星魂 blocks its first incoming crit. */
export function consumeGammaCritGuard(target, log, random) {
  if (!hasGammaCritGuard(target)) return false;
  target.traitState['gamma:critGuard'].a = 0;
  const hadStatus = (target.statuses?.length ?? 0) > 0;
  target.statuses = [];
  if (hadStatus) log?.(`${target.name} 抵挡致命一击并解除了自身全部异常状态`);
  applyStatus(target, 26, 3, log, undefined, false, random, {convert: true});
  return true;
}

/** 神途之熠 (effectDes 597)：持有神途之熠且系别为神灵系（223）。 */
export function isShentuDivine(fighter) {
  return Boolean(fighter) && fighter.hp > 0 && fighter.type === 223 && shentuLayers(fighter) > 0;
}

/** 神途之熠 (597)：自身为神灵系时，双方无法主动切换精灵。 */
export function shentuSwitchLock(state) {
  return Boolean(state?.fighters?.some(f => isShentuDivine(f)));
}

/** 乔列尼德 (2005)：每存活3只，下1次被致命一击命中时消除自身回合类效果并抵挡之。 */
export function hasQiaoCritGuard(fighter) {
  return (fighter?.traitState?.['qiao:critGuard']?.n ?? 0) > 0;
}

export function consumeQiaoCritGuard(target, log, clearRound) {
  const rec = target?.traitState?.['qiao:critGuard'];
  if (!(rec?.n > 0)) return false;
  rec.n -= 1;
  const r = typeof clearRound === 'function' ? clearRound(target) : null;
  log?.(`${target.name} 被致命一击命中，消除自身回合类效果${r?.cleared ? `（${r.cleared} 个）` : ''}并抵挡之（剩余 ${rec.n} 次）`);
  return true;
}

/** 乔列尼德 (2005)：衍化类异常（控制类、结束后转化）——冰封/焚烬/诅咒/感染/空定。 */
export function isEvolvingStatusDef(def) {
  return Boolean(def) && def.tab === 1 && def.control === true && ['ice', 'ash', 'curse', 'infect', 'kongding'].includes(def.onEnd);
}

/** Effective stage with 弥沦之镜 (柯尔霍德 2150) and 逆命之威 (乔列尼德 2005). */
export function mirrorEffectiveStage(fighter, foe, key, rawStage) {
  if (!fighter) return rawStage;
  let stage = rawStage;
  // 逆命之威：自身的能力下降效果视为能力提升效果，提升等级至少为当前层数
  const niming = nimingLayers(fighter);
  if (niming > 0 && stage < 0) {
    stage = Math.min(6, Math.max(-stage, niming));
  }
  if (!foe) return stage;
  const mirrors = mirrorCount(fighter);
  if (mirrors <= 0) return stage;
  const foeStage = foe.stages?.[key] ?? 0;
  if (!(stage < foeStage)) return stage;
  return Math.min(6, Math.max(stage, Math.max(mirrors, Math.max(0, foeStage))));
}

export function installMetaPredicates(PREDICATES) {
  Object.assign(PREDICATES, {
    minLevel(node, ctx) {
      return (ctx.self?.level ?? 100) >= node.level;
    },
    hasOverclock(_node, ctx) {
      return hasOverclock(ctx.self);
    },
  });
}

export function validateMetaPredicate(node) {
  if (node?.op === 'minLevel' && (!Number.isInteger(node.level) || node.level < 1)) {
    throw Error('等级条件无效');
  }
}

export function installMetaPrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    gammaCritGuardPassive() { return false; },
    korhodeMirrorPassive() { return false; },
    inkalosTypeCapPassive() { return false; },
    qiaolienideNimingPassive() { return false; },

    // 战之狂热·英卡洛斯 (879) 受击反制：<280 随机3项+1+对手随机1技能PP归零；>280 对手随机3项-1+下回合减伤50%
    inkalosHitCounter(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const dealt = ctx.dealt ?? 0;
      const pool = STAT_KEYS.slice();
      const pick3 = [];
      for (let i = 0; i < 3 && pool.length; i++) {
        const j = Math.floor(ctx.random() * pool.length);
        pick3.push(pool.splice(j, 1)[0]);
      }
      if (dealt < 280) {
        for (const k of pick3) addStage(ctx.self, k, 1);
        const avail = (ctx.foe.moves || []).filter(m => m.pp > 0);
        if (avail.length) {
          const pickMove = avail[Math.floor(ctx.random() * avail.length)];
          clearMoveSlotsPp(ctx.foe, [pickMove], ctx);
        }
        ctx.log(`${ctx.self.name} 受击低于 280，随机 3 项属性+1 且使对手随机 1 项技能 PP 归零`);
        return true;
      }
      if (dealt > 280) {
        for (const k of pick3) {
          if (ctx.canStage?.(ctx.foe, -1) !== false) addStage(ctx.foe, k, -1);
        }
        ctx.self.effects.push({
          id: 879, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', delay: true, origin: 'soul',
          spec: {op: 'incoming', kind: 'attack', pct: 50},
        });
        ctx.log(`${ctx.self.name} 受击高于 280，对手随机 3 项属性-1 且下回合自身受到攻击伤害减少 50%`);
        return true;
      }
      return false;
    },

    // 战之狂热·英卡洛斯 (879) 出场进入战之狂热形态：伤害抗性（固伤/百分比/暴击伤害减免）额外提高 15%
    inkalosFrenzyEntry(node, ctx) {
      if (ctx.approx) return false;
      const st = ensureState(ctx.self);
      const pct = node.pct ?? 15;
      st['resist:extraPct'] = {k: 'counter', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0, n: pct};
      ctx.log(`${ctx.self.name} 进入战之狂热形态，伤害抗性减免额外提高 ${pct}%`);
      return true;
    },

    // 战之狂热·英卡洛斯 (879) 圣战祝福（effectDes 100，每场 1 次）：自身死亡时恢复最大体力的1/2并造成等量百分比伤害，同时消除对手能力提升状态和回合类效果
    inkalosHolyBlessing(_node, ctx) {
      if (ctx.approx || ctx.self.hp > 0) return false;
      const st = ensureState(ctx.self);
      if (st['once:inkalosBlessing']?.a === 1) return false;
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      st['once:inkalosBlessing'] = {k: 'mark', a: 1, p: 0, l: 1, b: roundNum, e: 0};
      const amount = Math.max(1, Math.floor(ctx.self.maxHp / 2));
      ctx.self.hp = amount;
      ctx.log(`${ctx.self.name} 死亡时得到圣战祝福，恢复最大体力的 1/2（${amount}）`);
      if (ctx.foe && ctx.foe.hp > 0) {
        const dealt = applyChanneledDamage(ctx, ctx.foe, amount, 'percent');
        const up = clearStageSign(ctx.foe, 'up');
        ctx.clearRound?.(ctx.foe);
        ctx.log(`${ctx.self.name} 圣战祝福对 ${ctx.foe.name} 造成 ${dealt} 点百分比伤害${up ? '，消除其能力提升' : ''}并消除其回合类效果`);
      }
      return true;
    },

    // 圣光灵神 (638) 攻击结束附加自身上次受到攻击伤害一半的固定伤害
    lingshenHalfLastHit(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const last = ctx.self.lastAttackTaken ?? 0;
      const fixed = Math.floor(last / 2);
      if (!(fixed > 0)) return false;
      const dealt = applyChanneledDamage(ctx, ctx.foe, fixed, 'fixed');
      ctx.log(`${ctx.self.name} 魂印附加上次受击伤害一半的 ${dealt} 点固定伤害`);
      return dealt > 0;
    },

    // 圣光灵神 (638) 首次死亡复活 + 消强消回合（成功获1次免控）+ 2回合威力翻倍 + 神途之熠转神灵系
    lingshenRebirth(_node, ctx) {
      if (ctx.approx || ctx.self.hp > 0) return false;
      const st = ensureState(ctx.self);
      if (st['once:lingshenRebirth']?.a === 1) return false;
      st['once:lingshenRebirth'] = {k: 'mark', a: 1, p: 0, l: 1, b: ctx.state?.round ?? 0, e: 0};
      ctx.self.hp = ctx.self.maxHp;
      for (const sl of ctx.self.moves || []) {
        if (sl.maxPp != null) sl.pp = sl.maxPp;
      }
      ctx.log(`${ctx.self.name} 首次死亡复活，恢复全部体力（${ctx.self.hp}）与全部技能 PP`);
      let cleared = false;
      if (ctx.foe && ctx.foe.hp > 0) {
        const up = clearStageSign(ctx.foe, 'up');
        const r = ctx.clearRound ? ctx.clearRound(ctx.foe) : {cleared: 0, blocked: false};
        cleared = up || (!r.blocked && r.cleared > 0);
      }
      if (cleared) {
        ctx.self.effects.push({
          id: 638, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true, origin: 'soul',
          spec: {op: 'immuneStatusCharges', left: 1},
        });
        ctx.log(`${ctx.self.name} 消除成功，获得免疫下 1 次异常状态`);
      }
      // 2 回合内所有技能威力翻倍
      st['buff:lingshenPower2'] = {k: 'turns', a: 1, p: 0, l: 2, b: ctx.state?.round ?? 0, e: 0};
      // 若持有神途之熠，解除异常并变身神灵系（type 223）
      if (shentuLayers(ctx.self) > 0) {
        ctx.self.statuses = [];
        if (ctx.self.baseType == null) ctx.self.baseType = ctx.self.type;
        ctx.self.type = 223;
        ctx.log(`${ctx.self.name} 携带神途之熠重生，解除异常并转化为神灵系`);
      }
      return true;
    },

    lingshenPowerBoost(_node, ctx) {
      const rec = ctx.self.traitState?.['buff:lingshenPower2'];
      if (rec?.a === 1 && rec.l > 0) {
        ctx.power = (ctx.power ?? 0) * 2;
        return true;
      }
      return false;
    },

    // 乔列尼德 (2005) 登场效果（按己方存活/阵亡精灵数，1v1默认1活0死，兼容6v6传入）
    qiaolienideEntry(_node, ctx) {
      if (ctx.approx) return false;
      const alive = ctx.self.teamAlive ?? 1;
      const dead = ctx.self.teamDead ?? 0;
      if (alive > 0) ctx.addShield(ctx.self, alive * 100);
      const st = ensureState(ctx.self);
      const critCharges = Math.floor(alive / 2);
      if (critCharges > 0) {
        ctx.grantMustCrit?.(ctx.self, {hits: critCharges});
        st['qiao:clearRoundAtk'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: critCharges};
      }
      if (dead > 0) {
        st['qiao:deadBonusPct'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: dead * 10};
      }
      const extraHuanggu = Math.floor(dead / 3);
      if (extraHuanggu > 0) {
        st['qiao:extraHuanggu'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: extraHuanggu};
      }
      // 每存活3只：下1次被致命一击命中时消除自身回合类效果并抵挡之
      const critGuard = Math.floor(alive / 3);
      if (critGuard > 0) st['qiao:critGuard'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: critGuard};
      else delete st['qiao:critGuard'];
      // 每阵亡2只：下1次被攻击时当回合受到的非真实伤害减半
      const halfCharges = Math.floor(dead / 2);
      if (halfCharges > 0) st['qiao:halfCharges'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: halfCharges};
      else delete st['qiao:halfCharges'];
      // 每满足2项（六档登场条款中计数≥1者）：下1次进入衍化类异常状态后结束之
      const satisfied = Math.min(3, Math.max(0, alive)) + Math.min(3, Math.max(0, dead));
      const evoCharges = Math.floor(satisfied / 2);
      if (evoCharges > 0) st['qiao:endEvolve'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: evoCharges};
      else delete st['qiao:endEvolve'];
      return true;
    },

    // 乔列尼德 (2005) 每阵亡2只：下1次被攻击时（消耗 1 次）当回合受到的红伤减半
    qiaolienideIncoming(_node, ctx) {
      const st = ctx.self.traitState;
      if (!st) return false;
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      if (st['qiao:halfRound']?.b === roundNum) {
        ctx.incomingMul *= 0.5;
        return true;
      }
      if (ctx.approx || !(st['qiao:halfCharges']?.n > 0)) return false;
      st['qiao:halfCharges'].n -= 1;
      st['qiao:halfRound'] = {k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0};
      ctx.incomingMul *= 0.5;
      ctx.log(`${ctx.self.name} 被攻击，当回合受到的非真实伤害减半`);
      return true;
    },

    // 乔列尼德 (2005) 减半回合内的固伤/百分比等非真实伤害同样减半
    qiaolienideModifyDamage(_node, ctx) {
      if (ctx.channel === 'trueDamage') return false;
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      if (ctx.self.traitState?.['qiao:halfRound']?.b !== roundNum) return false;
      ctx.incomingMul *= 0.5;
      return true;
    },

    // 乔列尼德 (2005) 回合开始：按所选技能类型与上次是否相同执行不同分支
    qiaolienideTurnStart(_node, ctx) {
      if (ctx.approx) return false;
      const move = ctx.selectedMove;
      if (!move || move.item || move.switch != null) return false;
      const st = ensureState(ctx.self);
      const cat = Number(move.Category) === 4 ? 4 : 1;
      const prevCat = st['qiao:lastCat']?.n ?? null;
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      if (prevCat == null) {
        st['mark:qiaoFirst'] = {k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0};
      } else if (prevCat === cat) {
        for (const slot of ctx.self.moves || []) slot.pp = Math.min(slot.maxPp, slot.pp + 1);
        st['mark:qiaoSamePrio'] = {k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0};
        ctx.log(`${ctx.self.name} 与上次技能类型相同，全技能 PP+1 且当回合先制+1`);
      } else {
        const gained = ctx.heal(ctx.self, Math.floor(ctx.self.maxHp / 3));
        st['qiao:diffPink'] = {k: 'counter', a: 1, p: 0, l: 0, b: roundNum, e: 0, n: gained};
        ctx.log(`${ctx.self.name} 与上次技能类型不同，恢复 ${gained} 点体力`);
      }
      return true;
    },

    qiaolienidePrio(_node, ctx) {
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      if (ctx.self.traitState?.['mark:qiaoSamePrio']?.b === roundNum) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    qiaolienideOutgoing(_node, ctx) {
      const pct = ctx.self.traitState?.['qiao:deadBonusPct']?.n ?? 0;
      if (pct > 0) {
        ctx.outgoingMul *= (100 + pct) / 100;
        return true;
      }
      return false;
    },

    qiaolienideBeforeSkill(_node, ctx) {
      if (ctx.approx || !ctx.move) return false;
      const st = ensureState(ctx.self);
      st['qiao:lastCat'] = {k: 'counter', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0, n: Number(ctx.move.Category) === 4 ? 4 : 1};
      const clearAtk = st['qiao:clearRoundAtk'];
      if (clearAtk?.n > 0 && [1, 2].includes(Number(ctx.move.Category)) && ctx.foe?.hp > 0) {
        clearAtk.n -= 1;
        ctx.clearRound(ctx.foe);
      }
      return true;
    },

    qiaolienideAfterSelfSkill(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureState(ctx.self);
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      const diff = st['qiao:diffPink'];
      if (diff && diff.b === roundNum && diff.n > 0 && ctx.foe?.hp > 0) {
        const dealt = applyChanneledDamage(ctx, ctx.foe, diff.n, 'percent');
        ctx.log(`${ctx.self.name} 行动后附加恢复量等额的 ${dealt} 点百分比伤害`);
        diff.n = 0;
      }
      if (st['mark:qiaoFirst']?.b !== roundNum && ctx.foe?.hp > 0) {
        const add = 1 + (st['qiao:extraHuanggu']?.n ?? 0);
        gainHuangguLayers(ctx.foe, add, ctx.log);
      }
      return true;
    },

    qiaolienideAfterFoeAction(_node, ctx) {
      if (ctx.approx) return false;
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      const mark = ctx.self.traitState?.['mark:qiaoFirst'];
      if (mark?.a === 1 && mark.b === roundNum) {
        mark.a = 0;
        gainNimingLayers(ctx.self, 1, ctx.log);
        return true;
      }
      return false;
    },

    // 圣甲·盖亚 (410): 死亡时反弹当回合所受技能伤害的真伤，若击杀对手则恢复 1 点体力
    gaiaDeathReflect(_node, ctx) {
      if (ctx.approx) return false;
      const self = ctx.self;
      const foe = ctx.foe;
      if (self.hp > 0 || (self.level ?? 100) < 100 || !foe || foe.hp <= 0) return false;
      // 原文「自身于战斗阶段内受到致死伤害且死亡时」：回合开始/回合结束阶段的死亡不触发
      if (ctx.state && ctx.state.inBattlePhase === false) return false;
      // 战斗阶段行动中按时点一览 §5.1 (L380) 延后至「机盖弹伤」节点（晚于行动后/行动结束时、早于死亡结算时点），
      // 避免攻击方后续 afterAttack 固伤在机盖回 1 血后错误补刀。
      if (ctx.state?._deferGaiaReflect) {
        ctx.state._pendingGaiaReflect ??= [];
        if (!ctx.state._pendingGaiaReflect.includes(self)) ctx.state._pendingGaiaReflect.push(self);
        return false;
      }
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      const dmg = self.roundSkillDmg?.r === roundNum ? self.roundSkillDmg.n : (self.roundDmg?.r === roundNum ? self.roundDmg.n : 0);
      if (!(dmg > 0)) return false;
      const dealt = applyChanneledDamage(ctx, foe, dmg, 'trueDamage');
      ctx.log(`${self.name} 死亡反击，附加 ${dealt} 点真实伤害`);
      if (foe.hp <= 0) {
        self.hp = 1;
        ctx.log(`${self.name} 反击击败对手，主动恢复 1 点体力`);
      }
      return true;
    },

    // 艾夏拉 (959) 常之惩：死亡回合战斗阶段末消除对手回合类效果和能力提升，消除任一项成功则令对手睡眠
    aishalaDeathPunish(_node, ctx) {
      if (ctx.approx || ctx.self.hp > 0) return false;
      const st = ensureState(ctx.self);
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      if (st['aishala:deathPunished']?.b === roundNum) return false;
      st['aishala:deathPunished'] = {k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0};
      const foe = ctx.foe;
      if (!foe || foe.hp <= 0) return false;
      const r = ctx.clearRound ? ctx.clearRound(foe) : {cleared: 0, blocked: false};
      const clearedRound = !r.blocked && r.cleared > 0;
      const clearedUp = clearStageSign(foe, 'up');
      if (clearedRound) ctx.log(`${foe.name} 的 ${r.cleared} 个回合类效果被消除`);
      if (clearedUp) ctx.log(`${foe.name} 的能力提升被清除`);
      if (!clearedRound && !clearedUp) return false;
      return PRIMITIVES.inflict({op: 'inflict', target: 'foe', status: '睡眠', chance: 100}, ctx);
    },

    // 伽玛星魂 (1959) 登场武装首次暴击抵挡+免弱
    gammaArmEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureState(ctx.self);
      st['gamma:critGuard'] = {k: 'mark', a: 1, p: 0, l: 1, b: ctx.state?.round ?? 0, e: 0};
      return true;
    },

    // 伽玛星魂 (1959) 超频锁血：保留1点体力并解除超频外所有异常
    gammaOverclockEndure(_node, ctx) {
      if (ctx.approx || !hasOverclock(ctx.self)) return false;
      ctx.surviveKeep = Math.max(ctx.surviveKeep ?? 0, 1);
      const before = ctx.self.statuses?.length ?? 0;
      ctx.self.statuses = (ctx.self.statuses || []).filter(s => s.id === 26);
      if (ctx.self.statuses.length !== before) {
        ctx.log(`${ctx.self.name} 处于超频，保留 1 点体力并解除了超频外的异常状态`);
      }
      return true;
    },

    // 伽玛星魂 (1959) 体力低于对手时攻击附加双方体力差 70% 真伤
    gammaHpDiffTrue(node, ctx) {
      if (ctx.approx) return false;
      const diff = Math.abs((ctx.self?.hp ?? 0) - (ctx.foe?.hp ?? 0));
      const amount = Math.floor((diff * (node.pct ?? 70)) / 100);
      if (!(amount > 0) || !ctx.foe || ctx.foe.hp <= 0) return false;
      const dealt = applyChanneledDamage(ctx, ctx.foe, amount, 'trueDamage');
      ctx.log(`${ctx.self.name} 附加双方体力差 ${node.pct ?? 70}% 的 ${dealt} 点真实伤害`);
      return dealt > 0;
    },

    // 伽玛星魂 (1959) 无法主动切换精灵时重触发登场并转移自身异常
    gammaSwitchLockTrigger(_node, ctx) {
      if (ctx.approx) return false;
      const locked = (ctx.self.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'switchBlock' && e.spec?.actsOn !== 'foe')
        || (ctx.foe?.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'switchBlock' && e.spec?.actsOn === 'foe')
        || (ctx.self.statuses || []).some(s => s.id === 17 || s.id === 38);
      if (!locked) return false;
      PRIMITIVES.gammaArmEntry(_node, ctx);
      const own = [...(ctx.self.statuses || [])];
      if (own.length) {
        for (const s of own) {
          if (STATUS_DEFS[s.id]) PRIMITIVES.inflict({op: 'inflict', target: 'foe', status: STATUS_DEFS[s.id].name, chance: 100}, ctx);
        }
        ctx.self.statuses = [];
        ctx.log(`${ctx.self.name} 无法切换精灵，重触发登场效果并转移解除了自身异常状态`);
      }
      return true;
    },

    // 柯尔霍德 (2150) 受伤按占当前体力百分比减伤（上限50%），累计减伤每500获1面弥沦之镜
    korhodeIncomingReduce(_node, ctx) {
      if (ctx.approx) return false;
      const base = ctx.incoming ?? ctx.incomingBase ?? ctx.strikeDamage ?? 0;
      const hp = Math.max(1, ctx.self.hp);
      if (!(base > 0)) return false;
      const pct = Math.min(50, Math.floor((base * 100) / hp));
      if (pct <= 0) return false;
      ctx.incomingMul *= (100 - pct) / 100;
      const reduced = Math.floor((base * pct) / 100);
      ctx.log(`${ctx.self.name} 魂印减伤 ${pct}%（减少 ${reduced} 点）`);
      addMirrorProgress(ctx.self, reduced, ctx.log);
      return true;
    },

    // 柯尔霍德 (2150) 造伤按占自身体力百分比回血（上限50%），累计回血每500获1面弥沦之镜
    korhodeOutgoingHeal(_node, ctx) {
      if (ctx.approx) return false;
      const dealt = ctx.dealt ?? 0;
      const hp = Math.max(1, ctx.self.hp);
      if (!(dealt > 0)) return false;
      const pct = Math.min(50, Math.floor((dealt * 100) / hp));
      if (pct <= 0) return false;
      const amount = Math.floor((dealt * pct) / 100);
      const gained = ctx.heal(ctx.self, amount);
      if (gained > 0) {
        ctx.log(`${ctx.self.name} 魂印按 ${pct}% 恢复 ${gained} 点体力`);
        addMirrorProgress(ctx.self, gained, ctx.log);
      }
      return gained > 0;
    },

    // 柯尔霍德 (2150) 战斗阶段结束：解除/转移对手附属类异常，以及高血时反附加异常与没夜之月
    korhodeTurnEnd(_node, ctx) {
      if (ctx.approx) return false;
      const self = ctx.self;
      const foe = ctx.foe;
      if (self.hp <= 0 || !foe || foe.hp <= 0) return false;

      // 1. 附属类异常（tab === 3）解除或按弥沦之镜面数转移
      const foeAff = (foe.statuses || []).filter(s => STATUS_DEFS[s.id]?.tab === 3);
      const mirrors = mirrorCount(self);
      if (foeAff.length) {
        if (mirrors <= 0) {
          foe.statuses = foe.statuses.filter(s => STATUS_DEFS[s.id]?.tab !== 3);
          ctx.log(`${self.name} 解除了 ${foe.name} 的全部附属类异常状态`);
        } else {
          const pool = foeAff.slice();
          const take = Math.min(mirrors, pool.length);
          const picked = [];
          for (let i = 0; i < take; i++) {
            const j = Math.floor(ctx.random() * pool.length);
            picked.push(pool.splice(j, 1)[0]);
          }
          foe.statuses = foe.statuses.filter(s => STATUS_DEFS[s.id]?.tab !== 3);
          for (const st of picked) {
            self.statuses = (self.statuses || []).filter(s => s.id !== st.id);
            self.statuses.push({...st});
            const gained = ctx.heal(self, Math.floor(self.maxHp * 0.3));
            for (const slot of self.moves || []) slot.pp = Math.min(slot.maxPp, slot.pp + 1);
            ctx.log(`${self.name} 转移了 ${STATUS_DEFS[st.id]?.name}，恢复 ${gained} 点体力并全技能 PP+1`);
          }
        }
      }

      // 2. 若回合开始时自身体力高于 1/2：附加对手当回合执行过的异常，再比较异常数差并挂没夜之月
      const st = ensureState(self);
      const highMark = st['mark:korhodeHigh'];
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      if (highMark?.a === 1 && highMark.b === roundNum) {
        const attempted = Array.isArray(foe.roundInflictIds) ? [...foe.roundInflictIds] : [];
        for (const sid of attempted) {
          const def = STATUS_DEFS[sid];
          if (!def) continue;
          const ignoreImmunity = Boolean(self?._shenhunIgnoreStatus);
          if (ignoreImmunity || !ctx.blocksStatus?.(foe, sid)) {
            applyStatusResult(foe, sid, null, ctx.log, self, ctx.random, {ignoreImmunity});
          }
        }
        const selfCount = self.statuses?.length ?? 0;
        const foeCount = foe.statuses?.length ?? 0;
        if (selfCount !== foeCount && selfCount > 0) {
          const cleared = selfCount;
          self.statuses = [];
          const moonTurns = cleared * 2;
          const existing = (foe.effects || []).find(e => e.spec?.op === 'moonNight');
          if (existing) {
            existing.turns = (existing.turns ?? 0) + moonTurns;
            existing.spec.ownerId = self.monsterId;
          } else {
            foe.effects.push({
              id: 2579, kind: 'turn', turns: moonTurns, hits: null, shield: null, bind: 'target',
              spec: {op: 'moonNight', celestialKind: 'moon', ownerId: self.monsterId},
            });
          }
          ctx.log(`${self.name} 解除自身 ${cleared} 种异常状态，为 ${foe.name} 附加 ${moonTurns} 回合没夜之月`);
        }
      }
      return true;
    },
  });
}

export function validateMetaPrimitive(node) {
  if (node?.op === 'gammaHpDiffTrue' && node.pct != null && (!Number.isFinite(node.pct) || node.pct <= 0)) {
    throw Error('体力差真伤比例无效');
  }
}

registerRule(RULE_CHANNELS.BLOCKS_STAT_DOWN, 'b1:gammaCritGuard',
  ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && hasGammaCritGuard(fighter), { priority: 10 });
registerRule(RULE_CHANNELS.BLOCKS_SWITCH, 'b1:shentuSwitchLock',
  ({ state }) => Boolean(state && shentuSwitchLock(state)), { priority: 10 });
