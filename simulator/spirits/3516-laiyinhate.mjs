/**
 * #3516 混沌地王莱茵哈特 (effectIcon:1985) — Single-file autonomous spirit plugin.
 *
 * - 魂印「堕（觉醒）」（PVP，boss 无效，`effectIcon:1985`）：
 *   1. S1 护盾被击破时（含 SE#2318 主动炸盾；SE#1281 不计入）：附加对手最大体力 1/3 百分比伤害，
 *      且下次受到攻击的攻击伤害减少 50%（由 `procShieldBreakAuras` 统一调度）。
 *   2. S2 能力提升被消除或吸取时（`RULE_CHANNELS.ON_STAT_UP_CLEARED`）：获得 1 层「封邪之嶂」（上限 4 层）
 *      与 400 点独立源护盾（同源上限 400）。
 *   3. S3 单段受到高于自身最大体力 1/3 的固定或百分比伤害后（`afterDamage`）：恢复等同于当前护盾值的体力。
 *   4. S4 回合开始时（`turnStart`）：
 *      - S4-1 有能力提升：获得 400 点独立源护盾（同源上限 400，不无限累加）；
 *      - S4-2 无能力提升：登记当回合战斗阶段结束时吸取对手最大体力 1/3（百分比通道，按标称值回血）
 *        并获得等量独立源护盾（同源最高叠加至 400，四源合计上限 1600）。
 *   5. S5 战斗阶段结束时（`battlePhaseEnd`，晚于 S4-2）：自身护盾值为 400 正整数倍时为对手种下 1 只「留魂之蛊」（上限 4）。
 *   6. S6 封邪之嶂（下场保留，上限 4）：
 *      - S6-1 自身每次受到攻击后（含命中 `afterHit` 与被盔/未命中 `ON_SKILL_FAILED`），若对手护盾高于自身，
 *        则消除对手护盾（非击破）；
 *      - S6-2 场下时（`RULE_CHANNELS.BENCH_SHIELD_SHARE_LAYERS`，受封场下与水之掩藏限制），
 *        己方其他精灵每层护盾承伤量 +10%，护盾被无视时恢复 40%×层数 护盾值体力。
 *   7. S7 留魂之蛊（下场保留，上限 4）：
 *      - S7-1 每只有每回合 1 次触发额度；持有者每次回血（含满血调用）触发 1 只汲取 40 点真实伤害
 *        （单回合最多触发 m 次），莱茵哈特在场时恢复等量体力（受禁疗/减疗影响）；
 *      - S7-2 莱茵哈特阵亡时（`onKo`）对方所有精灵留魂之蛊只数 -1。
 *
 * - 专属核心技能 SideEffects（9 项；共享 SE #191/760/843/889/1014/1052/1065/1128/1803/2105/2320 保留在共享模块）：
 *   - 605  (地面撕裂):   自身体力高/低于对手时附加自身当前/最大体力百分比伤害（技能效果时点）
 *   - 1077 (冥府真诰/亡灵律动): N 回合内对手攻击后令其陷入指定异常，未触发则对手下 M 回合属性技无效
 *   - 1087 (王·伏尸沓岳/混沌焦土断): 技能效果时点反转自身能力下降；成功则绑自身（`actsOn:'foe'`）令对手下 N 回合技能无效
 *   - 1280 (混沌焦土断): 技能效果时点附加自身当前体力 20% 百分比伤害（每次 +10%，上限 40%）
 *   - 1281 (王·昏天灭地): 技能效果时点消耗全部护盾造等量固伤（不触发魂印破盾，触发 SE#1752 护盾消失）；>300 附 1/3 粉，<300 吃 1/3 月亮
 *   - 1626 (王·天乖陆离): 技能效果时点后手将当回合护盾承伤值 40% 以百分比伤害反弹
 *   - 1752 (无间地狱):   获得 400 独立源护盾（同源刷新至 400）；护盾消失时吸取对手 300 固定体力并令对手随机 2 技能 PP 归零
 *   - 2318 (王·天乖陆离): 技能效果时点消耗全部护盾附 100%+40×⌊盾/400⌋ 百分比伤害，视为护盾被击破（触发 S1 与 SE#1752）
 *   - 2319 (王·伏尸沓岳): 技能效果时点附自身双防和 20%+5%×留魂之蛊 百分比伤害；未受粉则先封邪 +1 再按层数种蛊
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  queryRuleAny,
  applyRuleMultipliers,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  healSafe,
  effectiveMaxHpOf,
  drainFrom,
  STAT_KEYS,
  reverseStatDowns,
} from '../kernel/index.mjs';
import {
  breakShield,
  clearMoveSlotsPp,
} from '../effects/ops.mjs';
import { isOffFieldTargetBlocked } from '../effects/spec-op-handlers.mjs';
import { procShieldBreakAuras } from '../effects/meta-batch1b.mjs';

const LAIYINHATE_ID = 3516;

export const LAI_1985_ASSUMPTION =
  '混沌地王莱茵哈特（1985 觉醒）：回合开始有强化获 400 独立源护盾，无强化战阶末吸 1/3 血并获等量护盾（同源上限 400，四源上限 1600）；护盾击破附 1/3 粉伤并下次受攻-50%；消强获封邪之嶂+400 独立源护盾；受高额固粉伤按护盾回血；护盾为 400 倍数种留魂之蛊（每次回血触发 1 只汲取 40 真伤，每回合上限 m 次）。';

const SHIELD_SOURCE_KEYS = Object.freeze([
  'lai:sh:turnStartUp',
  'lai:sh:turnEndNoUp',
  'lai:sh:statUpCleared',
  'lai:sh:se1752',
]);

let inLiuhunGuHeal = false;

function hasLaiyinhateSoul(f) {
  return Boolean(
    f
    && f.monsterId === LAIYINHATE_ID
    && f.traits?.length > 0
    && (f.soul?.id == null || f.soul.id === 'effectIcon:1985'),
  );
}

export function fengxieLayers(fighter) {
  return Math.max(0, Math.min(4, fighter?.traitState?.['counter:fengxie']?.n ?? 0));
}

export function liuhunGuCount(fighter) {
  return Math.max(0, Math.min(4, fighter?.traitState?.['counter:liuhunGu']?.n ?? 0));
}

function syncLaiyinhateShieldBuckets(fighter) {
  const ts = ensureTraitState(fighter);
  const curShield = Math.max(0, fighter.shield ?? 0);
  if (curShield <= 0) {
    for (const k of SHIELD_SOURCE_KEYS) {
      if (ts[k]) ts[k].n = 0;
    }
    return;
  }
  let sum = 0;
  for (const k of SHIELD_SOURCE_KEYS) {
    sum += Math.max(0, ts[k]?.n ?? 0);
  }
  if (sum > curShield) {
    let excess = sum - curShield;
    for (const k of SHIELD_SOURCE_KEYS) {
      if (excess <= 0) break;
      const rec = ts[k];
      if (!rec || !(rec.n > 0)) continue;
      const drop = Math.min(rec.n, excess);
      rec.n -= drop;
      excess -= drop;
    }
  }
}

/**
 * 莱茵哈特四路独立源护盾（每源同源上限 400，异源可叠加至 1600）。
 * 对齐实机抓包：T4→T5 无强化 398→400、持续强化/重开无间地狱稳停 1200、消强补第 4 源至 1600。
 */
export function addLaiyinhateSourceShield(fighter, sourceKey, amount, cap, ctx) {
  if (!fighter || !(amount > 0) || !(cap > 0)) return 0;
  const ts = ensureTraitState(fighter);
  syncLaiyinhateShieldBuckets(fighter);
  const rec = ts[sourceKey] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  const room = Math.max(0, cap - (rec.n ?? 0));
  const want = Math.min(Math.floor(amount), room);
  ts[sourceKey] = rec;
  if (want <= 0) return 0;
  const gained = typeof ctx?.addShield === 'function' ? (ctx.addShield(fighter, want) ?? 0) : 0;
  rec.n = Math.min(cap, (rec.n ?? 0) + gained);
  return gained;
}

function applySelfHealModifiers(state, fighter, amount) {
  let eff = Math.max(0, Math.floor(amount ?? 0));
  if (!fighter || eff <= 0) return 0;
  if (queryRuleAny(RULE_CHANNELS.BLOCKS_HEAL, { fighter, state })) return 0;
  let reducePct = 0;
  for (const e of fighter.effects || []) {
    if (!e || e.delay) continue;
    if (e.turns != null && e.turns <= 0) continue;
    if (e.spec?.op === 'healReduce' && (e.spec.pct ?? 0) > 0) {
      reducePct += e.spec.pct;
    }
  }
  if (reducePct > 0) {
    eff = Math.max(0, Math.floor((eff * (100 - Math.min(100, reducePct))) / 100));
    if (eff <= 0) return 0;
  }
  eff = applyRuleMultipliers(RULE_CHANNELS.HEAL_MULTIPLIER, { fighter, state }, eff);
  if (eff <= 0) return 0;
  const side = state?.fighters?.indexOf(fighter) ?? -1;
  if (side >= 0 && state.fighters[1 - side]?.effects?.some(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'reduceFoeHealing',
  )) {
    eff = Math.floor(eff / 2);
  }
  return eff;
}

/**
 * 混沌地王莱茵哈特 1985 留魂之蛊（effectDes 470）：
 * - 每有 1 只每回合可触发 1 次（上限 m 次/回合）；
 * - 持有者每次回血（含满血调用回血）触发 1 只汲取 40 点真实伤害；
 * - 莱茵哈特在场时，汲取的 40 点体力恢复至莱茵哈特（遵守禁疗/减疗管线）。
 */
export function liuhunGuOnHeal(state, f, healed, hurtFn, restoreFn, { requested = healed, healFn = null } = {}) {
  if (inLiuhunGuHeal) return 0;
  if (!state || !isPvpBattle(state) || !f || f.hp <= 0) return 0;
  if (!((healed > 0) || (requested > 0))) return 0;
  const gu = liuhunGuCount(f);
  if (gu <= 0) return 0;
  const curRound = state.round ?? 0;
  const ts = ensureTraitState(f);
  const used = ts['lai:guProcs'];
  const count = used?.b === curRound ? (used.n ?? 0) : 0;
  if (count >= gu) return 0;

  ts['lai:guProcs'] = { k: 'counter', a: 1, p: 0, l: 0, b: curRound, e: 0, n: count + 1 };
  const drained = typeof hurtFn === 'function' ? hurtFn(f, 40) : 0;
  const foe = state.fighters?.find((other) => other !== f);
  if (drained > 0 && foe?.monsterId === LAIYINHATE_ID && foe.hp > 0) {
    inLiuhunGuHeal = true;
    try {
      if (typeof healFn === 'function') {
        healFn(foe, drained);
      } else if (typeof restoreFn === 'function') {
        const eff = applySelfHealModifiers(state, foe, drained);
        if (eff > 0) restoreFn(foe, eff);
      }
    } finally {
      inLiuhunGuHeal = false;
    }
  }
  return drained;
}

function triggerSe1752OnShieldVanish(fighter, foe, ctx) {
  if (!fighter?.effects?.length || !foe || foe.hp <= 0) return false;
  const drainBreaks = fighter.effects.filter((e) => !e.delay && e.spec?.op === 'onShieldBreakDrainPp');
  if (!drainBreaks.length) return false;
  fighter.effects = fighter.effects.filter((e) => e.spec?.op !== 'onShieldBreakDrainPp');
  for (const fx of drainBreaks) {
    const { removed: lost } = drainFrom({ ...ctx, self: fighter }, foe, fx.spec.drain, 'fixed');
    const avail = (foe.moves || []).filter((m) => m.pp > 0);
    const picked = [];
    const rand = typeof ctx?.random === 'function' ? ctx.random : Math.random;
    for (let i = 0; i < (fx.spec.ppZero ?? 0) && avail.length; i++) {
      const j = Math.floor(rand() * avail.length);
      picked.push(avail.splice(j, 1)[0]);
    }
    if (picked.length > 0) clearMoveSlotsPp(foe, picked, ctx);
    ctx?.log?.(`${fighter.name} 护盾消失，吸取 ${lost} 体力并令对手随机 ${fx.spec.ppZero} 技能 PP 归零`);
  }
  return true;
}

function tryFengxieStripFoeShield(self, foe, ctx) {
  if (!self || self.hp <= 0 || !foe) return false;
  if (fengxieLayers(self) <= 0) return false;
  if (!((foe.shield ?? 0) > (self.shield ?? 0))) return false;
  // 封邪之嶂消除对手护盾不属于击破对手护盾
  breakShield(foe, self, ctx, { triggerBreak: false });
  ctx?.log?.(`${self.name} 封邪之嶂消除了 ${foe.name} 的护盾`);
  return true;
}

function handleLaiyinhateAfterDamage(ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self || self.hp <= 0) return false;
  if (
    ['fixed', 'percent'].includes(ctx.channel)
    && (ctx.damageAmount ?? 0) > effectiveMaxHpOf(self) / 3
    && (self.shield ?? 0) > 0
  ) {
    const g = healSafe(ctx, self, self.shield);
    ctx.log?.(`${self.name} 受到高额固/粉伤，恢复等同于护盾值的 ${g} 点体力`);
    return true;
  }
  return false;
}

export const laiyinhate3516 = defineSpirit({
  id: LAIYINHATE_ID,
  slug: 'laiyinhate',
  name: '混沌地王莱茵哈特',
  soulId: 'effectIcon:1985',
  coreMoveIds: [38008, 29102, 25873, 38009, 38010, 31524, 25872, 31528, 31526, 31529],
  soulTextIncludes: ['封邪之嶂', '留魂之蛊'],
  families: ['meta-lai-1985'],
  assumptions: [LAI_1985_ASSUMPTION],

  state: {
    stay: [...SHIELD_SOURCE_KEYS],
    turn: ['lai:noUpEndDrain'],
  },

  // 兼容直接挂载 `{ op: 'laiyinhateAfterDamage', hook: 'afterDamage' }` 的核心单测
  primitives: {
    laiyinhateAfterDamage(_node, ctx) {
      return handleLaiyinhateAfterDamage(ctx);
    },
  },

  rules: {
    [RULE_CHANNELS.GRANT_PRIMARY_MARK]: {
      priority: 50,
      fn: ({ fighter, log }) => {
        if (!fighter || fighter.monsterId !== 3516) return false;
        const ts = fighter.traitState ?? (fighter.traitState = {});
        const rec = ts['counter:fengxie'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        const before = rec.n ?? 0;
        rec.n = Math.min(4, before + 1);
        ts['counter:fengxie'] = rec;
        if (rec.n > before) log?.(`${fighter.name} 获得 1 层「封邪之嶂」（当前 ${rec.n}/4）`);
        return rec.n > before;
      },
    },

    [RULE_CHANNELS.ON_HEAL_COMMITTED]: {
      priority: 50,
      fn: ({ state, fighter, amount, requested, hurt, restore, heal }) => {
        const drained = liuhunGuOnHeal(state, fighter, amount, hurt, restore, {
          requested: requested ?? amount,
          healFn: heal,
        });
        return drained > 0;
      },
    },

    [RULE_CHANNELS.BENCH_SHIELD_SHARE_LAYERS]: {
      priority: 50,
      fn: ({ state, target, targetSide, log }) => {
        if (!state || !target || !isPvpBattle(state)) return 0;
        if (target.monsterId === LAIYINHATE_ID) return 0;
        if (isOffFieldTargetBlocked(state)) return 0;
        const team = state.teams?.[targetSide];
        if (!Array.isArray(team)) return 0;
        const benchLai = team.find((m) => m && m !== target && m.monsterId === LAIYINHATE_ID && !m.vanished);
        if (!benchLai) return 0;
        const layers = fengxieLayers(benchLai);
        if (layers <= 0) return 0;
        if (queryRuleAny(RULE_CHANNELS.OFF_FIELD_INTERCEPT, { state, sourceSide: targetSide, targetSide, log })) {
          return 0;
        }
        return layers;
      },
    },

    [RULE_CHANNELS.ON_STAT_UP_CLEARED]: {
      priority: 50,
      fn: ({ victim, clearedCount, ctx }) => {
        if (!(clearedCount > 0) || !victim || victim.hp <= 0) return false;
        if (!isPvpBattle(ctx?.state) || !hasLaiyinhateSoul(victim)) return false;
        const ts = ensureTraitState(victim);
        const fx = ts['counter:fengxie'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        if (fx.n < 4) fx.n += 1;
        ts['counter:fengxie'] = fx;
        const gained = addLaiyinhateSourceShield(victim, 'lai:sh:statUpCleared', 400, 400, ctx);
        ctx?.log?.(`${victim.name} 能力提升被消除，获得 1 层封邪之嶂（${fx.n}/4）${gained > 0 ? `与 ${gained} 点护盾` : ''}`);
        return true;
      },
    },

    // S6-1: 对手使用攻击技能但被盔/未命中/失明拦截时，封邪之嶂仍判定消除对手更高护盾
    [RULE_CHANNELS.ON_SKILL_FAILED]: {
      priority: 120,
      fn: ({ self, target, move, state, ctx }) => {
        if (!isPvpBattle(state) || !hasLaiyinhateSoul(target)) return false;
        if (!move || ![1, 2].includes(Number(move.Category))) return false;
        return tryFengxieStripFoeShield(target, self, ctx);
      },
    },
  },

  timings: {
    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      const hasUp = STAT_KEYS.some((k) => (self.stages?.[k] ?? 0) > 0);
      if (hasUp) {
        addLaiyinhateSourceShield(self, 'lai:sh:turnStartUp', 400, 400, ctx);
      } else {
        ensureTraitState(self)['lai:noUpEndDrain'] = {
          k: 'mark', a: 1, p: 0, l: 0, b: getRound(ctx), e: 0,
        };
      }
      return true;
    },

    afterHit(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      return tryFengxieStripFoeShield(self, foe, ctx);
    },

    afterDamage(ctx) {
      return handleLaiyinhateAfterDamage(ctx);
    },

    battlePhaseEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0) return false;
      const ts = ensureTraitState(self);
      const roundNum = getRound(ctx);
      if (ts['lai:noUpEndDrain']?.b === roundNum && foe?.hp > 0) {
        ts['lai:noUpEndDrain'].b = -1;
        const amt = Math.floor(effectiveMaxHpOf(foe) / 3);
        const { removed: dealt } = drainFrom(ctx, foe, amt, 'percent');
        if (amt > 0) {
          addLaiyinhateSourceShield(self, 'lai:sh:turnEndNoUp', Math.min(400, amt), 400, ctx);
        }
        ctx.log?.(`${self.name} 无强化回合末吸取 ${dealt} 点体力并获得护盾`);
      }
      // S5: 战斗阶段结束时护盾值为 400 正整数倍 -> 为对手种下 1 只留魂之蛊（上限 4）
      const sh = self.shield ?? 0;
      if (sh > 0 && sh % 400 === 0 && foe?.hp > 0) {
        const fSt = ensureTraitState(foe);
        const gu = fSt['counter:liuhunGu'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        if (gu.n < 4) {
          gu.n += 1;
          fSt['counter:liuhunGu'] = gu;
          ctx.log?.(`${self.name} 护盾为 ${sh}（400 的倍数），为 ${foe.name} 种下 1 只留魂之蛊（当前 ${gu.n}/4）`);
        }
      }
      return true;
    },

    onKo(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp > 0 || !ctx.state) return false;
      const side = ctx.side ?? ctx.state.fighters?.indexOf(self);
      const foeSide = side >= 0 ? 1 - side : -1;
      const foeList = foeSide >= 0 && ctx.state.teams?.[foeSide]
        ? ctx.state.teams[foeSide]
        : (ctx.foe ? [ctx.foe] : []);
      let reduced = false;
      for (const f of foeList) {
        const gu = f?.traitState?.['counter:liuhunGu'];
        if (gu && gu.n > 0) {
          gu.n -= 1;
          reduced = true;
        }
      }
      return reduced;
    },
  },

  sideEffects: {
    // 605 (地面撕裂): 自身体力高/低于对手时附加自身当前/最大体力 {2}% 百分比伤害 (boss 有效)
    605: {
      shape: 'bnp',
      label: '体力差附加百分比伤害',
      skillEffect(c, a, h) {
        if (!c.self || !c.target || c.target.hp <= 0) return false;
        const cond = a[0] === 1 ? c.self.hp > c.target.hp : c.self.hp < c.target.hp;
        if (!cond) return false;
        const ref = a[1] === 0 ? c.self.hp : effectiveMaxHpOf(c.self);
        const dealt = h.applyPink(c, c.target, Math.floor((ref * a[2]) / 100));
        c.log?.(`${c.target.name} 受到 ${dealt} 点百分比伤害`);
        return true;
      },
    },

    // 1077 (冥府真诰 / 亡灵律动): {0} 回合内对手使用攻击技能后令其 {1}，未触发则对手下 {2} 回合属性技能无效 (boss 无效)
    1077: {
      shape: 'tDt',
      label: '受攻附异常或封属',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self) return false;
        h.grantTurn(c.self, 1077, a[0], {
          spec: { op: 'onFoeAttackStatusOrBlock', statusIdx: a[1], blockTurns: a[2] },
        });
        c.log?.(`${c.self.name} ${a[0]} 回合内对手攻击后触发异常，未触发则令其下 ${a[2]} 回合属性技无效`);
        return true;
      },
    },

    // 1087 (王·伏尸沓岳 / 混沌焦土断): 反转自身能力下降（boss 有效）；反转成功则对手下 {0} 回合技能无效（绑自身 actsOn:'foe'，boss 无效）
    1087: {
      shape: 't',
      label: '反弱追加龙威',
      skillEffect(c, a, h) {
        if (!c.self) return false;
        const { changed: flipped } = reverseStatDowns(c, c.self, { respectLock: true });
        if (!flipped) return false;
        c.log?.(`${c.self.name} 反转了自身能力下降状态`);
        if ((c.state?.boss ?? 0) === 0 && c.target?.hp > 0) {
          h.delayedAura(c, 1087, a[0], { op: 'blockAttack', actsOn: 'foe', chance: 100 }, c.self);
          h.delayedAura(c, 1087, a[0], { op: 'blockStatus', actsOn: 'foe', chance: 100 }, c.self);
          c.log?.(`${c.self.name} 反转成功，${c.target.name} 下 ${a[0]} 回合技能无效`);
        }
        return true;
      },
    },

    // 1280 (混沌焦土断): 附加自身当前体力 {0}% 百分比伤害，每次使用 +{1}%，最高 {2}% (boss 有效)
    1280: {
      shape: 'ppp',
      label: '递增当前体力百分比伤害',
      skillEffect(c, a, h) {
        if (!c.self || !c.target || c.target.hp <= 0) return false;
        const st = ensureTraitState(c.self);
        const rec = st['counter:1280'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        const pct = Math.min(a[2], a[0] + rec.n * a[1]);
        rec.n += 1;
        st['counter:1280'] = rec;
        const dealt = h.applyPink(c, c.target, Math.floor((c.self.hp * pct) / 100));
        c.log?.(`${c.self.name} 附加自身当前体力 ${pct}%（${dealt} 点）百分比伤害`);
        return true;
      },
    },

    // 1281 (王·昏天灭地): 消耗自身全部护盾造等量固伤（不触发魂印破盾，触发 SE#1752 护盾消失）；>300 附 1/3 粉，<300 吃 1/3 月亮 (boss 有效)
    1281: {
      shape: '',
      label: '耗盾固伤与1/3粉伤',
      skillEffect(c, _a, h) {
        const sh = c.self?.shield ?? 0;
        if (sh <= 0 || !c.target || c.target.hp <= 0) return false;
        breakShield(c.self, c.target, c, { triggerBreak: false });
        syncLaiyinhateShieldBuckets(c.self);
        triggerSe1752OnShieldVanish(c.self, c.target, c);
        h.hurt(c, c.target, { fixed: sh }, 'fixed');
        if (c.target.hp > 0) {
          const third = Math.floor(effectiveMaxHpOf(c.self) / 3);
          if (sh > 300) {
            h.applyPink(c, c.target, third);
          } else if (sh < 300) {
            const g = h.skillHeal(c, c.self, third);
            if (g > 0) h.applyPink(c, c.target, g);
          }
        }
        c.log?.(`${c.self.name} 消耗全部 ${sh} 点护盾造成等量固伤`);
        return true;
      },
    },

    // 1626 (王·天乖陆离): 后出手时将当回合护盾承伤值的 {0}% 以百分比伤害反弹给对手 (boss 无效)
    1626: {
      shape: 'p',
      label: '后手反弹护盾承伤',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if (c.movedFirst !== false || !((c.self?.shieldLostThisRound ?? 0) > 0) || !c.target || c.target.hp <= 0) {
          return false;
        }
        const ref = Math.floor((c.self.shieldLostThisRound * a[0]) / 100);
        const dealt = h.applyPink(c, c.target, ref);
        c.log?.(`${c.self.name} 后手将护盾承伤的 ${a[0]}%（${dealt} 点）以百分比伤害反弹`);
        return true;
      },
    },

    // 1752 (无间地狱): 获得 {0} 独立源护盾；护盾消失时吸取对手 {1} 固定体力并令对手随机 {2} 个技能 PP 归零 (boss 有效)
    1752: {
      shape: 'nnn',
      label: '护盾消失吸血清PP',
      skillEffect(c, a, h) {
        if (!c.self) return false;
        addLaiyinhateSourceShield(c.self, 'lai:sh:se1752', a[0], a[0], c);
        h.grantTurn(c.self, 1752, null, {
          spec: { op: 'onShieldBreakDrainPp', drain: a[1], ppZero: a[2] },
        });
        return true;
      },
    },

    // 2318 (王·天乖陆离): 消耗全部护盾附 100%+40×⌊盾/400⌋ 百分比伤害；视为护盾被击破 (boss 无效)
    2318: {
      shape: '',
      label: '主动炸盾与破盾联动',
      skillEffect(c, _a, h) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        const sh = c.self?.shield ?? 0;
        if (sh <= 0) return false;
        breakShield(c.self, c.target, c, { triggerBreak: false });
        syncLaiyinhateShieldBuckets(c.self);
        const bonus = Math.floor(sh / 400) * 40;
        const dealt = c.target?.hp > 0 ? h.applyPink(c, c.target, sh + bonus) : 0;
        c.log?.(`${c.self.name} 主动击破全部 ${sh} 点护盾，附加 ${dealt} 点百分比伤害`);
        // 视为护盾被击破 -> 触发魂印 S1 + SE#1752 护盾消失反制
        procShieldBreakAuras(c.self, c.target, c);
        return true;
      },
    },

    // 2319 (王·伏尸沓岳): 附自身双防和 {0}%（每只留魂之蛊 +{1}%）百分比伤害；未受粉则先封邪 +{2} 再按层数种留魂之蛊 (boss 无效)
    2319: {
      shape: 'ppn',
      label: '双防粉伤或封邪种蛊',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target || c.target.hp <= 0) return false;
        const worms = liuhunGuCount(c.target);
        const pct = a[0] + worms * a[1];
        const dualDef = (c.self.stats?.def ?? 300) + (c.self.stats?.spDef ?? 300);
        const amt = Math.floor((dualDef * pct) / 100);
        const dealt = h.applyPink(c, c.target, amt, 'percent');
        if (dealt <= 0 && c.target.hp > 0) {
          const selfSt = ensureTraitState(c.self);
          const fx = selfSt['counter:fengxie'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
          fx.n = Math.min(4, (fx.n ?? 0) + (a[2] || 1));
          selfSt['counter:fengxie'] = fx;
          const foeSt = ensureTraitState(c.target);
          const gu = foeSt['counter:liuhunGu'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
          gu.n = Math.min(4, (gu.n ?? 0) + fx.n);
          foeSt['counter:liuhunGu'] = gu;
          c.log?.(`${c.target.name} 未受百分比伤害，${c.self.name} 封邪之嶂增至 ${fx.n} 层并为对手种下留魂之蛊（当前 ${gu.n} 只）`);
        }
        return true;
      },
    },
  },
});

registerSpiritPlugin(laiyinhate3516);
