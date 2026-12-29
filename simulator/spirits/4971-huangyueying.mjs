/**
 * #4971 黄月英 (effectIcon:2172) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:2172`）：
 *   1. 自身登场时：
 *      - 若己方上回合造成的攻击伤害被免疫 → 2 回合内对手攻击技能无效；
 *      - 若未被免疫 → 独立消除对手能力提升（走 clearFoeStatUps 尊重锁强与连带光环）、护盾（breakShield）、护罩、异常状态（clearStatuses）；
 *        每成功消除 1 项获得 1 点洞天机，且令对手 1 回合内属性技能无效。
 *   2. 当回合先制与能力状态联动：
 *      - 自身当回合先制等级为负或处于能力下降状态 → 受到的攻击伤害减少 50%；
 *      - 对手当回合先制等级为正或处于能力提升状态 → 战斗阶段结束时自身恢复最大体力的 1/3。
 *   3. 后台/全队存活光环（存活于出战阵容，非消逝）：
 *      - 对手登场时：对手携带的攻击技能每有 1 种系别，己方获得 1 点「天机」（全队共享，上限 7）；
 *      - 战阶开始前对手附加异常时：记录全部异常 ID 至「循天机」（plain `number[]`，JSON/structuredClone 安全）；
 *        黄月英在场期间双方在场精灵免疫已记录的所有异常，黄月英离场（切走/驱逐/阵亡）时清除循天机记录。
 *   4. 专属印记机制（`effectDes:601~604`）：
 *      - 天机（全队共享）：对手使用非同系攻技消耗 1 点令其当回合无法造成攻伤；非本系攻技消耗 1 点触发害怕；
 *      - 洞天机（绑自身，切走清空）：对手当前 PP 最低的攻击技能无视天机条件，使用后自身 -1 点洞天机；
 *      - 变天机（绑自身回合计数，切走清空）：自身当前 PP 最高的攻击技能响应天机并无视条件，回合末递减 1 回合。
 * - 专属核心技能 SideEffects（9 项；多精灵共享 `2482 / 1284 / 1083 / 613` 已归入 `effects/meta-shared.mjs`）：
 *   - 926  (贤音和寡):   反转自身能力下降，成功则下 {0} 回合先制 +{1}（boss 有效）
 *   - 1438 (泄机):       对手处于能力下降状态时，{0} 回合内令对手属性技能无效
 *   - 2624 (泄机):       获得 1 点洞天机，并将全部洞天机转化为等回合变天机
 *   - 2625 (泄机):       反转对手能力提升→成功断回合；失败消强（clearFoeStatUps）；消除成功对手下 {0} 次攻击技无效
 *   - 2626 (墨录涕零心): 对手封属（或变天机最高 PP 攻技）时，使用时将对手系别变为暗影系（typeId=13）
 *   - 2627 (洞观玄机变): 对手每有 1 级强化，附加对手最大体力 {0}% 百分比伤害（上限 {1}%）
 *   - 2628 (洞观玄机变): 对手每有 1 级强化，下 1 次受到的攻击伤害减少 {0}%（上限 {1}%）
 *   - 2629 (洞观玄机变): 击败对手时，自身获得 {0} 点洞天机（§10 unbeatenEnd 结算）
 *   - 2630 (墨录涕零心): 造伤 {0}% 额外回血；若对手血量 < 最大体力 {1}%，附加实际恢复量 {2}% 百分比伤害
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
  getFoe,
  getRound,
  healSafe,
  effectiveMaxHpOf,
  setFighterType,
  STAT_KEYS,
  hasStatUp,
  hasStatDown,
} from '../kernel/index.mjs';
import {
  clearFoeStatUps,
  breakShield,
  typeComponents,
  isBenchActive,
  fastGetMoveById,
} from '../effects/ops.mjs';
import { isOffFieldTargetBlocked } from '../effects/spec-op-handlers.mjs';
import { reverseFoeUp, reverseSelfDown } from '../effects/conditional-stage.mjs';
import { STATUS_DEFS, applyStatus, clearStatuses } from '../statuses.mjs';

export const HUANGYUEYING_ID = 4971;
const SHADOW_TYPE_ID = 13;
const FEAR_STATUS_ID = 7;

function resolveMoveDef(slot, data) {
  if (!slot) return null;
  if (slot.Category != null && slot.Type != null) return slot;
  const id = slot.id ?? slot.ID;
  if (id == null || !data?.moves) return slot;
  return fastGetMoveById(data, id) ?? slot;
}

function sumPositiveStages(fighter) {
  let sum = 0;
  for (const k of STAT_KEYS) {
    const v = fighter?.stages?.[k] ?? 0;
    if (v > 0) sum += v;
  }
  return sum;
}

export function isHuangyueyingAlive(state, side) {
  if (!state || (state.boss ?? 0) !== 0 || side < 0 || side > 1) return false;
  const roster = Array.isArray(state.teams?.[side])
    ? state.teams[side]
    : (state.fighters?.[side] ? [state.fighters[side]] : []);
  return roster.some((m) => isBenchActive(m) && m.monsterId === HUANGYUEYING_ID && m.traits?.length > 0);
}

export function isHuangyueyingActive(fighter, state) {
  return Boolean(fighter && fighter.hp > 0 && fighter.monsterId === HUANGYUEYING_ID && (state?.boss ?? 0) === 0);
}

export function getDongtianji(fighter) {
  return Math.max(0, fighter?.traitState?.['yueying:dongtianji']?.n ?? 0);
}

export function addDongtianji(fighter, amount, log) {
  if (!fighter || !(amount > 0)) return 0;
  const ts = ensureTraitState(fighter);
  const rec = ts['yueying:dongtianji'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  rec.n += amount;
  ts['yueying:dongtianji'] = rec;
  log?.(`${fighter.name} 获得 ${amount} 点洞天机（当前 ${rec.n}）`);
  return rec.n;
}

export function getBiantianjiTurns(fighter) {
  return Math.max(0, fighter?.traitState?.['yueying:biantianji']?.n ?? 0);
}

export function convertDongtianjiToBiantianji(fighter, log) {
  const n = getDongtianji(fighter);
  if (n <= 0) return false;
  const ts = ensureTraitState(fighter);
  ts['yueying:dongtianji'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  ts['yueying:biantianji'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n };
  log?.(`${fighter.name} 将 ${n} 点洞天机转化为 ${n} 回合「变天机」`);
  return true;
}

export function getTeamTianji(state, side) {
  if (side < 0 || !state?.sideState?.[side]) return 0;
  return Math.max(0, Math.min(7, state.sideState[side].tianji ?? 0));
}

export function addTeamTianji(state, side, amount, log, ownerName = '己方') {
  if (side < 0 || side > 1 || !state || !(amount > 0)) return 0;
  const ss = ensureSideStateObj(state, side);
  if (!ss) return 0;
  const before = ss.tianji ?? 0;
  const next = Math.min(7, before + amount);
  ss.tianji = next;
  if (next > before) log?.(`${ownerName} 获得 ${next - before} 点天机（当前 ${next}/7）`);
  return next;
}

export function spendTeamTianji(state, side, n = 1) {
  if (side < 0 || !state?.sideState?.[side]) return false;
  const cur = state.sideState[side].tianji ?? 0;
  if (cur < n) return false;
  state.sideState[side].tianji = cur - n;
  return true;
}

/**
 * Collect all status IDs recorded by 「循天机」 for `side` as a plain JSON-serializable `number[]`.
 * Reads `xuntianjiStatusIds` (primary), legacy scalar `xuntianjiStatusId`, and `fighter.traitState['yueying:xuntianji']`.
 */
export function getXuntianjiStatusIds(state, side, fighter = null) {
  const out = [];
  const ss = side >= 0 ? state?.sideState?.[side] : null;
  if (Array.isArray(ss?.xuntianjiStatusIds)) {
    for (const id of ss.xuntianjiStatusIds) {
      if (id != null && !out.includes(id)) out.push(id);
    }
  }
  if (ss?.xuntianjiStatusId != null && !out.includes(ss.xuntianjiStatusId)) {
    out.push(ss.xuntianjiStatusId);
  }
  const tsRec = fighter?.traitState?.['yueying:xuntianji'];
  if (Array.isArray(tsRec?.ids)) {
    for (const id of tsRec.ids) {
      if (id != null && !out.includes(id)) out.push(id);
    }
  } else if (tsRec?.a != null && (tsRec.n ?? 0) > 0 && !out.includes(tsRec.a)) {
    out.push(tsRec.a);
  }
  return out;
}

function syncXuntianjiToActiveFighter(fighter, ids) {
  if (!fighter || fighter.hp <= 0 || fighter.monsterId !== HUANGYUEYING_ID || !ids.length) return false;
  const ts = ensureTraitState(fighter);
  ts['yueying:xuntianji'] = {
    k: 'counter',
    a: ids[ids.length - 1],
    p: 0,
    l: 0,
    b: 0,
    e: 0,
    n: ids.length,
    ids: [...ids],
  };
  return true;
}

export function yueyingRecordFoeStatus(state, foeSide, statusId, log) {
  if (!state || (state.boss ?? 0) !== 0 || foeSide < 0 || foeSide > 1 || statusId == null) return false;
  if (state.inBattlePhase) return false; // 「直到战斗阶段开始」：仅战斗阶段开始前记录
  const mySide = 1 - foeSide;
  if (!isHuangyueyingAlive(state, mySide)) return false;
  const yueyingOnField = state.fighters?.[mySide]?.monsterId === HUANGYUEYING_ID;
  if (!yueyingOnField && isOffFieldTargetBlocked(state)) return false;

  const ss = ensureSideStateObj(state, mySide);
  if (!ss) return false;
  const ids = getXuntianjiStatusIds(state, mySide, state.fighters?.[mySide]);
  const added = !ids.includes(statusId);
  if (added) ids.push(statusId);
  ss.xuntianjiStatusIds = ids;
  ss.xuntianjiStatusId = statusId;

  const active = state.fighters?.[mySide];
  if (active && active.hp > 0 && active.monsterId === HUANGYUEYING_ID) {
    syncXuntianjiToActiveFighter(active, ids);
  }
  if (added) {
    const name = STATUS_DEFS[statusId]?.name || statusId;
    log?.(`黄月英「循天机」记录异常状态：${name}`);
  }
  return true;
}

export function huangyueyingBlocksStatus(victim, statusId, state) {
  if (!victim || statusId == null || (state?.boss ?? 0) !== 0) return false;
  for (let s = 0; s < 2; s++) {
    const f = state?.fighters?.[s];
    if (!f || f.hp <= 0 || f.monsterId !== HUANGYUEYING_ID) continue;
    const ids = getXuntianjiStatusIds(state, s, f);
    if (ids.includes(statusId)) return true;
  }
  return false;
}

export function yueyingGrantTianjiOnFoeEntry(state, foeSide, data, log, { isInitial = false } = {}) {
  if (!state || (state.boss ?? 0) !== 0 || foeSide < 0 || foeSide > 1) return false;
  const mySide = 1 - foeSide;
  if (!isHuangyueyingAlive(state, mySide)) return false;
  if (!isInitial && isOffFieldTargetBlocked(state) && state.fighters?.[mySide]?.monsterId !== HUANGYUEYING_ID) {
    return false;
  }
  const foe = state.fighters?.[foeSide];
  if (!foe || foe.hp <= 0 || !data?.moves) return false;

  const distinctTypes = new Set();
  for (const sl of foe.moves || []) {
    const mv = resolveMoveDef(sl, data);
    if (mv && (Number(mv.Category) === 1 || Number(mv.Category) === 2) && mv.Type != null) {
      distinctTypes.add(Number(mv.Type));
    }
  }
  if (distinctTypes.size <= 0) return false;

  const roster = Array.isArray(state.teams?.[mySide])
    ? state.teams[mySide]
    : (state.fighters?.[mySide] ? [state.fighters[mySide]] : []);
  const ownerName = roster.find((m) => m?.monsterId === HUANGYUEYING_ID)?.name || '黄月英';
  addTeamTianji(state, mySide, distinctTypes.size, log, ownerName);
  return true;
}

export function isLowestPpAttackMove(fighter, slot) {
  if (!fighter?.moves?.length || !slot || !slot.id) return false;
  if (slot._wasLowestPpAtk != null) return slot._wasLowestPpAtk;
  const atkSlots = fighter.moves.filter((s) => s._cat === 1 || s._cat === 2);
  if (!atkSlots.length) return false;
  const minPp = Math.min(...atkSlots.map((s) => s.pp));
  return slot.pp === minPp;
}

export function isHighestPpAttackMove(fighter, slot) {
  if (!fighter?.moves?.length || !slot || !slot.id) return false;
  if (slot._wasHighestPpAtk != null) return slot._wasHighestPpAtk;
  const atkSlots = fighter.moves.filter((s) => s._cat === 1 || s._cat === 2);
  if (!atkSlots.length) return false;
  const maxPp = Math.max(...atkSlots.map((s) => s.pp));
  return slot.pp === maxPp;
}

export function isStabMoveType(moveType, fighterType, types) {
  if (moveType == null || fighterType == null) return false;
  if (moveType === fighterType) return true;
  const mc = typeComponents(moveType, types);
  const fc = typeComponents(fighterType, types);
  return mc.length > 0 && mc.every((t) => fc.includes(t));
}

export function isStatusSkillCurrentlyBlocked(fighter, foe = null, state = null) {
  if ((fighter?.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && (e.hits == null || e.hits > 0) && e.spec?.op === 'blockStatus' && !e.spec.actsOn)) {
    return true;
  }
  if ((foe?.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.actsOn === 'foe' && (e.spec?.op === 'blockStatus' || e.spec?.op === 'kubesaRuneCurse'))) {
    return true;
  }
  if ((foe?.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'kubesaRuneCurse')) {
    return true;
  }
  if (state && queryRuleAny(RULE_CHANNELS.BLOCKS_FOE_STATUS_SKILL, { attacker: fighter, defender: foe, state })) {
    return true;
  }
  return false;
}

export const huangyueying4971 = defineSpirit({
  id: HUANGYUEYING_ID,
  slug: 'huangyueying',
  name: '黄月英',
  soulId: 'effectIcon:2172',
  coreMoveIds: [38662, 29528, 29529, 38663, 38664],
  soulTextIncludes: ['洞天机', '循天机'],
  families: ['meta-huangyueying-2172'],

  observe(f, ctx, out) {
    const ts = f.traitState;
    out.s0 = Math.min(1, (ts?.['yueying:biantianji']?.n ?? 0) * 0.2);
    const ss = ctx?.side != null ? ctx.state?.sideState?.[ctx.side] : null;
    const xun = Array.isArray(ss?.xuntianjiStatusIds) ? ss.xuntianjiStatusIds.length : (ss?.xuntianjiStatusId != null ? 1 : 0);
    out.s1 = Math.min(1, xun * 0.25);
  },
  assumptions: [
    '黄月英（2172）：登场若上回合己方攻伤被免疫则2回合封敌攻击技，否则消敌强化/护盾/护罩/异常并按项得洞天机+1回合封敌属性技；己方负先制或弱化受攻-50%；敌方正先制或强化战阶末回1/3体力；存活于队则敌登场按攻击技系别数得天机(上限7)；战阶前动态记录循天机全部异常并在黄月英在场期间令双方免疫直到下场；非同系免当回合攻伤、非本系害怕；洞天机穿透敌最低PP攻技，变天机令己最高PP攻技响应天机',
  ],

  state: {
    stay: ['yueying:dongtianji', 'yueying:biantianji', 'yueying:xuntianji'],
    onLeave(fighter, switchCtx) {
      if (fighter?.monsterId !== HUANGYUEYING_ID) return;
      const state = switchCtx?.state;
      const side = switchCtx?.side ?? fighterSide(state, fighter);
      const ss = side >= 0 ? state?.sideState?.[side] : null;
      if (ss) {
        delete ss.xuntianjiStatusIds;
        delete ss.xuntianjiStatusId;
      }
    },
  },

  rules: {
    // 循天机双向免控：注册在 GLOBAL（覆盖无魂印对手）与常规 BLOCKS_STATUS（覆盖直接通道查询）
    [RULE_CHANNELS.BLOCKS_STATUS_GLOBAL]: {
      priority: 60,
      fn: ({ fighter, id, statusId, battle, state }) => {
        const st = state ?? battle;
        const sid = id ?? statusId;
        return (st?.boss ?? 0) === 0 && huangyueyingBlocksStatus(fighter, sid, st);
      },
    },

    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 60,
      fn: ({ fighter, id, statusId, battle, state }) => {
        const st = state ?? battle;
        const sid = id ?? statusId;
        return (st?.boss ?? 0) === 0 && huangyueyingBlocksStatus(fighter, sid, st);
      },
    },

    // 对手登场（首发或切入）时：存活黄月英按对手攻击技系别种数给己方加天机（上限 7）
    [RULE_CHANNELS.ON_FOE_ENTRY_REACTION]: {
      priority: 60,
      fn: ({ state, foeSide, data, log, isInitial }) =>
        yueyingGrantTianjiOnFoeEntry(state, foeSide, data, log, { isInitial: Boolean(isInitial) }),
    },

    // 战阶开始前对手尝试附加异常时：记录全部异常 ID 至循天机
    [RULE_CHANNELS.ON_STATUS_ATTEMPT_RECORD]: {
      priority: 60,
      fn: ({ state, attackerSide, statusId, log }) =>
        yueyingRecordFoeStatus(state, attackerSide, statusId, log),
    },

    // 黄月英登场交接时：同步 sideState 循天机记录到 traitState['yueying:xuntianji']
    [RULE_CHANNELS.ON_FIGHTER_ENTER]: {
      priority: 60,
      fn: ({ state, side, fighter }) => {
        if (!fighter || fighter.monsterId !== HUANGYUEYING_ID || (state?.boss ?? 0) !== 0) return false;
        const ids = getXuntianjiStatusIds(state, side, fighter);
        if (!ids.length) return false;
        return syncXuntianjiToActiveFighter(fighter, ids);
      },
    },

    // 天机 / 洞天机：对手非同系攻击技能（或洞天机锁定最低 PP 攻技）消耗 1 点天机令其当回合无法造成攻击伤害
    [RULE_CHANNELS.PRE_DAMAGE_INTERCEPT]: {
      priority: 60,
      fn: ({ state, attacker, defender, move, slot, side, strike, incoming, log }) => {
        if (!state || (state.boss ?? 0) !== 0 || !(incoming > 0) || !attacker || !defender || defender.hp <= 0) {
          return false;
        }
        const defSide = 1 - side;
        if (getTeamTianji(state, defSide) <= 0) return false;
        if (isOffFieldTargetBlocked(state) && defender.monsterId !== HUANGYUEYING_ID) return false;

        const lowestPpAtk = isHuangyueyingActive(defender, state)
          && isLowestPpAttackMove(attacker, slot)
          && getDongtianji(defender) > 0;
        const moveType = strike?.overrideMoveType ?? move?.Type;
        // 实机验证（2026.12.25 巅峰实录 + 3711 宁界之律一致）：「非同系攻击技能」指技能系别与攻击方自身系别不一致（moveType !== attacker.type），
        // 非与防守方比较；墨录涕零心 SE#2626 改对手为暗影系正是为了令对手全攻技变为非同系且非本系以同时触发 0 伤与害怕。
        if ((Number(moveType) !== Number(attacker.type) || lowestPpAtk) && spendTeamTianji(state, defSide, 1)) {
          if (strike) strike._tianjiNullified = true;
          if (!Array.isArray(attacker.effects)) attacker.effects = [];
          attacker.effects.push({
            id: 2172,
            kind: 'round',
            turns: 1,
            hits: null,
            shield: null,
            bind: 'self',
            origin: 'soul',
            spec: { op: 'tianjiNoAtkDmg' },
          });
          log?.(`${defender.name} 消耗 1 点天机，使 ${attacker.name} 当回合攻击技能无法造成攻击伤害`);
          return true;
        }
        return false;
      },
    },

    // 行动后：1) 天机/洞天机非本系害怕 + 洞天机消耗；2) 变天机最高 PP 攻技响应天机
    [RULE_CHANNELS.ON_AFTER_FOE_ACTION]: {
      priority: 60,
      fn: ({ state, attacker, defender, move, slot, side, data, log, random, makeCtx }) => {
        if (!state || (state.boss ?? 0) !== 0 || !move || ![1, 2].includes(Number(move.Category))) return false;
        let acted = false;
        const defSide = 1 - side;
        const rand = typeof random === 'function' ? random : Math.random;

        // 1) 防守方天机 / 洞天机（全队共享）
        const lowestPpAtk = isHuangyueyingActive(defender, state)
          && isLowestPpAttackMove(attacker, slot)
          && getDongtianji(defender) > 0;
        const hasTeamTianjiFear = getTeamTianji(state, defSide) > 0
          && (!isOffFieldTargetBlocked(state) || defender?.monsterId === HUANGYUEYING_ID);

        if (hasTeamTianjiFear && attacker?.hp > 0 && defender?.hp > 0) {
          if ((!isStabMoveType(move.Type, attacker.type, data?.types) || lowestPpAtk) && spendTeamTianji(state, defSide, 1)) {
            const bctx = makeCtx?.(defender, attacker, { side: defSide });
            if (!bctx?.blocksStatus?.(attacker, FEAR_STATUS_ID)) {
              applyStatus(attacker, FEAR_STATUS_ID, null, log ?? (() => {}), defender, false, rand);
            }
            log?.(`${defender.name} 消耗 1 点天机，触发「害怕」判定`);
            acted = true;
          }
        }
        if (lowestPpAtk && (defender.traitState?.['yueying:dongtianji']?.n ?? 0) > 0) {
          defender.traitState['yueying:dongtianji'].n -= 1;
          acted = true;
        }

        // 2) 进攻方黄月英「变天机」：自身当前 PP 最高的攻击技能响应天机且无视条件
        if (
          isHuangyueyingActive(attacker, state)
          && getBiantianjiTurns(attacker) > 0
          && isHighestPpAttackMove(attacker, slot)
          && defender?.hp > 0
        ) {
          if (spendTeamTianji(state, side, 1)) {
            if (!Array.isArray(defender.effects)) defender.effects = [];
            defender.effects.push({
              id: 2172,
              kind: 'round',
              turns: 1,
              hits: null,
              shield: null,
              bind: 'target',
              origin: 'soul',
              spec: { op: 'tianjiNoAtkDmg' },
            });
            log?.(`${attacker.name}「变天机」响应天机消耗 1 点，令 ${defender.name} 当回合无法造成攻击伤害`);
            acted = true;
          }
          if (spendTeamTianji(state, side, 1)) {
            const bctx = makeCtx?.(attacker, defender, { side });
            if (!bctx?.blocksStatus?.(defender, FEAR_STATUS_ID)) {
              applyStatus(defender, FEAR_STATUS_ID, null, log ?? (() => {}), attacker, false, rand);
            }
            log?.(`${attacker.name}「变天机」响应天机消耗 1 点，触发「害怕」判定`);
            acted = true;
          }
        }

        return acted;
      },
    },

    // 回合末递减所有存活在场精灵的「变天机」剩余回合
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 100,
      fn: ({ phase, endOrder, fs }) => {
        if (phase !== 'postRound') return false;
        const list = Array.isArray(endOrder) ? endOrder : (Array.isArray(fs) ? fs : []);
        let changed = false;
        for (const f of list) {
          if (!f || f.hp <= 0) continue;
          const bt = f.traitState?.['yueying:biantianji'];
          if (bt?.n > 0) {
            bt.n -= 1;
            if (bt.n <= 0) delete f.traitState['yueying:biantianji'];
            changed = true;
          }
        }
        return changed;
      },
    },
  },

  timings: {
    // 登场分支 A（上回合己方攻伤被免疫→2回合封攻）& 分支 B（四清→洞天机+1回合封属）
    onEntry(ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !ctx.state) return false;
      const side = ctx.side >= 0 ? ctx.side : fighterSide(ctx.state, self);
      if (side < 0) return false;
      const ss = ensureSideStateObj(ctx.state, side);
      const round = getRound(ctx);

      const wasImmuned = ss?.lastRoundAtkImmuned != null && ss.lastRoundAtkImmuned >= round - 1;
      if (wasImmuned && foe && foe.hp > 0) {
        if (!Array.isArray(foe.effects)) foe.effects = [];
        foe.effects.push({
          id: 2172,
          kind: 'turn',
          turns: 2,
          hits: null,
          shield: null,
          bind: 'target',
          origin: 'soul',
          spec: { op: 'blockAttack' },
        });
        ctx.log?.(`${self.name} 登场：己方上回合攻击伤害被免疫，${foe.name} 2 回合内攻击技能无效`);
        return true;
      }

      if (!foe || foe.hp <= 0) return false;
      let catsCleared = 0;
      if (clearFoeStatUps(ctx, foe).changed) catsCleared++;
      if ((foe.shield ?? 0) > 0) {
        foe.shieldLostThisRound = (foe.shieldLostThisRound ?? 0) + foe.shield;
        breakShield(foe, self, ctx);
        catsCleared++;
      }
      if ((foe.barrier ?? 0) > 0) {
        foe.barrierLostThisRound = (foe.barrierLostThisRound ?? 0) + foe.barrier;
        foe.barrier = 0;
        catsCleared++;
      }
      if ((foe.statuses?.length ?? 0) > 0) {
        clearStatuses(foe, ctx);
        catsCleared++;
      }
      if (catsCleared > 0) {
        addDongtianji(self, catsCleared, ctx.log);
        if (!Array.isArray(foe.effects)) foe.effects = [];
        foe.effects.push({
          id: 2172,
          kind: 'turn',
          turns: 1,
          hits: null,
          shield: null,
          bind: 'target',
          origin: 'soul',
          spec: { op: 'blockStatus', chance: 100 },
        });
        ctx.log?.(`${self.name} 登场消除 ${catsCleared} 项，获得 ${catsCleared} 点洞天机且 ${foe.name} 1 回合内属性技能无效`);
      }
      return catsCleared > 0;
    },

    // 自身当回合负先制或弱化时受攻伤害 -50%
    modifyIncoming: {
      approx: false,
      fn(ctx) {
        if (!isPvpBattle(ctx)) return false;
        const self = getSelf(ctx);
        if (!self) return false;
        const prio = self._roundPriority ?? 0;
        if (prio < 0 || hasStatDown(self)) {
          ctx.incomingMul *= 0.5;
          return true;
        }
        return false;
      },
    },

    // 战阶结束时：对手正先制或强化 → 自身恢复最大体力 1/3
    battlePhaseEnd(ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0) return false;
      const foePrio = foe?._roundPriority ?? 0;
      if (foePrio > 0 || (foe && hasStatUp(foe))) {
        const gained = healSafe(ctx, self, Math.floor(effectiveMaxHpOf(self) / 3));
        ctx.log?.(`${self.name} 魂印满足条件，战斗阶段结束恢复 ${gained} 点体力`);
        return gained > 0;
      }
      return false;
    },
  },

  sideEffects: {
    // 926 (贤音和寡): 反转自身能力下降状态，反转成功则下 {0} 回合先制 +{1}（boss 有效）
    926: {
      shape: 'tn',
      label: '反弱提先制',
      after(c, a, h) {
        const log = typeof c.log === 'function' ? c.log : () => {};
        if (!Object.values(reverseSelfDown({ ...c, log, h })).some(Boolean)) return false;
        h.delayedAura(c, 926, a[0], { op: 'priority', a: a[1] });
        log(`${c.self.name} 反转成功，下 ${a[0]} 回合先制 +${a[1]}`);
        return true;
      },
    },

    // 1438 (泄机): 若对手处于能力下降状态，则 {0} 回合内令对手使用的属性技能无效
    1438: {
      shape: 't',
      label: '弱化封属',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0 || !hasStatDown(c.target)) return false;
        h.grantTurn(c.target, 1438, a[0], { spec: { op: 'blockStatus', chance: 100 } });
        c.log?.(`${c.target.name} ${a[0]} 回合内属性技能无效`);
        return true;
      },
    },

    // 2624 (泄机): 获得 1 点洞天机，然后将自身的洞天机转化为等回合的变天机
    2624: {
      shape: '',
      label: '洞天机转变天机',
      after(c) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.hp <= 0) return false;
        addDongtianji(c.self, 1, c.log);
        return convertDongtianjiToBiantianji(c.self, c.log);
      },
    },

    // 2625 (泄机): 反转对手能力提升状态→成功则消回合；失败则消强（clearFoeStatUps）；消除成功则对手下 {0} 次攻击技能无效
    2625: {
      shape: 'n',
      label: '反强断回合或消强封攻',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target) return false;
        const log = typeof c.log === 'function' ? c.log : () => {};
        const flipped = reverseFoeUp({ ...c, log, h });
        const revOk = Object.values(flipped).some(Boolean);
        let clearedOk = false;
        if (revOk) {
          const { cleared } = c.clearRound(c.target);
          clearedOk = cleared > 0;
        } else {
          clearedOk = clearFoeStatUps(c, c.target).changed;
        }
        if (clearedOk && c.target.hp > 0) {
          h.grantTurn(c.target, 2625, null, { hits: a[0], spec: { op: 'blockAttack' } });
          log(`${c.target.name} 下 ${a[0]} 次攻击技能无效`);
        }
        return revOk || clearedOk;
      },
    },

    // 2626 (墨录涕零心): 对手的属性技能处于无效状态时（或变天机最高 PP 攻技），此技能使用时将对手的系别变为暗影系
    2626: {
      shape: '',
      label: '封属改暗影系',
      onUse(c) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target || c.target.hp <= 0) return false;
        const biantianIgnore = getBiantianjiTurns(c.self) > 0 && isHighestPpAttackMove(c.self, c.slot);
        if (!isStatusSkillCurrentlyBlocked(c.target, c.self, c.state) && !biantianIgnore) return false;
        const shiftRes = setFighterType(c.state, c.target, SHADOW_TYPE_ID, { source: c.self, temp: true, log: c.log });
        if (!shiftRes.blocked) {
          c.log?.(`${c.target.name} ${biantianIgnore ? '触发变天机' : '属性技能处于无效状态'}，系别变为暗影系`);
        }
        return true;
      },
    },

    // 2627 (洞观玄机变): 对手每有 1 级能力提升状态，附加对手最大体力 {0}% 的百分比伤害，最高 {1}%
    2627: {
      shape: 'pp',
      label: '强化级数追粉',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const sum = sumPositiveStages(c.target);
        if (sum <= 0) return false;
        const pct = Math.min(a[1], sum * a[0]);
        const n = h.hurt(c, c.target, { fixed: Math.floor((effectiveMaxHpOf(c.target) * pct) / 100) }, 'percent');
        c.log?.(`${c.target.name} 有 ${sum} 级强化，受到 ${n} 点百分比伤害（${pct}%）`);
        return n > 0;
      },
    },

    // 2628 (洞观玄机变): 对手每有 1 级能力提升状态，下一次受到的攻击伤害减少 {0}%，最高 {1}%
    2628: {
      shape: 'pp',
      label: '强化级数下次减伤',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.hp <= 0 || !c.target) return false;
        const sum = sumPositiveStages(c.target);
        if (sum <= 0) return false;
        const pct = Math.min(a[1], sum * a[0]);
        h.grantTurn(c.self, 2628, null, { hits: 1, spec: { op: 'incoming', kind: 'attack', pct } });
        c.log?.(`${c.self.name} 下次受到的攻击伤害减少 ${pct}%`);
        return true;
      },
    },

    // 2629 (洞观玄机变): 击败对手时，自身获得 {0} 点洞天机（§10 unbeatenEnd 结算）
    2629: {
      shape: 'n',
      label: '击败获得洞天机',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        return h.scheduleUnbeaten(c, 2629, a, 'ko');
      },
      unbeatenEnd(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.hp <= 0) return false;
        if (!(c.targetHpBefore > 0 && (c.target?.hp ?? 0) <= 0)) return false;
        return addDongtianji(c.self, a[0], c.log) > 0;
      },
    },

    // 2630 (墨录涕零心): 造成攻击伤害的 {0}% 额外恢复至自身体力，若对手的体力低于最大体力的 {1}% 则附加恢复量 {2}% 的百分比伤害
    2630: {
      shape: 'ppp',
      label: '攻伤吸血与残血追粉',
      after(c, a, h) {
        // 2026.12.4 官方修复 #6：SE#2630 攻伤吸血为主动恢复，死亡结算点前自身体力为 0 时仍可触发救回
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !(c.dealt > 0)) return false;
        const healAmt = Math.floor((c.dealt * a[0]) / 100);
        if (healAmt <= 0) return false;
        const gained = h.skillHeal(c, c.self, healAmt, { allowZeroHp: true });
        c.log?.(`${c.self.name} 额外恢复 ${gained} 点体力`);
        if (gained > 0 && c.target && c.target.hp > 0 && c.target.hp < (effectiveMaxHpOf(c.target) * a[1]) / 100) {
          const pinkAmt = Math.floor((gained * a[2]) / 100);
          if (pinkAmt > 0) {
            const n = h.hurt(c, c.target, { fixed: pinkAmt }, 'percent');
            c.log?.(`${c.target.name} 体力低于 ${a[1]}%，附加 ${n} 点百分比伤害`);
          }
        }
        return true;
      },
    },
  },
});

registerSpiritPlugin(huangyueying4971);
