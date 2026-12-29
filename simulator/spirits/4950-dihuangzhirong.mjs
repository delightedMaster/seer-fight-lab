/**
 * Single-File Spirit Plugin: #4950 帝皇之戎 (effectIcon:2149)
 *
 * Self-contained module owning 4950's:
 *   - Soul text matching (`帝皇之钺` & `帝皇之御`) & timing hooks:
 *     · S1:   战斗开始按是否首发分配主副位（首发 钺主+100攻 / 御副；非首发 御主+100速 / 钺副）；
 *             主位首次阵亡时副位满血接管并置副位空缺 (`dihuang:subDead`)
 *     · S2-1: 帝皇之钺主位：+100 攻、攻击技能先制 +1、伤害通用增伤 +50%
 *     · S2-2: 帝皇之钺副位（御主且副位非空）：经 `BATTLE_EVENTS.DAMAGE_COMMITTED` 统计全部混合伤害
 *             （红伤 / 固伤 / 百分比伤 / 真伤 / 直伤，含讨 50% 粉伤、SE#1647 吸血/300 真伤、御主反真伤、真伤宝石），
 *             回合结束每满 300 令对手随机进入 1 种非限制类控制异常（11 种全池）
 *     · S3-1: 帝皇之御主位：+100 速、受攻击伤害后附加伤害值 100% 真实伤害
 *     · S3-2: 帝皇之御副位（钺主且副位非空）：登场用 `clearStatuses(..., { preserveAffiliated: true })`
 *             解除双方非附属类异常（触发 `resolveStatusEnd`）、挂带 `origin: 'soul'` 的 2 回合免异常与 2 回合先制 +2
 *     · S4-1: 副位非空门控（`!isSubDead`）：免疫致命一击伤害（`INTERCEPT_ATTACK_BLOCK`）、
 *             无视对手护盾（`IGNORE_SHIELD_OUTGOING` + `modifyOutgoing`）、攻击命中后挂对手「讨」
 *     · S4-2: 「讨」(`effectDes:577`) & 「连诛」(`effectDes:578`)：
 *             对讨持有者 0 攻伤触发 50% 百分比伤；讨成为己方场下目标获连诛（`ON_BENCH_TARGET_REACTION` + `specOps.dihuangTao`）；
 *             攻击后场下连诛受 1/8 最大体力真伤；4950 在场时场上连诛无法回血（`BLOCKS_HEAL` + `BLOCKS_SKILL_HEAL`）
 *     · S4-3: 星皇体系联动（副位非空门控）：星皇之佑免疫异常与能力下降、星皇之赐效果翻倍（1/4 最大体力）；
 *             `ON_PRE_SKILL_AURA` 承接 `starEmperorJoined` 支援与无魂印 4950 兜底
 *   - Cross-spirit rules:
 *     `BLOCKS_STATUS`, `BLOCKS_STAT_DOWN`, `BLOCKS_HEAL`, `BLOCKS_SKILL_HEAL`,
 *     `ON_BENCH_TARGET_REACTION`, `ON_PRE_SKILL_AURA`, `FREE_PP_SLOT`,
 *     `INTERCEPT_ATTACK_BLOCK`, `IGNORE_SHIELD_OUTGOING`
 *   - Exclusive skill SideEffects (12 ONLY; shared `663/1054/1207/1647/2533` stay in `effects/meta-batch3b.mjs`):
 *     `1343, 1616, 2580, 2581, 2582, 2583, 2584, 2585, 2586, 2587, 2588, 2589`
 */
import {
  RULE_CHANNELS,
  BATTLE_EVENTS,
  SPEC_OP_PHASES,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  isPvpBattle,
  isApprox,
  hasTraitOp,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  clearFoeStatUps,
} from '../effects/ops.mjs';
import { isOffFieldTargetBlocked } from '../effects/spec-op-handlers.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { grantImmuneStatusCharges } from '../effects/meta-batch1.mjs';
import {
  STATUS_DEFS,
  applyStatusResult,
  clearStatuses,
} from '../statuses.mjs';

const DIHUANG_ID = 4950;
const STAR_EMPEROR_ID = 3291; // 瀚宇星皇（魂印 622：星皇之赐 / 星皇之佑）
const FIFTH_MOVE_ID = 38568;  // 群辰·万煌戎行（SE#2582 不受 PP 限制）

// 全部非限制类控制异常（11 种：麻痹、疲惫、害怕、睡眠、石化、感染、冰封、焚烬、诅咒、空定、神游）
const NON_RESTRICTED_CTRL_IDS = Object.freeze(
  Object.entries(STATUS_DEFS)
    .filter(([, def]) => def?.control && !def?.restricted)
    .map(([id]) => Number(id)),
);

export const DIHUANG_2149_ASSUMPTION =
  '帝皇之戎（2149）：战斗开始时首发精灵主位帝皇之钺（+100攻、攻击先制+1、增伤50%；副位御登场解非附属异常+2回合魂印免控+2先制），非首发主位帝皇之御（+100速、受攻反100%真伤；副位钺累计 300 混伤回合末随机非限制控制）；副位非空免疫致命一击伤害、无视护盾并挂「讨」（场下精灵以讨持有者为目标时获连诛；连诛场下受 1/8 真伤、在场无法回血）；己方瀚宇星皇的星皇之佑只指定自身且不减回合、星皇之赐翻倍。';

// =================== 帝皇之戎 Helpers ===================

function sideOf(ctx) {
  return ctx.side ?? ctx.state?.fighters?.indexOf(ctx.self) ?? -1;
}

function teamOf(state, side, fallback) {
  if (side >= 0 && Array.isArray(state?.teams?.[side])) return state.teams[side];
  return fallback ? [fallback] : [];
}

function isSubDead(f) {
  return f?.traitState?.['dihuang:subDead']?.a === 1;
}

function hasDihuangSoul(f) {
  if (!f || f.monsterId !== DIHUANG_ID) return false;
  return hasTraitOp(f, `spirit:${DIHUANG_ID}:onEntry`)
    || hasTraitOp(f, 'dihuangEntry')
    || Boolean(f.traits?.length > 0 && (f.soul?.id == null || f.soul.id === 'effectIcon:2149'));
}

/** 帝皇之戎主位：0 = 帝皇之钺（攻击主位），1 = 帝皇之御（速度/防御主位）。 */
export function dihuangRole(f) {
  return f?.traitState?.['dihuang:role']?.n === 1 ? 1 : 0;
}

export function hasTao(f) {
  return (f?.effects || []).some(
    (e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'dihuangTao',
  );
}

export function lianzhuLayers(f) {
  return Math.max(0, f?.traitState?.['counter:lianzhu']?.n ?? 0);
}

export function gainLianzhu(target, delta = 1, log = null) {
  if (!target || !(delta > 0)) return 0;
  const st = ensureTraitState(target);
  const rec = st['counter:lianzhu'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  rec.n += delta;
  st['counter:lianzhu'] = rec;
  log?.(`${target.name} 获得 ${delta} 层「连诛」（当前 ${rec.n} 层）`);
  return rec.n;
}

/** 己方是否拥有瀚宇星皇（出战背包内的 3291，或 2584 击败对手后作为额外精灵加入）。 */
export function dihuangHasStarEmperor(state, side, self) {
  if (self?.traitState?.['dihuang:starEmperorJoined']?.a === 1) return true;
  return teamOf(state, side, self).some(
    (m) => m && m !== self && !m.vanished && m.monsterId === STAR_EMPEROR_ID,
  );
}

/** 2584 瀚宇星皇支援：挂载常驻「星皇之佑」（免疫异常与能力下降，受帝皇之戎魂印保护回合不减）。 */
export function applyStarEmperorBlessings(fighter, log = null) {
  if (!fighter || fighter.hp <= 0) return false;
  fighter.effects ??= [];
  if (!fighter.effects.some((e) => e.id === 48 && e.turns == null && e.origin === 'soul')) {
    fighter.effects.push({
      id: 48, kind: 'round', turns: null, hits: null, shield: null, bind: 'self', origin: 'soul',
    });
  }
  if (!fighter.effects.some((e) => e.spec?.op === 'statDownImmune' && e.turns == null)) {
    fighter.effects.push({
      id: 47, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: { op: 'statDownImmune' },
    });
  }
  log?.(`${fighter.name} 获得「星皇之佑」（免疫异常与能力下降）`);
  return true;
}

/** 讨（effectDes 577）：讨的持有者成为其己方场下精灵的效果目标时，该场下精灵获得 1 层连诛。 */
export function dihuangTaoBenchTarget(state, side, source, log = null) {
  if (!state?.fighters || !isPvpBattle(state) || side < 0 || isOffFieldTargetBlocked(state)) return 0;
  const holder = state.fighters[side];
  if (!holder || !hasTao(holder)) return 0;
  const team = teamOf(state, side, null);
  const sources = typeof source === 'number' ? team.filter((m) => m && m.monsterId === source) : [source];
  let n = 0;
  for (const m of sources) {
    if (!m || m === holder || m.hp <= 0 || !team.includes(m)) continue;
    const st = ensureTraitState(m);
    const rec = st['counter:lianzhu'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
    rec.n += 1;
    st['counter:lianzhu'] = rec;
    log?.(`${holder.name} 持有「讨」并成为场下 ${m.name} 的效果目标，${m.name} 获得 1 层「连诛」（当前 ${rec.n} 层）`);
    n++;
  }
  return n;
}

/** 回合末检查持有「讨」的在场精灵是否正受己方场下被动支援，为对应场下精灵附加 1 层连诛。 */
export function triggerTaoBenchLianzhu(state, activeVictim, log = null) {
  if (!state?.teams || !activeVictim || !hasTao(activeVictim) || isOffFieldTargetBlocked(state)) return 0;
  const side = state.fighters?.indexOf(activeVictim) ?? -1;
  if (side < 0) return 0;
  const act = state.active?.[side];
  const ss = state.sideState?.[side];
  let granted = 0;
  for (let k = 0; k < state.teams[side].length; k++) {
    if (k === act) continue;
    const m = state.teams[side][k];
    if (!m) continue;
    const targetsActive = (m.monsterId === 4643 && ss?.starKeeper?.active && (ss.starKeeper.energy ?? 0) > 0)
      || (m.hp > 0 && m.monsterId === STAR_EMPEROR_ID)
      || (m.hp > 0 && m.monsterId === 3516 && (m.traitState?.['counter:fengxie']?.n ?? 0) > 0)
      || (m.hp > 0 && m.monsterId === 13311)
      || (m.hp > 0 && m._targetedActiveRound === (state.round ?? 0));
    if (targetsActive) {
      gainLianzhu(m, 1, log);
      granted += 1;
    }
  }
  return granted;
}

/** 连诛（effectDes 578）：帝皇之戎在场时，位于场上的连诛持有者无法恢复体力。 */
export function lianzhuBlocksHeal(state, f) {
  if (!state?.fighters || !isPvpBattle(state) || lianzhuLayers(f) <= 0) return false;
  const idx = state.fighters.indexOf(f);
  if (idx < 0) return false;
  const foe = state.fighters[1 - idx];
  return Boolean(foe && foe.monsterId === DIHUANG_ID && foe.hp > 0 && foe.traits?.length);
}

function lianzhuBlocksSkillHeal(state, f) {
  if (!state?.fighters || !isPvpBattle(state) || lianzhuLayers(f) <= 0) return false;
  return state.fighters.some((foe) => foe && foe !== f && foe.hp > 0 && foe.monsterId === DIHUANG_ID);
}

function dihuangBlocks(holder, kind) {
  if (!holder?.traitState || holder.monsterId !== DIHUANG_ID) return false;
  // 副位空缺时星皇之佑护持失效
  if (isSubDead(holder)) return false;
  return holder.traitState['dihuang:xhYou']?.a === 1 && (kind === 'status' || kind === 'statDown');
}

function dihuangAssignRole(ctx, isLead) {
  const st = ensureTraitState(ctx.self);
  if (st['dihuang:role']) return false;
  // 首发 -> 帝皇之钺主位(0, +100 攻)；非首发 -> 帝皇之御主位(1, +100 速)；另一方担任副位
  const role = isLead ? 0 : 1;
  st['dihuang:role'] = { k: 'counter', a: 1, p: 100, l: 0, b: 0, e: 0, n: role };
  if (role === 0) ctx.self.stats.atk += 100;
  else ctx.self.stats.spd += 100;
  ctx.log?.(`${ctx.self.name} ${isLead ? '为首发精灵' : '不为首发精灵'}，主位担任「${role === 0 ? '帝皇之钺' : '帝皇之御'}」，副位担任「${role === 0 ? '帝皇之御' : '帝皇之钺'}」`);
  return true;
}

function swapRole(fighter, log = null) {
  const st = ensureTraitState(fighter);
  const prevRec = st['dihuang:role'];
  const prevRole = dihuangRole(fighter);
  const nextRole = prevRole === 0 ? 1 : 0;
  const bonus = prevRec?.p ?? 0;
  if (bonus > 0) {
    if (prevRole === 0) {
      fighter.stats.atk = Math.max(1, (fighter.stats.atk ?? 0) - bonus);
      fighter.stats.spd = (fighter.stats.spd ?? 0) + bonus;
    } else {
      fighter.stats.spd = Math.max(1, (fighter.stats.spd ?? 0) - bonus);
      fighter.stats.atk = (fighter.stats.atk ?? 0) + bonus;
    }
  }
  st['dihuang:role'] = { k: 'counter', a: 1, p: bonus, l: 0, b: 0, e: 0, n: nextRole };
  log?.(`${fighter.name} 切换主位为「${nextRole === 0 ? '帝皇之钺' : '帝皇之御'}」`);
  return nextRole;
}

/**
 * 实盘/MCTS 克隆体同步 `lf.traitState['dihuang:role']` 后对齐 +100 攻/速面板：
 * `createBattle()` 启动时会按开局首发与否给 `sf.stats` 加上初始主位的 +100（钺+攻 / 御+速），
 * 当后续回放/复活把 `dihuang:role` 切到另一角色时，必须把这 +100 从旧主位挪到新主位。
 */
export function reconcileDihuangRoleStats(fighter, prevRoleRec) {
  if (!fighter || fighter.monsterId !== DIHUANG_ID || !fighter.stats) return false;
  const nextRec = fighter.traitState?.['dihuang:role'];
  if (!prevRoleRec || !nextRec) return false;
  const prevRole = prevRoleRec.n === 1 ? 1 : 0;
  const nextRole = nextRec.n === 1 ? 1 : 0;
  if (prevRole === nextRole) return false;
  const bonus = Number(prevRoleRec.p ?? nextRec.p ?? 100);
  if (!(bonus > 0)) return false;
  if (prevRole === 0) {
    fighter.stats.atk = Math.max(1, (fighter.stats.atk ?? 0) - bonus);
    fighter.stats.spd = (fighter.stats.spd ?? 0) + bonus;
  } else {
    fighter.stats.spd = Math.max(1, (fighter.stats.spd ?? 0) - bonus);
    fighter.stats.atk = (fighter.stats.atk ?? 0) + bonus;
  }
  return true;
}

// =================== 单文件插件注册 ===================

export const dihuangzhirong4950 = defineSpirit({
  id: DIHUANG_ID,
  slug: 'dihuangzhirong',
  name: '帝皇之戎',
  soulId: 'effectIcon:2149',
  coreMoveIds: [38568, 38567, 38566, 29467, 29466],
  soulTextIncludes: ['帝皇之钺', '帝皇之御'],
  families: ['meta-dihuang-2149'],
  assumptions: [DIHUANG_2149_ASSUMPTION],

  // 注意：dihuang:role / subDead / entries / xhYou / starEmperorJoined 及 counter:lianzhu 均为跨切换持久状态，不可入 state.stay；
  // dihuang:dmgAcc 依 2026.11.20 官方修复 #5 离场/阵亡清零，纳入 state.stay。
  state: {
    stay: ['dihuang:dmgAcc'],
  },

  observe(f, _ctx, out) {
    const role = dihuangRole(f);
    const subDead = isSubDead(f);
    out.reviveAvailable = subDead ? 0 : 1;
    out.reflectActive = role === 1 ? 1 : 0;
    const acc = f.traitState?.['dihuang:dmgAcc']?.n ?? 0;
    out.storedCounterDmg = (role === 1 && !subDead && acc > 0) ? Math.min(1, acc / 300) : 0;
    out.s0 = role === 1 ? 1 : -1;
    out.s1 = subDead ? 1 : 0;
    out.s2 = Math.min(1, (f.traitState?.['dihuang:entries']?.n ?? 0) * 0.25);
    out.s3 = f.traitState?.['dihuang:xhYou']?.a === 1 ? 1 : 0;
  },

  previewMoveDamage(self, target, moveMeta, _ctx, prevOut) {
    if (moveMeta?.id === 38567 && dihuangRole(self) === 1) {
      const pctRes = target?.resistance?.percentPct ?? 35;
      const pink = hasTao(target) ? Math.floor((target?.maxHp ?? 0) * 0.5 * (1 - pctRes / 100)) : 0;
      prevOut.dmg = pink;
      prevOut.afterShield = pink;
      return true;
    }
    return false;
  },

  rules: {
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 30,
      fn: ({ fighter, battle }) => isPvpBattle(battle) && dihuangBlocks(fighter, 'status'),
    },
    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 40,
      fn: ({ fighter, battle }) => isPvpBattle(battle) && dihuangBlocks(fighter, 'statDown'),
    },
    [RULE_CHANNELS.BLOCKS_HEAL]: {
      priority: 10,
      fn: ({ fighter, state }) => lianzhuBlocksHeal(state, fighter),
    },
    [RULE_CHANNELS.BLOCKS_SKILL_HEAL]: {
      priority: 10,
      fn: ({ fighter, ctx }) => lianzhuBlocksSkillHeal(ctx?.state, fighter),
    },
    [RULE_CHANNELS.ON_BENCH_TARGET_REACTION]: {
      priority: 10,
      fn: ({ state, targetSide, sourceMonsterId, log }) =>
        dihuangTaoBenchTarget(state, targetSide, sourceMonsterId, log) > 0,
    },
    [RULE_CHANNELS.ON_PRE_SKILL_AURA]: {
      priority: 10,
      fn: ({ fighter, ctx, skillHeal }) => {
        if (!fighter || fighter.hp <= 0) return false;
        let handled = false;
        // 2584 瀚宇星皇支援：常驻星皇之佑（幂等补齐）；行动后星皇之赐在有魂印 4950 上由 afterSkill 结算，此处仅作无魂印兜底防双倍回血
        if (fighter.traitState?.['dihuang:starEmperorJoined']?.a === 1) {
          applyStarEmperorBlessings(fighter, null);
          if (!(fighter.monsterId === DIHUANG_ID && fighter.traits?.length)) {
            const frac = fighter.monsterId === DIHUANG_ID ? 4 : 8;
            const g = skillHeal(ctx, fighter, Math.floor(fighter.maxHp / frac));
            if (g > 0) ctx.log?.(`${fighter.name} 触发「星皇之赐」（瀚宇星皇支援），恢复 ${g} 点体力`);
            handled = true;
          }
        }
        // 无魂印 4950 连诛场下 1/8 真伤兜底
        if (fighter.monsterId === DIHUANG_ID && !fighter.traits?.length && [1, 2].includes(Number(ctx?.move?.Category)) && ctx?.state?.teams) {
          const foeSide = ctx.state.fighters?.indexOf(ctx.target) ?? -1;
          if (foeSide >= 0) {
            const act = ctx.state.active?.[foeSide];
            for (let k = 0; k < ctx.state.teams[foeSide].length; k++) {
              const m = ctx.state.teams[foeSide][k];
              if (k !== act && m && m.hp > 0 && lianzhuLayers(m) > 0) {
                const dmg = Math.max(1, Math.floor(m.maxHp / 8));
                m.hp = Math.max(0, m.hp - dmg);
                ctx.log?.(`${m.name}（场下·连诛）受到 ${fighter.name} 攻击波及，承受 ${dmg} 点真实伤害`);
                handled = true;
              }
            }
          }
        }
        return handled;
      },
    },
    [RULE_CHANNELS.FREE_PP_SLOT]: {
      priority: 10,
      fn: ({ slot }) => slot?.id === FIFTH_MOVE_ID,
    },
    // S4-1: 副位非空时免疫致命一击伤害（规范挡伤时点，修复原 immuneFoeCrit 漏判 subDead 的偏差）
    [RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK]: {
      priority: 20,
      fn: ({ target, amount, state, crit, log }) => {
        if (!isPvpBattle(state) || !crit || !(amount > 0)) return false;
        if (!hasDihuangSoul(target) || isSubDead(target)) return false;
        log?.(`${target.name}（副位非空）免疫致命一击伤害`);
        return true;
      },
    },
    // S4-1: 副位非空时攻击无视对手护盾
    [RULE_CHANNELS.IGNORE_SHIELD_OUTGOING]: {
      priority: 20,
      fn: ({ attacker, state }) => isPvpBattle(state) && hasDihuangSoul(attacker) && !isSubDead(attacker),
    },
    // Observed-replay probe: 4950 两命（红伤或粉/固/真伤致死主位，副位即时接管并回满血 maxHp）
    [RULE_CHANNELS.OBSERVED_LETHAL_PROBE]: {
      priority: 20,
      fn: ({ target, dealt, targetHpBefore, targetHpAfter }) => {
        if (target?.monsterId !== DIHUANG_ID) return false;
        if (isSubDead(target)) return false;
        if (!(targetHpBefore > 0) || targetHpAfter == null || targetHpAfter < target.maxHp) return false;
        const redLethal = dealt > 0
          && (target.shield ?? 0) < dealt
          && dealt >= Math.floor(targetHpBefore * 0.5);
        // 暴击被副位免伤(damage=0)但随后粉伤/固伤/真伤击杀主位时，HP 会从低血量直接回满至 maxHp；
        // 需排除 SE#1343 convertAttackDamage（将受击伤害转化为体力恢复）的伪回满。
        const hasConvertDmg = (target.effects || []).some((e) => e?.spec?.op === 'convertAttackDamage');
        const pinkOrTrueLethal = !hasConvertDmg
          && targetHpBefore < target.maxHp
          && (targetHpAfter - targetHpBefore) >= Math.floor(target.maxHp * 0.2);
        return redLethal || pinkOrTrueLethal;
      },
    },
    // Observed-replay 硬事实自愈：SE#2589 规定帝皇之御主位时 38567（钺·破夜黎明）无法造成攻击伤害；
    // 若实盘观测到 38567 打出 >0 红伤，则必然已处于帝皇之钺主位（role=0），即时纠偏主位与 +100 攻/速。
    [RULE_CHANNELS.ON_BEFORE_ATTACK_STRIKE]: {
      priority: 20,
      fn: ({ self, move, dealt, log, observed }) => {
        if (!observed || self?.monsterId !== DIHUANG_ID) return false;
        if (Number(move?.ID ?? move?.id) !== 38567 || !(dealt > 0)) return false;
        if (dihuangRole(self) !== 0) {
          swapRole(self, log);
          return true;
        }
        return false;
      },
    },
  },

  events: {
    // S2-2: 帝皇之钺担任副位（御主且副位非空）时，累计全部混合伤害（红伤/固伤/百分比伤/真伤/直伤）
    [BATTLE_EVENTS.DAMAGE_COMMITTED]: {
      priority: 90,
      fn: (event, ctx) => {
        const { target, source, result } = event.payload || {};
        const state = ctx?.state;
        if (!state || !isPvpBattle(state)) return;
        const amt = result?.hpLoss ?? 0;
        if (!(amt > 0) || !source || source === target) return;
        if (!hasDihuangSoul(source) || isSubDead(source) || dihuangRole(source) !== 1) return;
        const st = ensureTraitState(source);
        const acc = st['dihuang:dmgAcc'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        acc.n += amt;
        st['dihuang:dmgAcc'] = acc;
      },
    },
  },

  specOps: {
    dihuangTao: {
      phases: [SPEC_OP_PHASES.TURN_END],
      run(_spec, ctx) {
        return triggerTaoBenchLianzhu(ctx.state, ctx.self ?? ctx.fighter, ctx.log) > 0;
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx.state)) return false;
      const side = sideOf(ctx);
      dihuangAssignRole(ctx, side >= 0 && ctx.state?.fighters?.[side] === ctx.self);
      // 星皇之佑：己方出战背包拥有瀚宇星皇时只能指定帝皇之戎为目标，且回合数不会减少
      if (dihuangHasStarEmperor(ctx.state, side, ctx.self)) {
        ensureTraitState(ctx.self)['dihuang:xhYou'] = { k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0 };
        ctx.log?.(`${ctx.self.name} 获得「星皇之佑」（回合数不会减少，免疫异常状态与能力下降）`);
      }
      return true;
    },

    onEntry(ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx.state)) return false;
      const st = ensureTraitState(ctx.self);
      const ent = st['dihuang:entries'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
      ent.n += 1;
      st['dihuang:entries'] = ent;
      if (!st['dihuang:role']) {
        const side = sideOf(ctx);
        const isLead = (ctx.state?.round ?? 0) === 0 && side >= 0 && ctx.state?.fighters?.[side] === ctx.self && !ctx.self._voluntarySwitchIn;
        dihuangAssignRole(ctx, isLead);
      }
      // S3-2: 帝皇之御担任副位（主位为钺=0 且副位非空）时：解除双方非附属类异常（触发 resolveStatusEnd）、2 回合魂印免控、全技能先制+2
      if (dihuangRole(ctx.self) === 0 && !isSubDead(ctx.self)) {
        clearStatuses(ctx.self, ctx, { preserveAffiliated: true });
        if (ctx.foe) clearStatuses(ctx.foe, ctx, { preserveAffiliated: true });
        ctx.self.effects ??= [];
        ctx.self.effects.push({ id: 48, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul' });
        ctx.self.effects.push({ id: 2149, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul', spec: { op: 'priority', a: 2 } });
        ctx.log?.(`${ctx.self.name} 副位帝皇之御触发：解除双方异常、2 回合魂印免控且先制+2`);
      }
      return true;
    },

    onKo(ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx.state) || !ctx.self) return false;
      const st = ensureTraitState(ctx.self);
      if (isSubDead(ctx.self)) return false;
      const nextRole = swapRole(ctx.self);
      st['dihuang:subDead'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
      ctx.self.hp = ctx.self.maxHp;
      ctx.log?.(`${ctx.self.name} 主位阵亡，副位「${nextRole === 0 ? '帝皇之钺' : '帝皇之御'}」接管主位并恢复全部体力`);
      return true;
    },

    priority(ctx) {
      if (!isPvpBattle(ctx.state)) return false;
      if (dihuangRole(ctx.self) === 0 && ctx.move && [1, 2].includes(Number(ctx.move.Category))) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    modifyOutgoing(ctx) {
      if (!isPvpBattle(ctx.state)) return false;
      if (!isSubDead(ctx.self)) ctx.ignoreShield = true;
      if (dihuangRole(ctx.self) === 0) {
        ctx.outgoingMul *= 1.5;
        return true;
      }
      return false;
    },

    afterAttack(ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx.state) || !ctx.foe) return false;
      // 连诛：使用攻击技能后（对手是否被击败均结算），位于场下的连诛持有者受到最大体力 1/8 真实伤害
      const foeSide = ctx.state?.fighters?.indexOf(ctx.foe) ?? -1;
      for (const m of teamOf(ctx.state, foeSide, null)) {
        if (!m || m === ctx.foe || m.hp <= 0 || lianzhuLayers(m) <= 0) continue;
        const td = Math.min(m.hp, Math.floor(m.maxHp / 8));
        m.hp -= td;
        if (td > 0) ctx.log?.(`场下 ${m.name} 因「连诛」受到 ${td} 点真实伤害`);
      }
      if (ctx.foe.hp <= 0) return true;
      // 讨：先判旧「讨」0 攻伤惩罚，再在副位非空时为对手挂新「讨」
      if (ctx.hit && ctx.dealt === 0 && hasTao(ctx.foe)) {
        const pd = applyChanneledDamage(ctx, ctx.foe, Math.floor(ctx.foe.maxHp * 0.5), 'percent');
        ctx.log?.(`${ctx.foe.name} 因「讨」承受 0 攻伤惩罚，受到 ${pd} 点百分比伤害`);
      }
      // S4-1: 副位非空时攻击命中后为对手附加「讨」
      if (!isSubDead(ctx.self) && ctx.hit && ctx.foe.hp > 0 && !hasTao(ctx.foe)) {
        ctx.foe.effects ??= [];
        ctx.foe.effects.push({
          id: 2149, kind: 'turn', turns: null, hits: null, shield: null, bind: 'target', origin: 'soul',
          spec: { op: 'dihuangTao' },
        });
        ctx.log?.(`${ctx.foe.name} 被附加「讨」`);
      }
      return true;
    },

    afterSkill(ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx.state) || ctx.self.hp <= 0) return false;
      // S4-3: 副位非空且己方有瀚宇星皇时，星皇之赐效果翻倍（1/8 × 2 = 1/4）
      if (isSubDead(ctx.self)) return false;
      if (!dihuangHasStarEmperor(ctx.state, sideOf(ctx), ctx.self)) return false;
      const g = ctx.heal(ctx.self, Math.floor(ctx.self.maxHp / 8) * 2);
      if (g > 0) ctx.log?.(`${ctx.self.name} 的「星皇之赐」效果翻倍，恢复 ${g} 点体力`);
      return g > 0;
    },

    afterHit(ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx.state) || ctx.self.hp <= 0 || !ctx.foe || ctx.foe.hp <= 0) return false;
      // 主位为御（1）时，受到攻击伤害后附加伤害值 100% 真实伤害（经 DAMAGE_COMMITTED 自动计入副位钺 300 混伤累计）
      if (dihuangRole(ctx.self) === 1 && ctx.dealt > 0) {
        const td = ctx.damage(ctx.foe, ctx.dealt, { channel: 'trueDamage', source: ctx.self });
        ctx.log?.(`${ctx.self.name}（帝皇之御）受击反制，附加 ${td} 点真实伤害`);
        return true;
      }
      return false;
    },

    turnEnd(ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx.state) || ctx.self.hp <= 0 || !ctx.foe || ctx.foe.hp <= 0) return false;
      const acc = ctx.self.traitState?.['dihuang:dmgAcc'];
      if (dihuangRole(ctx.self) === 1 && !isSubDead(ctx.self) && acc && acc.n >= 300) {
        const rolls = Math.floor(acc.n / 300);
        acc.n %= 300;
        let any = false;
        for (let r = 0; r < rolls && ctx.foe.hp > 0; r++) {
          const sid = NON_RESTRICTED_CTRL_IDS[Math.floor(ctx.random() * NON_RESTRICTED_CTRL_IDS.length)];
          if (sid && !ctx.blocksStatus?.(ctx.foe, sid)) {
            applyStatusResult(ctx.foe, sid, null, ctx.log, ctx.self, ctx.random);
            any = true;
          }
        }
        return any;
      }
      return false;
    },
  },

  // 仅注册 12 项 4950 专属 SideEffect（共享 SE 663/1054/1207/1647/2533 留存于 meta-batch3b.mjs）
  sideEffects: {
    // 1343 (御·幻羽神涤): 消除对手回合类效果，成功则下 a[0] 次受伤转体
    1343: {
      shape: 'n',
      skillEffect(c, a, h) {
        const res = c.clearRound(c.target);
        if (!res.blocked && res.cleared > 0) {
          h.grantTurn(c.self, 1343, null, { hits: a[0], spec: { op: 'convertAttackDamage' } });
        }
      },
    },

    // 1616 (凌·霰雪绝霜): 当回合使用技能克制对手时获得本系属性加成
    1616: {
      shape: '',
      outgoing(c) {
        if ((c.rawFactor ?? 1) > 1) c.forceStab = true;
      },
    },

    // 2580 (宇·列卿如阳): 钺主解自身非附属异常 / 御主消对手强化，任一成功令对手 a[0] 回合锁切
    2580: {
      shape: 't',
      skillEffect(c, a, h) {
        let ok = false;
        if (dihuangRole(c.self) === 0) {
          if (clearStatuses(c.self, c, { preserveAffiliated: true }).length > 0) ok = true;
        } else if (clearFoeStatUps(c, c.target).changed) {
          ok = true;
        }
        if (ok && c.target.hp > 0) {
          h.grantTurn(c.target, 2580, a[0], { spec: { op: 'switchBlock' } });
          c.log?.(`${c.self.name} 触发成功，${c.target.name} ${a[0]} 回合内无法主动切换精灵`);
        }
      },
    },

    // 2581 (群辰·万煌戎行): 技能效果时点交换主副位，随后下 a[0]/a[1] 攻取技能/圣灵战斗(78)或战斗自然(74)最优系别
    2581: {
      shape: 'nn',
      skillEffect(c, a, h) {
        const subEmpty = isSubDead(c.self);
        const nextRole = subEmpty ? dihuangRole(c.self) : swapRole(c.self, c.log);
        const altType = nextRole === 0 ? 78 : 74; // 圣灵 战斗(78) / 战斗 自然(74)
        const hits = nextRole === 0 ? a[0] : a[1];
        h.grantTurn(c.self, 2581, null, { hits, spec: { op: 'bestAltType', types: [altType] } });
      },
    },

    // 2582 (群辰·万煌戎行): 此技能选择不受 PP 值限制（由 RULE_CHANNELS.FREE_PP_SLOT 承担）
    2582: {
      shape: '',
      after() {},
    },

    // 2583 (御·幻羽神涤): 钺主 1 回合封属（讨/连诛 +1）；御主疲惫 1 回合（讨/连诛改为瘫痪 1 回合）
    2583: {
      shape: '',
      skillEffect(c, _a, h) {
        const marked = hasTao(c.target) || lianzhuLayers(c.target) > 0;
        if (dihuangRole(c.self) === 0) {
          h.grantTurn(c.target, 2583, marked ? 2 : 1, { spec: { op: 'blockStatus', chance: 100 } });
        } else {
          putStatus(c, 'foe', marked ? 17 : 6, 1); // 瘫痪(17) or 疲惫(6)
        }
      },
    },

    // 2584 (钺·破夜黎明): 击败对手且己方无瀚宇星皇时，加入额外瀚宇星皇支援（星皇之赐×2 与常驻星皇之佑）
    2584: {
      shape: '',
      after(c) {
        if (!(c.targetHpBefore > 0 && c.target.hp <= 0)) return false;
        const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? -1;
        const team = side >= 0 ? c.state?.teams?.[side] : null;
        const alreadyHas = (team && team.some((m) => m && !m.vanished && m.monsterId === STAR_EMPEROR_ID))
          || c.self.traitState?.['dihuang:starEmperorJoined']?.a === 1;
        if (alreadyHas) return false;
        ensureTraitState(c.self)['dihuang:starEmperorJoined'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
        if (side >= 0 && c.state) {
          ensureSideStateObj(c.state, side).starEmperorJoined = true;
        }
        applyStarEmperorBlessings(c.self, c.log);
        c.log?.(`${c.self.name} 击败对手，将「瀚宇星皇」作为额外精灵加入己方背包（触发星皇之赐×2与常驻星皇之佑）`);
        return true;
      },
    },

    // 2585 (群辰·万煌戎行): 对手有讨给 a[0] 回合免攻；有连诛给下 a[1] 次免攻与下 a[2] 次免异常
    2585: {
      shape: 'tnn',
      after(c, a, h) {
        if (hasTao(c.target)) c.grantAttackImmune(c.self, { turns: a[0] });
        if (lianzhuLayers(c.target) > 0) {
          c.grantAttackImmune(c.self, { hits: a[1] });
          grantImmuneStatusCharges(h, c, c.self, 2585, a[2]);
        }
      },
    },

    // 2586 (宇·列卿如阳): 下 a[0] 次攻击无视对手伤害减少类效果 a[1]%
    2586: {
      shape: 'np',
      after(c, a, h) {
        h.grantTurn(c.self, 2586, null, { hits: a[0], spec: { op: 'ignoreReduce', pct: a[1] } });
      },
    },

    // 2587 (御·幻羽神涤): 消除对手全部异常（含附属类），每消除 a[0] 种令对手 a[1] 回合无法行动（原生 immobilize，无 4 回合封顶）
    2587: {
      shape: 'nt',
      skillEffect(c, a, h) {
        const removed = clearStatuses(c.target, c);
        const cnt = removed.length;
        if (cnt > 0 && c.target.hp > 0) {
          const turns = Math.floor(cnt / Math.max(1, a[0])) * a[1];
          if (turns > 0) {
            h.grantTurn(c.target, 2587, turns, { spec: { op: 'immobilize' } });
            c.log?.(`${c.self.name} 消除 ${c.target.name} ${cnt} 种异常状态，令其 ${turns} 回合内无法行动`);
          }
        }
      },
    },

    // 2588 (钺·破夜黎明): 先出手攻伤 +a[0]%（通用加算），每出战 a[1] 次 -a[2]%，最低 a[3]%
    2588: {
      shape: 'pnpp',
      outgoing(c, a) {
        if (c.movedFirst) {
          const entries = Math.max(0, (c.self.traitState?.['dihuang:entries']?.n ?? 1) - 1);
          const pct = Math.max(a[3], a[0] - Math.floor(entries / Math.max(1, a[1])) * a[2]);
          applyOutgoingAmp(c, pct, { extra: false });
        }
      },
    },

    // 2589 (钺·破夜黎明): 钺主 100% 吸血；御主此技能无法造成伤害
    2589: {
      shape: '',
      outgoing(c) {
        if (dihuangRole(c.self) === 1) c.computeLimitZero = true;
      },
      afterAttack(c, _a, h) {
        if (dihuangRole(c.self) === 0 && c.dealt > 0 && c.self.hp > 0) {
          const g = h.skillHeal(c, c.self, c.dealt);
          if (g > 0) c.log?.(`${c.self.name}（帝皇之钺）将攻击伤害额外恢复 ${g} 点体力`);
        }
      },
    },
  },
});

registerSpiritPlugin(dihuangzhirong4950, { replace: true });
