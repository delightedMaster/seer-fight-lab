/**
 * #3986 启灵元神 (effectIcon:1246) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:1246`；神照/神启 `boss有效`，神殇/神印/神谕 `boss无效`）：
 *   - S1 神殇 (`boss无效`): 回合初在场刷新神秘结界，随机放逐对手不在场存活精灵
 *     （存活≥5放逐1~3，<5放逐1~2，上限=存活-2）；禁止被放逐精灵主动切上场，
 *     启灵离场或阵亡立刻清空放逐名单（经 `ON_FIGHTER_LEAVE_FIELD` 覆盖 `engine` 与 `observed-engine`）。
 *   - S2 神印 (`boss无效`): 背包被动（正常阵亡仍保留，排除消逝）；对手主动切宠登场时附 1 层神印
 *     （上限 3 层），于登场首回合 `battlePhaseEnd` 结算启灵最大体力 1/8 / 1/6 / 1/4 真实伤害。
 *     （Gap Fix L346 S2-1/S2-2: 补 `(state.boss ?? 0) === 0` 守卫。）
 *   - S3 神谕 (`boss无效`, Gap Fix L346 S3): 接入 `RULE_CHANNELS.BENCH_PROTECT_TEAM`（仅 `channel === 'hp'`，
 *     不阻塞 PP 削减），自动联动 `syncBenchGuard` 与 `4444 SE#2472` 等全局后台扣血保护。
 *   - S4 神照 (`boss有效`): `battleInit` 全局扫描背包为己方首发附加 30% 启灵最大体力护盾（防重）。
 *   - S5 神启 (`boss有效`): 回合初（及登场）体力 >1/2 免控免弱，<1/2 重置 30% 神启盾（保留神照等盾），
 *     恰好 ===1/2 两分支均不触发。
 * - 专属 SideEffects（6 项）：
 *   - 1500 (涤罪, Gap Fix L346 M3-1): 改用标准多段 `hitCount` 钩子（3~5 段，有护盾时 3~8 段），
 *     不再在 `power` 中塌缩为 `basePow * k` 单段高威力。
 *   - 1529 (涤罪): `skillEffect` 伤害前消强，经 `clearFoeStatUps` 尊重锁强/禁消强并触发消强光环，
 *     成功附加 `a[0]` 点真实伤害。
 *   - 1532 (神游·浩渺星河): 无神印必暴；每 1 层神印随机清 1 项技能 PP 归零。
 *   - 1533 (神游·众生归渺): 有效命中且 `0 <= dealt < a[0]` 时附加 `floor((a[0] - dealt) * 1.2)` 真伤。
 *   - 1534 (神游·众生归渺): 随机 1 个被放逐精灵全技能 PP-1；无放逐目标则改为当前对手全技能 PP-1。
 *   - 1536 (神之宣告): 全属性 +a[0]，对手有神印时翻倍。
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
  hasTraitOp,
  STAT_KEYS,
  addStage,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  clearFoeStatUps,
  clearMoveSlotsPp,
  isBenchProtected,
} from '../effects/ops.mjs';

export const QILING_3986_ID = 3986;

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

function resolveFoeSide(c) {
  if (c.targetSide === 0 || c.targetSide === 1) return c.targetSide;
  if (c.side === 0) return 1;
  if (c.side === 1) return 0;
  const idx = c.state?.fighters?.indexOf(c.target);
  return idx === 0 || idx === 1 ? idx : -1;
}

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

function applyTrueDmg(c, target, amount) {
  const raw = Math.max(0, Math.floor(amount));
  if (!target || target.hp <= 0 || raw <= 0) return 0;
  if (typeof c.applyTrue === 'function' && typeof c.damage === 'function') {
    return applyChanneledDamage(c, target, raw, 'trueDamage');
  }
  if (typeof c.damage === 'function') {
    return c.damage(target, raw, { channel: 'trueDamage', source: c.self });
  }
  const dealt = Math.min(target.hp, raw);
  target.hp = Math.max(0, target.hp - dealt);
  return dealt;
}

function hasActiveShield(fighter) {
  if (!fighter) return false;
  if ((fighter.shield || 0) > 0) return true;
  return (fighter.effects || []).some((e) => !e.delay && e.id === 49 && (e.shield ?? 0) > 0);
}

// ==================== #3986 启灵元神 (effectIcon:1246) Helpers ====================

export function isQilingFighter(f) {
  return Boolean(
    f && (
      hasTraitOp(f, 'qilingTurnStart')
      || hasTraitOp(f, 'qilingBattleStart')
      || hasTraitOp(f, 'qilingOnEntry')
      || (f.monsterId === QILING_3986_ID && (f.soul?.id === 'effectIcon:1246' || f.traits?.length > 0))
    ),
  );
}

function findTeamQiling(state, side) {
  if (!state || (side !== 0 && side !== 1)) return null;
  const list = Array.isArray(state.teams?.[side]) ? state.teams[side] : [state.fighters?.[side]];
  // 正常阵亡仍保留神印/神谕（仅排除已消逝）
  return list.find((m) => m && !m.vanished && isQilingFighter(m)) ?? null;
}

/** 神启（高半血）：免疫异常状态（boss 有效）。 */
export function qilingBlocksStatus(fighter, state) {
  if (!fighter?.traitState) return false;
  const round = state?.round ?? 0;
  return fighter.traitState.qilingShenqiImmuneRound === round;
}

/** 神启（高半血）：免疫能力下降（boss 有效）。 */
export function qilingBlocksStatDown(fighter, state) {
  return qilingBlocksStatus(fighter, state);
}

/** 神照（开战时双方团队扫描，含后台启灵；防重，兼容 1v1 启灵自己首发，boss 有效）。 */
export function qilingApplyInitialShields(state, log) {
  if (!state) return false;
  let any = false;
  for (let side = 0; side < 2; side++) {
    const qiling = findTeamQiling(state, side);
    if (!qiling) continue;
    const ts = ensureTraitState(qiling);
    if (ts.qilingShenzhaoApplied) continue;
    const lead = state.fighters?.[side] ?? state.teams?.[side]?.[state.active?.[side] ?? 0];
    if (!lead || lead.hp <= 0) continue;
    ts.qilingShenzhaoApplied = true;
    const amt = Math.floor(qiling.maxHp * 0.3);
    if (amt > 0) {
      lead.shield = (lead.shield ?? 0) + amt;
      log?.(`${qiling.name} 触发「神照」，为己方首发 ${lead.name} 附加 ${amt} 点护盾`);
      any = true;
    }
  }
  return any;
}

/**
 * 神印（boss 无效）：对手主动切换精灵登场时，若己方队伍中存在启灵元神（正常阵亡仍保留）
 * 且己方当前有精灵在场，叠加 1 层神印（上限 3）。
 */
export function qilingOnFoeVoluntarySwitch(state, foeSide, newActive, log) {
  if (!state || !isPvpBattle(state) || (foeSide !== 0 && foeSide !== 1) || !newActive || newActive.hp <= 0) {
    return false;
  }
  const qilingSide = 1 - foeSide;
  const qiling = findTeamQiling(state, qilingSide);
  if (!qiling) return false;
  const allyActive = state.fighters?.[qilingSide];
  if (!allyActive || allyActive.hp <= 0) return false;

  const ts = ensureTraitState(newActive);
  const next = Math.min(3, (ts.qilingSacredMarks ?? 0) + 1);
  ts.qilingSacredMarks = next;
  ts.qilingMarkPendingRound = state.round ?? 0;
  log?.(`${qiling.name}「神印」生效，${newActive.name} 获得 1 层神印（当前 ${next}/3 层）`);
  return true;
}

/** 神印战斗阶段结束结算（boss 无效）：本回合主动切入并带神印的精灵承受启灵最大体力 1/8 / 1/6 / 1/4 真实伤害。 */
export function qilingTriggerSacredMarkBattleEnd(state, log, damageFn = null) {
  if (!state || !isPvpBattle(state)) return false;
  const round = state.round ?? 0;
  let fired = false;
  for (let side = 0; side < 2; side++) {
    const f = state.fighters?.[side];
    if (!f || f.hp <= 0 || !f.traitState) continue;
    if (f.traitState.qilingMarkPendingRound !== round) continue;
    delete f.traitState.qilingMarkPendingRound;

    const layers = qilingSacredMarkLayers(f);
    if (layers <= 0) continue;
    const qiling = findTeamQiling(state, 1 - side);
    if (!qiling) continue;

    const denom = layers === 1 ? 8 : layers === 2 ? 6 : 4;
    const raw = Math.floor(qiling.maxHp / denom);
    if (raw <= 0) continue;

    let dealt = 0;
    if (typeof damageFn === 'function') {
      dealt = damageFn(f, raw, { channel: 'trueDamage', source: qiling });
    } else {
      dealt = Math.min(f.hp, raw);
      f.hp = Math.max(0, f.hp - dealt);
    }
    log?.(`${f.name} 触发 ${layers} 层「神印」，受到 ${dealt} 点真实伤害`);
    fired = true;
  }
  return fired;
}

/**
 * 神谕（PvP，boss 无效）：己方队伍有启灵元神（正常阵亡仍保留）时，
 * 后台体力低于 1/2 的队友免疫后台削减体力。
 * - 当传入 `benchFighter` 时精确判定该精灵 `hp < maxHp / 2`；
 * - 当由 `BENCH_PROTECT_TEAM`（未传入单体目标，如 `syncBenchGuard` / `SE#2472`）调用时，
 *   检查己方是否存在存活、未消逝且 `hp < maxHp / 2` 的后台队友。
 */
export function qilingIsBenchHpProtected(state, side, benchFighter = null) {
  if (!state || !isPvpBattle(state) || (side !== 0 && side !== 1)) return false;
  if (!findTeamQiling(state, side)) return false;
  if (benchFighter) return benchFighter.hp < benchFighter.maxHp / 2;
  const team = Array.isArray(state.teams?.[side]) ? state.teams[side] : [];
  const act = state.active?.[side] ?? -1;
  return team.some((m, idx) => m && idx !== act && m.hp > 0 && !m.vanished && m.hp < m.maxHp / 2);
}

/** 神殇：检查 side 方 slotIdx 号精灵当前是否处于被放逐状态。 */
export function qilingIsBanished(state, side, slotIdx) {
  const list = state?.qilingBanished?.[side];
  if (!list) return false;
  if (list instanceof Set) return list.has(slotIdx);
  if (Array.isArray(list)) return list.includes(slotIdx);
  return false;
}

/** 启灵元神下场或阵亡时立刻清空对对手的放逐标记。 */
export function qilingClearBanishOnLeave(state, qilingSide) {
  if (!state?.qilingBanished || (qilingSide !== 0 && qilingSide !== 1)) return;
  const foeSide = 1 - qilingSide;
  if (state.qilingBanished[foeSide] instanceof Set) state.qilingBanished[foeSide].clear();
  else state.qilingBanished[foeSide] = [];
}

/** 返回精灵当前持有的神印层数（0..3）。 */
export function qilingSacredMarkLayers(fighter) {
  return Math.max(0, Math.min(3, fighter?.traitState?.qilingSacredMarks ?? 0));
}

/** 返回对手当前被放逐且存活的后台精灵对象数组（供技能 1534 使用）。 */
export function qilingBanishedEnemies(state, foeSide) {
  if (!state || (foeSide !== 0 && foeSide !== 1)) return [];
  const list = state.qilingBanished?.[foeSide];
  const team = state.teams?.[foeSide];
  if (!list || !Array.isArray(team)) return [];
  const items = list instanceof Set ? [...list] : Array.isArray(list) ? list : [];
  const act = state.active?.[foeSide];
  const activeObj = state.fighters?.[foeSide];
  const out = [];
  for (const item of items) {
    if (Number.isInteger(item)) {
      if (item === act) continue;
      const m = team[item];
      if (m && m.hp > 0 && !m.vanished && m !== activeObj) out.push(m);
    } else if (item && typeof item === 'object') {
      if (item.hp > 0 && !item.vanished && item !== activeObj) out.push(item);
    }
  }
  return out;
}

// ==================== 魂印原语 ====================

function qilingBattleStartOp(_node, ctx) {
  const self = ctx.self;
  if (!self || ctx.approx) return false;
  const ts = ensureTraitState(self);
  if (ts.qilingShenzhaoApplied) return false;
  const side = ctx.side >= 0 ? ctx.side : findSide(ctx.state, self);
  const lead = (side === 0 || side === 1) ? (ctx.state?.fighters?.[side] ?? self) : self;
  if (!lead || lead.hp <= 0) return false;

  ts.qilingShenzhaoApplied = true;
  const amt = Math.floor(self.maxHp * 0.3);
  if (amt > 0) {
    if (typeof ctx.addShield === 'function') ctx.addShield(lead, amt);
    else lead.shield = (lead.shield ?? 0) + amt;
    ctx.log?.(`${self.name} 触发「神照」，为己方首发 ${lead.name} 附加 ${amt} 点护盾`);
  }
  return true;
}

function qilingOnEntryOp(_node, ctx) {
  const self = ctx.self;
  if (!self || self.hp <= 0 || ctx.approx) return false;
  if (self.hp > self.maxHp / 2) {
    ensureTraitState(self).qilingShenqiImmuneRound = ctx.state?.round ?? 0;
    ctx.log?.(`${self.name} 登场触发「神启」（体力高于 1/2），当回合免疫异常状态与能力下降`);
    return true;
  }
  return false;
}

function qilingTurnStartOp(_node, ctx) {
  const self = ctx.self;
  const state = ctx.state;
  if (!self || self.hp <= 0 || ctx.approx) return false;
  const round = state?.round ?? 0;
  const side = ctx.side >= 0 ? ctx.side : findSide(state, self);
  const foeSide = side === 0 ? 1 : side === 1 ? 0 : -1;

  // 1. 神殇（PvP）：放逐对手后台存活精灵
  if (isPvpBattle(state) && foeSide >= 0 && Array.isArray(state?.teams?.[foeSide])) {
    if (!state.qilingBanished) state.qilingBanished = [[], []];
    state.qilingBanished[foeSide] = [];

    const team = state.teams[foeSide];
    const foeAct = state.active?.[foeSide] ?? team.indexOf(state.fighters?.[foeSide]);
    let aliveCount = 0;
    const benchAliveIndices = [];
    for (let idx = 0; idx < team.length; idx++) {
      const m = team[idx];
      if (m && m.hp > 0 && !m.vanished) {
        aliveCount += 1;
        if (idx !== foeAct) benchAliveIndices.push(idx);
      }
    }
    const cap = Math.max(0, aliveCount - 2);
    if (cap > 0 && benchAliveIndices.length > 0) {
      const rng = ctx.random ?? Math.random;
      const want = aliveCount >= 5 ? (1 + Math.floor(rng() * 3)) : (1 + Math.floor(rng() * 2));
      const k = Math.min(cap, want, benchAliveIndices.length);
      const picked = sampleWithoutReplacement(benchAliveIndices, k, rng);
      state.qilingBanished[foeSide] = picked;
      const names = picked.map((idx) => team[idx]?.name ?? `#${idx}`).join('、');
      ctx.log?.(`${self.name} 触发「神殇」，放逐对手后台精灵：${names}`);
    }
  }

  // 2. 神启（boss 有效）：高于 1/2 免控免弱；低于 1/2 重置 30% 神启盾（不自叠，保留神照盾）；等于 1/2 均不触发
  const ts = ensureTraitState(self);
  if (self.hp > self.maxHp / 2) {
    ts.qilingShenqiImmuneRound = round;
    ctx.log?.(`${self.name} 触发「神启」（体力高于 1/2），当回合免疫异常状态与能力下降`);
  } else if (self.hp < self.maxHp / 2) {
    if (ts.qilingShenqiImmuneRound === round) delete ts.qilingShenqiImmuneRound;
    const sq = Math.floor(self.maxHp * 0.3);
    if (sq > 0) {
      const cur = self.shield ?? 0;
      const prevSq = Math.min(cur, ts.qilingShenqiShield ?? 0);
      const other = Math.max(0, cur - prevSq);
      const targetShield = other + sq;
      const delta = targetShield - cur;
      if (delta > 0) {
        if (typeof ctx.addShield === 'function') ctx.addShield(self, delta);
        else self.shield = targetShield;
      }
      ts.qilingShenqiShield = Math.min(sq, Math.max(0, (self.shield ?? 0) - other));
      ctx.log?.(`${self.name} 触发「神启」（体力低于 1/2），自身获得 ${sq} 点神启护盾（当前护盾 ${self.shield ?? 0}）`);
    }
  } else if (ts.qilingShenqiImmuneRound === round) {
    delete ts.qilingShenqiImmuneRound;
  }

  return true;
}

// ==================== 单文件插件注册 ====================

export const qilingYuanshen3986 = defineSpirit({
  id: QILING_3986_ID,
  slug: 'qiling-yuanshen',
  name: '启灵元神',
  soulId: 'effectIcon:1246',
  coreMoveIds: [33894, 33893, 33889, 27021, 27020],
  compilerPriority: 200,
  soulTextIncludes: ['神殇：', '神印：', '神启：'],
  families: ['meta-qiling-3986'],

  observe(f, ctx, out) {
    const ts = f.traitState;
    const r = ctx?.state?.round ?? -1;
    out.s0 = Math.min(1, (ts?.qilingSacredMarks ?? 0) / 3);
    out.s1 = Math.min(1, (ts?.qilingShenqiShield ?? 0) / Math.max(1, f.maxHp ?? 1000));
    out.s2 = ts?.qilingShenqiImmuneRound === r ? 1 : 0;
  },
  assumptions: [
    '启灵元神（1246）：神殇回合初创造神秘结界；神印背包中敌主动切宠登场附1层神印；神谕背包中己方不在场精灵体力<1/2时不会下降；神照背包中己方首发首次登场获自身最大体力30%护盾（boss有效）；神启回合初体力>1/2当回合免控免弱，<1/2获最大体力30%护盾（boss有效）',
  ],

  // 注意：qilingShenzhaoApplied（单场一次）与 qilingSacredMarks（跨切保留）绝不能放进 stay！
  state: {
    stay: ['qilingShenqiImmuneRound', 'qilingShenqiShield'],
  },

  primitives: {
    qilingBattleStart: qilingBattleStartOp,
    qilingOnEntry: qilingOnEntryOp,
    qilingTurnStart: qilingTurnStartOp,
  },

  soulRules: [
    { hook: 'onBattleStart', op: 'qilingBattleStart' },
    { hook: 'onEntry', op: 'qilingOnEntry' },
    { hook: 'turnStart', op: 'qilingTurnStart' },
  ],

  rules: {
    // S5: 神启（boss 有效）免疫异常状态
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 150,
      fn: ({ fighter, battle }) => qilingBlocksStatus(fighter, battle),
    },

    // S5: 神启（boss 有效）免疫能力下降
    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 120,
      fn: ({ fighter, battle }) => qilingBlocksStatDown(fighter, battle),
    },

    // S3 (Gap Fix L346): 神谕全局后台 HP 保护（仅拦截 channel === 'hp'，不挡 PP 削减）
    [RULE_CHANNELS.BENCH_PROTECT_TEAM]: {
      priority: 40,
      fn: ({ state, side, channel, benchFighter }) => (
        channel === 'hp' && qilingIsBenchHpProtected(state, side, benchFighter)
      ),
    },

    // S1: 神殇放逐禁用指定槽位主动切换
    [RULE_CHANNELS.BLOCKS_BENCH_SLOT_SWITCH]: {
      priority: 40,
      fn: ({ state, side, slot }) => qilingIsBanished(state, side, slot),
    },

    // S1: 启灵元神离场/阵亡清空对对手放逐标记（覆盖 engine.mjs 与 observed-engine.mjs）
    [RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD]: {
      priority: 40,
      fn: ({ state, side, fighter }) => {
        if (isQilingFighter(fighter)) {
          qilingClearBanishOnLeave(state, side);
          return true;
        }
        return false;
      },
    },

    // S2-1: 对手主动切换登场附加神印（boss 无效）
    [RULE_CHANNELS.ON_VOLUNTARY_SWITCH_IN]: {
      priority: 40,
      fn: ({ state, side, incoming, log }) => qilingOnFoeVoluntarySwitch(state, side, incoming, log),
    },

    // S4 (battleInit) + S2-2 (battlePhaseEnd)
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 40,
      fn: ({ phase, state, log, damage }) => {
        if (phase === 'battleInit') {
          return qilingApplyInitialShields(state, log);
        }
        if (phase === 'battlePhaseEnd') {
          return qilingTriggerSacredMarkBattleEnd(
            state,
            log,
            (tgt, amt, meta) => damage(tgt, amt, {
              channel: 'trueDamage',
              ...(meta?.source ? { source: meta.source } : {}),
            }),
          );
        }
        return false;
      },
    },
  },

  // 仅注册 6 项 3986 专属 SideEffects（1500, 1529, 1532, 1533, 1534, 1536）
  sideEffects: {
    // 1500 (涤罪 [3, 5, 8], Gap Fix L346 M3-1): 1回合做{0}-{1}次攻击，自身处于护盾状态下连击上限为{2}
    1500: {
      shape: 'nnn',
      label: '多段连击',
      hooks: ['hitCount'],
      hitCount(args, rand, _effectivePrio, self) {
        const shielded = hasActiveShield(self);
        const lo = Math.max(1, args[0] ?? 3);
        const hi = Math.max(lo, shielded ? (args[2] ?? 8) : (args[1] ?? 5));
        const r = typeof rand === 'function' ? rand() : Math.random();
        return lo + Math.floor(r * (hi - lo + 1));
      },
      apply() {
        return false;
      },
    },

    // 1529 (涤罪 [200]): 技能效果时点消除对手能力提升状态，消除成功则附加{0}点真实伤害
    1529: {
      shape: 'n',
      label: '消强附加真伤',
      hooks: ['skillEffect'],
      apply(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const res = clearFoeStatUps(c, c.target);
        if (!res.changed) return false;
        c.log?.(`${c.self.name} 消除了 ${c.target.name} 的能力提升状态`);
        if (c.target.hp > 0 && a[0] > 0) {
          const dealt = applyTrueDmg(c, c.target, a[0]);
          c.log?.(`${c.self.name} 消强成功，对 ${c.target.name} 附加 ${dealt} 点真实伤害`);
        }
        return true;
      },
    },

    // 1532 (神游·浩渺星河 []): 对手无神印则必定致命；对手每有1层神印则随机1项技能PP归零
    1532: {
      shape: '',
      label: '神印必暴或清PP',
      hooks: ['outgoing', 'beforeAttack', 'crit', 'afterAttack'],
      apply(c) {
        const layers = qilingSacredMarkLayers(c.target);
        if (c.hook === 'outgoing' || c.hook === 'beforeAttack' || c.hook === 'crit') {
          if (layers === 0) {
            c.sureCrit = true;
            c.mustCrit = true;
            return true;
          }
          return false;
        }
        if (layers <= 0 || !c.target || c.target.hp <= 0) return false;
        const avail = (c.target.moves || []).filter((sl) => sl && sl.pp > 0);
        if (!avail.length) return false;
        const picked = sampleWithoutReplacement(avail, Math.min(layers, avail.length), c.random ?? Math.random);
        clearMoveSlotsPp(c.target, picked, c);
        c.log?.(`${c.self.name} 因对手存在 ${layers} 层神印，令 ${c.target.name} ${picked.length} 项技能 PP 归零`);
        return true;
      },
    },

    // 1533 (神游·众生归渺 [350]): 有效命中且 0 <= 红伤 < {0} 时，附加 floor(({0} - dealt) * 1.2) 点真实伤害
    1533: {
      shape: 'n',
      label: '低红伤补真伤',
      after(c, a) {
        if (c.hit === false || !c.target || c.target.hp <= 0) return false;
        const dealt = c.dealt ?? 0;
        if (!(dealt >= 0 && dealt < a[0])) return false;
        const raw = Math.floor((a[0] - dealt) * 1.2);
        if (raw <= 0) return false;
        const dmg = applyTrueDmg(c, c.target, raw);
        c.log?.(`${c.self.name} 攻击伤害低于 ${a[0]}（实际 ${dealt}），对 ${c.target.name} 附加 ${dmg} 点真实伤害`);
        return dmg > 0;
      },
    },

    // 1534 (神游·众生归渺 []): 随机1个被放逐精灵全技能PP-1，无被放逐精灵则令当前对手全技能PP-1
    1534: {
      shape: '',
      label: '放逐目标全技能减PP',
      after(c) {
        const foeSide = resolveFoeSide(c);
        const banished = qilingBanishedEnemies(c.state, foeSide);
        if (banished.length > 0) {
          if (isBenchProtected(c.state, foeSide, { channel: 'pp' })) {
            c.log?.('场下保护生效，阻止了对手被放逐精灵 PP 减少');
            return false;
          }
          const rng = c.random ?? Math.random;
          const victim = banished[Math.floor(rng() * banished.length)];
          for (const sl of victim.moves || []) {
            if (sl && sl.pp > 0) sl.pp = Math.max(0, sl.pp - 1);
          }
          c.log?.(`${c.self.name} 令被放逐的 ${victim.name} 所有技能 PP 减少 1 点`);
          return true;
        }
        if (c.target && c.target.hp > 0) {
          for (const sl of c.target.moves || []) {
            if (sl && sl.pp > 0) sl.pp = Math.max(0, sl.pp - 1);
          }
          c.log?.(`${c.self.name} 对手无被放逐精灵，令 ${c.target.name} 所有技能 PP 减少 1 点`);
          return true;
        }
        return false;
      },
    },

    // 1536 (神之宣告 [1]): 全属性+{0}，对手存在神印时强化效果翻倍
    1536: {
      shape: 'd',
      label: '神印翻倍全属性强化',
      after(c, a, h) {
        const delta = a[0] * (qilingSacredMarkLayers(c.target) > 0 ? 2 : 1);
        if (h?.buffAll) return h.buffAll(c, delta, c.self);
        if (!c.self || !Number.isInteger(delta) || delta === 0) return false;
        let changed = false;
        for (const k of STAT_KEYS) {
          const before = c.self.stages?.[k] ?? 0;
          changed = addStage(c.self, k, delta) !== before || changed;
        }
        c.log?.(`${c.self.name} 全属性变化 ${delta > 0 ? '+' : ''}${delta}`);
        return changed;
      },
    },
  },
});

registerSpiritPlugin(qilingYuanshen3986, { replace: true });
