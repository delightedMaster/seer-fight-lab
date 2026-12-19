/**
 * #3613 芳馨·茉蕊儿 (effectIcon:1825) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:1825`）：
 *   1. 回合开始时（`boss无效`，依对手行动三选一分流）：
 *      - 对手选攻击技能：令对手随机 1 个技能 PP 归零，且当回合自身受到的攻击伤害上限为最大体力的 1/3（`SKILL_DAMAGE_CAP`）；
 *      - 对手选属性技能：当回合免疫异常状态与能力下降状态（`BLOCKS_STATUS_GLOBAL` / `BLOCKS_STAT_DOWN`）；
 *      - 对手未选择技能：获得 1 点「灵茉之芯」（上限 3 点，下场保留）。
 *   2. 专属印记「灵茉之芯」（`moruier:cores`，上限 3，下场保留）：
 *      - 每点提升自身造成的固定伤害、百分比伤害 10%（`RULE_CHANNELS.PINK_OUTGOING_AMP_PCT`，不含真伤）；
 *      - 每点令遗言「芳馨之祝」的免控持续回合 +1（1 → 4 回合）；
 *      - 联动第五 `SE#2123` 断回合成功时依次追加中毒/睡眠/寄生。
 *   3. 自身被击败后（`ON_KO_TEAM_EFFECT` `phase: 'postDeath'`，`boss有效`）：
 *      - 登记己方下只出战精灵获得「芳馨之祝」（`ON_FIGHTER_ENTER`：护盾 +500、护罩 +500、
 *        临时体力上限 +500、`(1 + 灵茉之芯层数)` 回合免控且下场保留）；
 *      - 在场回合结束扣减（`ON_ROUND_LIFECYCLE` `phase: 'postRound'`），归 0 时移除 500 临时体力上限。
 * - 专属核心技能 SideEffects（6 项 ONLY；共享 `SE#1867` 留存 `meta-batch9a.mjs`，`SE#922` 留存
 *   `meta-batch1b.mjs` & `registry.mjs`，通用 `SE#836` 留存 `conditional-crit-priority.mjs`）：
 *   - 2122 (琼林落英): 获得{0}点护罩，护罩消失时恢复自身全部技能{1}点PP
 *   - 1726 (琼林落英): 吸取对手能力提升，成功则令对手{0}回合所有技能先制-{1}；若对手原本无能力提升则令其全属性-{2}
 *   - 2124 (王·苍生烂漫): {0}%伤害翻倍（额外乘算），自身强化或对手弱化时概率翻倍
 *   - 2123 (王·千春共绽): 消除对手回合类效果，成功则令对手感染并按灵茉之芯数量附加中毒/睡眠/寄生；未触发则吸取1/{0}最大体力
 *   - 1680 (王·千春共绽): 若对手未处于异常状态，附加{0}点真实伤害
 *   - 1109 (芳馨永存): {0}回合内自身能力提升被消除时，吸取对手1/{1}最大体力
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  isPvpBattle,
  isApprox,
  getRound,
  hasStatUp,
  hasStatDown,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  clearMoveSlotsPp,
} from '../effects/ops.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { takeFoeUp } from '../effects/conditional-stage.mjs';

export const MORUIER_3613_ID = 3613;

export const MORUIER_1825_ASSUMPTION =
  '芳馨·茉蕊儿觉醒（1825）：回合初按对手行动分流——选攻技则敌随机1技PP归零且当回合攻伤不超自身1/3最大体力；选属性技则当回合免控免弱；未选技则获1点灵茉之芯；自身被击败后使下只精灵获得芳馨之祝';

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

const roll = (c, p) => c.random() * 100 < p;

// ==================== 芳馨·茉蕊儿觉醒 (3613 / effectIcon:1825) Helpers ====================

export function hasMoruierSoul(f) {
  return Boolean(f && f.monsterId === MORUIER_3613_ID && f.soul?.id === 'effectIcon:1825' && f.traits?.length > 0);
}

export function moruierCores(f) {
  return clamp(f?.traitState?.['moruier:cores']?.n ?? 0, 0, 3);
}

export function moruierPinkAmpPct(f) {
  return (f?.soul?.id === 'effectIcon:1825' && f?.traits?.length > 0)
    ? moruierCores(f) * 10
    : 0;
}

export function moruierBlocksStatus(fighter, state) {
  if (!fighter?.traitState) return false;
  const round = state?.round ?? -1;
  if (fighter.traitState['moruier:statusImmRound'] === round) return true;
  if ((fighter.traitState['moruier:blessing']?.l ?? 0) > 0) return true;
  return false;
}

export function moruierBlocksStatDown(fighter, state) {
  if (!fighter?.traitState) return false;
  const round = state?.round ?? -1;
  return fighter.traitState['moruier:statusImmRound'] === round;
}

export function moruierDamageCap(target, amount, { state = null, isSkillAttackDmg = false, ignoreDamageCap = false, log = null } = {}) {
  if (!isSkillAttackDmg || ignoreDamageCap || !target?.traitState) return amount;
  const round = state?.round ?? -1;
  if (target.traitState['moruier:capRound'] !== round) return amount;
  const cap = Math.floor(target.maxHp / 3);
  if (amount > cap) {
    log?.(`${target.name} 魂印生效，本次受到的技能攻击伤害被限制为 ${cap} 点`);
    return cap;
  }
  return amount;
}

export function moruierOnDefeated(state, victim, side, log) {
  if (!state || !hasMoruierSoul(victim) || (side !== 0 && side !== 1)) return false;
  const cores = moruierCores(victim);
  const turns = 1 + cores;
  const ss = ensureSideStateObj(state, side);
  ss.pendingFangxinBlessing = { turns };
  log?.(`${victim.name} 阵亡触发「芳馨之祝」，下只出战精灵将获得 ${turns} 回合祝福`);
  return true;
}

export function applyMoruierEntryBlessing(state, side, fighter = null, log = null) {
  if (typeof fighter === 'function') {
    log = fighter;
    fighter = null;
  }
  const ss = state?.sideState?.[side];
  const f = fighter ?? state?.fighters?.[side];
  const pending = ss?.pendingFangxinBlessing;
  if (!pending || !f || f.hp <= 0) return false;
  delete ss.pendingFangxinBlessing;
  f.shield = (f.shield ?? 0) + 500;
  f.barrier = (f.barrier ?? 0) + 500;
  f.maxHp += 500;
  ensureTraitState(f)['moruier:blessing'] = {
    k: 'custom', a: 1, p: 0, l: pending.turns, b: state?.round ?? 0, e: 0, tempHp: 500,
  };
  log?.(`${f.name} 登场获得 ${pending.turns} 回合「芳馨之祝」（护盾 +500、护罩 +500、体力上限 +500、免疫异常）`);
  return true;
}

export function tickMoruierBlessingTurnEnd(fighter, log) {
  const b = fighter?.traitState?.['moruier:blessing'];
  if (!b || !(b.l > 0)) return false;
  b.l -= 1;
  if (b.l <= 0) {
    const tempHp = b.tempHp ?? 500;
    fighter.maxHp = Math.max(1, fighter.maxHp - tempHp);
    fighter.hp = Math.min(fighter.hp, fighter.maxHp);
    delete fighter.traitState['moruier:blessing'];
    log?.(`${fighter.name} 的「芳馨之祝」结束，临时体力上限移除（当前上限 ${fighter.maxHp}）`);
  }
  return true;
}

// ==================== 单文件插件注册 ====================

export const moruier3613 = defineSpirit({
  id: MORUIER_3613_ID,
  slug: 'moruier',
  name: '芳馨·茉蕊儿',
  soulId: 'effectIcon:1825',
  coreMoveIds: [37195, 37194, 37193, 28646, 26131],
  soulTextIncludes: ['灵茉之芯', '芳馨之祝'],
  families: ['meta-moruier-3613'],
  assumptions: [MORUIER_1825_ASSUMPTION],
  compilerPriority: 200,

  // 注意：moruier:cores 与 moruier:blessing 均为下场保留的跨切换持久状态，绝不可放入 stay！
  state: {},

  rules: {
    // 首发印记分发（供精灵王团队技能经 GRANT_PRIMARY_MARK 通道调用，避免跨精灵硬编码）
    [RULE_CHANNELS.GRANT_PRIMARY_MARK]: {
      priority: 50,
      fn: ({ fighter, log }) => {
        if (!fighter || fighter.monsterId !== MORUIER_3613_ID) return false;
        const ts = fighter.traitState ?? (fighter.traitState = {});
        const rec = ts['moruier:cores'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        const before = rec.n ?? 0;
        rec.n = Math.min(3, before + 1);
        ts['moruier:cores'] = rec;
        if (rec.n > before) log?.(`${fighter.name} 获得 1 层「灵茉之芯」（当前 ${rec.n}/3）`);
        return rec.n > before;
      },
    },

    // 灵茉之芯：每点 +10% 固伤/百分比伤害（取代 effects/spec-op-handlers.mjs 硬编码 3613 检查）
    [RULE_CHANNELS.PINK_OUTGOING_AMP_PCT]: {
      priority: 20,
      fn: ({ source }) => moruierPinkAmpPct(source),
    },

    // 芳馨之祝：下只精灵登场时消费 pendingFangxinBlessing
    [RULE_CHANNELS.ON_FIGHTER_ENTER]: {
      priority: 20,
      fn: ({ state, side, fighter, log }) => applyMoruierEntryBlessing(state, side, fighter, log),
    },

    // 芳馨之祝：3613 被击败后（postDeath，boss 有效）登记遗产
    [RULE_CHANNELS.ON_KO_TEAM_EFFECT]: {
      priority: 20,
      fn: ({ phase, state, fighter, koSide, log }) => {
        if (phase !== 'postDeath') return false;
        return moruierOnDefeated(state, fighter, koSide, log);
      },
    },

    // 芳馨之祝：回合结束（postRound）扣减免控回合，到期移除 500 临时体力上限
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 20,
      fn: ({ phase, endOrder, fs, log }) => {
        if (phase !== 'postRound') return false;
        const list = Array.isArray(endOrder) ? endOrder : (Array.isArray(fs) ? fs : []);
        let ticked = false;
        for (const f of list) {
          if (!f || f.hp <= 0) continue;
          if (tickMoruierBlessingTurnEnd(f, log)) ticked = true;
        }
        return ticked;
      },
    },

    // 魂印选属免控 & 芳馨之祝免控（全局校验：芳馨之祝对 boss 有效）
    [RULE_CHANNELS.BLOCKS_STATUS_GLOBAL]: {
      priority: 10,
      fn: ({ fighter, battle }) => moruierBlocksStatus(fighter, battle),
    },

    // 魂印选属免弱（boss 无效）
    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 70,
      fn: ({ fighter, battle }) => isPvpBattle(battle) && moruierBlocksStatDown(fighter, battle),
    },

    // 魂印选攻技 1/3 通用锁伤（仅锁 attack 伤害，可穿锁伤）
    [RULE_CHANNELS.SKILL_DAMAGE_CAP]: {
      priority: 100,
      fn: ({ defender, amount, channel, ignoreDamageCap, state, log }) => {
        if (channel !== 'attack' || !defender?.traitState) return null;
        if (defender.traitState['moruier:capRound'] !== (state?.round ?? -1)) return null;
        const next = moruierDamageCap(defender, amount, { state, isSkillAttackDmg: true, ignoreDamageCap, log });
        return { amount: next, capped: next < amount, capPresent: true };
      },
    },
  },

  primitives: {
    moruierTurnStart(_node, ctx) {
      const self = ctx.self;
      const foe = ctx.foe ?? ctx.target;
      const state = ctx.state;
      if (!self || self.hp <= 0 || isApprox(ctx) || !isPvpBattle(state)) return false;
      const side = ctx.side >= 0 ? ctx.side : findSide(state, self);
      if (side !== 0 && side !== 1) return false;
      const kind = state?._roundChoiceKinds?.[1 - side];
      if (!kind) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);

      if (kind === 'attack') {
        const avail = (foe?.moves || []).filter(m => m && m.pp > 0);
        if (avail.length > 0) {
          const picked = avail[Math.floor((ctx.random ?? Math.random)() * avail.length)];
          clearMoveSlotsPp(foe, [picked], ctx);
          ctx.log?.(`${self.name} 魂印感应对手使用攻击技能，令 ${foe.name} 的「${picked.name || picked.id}」PP 归零`);
        }
        ts['moruier:capRound'] = round;
        ctx.log?.(`${self.name} 当回合受到的技能攻击伤害上限为最大体力的 1/3`);
        return true;
      }
      if (kind === 'status') {
        ts['moruier:statusImmRound'] = round;
        ctx.log?.(`${self.name} 魂印感应对手使用属性技能，当回合免疫异常状态与能力下降`);
        return true;
      }
      if (kind === 'none') {
        const cur = moruierCores(self);
        const next = Math.min(3, cur + 1);
        ts['moruier:cores'] = { k: 'counter', a: 1, p: 0, l: 0, b: round, e: 0, n: next };
        ctx.log?.(`${self.name} 魂印感应对手未使用技能，获得 1 颗「灵茉之芯」（当前 ${next}/3）`);
        return true;
      }
      return false;
    },
  },

  soulRules: [
    { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'moruierTurnStart' }] },
  ],

  // 仅注册 6 项 3613 专属 SideEffect（共享 SE#1867 留存 meta-batch9a，SE#922 留存 meta-batch1b & registry，通用 SE#836 留存 conditional-crit-priority）
  sideEffects: {
    // 2122 (琼林落英): 获得{0}点护罩，护罩消失时恢复自身全部技能{1}点PP
    2122: {
      shape: 'nn',
      label: '护罩消失回全技PP',
      after(c, a) {
        c.self.barrier = (c.self.barrier ?? 0) + a[0];
        if (!Array.isArray(c.self.effects)) c.self.effects = [];
        c.self.effects = c.self.effects.filter(e => e.id !== 2122);
        c.self.effects.push({
          id: 2122, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true,
          spec: { op: 'barrierBreakPp', pp: a[1] },
        });
        c.log?.(`${c.self.name} 获得 ${a[0]} 点护罩（护罩消失时恢复全部技能 ${a[1]} 点 PP）`);
        return true;
      },
    },

    // 1726 (琼林落英): 吸取对手能力提升，成功则令对手{0}回合所有技能先制-{1}；若对手原本无能力提升则令其全属性-{2}
    1726: {
      shape: 'tnn',
      label: '吸强降先制或原无强全弱',
      skillEffect(c, a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        const hadUp = hasStatUp(c.target);
        if (hadUp) {
          const took = takeFoeUp({ ...c, h });
          if (!Object.keys(took).length) return false;
          h.grantTurn(c.target, 1726, a[0], { delay: 1, spec: { op: 'priority', a: -a[1] } });
          c.log?.(`${c.self.name} 吸取强化成功，令 ${c.target.name} ${a[0]} 回合内所有技能先制 -${a[1]}`);
          return true;
        }
        if (c.blocksStatDown?.(c.target)) {
          c.log?.(`${c.target.name} 免疫能力下降，全属性下降未生效`);
          return false;
        }
        return h.buffAll(c, -a[2], c.target);
      },
    },

    // 2124 (王·苍生烂漫): {0}%伤害翻倍（额外乘算），自身强化或对手弱化时概率翻倍
    2124: {
      shape: 'c',
      label: '概率伤害翻倍',
      outgoing(c, a) {
        const chance = (hasStatUp(c.self) || hasStatDown(c.target)) ? Math.min(100, a[0] * 2) : a[0];
        if (!roll(c, chance)) return false;
        applyOutgoingAmp(c, 100, { extra: true });
        c.log?.(`${c.self.name} 触发攻击伤害翻倍（概率 ${chance}%）`);
        return true;
      },
    },

    // 2123 (王·千春共绽): 消除对手回合类效果，成功则令对手感染并按灵茉之芯数量附加中毒/睡眠/寄生；未触发则吸取1/{0}最大体力
    2123: {
      shape: 'f',
      label: '断回合连锁控或吸血',
      skillEffect(c, a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        const res = c.clearRound(c.target);
        if ((res?.cleared ?? 0) > 0) {
          c.log?.(`${c.self.name} 消除了 ${c.target.name} 的回合类效果`);
          let applied = putStatus(c, 'foe', 13, null);
          const cores = moruierCores(c.self);
          for (const sid of [1, 8, 12].slice(0, cores)) {
            if (c.target.hp > 0) applied = putStatus(c, 'foe', sid, null) || applied;
          }
          if (applied) return true;
        }
        const amt = Math.floor(c.target.maxHp / a[0]);
        const { removed, gained } = h.skillDrain(c, c.target, amt);
        h.logDrain(c, removed, gained);
        return removed > 0 || gained > 0;
      },
    },

    // 1680 (王·千春共绽): 若对手未处于异常状态，附加{0}点真实伤害
    1680: {
      shape: 'n',
      label: '无异常附加真实伤害',
      after(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const hasAbnormal = (c.target.statuses || []).length > 0;
        if (hasAbnormal) return false;
        const dealt = applyChanneledDamage(c, c.target, a[0], 'trueDamage');
        c.log?.(`${c.target.name} 未处于异常状态，受到 ${dealt} 点真实伤害`);
        return dealt > 0;
      },
    },

    // 1109 (芳馨永存): {0}回合内自身能力提升被消除时，吸取对手1/{1}最大体力
    1109: {
      shape: 'tf',
      label: '被消强吸血',
      after(c, a, h) {
        h.grantTurn(c.self, 1109, a[0], { spec: { op: 'onStatUpClearedDrain', denom: a[1] } });
        c.log?.(`${c.self.name} ${a[0]} 回合内能力提升被消除时吸取对手 1/${a[1]} 最大体力`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(moruier3613, { replace: true });
