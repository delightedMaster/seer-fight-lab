/**
 * #5000 圣灵谱尼 (effectIcon:753) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:753`，七封印复合魂印）：
 *   - S1 圣洁（`boss有效`）：常驻免疫受到的异常状态和能力下降状态。
 *   - S2 元素（`boss无效`）：登场消除对手回合类效果，成功则令对手下 1 次技能（攻/属）无效（`NEGATE_INCOMING_SKILL`）。
 *   - S3 永恒（`boss无效`）：回合开始时若自身当前体力严格高于对手，则当回合所有技能必定先手（`FORCED_FIRST_TIER` tier=3）。
 *   - S4 虚无（`boss无效`, Gap Audit L193 修复）：受到攻击红伤后，经 `INTERCEPT_ATTACK_BLOCK`
 *     同时拦截下 1 次攻击伤害（`channel === 'attack'`）与属性伤害（`channel === 'attribute'`），
 *     不挡命中效果、粉伤/真伤，且尊重 `ignoreAttackImmune` / `ignoreDamageImmunity`。
 *   - S5 能量（`boss有效`）：战斗阶段结束时，按自身已损失体力 50% 附加百分比伤害（早于生命与轮回）。
 *   - S6 生命（`boss有效`）：战斗阶段结束时，回复自身最大体力 1/4 并无放回随机最多 2 个未满 PP 技能各 +1 PP。
 *   - S7 轮回（`boss无效`, Gap Audit L194 修复）：每场限 1 次，首次于对手出手回合受致死伤时当回合锁 1 血，
 *     于 `ON_ROUND_LIFECYCLE` (`preRoundSnap`) 同步快照 HP/PP/能力等级（避免被回合初伤害污染），
 *     并于 `postTick` 强制回档体力（无视封回血）、PP 与能力等级。
 * - 专属核心技能 SideEffects（仅 3 项；共享 `1217` 留存 `meta-batch9a.mjs`，通用 `1237/1239/677/1005` 等留存原文件）：
 *   - 1236 (圣光吟诵): 4回合内对手使用攻击技能伤害前附加对手最大体力 1/3 百分比伤害（后手+1）
 *   - 1238 (光荣之梦): 全属性+1，对手不为混沌系(222)时强化翻倍
 *   - 1240 (神灵救世光): 未击败对手，下 1 次自身使用任意技能（经 `ON_FOE_ACTION_OBSERVE` 覆盖 failed/preAfterAttack）
 *     附加自身最大体力 1/3 固定伤害（非回合类，离场清除）
 */
import {
  RULE_CHANNELS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  hasTraitOp,
  isApprox,
  getSelf,
  getFoe,
  getRound,
} from '../kernel/index.mjs';
import { applyChanneledDamage } from '../effects/ops.mjs';

export const PUNI_5000_ID = 5000;

const isMovedLast = (c) => (c.turnIndex != null ? c.turnIndex > 0 : c.movedFirst === false);

function sampleWithoutReplacement(items, count, rng = Math.random) {
  if (!Array.isArray(items) || count <= 0) return [];
  if (count >= items.length) return [...items];
  const pool = [...items];
  const out = [];
  for (let i = 0; i < count; i++) {
    const idx = Math.floor(rng() * pool.length);
    out.push(pool.splice(idx, 1)[0]);
  }
  return out;
}

function clearTurnEffectsFallback(fighter) {
  if (!fighter?.effects?.length) return 0;
  const before = fighter.effects.length;
  fighter.effects = fighter.effects.filter(
    (e) => !(e.kind === 'round' || (e.kind === 'turn' && !e.countBased && e.turns != null && e.origin !== 'trait')),
  );
  return before - fighter.effects.length;
}

function invokeClearTurnEffects(foe, clearFn) {
  if (!foe) return false;
  if (typeof clearFn === 'function') {
    const res = clearFn(foe);
    if (typeof res === 'boolean') return res;
    return (res?.cleared ?? 0) > 0;
  }
  return clearTurnEffectsFallback(foe) > 0;
}

function runPuniAtkPercentSpec(spec, ctx) {
  if (!spec?.op || !ctx) return false;
  const self = ctx.self;
  const target = ctx.target ?? ctx.foe;
  if (!self || self.hp <= 0 || !target || target.hp <= 0) return false;
  const denom = Math.max(1, spec.denom ?? 3);
  const raw = Math.floor(target.maxHp / denom);
  if (raw <= 0) return false;
  const log = ctx.log ?? (() => {});
  const random = ctx.random ?? Math.random;
  const safeCtx = { ...ctx, self, target, foe: target, log, random };
  const dealt = applyChanneledDamage(safeCtx, target, raw, 'percent');
  log(`${self.name}「圣光吟诵」触发，对 ${target.name} 附加 ${dealt} 点百分比伤害`);
  return dealt > 0;
}

// ==================== 圣灵谱尼 (5000 / effectIcon:753) Helpers ====================

export function hasPuniSoul(fighter) {
  return hasTraitOp(fighter, 'puniTurnStart');
}

/** 圣洁（boss 有效）：常驻免疫异常状态。 */
export function puniBlocksStatus(fighter) {
  return hasPuniSoul(fighter);
}

/** 圣洁（boss 有效）：常驻免疫能力下降。 */
export function puniBlocksStatDown(fighter) {
  return hasPuniSoul(fighter);
}

/** 永恒（PvP）：本回合是否触发魂印必先。 */
export function puniHasSoulAlwaysFirst(fighter, round) {
  if (!hasPuniSoul(fighter) || round == null) return false;
  return fighter.traitState?.puniAlwaysFirstRound === round;
}

/**
 * 虚无（Gap Audit L193 修复）：
 * 若持有虚无标记且不无视伤害/攻击免疫，消耗标记并阻挡本次攻击伤害（`attack`）或属性伤害（`attribute`）。
 * 不阻挡命中效果与粉伤/真伤/直接伤害。
 */
export function puniTryConsumeXuwuBlock(defender, move, _state, log, opts = {}) {
  if (!defender?.traitState || !(defender.traitState.puniXuwu > 0)) return false;
  const channel = opts?.channel ?? 'attack';
  if (channel !== 'attack' && channel !== 'attribute') return false;
  if (channel === 'attack' && move?.Category != null && ![1, 2].includes(Number(move.Category))) return false;
  if (opts?.ignoreAttackImmune || move?.ignoreDamageImmunity || move?.ignoreAttackImmune) return false;
  defender.traitState.puniXuwu = 0;
  log?.(`${defender.name} 触发「虚无」，免疫本次${channel === 'attribute' ? '属性' : '攻击'}伤害`);
  return true;
}

/** 元素：若对手圣谱持有 puniElemNullFoe，消耗之并令 actor 本次技能（攻/属）无效。 */
export function puniConsumeElemNullFoe(actor, opponent, log) {
  if (!opponent?.traitState || !(opponent.traitState.puniElemNullFoe > 0)) return false;
  opponent.traitState.puniElemNullFoe = 0;
  log?.(`${opponent.name}「元素」生效，令 ${actor?.name ?? '对手'} 本次技能无效`);
  return true;
}

/** 圣谱离场时清除在场标记（元素封技、虚无、永恒必先、轮回武装、1240 次数标记；保留 puniSamsaraUsed）。 */
export function puniClearOnLeave(fighter) {
  if (!fighter?.traitState) return;
  delete fighter.traitState.puniElemNullFoe;
  delete fighter.traitState.puniXuwu;
  delete fighter.traitState.puniAlwaysFirstRound;
  delete fighter.traitState.puniSamsaraArmedRound;
  delete fighter.traitState.puni1240Charges;
  delete fighter.traitState.puni1240Denom;
  delete fighter.traitState.puniHpSnapRound;
}

/**
 * 选招/行动提交后（`preRoundSnap`）同步记录轮回 HP、PP 与能力等级快照（Gap Audit L194 修复）。
 * 防止回合初先结算伤害（如房主先结算/登场反伤）污染 `puniHpSnap`。
 */
export function puniCaptureActionSnapshot(fighter, round = null) {
  if (!hasPuniSoul(fighter)) return false;
  const ts = ensureTraitState(fighter);
  ts.puniHpSnap = fighter.hp;
  if (round != null) ts.puniHpSnapRound = round;
  else delete ts.puniHpSnapRound;
  ts.puniPpSnap = (fighter.moves || []).map((m) => m?.pp ?? 0);
  ts.puniStageSnap = { ...(fighter.stages || {}) };
  return true;
}

/**
 * 轮回免死（PvP，每场限触发 1 个回合）：
 * 对手本回合使用技能致死时触发并锁 1 血；同回合内再次致死也保持 1 血。
 */
export function puniTrySamsaraSurvive(fighter, state, foeActedThisRound, log) {
  if (!fighter || (state?.boss ?? 0) !== 0 || !hasPuniSoul(fighter)) return false;
  const ts = ensureTraitState(fighter);
  const round = state?.round ?? 0;
  if (ts.puniSamsaraArmedRound === round) {
    fighter.hp = 1;
    log?.(`${fighter.name}「轮回」本回合持续生效，保留 1 点体力`);
    return true;
  }
  if (!ts.puniSamsaraUsed && foeActedThisRound) {
    ts.puniSamsaraUsed = true;
    ts.puniSamsaraArmedRound = round;
    fighter.hp = 1;
    log?.(`${fighter.name} 触发「轮回」，保留 1 点体力，回合结束后恢复状态`);
    return true;
  }
  return false;
}

/** 轮回回合末结算：强制重置体力（无视封回血）、还原 PP 与能力等级快照。 */
export function puniResolveSamsaraTurnEnd(fighter, state, log) {
  if (!fighter?.traitState) return false;
  const ts = fighter.traitState;
  const round = state?.round ?? 0;
  if (ts.puniSamsaraArmedRound !== round) return false;
  delete ts.puniSamsaraArmedRound;

  const snapHp = ts.puniHpSnap ?? fighter.maxHp;
  fighter.hp = Math.min(fighter.maxHp, Math.max(0, snapHp));
  if (Array.isArray(ts.puniPpSnap) && Array.isArray(fighter.moves)) {
    for (let i = 0; i < Math.min(ts.puniPpSnap.length, fighter.moves.length); i++) {
      if (fighter.moves[i]) fighter.moves[i].pp = ts.puniPpSnap[i];
    }
  }
  if (ts.puniStageSnap && typeof ts.puniStageSnap === 'object') {
    fighter.stages = { ...ts.puniStageSnap };
  }
  log?.(`${fighter.name}「轮回」结算：恢复至本回合初始体力（${fighter.hp}/${fighter.maxHp}）、PP 与能力等级`);
  return true;
}

/** 1240（神灵救世光）次数消耗：自身下 1 次使用任意技能时附加自身最大体力 1/denom 固定伤害。 */
export function consumePuni1240Charge(self, target, ctx) {
  if (!self?.traitState || !(self.traitState.puni1240Charges > 0)) return 0;
  const denom = Math.max(1, self.traitState.puni1240Denom || 3);
  self.traitState.puni1240Charges -= 1;
  if (self.traitState.puni1240Charges <= 0) {
    delete self.traitState.puni1240Charges;
    delete self.traitState.puni1240Denom;
  }
  if (!target || target.hp <= 0) return 0;
  const raw = Math.floor(self.maxHp / denom);
  if (raw <= 0) return 0;
  const dealt = applyChanneledDamage({ ...ctx, self, target, foe: target }, target, raw, 'fixed');
  ctx?.log?.(`${self.name}「神灵救世光」后续生效，对 ${target.name} 附加 ${dealt} 点固定伤害`);
  return dealt;
}

// ==================== 单文件插件注册 ====================

export const shenglingPuni5000 = defineSpirit({
  id: PUNI_5000_ID,
  slug: 'shengling-puni',
  name: '圣灵谱尼',
  soulId: 'effectIcon:753',
  coreMoveIds: [31143, 31141, 31140, 25679, 25678],
  compilerPriority: 200,
  soulTextIncludes: ['虚无：', '轮回', '圣洁', '永恒：'],
  families: ['meta-puni-5000'],

  observe(f, ctx, out) {
    const ts = f.traitState;
    const r = ctx?.state?.round ?? -1;
    out.reviveAvailable = ts?.puniSamsaraUsed ? 0 : 1;
    out.s0 = (ts?.puniXuwu ?? 0) > 0 ? 1 : 0;
    out.s1 = Math.min(1, (ts?.puni1240Charges ?? 0) / 3);
    out.s2 = ts?.puniAlwaysFirstRound === r ? 1 : 0;
  },
  assumptions: [
    '圣灵谱尼（753）：虚无受攻伤后免疫下1次技能伤害（含攻击与属性伤害）；元素登场消回合，成功则敌下1次技能无效；能量战阶末附自身已损体力50%粉伤（boss有效）；生命战阶末回1/4最大体力并随机2个未满PP技回1PP（boss有效）；轮回首次于对手出手回合受致死伤保留并于回合末恢复体力/PP/能力至选招后状态；永恒回合初体力高于敌则必先；圣洁免疫异常与弱化（boss有效）',
  ],

  // 仅登记在场清理键；puniSamsaraUsed 为全场持久标记，严禁放入 stay！
  state: {
    stay: [
      'puniElemNullFoe',
      'puniXuwu',
      'puniAlwaysFirstRound',
      'puniSamsaraArmedRound',
      'puni1240Charges',
      'puni1240Denom',
    ],
    onLeave(fighter) {
      puniClearOnLeave(fighter);
    },
  },

  rules: {
    // S1 圣洁（boss 有效）：常驻免疫异常状态
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 140,
      fn: ({ fighter }) => puniBlocksStatus(fighter),
    },
    // S1 圣洁（boss 有效）：常驻免疫能力下降
    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 110,
      fn: ({ fighter }) => puniBlocksStatDown(fighter),
    },
    // S2 元素（替代 turn-phases.mjs:163）：登场断回合成功后令对手下 1 次技能无效
    [RULE_CHANNELS.NEGATE_INCOMING_SKILL]: {
      priority: 20,
      fn: ({ actor, opponent, log }) => puniConsumeElemNullFoe(actor, opponent, log),
    },
    // S3 永恒：体力严格高于对手时当回合必先（tier 3）
    [RULE_CHANNELS.FORCED_FIRST_TIER]: {
      priority: 30,
      fn: ({ fighter, state }) => (puniHasSoulAlwaysFirst(fighter, state?.round) ? 3 : 0),
    },
    // S4 虚无（Gap Audit L193 修复，替代 damage-pipeline.mjs:505 并覆盖 engine.mjs:1058 attribute 通道）
    [RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK]: {
      priority: 25,
      fn: ({ target, move, amount, channel, ignoreAttackImmune, state, log }) => {
        if (channel !== 'attack' && channel !== 'attribute') return false;
        if (!(amount > 0)) return false;
        return puniTryConsumeXuwuBlock(target, move, state, log, { channel, ignoreAttackImmune });
      },
    },
    // S7 轮回免死
    [RULE_CHANNELS.LETHAL_SURVIVE]: {
      priority: 10,
      fn: ({ fighter, state, foeActed, log }) => puniTrySamsaraSurvive(fighter, state, foeActed, log),
    },
    // S7 轮回快照（Gap Audit L194 修复）与回合末回档（替代 engine.mjs:2500 & 4219）
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 20,
      fn: ({ phase, state, fs, endOrder, log }) => {
        if (phase === 'preRoundSnap') {
          let any = false;
          for (const f of fs || []) {
            if (puniCaptureActionSnapshot(f, state?.round)) any = true;
          }
          return any;
        }
        if (phase === 'postTick') {
          let any = false;
          for (const f of endOrder || []) {
            if (puniResolveSamsaraTurnEnd(f, state, log)) any = true;
          }
          return any;
        }
        return false;
      },
    },
    // SE#1240 神灵救世光后续消耗（替代 engine.mjs:3219 & 3883）
    [RULE_CHANNELS.ON_FOE_ACTION_OBSERVE]: {
      priority: 20,
      fn: ({ phase, actor, defender, ctx }) => {
        if (phase !== 'failed' && phase !== 'preAfterAttack') return false;
        if (!actor || actor.hp <= 0 || !defender || defender.hp <= 0) return false;
        return consumePuni1240Charge(actor, defender, ctx) > 0;
      },
    },
  },

  primitives: {
    puniOnEntry(_node, ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe || foe.hp <= 0 || isApprox(ctx)) return false;
      const clearFn = ctx.clearTurnEffects ?? ctx.clearRound;
      if (typeof clearFn !== 'function') return false;
      const cleared = invokeClearTurnEffects(foe, clearFn);
      if (!cleared) return false;
      ensureTraitState(self).puniElemNullFoe = 1;
      ctx.log?.(`${self.name} 登场触发「元素」，消除 ${foe.name} 回合类效果，令对手下 1 次技能无效`);
      return true;
    },

    puniTurnStart(_node, ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || isApprox(ctx)) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);

      // Gap Audit L194: 若本回合 preRoundSnap 已采集 HP 快照则保留，避免回合初伤害污染；
      // 直接单测调用时兜底采集当前体力。
      if (ts.puniHpSnapRound !== round || ts.puniHpSnap == null) {
        ts.puniHpSnap = self.hp;
        ts.puniHpSnapRound = round;
      }
      if (ts.puniSamsaraArmedRound != null && ts.puniSamsaraArmedRound !== round) {
        delete ts.puniSamsaraArmedRound;
      }

      // 永恒（PvP）：体力严格高于对手当回合必先
      if ((ctx.state?.boss ?? 0) === 0) {
        if (foe && self.hp > foe.hp) {
          ts.puniAlwaysFirstRound = round;
          ctx.log?.(`${self.name} 触发「永恒」，体力高于对手，当回合必定先手`);
        } else if (ts.puniAlwaysFirstRound === round) {
          delete ts.puniAlwaysFirstRound;
        }
      }
      return true;
    },

    puniOnDamaged(_node, ctx) {
      const self = getSelf(ctx);
      if (!self || self.hp <= 0 || isApprox(ctx)) return false;
      if (!((ctx.dealt ?? 0) > 0)) return false;
      ensureTraitState(self).puniXuwu = 1;
      ctx.log?.(`${self.name} 触发「虚无」，免疫下 1 次技能伤害`);
      return true;
    },

    puniBattlePhaseEnd(_node, ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || isApprox(ctx)) return false;

      // 1. 先能量：按已损体力 50% 附加百分比伤害
      if (foe && foe.hp > 0 && self.hp < self.maxHp) {
        const lost = self.maxHp - self.hp;
        const pctDmg = Math.floor(lost * 0.5);
        if (pctDmg > 0) {
          const dealt = applyChanneledDamage(ctx, foe, pctDmg, 'percent');
          ctx.log?.(`${self.name} 触发「能量」，对 ${foe.name} 附加 ${dealt} 点百分比伤害`);
        }
      }

      // 2. 后生命：回复 1/4 最大体力 + 无放回随机最多 2 个未满 PP 技能各 +1 PP
      const healAmt = Math.floor(self.maxHp / 4);
      const gained = typeof ctx.heal === 'function'
        ? ctx.heal(self, healAmt)
        : (() => {
            const before = self.hp;
            self.hp = Math.min(self.maxHp, self.hp + healAmt);
            return self.hp - before;
          })();
      const needPp = (self.moves || []).filter((m) => m && m.maxPp != null && m.pp < m.maxPp);
      const picked = sampleWithoutReplacement(needPp, 2, ctx.random ?? Math.random);
      for (const sl of picked) {
        sl.pp = Math.min(sl.maxPp, sl.pp + 1);
      }
      const ppMsg = picked.length > 0 ? `，并恢复 ${picked.length} 项技能各 1 点 PP` : '';
      ctx.log?.(`${self.name} 触发「生命」，恢复 ${gained} 点体力${ppMsg}`);
      return true;
    },
  },

  soulRules: [
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'puniOnEntry' }] },
    { hook: 'turnStart', op: 'puniTurnStart' },
    { hook: 'onDamaged', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'puniOnDamaged' }] },
    { hook: 'battlePhaseEnd', op: 'puniBattlePhaseEnd' },
  ],

  specOps: {
    puniFoeAtkPercent: {
      phases: [SPEC_OP_PHASES.FOE_ATTACK_PRE],
      run: runPuniAtkPercentSpec,
    },
    puniAtkPercent: {
      phases: [],
      run: runPuniAtkPercentSpec,
    },
  },

  // 仅注册 3 项 5000 专属 SideEffect（共享 1217 留存 meta-batch9a.mjs，通用 1237/1239/677/1005 留存原文件）
  sideEffects: {
    // 1236 (圣光吟诵 [4, 3]): {0}回合内若对手使用攻击技能造成伤害前附加对手最大体力1/{1}百分比伤害（后手+1）
    1236: {
      shape: 'tf',
      label: '圣光吟诵',
      after(c, a, h) {
        const turns = isMovedLast(c) ? a[0] + 1 : a[0];
        h.grantTurn(c.self, 1236, turns, { spec: { op: 'puniFoeAtkPercent', denom: a[1] } });
        c.log?.(`${c.self.name} 获得 ${a[0]} 回合圣光吟诵（对手使用攻击技能前附加对手最大体力 1/${a[1]} 百分比伤害）`);
        return true;
      },
    },

    // 1238 (光荣之梦 [1, 222]): 全属性+{0}，对手不为{1}系时强化翻倍
    1238: {
      shape: 'dn',
      after(c, a, h) {
        const targetType = c.target?.type ?? c.target?.typeId;
        const delta = a[0] * (targetType !== a[1] ? 2 : 1);
        return h.buffAll(c, delta, c.self);
      },
    },

    // 1240 (神灵救世光 [1, 3]): 当回合未击败对手，下{0}次自身使用任意技能附加自身最大体力1/{1}固定伤害（非回合类，离场清除）
    1240: {
      shape: 'nf',
      after(c, a, h) {
        return h.scheduleUnbeaten(c, 1240, a, 'noko');
      },
      unbeatenEnd(c, a) {
        if (!c.self || c.self.hp <= 0 || !c.target || c.target.hp <= 0) return false;
        const ts = ensureTraitState(c.self);
        ts.puni1240Charges = a[0];
        ts.puni1240Denom = a[1];
        c.log?.(`${c.self.name} 未击败对手，下 ${a[0]} 次使用技能附加自身最大体力 1/${a[1]} 固定伤害`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(shenglingPuni5000, { replace: true });
