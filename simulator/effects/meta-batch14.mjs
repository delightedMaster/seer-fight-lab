// Meta Batch 14 skill SideEffects (29 effects):
// #4510 卫岳 (6): 1935, 1973, 1975, 1976, 1977, 1979
// #4840 霞冠·星礼 (1): 2100
// #4853 梅赫维特 (14): 2382, 2384, 2372, 2373, 2374, 2375, 2096, 1311, 2376, 955, 2378, 2383, 1372, 2379
// #4355 终末大天使 (3): 1791, 1792, 1793
// #4648 星光·鲁斯王 (6): 1897, 929, 1166, 1172, 2179, 1206
import {reverseStatDowns} from '../kernel/stage-pipeline.mjs';
import {
  STAT_KEYS,
  addStage,
  clearStageSign,
  clearFoeStatUps,
  hasStatUp,
  applyOutgoingAmp,
  applyChanneledDamage,
  breakShield,
  drainFrom,
} from './ops.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {applyStatus, clearStatus, engineStatusFromClient} from '../statuses.mjs';
import {hasLockStatUp, hasLockStatDown, isActiveEffect, consumeEffectCharge} from './spec-op-handlers.mjs';
import {applyTypedSoulDamage, effectiveMaxHpOf} from './ops.mjs';
import {RULE_CHANNELS, queryRuleAny} from '../kernel/rule-center.mjs';
import {
  weiyueHasYongjun,
  weiyueHasJueyuan,
  weiyueOpenYongjun,
  weiyueOpenJueyuan,
  xingliBlocksStatUpClear,
  mhwtHasBao,
  mhwtLyricsOf,
  mhwtGainLyric,
} from '../traits/meta-ops-b14.mjs';

export const META_BATCH14_SHAPES = {
  // #4510 卫岳 (6)
  1935: 'n',         // 免疫并反弹下{0}次自身受到的异常状态 (28316: [1])
  1973: '',          // 若自身未持有拥君之盾则开启拥君之盾，若自身未持有绝缘之罩则开启绝缘之罩 (28316)
  1975: 'tcDD',      // {0}回合内每回合{1}%闪避对手攻击，若被对手攻击技能命中则随机附加{2}或{3}中的1种异常状态 (28317: [4,100,31,0])
  1976: '',          // 自身持有拥君之盾时先制+1且造成的攻击伤害翻倍 (36613)
  1977: 'f',         // 自身持有绝缘之罩时先制+1且附加自身最大体力1/{0}的百分比伤害 (36614: [3])
  1979: '',          // 消耗自身全部体力，断回合成功下只出战回满血，消强成功下只出战回满PP (28318)
  // #4840 霞冠·星礼 (1)
  2100: '',          // 自身处于护盾状态时造成的攻击伤害翻倍 (38162)
  // #4853 梅赫维特 (14)
  2382: '',          // 对手拥有曝时先制+1且必定命中 (38171)
  2384: '',          // 对手拥有曝时将对手的烧伤转化为焚烬 (38171)
  2372: '',          // 唱词：莎木斯的赞颂 (38171)
  2373: '',          // 唱词：霍尔希德的欢歌 (29215)
  2374: '',          // 唱词：拉的叙事诗 (29216)
  2375: '',          // 唱词：舍麦什的摇篮曲 (38172)
  2096: 'cDDt',      // {0}%令对手{1}，未触发或对手处于{2}状态则{3}回合内免疫对手的攻击 (29215: [100,22,2,2])
  1311: 'tn',        // {0}回合内，对手使用属性技能则对手全属性-{1} (29215: [3,1])
  2376: '',          // 全属性+1，自身没有唱词时强化效果翻倍 (29216)
  955:  'n',         // 反转自身能力下降状态，反转成功则吸取对手{0}点体力 (38172: [300])
  2378: '',          // 随机获得1句自身未获得过的唱词 (38173)
  2383: 'np',        // 无视对手护盾承伤效果，每无视{0}点自身下1次攻击造成的伤害提升{1}% (38173: [50,25])
  1372: 'tcD',       // {0}回合内对手使用攻击技能后{1}%令对手{2}，未触发则消除对手回合类效果 (38173: [3,100,22])
  2379: 'p',         // 自身下次被击败后，下只精灵所有伤害抗性提升{0}% (38173: [15])
  // #4355 终末大天使 (3)
  1791: 'pnp',       // 消除双方护盾并附加护盾值{0}%的百分比伤害，若护盾值总和超过{1}点则转变为附加护盾值{2}%的百分比伤害 (35794: [50,600,100])
  1792: 'n',         // 使对手直接受到{0}点光·暗影系伤害并获得等量护盾（不可叠加），若自身没有护盾则效果翻倍 (27925: [150])
  1793: 'nn',        // 下{0}次受到技能伤害时，若伤害高于{1}，则自身主动恢复全部体力 (35796: [1,777])
  // #4648 星光·鲁斯王 (6)
  1897: 'tntp',      // 消除对手能力提升状态，消除成功则{0}回合内对手造成的攻击伤害不超过{1}点，若对手不处于能力提升状态则{2}回合内对手所有体力恢复效果减少{3}% (37383: [2,200,2,50])
  929:  'n',         // 反弹{0}倍的伤害给对手并使自身恢复等量体力 (37385: [2])
  1166: 'tn',        // 解除自身能力下降效果，解除成功则下{0}回合先制+{1} (28737: [2,2])
  1172: 'nnncvvvvvv',// {0}回合做{1}~{2}次攻击，每次攻击都有{3}%的概率令自身能力变化 (37381: [1,5,10,20,1,0,0,0,1,1])
  2179: 'p',         // 对手处于星火之灼时造成的攻击伤害提升{0}%，若自身体力低于对手则效果翻倍 (37381: [75])
  1206: 'ppp',       // 附加自身最大体力{0}%的百分比伤害，每次使用增加{1}%，最高{2}% (37381: [20,10,40])
};

const eng = idx => engineStatusFromClient(idx);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function grantTurnSafe(h, fighter, id, turns, fields = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, fields);
  if (!fighter) return null;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  const effect = {
    id,
    kind: 'turn',
    turns,
    hits: fields.hits ?? null,
    shield: null,
    bind: fields.bind ?? 'self',
    ...(fields.countBased || turns == null ? {countBased: true} : {}),
    ...(fields.delay ? {delay: true} : {}),
    ...(fields.reflectStatus ? {reflectStatus: true} : {}),
    ...(fields.spec ? {spec: fields.spec} : {}),
  };
  fighter.effects = fighter.effects.filter(e => e.id !== id);
  fighter.effects.push(effect);
  return effect;
}

// ==================== Runtime Spec-Op Helpers ====================

/** Effect 1975: when foe's attack hits holder (evade bypassed by must-hit), inflict random status before damage! */
export function tryHandle1975OnAttackHit(holder, attacker, ctx) {
  if (!holder || holder.hp <= 0 || !attacker || attacker.hp <= 0 || !holder.effects?.length) return false;
  let fired = false;
  for (const fx of [...holder.effects]) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'evadeOrCounterStatus') continue;
    const pool = (fx.spec.statusIds || []).filter(Boolean);
    if (!pool.length) continue;
    const rand = typeof ctx?.random === 'function' ? ctx.random() : Math.random();
    const pick = pool[Math.floor(rand * pool.length)];
    const statusCtx = {...ctx, self: holder, target: attacker};
    const ok = putStatus(statusCtx, 'foe', pick, null);
    if (ok) {
      ctx.log?.(`${holder.name}「流水无情」受击反制，令 ${attacker.name} 陷入异常状态`);
      fired = true;
    }
  }
  return fired;
}

/** Effect 1311: holder's aura punishes foe using a status move (Cat 4) with foe all stages -delta. */
export function tryHandle1311OnFoeStatusMove(holder, foe, ctx) {
  if (!holder || holder.hp <= 0 || !foe || foe.hp <= 0 || !holder.effects?.length) return false;
  let fired = false;
  for (const fx of [...holder.effects]) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'onFoeStatusAllDown') continue;
    if (ctx?.blocksStatDown?.(foe) || ctx?.blocks?.(foe, 'statDown')) continue;
    const delta = fx.spec.delta ?? 1;
    for (const k of STAT_KEYS) addStage(foe, k, -delta);
    ctx.log?.(`${holder.name} 光环触发，令使用属性技能的 ${foe.name} 全属性 -${delta}`);
    fired = true;
  }
  return fired;
}

/** Effect 1372: holder's aura punishes foe after using attack move -> chance% status, else clear foe round. */
export function tryHandle1372OnFoeAttack(holder, attacker, ctx) {
  if (!holder || holder.hp <= 0 || !attacker || attacker.hp <= 0 || !holder.effects?.length) return false;
  let fired = false;
  for (const fx of [...holder.effects]) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'onFoeAttackStatusOrClear') continue;
    const sCtx = {...ctx, self: holder, target: attacker};
    const sid = fx.spec.statusId;
    const ok = sid != null && rollStatusChance(sCtx, fx.spec.chance ?? 100) && putStatus(sCtx, 'foe', sid, null);
    if (!ok) {
      ctx.clearRound?.(attacker);
      ctx.log?.(`${holder.name} 反制异常未触发，消除 ${attacker.name} 回合类效果`);
    }
    fired = true;
  }
  return fired;
}

/** Effect 1793: next time holder takes skill attack damage > threshold, heal full HP (even saving from lethal!). */
export function tryHandle1793HighSkillDmgHeal(holder, skillDmgAmt, healFn, log) {
  if (!holder || !(skillDmgAmt > 0) || !holder.effects?.length) return false;
  const fx = holder.effects.find(e => isActiveEffect(e) && e.spec?.op === 'healFullOnHighSkillDmg');
  if (!fx) return false;
  consumeEffectCharge(holder, fx);
  if (skillDmgAmt > (fx.spec.threshold ?? 777)) {
    const healed = healFn ? healFn(holder, holder.maxHp, {allowZeroHp: true}) : 0;
    if (healed > 0) {
      log?.(`${holder.name} 受到高于 ${fx.spec.threshold} 的技能伤害，触发「终末·时之彼端」主动恢复全部体力（+${healed}）`);
      return true;
    }
  }
  return false;
}

/** Effect 1897: turn-based foe attack damage cap (non-charge, lasts N turns). */
export function foeAtkTurnCap(attacker) {
  let cap = null;
  for (const fx of attacker?.effects || []) {
    if (!isActiveEffect(fx) || fx.spec?.op !== 'foeAtkTurnCap') continue;
    const v = fx.spec.cap;
    if (v != null && (cap == null || v < cap)) cap = v;
  }
  return cap;
}

/** Effect 2383: consume pending next-attack outgoing amp % earned from ignoring shield. */
export function consume2383NextAtkAmpPct(attacker) {
  const ts = attacker?.traitState;
  if (!ts || !(ts.mhwt2383NextAmpPct > 0)) return 0;
  const pct = ts.mhwt2383NextAmpPct;
  delete ts.mhwt2383NextAmpPct;
  return pct;
}

// ==================== Effect Definitions (29 Effects) ====================

function createMetaBatch14Effects(h = null) {
  const after = (apply, label) => (label ? {hooks: ['afterAttack'], label, apply} : {hooks: ['afterAttack'], apply});
  const skillFx = (apply, label) => (label ? {hooks: ['skillEffect'], label, apply} : {hooks: ['skillEffect'], apply});

  return {
    // ==================== #4510 卫岳 (6) ====================

    // 1935: 免疫并反弹下{0}次自身受到的异常状态
    1935: after((c, a) => {
      if (!c.self) return false;
      grantTurnSafe(h, c.self, 1935, null, {
        countBased: true,
        hits: a[0],
        spec: {op: 'reflectStatusCharges', left: a[0]},
      });
      c.log?.(`${c.self.name} 获得免疫并反弹下 ${a[0]} 次异常状态`);
      return true;
    }, '免疫并反弹下N次异常'),

    // 1973: 若自身未持有拥君之盾则开启拥君之盾，若自身未持有绝缘之罩则开启绝缘之罩
    1973: after((c) => {
      if (!c.self || c.self.hp <= 0) return false;
      const r1 = weiyueOpenYongjun(c.self, c);
      const r2 = weiyueOpenJueyuan(c.self, c);
      return r1 || r2;
    }, '开启未持有的拥君之盾/绝缘之罩'),

    // 1975: {0}回合内每回合{1}%闪避对手攻击，若被对手攻击技能命中则随机附加{2}或{3}中的1种异常状态
    1975: after((c, a) => {
      if (!c.self) return false;
      const [turns, dodgePct, s1, s2] = a;
      grantTurnSafe(h, c.self, 1975, turns, {
        spec: {
          op: 'evadeOrCounterStatus',
          dodgePct,
          statusIds: [eng(s1), eng(s2)].filter(Boolean),
        },
      });
      c.log?.(`${c.self.name} ${turns} 回合内 ${dodgePct}% 闪避对手攻击，被命中则随机反制异常`);
      return true;
    }, '闪避并被命中反制随机异常'),

    // 1976: 自身持有拥君之盾时先制+1且造成的攻击伤害翻倍
    1976: {
      hooks: ['priority', 'outgoing'],
      label: '持有拥君之盾先制+1且伤害翻倍',
      apply(c) {
        if (!weiyueHasYongjun(c.self)) return false;
        if (c.hook === 'priority') {
          c.priority = (c.priority ?? 0) + 1;
          c.priorityAdd = (c.priorityAdd ?? 0) + 1;
          return true;
        }
        if (c.hook === 'outgoing') {
          return applyOutgoingAmp(c, 100, {extra: true});
        }
        return false;
      },
    },

    // 1977: 自身持有绝缘之罩时先制+1且附加自身最大体力1/{0}的百分比伤害
    1977: {
      hooks: ['priority', 'afterAttack'],
      label: '持有绝缘之罩先制+1且附百分比伤害',
      apply(c, a) {
        if (!weiyueHasJueyuan(c.self)) return false;
        if (c.hook === 'priority') {
          c.priority = (c.priority ?? 0) + 1;
          c.priorityAdd = (c.priorityAdd ?? 0) + 1;
          return true;
        }
        if (c.hook === 'afterAttack' && c.hit !== false && c.target && c.target.hp > 0) {
          const amt = Math.floor(effectiveMaxHpOf(c.self) / Math.max(1, a[0]));
          if (!(amt > 0)) return false;
          const dealt = applyChanneledDamage(c, c.target, amt, 'percent');
          c.log?.(`${c.self.name} 持有绝缘之罩，附加 ${dealt} 点百分比伤害`);
          return dealt > 0;
        }
        return false;
      },
    },

    // 1979: 消耗自身全部体力，断回合成功下只出战回满血，消强成功下只出战回满PP
    1979: after((c) => {
      if (!c.self || !c.state) return false;
      const mySide = c.side ?? c.state.fighters?.indexOf(c.self);
      const ss = mySide >= 0 ? (c.state.sideState?.[mySide] ?? (c.state.sideState = [{}, {}])[mySide]) : null;
      if (c.target && c.target.hp > 0) {
        const rr = c.clearRound?.(c.target);
        if (rr && !rr.blocked && rr.cleared > 0 && ss) {
          ss.nextFullHeal = true;
          c.log?.(`${c.self.name} 消除对手回合类效果，己方下只精灵出战时恢复全部体力`);
        }
        if (clearFoeStatUps(c, c.target).changed) {
          if (ss) ss.nextFullPp = true;
          c.log?.(`${c.self.name} 消除对手能力提升状态，己方下只精灵出战时恢复所有技能 PP`);
        }
      }
      if (c.self.hp > 0) {
        c.self.hp = 0;
        c.log?.(`${c.self.name} 消耗自身全部体力阵亡`);
      }
      return true;
    }, '自爆并断回合/消强赋予下只满血满PP'),

    // ==================== #4840 霞冠·星礼 (1) ====================

    // 2100: 自身处于护盾状态时造成的攻击伤害翻倍（乘算 ×2）
    2100: {
      hooks: ['outgoing'],
      label: '护盾下攻击伤害翻倍',
      apply(c) {
        if (!((c.self?.shield ?? 0) > 0)) return false;
        return applyOutgoingAmp(c, 100, {extra: true});
      },
    },

    // ==================== #4853 梅赫维特 (14) ====================

    // 2382: 对手拥有曝时先制+1且必定命中
    2382: {
      hooks: ['priority', 'accuracy'],
      label: '敌有曝时先制+1且必中',
      apply(c) {
        if (!mhwtHasBao(c.target)) return false;
        if (c.hook === 'priority') {
          c.priority = (c.priority ?? 0) + 1;
          c.priorityAdd = (c.priorityAdd ?? 0) + 1;
          return true;
        }
        if (c.hook === 'accuracy') {
          c.mustHit = true;
          return true;
        }
        return false;
      },
    },

    // 2384: 对手拥有曝时将对手的烧伤转化为焚烬（经 clearStatus triggerEnd + {convert: true} 真转换）
    2384: after((c) => {
      if (!c.target || c.target.hp <= 0 || !mhwtHasBao(c.target)) return false;
      const burn = (c.target.statuses || []).find(s => s.id === 3);
      if (!burn) return false;
      if (c.blocksStatus?.(c.target, 20)) return false;
      clearStatus(c.target, 3, c, { triggerEnd: true });
      const res = applyStatus(c.target, 20, burn.turns ?? null, c.log, c.self, false, c.random, { convert: true });
      if (res) c.log?.(`${c.self.name} 将 ${c.target.name} 的烧伤转化为焚烬`);
      return Boolean(res);
    }, '敌有曝时烧伤转焚烬'),

    // 2372/2373/2374/2375: 唱词元数据标识（实际触发由魂印唱词池统一管理）
    2372: after(() => false, '唱词：莎木斯的赞颂'),
    2373: after(() => false, '唱词：霍尔希德的欢歌'),
    2374: after(() => false, '唱词：拉的叙事诗'),
    2375: after(() => false, '唱词：舍麦什的摇篮曲'),

    // 2096: {0}%令对手{1}，未触发或对手处于{2}状态则{3}回合内免疫对手的攻击
    2096: after((c, a) => {
      if (!c.self || !c.target) return false;
      const [chance, stIdx, condStIdx, immTurns] = a;
      const condSid = eng(condStIdx);
      const hadCond = condSid != null && (c.target.statuses || []).some(s => s.id === condSid);
      const sid = eng(stIdx);
      let inflicted = false;
      if (sid != null && c.target.hp > 0 && rollStatusChance(c, chance)) {
        inflicted = putStatus(c, 'foe', sid, null);
      }
      if (!inflicted || hadCond) {
        c.self.attackImmuneTurns = Math.max(c.self.attackImmuneTurns ?? 0, immTurns);
        grantTurnSafe(h, c.self, 2096, immTurns, {spec: {op: 'attackImmune'}});
        c.log?.(`${c.self.name} ${immTurns} 回合内免疫对手的攻击`);
        return true;
      }
      return inflicted;
    }, '概率附异常否则/或敌带状态免攻'),

    // 1311: {0}回合内，对手使用属性技能则对手全属性-{1}
    1311: after((c, a) => {
      if (!c.self) return false;
      grantTurnSafe(h, c.self, 1311, a[0], {spec: {op: 'onFoeStatusAllDown', delta: a[1]}});
      c.log?.(`${c.self.name} ${a[0]} 回合内对手使用属性技能则对手全属性 -${a[1]}`);
      return true;
    }, '敌用属性技全属性下降光环'),

    // 2376: 全属性+1，自身没有唱词时强化效果翻倍
    2376: after((c) => {
      if (!c.self) return false;
      const delta = mhwtLyricsOf(c.self).length === 0 ? 2 : 1;
      for (const k of STAT_KEYS) addStage(c.self, k, delta);
      c.log?.(`${c.self.name} 全属性 +${delta}`);
      return true;
    }, '全属性+1无唱词翻倍'),

    // 955: 反转自身能力下降状态，反转成功则吸取对手{0}点体力
    955: skillFx((c, a) => {
      if (!c.self) return false;
      const { count: reversed } = reverseStatDowns(c, c.self, { respectLock: true });
      if (reversed === 0) return false;
      c.log?.(`${c.self.name} 反转了 ${reversed} 项能力下降状态`);
      if (c.target && c.target.hp > 0 && a[0] > 0) {
        const {removed, gained} = h?.skillDrain
          ? h.skillDrain(c, c.target, a[0], 'fixed')
          : drainFrom(c, c.target, a[0], 'fixed');
        c.log?.(`${c.self.name} 吸取 ${c.target.name} ${removed} 点体力（恢复 ${gained} 点）`);
      }
      return true;
    }, '反转自身能力下降并吸取体力'),

    // 2378: 随机获得1句自身未获得过的唱词
    2378: after((c) => {
      if (!c.self || c.self.hp <= 0) return false;
      const held = new Set(mhwtLyricsOf(c.self));
      const pool = [1, 2, 3, 4].filter(id => !held.has(id));
      if (!pool.length) return false;
      const rand = typeof c.random === 'function' ? c.random() : Math.random();
      const pick = pool[Math.floor(rand * pool.length)];
      return mhwtGainLyric(c.self, pick, c.state?.round ?? 0, c.log, {isJuansong: false});
    }, '随机获得1句未获得过的唱词'),

    // 2383: 无视对手护盾承伤效果，每无视{0}点自身下1次攻击造成的伤害提升{1}%
    2383: {
      hooks: ['outgoing'],
      label: '穿盾并按无视护盾值提升下次攻击伤害',
      apply(c, a) {
        c.ignoreShield = true;
        c._ignoreShield2383 = {step: Math.max(1, a[0] ?? 50), pct: a[1] ?? 25};
        return true;
      },
    },

    // 1372: {0}回合内对手使用攻击技能后{1}%令对手{2}，未触发则消除对手回合类效果
    1372: after((c, a) => {
      if (!c.self) return false;
      grantTurnSafe(h, c.self, 1372, a[0], {
        spec: {op: 'onFoeAttackStatusOrClear', chance: a[1], statusId: eng(a[2])},
      });
      c.log?.(`${c.self.name} ${a[0]} 回合内对手使用攻击技能后追加异常或断回合`);
      return true;
    }, '敌攻后附异常未触发断回合光环'),

    // 2379: 自身下次被击败后，下只精灵所有伤害抗性提升{0}%
    2379: after((c, a) => {
      if (!c.self) return false;
      const ts = ensureTs(c.self);
      ts.mhwt2379NextResistPct = Math.max(ts.mhwt2379NextResistPct ?? 0, a[0]);
      c.log?.(`${c.self.name} 预备遗愿：下次被击败后下只精灵所有伤害抗性 +${a[0]}%`);
      return true;
    }, '下次被击败后下只精灵全伤害抗性提升'),

    // ==================== #4355 终末大天使 (3) ====================

    // 1791: 消除双方护盾并附加护盾值{0}%的百分比伤害，若护盾值总和超过{1}点则转变为附加护盾值{2}%的百分比伤害
    1791: skillFx((c, a) => {
      if (!c.self || !c.target) return false;
      const [basePct, threshold, highPct] = a;
      const total = (c.self.shield ?? 0) + (c.target.shield ?? 0);
      breakShield(c.self, c.target, c);
      breakShield(c.target, c.self, c);
      if (total <= 0 || c.target.hp <= 0) return total > 0;
      const pct = total > threshold ? highPct : basePct;
      const amt = Math.floor((total * pct) / 100);
      const dealt = applyChanneledDamage(c, c.target, amt, 'percent');
      c.log?.(`${c.self.name} 消除双方共 ${total} 点护盾，附加 ${dealt} 点百分比伤害（${pct}%）`);
      return true;
    }, '消双方护盾并附加百分比伤害'),

    // 1792: 使对手直接受到{0}点光·暗影系伤害并获得等量护盾（不可叠加），若自身没有护盾则效果翻倍
    1792: after((c, a) => {
      if (!c.self || !c.target || c.target.hp <= 0) return false;
      const noShield = (c.self.shield ?? 0) <= 0;
      const baseVal = noShield ? a[0] * 2 : a[0];
      applyTypedSoulDamage(c, c.target, baseVal, 69, '圣临巡礼');
      if (c.self.hp > 0 && !queryRuleAny(RULE_CHANNELS.BLOCKS_SHIELD_GAIN, { fighter: c.self })) {
        if ((c.self.shield ?? 0) < baseVal) {
          c.self.shield = baseVal;
          c.log?.(`${c.self.name} 获得 ${baseVal} 点护盾（不可叠加）`);
        }
      }
      return true;
    }, '光暗影系属伤并获不可叠加护盾'),

    // 1793: 下{0}次受到技能伤害时，若伤害高于{1}，则自身主动恢复全部体力
    1793: after((c, a) => {
      if (!c.self) return false;
      grantTurnSafe(h, c.self, 1793, null, {
        countBased: true,
        hits: a[0],
        spec: {op: 'healFullOnHighSkillDmg', left: a[0], threshold: a[1]},
      });
      c.log?.(`${c.self.name} 下 ${a[0]} 次受到高于 ${a[1]} 的技能伤害时恢复全部体力`);
      return true;
    }, '受高额技能伤害时主动回满体力'),

    // ==================== #4648 星光·鲁斯王 (6) ====================

    // 1897: 消除对手能力提升状态，消除成功则{0}回合内对手造成的攻击伤害不超过{1}点，若对手不处于能力提升状态则{2}回合内对手所有体力恢复效果减少{3}%
    1897: skillFx((c, a) => {
      if (!c.self || !c.target || c.target.hp <= 0) return false;
      const [capTurns, capAmt, healTurns, healPct] = a;
      if (hasStatUp(c.target)) {
        if (clearFoeStatUps(c, c.target).changed) {
          grantTurnSafe(h, c.target, 1897, capTurns, {
            bind: 'foe',
            spec: {op: 'foeAtkTurnCap', cap: capAmt},
          });
          c.log?.(`${c.self.name} 消除 ${c.target.name} 能力提升，${capTurns} 回合内其攻击伤害不超过 ${capAmt} 点`);
          return true;
        }
        return false;
      }
      grantTurnSafe(h, c.target, 1897, healTurns, {
        bind: 'foe',
        spec: {op: 'healReduce', pct: healPct},
      });
      c.log?.(`${c.target.name} 不处于能力提升状态，${healTurns} 回合内所有体力恢复效果减少 ${healPct}%`);
      return true;
    }, '消强限伤或无强减疗'),

    // 929: 反弹{0}倍的伤害给对手并使自身恢复等量体力（伤害重写在引擎/管线第19时点结算，此处在 afterAttack 回等量血）
    929: after((c) => {
      if (!c.self || c.self.hp <= 0) return false;
      const dealt = c.dealt ?? 0;
      if (dealt > 0 && typeof c.heal === 'function') {
        const g = c.heal(c.self, dealt);
        c.log?.(`${c.self.name}「星光·克制」恢复 ${g} 点体力`);
        return g > 0;
      }
      return false;
    }, '克制反弹并恢复等量体力'),

    // 1166: 解除自身能力下降效果，解除成功则下{0}回合先制+{1}
    1166: after((c, a) => {
      if (!c.self || hasLockStatDown(c.self)) return false;
      if (!clearStageSign(c.self, 'down')) return false;
      if (h?.delayedAura) {
        h.delayedAura(c, 1166, a[0], {op: 'priority', a: a[1]}, c.self);
      } else {
        grantTurnSafe(h, c.self, 1166, a[0], {delay: true, spec: {op: 'priority', a: a[1]}});
      }
      c.log?.(`${c.self.name} 解除自身能力下降，下 ${a[0]} 回合先制 +${a[1]}`);
      return true;
    }, '解弱成功下N回合先制提升'),

    // 1172: {0}回合做{1}~{2}次攻击，每次攻击都有{3}%的概率令自身能力变化（args[4..9] 6维掩码）
    1172: {
      hooks: ['hitCount', 'afterAttack'],
      label: '多段连击每段概率强化',
      hitCount(args, rand) {
        const minH = args[1] ?? 5;
        const maxH = args[2] ?? 10;
        const r = typeof rand === 'function' ? rand() : Math.random();
        return minH + Math.floor(r * (maxH - minH + 1));
      },
      apply(c, a) {
        if (c.hook !== 'afterAttack' || c.hit === false || !c.self || c.self.hp <= 0) return false;
        const hits = c.hitCount ?? c.strike?.hitCount ?? a[1] ?? 5;
        const chance = a[3] ?? 20;
        const vec = a.slice(4, 10);
        let procs = 0;
        for (let k = 0; k < hits; k++) {
          const r = typeof c.random === 'function' ? c.random() * 100 : Math.random() * 100;
          if (r < chance) procs++;
        }
        if (procs <= 0) return false;
        for (let idx = 0; idx < STAT_KEYS.length; idx++) {
          const step = vec[idx] ?? 0;
          if (step !== 0) addStage(c.self, STAT_KEYS[idx], step * procs);
        }
        c.log?.(`${c.self.name}「星光·浪打千击」连击 ${hits} 次触发 ${procs} 次能力强化`);
        return true;
      },
    },

    // 2179: 对手处于星火之灼时造成的攻击伤害提升{0}%，若自身体力低于对手则效果翻倍
    2179: {
      hooks: ['outgoing'],
      label: '敌处星火之灼时增伤',
      apply(c, a) {
        const hasStarFire = c.target?.traitState?.['chiyan:starFire']?.a === 1
          || (c.target?.effects || []).some(e => isActiveEffect(e) && e.spec?.op === 'starFire');
        if (!hasStarFire) return false;
        const pct = (c.self?.hp ?? 0) < (c.target?.hp ?? 0) ? a[0] * 2 : a[0];
        return applyOutgoingAmp(c, pct);
      },
    },

    // 1206: 附加自身最大体力{0}%的百分比伤害，每次使用增加{1}%，最高{2}%
    1206: after((c, a) => {
      if (c.hit === false || !c.self || !c.target || c.target.hp <= 0) return false;
      const [basePct, stepPct, maxPct] = a;
      const ts = ensureTs(c.self);
      const key = `streak1206:${c.move?.ID ?? 1206}`;
      const used = ts[key] ?? 0;
      const pct = Math.min(maxPct, basePct + used * stepPct);
      ts[key] = used + 1;
      const amt = Math.floor((effectiveMaxHpOf(c.self) * pct) / 100);
      if (!(amt > 0)) return false;
      const dealt = applyChanneledDamage(c, c.target, amt, 'percent');
      c.log?.(`${c.self.name} 附加自身最大体力 ${pct}% 的百分比伤害（${dealt} 点）`);
      return dealt > 0;
    }, '递增自身最大体力百分比伤害'),
  };
}

export function buildMetaBatch14(h) {
  return createMetaBatch14Effects(h);
}

export const META_BATCH14_EFFECTS = createMetaBatch14Effects(null);
