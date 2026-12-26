/**
 * Single-File Autonomous Spirit Plugin: #3311 圣光灵神 (effectIcon:638)
 *
 * Self-contained module owning 3311's:
 *   - Soul text matching (`上次受到攻击伤害一半` & `2回合内所有技能威力翻倍`) & rules:
 *     · S1:   使用级（`RULE_CHANNELS.ON_SKILL_USED_FINALLY`）Cat 1/2 攻击出手结束时（含 Miss / 技能无效），
 *             附加自身上次受击攻击伤害一半的固定伤害（神灵系转真实伤害）；不再挂于 `afterAttack` 防双发
 *     · S2-1: 首次死亡即时复活（`lingshenRebirth`，保留 `'once:lingshenRebirth'` 键兼容 #3550 帝君之陨）
 *     · S2-2: 复活瞬间经 `clearFoeStatUps`（触发 `procStatUpClearedAuras`）与 `clearRound` 双消，
 *             成功则经 `grantTeamStatusImmune` 写入 `sideState` 免疫下 1 次异常（跨下场保留）
 *     · S3:   复活时 2 回合内所有技能威力翻倍（`lingshenPowerBoost`，同时置 `unskippedPowerMul` 兼容变威力第五）
 *     · S4-1: 携带 ≥1 层神途之熠重生时解异常并转神灵系（`type: 223`）
 *     · S4-2: 神灵系常驻光环（双向锁切 `BLOCKS_SWITCH`、无限 PP `FREE_PP_SLOT`、真伤化由 `engine.mjs` 协同）
 *     · S4-3: 双轨计数（`counter:shentu` 当前层数 + `counter:shentuMax` 历史累计解锁层数），
 *             确保回合开始层数减半/退系后 `SE#2468` 不掉层
 *   - Cross-spirit RuleCenter channels:
 *     `BLOCKS_SWITCH`, `FREE_PP_SLOT`, `ON_LETHAL_DAMAGE_MARK`, `ON_SKILL_USED_FINALLY`
 *   - Exclusive skill SideEffects (14 ONLY; shared `1756, 2603, 1307, 681, 1065, 1128, 191, 843, 43, 679` stay in `effects/`):
 *     `1774, 2611, 2616, 2615, 2613, 2617, 2621, 2618, 2614, 2612, 2620, 2610, 2468, 523`
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  hasTraitOp,
  STAT_KEYS,
} from '../kernel/index.mjs';
import { pickObservedStageKeys } from '../kernel/observed-reconcile.mjs';
import { clearStagesDetailed } from '../kernel/stage-pipeline.mjs';
import { setFighterType } from '../kernel/type-pipeline.mjs';
import {
  addStage,
  applyChanneledDamage,
  clearFoeStatUps,
} from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { grantTeamStatusImmune } from '../effects/meta-batch1.mjs';
import { clearStatuses, engineStatusFromClient } from '../statuses.mjs';

export const LINGSHEN_ID = 3311;

export const LINGSHEN_638_ASSUMPTION =
  '圣光灵神（638）：攻击结束（使用级，含未命中/无效）附加自身上次受击伤害一半的固伤；首次死亡复活并消强消回合（成功经全队次免跨下场保留免疫下 1 次异常）且 2 回合技能威力翻倍；携带神途之熠复活时解异常并转化为神灵系（双方无法主动切换精灵、固伤/粉伤转真伤、技能不受 PP 限制且不耗 PP、回合开始当前层数减半而历史解锁层数保留）。';

const eng = (idx) => engineStatusFromClient(idx);
// 2468 神诏之诀别 7 个前置技能的基础威力
const SHENTU_SKILL_POWERS = [90, 150, 0, 80, 150, 90, 160];

// =================== 神途之熠 Helpers ===================

/** 当前剩余神途之熠层数（0..7，随回合开始减半，控制神灵系形态维持）。 */
export function shentuLayers(fighter) {
  return Math.max(0, Math.min(7, fighter?.traitState?.['counter:shentu']?.n ?? 0));
}

/** 历史累计解锁神途之熠层数（0..7，不随回合衰减倒退，驱动 SE#2468 历代继承与变威力）。 */
export function shentuHistoryLayers(fighter) {
  return Math.max(
    shentuLayers(fighter),
    Math.max(0, Math.min(7, fighter?.traitState?.['counter:shentuMax']?.n ?? 0)),
  );
}

/** 兼容旧命名别名（供过渡期外部调用方复用）。 */
export const shentuUnlockedLayers = shentuHistoryLayers;

/** 增加神途之熠层数，同步推进当前层数 `counter:shentu` 与历史累计层数 `counter:shentuMax`。 */
export function gainShentuLayers(fighter, delta, log) {
  if (!fighter || !(delta > 0)) return 0;
  const st = ensureTraitState(fighter);
  const rec = st['counter:shentu'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  const before = rec.n ?? 0;
  rec.n = Math.min(7, before + delta);
  st['counter:shentu'] = rec;
  const gained = rec.n - before;
  const maxRec = st['counter:shentuMax'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  const prevMax = Math.max(maxRec.n ?? 0, before);
  maxRec.n = Math.min(7, Math.max(prevMax + gained, rec.n));
  st['counter:shentuMax'] = maxRec;
  if (gained > 0) log?.(`${fighter.name} 获得 ${gained} 层神途之熠（当前 ${rec.n} 层）`);
  return gained;
}

/** 神途之熠 (effectDes 597)：持有神途之熠且系别为神灵系（223）。 */
export function isShentuDivine(fighter) {
  return Boolean(fighter) && fighter.hp > 0 && fighter.type === 223 && shentuLayers(fighter) > 0;
}

/** 神途之熠 (597)：自身为神灵系时，双方无法主动切换精灵。 */
export function shentuSwitchLock(state) {
  return Boolean(state?.fighters?.some((f) => isShentuDivine(f)));
}

function hasLingshenSoul(f) {
  if (!f || f.monsterId !== LINGSHEN_ID || !f.traits?.length) return false;
  return hasTraitOp(f, 'lingshenRebirth')
    || hasTraitOp(f, 'lingshenPowerBoost')
    || hasTraitOp(f, 'spirit:3311:onKo');
}

function clearedRound(c) {
  const r = c.clearRound ? c.clearRound(c.target) : { cleared: 0, blocked: false };
  if (r.blocked) c.log?.(`${c.target.name} 的回合类效果受保护，消除失败`);
  else if (r.cleared === 0) c.log?.(`${c.target.name} 没有可消除的回合类效果`);
  else c.log?.(`${c.target.name} 的 ${r.cleared} 个回合类效果被消除`);
  return !r.blocked && r.cleared > 0;
}

// =================== 单文件插件注册 ===================

export const shengguangLingshen3311 = defineSpirit({
  id: LINGSHEN_ID,
  slug: 'shengguang-lingshen',
  name: '圣光灵神',
  soulId: 'effectIcon:638',
  coreMoveIds: [38635, 38634, 38633, 29507, 29506],
  soulTextIncludes: ['上次受到攻击伤害一半', '2回合内所有技能威力翻倍'],
  families: ['meta-lingshen-638'],
  assumptions: [LINGSHEN_638_ASSUMPTION],
  compilerPriority: 200,
  meta: { onKoRebirthOnly: true },

  // 注意：counter:shentu / counter:shentuMax / once:lingshenRebirth 均需跨切换保留，不入 state.stay
  state: {},

  observe(f, _ctx, out) {
    out.reviveAvailable = f.traitState?.['once:lingshenRebirth']?.a === 1 ? 0 : 1;
    out.s0 = (f.traitState?.['buff:lingshenPower2']?.l ?? 0) > 0 ? 1 : 0;
  },

  rules: {
    // S4-2: 神灵系期间双向禁止主动切换精灵
    [RULE_CHANNELS.BLOCKS_SWITCH]: {
      priority: 10,
      fn: ({ state }) => Boolean(state && shentuSwitchLock(state)),
    },

    // S4-2: 神灵系期间选择与使用技能不受 PP 值限制
    [RULE_CHANNELS.FREE_PP_SLOT]: {
      priority: 10,
      fn: ({ fighter }) => isShentuDivine(fighter),
    },

    // M5-1 (SE#2610): 受到致死伤害时获得 1 层神途之熠（早于首次死亡复活结算）
    [RULE_CHANNELS.ON_LETHAL_DAMAGE_MARK]: {
      priority: 10,
      fn: ({ fighter, data, getMoveById, log, treatAsLethal }) => {
        if (!fighter?.traits?.length) return false;
        if (!treatAsLethal && fighter._shentu2610NotedThisZero) return false;
        if (!fighter.moves?.some((sl) => getMoveById?.(data, sl.id)?.SideEffect?.includes(2610))) {
          return false;
        }
        if (!treatAsLethal) fighter._shentu2610NotedThisZero = true;
        gainShentuLayers(fighter, 1, log);
        return true;
      },
    },

    // S1 (Gap Audit L244): 使用级攻击结束附加自身上次受击伤害一半固伤（Cat 1/2，Miss/无效仍触发，不再挂 afterAttack 防双发）
    [RULE_CHANNELS.ON_SKILL_USED_FINALLY]: {
      priority: 20,
      fn: ({ state, self, target, side, move, log, makeCtx }) => {
        if (!self || self.monsterId !== LINGSHEN_ID || !hasLingshenSoul(self)) return false;
        if (self.hp <= 0 || !target || target.hp <= 0) return false;
        if (!move || ![1, 2].includes(Number(move.Category))) return false;
        const last = self.lastAttackTaken ?? 0;
        const fixed = Math.floor(last / 2);
        if (!(fixed > 0)) return false;
        const ctx = typeof makeCtx === 'function' ? makeCtx(self, target, { side }) : { state, self, target, foe: target, side, log };
        const dealt = applyChanneledDamage(ctx, target, fixed, 'fixed');
        log?.(`${self.name} 魂印附加上次受击伤害一半的 ${dealt} 点固定伤害`);
        return dealt > 0;
      },
    },
  },

  primitives: {
    // 保留原语兼容旧调用（主路径已迁至 RULE_CHANNELS.ON_SKILL_USED_FINALLY，不挂入 soulRules.afterAttack）
    lingshenHalfLastHit(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const last = ctx.self.lastAttackTaken ?? 0;
      const fixed = Math.floor(last / 2);
      if (!(fixed > 0)) return false;
      const dealt = applyChanneledDamage(ctx, ctx.foe, fixed, 'fixed');
      ctx.log?.(`${ctx.self.name} 魂印附加上次受击伤害一半的 ${dealt} 点固定伤害`);
      return dealt > 0;
    },

    // S2-1 / S2-2 / S3 / S4-1: 首次死亡复活 + 双消（clearFoeStatUps + grantTeamStatusImmune）+ 2回合威力翻倍 + 神途转神灵
    lingshenRebirth(_node, ctx) {
      if (ctx.approx || ctx.self.hp > 0) return false;
      const st = ensureTraitState(ctx.self);
      if (st['once:lingshenRebirth']?.a === 1) return false;
      st['once:lingshenRebirth'] = { k: 'mark', a: 1, p: 0, l: 1, b: ctx.state?.round ?? 0, e: 0 };
      ctx.self.hp = ctx.self.maxHp;
      for (const sl of ctx.self.moves || []) {
        if (sl.maxPp != null) sl.pp = sl.maxPp;
      }
      ctx.log?.(`${ctx.self.name} 首次死亡复活，恢复全部体力（${ctx.self.hp}）与全部技能 PP`);
      let cleared = false;
      if (ctx.foe && ctx.foe.hp > 0) {
        const foeUp = clearFoeStatUps(ctx, ctx.foe);
        const r = ctx.clearRound ? ctx.clearRound(ctx.foe) : { cleared: 0, blocked: false };
        cleared = foeUp.changed || (!r.blocked && r.cleared > 0);
      }
      if (cleared) {
        // S2-2 修复：经 grantTeamStatusImmune 写入 sideState.teamImmuneStatusCharges，确保跨下场保留
        grantTeamStatusImmune(null, ctx, ctx.self, 638, 1);
      }
      // S3: 2 回合内所有技能威力翻倍
      st['buff:lingshenPower2'] = { k: 'turns', a: 1, p: 0, l: 2, b: ctx.state?.round ?? 0, e: 0 };
      // S4-1: 若持有神途之熠，解除异常并变身神灵系（type 223）
      if (shentuLayers(ctx.self) > 0) {
        clearStatuses(ctx.self, ctx);
        setFighterType(ctx.state, ctx.self, 223, { source: ctx.self, ignoreBlock: true, ignoreTypeLock: true });
        ctx.log?.(`${ctx.self.name} 携带神途之熠重生，解除异常并转化为神灵系`);
      }
      return true;
    },

    // S3: 2 回合威力翻倍（同步设置 unskippedPowerMul 防止 variablePower 技能被回滚）
    lingshenPowerBoost(_node, ctx) {
      const rec = ctx.self?.traitState?.['buff:lingshenPower2'];
      if (rec?.a === 1 && rec.l > 0) {
        ctx.power = (ctx.power ?? 0) * 2;
        ctx.unskippedPowerMul = (ctx.unskippedPowerMul ?? 1) * 2;
        return true;
      }
      return false;
    },
  },

  // S1 已迁至 RULE_CHANNELS.ON_SKILL_USED_FINALLY（避免与 afterAttack 双发）；
  // lingshenRebirth 保持命名以匹配 engine.mjs IMMEDIATE_REBIRTH_OPS
  soulRules: [
    { hook: 'onKo', op: 'lingshenRebirth' },
    { hook: 'modifyOutgoing', op: 'lingshenPowerBoost' },
  ],

  // 仅注册 14 项 3311 专属 SideEffect（共享 SE 1756, 2603, 1307, 681, 1065, 1128, 191, 843, 43, 679 留存原批次）
  sideEffects: {
    // 1774 (盛凌): 对手使用攻击技能时自身额外先制+1
    1774: {
      shape: '',
      label: '对手使用攻击技能时自身额外先制+1',
      priority(c) {
        if (c.foeMove && [1, 2].includes(Number(c.foeMove.Category))) {
          c.priorityAdd += 1;
          return true;
        }
        return false;
      },
    },

    // 2611 (盛凌), 2617 (谳世还生, Cat 4 留 after), 2618 (诸魔挽章, Cat 4 留 after): 首效获得 2 层神途之熠
    2611: {
      shape: '',
      label: '本场战斗首次生效时获得2层神途之熠',
      after(c) {
        const st = ensureTraitState(c.self);
        if (st['once:2611']?.a === 1) return false;
        st['once:2611'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
        return gainShentuLayers(c.self, 2, c.log) > 0;
      },
    },
    2617: {
      shape: '',
      label: '本场战斗首次生效时获得2层神途之熠',
      after(c) {
        const st = ensureTraitState(c.self);
        if (st['once:2617']?.a === 1) return false;
        st['once:2617'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
        return gainShentuLayers(c.self, 2, c.log) > 0;
      },
    },
    2618: {
      shape: '',
      label: '本场战斗首次生效时获得2层神途之熠',
      after(c) {
        const st = ensureTraitState(c.self);
        if (st['once:2618']?.a === 1) return false;
        st['once:2618'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
        return gainShentuLayers(c.self, 2, c.log) > 0;
      },
    },

    // 2616 (谳世还生, Cat 4 留 after): 概率异常，未触发则对手 N 回合内属性技能无效
    2616: {
      shape: 'cDt',
      label: '概率异常，未触发则对手N回合内属性技能无效',
      after(c, a, h) {
        if (rollStatusChance(c, a[0]) && putStatus(c, 'foe', eng(a[1]))) return true;
        h.grantTurn(c.self, 2616, a[2], { spec: { op: 'blockStatus', chance: 100, actsOn: 'foe' } });
        h.announceTurn(c, c.target, 2616, a[2]);
        return true;
      },
    },

    // 2615 (谳世还生, Cat 4 留 after): N 回合概率闪避，对手攻击命中时令对手异常
    2615: {
      shape: 'tcD',
      label: 'N回合概率闪避，对手攻击命中时令对手异常',
      after(c, a, h) {
        h.grantTurn(c.self, 2615, a[0], {
          spec: { op: 'evade', dodge: a[1], category: null, on: 'evadeFailed', id: 2615, args: a.slice() },
        });
        h.announceTurn(c, c.self, 2615, a[0]);
        return true;
      },
      trigger(c, a) {
        return putStatus(c, 'foe', eng(a[2]));
      },
    },

    // 2613 (谳世还生, Cat 4 留 after): 回复 1/N 体力，低血翻倍，满血改为回复己方全体固定体力
    2613: {
      shape: 'ffn',
      label: '回复1/N体力，低血翻倍，满血改为回复己方全体固定体力',
      after(c, a, h) {
        if (c.self.hp >= c.self.maxHp) {
          let healedCount = 0;
          const side = c.side ?? c.state?.fighters?.indexOf(c.self);
          const team = side >= 0 ? c.state?.teams?.[side] : null;
          if (Array.isArray(team)) {
            for (const mate of team) {
              if (!mate || mate.hp <= 0) continue;
              const before = mate.hp;
              mate.hp = Math.min(mate.maxHp, mate.hp + a[2]);
              if (mate.hp > before) healedCount++;
            }
          }
          c.log?.(`${c.self.name} 体力已满，改为恢复己方全体 ${a[2]} 点体力${healedCount > 0 ? `（${healedCount} 只队友受益）` : ''}`);
          return true;
        }
        const mult = c.self.hp < c.self.maxHp / a[1] ? 2 : 1;
        const gained = h.skillHeal(c, c.self, Math.floor((c.self.maxHp / a[0]) * mult));
        c.log?.(`${c.self.name} 恢复 ${gained} 点体力`);
        return gained > 0;
      },
    },

    // 2621 (诸魔挽章, Cat 4 留 after): 全属性+N，任一方异常时翻倍并解除自身异常
    2621: {
      shape: 'd',
      label: '全属性+N，任一方异常时翻倍并解除自身异常',
      after(c, a, h) {
        const anyStatus = (c.self.statuses?.length ?? 0) > 0 || (c.target.statuses?.length ?? 0) > 0;
        const mult = anyStatus ? 2 : 1;
        let changed = h.buffAll(c, a[0] * mult, c.self);
        if (anyStatus && c.self.statuses?.length) {
          clearStatuses(c.self, c);
          c.log?.(`${c.self.name} 解除了自身全部异常状态`);
          changed = true;
        }
        return changed;
      },
    },

    // 2614 (众我的凯歌): 造成的攻击伤害不低于 180
    2614: {
      shape: '',
      label: '造成的攻击伤害不低于180',
      hooks: [],
      damageFloor: () => 180,
      apply: () => true,
    },

    // 2612 (众我的凯歌): skillEffect 消除双方能力提升与下降（遵循 blocksClearStatUp / lockStatUp，触发 procStatUpClearedAuras），每消除项附加固定伤害
    2612: {
      shape: 'nn',
      label: '消除双方能力提升与下降，每消除项附加固定伤害',
      skillEffect(c, a, h) {
        let count = 0;
        const selfRes = clearStagesDetailed(c.self, 'both', { ignoreLock: false, trackClearedCount: false });
        count += selfRes.clearedKeys.length;
        const foeUp = clearFoeStatUps(c, c.target);
        count += foeUp.count;
        const foeDown = clearStagesDetailed(c.target, 'down', { ignoreLock: false, trackClearedCount: false });
        count += foeDown.clearedKeys.length;
        if (!count) return false;
        const fixed = Math.floor(count / Math.max(1, a[0])) * a[1];
        const dealt = fixed > 0 ? h.hurt(c, c.target, { fixed }, 'fixed') : 0;
        c.log?.(`消除双方共 ${count} 项能力变化，附加 ${dealt} 点固定伤害`);
        return true;
      },
    },

    // 2620 (众我的凯歌): 击败对手时获得 2 层神途之熠
    2620: {
      shape: '',
      label: '击败对手时获得2层神途之熠',
      after(c) {
        if (!(c.targetHpBefore > 0 && c.target.hp <= 0)) return false;
        return gainShentuLayers(c.self, 2, c.log) > 0;
      },
    },

    // 523 (神诏之救赎): 攻击结束时改变自身能力等级
    523: {
      shape: 'vvvvvv',
      label: '攻击结束时改变自身能力等级',
      after(c, a, h) {
        return h.applyStageVector(c, c.self, a.slice(0, 6));
      },
    },

    // 2610 (神诏之诀别): 储存神途之熠（上限 7 层，受致死伤害获 1 层，由 ON_LETHAL_DAMAGE_MARK 执行）
    2610: {
      shape: '',
      label: '储存神途之熠（上限7层，受致死伤害获1层）',
      hooks: ['power'],
      apply: () => true,
    },

    // 2468 (神诏之诀别, Cat 1): 按历史累计神途之熠层数叠加 7 个前序技能 25% 威力与效果
    // T1 消强 / T6 断回合（含 2x 额外增伤）位于 skillEffect（伤害前），T4 2x 增伤带 { extra: true }
    2468: {
      shape: '',
      label: '按神途之熠层数叠加7个前序技能25%威力与效果',
      priority(c) {
        const layers = shentuHistoryLayers(c.self);
        // 4层 诛魔杀阵 (610 [1]): 遇到天敌时先制+1
        if (layers >= 4 && c.foeCounters === true) {
          c.priorityAdd += 1;
          return true;
        }
        return false;
      },
      power(c) {
        const layers = shentuHistoryLayers(c.self);
        if (layers <= 0) return false;
        let total = 0;
        for (let i = 0; i < Math.min(layers, SHENTU_SKILL_POWERS.length); i++) {
          total += SHENTU_SKILL_POWERS[i] * 0.25;
        }
        c.power = Math.floor(total);
        // 2层 圣世锋芒斩 (609 [7]): 若对手疲惫，技能威力翻倍
        const tiredId = eng(7);
        if (layers >= 2 && tiredId && (c.target?.statuses || []).some((s) => s.id === tiredId)) {
          c.power *= 2;
        }
        return c.power > 0;
      },
      skillEffect(c, _a, h) {
        const layers = shentuHistoryLayers(c.self);
        if (layers <= 0 || !c.target) return false;
        let changed = false;
        // 1层 辟邪斩 (33 []): 消除对手能力提升（伤害前）
        if (layers >= 1 && clearFoeStatUps(c, c.target).changed) {
          c.log?.(`${c.target.name} 的能力提升被清除`);
          changed = true;
        }
        // 6层 王凌盛世 (1124 [2,100]): 消回合成功则下 2 回合额外增伤 100%（伤害前）
        if (layers >= 6 && clearedRound(c)) {
          h.delayedAura(c, 1124, 2, { op: 'outgoingMul', a: 2, attacksOnly: true, extra: true }, c.self);
          changed = true;
        }
        return changed;
      },
      after(c, _a, h) {
        const layers = shentuHistoryLayers(c.self);
        if (layers <= 0) return false;
        const grantImmuneRound = (turns) => {
          c.self.effects = (c.self.effects || []).filter((e) => e.id !== 48);
          const created = c.createRound
            ? c.createRound(48, [turns])
            : { id: 48, kind: 'round', turns, hits: null, shield: null, bind: 'self' };
          c.self.effects.push(created);
          c.log?.(`${c.self.name} 获得 ${turns} 回合免疫异常状态`);
        };
        // 1层 辟邪斩 (48 [2]): 2 回合免疫异常（消强已在 skillEffect 结算）
        if (layers >= 1) {
          grantImmuneRound(2);
        }
        // 3层 神圣领域 (433, 491, 690): 3 回合每回合攻/速/命+1 + 2 回合减伤 50% + 下 3 回合强消封属
        if (layers >= 3) {
          h.skillGate(c, 433, 3, { op: 'stageVec', vec: [1, 0, 0, 0, 1, 1] });
          h.grantTurn(c.self, 491, 2, { spec: { op: 'incoming', kind: 'attack', pct: 50 } });
          h.delayedAura(c, 690, 3, { op: 'onStatUpClearedBlockStatusSkill', blockTurns: 2 }, c.self);
        }
        // 4层 诛魔杀阵 (807, 776): 附加对手上次伤害等额固伤 + 下 2 回合攻击伤害翻倍（extra: true）
        if (layers >= 4) {
          const lastAmt = c.target.lastDamageDealt ?? 0;
          if (lastAmt > 0 && c.target.hp > 0) {
            const n = h.hurt(c, c.target, { fixed: lastAmt }, 'fixed');
            c.log?.(`${c.target.name} 受到对手上次造成伤害等额的固定伤害 ${n} 点`);
          }
          h.delayedAura(c, 776, 2, { op: 'outgoingMul', a: 2, attacksOnly: true, extra: true }, c.self);
        }
        // 5层 光辉审判 (125, 626): 2 回合被攻击伤害上限 250 + 随机 1 项能力+1
        if (layers >= 5) {
          h.grantTurn(c.self, 125, 2, { spec: { op: 'incoming', kind: 'attack', cap: 250 } });
          const [pickedStat] = pickObservedStageKeys(c, c.self, STAT_KEYS, 1, 1);
          if (pickedStat) {
            addStage(c.self, pickedStat, 1);
            c.log?.(`${c.self.name} 的 1 项能力变化 +1`);
          }
        }
        // 6层 王凌盛世 (48 [3]): 3 回合免疫异常（断回合与 2x 额外增伤已在 skillEffect 结算）
        if (layers >= 6) {
          grantImmuneRound(3);
        }
        // 7层 神诏之救赎 (679, 523, 1128): 3 回合禁疗 + 攻击+1 + 击败令对手下 1 次攻击技无效
        if (layers >= 7) {
          h.grantTurn(c.target, 679, 3, { bind: 'foe', spec: { op: 'healBlock' } });
          h.applyStageVector(c, c.self, [1, 0, 0, 0, 0, 0]);
          if (c.targetHpBefore > 0 && c.target.hp <= 0) {
            h.grantTurn(c.self, 1128, null, {
              countBased: true,
              spec: { op: 'blockAttack', chance: 100, actsOn: 'foe', left: 1 },
            });
            c.log?.('击败对手，对方下 1 次攻击技能无效');
          }
        }
        return true;
      },
    },
  },
});

registerSpiritPlugin(shengguangLingshen3311, { replace: true });
