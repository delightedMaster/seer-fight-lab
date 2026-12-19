/**
 * #4599 灵巢之主·索杰德尔 (effectIcon:1805) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:1805` / `effectId:2193`，`boss无效`）：
 *   - S1 战始双印记：开战获 2 层「命起」与 2 层「魂落」，二者之和恒为 4，增减联动且下场保留。
 *   - S2 出战继免（Gap Audit L344 修复）：监听 `ON_FIGHTER_LEAVE_FIELD` 覆盖所有离场原因
 *     （主动切换 / 弹回 / 阵亡被迫替补），出战 2 回合内免疫己方上只离场携带的异常（≥4 种改全免控）。
 *   - S3 防守侧命起阈值：`ON_DEFENDER_POWER_THRESHOLD`，对手使用威力 ≤ 40×命起 攻技时，
 *     命起 -1（魂落 +1）并令其睡眠；未触发则可穿盔免疫本次攻击。
 *   - S4 进攻侧魂落阈值：`afterAttack`，自身使用威力 ≤ 40×魂落 攻技后，
 *     魂落 -1（命起 +1）并令其睡眠；未触发则附敌 1/3 最大体力百分比伤害。
 *   - S5 未击败三联动：`unbeatenEnd`，命起≥魂落回 1/4 体、魂落≥命起全技回 1PP、
 *     相等（2:2）额外获己方全队可传承 1 次异常免疫。
 *   - S6 击败传染：`ON_KO_TEAM_EFFECT`（`phase === 'postDeath'`）快照对手残留异常与负能力等级，
 *     并于 `ON_FIGHTER_ENTER` 无视免控/抗性/弹控/免弱转移给对手下只出战精灵。
 * - 专属 SideEffects（6 项；共享 `1686` 留存原批次，通用 `2079` 留存 `conditional-crit-priority`）：
 *   - 2106 (命诞如虚, Gap Audit L344 M5-1 修复): 命起+1；命起>魂落时按实际回复量 `gained` 造成等量百分比伤害
 *   - 1779 (命诞如虚, Gap Audit L344 M5-3 修复): 对手下 N 次切宠吸取 1/denom 最大体力（经 `ON_FIGHTER_ENTER` 走真实伤害与回血管线）
 *   - 2107 (魂殒若梦): 魂落+1；魂落>命起消逝敌全部阵亡精灵，无目标则造成轮回系(224)属性直接伤害
 *   - 1952 (无念归空净): 无视对手强化；对手强化时按概率令其沉默
 *   - 2006 (无念归空净): 技能失效/未命中获 1 次可穿吸盔（成功抵挡令对手全属性+1）
 *   - 2108 (往生虚冥叹): 互换命起魂落；未击败则经 `ON_BEFORE_ATTACK_STRIKE` 赋下次攻击破坚硬变威力 +a[0]*mq、先制 +a[1]*hl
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
  STAT_KEYS,
  addStage,
  createEmptyStages,
  hasStatUp,
} from '../kernel/index.mjs';
import { applyChanneledDamage } from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { STATUS_DEFS, applyStatus, ensureStatuses, engineStatusFromClient } from '../statuses.mjs';

export const SUOJIE_4599_ID = 4599;

const SLEEP_ID = 8;
const eng = (idx) => engineStatusFromClient(idx);

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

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
  if (c.side === 0) return 1;
  if (c.side === 1) return 0;
  const idx = c.state?.fighters?.indexOf(c.target);
  return idx === 0 || idx === 1 ? idx : -1;
}

function tryInflictSleep(target, source, ctx) {
  if (!target || target.hp <= 0) return false;
  if (ctx?.blocksStatus?.(target, SLEEP_ID)) {
    ctx?.log?.(`${target.name} 免疫异常，睡眠未生效`);
    return false;
  }
  const logFn = ctx?.log ?? (() => {});
  const randFn = ctx?.random ?? Math.random;
  const applied = Boolean(applyStatus(target, SLEEP_ID, null, logFn, source, false, randFn));
  return applied && (target.statuses || []).some((s) => s.id === SLEEP_ID);
}

// ==================== 灵巢之主·索杰德尔 (4599 / effectIcon:1805) Helpers ====================

export function hasSuojieSoul(f, state = null) {
  return Boolean(
    f
    && f.monsterId === SUOJIE_4599_ID
    && f.soul?.id === 'effectIcon:1805'
    && f.traits?.length > 0
    && (state?.boss ?? 0) === 0,
  );
}

export function getSuojieMingHun(f) {
  if (!f) return { mq: 2, hl: 2 };
  const ts = ensureTraitState(f);
  if (!ts['suojie:mh']) {
    ts['suojie:mh'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, mq: 2, hl: 2 };
  }
  const rec = ts['suojie:mh'];
  const mq = clamp(rec.mq ?? 2, 0, 4);
  const hl = 4 - mq;
  rec.mq = mq;
  rec.hl = hl;
  return { mq, hl };
}

export function shiftSuojieMingHun(f, deltaMq, log) {
  if (!f) return { mq: 2, hl: 2 };
  const { mq: prevMq, hl: prevHl } = getSuojieMingHun(f);
  const mq = clamp(prevMq + deltaMq, 0, 4);
  const hl = 4 - mq;
  const rec = f.traitState['suojie:mh'];
  rec.mq = mq;
  rec.hl = hl;
  log?.(`${f.name} 命起/魂落变化（命起 ${prevMq}→${mq}，魂落 ${prevHl}→${hl}）`);
  return { mq, hl };
}

export function swapSuojieMingHun(f, log) {
  if (!f) return { mq: 2, hl: 2 };
  const { mq: prevMq, hl: prevHl } = getSuojieMingHun(f);
  const mq = prevHl;
  const hl = prevMq;
  const rec = f.traitState['suojie:mh'];
  rec.mq = mq;
  rec.hl = hl;
  log?.(`${f.name} 命起与魂落互换（命起 ${mq}，魂落 ${hl}）`);
  return { mq, hl };
}

export function recordLeftStatusesForSide(state, side, fighter) {
  if (!state || (side !== 0 && side !== 1) || !fighter) return [];
  const ids = [...new Set((fighter.statuses || []).map((s) => s.id))];
  const ss = ensureSideStateObj(state, side);
  ss.lastLeftStatuses = ids;
  return ids;
}

export function suojieBlocksStatus(fighter, statusId) {
  const imm = fighter?.traitState?.['suojie:entryImm'];
  if (!imm || imm.a !== 1 || !(imm.l > 0)) return false;
  if (imm.all === true) return true;
  return Array.isArray(imm.ids) && imm.ids.includes(statusId);
}

export function tickSuojieEntryImm(fighter) {
  const imm = fighter?.traitState?.['suojie:entryImm'];
  if (!imm || imm.a !== 1) return false;
  imm.l = (imm.l ?? 0) - 1;
  if (imm.l <= 0) delete fighter.traitState['suojie:entryImm'];
  return true;
}

export function suojieCheckIncomingPowerThreshold(state, target, attacker, move, ctx) {
  if (!hasSuojieSoul(target, state)) return { blocked: false, slept: false };
  if (![1, 2].includes(Number(move?.Category))) return { blocked: false, slept: false };
  const { mq } = getSuojieMingHun(target);
  if (mq <= 0 || (move?.Power ?? 0) > 40 * mq) return { blocked: false, slept: false };

  shiftSuojieMingHun(target, -1, ctx?.log);
  const slept = tryInflictSleep(attacker, target, ctx);
  if (slept) {
    return { blocked: false, slept: true };
  }
  ctx?.log?.(`${target.name} 魂印睡眠未触发，免疫本次攻击`);
  return { blocked: true, slept: false, pierceable: true };
}

export function suojieOnKoTransfer(state, killer, victim, foeSide, log) {
  if (!state || !hasSuojieSoul(killer, state) || !victim || (foeSide !== 0 && foeSide !== 1)) return false;
  const statuses = (victim.statuses || []).map((s) => ({ id: s.id, turns: s.turns ?? null }));
  const negStages = {};
  for (const k of STAT_KEYS) {
    const v = victim.stages?.[k] ?? 0;
    if (v < 0) negStages[k] = v;
  }
  if (!statuses.length && !Object.keys(negStages).length) return false;
  const ss = ensureSideStateObj(state, foeSide);
  ss.pendingSuojieTransfer = { statuses, negStages };
  log?.(`${killer.name} 击败 ${victim.name}，将其异常状态与能力下降传递至对方下只出战精灵`);
  return true;
}

export function applySuojieEntryHandoffs(state, side, ctx) {
  const ss = state?.sideState?.[side];
  const f = state?.fighters?.[side];
  if (!ss || !f) return false;
  let fired = false;

  // 1. 击败传递的异常状态与负能力等级（绕过免控、抗性、弹控与免弱）
  const pending = ss.pendingSuojieTransfer;
  if (pending) {
    delete ss.pendingSuojieTransfer;
    if (f.hp > 0) {
      if (Array.isArray(pending.statuses) && pending.statuses.length > 0) {
        ensureStatuses(f);
        for (const st of pending.statuses) {
          f.statuses = f.statuses.filter((s) => s.id !== st.id);
          f.statuses.push({ id: st.id, turns: st.turns ?? null });
        }
      }
      if (pending.negStages && Object.keys(pending.negStages).length > 0) {
        if (!f.stages) f.stages = createEmptyStages();
        for (const [k, v] of Object.entries(pending.negStages)) {
          if (v < 0) addStage(f, k, v);
        }
      }
      ctx?.log?.(`${f.name} 登场承接了灵巢之主传递的异常状态与能力下降`);
      fired = true;
    }
  }

  // 2. 1779 切宠吸体陷阱（通过真实伤害与治疗管线结算）
  const trap = ss.switchDrainCharges;
  if (trap && trap.left > 0) {
    const opp = state.fighters?.[1 - side];
    if (opp && opp.hp > 0 && f.hp > 0) {
      trap.left -= 1;
      if (trap.left <= 0) delete ss.switchDrainCharges;
      const denom = Math.max(1, trap.denom ?? 3);
      const rawAmt = Math.floor(f.maxHp / denom);
      if (rawAmt > 0) {
        let removed = 0;
        if (ctx?.damage && ctx?.applyPink) {
          const drainCtx = { ...ctx, self: opp, target: f, foe: f, side: 1 - side };
          removed = applyChanneledDamage(drainCtx, f, rawAmt, 'percent');
        } else if (ctx?.damage) {
          removed = ctx.damage(f, rawAmt, { channel: 'percent', source: opp });
        } else {
          const dec = Math.min(Math.max(0, f.hp - 1), rawAmt);
          f.hp -= dec;
          removed = dec;
        }
        let gained = 0;
        if (removed > 0 && opp.hp > 0) {
          if (ctx?.heal) {
            gained = ctx.heal(opp, removed);
          } else {
            const before = opp.hp;
            opp.hp = Math.min(opp.maxHp, opp.hp + removed);
            gained = opp.hp - before;
          }
        }
        ctx?.log?.(`${opp.name} 触发切宠吸体陷阱，吸取 ${f.name} ${removed} 点体力（恢复 ${gained} 点）`);
        fired = true;
      }
    }
  }

  return fired;
}

export function getSuojie2108Buff(f) {
  const rec = f?.traitState?.['suojie:2108'];
  if (!rec || rec.a !== 1) return null;
  return { powerAdd: rec.powerAdd ?? 0, prioAdd: rec.prioAdd ?? 0 };
}

export function setSuojie2108Buff(f, powerAdd, prioAdd) {
  if (!f) return null;
  const ts = ensureTraitState(f);
  ts['suojie:2108'] = {
    k: 'times', a: 1, p: 0, l: 1, b: 0, e: 0,
    powerAdd: Math.max(0, powerAdd ?? 0),
    prioAdd: Math.max(0, prioAdd ?? 0),
  };
  return { powerAdd: ts['suojie:2108'].powerAdd, prioAdd: ts['suojie:2108'].prioAdd };
}

export function consumeSuojie2108Buff(f) {
  const buff = getSuojie2108Buff(f);
  if (!buff) return null;
  delete f.traitState['suojie:2108'];
  return buff;
}

// ==================== 单文件插件注册 ====================

export const suojiedeer4599 = defineSpirit({
  id: SUOJIE_4599_ID,
  slug: 'suojiedeer',
  name: '灵巢之主·索杰德尔',
  soulId: 'effectIcon:1805',
  coreMoveIds: [37083, 28583, 28584, 37087, 37088],
  soulTextIncludes: ['命起', '魂落'],
  families: ['meta-suojie-4599'],
  assumptions: [
    '灵巢之主·索杰德尔（1805）：开战获2层命起与2层魂落；出战2回合免疫己方上只下场异常（≥4种改为全免控）；敌用威力≤40×命起攻技消1层命起令其睡眠，未触发则免疫此次攻击；己用威力≤40×魂落攻技消1层魂落令其睡眠，未触发则附敌1/3最大体力粉伤；未击败时命起≥魂落回1/4体、魂落≥命起全技回1PP、相等则己方获1次免控；击败时将敌异常与弱化转移给下只对手',
  ],

  // 注意：suojie:mh（命起/魂落）为全场保留印记，绝不能放进 stay！
  state: {
    stay: ['suojie:2108', 'suojie:entryImm'],
  },

  rules: {
    // S2: 登场异常继免（原 b9a:suojie）
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 70,
      fn: ({ fighter, id, battle }) => (battle?.boss ?? 0) === 0 && suojieBlocksStatus(fighter, id),
    },

    // S2 (Gap Audit L344): 记录任意原因离场的异常快照（voluntarySwitch / expel / ko）
    [RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD]: {
      priority: 30,
      fn: ({ state, side, fighter }) => {
        if (!state || (side !== 0 && side !== 1) || !fighter) return false;
        recordLeftStatusesForSide(state, side, fighter);
        return true;
      },
    },

    // S6 + SE#1779 (Gap Audit L344 M5-3): 登场承接击败传递与切宠吸体陷阱（走真实伤害/治疗管线）
    [RULE_CHANNELS.ON_FIGHTER_ENTER]: {
      priority: 30,
      fn: ({ state, side, log, random, damage, heal }) => {
        if (!state || (side !== 0 && side !== 1)) return false;
        return applySuojieEntryHandoffs(state, side, {
          state,
          log,
          random,
          damage,
          heal,
          applyPink: (_t, amt) => Math.max(0, Math.floor(amt)),
        });
      },
    },

    // S6: 击败对手时快照对手异常与弱化（postDeath）
    [RULE_CHANNELS.ON_KO_TEAM_EFFECT]: {
      priority: 30,
      fn: ({ phase, state, fighter, koSide, log }) => {
        if (phase !== 'postDeath' || (koSide !== 0 && koSide !== 1)) return false;
        const killer = state?.fighters?.[1 - koSide];
        return suojieOnKoTransfer(state, killer, fighter, koSide, log);
      },
    },

    // S3: 防守侧命起威力阈值（仅命中时返回对象，其余返回 null 以便 queryRuleFirst 跳过）
    [RULE_CHANNELS.ON_DEFENDER_POWER_THRESHOLD]: {
      priority: 30,
      fn: ({ state, target, attacker, move, ctx }) => {
        if (!hasSuojieSoul(target, state)) return null;
        if (![1, 2].includes(Number(move?.Category))) return null;
        const { mq } = getSuojieMingHun(target);
        if (mq <= 0 || (move?.Power ?? 0) > 40 * mq) return null;
        return suojieCheckIncomingPowerThreshold(state, target, attacker, move, ctx);
      },
    },

    // SE#2108: 下次攻击变威力 +40*命起 且无视坚硬特性减伤
    [RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE]: {
      priority: 30,
      fn: ({ self, move, strike, observed }) => {
        if (observed || strike?.observed || !strike || ![1, 2].includes(Number(move?.Category))) return false;
        const buff = consumeSuojie2108Buff(self);
        if (!buff) return false;
        if (buff.powerAdd > 0) {
          strike.power += buff.powerAdd;
          strike._ignoreJianying = true;
          return true;
        }
        return false;
      },
    },

    // S2: 回合结束递减登场继免
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 30,
      fn: ({ phase, state, fs, endOrder }) => {
        if (phase !== 'postRound') return false;
        const list = endOrder || fs || state?.fighters || [];
        let fired = false;
        for (const f of list) {
          if (f && f.hp > 0 && tickSuojieEntryImm(f)) fired = true;
        }
        return fired;
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      const self = getSelf(ctx);
      if (!self || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const ts = ensureTraitState(self);
      ts['suojie:mh'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, mq: 2, hl: 2 };
      ctx.log?.(`${self.name} 魂印发动：初始化命起 2、魂落 2`);
      return true;
    },

    onEntry(ctx) {
      const self = getSelf(ctx);
      if (!self || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      getSuojieMingHun(self);
      const side = ctx.side >= 0 ? ctx.side : findSide(ctx.state, self);
      const list = side >= 0 ? (ctx.state?.sideState?.[side]?.lastLeftStatuses ?? []) : [];
      if (!list.length) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      if (list.length >= 4) {
        ts['suojie:entryImm'] = { k: 'custom', a: 1, p: 0, l: 2, b: round, e: 0, all: true, ids: [...list] };
        ctx.log?.(`${self.name} 登场感应己方离场携带 ${list.length} 种异常，2 回合内免疫全部异常状态`);
      } else {
        ts['suojie:entryImm'] = { k: 'custom', a: 1, p: 0, l: 2, b: round, e: 0, all: false, ids: [...list] };
        const names = list.map((id) => STATUS_DEFS[id]?.name ?? `异常${id}`).join('、');
        ctx.log?.(`${self.name} 登场感应己方离场异常，2 回合内免疫 ${names}`);
      }
      return true;
    },

    priority(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || !ctx.move || Number(ctx.move.Category) === 4) return false;
      const buff = getSuojie2108Buff(self);
      if (buff && buff.prioAdd > 0) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + buff.prioAdd;
        return true;
      }
      return false;
    },

    afterAttack(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      if (![1, 2].includes(Number(ctx.move?.Category))) return false;
      const { hl } = getSuojieMingHun(self);
      if (hl <= 0 || (ctx.move?.Power ?? 0) > 40 * hl) return false;

      shiftSuojieMingHun(self, +1, ctx.log);
      if (!foe || foe.hp <= 0) return true;
      const slept = tryInflictSleep(foe, self, ctx);
      if (!slept && foe.hp > 0) {
        const amt = Math.floor(foe.maxHp / 3);
        if (amt > 0) {
          const dealt = applyChanneledDamage(ctx, foe, amt, 'percent');
          ctx.log?.(`${self.name} 魂印睡眠未触发，附加 ${dealt} 点百分比伤害`);
        }
      }
      return true;
    },

    unbeatenEnd(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe || foe.hp <= 0 || isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const { mq, hl } = getSuojieMingHun(self);
      if (mq >= hl) {
        const gained = ctx.heal(self, Math.floor(self.maxHp / 4));
        ctx.log?.(`${self.name} 未击败对手且命起(${mq}) >= 魂落(${hl})，恢复 ${gained} 点体力`);
      }
      if (hl >= mq) {
        for (const sl of self.moves || []) {
          const cap = sl.maxPp ?? sl.pp;
          if (cap > 0 && sl.pp < cap) sl.pp = Math.min(cap, sl.pp + 1);
        }
        ctx.log?.(`${self.name} 未击败对手且魂落(${hl}) >= 命起(${mq})，恢复所有技能 1 点 PP`);
      }
      if (mq === hl) {
        const side = ctx.side >= 0 ? ctx.side : findSide(ctx.state, self);
        if (side === 0 || side === 1) {
          const ss = ensureSideStateObj(ctx.state, side);
          ss.teamImmuneStatusCharges = Math.max(1, ss.teamImmuneStatusCharges ?? 0);
          ctx.log?.(`${self.name} 命起(${mq})等于魂落(${hl})，己方全队获得 1 次异常状态免疫`);
        }
      }
      return true;
    },
  },

  // 仅注册 6 项 4599 专属 SideEffect（共享 1686 留存 meta-batch9a.mjs，通用 2079 留存 conditional-crit-priority.mjs）
  sideEffects: {
    // 2106 (命诞如虚, Gap Audit L344 M5-1): 命起+1、魂落-1；若命起>魂落，吃月亮（按实际回复量 gained 造成等量百分比伤害）
    2106: {
      shape: 'f',
      label: '命起增层条件吃月亮',
      after(c, a, h) {
        const { mq, hl } = shiftSuojieMingHun(c.self, +1, c.log);
        if (mq > hl) {
          const amt = Math.floor(c.self.maxHp / a[0]);
          const gained = h.skillHeal(c, c.self, amt);
          let dealt = 0;
          if (gained > 0 && c.target && c.target.hp > 0) {
            dealt = applyChanneledDamage(c, c.target, gained, 'percent');
          }
          c.log?.(`${c.self.name} 命起(${mq}) > 魂落(${hl})，恢复 ${gained} 点体力并造成 ${dealt} 点百分比伤害`);
        }
        return true;
      },
    },

    // 1779 (命诞如虚): 对手下{0}次切换精灵时，吸取其1/{1}最大体力
    1779: {
      shape: 'nf',
      label: '切宠吸体陷阱',
      after(c, a) {
        const foeSide = resolveFoeSide(c);
        if (!c.state || (foeSide !== 0 && foeSide !== 1)) return false;
        const foeSs = ensureSideStateObj(c.state, foeSide);
        foeSs.switchDrainCharges = { left: a[0], denom: a[1] };
        c.log?.(`${c.self.name} 布置切宠吸体陷阱（剩余 ${a[0]} 次，吸取 1/${a[1]} 最大体力）`);
        return true;
      },
    },

    // 2107 (魂殒若梦): 魂落+1、命起-1；若魂落>命起，消逝对手全部已阵亡精灵，无目标可消逝则造成{0}点轮回系(224)属性直接伤害
    2107: {
      shape: 'n',
      label: '魂落增层消逝或轮回属伤',
      after(c, a) {
        const { mq, hl } = shiftSuojieMingHun(c.self, -1, c.log);
        if (hl > mq) {
          const foeSide = resolveFoeSide(c);
          let vanishedCnt = 0;
          const team = (foeSide >= 0 && Array.isArray(c.state?.teams?.[foeSide]))
            ? c.state.teams[foeSide]
            : (c.target ? [c.target] : []);
          for (const m of team) {
            if (m && m.hp <= 0 && !m.vanished) {
              m.vanished = true;
              vanishedCnt++;
            }
          }
          const foeSs = foeSide >= 0 ? c.state?.sideState?.[foeSide] : null;
          if (foeSs) {
            if (foeSs.jinzuAlive === false && !foeSs.jinzuVanished) {
              foeSs.jinzuVanished = true;
              for (const m of c.state.teams?.[foeSide] ?? [c.target]) {
                if (m.traitState?.['qiao:jinzu']) m.traitState['qiao:jinzu'].v = 1;
              }
              vanishedCnt++;
            }
            if (foeSs.xuanyuanAlive === false && !foeSs.xuanyuanVanished) {
              foeSs.xuanyuanVanished = true;
              for (const m of c.state.teams?.[foeSide] ?? [c.target]) {
                if (m.traitState?.['qiao:xuanyuan']) m.traitState['qiao:xuanyuan'].v = 1;
              }
              vanishedCnt++;
            }
          }
          if (vanishedCnt > 0) {
            c.log?.(`${c.self.name} 魂落(${hl}) > 命起(${mq})，令对方 ${vanishedCnt} 只已阵亡精灵消逝`);
          } else if (c.target && c.target.hp > 0) {
            const eff = typeof c.effectiveness === 'function' ? c.effectiveness(224, c.target.type) : 1;
            const dmg = Math.floor(a[0] * eff);
            if (dmg > 0) {
              const dealt = c.damage(c.target, dmg, { channel: 'attribute', source: c.self, moveType: 224 });
              c.log?.(`${c.self.name} 对方无阵亡精灵可消逝，造成 ${dealt} 点轮回系属性直接伤害（克制倍率 ${eff}）`);
            }
          }
        }
        return true;
      },
    },

    // 1952 (无念归空净): 无视对手能力提升；若对手处于能力提升状态则{0}%令对手{1}（沉默）
    1952: {
      shape: 'cD',
      label: '无视强化并概率沉默',
      hooks: ['outgoing', 'afterAttack'],
      apply(c, a) {
        if (c.hook === 'outgoing') {
          c.ignoreFoeUp = true;
          return true;
        }
        if (!c.target || c.target.hp <= 0 || !hasStatUp(c.target)) return false;
        const sid = eng(a[1]);
        if (!sid || !rollStatusChance(c, a[0])) return false;
        return putStatus(c, 'foe', sid, null);
      },
    },

    // 2006 (无念归空净): 未命中或技能失效时，获得1次可穿盔攻击免疫（成功抵挡时令对手全属性+1）
    2006: {
      shape: '',
      label: '未命中或失效吸盔',
      hooks: ['voided', 'miss'],
      apply(c) {
        if (!c.self || c.self.hp <= 0) return false;
        if (!Array.isArray(c.self.effects)) c.self.effects = [];
        c.self.effects = c.self.effects.filter((e) => e.id !== 2006);
        c.self.effects.push({
          id: 2006, kind: 'turn', turns: null, hits: 1, shield: null, bind: 'self', countBased: true,
          spec: { op: 'attackImmune', onSuccessFoeAllUp: 1 },
        });
        c.log?.(`${c.self.name} 技能失效/未命中，免疫下 1 次攻击（抵挡成功时对手全属性 +1）`);
        return true;
      },
    },

    // 2108 (往生虚冥叹): 互换命起与魂落；未击败对手则按互换后的命起/魂落赋予下次攻击威力+{0}*mq、先制+{1}*hl
    2108: {
      shape: 'nn',
      label: '互换命魂赋下次破坚硬变威力与先制',
      after(c, a) {
        const { mq, hl } = swapSuojieMingHun(c.self, c.log);
        if (c.target && c.target.hp > 0) {
          const powerAdd = a[0] * mq;
          const prioAdd = a[1] * hl;
          setSuojie2108Buff(c.self, powerAdd, prioAdd);
          c.log?.(`${c.self.name} 未击败对手，下次攻击威力 +${powerAdd}、先制 +${prioAdd}`);
        }
        return true;
      },
    },
  },
});

registerSpiritPlugin(suojiedeer4599, { replace: true });
