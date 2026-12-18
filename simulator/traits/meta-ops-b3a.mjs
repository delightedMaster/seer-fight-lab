// Meta BP Batch 3A soul primitives: 镇世·乔特鲁德 (2028), 无极圣武 (2009), 混沌地王莱茵哈特 (1985).
import {applyChanneledDamage, drainFrom, applyOutgoingAmp, STAT_KEYS, breakShield} from '../effects/ops.mjs';
import {heroGloryLayers, wuzhuTurns, weiqieTurns, grantWeiqie, grantWuzhu} from '../effects/meta-batch3a.mjs';
import {CHARACTERISTICS} from '../equipment/characteristics.mjs';
import {RULE_CHANNELS, registerRule} from '../kernel/rule-center.mjs';

export const META_B3A_PASSIVE_OPS = new Set([
  'wujiIgnorePassive',
]);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function ensureSideState(state, side) {
  if (!state) return null;
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}

function hasInflictLe50Node(node) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(hasInflictLe50Node);
  if (node.op === 'inflict' && typeof node.chance === 'number' && node.chance > 0 && node.chance <= 50) return true;
  return hasInflictLe50Node(node.then) || hasInflictLe50Node(node.else) || hasInflictLe50Node(node.actions);
}

/**
 * 判定队友的「特性（通用特性 + 魂印）」是否含有概率不高于 50% 的异常状态附加效果：
 * - 通用特性：颤栗(8%)、静电(8%) 等主动/被动接触毒特性 → 含有 (-1)
 * - 魂印：含 <=50% 概率异常附加效果（转化/转移不计） → 含有 (-1)
 */
export function hasLowProbStatusTraitOrSoul(mate, data) {
  if (!mate) return false;
  const charId = typeof mate.characteristic === 'string' ? mate.characteristic : mate.characteristic?.id;
  const ch = charId ? CHARACTERISTICS[charId] : null;
  if (ch?.statusId && ch.chancePct > 0 && ch.chancePct <= 50) return true;
  if (hasInflictLe50Node(mate.traits)) return true;
  const soulText = mate.soul?.text
    || (mate.soul?.id && data?.soulCatalog?.definitions?.find?.(s => s.id === mate.soul.id)?.text)
    || '';
  if (soulText) {
    for (const seg of soulText.split(/[；;。，,]/)) {
      if (/转化|转移|免疫|抗性|低于|不高于/.test(seg)) continue;
      if (/(?:^|[^\d])([1-4]?\d|50)%[^，。；;]*(?:令对手|使对手|触发|进入|附加)?(?:随机)?(?:异常|麻痹|害怕|疲惫|睡眠|冻伤|冰封|焚烬|烧伤|中毒|寄生|感染|束缚|石化|瘫痪|衰弱|诅咒|流血|失明|混乱|易伤|凝滞|臣服)/.test(seg)) {
        return true;
      }
    }
  }
  return false;
}

function initWujiHeroGlory(ctx) {
  const st = ensureTs(ctx.self);
  if (st['counter:heroGlory']) return;
  const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
  const team = (side >= 0 && ctx.state?.teams?.[side]) ? ctx.state.teams[side] : [ctx.self];
  let layers = 3;
  if (team.length > 1) {
    // 官方口径：每有 1 个特性不含 <=50% 异常附加的其他精灵 +1 层，每有 1 个含有的 -1 层（最低 0，上限 5）
    let delta = 0;
    for (const m of team) {
      if (m === ctx.self) continue;
      delta += hasLowProbStatusTraitOrSoul(m, ctx.data) ? -1 : 1;
    }
    layers = Math.max(0, Math.min(5, delta));
  }
  st['counter:heroGlory'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: layers};
  // 英雄之耀：每层将双攻差值 15% 累加至除双攻外全能力值（含双防、速度与体力上限）
  const diff = Math.abs((ctx.self.stats?.atk ?? 0) - (ctx.self.stats?.spAtk ?? 0));
  const add = Math.floor(diff * 0.15 * layers);
  if (add > 0) {
    for (const k of ['def', 'spDef', 'spd']) ctx.self.stats[k] += add;
    ctx.self.maxHp += add;
    ctx.self.hp += add;
  }
  ctx.log(`${ctx.self.name} 获得 ${layers} 层「英雄之耀」（双防/速度/体力上限 +${add}）`);
}

function isDragonType(typeId) {
  // 龙系 (15) 及常见龙系双属性
  return typeId === 15 || [46, 51, 56, 62, 70, 74, 83, 86, 94, 102, 111, 118, 127].includes(typeId);
}

function qiaoUnionEntryShield(self, state, side) {
  const team = (side >= 0 && state?.teams?.[side]) ? state.teams[side] : [self];
  const ss = side >= 0 ? state?.sideState?.[side] : null;
  // 金祖之龍 + 玄源之㡣 均为龙系额外精灵（未被消逝时计入）
  let count = (ss?.jinzuVanished ? 0 : 1) + (ss?.xuanyuanVanished ? 0 : 1);
  for (const m of team) {
    if (m.vanished) continue;
    if (m.hp > 0 || isDragonType(m.type)) count++;
  }
  return count * 100;
}

function qiaoUnionDeadOrDragon(self, state, side) {
  const team = (side >= 0 && state?.teams?.[side]) ? state.teams[side] : [self];
  const ss = side >= 0 ? state?.sideState?.[side] : null;
  // 金祖之龍 + 玄源之㡣 均为龙系额外精灵（未被消逝时计入）
  let count = (ss?.jinzuVanished ? 0 : 1) + (ss?.xuanyuanVanished ? 0 : 1);
  for (const m of team) {
    if (m.vanished) continue;
    if (m.hp <= 0 || isDragonType(m.type)) count++;
  }
  return count;
}

export function installMetaB3APrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    wujiIgnorePassive() { return false; },

    // =================== 镇世·乔特鲁德 (2028) ===================
    qiao2028BattleStart(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      if (!st['qiao:jinzu']) {
        st['qiao:jinzu'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0}; // 金祖之龍存活
        st['qiao:xuanyuan'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0}; // 玄源之㡣存活
        const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
        const ss = side >= 0 ? ensureSideState(ctx.state, side) : null;
        if (ss) {
          ss.jinzuAlive = true;
          ss.xuanyuanAlive = true;
        }
        ctx.log(`${ctx.self.name} 召唤「金祖之龍」与「玄源之㡣」加入己方`);
        return true;
      }
      return false;
    },

    qiao2028Entry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
      if (!st['qiao:jinzu']) {
        st['qiao:jinzu'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        st['qiao:xuanyuan'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
        const ss = side >= 0 ? ensureSideState(ctx.state, side) : null;
        if (ss) {
          ss.jinzuAlive = true;
          ss.xuanyuanAlive = true;
        }
        ctx.log(`${ctx.self.name} 召唤「金祖之龍」与「玄源之㡣」加入己方`);
      }
      const shieldAmt = qiaoUnionEntryShield(ctx.self, ctx.state, side);
      st['qiao:entryShield'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: shieldAmt};
      // 登场增伤在每次登场时重新判定并缓存（受消逝影响）
      const outPct = qiaoUnionDeadOrDragon(ctx.self, ctx.state, side) * 10;
      st['qiao:entryOutgoingPct'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: outPct};
      ctx.addShield(ctx.self, shieldAmt);
      return true;
    },

    qiao2028Outgoing(_node, ctx) {
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
      const cached = ctx.self.traitState?.['qiao:entryOutgoingPct']?.n;
      const pct = cached != null ? cached : qiaoUnionDeadOrDragon(ctx.self, ctx.state, side) * 10;
      if (pct > 0) {
        applyOutgoingAmp(ctx, pct, {extra: false});
        return true;
      }
      return false;
    },

    qiao2028Incoming(_node, ctx) {
      // 金祖之龍阵亡后：减少乔特鲁德 20% 所受非真实伤害
      if (ctx.self.traitState?.['qiao:jinzu']?.a === 0 && ctx.channel !== 'trueDamage') {
        ctx.incomingMul *= 0.8;
        return true;
      }
      return false;
    },

    qiao2028SurviveLethal(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      if (st['qiao:jinzu']?.a !== 1) return false;
      const side = ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self);
      const entryShield = st['qiao:entryShield']?.n ?? qiaoUnionEntryShield(ctx.self, ctx.state, side);
      if (entryShield > 0 && ctx.damageAmount != null && ctx.damageAmount <= entryShield) return false;
      st['qiao:jinzu'].a = 0; // 金祖之龍牺牲
      if (side >= 0 && ctx.state?.sideState?.[side]) ctx.state.sideState[side].jinzuAlive = false;
      const keep = Math.max(1, Math.floor(ctx.self.maxHp * 0.2));
      ctx.surviveKeep = Math.max(ctx.surviveKeep ?? 0, keep);
      ctx.log(`金祖之龍牺牲自身，保留 ${ctx.self.name} 20%（${keep} 点）体力并开启 20% 非真伤减免`);
      return true;
    },

    qiao2028AfterAttack(_node, _ctx) {
      // 玄源之㡣非致死斩杀已统一接入 engine.mjs 全伤害源（攻伤/固伤/粉伤/真伤），此处保留空壳兼容
      return false;
    },

    qiao2028BeforeFoeSkill(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe || ctx.foe.hp <= 0) return false;
      if (!ctx.move || ![1, 2].includes(Number(ctx.move.Category))) return false;
      // 自身未受到异常状态的回合，被攻击时（对手使用攻击时）附加 20% 体力粉。
      // 不再在对手出手前直接结算：先登记待结算，对手本次行动结束后（qiao2028FlushPendingPink）如本回合仍未受到异常才结算，
      // 避免对手附控攻击技同回合同时触发粉伤与回合结束后回血的双重结算。
      if (ctx.self._statusAttemptedThisRound) return false;
      ensureTs(ctx.self)['qiao:pendingPink'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0};
      return true;
    },

    qiao2028AfterHit(_node, _ctx) {
      return false;
    },

    qiao2028TurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      qiao2028FlushPendingPink(ctx);
      const roundNum = ctx.state?.round ?? 0;
      // 自身当回合受到异常附加尝试（无需被挂上）：回合结束后回复 20% 体力 + 吸全技能 1 PP
      // 与「未受异常回合被攻击时粉伤」按回合互斥：本回合已结算粉伤则不再回血
      if (ctx.self._statusAttemptedThisRound && ctx.self.traitState?.['qiao:pinkFired']?.b !== roundNum) {
        const g = ctx.heal(ctx.self, Math.floor(ctx.self.maxHp * 0.2));
        ctx.log(`${ctx.self.name} 当回合受异常尝试，回合结束后恢复 ${g} 点体力`);
        drainAllFoePpAndBlock(ctx);
        return true;
      }
      return false;
    },

    // =================== 无极圣武 (2009) ===================
    wujiBattleStart(_node, ctx) {
      if (ctx.approx) return false;
      initWujiHeroGlory(ctx);
      return true;
    },

    wujiEntry(_node, ctx) {
      if (ctx.approx) return false;
      initWujiHeroGlory(ctx);
      const gl = heroGloryLayers(ctx.self);
      if (gl > 0 && ctx.foe?.hp > 0) grantWuzhu(ctx.foe, gl, ctx.log);
      return true;
    },

    wujiOutgoing(_node, ctx) {
      // 攻击无视能力提升、护盾、攻击免疫
      ctx.ignoreShield = true;
      ctx.ignoreAttackImmune = true;
      const wz = wuzhuTurns(ctx.foe);
      if (wz > 0) {
        // 1. 每回合武诛 +20% 常规增伤; 4. 对手每 100 护盾/护罩 +10% 额外增伤 (上限 100%)
        applyOutgoingAmp(ctx, wz * 20, {extra: false});
        const shBonus = Math.min(100, Math.floor(((ctx.foe.shield ?? 0) + (ctx.foe.barrier ?? 0)) / 100) * 10);
        if (shBonus > 0) applyOutgoingAmp(ctx, shBonus, {extra: true});
        // 2. 本次攻击的无视对手能力提升改为将其视为能力下降：仅作用于本次伤害所用的防御项（速度强化不被视为弱化）
        ctx.invertFoeUp = true;
        // 3. 将自身的能力下降效果视为对手的能力下降：自身攻击项弱化不再生效，改为叠加到对手防御项（与视强为弱叠加最多 -6），
        //    不再把自身弱化翻转为强化（旧实现会超出 -6 叠加上限且误作用于自身攻击项）。
        const atkKey = Number(ctx.move?.Category) === 2 ? 'spAtk' : 'atk';
        const selfDown = Math.min(0, ctx.self.stages?.[atkKey] ?? 0);
        ctx.invertSelfDown = false;
        ctx.ignoreSelfDown = true;
        ctx.foeDefStageShift = selfDown;
        // 标记本次引爆武诛
        ensureTs(ctx.self)['wuji:detonateWuzhu'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0};
      }
      return true;
    },

    wujiAfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const det = st['wuji:detonateWuzhu']?.b === (ctx.state?.round ?? 0)
        || (ctx.observed && wuzhuTurns(ctx.foe) > 0);
      if (det) {
        if (st['wuji:detonateWuzhu']) st['wuji:detonateWuzhu'].b = -1;
        ctx.foe.effects = (ctx.foe.effects || []).filter(e => e.spec?.op !== 'wuzhu');
        if (ctx.ignoredAttackImmune) grantWeiqie(ctx.foe, 3, ctx.log);
        ctx.log(`${ctx.self.name} 引爆并消除了 ${ctx.foe.name} 的武诛`);
      } else {
        const gl = heroGloryLayers(ctx.self);
        if (gl > 0) grantWuzhu(ctx.foe, gl, ctx.log);
      }
      return true;
    },

    // =================== 混沌地王莱茵哈特 (1985) ===================
    laiyinhateTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const hasUp = STAT_KEYS.some(k => (ctx.self.stages?.[k] ?? 0) > 0);
      if (hasUp) {
        ctx.addShield(ctx.self, 400);
      } else {
        ensureTs(ctx.self)['lai:noUpEndDrain'] = {k: 'mark', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0};
      }
      return true;
    },

    laiyinhateAfterHit(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      // 封邪之嶂：自身每次受到攻击后，若对手的护盾值高于自身则消除对手的护盾（护盾满吃 0 扣血也触发）
      const fengxie = ctx.self.traitState?.['counter:fengxie']?.n ?? 0;
      if (fengxie > 0 && ctx.foe && (ctx.foe.shield ?? 0) > (ctx.self.shield ?? 0)) {
        breakShield(ctx.foe, ctx.self, ctx);
        ctx.log(`${ctx.self.name} 封邪之嶂消除了 ${ctx.foe.name} 的护盾`);
        return true;
      }
      return false;
    },

    laiyinhateAfterDamage(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      // 受到高于自身最大体力 1/3 的固/粉伤后恢复等同于护盾值的体力
      if (['fixed', 'percent'].includes(ctx.channel) && (ctx.damageAmount ?? 0) > ctx.self.maxHp / 3 && (ctx.self.shield ?? 0) > 0) {
        const g = ctx.heal(ctx.self, ctx.self.shield);
        ctx.log(`${ctx.self.name} 受到高额固/粉伤，恢复等同于护盾值的 ${g} 点体力`);
        return true;
      }
      return false;
    },

    laiyinhateOnKo(_node, ctx) {
      if (ctx.approx || ctx.self.hp > 0 || !ctx.state) return false;
      const side = ctx.side ?? ctx.state.fighters?.indexOf(ctx.self);
      const foeSide = side >= 0 ? 1 - side : -1;
      const foeList = foeSide >= 0 && ctx.state.teams?.[foeSide] ? ctx.state.teams[foeSide] : (ctx.foe ? [ctx.foe] : []);
      let reduced = false;
      for (const f of foeList) {
        const gu = f?.traitState?.['counter:liuhunGu'];
        if (gu && gu.n > 0) { gu.n -= 1; reduced = true; }
      }
      return reduced;
    },

    laiyinhateTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const roundNum = ctx.state?.round ?? 0;
      if (st['lai:noUpEndDrain']?.b === roundNum && ctx.foe?.hp > 0) {
        st['lai:noUpEndDrain'].b = -1;
        const amt = Math.floor(ctx.foe.maxHp / 3);
        const {removed: dealt} = drainFrom(ctx, ctx.foe, amt, 'percent');
        if (amt > 0) ctx.addShield(ctx.self, Math.min(400, amt));
        ctx.log(`${ctx.self.name} 无强化回合末吸取 ${dealt} 点体力并获得护盾`);
      }
      // 护盾值为 400 正整数倍 -> 种下 1 只留魂之蛊 (上限 4)；实际汲取在 engine.mjs restoreWithTraits 中对手回血时触发
      const sh = ctx.self.shield ?? 0;
      if (sh > 0 && sh % 400 === 0 && ctx.foe?.hp > 0) {
        const fSt = ensureTs(ctx.foe);
        const gu = fSt['counter:liuhunGu'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
        if (gu.n < 4) {
          gu.n += 1;
          fSt['counter:liuhunGu'] = gu;
          ctx.log(`${ctx.self.name} 护盾为 ${sh}（400 的倍数），为 ${ctx.foe.name} 种下 1 只留魂之蛊（当前 ${gu.n}/4）`);
        }
      }
      return true;
    },
  });
}

function drainAllFoePpAndBlock(ctx) {
  if (!ctx.foe?.moves?.length) return;
  let zeroed = false;
  for (const sl of ctx.foe.moves) {
    if (sl.pp > 0) {
      sl.pp -= 1;
      if (sl.pp === 0) zeroed = true;
    }
  }
  for (const sl of ctx.self.moves || []) {
    if ((sl.maxPp ?? 0) > sl.pp) sl.pp = Math.min(sl.maxPp, sl.pp + 1);
  }
  if (zeroed) {
    ctx.foe.effects.push({
      id: 2028, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'target', origin: 'soul',
      spec: {op: 'blockAttack'},
    });
    ctx.log(`${ctx.self.name} 吸取 PP 令 ${ctx.foe.name} 技能归零，对手 1 回合内攻击技能无效`);
  }
}


/**
 * 镇世·乔特鲁德 2028：结算「被攻击时」登记的待定粉伤。engine 在每次行动结束（下一行动开始前 / 战斗阶段结束）调用。
 * 若本回合到对手本次攻击结束为止仍未受到异常状态（含对手攻击技能本身附加的异常尝试），则附加自身 20% 最大体力的百分比伤害
 * 并吸取对手所有技能 1 点 PP；否则本回合视为「受到异常状态的回合」，改由回合结束后回血分支结算（两者按回合互斥）。
 */
export function qiao2028FlushPendingPink(ctx) {
  const self = ctx?.self;
  if (!self || self.monsterId !== 4186 || (ctx.state?.boss ?? 0) !== 0) return false;
  const pend = self.traitState?.['qiao:pendingPink'];
  if (!pend || pend.a !== 1) return false;
  pend.a = 0;
  const roundNum = ctx.state?.round ?? 0;
  if (pend.b !== roundNum || self.hp <= 0 || !ctx.foe || ctx.foe.hp <= 0) return false;
  if (self._statusAttemptedThisRound) {
    ctx.log(`${self.name} 本回合受到了异常状态，改为回合结束后恢复体力`);
    return false;
  }
  const dealt = applyChanneledDamage(ctx, ctx.foe, Math.floor(self.maxHp * 0.2), 'percent');
  ensureTs(self)['qiao:pinkFired'] = {k: 'mark', a: 1, p: 0, l: 0, b: roundNum, e: 0};
  ctx.log(`${self.name} 未受异常被攻击，附加 ${dealt} 点百分比伤害`);
  drainAllFoePpAndBlock(ctx);
  return true;
}

/**
 * 混沌地王莱茵哈特 1985 留魂之蛊（effectDes 470）：每有 1 只每回合限 1 次，持有者恢复体力后每只汲取其 40 点体力，
 * 莱茵哈特在场时汲取量恢复至莱茵哈特。一次回血按当前仍有次数的全部只数结算（不再每次回血只触发 1 只）。
 * `hurtFn` / `restoreFn` 为 engine 的原始改血函数。返回总汲取量。
 */
export function liuhunGuOnHeal(state, f, healed, hurtFn, restoreFn) {
  if (!(healed > 0) || !state || !f || f.hp <= 0) return 0;
  const gu = Math.min(4, f.traitState?.['counter:liuhunGu']?.n ?? 0);
  if (gu <= 0) return 0;
  const curRound = state.round ?? 0;
  const used = f.traitState['lai:guProcs'];
  const count = used?.b === curRound ? (used.n ?? 0) : 0;
  const procs = Math.max(0, gu - count);
  if (procs <= 0) return 0;
  f.traitState['lai:guProcs'] = {k: 'counter', a: 1, p: 0, l: 0, b: curRound, e: 0, n: count + procs};
  let drained = 0;
  for (let k = 0; k < procs && f.hp > 0; k++) drained += hurtFn(f, 40);
  const foe = state.fighters?.find(other => other !== f);
  if (drained > 0 && foe?.monsterId === 3516 && foe.hp > 0) restoreFn(foe, drained);
  return drained;
}

registerRule(RULE_CHANNELS.NON_RED_SOUL_SURVIVE, 'b3a:qiao4186',
  ({ fighter, amount, hpBefore }) => fighter?.monsterId === 4186 && amount >= hpBefore, { priority: 10 });
registerRule(RULE_CHANNELS.PRIORITY_DELTA, 'b3a:wuji4800Wuzhu',
  ({ fighter, foe, move }) => (
    move && foe?.monsterId === 4800 && (fighter?.effects || []).some(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'wuzhu')
      ? -2
      : 0
  ), { priority: 40 });
// 4800 无极圣武（2009）：攻击技能常驻无视对手能力提升（含先手权速度强化；属性技能不无视；武诛视强为弱仅作用于伤害防御项）
registerRule(RULE_CHANNELS.STAGE_VIEW, 'b3a:wujiStageView', (view) => {
  const { viewer, move, state } = view;
  if (!viewer || !move || move.item || move.switch != null || (state?.boss ?? 0) !== 0) return false;
  if (![1, 2].includes(Number(move.Category)) || viewer.monsterId !== 4800) return false;
  if (!(viewer.traits?.length > 0 || viewer.soul?.id === 'effectIcon:2009')) return false;
  view.ignoreFoeUp = true;
  return true;
}, { priority: 50 });
