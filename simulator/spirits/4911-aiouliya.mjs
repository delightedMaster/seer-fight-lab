/**
 * #4911 星光·艾欧丽娅 (effectIcon:2097) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:2097` / `effectId:2516`，`boss无效`）：
 *   1. 登场时（onEntry）：若双方均不处于骑士决斗类状态（骑士决斗 / 生效中骑士决斗·落败），
 *      为双方同时附加「骑士决斗」（进入解异、强制双方下次使用的技能转化为第五技能、无可用第五禁动；
 *      死亡或主动下场转化为「骑士决斗·落败」，对手同步解除决斗）。
 *      「骑士决斗·落败」令己方危机感 +1、封锁击败/被击败类效果、最后 1 只存活时失效；
 *      4911 自身持有的「骑士决斗·落败」仅持续 4 回合（含转化当回合末首次扣减，修复 S1-2 偏差）。
 *   2. 回合开始时（turnStart）：
 *      - 自身体力 > 对手体力：全属性 +1，所有技能恢复 4 点 PP；
 *      - 自身体力 < 对手体力：当回合全技能先制 +1，且无视对手能力提升状态（接入 STAGE_VIEW 同步影响速度与攻防，修复 S2-2）。
 *   3. 受到致死伤害时（surviveLethal）：若为己方最后 1 只存活精灵且当前速度 > 170，
 *      保留 1 点体力并失去 170 点速度面板值（速度 ≤ 170 失效，保留 M2 S3 修复）。
 * - 专属核心技能 SideEffects（8 项；共享 SE 留存原批次）：
 *   - 1099 (偕行世界的尽头): `skillEffect` 消强（`clearFoeStatUps`，修复 M5-2 / SYS-05），成功则自身免疫下 1 次异常
 *   - 1515 (偕行世界的尽头): 对手体力上限 > 1700 攻伤 +170%（通用加算）；< 1700 附自身速度 17% 百分比伤害
 *   - 2039 (苍色冰原): 3 回合内强化被消/吸 100% 令对手冰封，未触发免疫下 1 次攻击（属性技留 `after` 对齐 observed-engine）
 *   - 2142 (歼世灭尽的隆冬): 无视对手正先制等级（统一经 `RULE_CHANNELS.IGNORE_FOE_PRIORITY` 结算）
 *   - 2176 (霜结骑士): 100% 渐冻，未触发清对手威力最高攻击技 PP（查技能定义过滤攻击技，保留 M2 修复；属性技留 `after`）
 *   - 2247 (歼世灭尽的隆冬): 自身为己方最后 1 只存活精灵时先制 +1
 *   - 2503 (歼世灭尽的隆冬): 对手处于骑士决斗类状态时无视其攻击伤害减少类效果
 *   - 2505 (偕行世界的尽头): 冰封对手，每 170 速每次在场限 1 次（`aiou:2505used` 注册 `state.stay`，修复 M5-5）
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  hasTraitOp,
  STAT_KEYS,
  addStage,
} from '../kernel/index.mjs';
import { clearFoeStatUps, clearMoveSlotsPp, applyOutgoingAmp } from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { grantImmuneStatusCharges } from '../effects/meta-batch1.mjs';
import { clearStatuses, engineStatusFromClient } from '../statuses.mjs';

export const AIOULIYA_ID = 4911;

const eng = (idx) => engineStatusFromClient(idx);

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

function teamOf(state, side) {
  if (Array.isArray(state?.teams?.[side])) return state.teams[side];
  const f = state?.fighters?.[side];
  return f ? [f] : [];
}

function statByClientCode(f, code) {
  // Client stat index: 0=atk, 1=def, 2=spAtk, 3=spDef, 4=spd, 5=hp
  const map = ['atk', 'def', 'spAtk', 'spDef', 'spd', 'hp'];
  const k = map[code] ?? 'spd';
  return k === 'hp' ? f.maxHp : (f.stats?.[k] ?? 300);
}

function hasAiouSoul(f) {
  if (!f || f.monsterId !== AIOULIYA_ID || f.vanished) return false;
  return hasTraitOp(f, 'spirit:4911:turnStart')
    || hasTraitOp(f, 'aiouTurnStart')
    || Boolean(f.traits?.length > 0 && f.soul?.id === 'effectIcon:2097');
}

// =================== 骑士决斗 Helpers ===================

export function hasKnightDuel(f) {
  return f?.traitState?.['aiou:duel']?.a === 1;
}

export function isDuelDefeatActive(f) {
  if (!f || f.traitState?.['aiou:duelDefeat']?.a !== 1) return false;
  // 自身为己方最后一只精灵时，骑士决斗·落败失效
  return (f.teamAlive ?? 1) > 1;
}

export function hasKnightDuelAny(f) {
  return hasKnightDuel(f) || isDuelDefeatActive(f);
}

export function syncDuelCrisis(state) {
  if (!state) return;
  if (!state.sideState) state.sideState = [{}, {}];
  for (let s = 0; s < 2; s++) {
    const team = teamOf(state, s);
    let activeDefeats = 0;
    for (const f of team) {
      if (isDuelDefeatActive(f)) activeDefeats += 1;
    }
    const base = state.sideState[s].baseCrisis ?? 0;
    state.sideState[s].crisis = base + activeDefeats;
  }
}

export function getSideCrisis(state, side) {
  syncDuelCrisis(state);
  return state?.sideState?.[side]?.crisis ?? 0;
}

export function hasUsableFifthSkill(fighter, canUseSlotFn) {
  if (!fighter?.moves?.length) return false;
  return fighter.moves.some((sl) => sl.fifth && (canUseSlotFn ? canUseSlotFn(fighter, sl) : sl.pp > 0));
}

export function isDuelImmobilized(fighter, foe, canUseSlotFn) {
  if (!fighter) return false;
  if (hasKnightDuel(fighter)) {
    return !hasUsableFifthSkill(fighter, canUseSlotFn);
  }
  if (isDuelDefeatActive(fighter) && foe?.monsterId === AIOULIYA_ID) {
    return !hasUsableFifthSkill(fighter, canUseSlotFn);
  }
  return false;
}

export function resolveDuelMoveConversion(self, move, slot, data, canUseSlotFn, getMoveFn, log) {
  if (!self?.traitState?.['aiou:duelConvertFifth']?.a) {
    return { move, slot, immobilized: false };
  }
  delete self.traitState['aiou:duelConvertFifth'];
  const fifthSlot = (self.moves || []).find((sl) => sl.fifth && (canUseSlotFn ? canUseSlotFn(self, sl) : sl.pp > 0));
  if (!fifthSlot) {
    log?.(`${self.name} 受「骑士决斗」影响，没有可使用的第五技能，无法行动`);
    return { move: null, slot: null, immobilized: true };
  }
  const fifthMove = getMoveFn ? getMoveFn(data, fifthSlot.id) : move;
  if (fifthMove && fifthSlot.id !== move?.ID) {
    log?.(`${self.name} 受「骑士决斗」影响，本次技能转化为第五技能「${fifthMove.Name}」`);
    return { move: fifthMove, slot: fifthSlot, immobilized: false };
  }
  return { move: fifthMove || move, slot: fifthSlot, immobilized: false };
}

export function onFighterLeaveDuel(state, fighter, reason, log) {
  if (!state || !fighter || !hasKnightDuel(fighter)) return;
  delete fighter.traitState['aiou:duel'];
  delete fighter.traitState['aiou:duelConvertFifth'];
  const mySide = findSide(state, fighter);
  if (reason === 'ko' || reason === 'voluntarySwitch') {
    const turns = fighter.monsterId === AIOULIYA_ID ? 4 : 999;
    ensureTraitState(fighter)['aiou:duelDefeat'] = {
      k: 'counter', a: 1, p: 0, l: 1, b: state.round ?? 0, e: 0, n: turns,
    };
    log?.(`${fighter.name} 的「骑士决斗」转化为「骑士决斗·落败」（己方危机感+1${fighter.monsterId === AIOULIYA_ID ? '，持续 4 回合' : ''}）`);
  } else {
    log?.(`${fighter.name} 解除「骑士决斗」`);
  }
  // 对手的骑士决斗消失时，自身同步解除骑士决斗
  if (mySide >= 0) {
    const foe = state.fighters?.[1 - mySide];
    if (foe && hasKnightDuel(foe)) {
      delete foe.traitState['aiou:duel'];
      delete foe.traitState['aiou:duelConvertFifth'];
      log?.(`${foe.name} 因对手骑士决斗消失，解除「骑士决斗」`);
    }
  }
  syncDuelCrisis(state);
}

/**
 * S1-2 fix: 4911 自身持有的「骑士决斗·落败」严格持续 4 回合（含转化当回合末首次扣减）。
 * `lastTickRound` 防止同回合重复扣减；同步更新 `def.b = round` 以兼容过渡期 legacy 调用不双重扣减。
 */
export function tickDuelDefeatDurations(state, log) {
  if (!state) return;
  const round = state.round ?? 0;
  for (let s = 0; s < 2; s++) {
    for (const f of teamOf(state, s)) {
      if (!f || f.monsterId !== AIOULIYA_ID) continue;
      const def = f.traitState?.['aiou:duelDefeat'];
      if (def?.a === 1 && def.n < 900) {
        if (def.lastTickRound === round) continue;
        def.lastTickRound = round;
        def.b = round;
        def.n -= 1;
        if (def.n <= 0) {
          delete f.traitState['aiou:duelDefeat'];
          log?.(`${f.name} 的「骑士决斗·落败」持续时间结束`);
        }
      }
    }
  }
  syncDuelCrisis(state);
}

export const aiouliya4911 = defineSpirit({
  id: AIOULIYA_ID,
  slug: 'aiouliya',
  name: '星光·艾欧丽娅',
  soulId: 'effectIcon:2097',
  coreMoveIds: [38417, 29369, 29370, 38418, 38419],
  soulTextIncludes: ['骑士决斗', '失去170点速度'],
  families: ['meta-aiou-2097'],
  assumptions: [
    '星光·艾欧丽娅（2097）：登场双方无决斗类状态则挂骑士决斗（进场解异、强制下次技能转第五、无第五禁动；阵亡/主动下场转骑士决斗·落败，己方危机感+1、封击败/被击败类效果、最后1只失效、自身仅持续4回合）；高血回合初全属性+1且回4PP，低血先+1且无视对手强化（含速度与双防）；最后存活受致死牺牲170速度留1血（速度≤170失效）。',
  ],

  state: {
    stay: ['aiou:2505used', 'aiou:lowHp'],
  },

  rules: {
    // S2-2: 低血当回合无视对手能力提升（同步接入 actingSpeed 速度比较与伤害公式）
    [RULE_CHANNELS.STAGE_VIEW]: {
      priority: 60,
      fn: (view) => {
        const { viewer, move, state } = view;
        if (!viewer || !isPvpBattle(state) || !hasAiouSoul(viewer)) return false;
        if (move && (move.item || move.switch != null)) return false;
        const round = state?.round ?? 0;
        if (viewer.traitState?.['aiou:lowHp']?.b !== round) return false;
        view.ignoreFoeUp = true;
        return true;
      },
    },

    // SE#2142 (歼世灭尽的隆冬): 无视对手正先制等级（忽略常规正先制，不锁必先）
    [RULE_CHANNELS.IGNORE_FOE_PRIORITY]: {
      priority: 40,
      fn: ({ move, foePriority }) => Boolean(move?.SideEffect?.includes(2142) && foePriority > 0 && foePriority < 1000),
    },

    // 骑士决斗·落败: 封锁击败/被击败类效果
    [RULE_CHANNELS.BLOCKS_KO_EFFECTS]: {
      priority: 50,
      fn: ({ fighter }) => isDuelDefeatActive(fighter),
    },

    // 骑士决斗 / 面对艾欧的落败态: 无可用第五技能时禁动
    [RULE_CHANNELS.IMMOBILIZES_FIGHTER]: {
      priority: 50,
      fn: ({ fighter, foe, canUseMoveSlot }) => isDuelImmobilized(fighter, foe, canUseMoveSlot),
    },

    // 骑士决斗: 强制下次使用的技能转化为第五技能
    [RULE_CHANNELS.CONVERT_SELECTED_MOVE]: {
      priority: 50,
      fn: ({ fighter, move, slot, data, canUseMoveSlot, getMoveById, log }) => {
        if (!fighter?.traitState?.['aiou:duelConvertFifth']?.a) return undefined;
        return resolveDuelMoveConversion(fighter, move, slot, data, canUseMoveSlot, getMoveById, log);
      },
    },

    // 离场/阵亡/驱逐转化或解除骑士决斗
    [RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD]: {
      priority: 50,
      fn: ({ state, fighter, reason, log }) => {
        onFighterLeaveDuel(state, fighter, reason, log);
        return false;
      },
    },

    // 危机感同步与 4911 骑士决斗·落败 4 回合递减
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 50,
      fn: ({ phase, state, log }) => {
        if (phase === 'sync') {
          syncDuelCrisis(state);
          return true;
        }
        if (phase === 'postRound') {
          tickDuelDefeatDurations(state, log);
          return true;
        }
        return false;
      },
    },
  },

  timings: {
    // S1-1 登场附加骑士决斗
    onEntry(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self) return false;
      // 每次登场重置本场在场计数（主路径亦由 state.stay 自动清理）
      const st = ensureTraitState(self);
      st['aiou:2505used'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
      if (hasKnightDuelAny(self) || (foe && hasKnightDuelAny(foe))) {
        return false;
      }
      st['aiou:duel'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
      if (self.statuses?.length) {
        clearStatuses(self, ctx);
        ctx.log?.(`${self.name} 进入「骑士决斗」，解除自身异常状态`);
      }
      if (foe) {
        const fst = ensureTraitState(foe);
        fst['aiou:duel'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
        if (foe.statuses?.length) {
          clearStatuses(foe, ctx);
          ctx.log?.(`${foe.name} 进入「骑士决斗」，解除自身异常状态`);
        }
        // 进入骑士决斗时，双方下次使用的技能转化为各自的第五技能
        const round = getRound(ctx);
        fst['aiou:duelConvertFifth'] = { k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0 };
        st['aiou:duelConvertFifth'] = { k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0 };
      }
      ctx.log?.(`${self.name} 发起「骑士决斗」！`);
      return true;
    },

    // S2-1 / S2-2 回合开始时高血全+1回4PP，低血标记先+1与无视强化
    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe) return false;
      const st = ensureTraitState(self);
      const round = getRound(ctx);
      if (self.hp > foe.hp) {
        for (const k of STAT_KEYS) addStage(self, k, 1);
        for (const sl of self.moves || []) {
          if (sl.maxPp != null) sl.pp = Math.min(sl.maxPp, sl.pp + 4);
        }
      } else if (self.hp < foe.hp) {
        st['aiou:lowHp'] = { k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0 };
      }
      return true;
    },

    // S2-2 低血当回合全技能先制 +1
    priority(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      if (self?.traitState?.['aiou:lowHp']?.b === getRound(ctx)) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    // S2-2 低血当回合攻击无视对手能力提升
    modifyOutgoing(ctx) {
      if (!isPvpBattle(ctx) || !ctx.move || ![1, 2].includes(Number(ctx.move.Category))) return false;
      const self = getSelf(ctx);
      if (self?.traitState?.['aiou:lowHp']?.b === getRound(ctx)) {
        ctx.ignoreFoeUp = true;
        return true;
      }
      return false;
    },

    // S3 残局最后 1 只耗 170 速度留 1 血（速度 ≤ 170 时失效）
    surviveLethal(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || (self.teamAlive ?? 1) !== 1) return false;
      if ((self.stats?.spd ?? 0) <= 170) return false;
      self.stats.spd = Math.max(0, self.stats.spd - 170);
      ctx.surviveKeep = Math.max(ctx.surviveKeep ?? 0, 1);
      ctx.log?.(`${self.name} 最后存活触发不屈，牺牲 170 速度保留 1 点体力（剩余速度 ${self.stats.spd}）`);
      return true;
    },
  },

  sideEffects: {
    // 1099 (偕行世界的尽头): 消除对手能力提升状态（skillEffect 伤害前），成功则自身免疫下 1 次异常
    1099: {
      shape: 'n',
      label: '消强并获得免异常次数',
      skillEffect(c, a, h) {
        if (clearFoeStatUps(c, c.target).changed) {
          grantImmuneStatusCharges(h, c, c.self, 1099, a[0]);
          return true;
        }
        return false;
      },
    },

    // 1515 (偕行世界的尽头): 对手体力上限 > {0} 攻伤 +{1}%（加算）；< {2} 附自身属性[{3}]的 {4}% 百分比伤害
    1515: {
      shape: 'npnnp',
      label: '对手体力上限分水岭增伤/百分比伤',
      outgoing(c, a) {
        if (c.target.maxHp > a[0]) {
          applyOutgoingAmp(c, a[1], { extra: false });
          return true;
        }
        return false;
      },
      after(c, a, h) {
        if (c.target.maxHp < a[2] && c.target.hp > 0) {
          const val = statByClientCode(c.self, a[3]);
          h.applyPink(c, c.target, Math.floor((val * a[4]) / 100));
          return true;
        }
        return false;
      },
    },

    // 2039 (苍色冰原, Cat 4 留 after): {0} 回合内强化被消/吸则 {1}% 令对手[{2}]，未触发免下 {3} 次攻击
    2039: {
      shape: 'tcDn',
      label: '强化被消反制异常或次免',
      after(c, a, h) {
        h.grantTurn(c.self, 2039, a[0], {
          spec: { op: 'onStatUpClearedStatusOrImmune', chance: a[1], statusId: eng(a[2]), hits: a[3] },
        });
        return true;
      },
    },

    // 2142 (歼世灭尽的隆冬): 无视对手正先制等级（统一由 RuleCenter IGNORE_FOE_PRIORITY 结算）
    2142: {
      shape: '',
      label: '无视对手正先制等级',
      priority() {
        return false;
      },
    },

    // 2176 (霜结骑士, Cat 4 留 after): {0}% 令对手[{1}]（渐冻），未触发则清对手威力最高攻击技能 PP
    2176: {
      shape: 'cD',
      label: '渐冻或清对手最高威力攻技PP',
      after(c, a) {
        const sid = eng(a[1]);
        if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) return true;
        const data = c.data ?? c.state?.data;
        const lookupMove = (m) => data?.movesById?.get?.(m.id)
          ?? data?.moves?.find?.((x) => x.ID === m.id)
          ?? null;
        let best = null;
        let bestPower = -1;
        for (const m of c.target.moves || []) {
          if (!((m.pp ?? 0) > 0)) continue;
          const mv = lookupMove(m);
          const cat = Number(mv?.Category ?? m._cat ?? m.Category ?? m.category ?? 0);
          if (![1, 2].includes(cat)) continue;
          const pwr = Number(mv?.Power ?? m.power ?? m.Power ?? 0);
          if (pwr > bestPower) {
            bestPower = pwr;
            best = m;
          }
        }
        if (best) {
          clearMoveSlotsPp(c.target, [best], c);
          c.log?.(`${c.target.name} 威力最高的攻击技能 PP 归零`);
          return true;
        }
        return false;
      },
    },

    // 2247 (歼世灭尽的隆冬): 自身为己方最后 1 只存活精灵时先制 +1
    2247: {
      shape: '',
      label: '残局独活先制+1',
      priority(c) {
        if ((c.self.teamAlive ?? 1) === 1) {
          c.priorityAdd += 1;
          return true;
        }
        return false;
      },
    },

    // 2503 (歼世灭尽的隆冬): 对手处于骑士决斗类状态时无视对手攻击伤害减少类效果
    2503: {
      shape: '',
      label: '决斗态无视对手攻伤减免',
      outgoing(c) {
        if (hasKnightDuel(c.target) || isDuelDefeatActive(c.target)) {
          c.ignoreReduce = 100;
          return true;
        }
        return false;
      },
    },

    // 2505 (偕行世界的尽头): 令对手[{0}]（冰封），每 {1} 点属性[{2}]每次在场限 {3} 次
    2505: {
      shape: 'Dnnn',
      label: '按速度值在场限次冰封',
      after(c, a) {
        const st = ensureTraitState(c.self);
        const used = st['aiou:2505used']?.n ?? 0;
        const val = statByClientCode(c.self, a[2]);
        const maxUses = Math.floor(val / Math.max(1, a[1])) * Math.max(1, a[3]);
        if (used >= maxUses) return false;
        const sid = eng(a[0]);
        if (sid && putStatus(c, 'foe', sid, null)) {
          st['aiou:2505used'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: used + 1 };
          return true;
        }
        return false;
      },
    },
  },
});

registerSpiritPlugin(aiouliya4911, { replace: true });
