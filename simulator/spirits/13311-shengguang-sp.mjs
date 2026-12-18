/**
 * #13311 圣光灵神SP (effectIcon:2162) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:2162` / `effectDes:596` 神魂之器）：
 *   1. 战斗开始己方获得「神魂之器」，按固定栈序装填 [异常状态, 能力下降状态, 百分比伤害, 固定伤害]；
 *   2. 自身不为神灵系时免疫受到的致死伤害，触发后本次在场转为神灵系（typeId:223，下场还原）并弹出末尾记录；
 *   3. 自身为神灵系时，免疫受到的存在于神魂之器中的记录；
 *   4. 自身存活于场下时，己方在场精灵附加已移除项无视对手对应免疫与抗性；
 *   5. 自身存活于场上时，造成的伤害视为致死伤害；若实际已为致死伤害则自身免疫下 1 次攻击；
 *   6. 回合开始时按器内现存项数，令下回合前 N 个普通技能槽位选择不受 PP 值限制；
 *   7. 器内每被移除 1 项，免疫伤害后额外受到 `min(免疫量 × 25% × 已移除数, 25% 自身最大体力)` 真实伤害。
 * - 专属核心技能 SideEffects（13 项；SE#1886 已归入 `effects/meta-shared.mjs`）：
 *   - 924  (圣堂之护):   下 {0} 回合攻击技能吸取对手 1/{1} 最大体力值
 *   - 1840 (诛魔破维阵): 若打出致命一击则造成的攻击伤害提升 {0}%
 *   - 1962 (诛魔破维阵): 未击败对手则消除对手回合类效果（§10 unbeatenEnd）
 *   - 1963 (诛魔破维阵): 未击败对手则消除对手能力提升状态（§10 unbeatenEnd + clearFoeStatUps）
 *   - 2444 (承影):       吸取对手能力提升状态（skillEffect），成功则封属 {0} 回合；无强化则下 {1} 回合攻技先制 +{2}
 *   - 2602 (承影):       消除对手回合类效果，成功令对手{0}，无法消除则令对手 {1} 回合内无法行动
 *   - 2604 (诛魔破维阵): 自身为神灵系时转化为神灵系且无视对手攻击伤害减少效果
 *   - 2605 (神念净世斩): 神灵系时转神灵系且选招不受 PP 限制；非神灵系且器内记录 >1 时触发虚拟致死转系（0 反噬）
 *   - 2606 (神念净世斩): 若目标（不）处于异常状态免疫效果，则令对手{2}（统一 RULE_CHANNELS 查询）
 *   - 2607 (神念净世斩): 若目标（不）处于能力下降状态免疫效果，则令对手全属性-{2}（统一 RULE_CHANNELS 查询）
 *   - 2608 (神念净世斩): 若目标（不）处于固定伤害免疫效果，则附加 {2} 点固定伤害（统一 RULE_CHANNELS 查询）
 *   - 2609 (神念净世斩): 若目标（不）处于百分比伤害免疫效果，则附加对手最大体力 {2}% 百分比伤害（统一 RULE_CHANNELS 查询）
 *   - 2619 (诛魔破维阵): 未打出致命一击则恢复自身最大体力的 1/{0}
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  queryRuleAny,
  ensureTraitState,
  ensureSideStateObj,
  fighterSide,
  isPvpBattle,
  isApprox,
  getSelf,
  getRound,
  effectiveMaxHpOf,
  hasTraitOp,
  hasStatUp,
  setFighterType,
  revertFighterType,
} from '../kernel/index.mjs';
import { clearFoeStatUps } from '../effects/ops.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { takeFoeUp } from '../effects/conditional-stage.mjs';
import { engineStatusFromClient, hasStatusImmunity } from '../statuses.mjs';

const LINGSHEN_SP_ID = 13311;
const DIVINE_TYPE_ID = 223;
const FIFTH_MOVE_ID = 38626;
const eng = (idx) => engineStatusFromClient(idx);

export const SHENHUN_INITIAL_ITEMS = Object.freeze(['status', 'statDown', 'percent', 'fixed']);
export const SHENHUN_LABELS = Object.freeze({
  status: '异常状态',
  statDown: '能力下降状态',
  percent: '百分比伤害',
  fixed: '固定伤害',
});

export const LINGSHEN_SP_2162_ASSUMPTION =
  '圣光灵神SP（2162）：开场己方获得神魂之器 [异常状态, 能力下降状态, 百分比伤害, 固定伤害]；非神灵系时免疫致死并本次在场转神灵系且弹出末尾记录；神灵系时免疫器内现存项；场下存活时队友附加已移除项无视对手对应免疫与抗性；场上造成的伤害视为致死且真致死获 1 次免攻；每回合初按现存项数令下回合前 N 个普通技能槽位免 PP 限制；每被移除过 1 项，免疫伤害后额外受到免疫量 25%×已移除数 的真实伤害（封顶自身最大体力 25%）。';

export function getShenhunState(state, side) {
  if (side < 0 || !state?.sideState?.[side]) return null;
  const sh = state.sideState[side].shenhun ?? null;
  if (sh) {
    if (!Array.isArray(sh.items)) sh.items = [];
    if (!Array.isArray(sh.removed)) sh.removed = [];
  }
  return sh;
}

export function ensureShenhunState(state, side) {
  if (side < 0 || !state) return null;
  const ss = ensureSideStateObj(state, side);
  if (!ss.shenhun) {
    ss.shenhun = {
      items: [...SHENHUN_INITIAL_ITEMS],
      removed: [],
    };
  }
  return ss.shenhun;
}

export function shenhunChannelImmune(fighter, state, channel) {
  if (!fighter || fighter.monsterId !== LINGSHEN_SP_ID || fighter.type !== DIVINE_TYPE_ID) return false;
  if ((state?.boss ?? 0) !== 0) return false;
  if (channel !== 'fixed' && channel !== 'percent') return false;
  const side = fighterSide(state, fighter);
  const sh = getShenhunState(state, side);
  return Boolean(sh?.items?.includes(channel));
}

export function shenhunBlocks(fighter, kind, battle) {
  if (!fighter || fighter.monsterId !== LINGSHEN_SP_ID || fighter.type !== DIVINE_TYPE_ID) return false;
  if ((battle?.boss ?? 0) !== 0) return false;
  if (kind !== 'status' && kind !== 'statDown') return false;
  const side = fighterSide(battle, fighter);
  const sh = getShenhunState(battle, side);
  return Boolean(sh?.items?.includes(kind));
}

export function hasAliveBenchShenhun(state, side, recordKey) {
  if (!state || (state.boss ?? 0) !== 0 || side < 0) return false;
  if (!Array.isArray(state.teams?.[side])) return false;
  const active = state.fighters?.[side];
  const hasBenchSp = state.teams[side].some(
    (m) => m && m !== active && m.monsterId === LINGSHEN_SP_ID && m.hp > 0 && !m.vanished && m.traits?.length,
  );
  if (!hasBenchSp) return false;
  const sh = getShenhunState(state, side);
  return Boolean(sh?.removed?.includes(recordKey));
}

function hasPassiveTraitRule(fighter, ops) {
  if (!Array.isArray(fighter?.traits)) return false;
  const walk = (node) => {
    if (!node || typeof node !== 'object') return false;
    if (ops.includes(node.op) || ops.includes(node.passive)) {
      if (node.chancePercent != null && node.chancePercent < 100) return false;
      if (node.hook != null && node.hook !== 'passive') return false;
      return true;
    }
    if (Array.isArray(node.rules) && node.rules.some(walk)) return true;
    if (Array.isArray(node.then) && !node.if?.length && node.then.some(walk)) return true;
    return false;
  };
  return fighter.traits.some(walk);
}

/** Unified read-only query for whether `fighter` currently has pink (`fixed`/`percent`) immunity. */
export function isChannelImmuneForSelf(fighter, state, channel) {
  if (!fighter) return false;
  if ((fighter.effects || []).some(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && (e.spec?.op === 'immunePink' || e.spec?.op === 'immunePinkOrReflect'),
  )) {
    return true;
  }
  const side = fighterSide(state, fighter);
  if (side >= 0 && state?.sideState?.[side]?.armorPinkUntil != null && state.sideState[side].armorPinkUntil >= (state?.round ?? 0)) {
    return true;
  }
  const query = { fighter, source: null, channel, state, fSide: side, meta: {}, log: null };
  if (queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, query)) return true;
  if (queryRuleAny(RULE_CHANNELS.FULL_PINK_RESIST, query)) return true;
  if (hasTraitOp(fighter, 'tianqiDamageBlock') || hasPassiveTraitRule(fighter, ['immunePink'])) return true;
  return shenhunChannelImmune(fighter, state, channel);
}

/** Unified read-only query for whether `fighter` currently has status immunity. */
export function isStatusImmuneForSelf(fighter, state) {
  if (!fighter) return false;
  if (hasStatusImmunity(fighter)) return true;
  if ((fighter.effects || []).some(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && (
      e.id === 48 || e.id === 191 || e.spec?.op === 'immuneStatus'
      || (e.spec?.op === 'immuneStatusCharges' && (e.spec.left ?? 0) > 0)
    ),
  )) {
    return true;
  }
  const side = fighterSide(state, fighter);
  if (side >= 0 && (state?.sideState?.[side]?.teamImmuneStatusCharges ?? 0) > 0) return true;
  const query = { fighter, battle: state, state, kind: 'status', id: null };
  if (queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, query)) return true;
  if (fighter.traits?.length && queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, query)) return true;
  if (hasPassiveTraitRule(fighter, ['immuneStatus'])) return true;
  return shenhunBlocks(fighter, 'status', state);
}

/** Unified read-only query for whether `fighter` currently has stat-down immunity. */
export function isStatDownImmuneForSelf(fighter, state) {
  if (!fighter) return false;
  if ((fighter.effects || []).some(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && (
      e.id === 47 || e.spec?.op === 'statDownImmune' || e.spec?.op === 'immuneStatDown'
    ),
  )) {
    return true;
  }
  const query = { fighter, battle: state, state, kind: 'statDown', id: null };
  if (queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN_GLOBAL, query)) return true;
  if (fighter.traits?.length && queryRuleAny(RULE_CHANNELS.BLOCKS_STAT_DOWN, query)) return true;
  if (hasPassiveTraitRule(fighter, ['immuneStatDown'])) return true;
  return shenhunBlocks(fighter, 'statDown', state);
}

export function shenhunApplyRecoil(state, fighter, immuneAmt, damageFn, log) {
  if (!fighter || fighter.monsterId !== LINGSHEN_SP_ID || fighter.hp <= 0) return 0;
  if ((state?.boss ?? 0) !== 0 || !(immuneAmt > 0) || typeof damageFn !== 'function') return 0;
  const side = fighterSide(state, fighter);
  const sh = getShenhunState(state, side);
  const removedCount = sh?.removed?.length ?? 0;
  if (removedCount <= 0) return 0;
  const raw = Math.floor(immuneAmt * 0.25 * removedCount);
  const cap = Math.floor(effectiveMaxHpOf(fighter) * 0.25);
  const recoil = Math.min(raw, cap);
  if (recoil <= 0) return 0;
  const dealt = damageFn(fighter, recoil, { channel: 'trueDamage', source: fighter, _shenhunRecoil: true });
  log?.(`${fighter.name} 神魂之器已移除 ${removedCount} 项记录，免疫伤害后受到 ${dealt} 点真实伤害`);
  return dealt;
}

export function shenhunTriggerLethalTransform(state, fighter, immuneAmt, damageFn, log, { virtual = false } = {}) {
  if (!fighter || fighter.monsterId !== LINGSHEN_SP_ID || fighter.type === DIVINE_TYPE_ID) return false;
  if ((state?.boss ?? 0) !== 0) return false;
  const side = fighterSide(state, fighter);
  const sh = getShenhunState(state, side);
  if (!sh || sh.items.length === 0) return false;
  if (virtual && sh.items.length <= 1) return false;
  const removed = sh.items.pop();
  sh.removed.push(removed);
  setFighterType(state, fighter, DIVINE_TYPE_ID, { source: fighter, ignoreBlock: true, ignoreTypeLock: true });
  log?.(`${fighter.name} ${virtual ? '触发神念净世斩视为受到致死伤害' : '免疫受到的致死伤害'}，本次在场变为神灵系并移除神魂之器「${SHENHUN_LABELS[removed]}」（剩余 ${sh.items.length} 项）`);
  if (!virtual && immuneAmt > 0) {
    shenhunApplyRecoil(state, fighter, immuneAmt, damageFn, log);
  }
  return true;
}

export function shenhunTriggerVirtualLethal(state, fighter, log) {
  return shenhunTriggerLethalTransform(state, fighter, 0, null, log, { virtual: true });
}

export function shenhunFreeSlotAllowed(fighter, slot) {
  if (!fighter || !slot) return false;
  if (fighter.type === DIVINE_TYPE_ID && slot.id === FIFTH_MOVE_ID) return true;
  const n = fighter?.traitState?.['shenhun:activeFreeSlots']?.n ?? 0;
  if (n <= 0 || !fighter?.moves?.length) return false;
  const idx = fighter.moves.indexOf(slot);
  return idx >= 0 && idx < n && !slot.fifth;
}

export function promoteShenhunFreeSlots(fighters, round) {
  for (const f of fighters || []) {
    const st = f?.traitState;
    if (!st) continue;
    const next = st['shenhun:nextFreeSlots'];
    if (next && next.b === round) {
      st['shenhun:activeFreeSlots'] = { k: 'counter', a: 1, p: 0, l: 0, b: round + 1, e: 0, n: next.n };
    } else if (st['shenhun:activeFreeSlots'] && st['shenhun:activeFreeSlots'].b <= round) {
      delete st['shenhun:activeFreeSlots'];
    }
  }
}

function condTarget(c, whoCode) {
  return whoCode === 0 ? c.self : c.target;
}

function condMatches(actualPresent, wantNotPresent) {
  return wantNotPresent === 1 ? !actualPresent : actualPresent;
}

export const shengguangSp13311 = defineSpirit({
  id: LINGSHEN_SP_ID,
  slug: 'shengguang-sp',
  name: '圣光灵神SP',
  soulId: 'effectIcon:2162',
  coreMoveIds: [38624, 29502, 29503, 38625, 38626],
  soulTextIncludes: ['神魂之器', '最高不超过自身最大体力值的25%'],
  families: ['meta-lingshen-sp-2162'],
  assumptions: [LINGSHEN_SP_2162_ASSUMPTION],

  state: {
    stay: ['shenhun:activeFreeSlots', 'shenhun:nextFreeSlots'],
    onLeave(f) {
      if (f?.monsterId === LINGSHEN_SP_ID && f.baseType != null) {
        revertFighterType(f, { clearTemp: false });
        delete f.baseType;
      }
    },
  },

  rules: {
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 50,
      fn: ({ fighter, battle, state }) => {
        const b = battle ?? state;
        return (b?.boss ?? 0) === 0 && shenhunBlocks(fighter, 'status', b);
      },
    },

    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 60,
      fn: ({ fighter, battle, state }) => {
        const b = battle ?? state;
        return (b?.boss ?? 0) === 0 && shenhunBlocks(fighter, 'statDown', b);
      },
    },

    [RULE_CHANNELS.NON_RED_SOUL_SURVIVE]: {
      priority: 20,
      fn: ({ fighter, amount, hpBefore, meta }) =>
        fighter?.monsterId === LINGSHEN_SP_ID
        && fighter.type !== DIVINE_TYPE_ID
        && !meta?._shenhunRecoil
        && amount >= hpBefore,
    },

    [RULE_CHANNELS.TREAT_DAMAGE_AS_LETHAL]: {
      priority: 10,
      fn: ({ source, amount, state, meta }) =>
        (state?.boss ?? 0) === 0
        && source?.monsterId === LINGSHEN_SP_ID
        && source.hp > 0
        && !meta?._shenhunRecoil
        && amount > 0,
    },

    [RULE_CHANNELS.BENCH_BYPASS_IMMUNITY]: {
      priority: 50,
      fn: ({ state, side, channel }) => hasAliveBenchShenhun(state, side, channel),
    },

    [RULE_CHANNELS.IMMUNE_PINK]: {
      priority: 50,
      fn: ({ fighter, channel, state, meta, log }) => {
        if (!meta?._shenhunRecoil && shenhunChannelImmune(fighter, state, channel)) {
          log?.(`${fighter.name} 处于神灵系，神魂之器免疫了${channel === 'percent' ? '百分比' : '固定'}伤害`);
          return true;
        }
        return false;
      },
    },

    [RULE_CHANNELS.ON_DAMAGE_IMMUNED]: {
      priority: 50,
      fn: ({ state, fighter, channel, amount, damage, meta, log }) => {
        if (
          !meta?._shenhunRecoil
          && fighter?.monsterId === LINGSHEN_SP_ID
          && fighter.hp > 0
          && (channel === 'attack' || channel === 'fixed' || channel === 'percent')
        ) {
          shenhunApplyRecoil(state, fighter, amount, damage, log);
        }
      },
    },

    [RULE_CHANNELS.FREE_PP_SLOT]: {
      priority: 50,
      fn: ({ fighter, slot }) => shenhunFreeSlotAllowed(fighter, slot),
    },

    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 50,
      fn: ({ phase, fs, round, state }) => {
        if (phase === 'postPending') {
          promoteShenhunFreeSlots(fs, round ?? state?.round ?? 0);
        }
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const side = ctx.side >= 0 ? ctx.side : fighterSide(ctx.state, self);
      if (side < 0) return false;
      ensureShenhunState(ctx.state, side);
      ctx.log?.(`${self.name} 战斗开始，己方获得「神魂之器」（异常状态、能力下降状态、百分比伤害、固定伤害）`);
      return true;
    },

    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      const side = fighterSide(ctx.state, self);
      const sh = getShenhunState(ctx.state, side);
      const count = sh?.items?.length ?? 0;
      const st = ensureTraitState(self);
      st['shenhun:nextFreeSlots'] = { k: 'counter', a: 1, p: 0, l: 0, b: getRound(ctx), e: 0, n: count };
      return count > 0;
    },

    surviveLethal(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0 || self.type === DIVINE_TYPE_ID) return false;
      const immuneAmt = ctx.damageAmount ?? 0;
      const ok = shenhunTriggerLethalTransform(ctx.state, self, immuneAmt, ctx.damage, ctx.log, { virtual: false });
      if (!ok) return false;
      ctx.surviveKeep = self.hp;
      return true;
    },

    modifyDamage(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx) || ctx.ignoreImmunity) return false;
      const self = getSelf(ctx);
      if (!self || self.type !== DIVINE_TYPE_ID) return false;
      if (ctx.channel !== 'fixed' && ctx.channel !== 'percent') return false;
      const side = fighterSide(ctx.state, self);
      const sh = getShenhunState(ctx.state, side);
      if (!sh?.items?.includes(ctx.channel)) return false;
      ctx.incomingMul = 0;
      ctx.log?.(`${self.name} 处于神灵系，免疫受到的${SHENHUN_LABELS[ctx.channel]}`);
      return true;
    },
  },

  sideEffects: {
    // 2602 (承影): 消除对手回合类效果，消除成功则令对手{0}，若对手回合类效果无法被消除则令对手{1}回合内无法行动
    2602: (h) => ({
      shape: 'Dt',
      hooks: ['skillEffect'],
      label: '断回合附控或破免断禁行动',
      apply(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const res = c.clearRound(c.target);
        if (res.cleared > 0) {
          c.log?.(`${c.target.name} 的 ${res.cleared} 个回合类效果被消除`);
          const sid = eng(a[0]);
          return sid ? putStatus(c, 'foe', sid, null) : false;
        }
        if (res.blocked) {
          h.grantTurn(c.target, 2602, a[1], { spec: { op: 'immobilize' } });
          c.log?.(`${c.target.name} 的回合类效果无法被消除，${a[1]} 回合内无法行动`);
          return true;
        }
        return false;
      },
    }),

    // 2444 (承影): 吸取对手能力提升状态（skillEffect），吸取成功则对手{0}回合内属性技能无效，对手无能力提升时自身下{1}回合攻技先制+{2}
    2444: (h) => ({
      shape: 'ttt',
      hooks: ['skillEffect'],
      label: '吸强封属或无强攻先制',
      apply(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        if (!hasStatUp(c.target)) {
          h.delayedAura(c, 2444, a[1], { op: 'priority', a: a[2], attacksOnly: true }, c.self);
          c.log?.(`${c.target.name} 不处于能力提升状态，${c.self.name} 下 ${a[1]} 回合攻击技能先制+${a[2]}`);
          return true;
        }
        const got = takeFoeUp({ ...c, h });
        if (Object.keys(got).length > 0) {
          h.grantTurn(c.self, 2444, a[0], { spec: { op: 'blockStatus', chance: 100, actsOn: 'foe' } });
          h.announceTurn(c, c.target, 2444, a[0]);
          return true;
        }
        return false;
      },
    }),

    // 924 (圣堂之护): 下{0}回合攻击技能吸取对手1/{1}最大体力值
    924: {
      shape: 'tn',
      label: '下数回合攻技百分比吸血',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        h.grantTurn(c.self, 924, a[0], {
          delay: 1,
          gate: 'skill',
          born: c.round,
          spec: { op: 'drain', attacksOnly: true, o: { amt: { frac: a[1] } } },
        });
        c.log?.(`${c.self.name} 下 ${a[0]} 回合攻击技能吸取对手 1/${a[1]} 最大体力`);
        return true;
      },
    },

    // 2604 (诛魔破维阵): 自身为神灵系时，此技能转化为神灵系且无视对手攻击伤害减少效果
    2604: {
      shape: '',
      hooks: ['outgoing'],
      label: '神灵系无视减伤',
      apply(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if (c.self?.type === DIVINE_TYPE_ID) {
          c.ignoreReduce = 100;
          return true;
        }
        return false;
      },
    },

    // 1840 (诛魔破维阵): 若打出致命一击则造成的攻击伤害提升{0}%
    1840: {
      shape: 'p',
      hooks: ['outgoing'],
      label: '致命一击增伤',
      apply(c, a) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        c.critAmpAddPct = (c.critAmpAddPct ?? 0) + a[0];
        return true;
      },
    },

    // 2619 (诛魔破维阵): 未打出致命一击则恢复自身最大体力的1/{0}
    2619: {
      shape: 'n',
      label: '未致命回复体力',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || c.crit || !c.self || c.self.hp <= 0) return false;
        const g = h.skillHeal(c, c.self, Math.floor(effectiveMaxHpOf(c.self) / Math.max(1, a[0])));
        c.log?.(`${c.self.name} 未打出致命一击，恢复 ${g} 点体力`);
        return g > 0;
      },
    },

    // 1962 (诛魔破维阵): 未击败对手则消除对手回合类效果 (§10 未击败对手时)
    1962: (h) => ({
      shape: '',
      hooks: ['afterAttack', 'unbeatenEnd'],
      label: '未击败消除对手回合效果',
      apply(c, a) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 1962, a, 'noko');
        if (!c.target || c.target.hp <= 0) return false;
        const res = c.clearRound(c.target);
        if (res.cleared > 0) c.log?.(`${c.target.name} 的 ${res.cleared} 个回合类效果被消除`);
        return res.cleared > 0;
      },
    }),

    // 1963 (诛魔破维阵): 未击败对手则消除对手能力提升状态 (§10 未击败对手时 + clearFoeStatUps)
    1963: (h) => ({
      shape: '',
      hooks: ['afterAttack', 'unbeatenEnd'],
      label: '未击败消除对手能力提升',
      apply(c, a) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if (c.hook === 'afterAttack') return h.scheduleUnbeaten(c, 1963, a, 'noko');
        if (!c.target || c.target.hp <= 0) return false;
        const ok = clearFoeStatUps(c, c.target).changed;
        if (ok) c.log?.(`${c.target.name} 的能力提升状态被消除`);
        return ok;
      },
    }),

    // 2605 (神念净世斩): 神灵系时转神灵系且免 PP 限制；非神灵系且器内记录数 >1 时视为受 1 次致死伤害（0 反噬）
    2605: {
      shape: '',
      hooks: ['power'],
      label: '神灵转系与虚拟致死',
      apply(c) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.type === DIVINE_TYPE_ID) return false;
        return shenhunTriggerVirtualLethal(c.state, c.self, c.log);
      },
    },

    // 2606 (神念净世斩): 若{0}{1}异常状态免疫效果，则令对手{2}
    2606: {
      shape: 'nnD',
      label: '异常免态检测附控',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const subject = condTarget(c, a[0]);
        const sid = eng(a[2]);
        const immune = isStatusImmuneForSelf(subject, c.state);
        if (!condMatches(immune, a[1])) return false;
        return sid ? putStatus(c, 'foe', sid, null) : false;
      },
    },

    // 2607 (神念净世斩): 若{0}{1}能力下降状态免疫效果，则令对手全属性-{2}
    2607: {
      shape: 'nnn',
      label: '弱化免态检测附全降',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const subject = condTarget(c, a[0]);
        const immune = isStatDownImmuneForSelf(subject, c.state);
        if (!condMatches(immune, a[1])) return false;
        return h.buffAll(c, -a[2], c.target);
      },
    },

    // 2609 (神念净世斩): 若{0}{1}百分比伤害免疫效果，则附加对手最大体力{2}%的百分比伤害
    2609: {
      shape: 'nnp',
      label: '百分比免态检测附粉伤',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const subject = condTarget(c, a[0]);
        const immune = isChannelImmuneForSelf(subject, c.state, 'percent');
        if (!condMatches(immune, a[1])) return false;
        const n = h.hurt(c, c.target, { percentMax: a[2] }, 'percent');
        c.log?.(`${c.target.name} 受到 ${n} 点百分比伤害`);
        return n > 0;
      },
    },

    // 2608 (神念净世斩): 若{0}{1}固定伤害免疫效果，则附加{2}点固定伤害
    2608: {
      shape: 'nnn',
      label: '固伤免态检测附固伤',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const subject = condTarget(c, a[0]);
        const immune = isChannelImmuneForSelf(subject, c.state, 'fixed');
        if (!condMatches(immune, a[1])) return false;
        const n = h.hurt(c, c.target, { fixed: a[2] }, 'fixed');
        c.log?.(`${c.target.name} 受到 ${n} 点固定伤害`);
        return n > 0;
      },
    },
  },
});

registerSpiritPlugin(shengguangSp13311, { replace: true });
