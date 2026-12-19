/**
 * #4421 赤胆游龙·赵云 (effectIcon:1638) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:1638`，`boss无效`）：
 *   1. S1 每次登场首回合：免疫异常状态（含主动毒特性 `BLOCKS_ACTIVE_TOXIC_STATUS`），
 *      并令对手攻击技能附加效果失效（`DISABLES_FOE_ATTACK_HIT_EFFECTS`，龙罪封：不改命中、不挡伤）。
 *   2. S2 回合开始时：若自身处于能力提升、能力下降或异常状态（任一），当回合所有技能先制 +2。
 *   3. S3 技能命中时（`RULE_CHANNELS.ON_SKILL_HIT`，晚于初伤、早于 `skillEffect`/`afterAttack`，
 *      修复 Gap Audit L254 Part 1）：
 *      - 降对手 3 项（上回合自身有能力下降触发真伤后改为 6 项）能力 -1 并转移至自身
 *        （面对任何免弱均拿不到强化，直接进入补偿分支）；
 *      - 未触发吸能力：记录当前自身能力下降项，待战阶结束叠加双倍正向强化（先手击杀跳过战阶末）；
 *      - 独立结算 3 条可叠加分支：
 *        · 处于能力提升：获 1 枚龙胆（上限 7，达 7 即刻激活龙胆世无双）；
 *        · 处于能力下降：每项附 30 点真实伤害，且下回合降敌改为 6 项；
 *        · 处于异常状态：吸取对手 1/4 最大体力（`percent`）。
 *      因执行早于 `skillEffect`，开《百战无伤》`SE#911` 可先偷强再翻倍全 +2，
 *      《长缨破阵》`SE#1858` 与第五《赤胆缀银枪》`SE#1859` 可见同次偷到的强化与第 7 枚龙胆。
 *   4. S4 龙胆（`effectDes:177`，上限 7，下场保留）& 龙胆世无双（`effectDes:176`，7 枚维持）：
 *      - 每次获得龙胆的回合结束时赋予后续完整 2 回合魂免（`zy:ldImm` 带 `r: round` 标记，
 *        同回合 `postRound` 不扣减，修复 Gap Audit L254 Part 2；先手击杀跳过 `battlePhaseEnd` 时
 *        由 `ON_ROUND_LIFECYCLE` `phase: 'postRound'` 兜底转出 `zy:ldImm`）；
 *      - 场下每回合结束龙胆 -1，阵亡（非复活）经 `ON_KO_TEAM_EFFECT` `postDeath` 清零；
 *      - 龙胆 ≥ 7 激活龙胆世无双：常驻免控 + 技能免消耗 PP（`FREE_PP_SLOT` 选招与消耗双阶段）。
 * - 专属核心技能 SideEffects（仅 7 项；共享 `1867` 留存 `meta-batch9a.mjs`，通用 `1123/494/470` 等留存原处）：
 *   - 1450 (孤胆映青釭): 吸取对手{0}点体力，对手任意1项技能PP<{1}则翻倍
 *   - 1857 (孤胆映青釭): 技能威力提升{0}%，对手任意1项技能PP<{1}则翻倍
 *   - 1858 (长缨破阵): 自身每处于一种强化/弱化/异常附{0}固伤，每层龙胆视为至少处于一种
 *   - 784  (沥胆候甘来): 本回合击败对手则将对手能力强化转移至自身
 *   - 934  (沥胆候甘来): 击败对手则对手下只出场精灵{0}回合内先制-{1}
 *   - 1859 (赤胆缀银枪): 消对手回合类效果，成功附{0}真伤，龙胆达7无视前提条件
 *   - 1736 (赤胆缀银枪): 后出手令对手当回合使用的技能PP额外-{0}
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
  getRound,
  pickObservedStageKeys,
  STAT_KEYS,
  addStage,
  hasStatUp,
  hasStatDown,
  stealStatUps,
} from '../kernel/index.mjs';
import { applyChanneledDamage } from '../effects/ops.mjs';

export const ZHAOYUN_4421_ID = 4421;

export const ZHAOYUN_1638_ASSUMPTION =
  '赤胆游龙·赵云（1638）：每次登场首回合免控并令对手攻击技能附加效果失效；回合初处于强化/弱化/异常则当回合全技先制+2；技能命中（早于skillEffect）降敌3项能力-1并获等量强化，未触发则战阶末获当前弱化2倍强化，随后依强化得1枚龙胆、依弱化每项附30真伤且下回合降敌改为6项、依异常吸敌1/4最大体力；获得龙胆当回合末赋后续完整2回合免控（含先手击杀），下场每回合-1层，阵亡清零，达7层龙胆世无双免控且免耗PP';

const hasAbnormal = (f) => (f?.statuses?.length ?? 0) > 0;
const isMovedLast = (c) => (c.turnIndex != null ? c.turnIndex > 0 : c.movedFirst === false);

function resolveFoeSide(c) {
  if (c.side === 0) return 1;
  if (c.side === 1) return 0;
  return c.state?.fighters?.indexOf(c.target) ?? -1;
}

// ==================== #4421 赤胆游龙·赵云 (effectIcon:1638) Helpers ====================

export function hasZhaoyunSoul(f, state = null) {
  return Boolean(
    f
    && f.monsterId === ZHAOYUN_4421_ID
    && f.soul?.id === 'effectIcon:1638'
    && f.traits?.length > 0
    && (state?.boss ?? 0) === 0,
  );
}

export function zhaoyunLongdan(f) {
  return Math.max(0, Math.min(7, f?.traitState?.['zy:ld']?.n ?? 0));
}

export function zhaoyunHasWushuang(f, state = null) {
  return hasZhaoyunSoul(f, state) && zhaoyunLongdan(f) >= 7;
}

export function zhaoyunBlocksStatus(fighter, state) {
  if (!hasZhaoyunSoul(fighter, state)) return false;
  if ((fighter.turnsOnField ?? 0) <= 1) return true;
  if (zhaoyunLongdan(fighter) >= 7) return true;
  if ((fighter.traitState?.['zy:ldImm']?.l ?? 0) > 0) return true;
  return false;
}

export function zhaoyunDisableFoeAtkHitEffects(target, state) {
  return hasZhaoyunSoul(target, state) && (target.turnsOnField ?? 0) <= 1;
}

export function zhaoyunOnHitSkill(self, foe, state, ctx) {
  if (!hasZhaoyunSoul(self, state) || self.hp <= 0 || !foe || foe.hp <= 0) return false;
  const round = state?.round ?? 0;
  const ts = ensureTraitState(self);
  const dmgCtx = ctx?.self === self ? ctx : { ...ctx, self };

  // 1. 决定降低项数（上回合自身有能力下降触发真伤后，本回合扩展为 6 项）
  const count = ts['zy:steal6Round'] === round ? 6 : 3;

  // 2. 尝试降低对手能力并转移至自身（对手免弱则 0 项降低，直接失败）
  let stolen = 0;
  if (!ctx?.blocksStatDown?.(foe)) {
    const picked = pickObservedStageKeys(ctx, foe, STAT_KEYS, count, -1, {
      pairedTarget: self,
      pairedDelta: 1,
    });
    for (const k of picked) {
      if ((foe.stages?.[k] ?? 0) > -6) {
        addStage(foe, k, -1);
        addStage(self, k, 1);
        stolen += 1;
      }
    }
    if (stolen > 0) {
      ctx?.log?.(`${self.name} 魂印吸取 ${foe.name} ${stolen} 项能力等级并转移至自身`);
    }
  }

  // 3. 未触发吸能力：记录当前自身能力下降项，待战阶结束叠加双倍正向强化
  if (stolen === 0) {
    const drops = {};
    for (const k of STAT_KEYS) {
      const v = self.stages?.[k] ?? 0;
      if (v < 0) drops[k] = -v;
    }
    ts['zy:pending2x'] = { round, drops };
    if (Object.keys(drops).length > 0) {
      ctx?.log?.(`${self.name} 吸取能力未触发，战阶结束将叠加自身能力下降项双倍正向强化`);
    }
  }

  // 4. 独立结算 3 条可叠加分支（无论吸能力成功与否均执行）
  if (hasStatUp(self)) {
    const next = Math.min(7, zhaoyunLongdan(self) + 1);
    ts['zy:ld'] = { k: 'counter', a: 1, p: 0, l: 0, b: round, e: 0, n: next };
    ts['zy:gainedRound'] = round;
    ctx?.log?.(`${self.name} 处于能力提升状态，获得 1 层龙胆（当前 ${next}/7${next >= 7 ? '·龙胆世无双' : ''}）`);
  }

  if (hasStatDown(self)) {
    const downCount = STAT_KEYS.filter((k) => (self.stages?.[k] ?? 0) < 0).length;
    if (downCount > 0) {
      ts['zy:steal6Round'] = round + 1;
      if (foe.hp > 0) {
        const td = applyChanneledDamage(dmgCtx, foe, 30 * downCount, 'trueDamage');
        ctx?.log?.(`${self.name} 处于 ${downCount} 项能力下降状态，对 ${foe.name} 造成 ${td} 点真实伤害，下回合吸取 6 项能力`);
      }
    }
  }

  if (hasAbnormal(self) && foe.hp > 0) {
    const amt = Math.floor(foe.maxHp / 4);
    if (amt > 0) {
      const dealt = applyChanneledDamage(dmgCtx, foe, amt, 'percent');
      const gained = ctx?.heal ? ctx.heal(self, amt) : 0;
      ctx?.log?.(`${self.name} 处于异常状态，吸取 ${foe.name} 1/4 最大体力（造成 ${dealt} 点百分比伤害，恢复 ${gained} 点体力）`);
    }
  }

  return true;
}

export function zhaoyunTickTurnEnd(state, log) {
  if (!state || (state.boss ?? 0) !== 0) return false;
  const round = state.round ?? 0;
  let fired = false;

  for (const f of state.fighters || []) {
    if (!f || f.monsterId !== ZHAOYUN_4421_ID) continue;
    const ts = f.traitState;
    if (!ts) continue;

    // Gap Audit L254 S4: 先手击杀会跳过 battlePhaseEnd，必须在 postRound 兜底转出 zy:ldImm，
    // 且标记 r: round 避免在获得当回合末立刻被扣减，确保后续完整 2 回合免控。
    if (f.hp > 0 && ts['zy:gainedRound'] === round) {
      delete ts['zy:gainedRound'];
      ts['zy:ldImm'] = { k: 'custom', a: 1, l: 2, r: round };
      log?.(`${f.name} 本回合获得龙胆，回合结束获得后续 2 回合高优先级魂免`);
      fired = true;
      continue;
    }

    const imm = ts['zy:ldImm'];
    if (imm) {
      if (imm.r === round) continue;
      imm.l -= 1;
      fired = true;
      if (imm.l <= 0) delete ts['zy:ldImm'];
    }
  }

  if (Array.isArray(state.teams)) {
    for (let s = 0; s < 2; s++) {
      for (const m of state.teams[s] || []) {
        if (m && m !== state.fighters?.[s] && m.hp > 0 && m.monsterId === ZHAOYUN_4421_ID && zhaoyunLongdan(m) > 0) {
          const next = zhaoyunLongdan(m) - 1;
          m.traitState['zy:ld'].n = next;
          log?.(`场下 ${m.name} 回合结束失去 1 层龙胆（剩余 ${next}/7）`);
          fired = true;
        }
      }
    }
  }

  return fired;
}

export function zhaoyunOnDefeated(victim, log) {
  if (!victim || victim.hp > 0 || victim.monsterId !== ZHAOYUN_4421_ID) return false;
  const ts = ensureTraitState(victim);
  if (ts['zy:ld']) ts['zy:ld'].n = 0;
  delete ts['zy:ldImm'];
  delete ts['zy:pending2x'];
  delete ts['zy:gainedRound'];
  delete ts['zy:steal6Round'];
  log?.(`${victim.name} 阵亡，龙胆层数清零`);
  return true;
}

// ==================== 单文件插件注册 ====================

export const zhaoyun4421 = defineSpirit({
  id: ZHAOYUN_4421_ID,
  slug: 'zhaoyun',
  name: '赤胆游龙·赵云',
  soulId: 'effectIcon:1638',
  coreMoveIds: [36127, 36130, 28088, 36131, 36132],
  compilerPriority: 200,
  soulMatch: (text) => typeof text === 'string'
    && text.includes('龙胆')
    && (text.includes('攻击技能的附加效果失效') || text.includes('攻击技能的命中效果失效')),
  families: ['meta-zhaoyun-4421'],
  assumptions: [ZHAOYUN_1638_ASSUMPTION],

  // 注意：zy:ld 等印记需跨切换保留，不放入 state.stay
  state: {},

  rules: {
    // S1/S4: 登场首回合、龙胆世无双及 zy:ldImm 窗口内免疫异常状态
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 80,
      fn: ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && zhaoyunBlocksStatus(fighter, battle),
    },

    // S1/S4: 抵挡主动毒特性（颤栗/静电）
    [RULE_CHANNELS.BLOCKS_ACTIVE_TOXIC_STATUS]: {
      priority: 80,
      fn: ({ target, state }) => zhaoyunBlocksStatus(target, state),
    },

    // S1: 登场首回合「龙罪封」——令对手攻击技能命中/附加效果失效（不改命中、不挡伤）
    [RULE_CHANNELS.DISABLES_FOE_ATTACK_HIT_EFFECTS]: {
      priority: 80,
      fn: ({ defender, state }) => zhaoyunDisableFoeAtkHitEffects(defender, state),
    },

    // S4: 龙胆世无双期间选招与自然消耗双阶段免 PP
    // priority: 5（对齐原 engine.mjs:2979 顺位，防止 3311/4950/3711 在 consume 阶段返回 false 短路 queryRuleFirst）
    [RULE_CHANNELS.FREE_PP_SLOT]: {
      priority: 5,
      fn: ({ fighter, state, phase }) => {
        if (!zhaoyunHasWushuang(fighter, state)) return phase === 'consume' ? undefined : false;
        if (phase === 'consume') return `${fighter.name} 处于「龙胆世无双」，使用技能不消耗 PP`;
        return true;
      },
    },

    // S3 (Gap Audit L254 Part 1): 技能命中时（早于 skillEffect/afterAttack）偷强 + 三分支状态结算
    [RULE_CHANNELS.ON_SKILL_HIT]: {
      priority: 80,
      fn: ({ state, self, target, ctx, log }) => {
        if (!hasZhaoyunSoul(self, state) || self.hp <= 0 || !target || target.hp <= 0) return false;
        const hitCtx = ctx?.self === self ? ctx : { ...ctx, state, self, target, foe: target, log: ctx?.log ?? log };
        return zhaoyunOnHitSkill(self, target, state, hitCtx);
      },
    },

    // S4: 阵亡后清零龙胆（非复活）
    [RULE_CHANNELS.ON_KO_TEAM_EFFECT]: {
      priority: 80,
      fn: ({ phase, fighter, log }) => {
        if (phase !== 'postDeath') return false;
        return zhaoyunOnDefeated(fighter, log);
      },
    },

    // S4 (Gap Audit L254 Part 2): 回合结束后转出/递减 zy:ldImm（同回合不扣减）及场下龙胆衰减
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 80,
      fn: ({ phase, state, log }) => {
        if (phase !== 'postRound') return false;
        return zhaoyunTickTurnEnd(state, log);
      },
    },
  },

  timings: {
    onEntry(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      ensureTraitState(self)['zy:entryRound'] = getRound(ctx);
      ctx.log?.(`${self.name} 登场，首回合免疫异常且令对手攻击技能命中效果失效`);
      return true;
    },

    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      if (hasStatUp(self) || hasStatDown(self) || hasAbnormal(self)) {
        ensureTraitState(self)['zy:prio2Round'] = getRound(ctx);
        ctx.log?.(`${self.name} 回合开始处于能力变化或异常状态，本回合先制 +2`);
        return true;
      }
      return false;
    },

    priority(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      if (self.traitState?.['zy:prio2Round'] === (ctx.state?.round ?? -1)) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 2;
        return true;
      }
      return false;
    },

    battlePhaseEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      let fired = false;

      if (ts['zy:pending2x']?.round === round) {
        const drops = ts['zy:pending2x'].drops || {};
        delete ts['zy:pending2x'];
        let boosted = false;
        for (const [k, val] of Object.entries(drops)) {
          if (val > 0) {
            addStage(self, k, 2 * val);
            boosted = true;
          }
        }
        if (boosted) {
          ctx.log?.(`${self.name} 战阶结束叠加自身能力下降项双倍正向强化`);
          fired = true;
        }
      }

      if (ts['zy:gainedRound'] === round) {
        delete ts['zy:gainedRound'];
        ts['zy:ldImm'] = { k: 'custom', a: 1, l: 2, r: round };
        ctx.log?.(`${self.name} 本回合获得龙胆，战阶结束获得后续 2 回合高优先级魂免`);
        fired = true;
      }

      return fired;
    },
  },

  // 仅注册 7 项 4421 专属 SideEffect（共享 SE 1867 留存 meta-batch9a.mjs，通用 1123/494/470 留存原处）
  sideEffects: {
    // 1450 (孤胆映青釭): 吸取对手{0}点体力，若对手任意1项技能PP值小于{1}点则吸取效果翻倍
    1450: {
      shape: 'nn',
      label: '低PP条件翻倍吸血',
      after(c, a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        const lowPp = (c.target.moves || []).some((sl) => sl && (sl.pp ?? 0) < a[1]);
        const amt = a[0] * (lowPp ? 2 : 1);
        const { removed, gained } = h.skillDrain(c, c.target, amt, 'fixed');
        h.logDrain(c, removed, gained);
        return removed > 0 || gained > 0;
      },
    },

    // 1857 (孤胆映青釭): 技能威力提升{0}%，对手任意1项技能PP值小于{1}点则提升效果翻倍
    1857: {
      shape: 'pn',
      label: '低PP条件威力提升',
      power(c, a) {
        const lowPp = (c.target?.moves || []).some((sl) => sl && (sl.pp ?? 0) < a[1]);
        const pct = a[0] * (lowPp ? 2 : 1);
        const base = c.power ?? c.move?.Power ?? 0;
        c.power = Math.floor((base * (100 + pct)) / 100);
        c.isVariablePower = true;
        return true;
      },
    },

    // 1858 (长缨破阵): 自身每处于一种能力提升、能力下降、异常状态则附加{0}点固定伤害，自身每有1层龙胆视为自身至少处于一种
    1858: {
      shape: 'n',
      label: '状态与龙胆项数固伤',
      after(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const upCnt = STAT_KEYS.filter((k) => (c.self.stages?.[k] ?? 0) > 0).length;
        const downCnt = STAT_KEYS.filter((k) => (c.self.stages?.[k] ?? 0) < 0).length;
        const statusCnt = (c.self.statuses || []).length;
        const cnt = Math.max(upCnt + downCnt + statusCnt, zhaoyunLongdan(c.self));
        if (cnt <= 0) return false;
        const n = applyChanneledDamage(c, c.target, cnt * a[0], 'fixed');
        c.log?.(`${c.target.name} 受到 ${n} 点固定伤害`);
        return n > 0;
      },
    },

    // 784 (沥胆候甘来): 若本回合击败对手则将对手的能力强化效果转移到自己身上
    784: {
      shape: '',
      label: '击败转移对手强化',
      after(c) {
        if (!(c.targetHpBefore > 0 && c.target?.hp <= 0) || c.koEffectsBlocked) return false;
        const { moved } = stealStatUps(c, c.target, c.self, { respectLock: false });
        if (moved) c.log?.(`${c.self.name} 击败对手，将 ${c.target.name} 的能力提升转移至自身`);
        return moved;
      },
    },

    // 934 (沥胆候甘来): 击败对手则对手下只出场精灵{0}回合内先制-{1}
    934: {
      shape: 'tn',
      label: '击败对手下只先制降低',
      after(c, a) {
        if (!(c.targetHpBefore > 0 && c.target?.hp <= 0) || c.koEffectsBlocked || !c.state) return false;
        const foeSide = resolveFoeSide(c);
        if (foeSide !== 0 && foeSide !== 1) return false;
        const ss = ensureSideStateObj(c.state, foeSide);
        ss.pendingEntryPrioPenalty = { turns: a[0], delta: -a[1] };
        c.log?.(`${c.self.name} 击败对手，对方下只出场精灵 ${a[0]} 回合内先制 -${a[1]}`);
        return true;
      },
    },

    // 1859 (赤胆缀银枪): 消除对手回合类效果，消除成功则附加{0}点真实伤害，若自身龙胆层数达到7则真实伤害无视前提条件
    1859: {
      shape: 'n',
      label: '断回合真伤或龙胆无条件真伤',
      skillEffect(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const res = c.clearRound(c.target);
        if ((res?.cleared ?? 0) > 0 || zhaoyunLongdan(c.self) >= 7) {
          const n = applyChanneledDamage(c, c.target, a[0], 'trueDamage');
          c.log?.(`${c.target.name} 受到 ${n} 点真实伤害`);
          return true;
        }
        return false;
      },
    },

    // 1736 (赤胆缀银枪): 后出手时令对手当回合使用的技能的PP值额外-{0}
    1736: {
      shape: 'n',
      label: '后出手额外扣对手当回合技能PP',
      after(c, a) {
        if (!isMovedLast(c) || !c.target || c.target.hp <= 0) return false;
        const foeSide = resolveFoeSide(c);
        let slot = null;
        const slotIdx = (foeSide === 0 || foeSide === 1) ? c.state?._lastMoveSlotBySide?.[foeSide] : null;
        if (Number.isInteger(slotIdx) && c.target.moves?.[slotIdx]) {
          slot = c.target.moves[slotIdx];
        } else if (c.target._lastUsedMoveId != null) {
          slot = (c.target.moves || []).find((sl) => sl.id === c.target._lastUsedMoveId) ?? null;
        }
        if (!slot || !(slot.pp > 0)) return false;
        const before = slot.pp;
        slot.pp = Math.max(0, slot.pp - a[0]);
        c.log?.(`${c.self.name} 后出手，令 ${c.target.name} 当回合使用技能 PP 额外减少 ${before - slot.pp} 点`);
        return slot.pp !== before;
      },
    },
  },
});

registerSpiritPlugin(zhaoyun4421, { replace: true });
