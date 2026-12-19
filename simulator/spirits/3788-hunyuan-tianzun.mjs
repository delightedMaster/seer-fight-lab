/**
 * Single-File Spirit Plugin: 3788 混元天尊 (effectIcon:1061)
 *
 * Self-contained module owning 3788's:
 *   - Soul text matching & 8 standard timing hooks (Xin summon, 60% damage share,
 *     HuangShen fusion, Hero Temple dodge, KO Xin-Mark)
 *   - Cross-spirit rules (`BLOCKS_STATUS_GLOBAL`, `BLOCKS_STAT_DOWN_GLOBAL`, `BLOCKS_STAT_DOWN`,
 *     `FULL_PINK_RESIST`, `IMMUNE_PINK`, `FORCE_CRIT`)
 *   - EventCenter watcher (`TURN_END` ticking `sideState.xinMarkTurns`)
 *   - Exclusive skill SideEffects (`789`, `1256`, `1269`, `1328`, `1431`, `1432`, `1434`, `1435`, `1437`; shared `1165`/`1215` live in `effects/meta-shared.mjs`)
 */
import {
  RULE_CHANNELS,
  BATTLE_EVENTS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  effectiveMaxHpOf,
  isPvpBattle,
  materializeUncertainty,
  reverseStatDowns,
  registerUncertaintyKind,
  rollUncertaintyBranch,
} from '../kernel/index.mjs';
import {
  STAT_KEYS,
  applyChanneledDamage,
  applyOutgoingAmp,
  clearMoveSlotsPp,
  drainFrom,
} from '../effects/ops.mjs';
import { engineStatusFromClient } from '../statuses.mjs';
import { putStatus } from '../effects/conditional-status.mjs';

const HUNYUAN_ID = 3788;
const roll = (c, p) => c.random() * 100 < p;
const eng = (idx) => engineStatusFromClient(idx);

registerUncertaintyKind('hunyuan821', {
  materialize(state, value, fact, context = {}) {
    if (!value) return;
    const side = Number(fact.side);
    const slot = fact.slot != null ? Number(fact.slot) : (state?.active?.[side] ?? 0);
    const f = state?.teams?.[side]?.[slot] ?? state?.fighters?.[side];
    if (!f || f.hp <= 0) return;
    f.effects ??= [];
    const isRoot = context?.mode === 'world' || context?.mode === 'evidence';
    if (isRoot && f.effects.some(e => e && e.id === 821)) return;
    const effect = {
      id: 821, kind: 'round', turns: Math.max(1, Number(fact.turns ?? 1)),
      hits: null, shield: null, bind: 'self',
    };
    if (context?.mode === 'world' || context?.mode === 'evidence') effect.inferredFromHistory = true;
    f.effects.push(effect);
    context?.log?.(`${f.name} 2 回合内回合类效果无法被消除`);
  },
  lifecycle: { tickTurns: true, clearOnSwitchOut: true },
});

export const HUNYUAN_1061_ASSUMPTION = '混元天尊（1061）：首发封切并 50% 驱逐对手（boss无效）；首次出战召唤等血「辛」分担 60% 非真实伤害且每损 20% 增攻伤 10%（boss有效）；辛存活时自身异常清 PP、弱化回合末 1/4 粉伤（boss无效）；辛死后下回合 100% 驱逐对手并触发荒神融合（免固粉/免弱且固粉抗性视为 100%，boss无效）；阵亡给己方 3 回合辛之印记（含固粉抗性 100%，boss有效）；队死每只 +6% 闪避（对英雄圣殿成员翻倍，boss无效）。';

/** 英雄圣殿成员 (effectDes 190) */
export const HERO_TEMPLE_IDS = new Set([
  2607, 2873, 3311, 2987, 3291, 3550, 3788, 3404, 3512, 3661, 3888, 4069, 4682, 4677,
]);
const HERO_TEMPLE_NAMES = new Set([
  '圣光灵王', '圣光灵皇', '圣光灵神', '重生之翼', '瀚宇星皇', '天启帝君',
  '混元天尊', '帝皇之钺', '帝皇之御', '天启星魂', '凌波清芙', '缥缈幽芙',
  '空洄星徒', '星辰万象·天启星魂',
]);

export function isHeroTempleMember(fighter) {
  if (!fighter) return false;
  return HERO_TEMPLE_IDS.has(fighter.monsterId) || HERO_TEMPLE_NAMES.has(fighter.name);
}

export function isXinAlive(f) {
  const rec = f?.traitState?.['xin:hp'];
  return Boolean(rec && rec.a === 1 && rec.n > 0);
}

export function isXinDead(f) {
  const rec = f?.traitState?.['xin:hp'];
  return Boolean(rec && rec.a === 1 && rec.n <= 0);
}

/** 混元天尊 (effectDes 403 辛阵亡/boss无效 | effectDes 75 辛之印记/boss有效): 固定伤害与百分比伤害抗性始终视为 100%。 */
export function hasHunyuanFullPinkResist(fighter, state, side) {
  if (!fighter) return false;
  if (side >= 0 && (state?.sideState?.[side]?.xinMarkTurns ?? 0) > 0) return true;
  if (!isPvpBattle(state)) return false;
  const xinRec = fighter.traitState?.['xin:hp'];
  return isXinDead(fighter) && (xinRec?.deathRound == null || xinRec.deathRound < (state?.round ?? Infinity));
}

function hasActiveXinMark(state, fighter, side = -1) {
  const idx = side >= 0 ? side : (state?.fighters ? state.fighters.indexOf(fighter) : -1);
  return idx >= 0 && (state?.sideState?.[idx]?.xinMarkTurns ?? 0) > 0;
}

function reverseSelfStatDown(c) {
  return reverseStatDowns(c, c.self, { respectLock: false }).changed;
}

function shareDamageWithXin(ctx) {
  if (ctx.approx) return false;
  const round = ctx.state?.round ?? 0;
  const rec = ctx.self.traitState?.['xin:hp'];
  const sameDeathRound = rec && rec.n <= 0 && rec.deathRound != null && rec.deathRound === round;
  // 荒神融合（boss 无效）：辛死亡后自当回合结束后起免疫固定伤害与百分比伤害（若对手穿透免疫则由 FULL_PINK_RESIST 兜底）
  if (isPvpBattle(ctx.state) && isXinDead(ctx.self) && !sameDeathRound && ['fixed', 'percent'].includes(ctx.channel)) {
    if (ctx.ignoreImmunity) return false;
    ctx.incomingMul = 0;
    ctx.log(`${ctx.self.name} 荒神融合免疫固定与百分比伤害`);
    return true;
  }
  // 辛死亡当回合内仍保持 60% 承伤减免直至回合结束
  if (sameDeathRound) {
    const amount = ctx.incoming ?? ctx.damageAmount ?? 0;
    if (!(amount > 0)) return false;
    if (ctx.channel && !['attack', 'fixed', 'percent', null].includes(ctx.channel)) return false;
    ctx.incomingMul *= 0.4;
    return true;
  }
  if (!isXinAlive(ctx.self)) return false;
  const amount = ctx.incoming ?? ctx.damageAmount ?? 0;
  if (!(amount > 0)) return false;
  if (ctx.channel && !['attack', 'fixed', 'percent', null].includes(ctx.channel)) return false;
  const shared = Math.min(rec.n, Math.floor(amount * 0.6));
  if (shared <= 0) return false;
  rec.n -= shared;
  ctx.incomingMul *= Math.max(0, (amount - shared) / amount);
  ctx.log(`「辛」替 ${ctx.self.name} 承受 ${shared} 点伤害（辛剩余体力 ${rec.n}）`);
  if (rec.n <= 0) {
    rec.deathRound = round;
    if (isPvpBattle(ctx.state)) {
      const st = ensureTraitState(ctx.self);
      st['xin:pendingExpel'] = { k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: 0 };
      ctx.log(`「辛」阵亡！${ctx.self.name} 触发荒神融合（当回合结束后起免疫固/粉伤与能力下降且固/粉伤抗性视为 100%，下回合 100% 驱逐对手）`);
    } else {
      ctx.log(`「辛」体力归零（BOSS 战不触发荒神融合与驱逐）`);
    }
  }
  return true;
}

export const hunyuanPlugin = defineSpirit({
  id: HUNYUAN_ID,
  slug: 'hunyuan-tianzun',
  name: '混元天尊',
  soulId: 'effectIcon:1061',
  coreMoveIds: [32907, 26542, 26543, 32911, 32912, 26541, 32910, 32909],
  soulTextIncludes: ['辛之印记', '驱逐对手'],
  families: ['meta-hunyuan-1061'],
  assumptions: [HUNYUAN_1061_ASSUMPTION],

  rules: {
    // 辛之印记：己方全局免控、免弱、免固/粉伤、必暴
    [RULE_CHANNELS.BLOCKS_STATUS_GLOBAL]: {
      priority: 15,
      fn: ({ fighter, battle }) => hasActiveXinMark(battle, fighter),
    },
    [RULE_CHANNELS.BLOCKS_STAT_DOWN_GLOBAL]: {
      priority: 5,
      fn: ({ fighter, battle }) => hasActiveXinMark(battle, fighter),
    },
    // 辛阵亡后荒神融合（次回合起）：自身免弱
    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 25,
      fn: ({ fighter, battle }) => {
        if (!isPvpBattle(battle) || !isXinDead(fighter)) return false;
        const xinRec = fighter?.traitState?.['xin:hp'];
        return xinRec?.deathRound == null || xinRec.deathRound < (battle?.round ?? Infinity);
      },
    },
    // SE#1269 虚空桎梏：对手攻击技能命中时（伤害前）吸取对手最大体力 1/frac
    [RULE_CHANNELS.ON_SKILL_HIT]: {
      priority: 50,
      fn: ({ state, self, target, isAttack, ctx, log }) => {
        if (!isPvpBattle(state) || !isAttack || !target || target.hp <= 0 || !self || self.hp <= 0) return false;
        const fx = (target.effects || []).find(
          (e) => e && !e.delay && (e.turns == null || e.turns > 0) && e.id === 1269 && e.spec?.op === 'onFoeAttackDrainPreDmg',
        );
        if (!fx) return false;
        const frac = Math.max(1, Number(fx.spec.frac) || 3);
        const amt = Math.floor(effectiveMaxHpOf(self) / frac);
        if (amt <= 0) return false;
        const defCtx = ctx
          ? { ...ctx, self: target, target: self, side: ctx.side != null ? 1 - ctx.side : undefined }
          : { state, self: target, target: self, log };
        const { removed, gained } = drainFrom(defCtx, self, amt, 'percent');
        log?.(`${target.name} 虚空桎梏（命中时伤害前）吸取 ${self.name} ${removed} 点体力并恢复 ${gained} 点体力`);
        return removed > 0 || gained > 0;
      },
    },
    // 辛阵亡（次回合起）或己方辛之印记：固/粉伤抗性视为 100%
    [RULE_CHANNELS.FULL_PINK_RESIST]: {
      priority: 20,
      fn: ({ fighter, state, fSide, log }) => {
        if (!hasHunyuanFullPinkResist(fighter, state, fSide)) return false;
        log?.(`${fighter.name} 固定/百分比伤害抗性视为 100%，本次伤害归零`);
        return true;
      },
    },
    // 辛之印记：免疫固定与百分比伤害
    [RULE_CHANNELS.IMMUNE_PINK]: {
      priority: 10,
      fn: ({ fighter, state, fSide, log }) => {
        if (!hasActiveXinMark(state, fighter, fSide)) return false;
        log?.(`${fighter.name} 因辛之印记免疫固定与百分比伤害`);
        return true;
      },
    },
    // 辛之印记：己方攻击必暴
    [RULE_CHANNELS.FORCE_CRIT]: {
      priority: 10,
      fn: ({ fighter, side, state }) => hasActiveXinMark(state, fighter, side),
    },
  },

  events: {
    // 回合末递减己方辛之印记回合数（授予当回合不递减）
    [BATTLE_EVENTS.TURN_END]: {
      priority: 20,
      fn: (_ev, ctx) => {
        const state = ctx?.state;
        if (!state?.sideState) return;
        for (const s of [0, 1]) {
          const ss = state.sideState[s];
          if (ss?.xinMarkTurns > 0 && ss.xinMarkGrantRound !== state.round) {
            ss.xinMarkTurns -= 1;
            if (ss.xinMarkTurns <= 0) delete ss.xinMarkGrantRound;
          }
        }
      },
    },
  },

  timings: {
    onEntry(ctx) {
      const st = ensureTraitState(ctx.self);
      if (!st['xin:summoned']) {
        // 召唤「辛」及辛分担/增伤为 boss 有效；仅首发封切与 50% 驱逐为 boss 无效
        st['xin:summoned'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
        st['xin:hp'] = { k: 'counter', a: 1, p: ctx.self.maxHp, l: 0, b: 0, e: 0, n: ctx.self.maxHp };
        ctx.log(`${ctx.self.name} 首次出战，召唤「辛」（体力 ${ctx.self.maxHp}）`);
        if (isPvpBattle(ctx.state) && (ctx.state?.round ?? 0) === 0 && ctx.foe) {
          ctx.foe.effects.push({
            id: 1061, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'target',
            spec: { op: 'switchBlock' },
          });
          ctx.log(`${ctx.self.name} 首发封锁 ${ctx.foe.name} 当回合主动切换`);
          if (ctx.random() * 100 < 50 && ctx.state?.teams) {
            const foeSide = ctx.state.fighters.indexOf(ctx.foe);
            if (foeSide >= 0) ctx.forceExpel?.(foeSide);
          }
        }
      }
      return true;
    },

    turnStart(ctx) {
      const st = ensureTraitState(ctx.self);
      const round = ctx.state?.round ?? 0;
      // S3-1 (boss 有效)：回合初快照辛已损失体力比例，决定当回合增伤档位
      if (isXinAlive(ctx.self)) {
        const rec = st['xin:hp'];
        const maxXin = Math.max(1, rec.p ?? ctx.self.maxHp);
        const lostRatio = Math.max(0, (maxXin - rec.n) / maxXin);
        const steps = Math.floor(lostRatio / 0.2);
        st['xin:turnAmpSnap'] = { k: 'mark', a: 1, p: steps, l: 0, b: round, e: 0 };
      } else {
        delete st['xin:turnAmpSnap'];
      }
      if (!isPvpBattle(ctx.state)) return Boolean(st['xin:turnAmpSnap']);
      const pendExpel = st['xin:pendingExpel'];
      if (pendExpel?.a === 1 && (pendExpel.b == null || pendExpel.b <= round)) {
        delete st['xin:pendingExpel'];
        const foeSide = ctx.state?.fighters?.indexOf(ctx.foe);
        if (ctx.self.hp > 0 && ctx.foe?.hp > 0 && foeSide >= 0 && ctx.state?.teams) {
          ctx.log(`${ctx.self.name} 荒神融合触发，驱逐对手 ${ctx.foe.name}`);
          ctx.forceExpel?.(foeSide);
        }
      }
      if (!isXinAlive(ctx.self)) return false;
      if ((ctx.self.statuses?.length ?? 0) > 0 && ctx.foe?.moves?.length) {
        const avail = ctx.foe.moves.filter(m => m.pp > 0);
        if (avail.length) {
          const pick = avail[Math.floor(ctx.random() * avail.length)];
          clearMoveSlotsPp(ctx.foe, [pick], ctx);
          ctx.log(`${ctx.self.name} 辛触发：因自身异常令对手 1 个技能 PP 归零`);
        }
      }
      const hasDown = STAT_KEYS.some(k => (ctx.self.stages?.[k] ?? 0) < 0);
      if (hasDown) {
        st['xin:downEndPink'] = { k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0 };
      }
      return true;
    },

    modifyOutgoing(ctx) {
      const round = ctx.state?.round ?? 0;
      const snap = ctx.self?.traitState?.['xin:turnAmpSnap'];
      let steps = 0;
      if (snap?.a === 1 && snap.b === round) {
        steps = snap.p ?? 0;
      } else if (isXinAlive(ctx.self)) {
        const rec = ctx.self.traitState['xin:hp'];
        const maxXin = Math.max(1, rec.p ?? ctx.self.maxHp);
        const lostRatio = Math.max(0, (maxXin - rec.n) / maxXin);
        steps = Math.floor(lostRatio / 0.2);
      }
      if (steps > 0) {
        return applyOutgoingAmp(ctx, steps * 10);
      }
      return false;
    },

    modifyIncoming: { approx: false, fn: shareDamageWithXin },
    modifyDamage: { approx: false, fn: shareDamageWithXin },

    defendHit(ctx) {
      if (!isPvpBattle(ctx.state)) return false;
      const dead = ctx.self.teamDead ?? 0;
      if (dead > 0) {
        const base = Math.min(60, dead * 6);
        const bonus = isHeroTempleMember(ctx.foe) ? base * 2 : base;
        ctx.dodgePct = Math.min(100, (ctx.dodgePct ?? 0) + bonus);
        return true;
      }
      return false;
    },

    battlePhaseEnd(ctx) {
      if (!isPvpBattle(ctx.state)) return false;
      const mark = ctx.self.traitState?.['xin:downEndPink'];
      if (mark?.a === 1 && mark.b === (ctx.state?.round ?? 0) && ctx.foe?.hp > 0) {
        mark.a = 0;
        const dealt = applyChanneledDamage(ctx, ctx.foe, Math.floor(ctx.foe.maxHp / 4), 'percent');
        ctx.log(`${ctx.self.name} 辛触发：战斗阶段结束附加对手最大体力 1/4（${dealt} 点）百分比伤害`);
        return true;
      }
      return false;
    },

    onKo(ctx) {
      if (ctx.self.hp > 0) return false;
      const st = ensureTraitState(ctx.self);
      if (st['xin:hp']) st['xin:hp'].n = 0;
      if (st['once:xinMark']?.a === 1) return false;
      st['once:xinMark'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
      const side = ctx.state?.fighters?.indexOf(ctx.self);
      if (side >= 0) {
        const ss = ensureSideStateObj(ctx.state, side);
        ss.xinMarkTurns = 3;
        ss.xinMarkGrantRound = ctx.state?.round ?? 0;
        ctx.log(`${ctx.self.name} 被击败，为己方加持 3 回合「辛之印记」（免控/免固粉/免弱/必暴）`);
      }
      return true;
    },
  },

  sideEffects: {
    // 789: 断回合成功则令对手下 N 回合受到的伤害翻倍
    789: {
      shape: 't',
      skillEffect(c, a, h) {
        const res = c.clearRound(c.target);
        if (!res?.blocked && (res?.cleared ?? 0) > 0) {
          h.delayedAura(c, 789, a[0], { op: 'incoming', kind: 'attack', pct: -100 }, c.target);
          h.delayedAura(c, 789, a[0], { op: 'incoming', kind: 'pink', pct: -100 }, c.target);
          c.log(`${c.self.name} 断回合成功，${c.target.name} 下 ${a[0]} 回合受到的伤害翻倍`);
        }
      },
    },
    1256: {
      shape: 'nDnp',
      after(c, a, h) {
        if (c.dealt < a[0]) {
          const sid = eng(a[1]);
          if (sid && putStatus(c, 'foe', sid, null)) return true;
        }
        h.grantTurn(c.self, 1256, null, {
          hits: a[2],
          spec: { op: 'outgoingMul', a: 1 + a[3] / 100, attacksOnly: true, extra: true },
        });
        c.log(`${c.self.name} 下 ${a[2]} 次攻击技能伤害额外提升 ${a[3]}%`);
      },
    },
    1269: {
      shape: 'tf',
      after(c, a, h) {
        h.grantTurn(c.self, 1269, a[0], {
          spec: { op: 'onFoeAttackDrainPreDmg', frac: a[1] },
        });
        c.log(`${c.self.name} ${a[0]} 回合内对手攻击命中时（伤害前）吸取其最大体力 1/${a[1]}`);
      },
    },
    1328: {
      shape: 'cpcp',
      hooks: ['outgoing'],
      apply(c, a) {
        const st = ensureTraitState(c.self);
        const rec = st['counter:1328'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        const chance = Math.min(a[3], a[0] + rec.n * a[2]);
        rec.n += 1;
        st['counter:1328'] = rec;
        if (roll(c, chance)) {
          applyOutgoingAmp(c, (a[1] - 1) * 100, { extra: true });
          c.log(`${c.self.name} 触发 ${chance}% 概率，本次伤害提升至 ${a[1]} 倍`);
        }
      },
    },
    1431: {
      shape: '',
      hooks: ['priority', 'outgoing'],
      apply(c) {
        if (!isXinDead(c.self)) return;
        if (c.hook === 'priority') c.priorityAdd += 1;
        else c.extraCritRate = Math.max(c.extraCritRate ?? 0, 0.25);
      },
    },
    1432: {
      shape: '',
      after(c) {
        const chance = isXinDead(c.self) ? 100 : 50;
        const turns = c.movedFirst ? 2 : 3;
        const fields = {
          side: c.side,
          slot: c.state?.active?.[c.side] ?? 0,
          bornRound: c.state?.round ?? 0,
          turns,
        };
        if (chance >= 100) {
          materializeUncertainty(c.state, 'hunyuan821', 1, fields, { mode: 'live', log: c.log, state: c.state });
        } else {
          rollUncertaintyBranch(c, 'hunyuan821', chance / 100, fields);
        }
      },
    },
    1434: {
      shape: '',
      after(c, _a, h) {
        if (isXinDead(c.self)) {
          h.grantTurn(c.self, 1434, null, { hits: 1, spec: { op: 'incoming', kind: 'attack', pct: 50 } });
          c.log(`${c.self.name} 辛已死亡，下 1 次受到的攻击伤害减少 50%`);
        }
      },
    },
    1435: {
      shape: '',
      after(c, _a, h) {
        if (isXinAlive(c.self) && reverseSelfStatDown(c)) {
          h.grantTurn(c.target, 1435, 2, { spec: { op: 'blockStatus', chance: 100 } });
          c.log(`${c.self.name} 反转成功，${c.target.name} 2 回合内属性技能无效`);
        }
      },
    },
    1437: (h) => ({
      shape: '',
      hooks: ['outgoing', 'afterAttack'],
      apply(c) {
        if (c.hook === 'outgoing') {
          if (isXinDead(c.self)) applyOutgoingAmp(c, 50, { extra: true });
        } else if (c.hook === 'afterAttack') {
          if (isXinAlive(c.self) && c.dealt > 0 && c.self.hp > 0) {
            const g = h.skillHeal(c, c.self, Math.floor(c.dealt * 0.5));
            if (g > 0) c.log(`${c.self.name} 辛存活，将 50% 攻击伤害转化为 ${g} 点体力`);
          }
        }
      },
    }),
  },
});

registerSpiritPlugin(hunyuanPlugin);
export default hunyuanPlugin;
