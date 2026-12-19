/**
 * #4732 闪光皮神 (effectIcon:1930) — Single-file autonomous spirit plugin.
 *
 * - 魂印（boss 有效增伤/减伤/吸血；睡眠部分 boss 无效）：
 *   1. 己方每有 1 只其他存活精灵：受到攻击伤害 -5%、攻击伤害 +5%、攻击吸血 5%
 *      （皮皮 +10%、比波 +11%、波克尔 +12%）；
 *   2. 开战获得 7 片神羽（`sideState[s].pishenFeathers`），每片回合末恢复 50 体力；
 *   3. 己方场上精灵回合末 0 < 体力 < 1/2 且低于场下存活皮神时，消耗 1 片神羽将体力对齐至 min(上限, 皮神体力)；
 *   4. 神羽耗尽后攻击技能命中 100% 令对手睡眠（status 8，仅 PvP）。
 * - 专属核心技能 SideEffects：
 *   - 1719: 击败对手则下 {0} 回合攻击伤害 +{1}%，暴击击败再 +{2}%
 *   - 1279: 反转自身能力下降，成功则对手下 {0} 次使用的技能无效
 *
 * 团队回合末救援通过 `BATTLE_EVENTS.TEAM_TURN_END` 接入，不再由 engine 直接 import 本插件 helper。
 */
import {
  BATTLE_EVENTS,
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  queryRuleAny,
  runRegisteredSpecOp,
  effectiveMaxHpOf,
  reverseStatDowns,
  fighterSide,
  hasTraitOp,
  isPvpBattle,
} from '../kernel/index.mjs';
import {
  STAT_KEYS,
  applyOutgoingAmp,
  hasStatDown,
  isBenchActive,
} from '../effects/ops.mjs';
import {
  STATUS_DEFS,
  applyStatusResult,
} from '../statuses.mjs';
import { hasLockStatDown, isOffFieldTargetBlocked } from '../effects/spec-op-handlers.mjs';

const PISHEN_ID = 4732;
const SLEEP_STATUS_ID = 8;

function ensureSideState(state, side) {
  if (!state || side < 0 || side > 1) return null;
  if (!Array.isArray(state.sideState)) state.sideState = [{}, {}];
  while (state.sideState.length < 2) state.sideState.push({});
  if (!state.sideState[side] || typeof state.sideState[side] !== 'object') state.sideState[side] = {};
  return state.sideState[side];
}

function isAttackMove(ctx, move = null) {
  const mv = move ?? ctx?.move ?? ctx?.skill ?? ctx?.usedMove ?? null;
  if (!mv) return true;
  if (typeof mv === 'number') return [1, 2].includes(Number(mv));
  const cat = Number(mv.Category ?? mv.category ?? mv.Cat ?? mv.typeCategory);
  return [1, 2].includes(cat);
}

function safeHeal(ctx, fighter, amount) {
  const raw = Math.max(0, Math.floor(amount));
  if (!fighter || fighter.hp <= 0 || raw <= 0) return 0;
  if (typeof ctx?.heal === 'function') return ctx.heal(fighter, raw);
  const cap = effectiveMaxHpOf(fighter);
  const before = fighter.hp;
  fighter.hp = Math.min(cap, fighter.hp + raw);
  return fighter.hp - before;
}

function skillHealWithGuard(ctx, fighter, amount) {
  const raw = Math.max(0, Math.floor(amount));
  if (!fighter || fighter.hp <= 0 || raw <= 0) return 0;
  if (queryRuleAny(RULE_CHANNELS.GLOBAL_EFFECT_SILENCE, { state: ctx?.state })) {
    ctx?.log?.(`${fighter.name} 处于「四杀鬼囹」，无法恢复体力`);
    return 0;
  }
  const punishFx = (fighter.effects || []).find(
    (e) => e && !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'healBlockPunish',
  );
  if (punishFx) {
    runRegisteredSpecOp(punishFx.spec, { ...(ctx || {}), self: fighter, fighter, amount: raw });
    ctx?.log?.(`${fighter.name} 无法通过自身技能恢复体力`);
    return 0;
  }
  const blocked = (fighter.effects || []).some(
    (e) => e && !e.delay && (e.turns == null || e.turns > 0)
      && (e.spec?.op === 'healBlock' || (e.spec?.op === 'healReduce' && (e.spec.pct ?? 0) >= 100)),
  ) || queryRuleAny(RULE_CHANNELS.BLOCKS_SKILL_HEAL, { fighter, ctx });
  if (blocked) {
    ctx?.log?.(`${fighter.name} 无法通过自身技能恢复体力`);
    return 0;
  }
  return safeHeal(ctx, fighter, raw);
}

/**
 * 统计己方其他存活精灵带来的增伤/减伤/吸血百分比总和（boss 有效）：
 * 常规队友 +5%/只（常规 5 只最高 25%）；皮皮 +10%、比波 +11%、波克尔 +12%。
 */
export function pishenAliveAlliesBonusPct(self, state = null) {
  if (!self || !state) return 0;
  const side = fighterSide(state, self);
  if (side < 0 || !Array.isArray(state.teams?.[side])) return 0;
  let sum = 0;
  for (const m of state.teams[side]) {
    if (!isBenchActive(m) || m === self) continue;
    if (m.monsterId === 10 || m.monsterId === 3295 || m.name === '皮皮') sum += 10;
    else if (m.monsterId === 11 || m.name === '比波') sum += 11;
    else if (m.monsterId === 12 || m.name === '波克尔') sum += 12;
    else sum += 5;
  }
  return sum;
}

export function pishenFeathersOf(state, side) {
  return state?.sideState?.[side]?.pishenFeathers ?? 0;
}

export function isPishenFighter(fighter) {
  return hasTraitOp(fighter, 'pishenBattleStart')
    || hasTraitOp(fighter, 'pishenModifyOutgoing')
    || hasTraitOp(fighter, 'spirit:4732:onBattleStart')
    || hasTraitOp(fighter, 'spirit:4732:modifyOutgoing')
    || (fighter?.monsterId === PISHEN_ID && fighter?.soul?.id === 'effectIcon:1930');
}

function isKo(c) {
  return !c.koEffectsBlocked && (c.targetHpBefore ?? 1) > 0 && c.target?.hp <= 0;
}

function reverseSelfStatDown(c) {
  if (!c.self || !hasStatDown(c.self)) return false;
  const { changed } = reverseStatDowns(c, c.self, { respectLock: true, checkCanUp: true, zeroIfCannotUp: true });
  if (changed) c.log?.(`${c.self.name} 反转了自身的能力下降状态`);
  return changed;
}

/**
 * 闪光皮神场下神羽救援：己方场上精灵 0 < 体力 < 1/2 且低于场下存活皮神体力时，
 * 消耗 1 片神羽将场上体力直接对齐至 min(有效体力上限, 皮神体力)（无视禁疗/减疗）。
 */
export function runPishenBenchFeatherRescue(state, side, log = null) {
  if (!state || side < 0 || side > 1 || !isPvpBattle(state)) return false;
  const ss = state.sideState?.[side];
  const feathers = ss?.pishenFeathers ?? 0;
  if (feathers < 1 || isOffFieldTargetBlocked(state)) return false;

  const active = state.fighters?.[side];
  if (!active || active.hp <= 0) return false;
  const team = state.teams?.[side];
  if (!Array.isArray(team)) return false;

  const ppi = team.find((m) => isBenchActive(m) && m !== active && isPishenFighter(m));
  if (!ppi) return false;

  const activeMax = effectiveMaxHpOf(active);
  if (active.hp * 2 >= activeMax || active.hp >= ppi.hp) return false;

  ss.pishenFeathers = feathers - 1;
  const targetHp = Math.min(activeMax, ppi.hp);
  const gain = Math.max(0, targetHp - active.hp);
  active.hp = targetHp;
  log?.(`${ppi.name} 消耗 1 片神羽（剩余 ${ss.pishenFeathers}），将 ${active.name} 体力直接增加至 ${active.hp}（+${gain}，无视禁疗/减疗）`);
  return true;
}

export const pishen4732 = defineSpirit({
  id: PISHEN_ID,
  slug: 'pishen',
  name: '闪光皮神',
  soulId: 'effectIcon:1930',
  coreMoveIds: [37812, 28976, 28977, 37813, 37815],
  families: ['meta-pishen-4732'],
  assumptions: [
    '闪光皮神（1930）：己方每有1只其他存活精灵受攻-5%/攻伤+5%/吸伤5%（皮皮/比波/波克尔为10%/11%/12%，boss有效）；开战获7片神羽，每片回合末回50体，队友回合末体力<1/2且低于自身耗1片对齐体力，失尽神羽后攻技命中令敌睡眠（boss无效）',
  ],
  soulMatch: (text) => typeof text === 'string'
    && text.includes('7片神羽')
    && text.includes('皮皮、比波、波克尔'),

  timings: {
    onBattleStart(ctx) {
      const state = ctx?.state ?? null;
      const self = ctx?.self;
      if (!self || !state || !isPvpBattle(ctx)) return false;
      if (ctx?.approx) return false;
      const side = fighterSide(state, self);
      if (side < 0) return false;
      const ss = ensureSideState(state, side);
      ss.pishenFeathers = 7;
      ss.pishenFeathersInit = true;
      ctx?.log?.(`${self.name} 战斗开始获得 7 片神羽`);
      return true;
    },

    modifyOutgoing(ctx) {
      if (!ctx || !ctx.self || !isAttackMove(ctx)) return false;
      const pct = pishenAliveAlliesBonusPct(ctx.self, ctx.state);
      if (!(pct > 0)) return false;
      if (typeof ctx.outgoingMul !== 'number') ctx.outgoingMul = 1;
      applyOutgoingAmp(ctx, pct, {extra: true});
      return true;
    },

    modifyIncoming(ctx) {
      if (!ctx || !ctx.self || !isAttackMove(ctx)) return false;
      const pct = pishenAliveAlliesBonusPct(ctx.self, ctx.state);
      if (!(pct > 0)) return false;
      ctx.incomingMul = (typeof ctx.incomingMul === 'number' ? ctx.incomingMul : 1) * Math.max(0, 1 - pct / 100);
      return true;
    },

    afterSkill(ctx) {
      if (!ctx) return false;
      const selfReal = ctx.self ?? ctx.attacker ?? null;
      const foeReal = ctx.foe ?? ctx.target ?? ctx.defender ?? null;
      if (!selfReal || !isAttackMove(ctx)) return false;

      let fired = false;
      // ① 红伤吸血（boss 有效）：floor(dealt * sumPct / 100)
      const dealt = ctx.dealt ?? 0;
      const pct = pishenAliveAlliesBonusPct(selfReal, ctx.state);
      if (dealt > 0 && pct > 0 && selfReal.hp > 0) {
        const healAmt = Math.floor((dealt * pct) / 100);
        if (healAmt > 0) {
          const gained = skillHealWithGuard(ctx, selfReal, healAmt);
          if (gained > 0) ctx.log?.(`${selfReal.name} 魂印吸取恢复 ${gained} 点体力`);
          fired = true;
        }
      }

      // ② 神羽为 0 且为攻击技能，命中后 100% 令对手睡眠（status 8，PvP）
      const state = ctx.state ?? null;
      if (isPvpBattle(state) && ctx.hit !== false && foeReal && foeReal.hp > 0) {
        const side = fighterSide(state, selfReal);
        const ss = side >= 0 ? state?.sideState?.[side] : null;
        if (ss && ss.pishenFeathersInit && (ss.pishenFeathers ?? 0) === 0) {
          if (!ctx.blocksStatus?.(foeReal, SLEEP_STATUS_ID)) {
            const res = applyStatusResult(foeReal, SLEEP_STATUS_ID, null, ctx.log ?? (() => {}), selfReal, ctx.random ?? Math.random);
            if (res?.succeeded) fired = true;
          } else {
            ctx.log?.(`${foeReal.name} 免疫异常，${STATUS_DEFS[SLEEP_STATUS_ID]?.name ?? '睡眠'}未生效`);
          }
        }
      }
      return fired;
    },

    turnEnd(ctx) {
      const state = ctx?.state ?? null;
      const self = ctx?.self;
      if (!self || self.hp <= 0 || !state || !isPvpBattle(ctx)) return false;
      if (ctx?.approx) return false;
      const side = fighterSide(state, self);
      if (side < 0) return false;
      const feathers = pishenFeathersOf(state, side);
      if (!(feathers > 0)) return false;
      const gained = safeHeal(ctx, self, 50 * feathers);
      if (gained > 0) ctx?.log?.(`${self.name} 凭借 ${feathers} 片神羽恢复 ${gained} 点体力`);
      return gained > 0;
    },
  },

  events: {
    [BATTLE_EVENTS.TEAM_TURN_END]: {
      // 顺位：3739 树海(10) → 3291 星皇之赐兜底(20) → 4732 神羽救援(30)
      priority: 30,
      fn(ev, ctx) {
        const payload = ev?.payload;
        return runPishenBenchFeatherRescue(ctx?.state, payload?.side, ctx?.log);
      },
    },
  },

  sideEffects: {
    // 1719 (神光 [turns, basePct, critExtraPct]): 击败对手则下{0}回合攻伤+{1}%，暴击击败再+{2}%
    1719: {
      shape: 'tpp',
      label: '击败增伤',
      after(c, a, h) {
        if (!isKo(c)) return false;
        const isCrit = Boolean(c.crit || c.critHit);
        const totalPct = a[1] + (isCrit ? a[2] : 0);
        h.grantTurn(c.self, 1719, a[0], {
          delay: 1,
          spec: {op: 'outgoingMul', a: 1 + totalPct / 100, attacksOnly: true},
        });
        c.log?.(`${c.self.name} ${isCrit ? '以致命一击' : ''}击败对手，下 ${a[0]} 回合攻击伤害提升 ${totalPct}%`);
        return true;
      },
    },

    // 1279 (神返 [hits]): 反转自身能力下降，成功则对手下{0}次技能无效
    1279: {
      shape: 'n',
      skillEffect(c, a, h) {
        if (!reverseSelfStatDown(c)) return false;
        if (c.target && c.target.hp > 0) {
          h.grantTurn(c.target, 1279, null, {
            countBased: true,
            bind: 'foe',
            spec: {op: 'blockAnySkill', left: a[0]},
          });
          c.log?.(`${c.self.name} 反转能力下降成功，令 ${c.target.name} 下 ${a[0]} 次使用的技能无效`);
        }
        return true;
      },
    },
  },
});

registerSpiritPlugin(pishen4732);
export default pishen4732;
