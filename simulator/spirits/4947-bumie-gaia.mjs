/**
 * #4947 不灭战魂·盖亚 (effectIcon:2147) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:2147` / `effectId:2547`，`boss无效`）：
 *   1. 自身存活于场下时（后台反小概率抗性 / 特性监控，受 `SE#2574` 场下隔离屏蔽）：
 *      对方每次触发 ≤10% 抗性、执行 ≤10% 概率通用特性或 ≤10% 概率异常附加（`ON_STATUS_CHANCE` /
 *      `ON_LOW_PROB_OBSERVED`）时获 1 分「不武」（上限 4 分，额外视为武道）。
 *      当回合结束后（`ON_POST_TURN_END`）消除其回合类效果、能力提升状态并令其害怕。
 *   2. 自身存活于场上时：
 *      - 攻击技能无视对手能力等级提升（接入 `RULE_CHANNELS.STAGE_VIEW`，同步作用于 `actingSpeed`、
 *        命中与伤害公式，修复 Gap Audit L342 `4947 S2-1`）；
 *      - 使用攻击技能时若对手无能力提升，则下回合自身攻击技能先制 +2。
 *   3. 回合开始时（`turnStart`）：
 *      - 处于异常状态 → 2 回合受攻减伤 50%（通用加算）；
 *      - 无异常状态 → 2 回合战阶结束时恢复 30% 最大体力；
 *      - 场上存在任意武道（含对方不武）→ 开启「胜之道」（Phase 9 `INTERCEPT_ATTACK_BLOCK`
 *        抵挡拥有武道对手的攻击后关闭）并减少对方 1 分不武。
 *   4. 战阶结束时（`battlePhaseEnd`）：若当回合任一方使用了攻击技能，记录双方攻伤和；
 *      下回合攻技附记录 50% 百分比伤害，且记录 < 200 时攻伤 +100%（通用加算）。
 * - 专属核心技能 SideEffects（3 项；共享 SE 2145/1776/2574/1156/191/47/1475/855/1014/971/681/843/697/699/760/779
 *   与通用 SE 1179/1265/864 留存原批次）：
 *   - 1147 (战·盖世破元): 未击败对手则消除对手能力提升状态
 *   - 2575 (战·混罡乱舞): 自身拥有武道时消对手武道并令其衰弱{0}回合，未触发则对手{1}回合内无法行动
 *   - 1043 (战·混罡乱舞): 反转自身能力下降状态，反转成功则{0}回合受到的攻击伤害转化为自身体力
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  hasStatUp,
  hasStatDown,
  clearStageSign,
} from '../kernel/index.mjs';
import { applyChanneledDamage, applyOutgoingAmp, clearFoeStatUps } from '../effects/ops.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { reverseSelfDown } from '../effects/conditional-stage.mjs';
import { procStatUpClearedAuras } from '../effects/meta-batch1.mjs';
import { isOffFieldTargetBlocked } from '../effects/meta-batch3b.mjs';
import { applyStatusResult } from '../statuses.mjs';

export const GAIA_4947_ID = 4947;

const FEAR_ID = 7;

function findSide(state, fighter) {
  if (!state || !fighter) return -1;
  const idx = state.fighters?.indexOf(fighter) ?? -1;
  if (idx >= 0) return idx;
  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) {
      if (state.teams[s]?.includes(fighter)) return s;
    }
  }
  return -1;
}

function hasAbnormal(f) {
  return (f?.statuses?.length ?? 0) > 0;
}

// ==================== 不灭战魂·盖亚 (4947 / 2147) Helpers ====================

export function hasGaia4947Soul(f) {
  return Boolean(f && f.monsterId === GAIA_4947_ID && f.soul?.id === 'effectIcon:2147' && f.traits?.length > 0);
}

export function hasShengzhidao(f) {
  return f?.traitState?.['gaia4947:shengzhidao']?.a === 1;
}

export function buwuPoints(state, side) {
  if (!state || (side !== 0 && side !== 1)) return 0;
  return Math.max(0, Math.min(4, state.sideState?.[side]?.buwu ?? 0));
}

export function fighterHasAnyWudao(fighter, state) {
  if (!fighter) return false;
  if (fighter?.traitState?.['wudao:state'] != null) return true;
  if (hasShengzhidao(fighter)) return true;
  const s = findSide(state, fighter);
  return s >= 0 && buwuPoints(state, s) > 0;
}

export function clearFighterWudao(fighter, state, log) {
  if (!fighter) return false;
  let cleared = false;
  if (fighter.traitState?.['wudao:state'] != null) {
    delete fighter.traitState['wudao:state'];
    cleared = true;
  }
  if (fighter.traitState?.['gaia4947:shengzhidao']?.a === 1) {
    fighter.traitState['gaia4947:shengzhidao'].a = 0;
    cleared = true;
  }
  const s = findSide(state, fighter);
  if (s >= 0 && (state?.sideState?.[s]?.buwu ?? 0) > 0) {
    state.sideState[s].buwu = 0;
    cleared = true;
  }
  if (cleared) log?.(`${fighter.name} 的武道被消除`);
  return cleared;
}

/** Grant 1 point of 不武 (cap 4) to `victimSide` if opponent has an alive bench 4947 (and 2574 isn't active). */
export function grantBuwuIfBenchGaia(state, victimSide, log) {
  if (!state?.fighters || !isPvpBattle(state)) return 0;
  if (victimSide !== 0 && victimSide !== 1) return 0;
  if (state._inBuwuResolve || isOffFieldTargetBlocked(state)) return 0;
  const gaiaSide = 1 - victimSide;
  const team = Array.isArray(state.teams?.[gaiaSide]) ? state.teams[gaiaSide] : [];
  const benchGaia = team.find((m) => m && m !== state.fighters[gaiaSide] && m.hp > 0 && hasGaia4947Soul(m));
  if (!benchGaia) return 0;

  const ss = ensureSideStateObj(state, victimSide);
  const before = ss.buwu ?? 0;
  ss.buwu = Math.min(4, before + 1);
  ss.buwuGainedRound = state.round ?? 0;
  const victim = state.fighters[victimSide];
  log?.(`场下 ${benchGaia.name} 触发魂印，令 ${victim?.name ?? '对手'} 获得 1 分「不武」（当前 ${ss.buwu}/4）`);
  return 1;
}

/** Called when `victim` successfully resists a status via <=10% resistance. */
export function gaia4947ObserveLowProbResist(state, victim, resPct, log) {
  if (!(resPct > 0 && resPct <= 10)) return 0;
  const side = findSide(state, victim);
  if (side < 0) return 0;
  return grantBuwuIfBenchGaia(state, side, log);
}

/** Called when `actorSide` executes a <=10% generic probabilistic characteristic (瞬杀/颤栗/静电/回神). */
export function gaia4947ObserveLowProbChar(state, actorSide, chance, log) {
  if (!(chance > 0 && chance <= 10)) return 0;
  return grantBuwuIfBenchGaia(state, actorSide, log);
}

/**
 * 不武 (effectDes:569)：己方获得不武的当回合结束后，消除己方在场精灵的回合类效果、能力提升状态并令其害怕。
 */
export function resolveBuwuTurnEnd(state, ctxFactory) {
  if (!state?.fighters || !isPvpBattle(state) || !state.sideState) return 0;
  let resolved = 0;
  for (let side = 0; side < 2; side++) {
    const ss = state.sideState[side];
    if (!ss || ss.buwuGainedRound !== (state.round ?? 0)) continue;
    ss.buwuGainedRound = -1;
    const holder = state.fighters[side];
    const foe = state.fighters[1 - side];
    if (!holder || holder.hp <= 0) continue;
    const ctx = ctxFactory(holder, foe);
    state._inBuwuResolve = true;
    try {
      ctx.log?.(`「不武」当回合结束后结算：清除 ${holder.name} 的回合类效果与能力提升并触发害怕`);
      ctx.clearRound(holder);
      const upCnt = Object.values(holder.stages || {}).filter((v) => v > 0).length;
      if (upCnt > 0 && clearStageSign(holder, 'up')) {
        procStatUpClearedAuras(holder, foe, upCnt, ctx);
      }
      if (!ctx.blocksStatus?.(holder, FEAR_ID)) {
        applyStatusResult(holder, FEAR_ID, null, ctx.log, foe, ctx.random);
      }
      resolved++;
    } finally {
      delete state._inBuwuResolve;
    }
  }
  return resolved;
}

/**
 * 胜之道 (effectDes:570) Phase 9 BLOCK：抵挡拥有武道的对方的攻击，触发后衍化武道（4947 无衍化轨迹 → 关闭）。
 */
export function resolveGaia4947ShengzhidaoBlock(target, attacker, amount, { state, log }) {
  if (!isPvpBattle(state) || !(amount > 0)) return { blocked: false };
  if (!hasGaia4947Soul(target) || !hasShengzhidao(target)) return { blocked: false };
  if (!fighterHasAnyWudao(attacker, state)) return { blocked: false };
  target.traitState['gaia4947:shengzhidao'].a = 0;
  log?.(`${target.name}「胜之道」抵挡了拥有武道的 ${attacker.name} 的攻击，随后衍化武道关闭`);
  return { blocked: true };
}

export function clearGaia4947StayState(f) {
  if (!f?.traitState) return;
  delete f.traitState['gaia4947:shengzhidao'];
  delete f.traitState['gaia4947:dmgRed'];
  delete f.traitState['gaia4947:bpeHeal'];
  delete f.traitState['gaia4947:dmgRec'];
  delete f.traitState['gaia4947:nextAtkPrio'];
}

// ==================== 单文件插件注册 ====================

export const bumieGaia4947 = defineSpirit({
  id: GAIA_4947_ID,
  slug: 'bumie-gaia',
  name: '不灭战魂·盖亚',
  soulId: 'effectIcon:2147',
  coreMoveIds: [38539, 29457, 29458, 38540, 38541],
  soulTextIncludes: ['不武', '胜之道'],
  families: ['meta-gaia-4947'],
  assumptions: [
    '不灭战魂·盖亚（2147）：存活于场下时对方每次触发<=10%抗性或执行<=10%概率特性获1分不武(上限4分，当回合末消回合/消强并令其害怕，额外视为武道)；在场攻击无视对手强化且对手无强化则下回合攻技先制+2；回合初异常则2回合受攻-50%，无异常则2回合战阶末回30%体，场上存在武道则开胜之道(抵挡武道对手攻击后关闭)并减对方1分不武；战阶末若当回合有攻技则记录双方攻伤和，下回合攻技附50%记录粉伤，记录<200则攻伤+100%',
  ],

  state: {
    stay: [
      'gaia4947:shengzhidao',
      'gaia4947:dmgRed',
      'gaia4947:bpeHeal',
      'gaia4947:dmgRec',
      'gaia4947:nextAtkPrio',
    ],
  },

  rules: {
    // S1: 场下观察 <=10% 异常附加概率（b8:gaia4947StatusChance）
    [RULE_CHANNELS.ON_STATUS_CHANCE]: {
      priority: 20,
      fn: ({ state, attacker, chance, log, source }) => {
        if (source !== 'finalize' || !(chance > 0 && chance <= 10)) return false;
        const aSide = findSide(state, attacker);
        if (aSide < 0) return false;
        return grantBuwuIfBenchGaia(state, aSide, log) > 0;
      },
    },

    // S1: 场下观察 <=10% 抗性触发与通用概率特性执行
    [RULE_CHANNELS.ON_LOW_PROB_OBSERVED]: {
      priority: 20,
      fn: ({ state, kind, victim, side, chance, log }) => {
        if (kind === 'resist') return gaia4947ObserveLowProbResist(state, victim, chance, log) > 0;
        if (kind === 'char') return gaia4947ObserveLowProbChar(state, side, chance, log) > 0;
        return false;
      },
    },

    // S1: 不武当回合结束后清算（b8:buwuTurnEnd）
    [RULE_CHANNELS.ON_POST_TURN_END]: {
      priority: 20,
      fn: ({ state, makeCtx }) => resolveBuwuTurnEnd(state, makeCtx) > 0,
    },

    // S3-2: 胜之道 Phase 9 BLOCK（b8:gaia4947ShengzhidaoBlock）
    [RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK]: {
      priority: 20,
      fn: ({ target, attacker, amount, state, log }) =>
        Boolean(resolveGaia4947ShengzhidaoBlock(target, attacker, amount, { state, log }).blocked),
    },

    // S2-1 (Gap Audit L342): 在场攻击技能常驻无视对手能力等级提升（同步 actingSpeed、命中与伤害公式）
    [RULE_CHANNELS.STAGE_VIEW]: {
      priority: 50,
      fn: (view) => {
        const { viewer, move, state } = view;
        if (!viewer || !move || move.item || move.switch != null || !isPvpBattle(state)) return false;
        if (![1, 2].includes(Number(move.Category)) || !hasGaia4947Soul(viewer)) return false;
        view.ignoreFoeUp = true;
        return true;
      },
    },
  },

  timings: {
    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      const state = ctx.state;
      if (!self || self.hp <= 0) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);

      if (hasAbnormal(self)) {
        ts['gaia4947:dmgRed'] = { k: 'counter', a: 1, p: 0, l: 2, b: round, e: 0, n: 50 };
        ctx.log?.(`${self.name} 回合开始处于异常状态，2 回合内受到的攻击伤害减少 50%`);
      } else {
        ts['gaia4947:bpeHeal'] = { k: 'counter', a: 1, p: 0, l: 2, b: round, e: 0, n: 30 };
        ctx.log?.(`${self.name} 回合开始未处于异常状态，2 回合内战阶结束时恢复 30% 最大体力`);
      }

      if (fighterHasAnyWudao(self, state) || fighterHasAnyWudao(foe, state)) {
        ts['gaia4947:shengzhidao'] = { k: 'counter', a: 1, p: 0, l: 0, b: round, e: 0, n: 1 };
        const foeSide = findSide(state, foe);
        let reduced = false;
        if (foeSide >= 0 && (state?.sideState?.[foeSide]?.buwu ?? 0) > 0) {
          state.sideState[foeSide].buwu = Math.max(0, state.sideState[foeSide].buwu - 1);
          reduced = true;
        }
        ctx.log?.(`${self.name} 感应场上武道开启「胜之道」${reduced ? `，减少对方 1 分不武（剩余 ${state.sideState[foeSide].buwu}）` : ''}`);
      }
      return true;
    },

    priority(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || ![1, 2].includes(Number(ctx.move?.Category))) return false;
      const rec = self.traitState?.['gaia4947:nextAtkPrio'];
      if (rec?.a === 1 && rec.b === getRound(ctx)) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + (rec.n ?? 2);
        return true;
      }
      return false;
    },

    beforeSkill(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || ![1, 2].includes(Number(ctx.move?.Category))) return false;
      if (foe && !hasStatUp(foe)) {
        const ts = ensureTraitState(self);
        ts['gaia4947:nextAtkPrio'] = { k: 'counter', a: 1, p: 0, l: 1, b: getRound(ctx) + 1, e: 0, n: 2 };
        ctx.log?.(`${self.name} 攻击时对手无能力提升，下回合攻击技能先制 +2`);
        return true;
      }
      return false;
    },

    modifyOutgoing(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || ![1, 2].includes(Number(ctx.move?.Category))) return false;
      ctx.ignoreFoeUp = true;
      const rec = self.traitState?.['gaia4947:dmgRec'];
      if (rec?.a === 1 && rec.b === getRound(ctx) && rec.n < 200) {
        applyOutgoingAmp(ctx, 100, { extra: false });
        if (!isApprox(ctx)) ctx.log?.(`${self.name} 上回合攻伤记录 ${rec.n} < 200，本回合造成的攻击伤害提升 100%`);
      }
      return true;
    },

    modifyIncoming(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      if ((self.traitState?.['gaia4947:dmgRed']?.l ?? 0) > 0) {
        ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + 50;
        if (!isApprox(ctx)) ctx.log?.(`${self.name} 魂印异常减伤生效，受到的攻击伤害减少 50%`);
        return true;
      }
      return false;
    },

    afterAttack(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const target = ctx.target;
      if (!self || !target || target.hp <= 0) return false;
      if (![1, 2].includes(Number(ctx.move?.Category))) return false;
      const rec = self.traitState?.['gaia4947:dmgRec'];
      if (rec?.a === 1 && rec.b === getRound(ctx)) {
        const pink = Math.floor(rec.n * 0.5);
        if (pink > 0) {
          const d = applyChanneledDamage(ctx, target, pink, 'percent');
          ctx.log?.(`${self.name} 魂印附加上回合攻伤记录 50% 的百分比伤害（${d} 点）`);
          return d > 0;
        }
      }
      return false;
    },

    battlePhaseEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const state = ctx.state;
      if (!self || self.hp <= 0) return false;
      const ts = ensureTraitState(self);
      let fired = false;
      if ((ts['gaia4947:bpeHeal']?.l ?? 0) > 0) {
        const amt = Math.floor(self.maxHp * 0.3);
        const gained = ctx.heal(self, amt);
        if (gained > 0) ctx.log?.(`${self.name} 战阶结束魂印恢复 ${gained} 点体力`);
        fired = true;
      }
      if (state?._roundAtkUsed === state?.round) {
        const total = Math.max(0, state._roundAtkDmg ?? 0);
        ts['gaia4947:dmgRec'] = { k: 'counter', a: 1, p: 0, l: 1, b: (state.round ?? 0) + 1, e: 0, n: total };
        ctx.log?.(`${self.name} 战阶结束记录当回合双方攻击伤害 ${total} 点`);
        fired = true;
      }
      return fired;
    },

    turnEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const ts = ctx.self?.traitState;
      if (!ts) return false;
      const round = getRound(ctx);
      for (const k of ['gaia4947:dmgRed', 'gaia4947:bpeHeal']) {
        if (ts[k]?.l > 0) {
          ts[k].l -= 1;
          if (ts[k].l <= 0) delete ts[k];
        }
      }
      for (const k of ['gaia4947:dmgRec', 'gaia4947:nextAtkPrio']) {
        if (ts[k] && ts[k].b <= round) delete ts[k];
      }
      return true;
    },
  },

  sideEffects: {
    // 1147 (战·盖世破元): 未击败对手则消除对手能力提升状态
    1147: {
      shape: '',
      label: '未击败消强',
      after(c) {
        if (!c.target || c.target.hp <= 0) return false;
        const changed = clearFoeStatUps(c, c.target).changed;
        if (changed) {
          c.log?.(`${c.self.name} 未击败对手，消除了 ${c.target.name} 的能力提升状态`);
        }
        return changed;
      },
    },

    // 2575 (战·混罡乱舞): 自身拥有武道时，消除对手的武道并令对手衰弱{0}回合，未触发则对手{1}回合内无法行动
    2575: {
      shape: 'tt',
      label: '武道消除衰弱或无法行动',
      after(c, a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        if (fighterHasAnyWudao(c.self, c.state)) {
          clearFighterWudao(c.target, c.state, c.log);
          putStatus(c, 'foe', 11, a[0]); // 11 = 衰弱
          return true;
        }
        h.grantTurn(c.target, 2575, a[1], { spec: { op: 'immobilize' } });
        c.log?.(`${c.self.name} 未拥有武道，令 ${c.target.name} ${a[1]} 回合内无法行动`);
        return true;
      },
    },

    // 1043 (战·混罡乱舞): 反转自身能力下降状态，反转成功则{0}回合受到的伤害转化为自身体力
    1043: {
      shape: 't',
      label: '反弱成功伤转体',
      after(c, a, h) {
        if (!hasStatDown(c.self)) return false;
        const flipped = Object.values(reverseSelfDown({ ...c, h })).some(Boolean);
        if (!flipped) return false;
        h.grantTurn(c.self, 1043, a[0], { spec: { op: 'convertAttackDamage' } });
        c.log?.(`${c.self.name} 反转能力下降成功，${a[0]} 回合内受到的攻击伤害转化为自身体力`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(bumieGaia4947, { replace: true });
