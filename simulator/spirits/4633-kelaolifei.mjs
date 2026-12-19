/**
 * #4633 腐坏幽魔·克劳里菲 (effectIcon:1839) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:1839` / `effectId:2238`）：
 *   记携带的攻击技能面板威力之和为 W（属性技能含第五 28702 威力 0 不计入）。
 *   1. 回合开始时（中切/死切登场当回合即刻生效）：
 *      - 若对手不处于异常状态（含附属类异常）：当回合自身先制 +1，且使用技能后吸取对手 W 点固定体力
 *        （使用级：攻击/属性均触发，被封属/技能无效拦截后仍触发，经 T130511 T33 实机核验）；
 *      - 若对手不处于能力下降状态：令对手速度 -3，且当回合自身受到的技能伤害（攻击+属性）不超过 W 点
 *        （位于通用锁伤、早于护盾与套装判伤，对手免弱不阻断锁伤，次轮若对手仍带弱化则失锁）。
 *   2. 对手使用技能后（攻击/属性均触发，自身受控时仍触发，晚于对手技效时点）：
 *      - 若自身处于能力下降状态：令对手寄生；未触发则恢复自身 200 点体力；
 *      - 若自身处于异常状态：令对手流血；未触发则自身所处异常状态回合数 -1（最多减少至 1）；
 *      - 同时处于能力下降与异常状态时，上述所有未触发补偿翻倍（回 400 / 回合数 -2）。
 * - 专属核心技能 SideEffects（SE #547 归入 `effects/meta-shared.mjs`）：
 *   - 513  (纳垢):     处于烧伤/中毒/冻伤时威力翻倍（条件变威力，含同技 2165 刚转来的异常），命中后解除这些异常（boss 有效）
 *   - 812  (冥腐之沙华): 技效时点快照自身速度正强化段数（晚于 835、早于 433），回合结束时造成 每段 1/4 最大体力百分比伤害
 *   - 1364 (渐溃之心): 随机附加 烧伤/冻伤/中毒/焚烬/冰封/感染 中 2 种异常；未成功触发控制类异常则 2 回合封属（后手 +1 回合）
 *   - 1633 (死寂苏生): 对调双方体力百分比；对调后自身体力百分比高于对手则 100% 令对手沉默
 *   - 1807 (恶妒枯凋): 自身处于能力下降状态时先制 +2
 *   - 1823 (秽灵魅语): 100% 中毒 → 未触发则 100% 感染 → 均未触发则按 6 维能力向量强化自身（防/特攻/特防/命 +1，速 -1）
 *   - 1882 (坏死余芳): 己方下只出战精灵抵挡下 1 次对手攻击伤害，且出战时 100% 寄生
 *   - 1895 (渐溃之心): 吸取对手 300 点固定体力；对手未受到该段固定伤害则 100% 令对手诅咒
 *   - 2116 (冥腐之沙华): 先出手时 2 回合内对手体力恢复效果减少 100%（绑定对手，经 T142135 T16-17 实机核验）
 *   - 2165 (纳垢):     无视免疫将对手全部异常状态转移给自身（保留剩余回合数），每转移 1 项吸取对手 300 点固定体力
 */
import {
  RULE_CHANNELS,
  BATTLE_EVENTS,
  defineSpirit,
  registerSpiritPlugin,
  queryRuleAny,
  ensureTraitState,
  ensureSideStateObj,
  isPvpBattle,
  isApprox,
  getSelf,
  getFoe,
  getRound,
  healSafe,
  effectiveMaxHpOf,
  drainFrom,
} from '../kernel/index.mjs';
import {
  addStage,
  hasStatDown,
  applyChanneledDamage,
} from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { STATUS_DEFS, engineStatusFromClient, applyStatusResult,
  clearStatuses,
} from '../statuses.mjs';

const KELAOLIFEI_ID = 4633;
const eng = (idx) => engineStatusFromClient(idx);

const PARASITE_ID = eng(4);
const BLEED_ID = eng(16);
const BURN_POISON_FROST_IDS = new Set([eng(1), eng(2), eng(5)].filter((x) => x != null));
const SE1364_POOL_IDS = [2, 5, 1, 22, 15, 27].map((c) => eng(c)).filter((x) => x != null);

const moveLookupCache = new WeakMap();

function resolveMoveDef(slot, data) {
  if (!slot) return null;
  if (slot.Category != null && slot.Power != null) return slot;
  const id = slot.id ?? slot.ID;
  if (id == null || !data?.moves) return slot;
  let map = moveLookupCache.get(data);
  if (!map) {
    map = new Map(data.moves.map((m) => [m.ID, m]));
    moveLookupCache.set(data, map);
  }
  return map.get(id) ?? slot;
}

/** 携带的所有攻击技能（物攻/特攻）面板威力之和 W（属性技能含第五 28702 威力 0 不计入）。 */
export function calcKelaolifeiAttackPowerSum(fighter, data = null) {
  if (!fighter?.moves?.length) return 0;
  let total = 0;
  for (const slot of fighter.moves) {
    const mv = resolveMoveDef(slot, data);
    if (!mv) continue;
    const cat = Number(mv.Category);
    if (cat === 1 || cat === 2) {
      total += Math.max(0, Number(mv.Power) || 0);
    }
  }
  return total;
}

function hasKelaolifeiSoul(f) {
  return Boolean(
    f
    && f.monsterId === KELAOLIFEI_ID
    && f.traits?.length > 0
    && (f.soul?.id == null || f.soul.id === 'effectIcon:1839'),
  );
}

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

function nextStateRandom(state) {
  if (state && typeof state.rng === 'number') {
    state.rng = (state.rng + 0x6D2B79F5) >>> 0;
    let t = state.rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  return Math.random();
}

function canDropFoeStat(foe, ctx) {
  if (!foe) return false;
  if (ctx.blocksStatDown?.(foe)) return false;
  if (ctx.blocks?.(foe, 'statDown')) return false;
  if (ctx.canStage?.(foe, -3) === false) return false;
  if ((foe.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && (e.id === 47 || e.spec?.op === 'immuneStatDown'))) {
    return false;
  }
  return true;
}

function triggerKelaolifeiAfterSkillDrain(self, target, ctx) {
  if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
  if (!self || self.hp <= 0 || !target || target.hp <= 0) return false;
  const rec = self.traitState?.['kl:turnStart'];
  const round = getRound(ctx);
  if (!rec || rec.b !== round || rec.noStatus !== 1 || rec.drained === 1 || !(rec.w > 0)) {
    return false;
  }
  rec.drained = 1;
  const { removed, gained } = drainFrom(ctx, target, rec.w, 'fixed');
  ctx.log?.(`${self.name} 魂印触发，吸取 ${target.name} ${removed} 点固定体力并恢复 ${gained} 点体力（W=${rec.w}）`);
  return true;
}

function fighterHasBpfStatus(f) {
  return Boolean(f?.statuses?.some((s) => BURN_POISON_FROST_IDS.has(s.id)));
}

function isStatusBlockedOnSwitchIn(fighter, statusId, state) {
  if (!fighter) return true;
  const query = { fighter, id: statusId, statusId, battle: state, state };
  if (queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, query)) return true;
  if (queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS, query)) return true;
  if ((fighter.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && (e.id === 48 || e.id === 191 || e.spec?.op === 'immuneStatus'))) {
    return true;
  }
  if (Array.isArray(fighter.traits)) {
    for (const tr of fighter.traits) {
      for (const rule of tr?.rules || []) {
        if (rule?.op === 'immuneStatus' || rule?.passive === 'immuneStatus') return true;
      }
    }
  }
  return false;
}

export const kelaolifei4633 = defineSpirit({
  id: KELAOLIFEI_ID,
  slug: 'kelaolifei',
  name: '腐坏幽魔·克劳里菲',
  soulId: 'effectIcon:1839',
  coreMoveIds: [37300, 28700, 28701, 37304, 28702, 37302, 37303, 28699, 37301],
  soulTextIncludes: ['携带的攻击技能威力之和', '则令对手寄生', '则令对手流血'],
  families: ['meta-kelaolifei-1839'],
  assumptions: [
    '腐坏幽魔·克劳里菲（1839，boss 无效）：记携带攻击技面板威力之和为 W；回合开始对手无异常（含附属异常）则当回合先制 +1 且使用技能后（含被封属/无效）吸取 W 固伤体力；对手无能力下降则令对手速度 -3 且当回合自身受技能伤害（攻+属）不超过 W；对手使用技能后（自身受控亦触发）自身有弱化则令对手寄生（未触发回 200），有异常则令对手流血（未触发自身异常回合数 -1 至最低 1），双态同在时未触发补偿翻倍。',
  ],

  state: {
    turn: ['kl:turnStart', 'kl:se812'],
  },

  rules: {
    [RULE_CHANNELS.SKILL_DAMAGE_CAP]: {
      priority: 105,
      fn: ({ defender, channel, ignoreDamageCap, state }) => {
        if (!isPvpBattle(state) || ignoreDamageCap || !hasKelaolifeiSoul(defender)) return null;
        if (channel !== 'attack' && channel !== 'attribute') return null;
        const rec = defender.traitState?.['kl:turnStart'];
        if (!rec || rec.b !== (state?.round ?? 0) || rec.noDown !== 1) return null;
        const cap = Math.max(0, Math.floor(rec.w ?? 0));
        return { cap, label: `${defender.name} 腐坏魂印锁伤（上限 ${cap}）` };
      },
    },

    [RULE_CHANNELS.ON_SKILL_FAILED]: {
      priority: 115,
      fn: ({ self, target, state, ctx, reason }) => {
        if (!isPvpBattle(state) || !hasKelaolifeiSoul(self)) return false;
        if (reason !== 'voided' && reason !== 'miss' && reason !== 'blind') return false;
        return triggerKelaolifeiAfterSkillDrain(self, target, ctx);
      },
    },

    [RULE_CHANNELS.ON_FOE_SKILL_COMPLETE]: {
      priority: 120,
      fn: ({ self, foe, state, ctx }) => {
        if (!isPvpBattle(state) || !hasKelaolifeiSoul(self)) return false;
        if (!self || self.hp <= 0 || !foe || foe.hp <= 0) return false;
        const hasDown = hasStatDown(self);
        const hasStatus = (self.statuses?.length ?? 0) > 0;
        if (!hasDown && !hasStatus) return false;

        const mult = (hasDown && hasStatus) ? 2 : 1;
        const sc = safeStatusCtx(ctx);
        let acted = false;

        if (hasDown) {
          const ok = PARASITE_ID != null && putStatus(sc, 'foe', PARASITE_ID, null);
          if (!ok) {
            const gained = healSafe(sc, self, 200 * mult);
            sc.log(`${self.name} 魂印寄生未触发，恢复 ${gained} 点体力`);
          }
          acted = true;
        }

        if (hasStatus) {
          const ok = BLEED_ID != null && putStatus(sc, 'foe', BLEED_ID, null);
          if (!ok && self.statuses?.length) {
            let reduced = 0;
            for (const st of self.statuses) {
              if (typeof st.turns === 'number' && st.turns > 1) {
                const next = Math.max(1, st.turns - mult);
                if (next < st.turns) {
                  st.turns = next;
                  reduced++;
                }
              }
            }
            if (reduced > 0) {
              sc.log(`${self.name} 魂印流血未触发，自身异常状态回合数 -${mult}（最低保留 1）`);
            }
          }
          acted = true;
        }

        return acted;
      },
    },
  },

  events: {
    [BATTLE_EVENTS.SWITCH_IN]: {
      priority: 95,
      fn: (event, ctx) => {
        const { fighter, side, foe } = event.payload || {};
        const state = ctx?.state;
        if (!state || !fighter || fighter.hp <= 0 || side == null || side < 0 || side > 1) return;
        const ss = state.sideState?.[side];
        const pending = ss?.klPending1882;
        if (!pending) return;
        delete ss.klPending1882;
        if ((state.boss ?? 0) !== 0) return;

        const hits = Math.max(1, Number(pending.hits) || 1);
        fighter.attackDamageImmuneHits = (fighter.attackDamageImmuneHits ?? 0) + hits;
        ctx.log?.(`${fighter.name} 继承「坏死余芳」，获得抵挡下 ${hits} 次对手攻击伤害`);

        const sid = eng(pending.statusClientId);
        if (sid != null) {
          const rand = () => nextStateRandom(state);
          const rollOk = (pending.chance ?? 100) >= 100 || rand() * 100 < pending.chance;
          if (rollOk) {
            if (isStatusBlockedOnSwitchIn(fighter, sid, state)) {
              ctx.log?.(`${fighter.name} 免疫异常，坏死余芳的${STATUS_DEFS[sid]?.name ?? '异常'}未生效`);
            } else {
              applyStatusResult(fighter, sid, null, ctx.log ?? (() => {}), foe ?? fighter, rand);
            }
          }
        }
      },
    },
  },

  timings: {
    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || self.hp <= 0 || foe.hp <= 0) return false;

      const round = getRound(ctx);
      const w = calcKelaolifeiAttackPowerSum(self, ctx.data ?? ctx.state?.data ?? null);
      const foeNoStatus = (foe.statuses?.length ?? 0) === 0;
      const foeNoDown = !hasStatDown(foe);

      const ts = ensureTraitState(self);
      ts['kl:turnStart'] = {
        k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0,
        noStatus: foeNoStatus ? 1 : 0,
        noDown: foeNoDown ? 1 : 0,
        w,
        drained: 0,
      };

      if (foeNoDown && canDropFoeStat(foe, ctx)) {
        const before = foe.stages?.spd ?? 0;
        const after = addStage(foe, 'spd', -3);
        if (after < before) {
          ctx.log?.(`${self.name} 魂印触发，${foe.name} 速度等级变为 ${after}`);
        }
      }
      return foeNoStatus || foeNoDown;
    },

    priority: {
      approx: true,
      fn(ctx) {
        if (!isPvpBattle(ctx)) return false;
        const self = getSelf(ctx);
        const foe = getFoe(ctx);
        if (!self || self.hp <= 0) return false;
        const round = getRound(ctx);
        const rec = self.traitState?.['kl:turnStart'];
        if (!isApprox(ctx) && rec && rec.b === round) {
          if (rec.noStatus === 1) {
            ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
            return true;
          }
          return false;
        }
        if (foe && foe.hp > 0 && (foe.statuses?.length ?? 0) === 0) {
          ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
          return true;
        }
        return false;
      },
    },

    afterSkill(ctx) {
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      return triggerKelaolifeiAfterSkillDrain(self, foe, ctx);
    },
  },

  sideEffects: {
    // 513 (纳垢): 处在烧伤、中毒、冻伤状态时威力翻倍，命中后解除这些异常状态 (boss 有效)
    513: {
      shape: '',
      label: '烧毒冻变威力翻倍并解除',
      power(c) {
        const selfHas = fighterHasBpfStatus(c.self);
        const transferredSoon = !selfHas
          && Boolean((c.move?.SideEffect || []).includes(2165))
          && (c.state?.boss ?? 0) === 0
          && fighterHasBpfStatus(c.target);
        if (!selfHas && !transferredSoon) return false;
        c.power = Math.floor((c.power ?? c.move?.Power ?? 0) * 2);
        return true;
      },
      after(c) {
        if (!c.self?.statuses?.length) return false;
        const before = c.self.statuses.length;
        c.self.statuses = c.self.statuses.filter((s) => !BURN_POISON_FROST_IDS.has(s.id));
        if (c.self.statuses.length < before) {
          c.log?.(`${c.self.name} 解除了自身的烧伤/中毒/冻伤状态`);
          return true;
        }
        return false;
      },
    },

    // 812 (冥腐之沙华): 自身速度能力每提升 1 段，则回合结束时减少对手 1/{0} 最大体力（技效时快照段数 → 回合末百分比伤害）
    812: {
      shape: 'f',
      label: '速度段数回合末百分比削血',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.hp <= 0) return false;
        const spdStages = Math.max(0, Number(c.self.stages?.spd ?? 0));
        if (spdStages <= 0) return false;
        const ts = ensureTraitState(c.self);
        ts['kl:se812'] = {
          k: 'mark', a: 1, p: 0, l: spdStages, b: getRound(c), e: Math.max(1, Number(a[0]) || 4),
        };
        return true;
      },
      turnEnd(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.hp <= 0 || !c.target || c.target.hp <= 0) return false;
        const rec = c.self.traitState?.['kl:se812'];
        if (!rec || rec.a !== 1 || rec.b !== getRound(c) || !(rec.l > 0)) return false;
        rec.a = 0;
        const frac = Math.max(1, Number(rec.e || a[0]) || 4);
        const raw = Math.floor(effectiveMaxHpOf(c.target) / frac) * rec.l;
        if (!(raw > 0)) return false;
        const dealt = applyChanneledDamage(c, c.target, raw, 'percent');
        c.log?.(`${c.self.name} 冥腐之沙华（快照速度 +${rec.l}）回合末造成 ${dealt} 点百分比伤害`);
        return dealt > 0;
      },
    },

    // 1364 (渐溃之心): 随机附加烧伤/冻伤/中毒/焚烬/冰封/感染中 2 种异常；未触发控制类异常则 2 回合封属（后手 +1 回合）
    1364: {
      shape: '',
      label: '随机2异常或封属',
      after(c, _a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target || c.target.hp <= 0) return false;
        const sc = safeStatusCtx(c);
        const pool = [...SE1364_POOL_IDS];
        const picked = [];
        for (let k = 0; k < 2 && pool.length > 0; k++) {
          const idx = Math.floor(sc.random() * pool.length);
          picked.push(pool.splice(idx, 1)[0]);
        }
        let controlTriggered = false;
        for (const sid of picked) {
          const ok = putStatus(sc, 'foe', sid, null);
          if (ok && STATUS_DEFS[sid]?.control) controlTriggered = true;
        }
        if (!controlTriggered) {
          const turns = c.movedFirst === false ? 3 : 2;
          h.grantTurn(c.self, 1364, turns, { spec: { op: 'blockStatus', chance: 100, actsOn: 'foe' } });
          h.announceTurn(c, c.target, 1364, turns);
        }
        return true;
      },
    },

    // 1633 (死寂苏生): 对调双方体力百分比；自身体力百分比高于对手时 {0}% 令对手 {1} (沉默)
    1633: {
      shape: 'cD',
      label: '体力百分比对调与高血沉默',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.hp <= 0 || !c.target || c.target.hp <= 0) return false;
        const selfMax = Math.max(1, effectiveMaxHpOf(c.self));
        const foeMax = Math.max(1, effectiveMaxHpOf(c.target));
        const selfRatio = c.self.hp / selfMax;
        const foeRatio = c.target.hp / foeMax;
        const foeSide = c.state?.fighters?.indexOf(c.target) ?? (c.side === 0 ? 1 : (c.side === 1 ? 0 : -1));
        const foeRewriteBlocked = foeSide >= 0 && queryRuleAny(RULE_CHANNELS.BLOCKS_DIRECT_HP_REWRITE, {
          state: c.state, targetSide: foeSide, target: c.target, source: c.self, log: c.log,
        });
        c.self.hp = Math.max(1, Math.min(selfMax, Math.round(selfMax * foeRatio)));
        if (!foeRewriteBlocked) {
          c.target.hp = Math.max(1, Math.min(foeMax, Math.round(foeMax * selfRatio)));
          c.log?.(`${c.self.name} 与 ${c.target.name} 对调了体力百分比`);
        }

        if (c.self.hp / selfMax > c.target.hp / foeMax) {
          const sid = eng(a[1]);
          const sc = safeStatusCtx(c);
          if (sid != null && rollStatusChance(sc, a[0], { statusId: sid })) {
            putStatus(sc, 'foe', sid, null);
          }
        }
        return true;
      },
    },

    // 1807 (恶妒枯凋): 自身处于能力下降状态时先制 +2
    1807: {
      shape: '',
      hooks: ['priority'],
      label: '自身弱化时先制+2',
      apply(c) {
        if ((c.state?.boss ?? 0) !== 0 || !hasStatDown(c.self)) return false;
        c.priorityAdd = (c.priorityAdd ?? 0) + 2;
        return true;
      },
    },

    // 1823 (秽灵魅语): [100, 1, 100, 27, 0, 0, 1, 1, 1, -1, 1]
    // {0}%令对手{1}，未触发则{2}%令对手{3}，均未触发则按 6 项向量调整目标(0=自身/1=对手)能力等级
    1823: {
      shape: 'cDcDbvvvvvv',
      label: '递进附异常或自身强化',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target || c.target.hp <= 0) return false;
        const sc = safeStatusCtx(c);
        const s1 = eng(a[1]);
        if (s1 != null && rollStatusChance(sc, a[0], { statusId: s1 }) && putStatus(sc, 'foe', s1, null)) {
          return true;
        }
        const s2 = eng(a[3]);
        if (s2 != null && rollStatusChance(sc, a[2], { statusId: s2 }) && putStatus(sc, 'foe', s2, null)) {
          return true;
        }
        const target = a[4] === 0 ? c.self : c.target;
        return h.applyStageVector(c, target, a.slice(5, 11));
      },
    },

    // 1882 (坏死余芳): 令己方下只出战精灵抵挡下 {0} 次对手攻击，且出战时 {1}% {2}(寄生)
    1882: {
      shape: 'ncD',
      label: '接班挡伤与出战寄生',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || !c.state) return false;
        const side = c.side ?? c.state.fighters?.indexOf(c.self) ?? -1;
        if (side < 0 || side > 1) return false;
        const ss = ensureSideStateObj(c.state, side);
        ss.klPending1882 = {
          hits: Math.max(1, Number(a[0]) || 1),
          chance: Number(a[1]) || 100,
          statusClientId: Number(a[2]),
        };
        c.log?.(`${c.self.name} 施放坏死余芳，己方下只出战精灵将获得 ${ss.klPending1882.hits} 次攻击挡伤并触发异常判定`);
        return true;
      },
    },

    // 1895 (渐溃之心): 吸取对手 {0} 点固定体力；未受到该段固伤则 {1}% 令对手 {2}(诅咒)
    1895: {
      shape: 'ncD',
      label: '固伤吸血或附诅咒',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target || c.target.hp <= 0) return false;
        const { removed, gained } = h.skillDrain(c, c.target, a[0], 'fixed');
        c.log?.(`${c.self.name} 渐溃之心吸取 ${c.target.name} ${removed} 点固定体力并恢复 ${gained} 点体力`);
        if (removed <= 0 && c.target.hp > 0) {
          const sid = eng(a[2]);
          const sc = safeStatusCtx(c);
          if (sid != null && rollStatusChance(sc, a[1], { statusId: sid })) {
            putStatus(sc, 'foe', sid, null);
          }
        }
        return true;
      },
    },

    // 2116 (冥腐之沙华): 先出手时 {0} 回合内对手体力恢复效果减少 {1}%（绑定对手）
    2116: {
      shape: 'tp',
      label: '先手绑敌减疗',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || c.movedFirst !== true || !c.target || c.target.hp <= 0) return false;
        h.grantTurn(c.target, 2116, a[0], { bind: 'foe', spec: { op: 'healReduce', pct: a[1] } });
        h.announceTurn(c, c.target, 2116, a[0]);
        return true;
      },
    },

    // 2165 (纳垢): 无视免疫将对手全部异常状态转移至自身，每转移 1 项吸取对手 {0} 点固定体力
    2165: {
      shape: 'n',
      label: '转移敌方全部异常并吸血',
      skillEffect(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.hp <= 0 || !c.target || c.target.hp <= 0) return false;
        const srcList = Array.isArray(c.target.statuses) ? [...c.target.statuses] : [];
        if (!srcList.length) return false;
        clearStatuses(c.target, c);
        c.self.statuses ??= [];
        for (const st of srcList) {
          const ex = c.self.statuses.find((s) => s.id === st.id);
          if (ex) {
            if (typeof st.turns === 'number') {
              ex.turns = typeof ex.turns === 'number' ? Math.max(ex.turns, st.turns) : st.turns;
            }
            if (typeof st.layers === 'number') {
              ex.layers = Math.max(ex.layers ?? 0, st.layers);
            }
          } else {
            c.self.statuses.push({ ...st });
          }
        }
        const amt = a[0] * srcList.length;
        const { removed, gained } = h.skillDrain(c, c.target, amt, 'fixed');
        c.log?.(`${c.self.name} 转移了 ${c.target.name} 的 ${srcList.length} 项异常状态，吸取 ${removed} 点体力并恢复 ${gained} 点体力`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(kelaolifei4633);
