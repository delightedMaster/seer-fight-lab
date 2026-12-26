/**
 * #3847 魂帝·天循道 (effectIcon:1620) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:1620` 奉身铸魂）：
 *   1. 回合开始时：若对手处于任意异常状态，当回合获得标记，自身攻击命中后吸取对手最大体力的 1/3（百分比伤害）；
 *   2. 对手使用攻击技能后（含闪避/未命中/挡伤 0 伤，且阵亡前仍可触发 >300 反制）：
 *      - 自身受到的攻击伤害 > 300：依次消除对手回合类效果、反弹 100% 百分比伤害、100% 令对手疲惫（6）；
 *      - 自身受到的攻击伤害 < 300（含 0 伤与闪避/未命中）：下回合自身先制 +1 且造成的攻击伤害通用加算提升 100%；
 *      - 伤害恰好等于 300 时两分支均不触发。
 *   3. 额外行动时点（`extraAction`，被控跳过出手流程仍触发）：消费「咒骸魂契」次数造成非粉/非真伤额外行动系别伤害。
 * - 专属核心技能 SideEffects（共享 SE 921/1221/1878 保留在 effects/meta-batch4a.mjs；1151/1199 保留在 conditional*.mjs）：
 *   - 1078 (万物之逆旅): 随机无放回附加 2 种异常状态；未触发则下 2 回合属性技能先制 +1
 *   - 1427 (天道契约):   3 回合内 50% 闪避对手攻击，未触发则受到的攻击伤害减少 50%
 *   - 2057 (天道宁论):   全属性 +1，自身为对手天敌（剥系后仍按 baseType 判定）时翻倍
 *   - 2058 (天道宁论):   自身为对手天敌时先制 +1（boss 有效）
 *   - 2284 (天道宁论):   剥夺非普通系对手系别为普通系（被阻断则终止不计入咽咎），每剥 1 单系别附 1 种控制异常；
 *                        每有 1 种未触发则下 2 次行动结束后额外行动触发「咒骸魂契」（非粉/非真伤系别伤害，吃克制与威怯，被控亦发）
 *   - 2456 (魂·罪恶支骸): 下 1 次击败对手后恢复自身全部体力与全部 PP
 *   - 2526 (魂·罪恶支骸): 咽咎尸骸全生命周期（开战召 1 具、登场消逝阵亡精灵召 1 具、每回合首次致死伤害六维 +50、行动末 6 异常消耗 1 具秒杀）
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
  effectiveMaxHpOf,
  drainFrom,
  restoreAllMovePp,
  hasTraitOp,
  setFighterType,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  applyOutgoingAmp,
  typeComponents,
} from '../effects/ops.mjs';
import { putStatus, STATUS_LISTS } from '../effects/conditional-status.mjs';
import {
  STATUS_DEFS,
  CLIENT_STATUS_NAMES,
  engineStatusFromClient,
} from '../statuses.mjs';

const HUNDI_ID = 3847;
const eng = (idx) => engineStatusFromClient(idx);

const RANDOM_STATUS_IDS = STATUS_LISTS[176].names
  .map((name) => eng(CLIENT_STATUS_NAMES.indexOf(name)))
  .filter(Boolean);

const CTRL_IDS = STATUS_LISTS[176].names
  .map((name) => eng(CLIENT_STATUS_NAMES.indexOf(name)))
  .filter((id) => id && STATUS_DEFS[id]?.control && !STATUS_DEFS[id]?.restricted);

function hasHundiSoul(f) {
  if (!f || f.monsterId !== HUNDI_ID) return false;
  return hasTraitOp(f, 'spirit:3847:afterHit')
    || hasTraitOp(f, 'hundiAfterHit')
    || Boolean(f.traits?.length > 0 && f.soul?.id === 'effectIcon:1620');
}

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

function armLowHitBoost(self, round, log) {
  if (!self || self.hp <= 0) return false;
  const st = ensureTraitState(self);
  const nextRound = (round ?? 0) + 1;
  if (st['hundi:lowHitBoost']?.b === nextRound) return false;
  st['hundi:lowHitBoost'] = { k: 'mark', a: 1, p: 0, l: 0, b: nextRound, e: 0 };
  log?.(`${self.name} 受低伤/未受击蓄力：下回合先制 +1 且攻击伤害提升 100%`);
  return true;
}

// =================== 咽咎尸骸 (effectDes:530 / SE 2526) Helpers ===================

export function yanjiuCount(f) {
  return Math.max(0, f?.traitState?.['counter:yanjiu']?.n ?? 0);
}

export function yanjiuBonusDamage(f) {
  return Math.max(0, f?.traitState?.['yanjiu:bonusDmg']?.n ?? 0);
}

export function summonYanjiuCorpse(f, delta = 1, log) {
  if (!f || !(delta > 0)) return 0;
  const st = ensureTraitState(f);
  const rec = st['counter:yanjiu'] ?? { k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 0 };
  rec.n += delta;
  rec.l = 1; // 下场保留
  st['counter:yanjiu'] = rec;
  log?.(`${f.name} 召唤 ${delta} 具「咽咎尸骸」（当前 ${rec.n} 具）`);
  return rec.n;
}

export function vanishOneDeadForYanjiu(state, self, log) {
  if (!state?.teams || !self) return false;
  for (const s of [0, 1]) {
    for (const mate of state.teams[s] || []) {
      if (mate && mate !== self && mate.hp <= 0 && !mate.vanished) {
        mate.vanished = true;
        const n = summonYanjiuCorpse(self, 1, null);
        log?.(`${self.name} 登场令阵亡的 ${mate.name} 消逝，召唤 1 具「咽咎尸骸」（当前 ${n} 具）`);
        return true;
      }
    }
  }
  return false;
}

export function recordYanjiuTypeStrip(self, strippedSingleCount, log) {
  if (!self || yanjiuCount(self) <= 0 || !(strippedSingleCount > 0)) return 0;
  const st = ensureTraitState(self);
  const rec = st['yanjiu:bonusDmg'] ?? { k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 0 };
  const add = strippedSingleCount * 50;
  rec.n += add;
  rec.l = 1;
  st['yanjiu:bonusDmg'] = rec;
  log?.(`${self.name}「咽咎尸骸」响应系别剥离（${strippedSingleCount} 种单系别），本场咒骸魂契伤害 +${add}（累计 +${rec.n}）`);
  return rec.n;
}

export function procYanjiuLethalBoost(self, state, log) {
  if (!self || yanjiuCount(self) <= 0) return false;
  const st = ensureTraitState(self);
  const round = state?.round ?? 0;
  if (st['yanjiu:lethalRound']?.a === 1 && st['yanjiu:lethalRound']?.b === round) return false;
  st['yanjiu:lethalRound'] = { k: 'mark', a: 1, p: 0, l: 1, b: round, e: 0 };
  if (self.stats) {
    for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) {
      if (typeof self.stats[k] === 'number') self.stats[k] += 50;
    }
  }
  if (typeof self.maxHp === 'number') self.maxHp += 50;
  if (self.hp > 0) self.hp = Math.min(self.maxHp, self.hp + 50);
  log?.(`${self.name}「咽咎尸骸」触发：本回合首次造成致死伤害，所有能力值 +50`);
  return true;
}

export function procYanjiuActionEnd(c) {
  const self = c?.self;
  const target = c?.target;
  if (!self || !target || self.hp <= 0 || target.hp <= 0) return false;
  if (yanjiuCount(self) <= 0) return false;
  const distinct = new Set((target.statuses || []).map((s) => s.id)).size;
  if (distinct < 6) return false;
  const st = ensureTraitState(self);
  st['counter:yanjiu'].n = Math.max(0, (st['counter:yanjiu']?.n ?? 1) - 1);
  if (c.instantKill) {
    c.instantKill(target);
  } else if (c.damage) {
    c.damage(target, target.hp, { channel: 'trueDamage', source: self, instantKill: true });
  } else {
    target.hp = 0;
  }
  c.log?.(`${self.name} 消耗 1 具「咽咎尸骸」（剩余 ${st['counter:yanjiu'].n} 具），对手异常状态达 ${distinct} 种，触发秒杀！`);
  return true;
}

/**
 * 额外行动触发「咒骸魂契」（SE#2284）：
 * - 非粉伤、非真实伤害、非技能伤害（不吃 35% 固伤抗/免粉/技能减伤，不触发砥砺；保留所剥夺系别克制倍率与威怯 60% 减免）；
 * - 由 `extraAction` 驱动（被控跳过出手流程仍照常触发），并带 `lastRound` 去重避免同回合重复消耗。
 */
export function triggerZhouhaiExtraAction(ctx, fallbackBase = 250) {
  if (!ctx || (ctx.state?.boss ?? 0) !== 0) return false;
  const self = getSelf(ctx);
  const target = ctx.target ?? getFoe(ctx);
  if (!self || self.hp <= 0 || !target || target.hp <= 0) return false;
  const rec = self.traitState?.['hundi:zhouhai'];
  if (!rec || !(rec.n > 0)) return false;

  const round = getRound(ctx);
  if (rec.lastRound === round) return false;
  rec.lastRound = round;
  rec.n -= 1;

  const bonus = yanjiuBonusDamage(self);
  const types = Array.isArray(rec.types) && rec.types.length ? rec.types : [8];
  const strippedType = types[(rec.idx ?? 0) % types.length];
  rec.idx = (rec.idx ?? 0) + 1;

  const eff = (strippedType != null && ctx.effectiveness) ? ctx.effectiveness(strippedType, target.type) : 1;
  const base = rec.base ?? fallbackBase ?? 250;
  let raw = Math.floor((base + bonus) * eff);
  if ((self.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'weiqie')) {
    raw = Math.floor(raw * 0.4);
  }

  const dealt = raw > 0
    ? (typeof ctx.damage === 'function'
      ? ctx.damage(target, raw, {
        channel: 'direct',
        source: self,
        extraAction: true,
        nonSkillDamage: true,
        moveType: strippedType,
      })
      : Math.min(target.hp, raw))
    : 0;

  ctx.log?.(
    `${self.name} 额外行动触发咒骸魂契，附加 ${dealt} 点伤害（基础 ${base} + 咽咎增益 ${bonus}，克制 ×${eff}，剩余 ${rec.n} 次）`,
  );
  if (rec.n <= 0) delete self.traitState['hundi:zhouhai'];
  return dealt > 0;
}

// =================== Spirit Plugin Definition ===================

export const tianxundao3847 = defineSpirit({
  id: HUNDI_ID,
  slug: 'tianxundao',
  name: '魂帝·天循道',
  soulId: 'effectIcon:1620',
  coreMoveIds: [33205, 29011, 26687, 33207, 38455],
  soulTextIncludes: '100%的百分比伤害且100%令对手疲惫',
  families: ['meta-hundi-1620'],

  observe(f, ctx, out) {
    const ts = f.traitState;
    const r = ctx?.state?.round ?? -1;
    out.reflectActive = 0.7;
    out.s0 = ts?.['hundi:lowHitBoost']?.b === r ? 1 : 0;
    out.s1 = Math.min(1, (ts?.['hundi:zhouhai']?.n ?? 0) * 0.25);
    out.s2 = Math.min(1, (ts?.['yanjiu:bonusDmg']?.n ?? 0) / 300);
    out.s3 = ts?.['hundi:foeStatusDrain']?.b === r ? 1 : 0;
  },
  assumptions: [
    '魂帝·天循道（1620）：回合初对手异常则当回合命中吸 1/3 体力；受攻伤 >300 消回合 + 100% 百分比弹伤 + 100% 疲惫（阵亡前亦触发），<300（含 0 伤/闪避/未命中）则下回合先 +1 且攻击伤害通用加算提升 100%；联动咽咎尸骸（2526）开局/登场召唤、致死伤害全能力 +50 及 6 异常消耗秒杀；咒骸魂契（2284）于额外行动节点触发非粉/非真伤系别伤害（被控亦发）。',
  ],

  state: {
    // 咽咎尸骸相关键（counter:yanjiu / yanjiu:bonusDmg / yanjiu:battleInit / yanjiu:lethalRound）下场保留，不纳入 stay
    stay: ['hundi:zhouhai', 'hundi:lowHitBoost', 'hundi:foeStatusDrain'],
    turn: ['hundi:foeStatusDrain'],
  },

  rules: {
    [RULE_CHANNELS.ALLOW_KO_AFTER_HIT]: {
      priority: 100,
      fn: ({ target, dealt }) => Boolean(target?.monsterId === HUNDI_ID && dealt > 0),
    },

    // 对手攻击技能因闪避/未命中/失明/挡伤失败时（实际受攻伤 0 < 300），同样触发下回合先 +1 与 +100% 通用增伤
    [RULE_CHANNELS.ON_SKILL_FAILED]: {
      priority: 110,
      fn: ({ target, move, state, ctx, reason, attackBlocked }) => {
        if (!isPvpBattle(state) || !hasHundiSoul(target) || target.hp <= 0) return false;
        if (![1, 2].includes(Number(move?.Category))) return false;
        if (reason !== 'miss' && reason !== 'blind' && !(reason === 'voided' && attackBlocked)) {
          return false;
        }
        return armLowHitBoost(target, state?.round ?? 0, ctx?.log);
      },
    },
  },

  timings: {
    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0) return false;
      const st = ensureTraitState(self);
      const round = getRound(ctx);
      if ((foe?.statuses?.length ?? 0) > 0) {
        st['hundi:foeStatusDrain'] = { k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0 };
        return true;
      }
      return false;
    },

    priority: {
      approx: true,
      fn(ctx) {
        if (!isPvpBattle(ctx)) return false;
        const self = getSelf(ctx);
        const round = getRound(ctx);
        if (self?.traitState?.['hundi:lowHitBoost']?.b === round) {
          ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
          return true;
        }
        return false;
      },
    },

    modifyOutgoing: {
      approx: true,
      fn(ctx) {
        if (!isPvpBattle(ctx)) return false;
        if (ctx.move && ![1, 2].includes(Number(ctx.move.Category))) return false;
        const self = getSelf(ctx);
        const round = getRound(ctx);
        if (self?.traitState?.['hundi:lowHitBoost']?.b === round) {
          applyOutgoingAmp(ctx, 100, { extra: false });
          return true;
        }
        return false;
      },
    },

    afterAttack(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx) || !ctx.hit) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || foe.hp <= 0) return false;
      const round = getRound(ctx);
      if (self.traitState?.['hundi:foeStatusDrain']?.b === round) {
        const { removed } = drainFrom(ctx, foe, Math.floor(effectiveMaxHpOf(foe) / 3), 'percent');
        ctx.log?.(`${self.name} 命中异常对手，吸取 ${removed} 点体力`);
        return true;
      }
      return false;
    },

    afterHit(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || foe.hp <= 0) return false;
      const dealt = ctx.dealt ?? 0;
      if (dealt > 300) {
        ctx.clearRound?.(foe);
        const ref = applyChanneledDamage(ctx, foe, dealt, 'percent');
        putStatus(safeStatusCtx(ctx), 'foe', 6, null); // 疲惫
        ctx.log?.(`${self.name} 受高伤反制：消回合、反弹 ${ref} 粉伤并尝试令对手疲惫`);
        return true;
      }
      if (self.hp <= 0) return false;
      if (dealt < 300) {
        return armLowHitBoost(self, getRound(ctx), ctx.log);
      }
      return false;
    },

    foeMiss(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      if (ctx.move && ![1, 2].includes(Number(ctx.move.Category))) return false;
      return armLowHitBoost(self, getRound(ctx), ctx.log);
    },

    extraAction(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      if (ctx.switched || !ctx.choseSkill) return false;
      return triggerZhouhaiExtraAction(ctx, 250);
    },
  },

  sideEffects: {
    // 1078 (万物之逆旅): 随机无放回附加 {0} 种异常状态；未触发则下 {1} 回合自身属性技能先制 +{2}
    1078: {
      shape: 'ntn',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.target || c.target.hp <= 0) return false;
        const picks = h.pickSome(RANDOM_STATUS_IDS, Math.min(a[0], RANDOM_STATUS_IDS.length), c.random);
        let ok = false;
        for (const sid of picks) {
          if (putStatus(c, 'foe', sid, null)) ok = true;
        }
        if (!ok) h.delayedAura(c, 1078, a[1], { op: 'priority', a: a[2], statusOnly: true });
        return true;
      },
    },

    // 1427 (天道契约): {0} 回合内 {1}% 概率闪避对手攻击，未触发则受到的攻击伤害减少 {2}%
    1427: {
      shape: 'tcp',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        h.grantTurn(c.self, 1427, a[0], { spec: { op: 'evade', dodge: a[1], category: null } });
        h.grantTurn(c.self, 1427, a[0], { spec: { op: 'incoming', kind: 'attack', pct: a[2] } });
        return true;
      },
    },

    // 2057 (天道宁论): 全属性 +{0}，自身为对手天敌（剥系为普通系后仍按 baseType 判定）时翻倍
    2057: {
      shape: 'd',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        const tgtType = c.target?.type === 8 && c.target?.baseType != null ? c.target.baseType : c.target?.type;
        const isAdv = (c.effectiveness && c.state?.data && c.self?.type != null && tgtType != null)
          ? c.effectiveness(c.self.type, tgtType) > 1
          : (c.rawFactor ?? 1) > 1;
        h.buffAll(c, isAdv ? a[0] * 2 : a[0], c.self);
        return true;
      },
    },

    // 2058 (天道宁论): 若自身为对手天敌则先制 +1（boss 有效）
    2058: {
      shape: '',
      priority(c) {
        const tgtType = c.target?.type === 8 && c.target?.baseType != null ? c.target.baseType : c.target?.type;
        const isAdv = (c.effectiveness && c.state?.data && c.self?.type != null && tgtType != null)
          ? c.effectiveness(c.self.type, tgtType) > 1
          : (c.rawFactor ?? 1) > 1;
        if (isAdv) {
          c.priorityAdd = (c.priorityAdd ?? 0) + 1;
          return true;
        }
        return false;
      },
    },

    // 2284 (天道宁论): 剥夺非普通系对手系别，每剥 1 单系别附 1 种控制异常；
    // 每有 1 种未触发则下 {0} 次行动结束后额外行动触发「咒骸魂契」（{1} + 咽咎增益）所剥系别额外行动伤害。
    2284: (h) => ({
      shape: 'nn',
      hooks: ['afterAttack', 'actionEnd'],
      apply(c, a) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if (c.hook === 'actionEnd') {
          // 魂帝开启魂印时由标准 extraAction 节点驱动（被控亦发）；魂印关闭时保留 actionEnd 兜底
          if (hasHundiSoul(c.self)) return false;
          return triggerZhouhaiExtraAction(c, a?.[1] ?? 250);
        }
        if (!c.self || !c.target || c.target.hp <= 0) return false;
        if (c.target.type === 8) return false;

        const stripped = typeComponents(c.target.type, c.state?.data?.types ?? c.state?.data);
        const count = Math.max(1, stripped.length);
        const stripRes = setFighterType(c.state, c.target, 8, { source: c.self, temp: true, log: c.log });
        if (stripRes.blocked) {
          return false;
        }
        c.log?.(`${c.self.name} 剥夺了 ${c.target.name} 的系别（变为普通系）`);
        recordYanjiuTypeStrip(c.self, count, c.log);

        const pickedControls = h.pickSome(CTRL_IDS, Math.min(count, CTRL_IDS.length), c.random);
        let any = false;
        const failedTypes = [];
        for (let i = 0; i < count && c.target.hp > 0; i++) {
          const sid = pickedControls[i];
          const ok = sid && putStatus(c, 'foe', sid, null);
          if (ok) {
            any = true;
          } else {
            failedTypes.push(stripped[i] ?? stripped[0] ?? 8);
          }
        }
        if (failedTypes.length > 0) {
          const chargesPerFail = Math.max(1, a?.[0] ?? 1);
          const totalCharges = failedTypes.length * chargesPerFail;
          const st = ensureTraitState(c.self);
          st['hundi:zhouhai'] = {
            k: 'counter',
            a: 1,
            p: 0,
            l: 0,
            b: getRound(c),
            e: 0,
            n: totalCharges,
            base: a?.[1] ?? 250,
            types: failedTypes,
            idx: 0,
            lastRound: -1,
          };
          c.log?.(`${c.self.name} 咒骸魂契蓄能：${failedTypes.length} 种异常未触发，下 ${totalCharges} 次行动结束后触发额外行动`);
          any = true;
        }
        return any;
      },
    }),

    // 2456 (魂·罪恶支骸): 下 {0} 次击败对手后恢复自身全部体力值与全部 PP 值
    2456: {
      shape: 'n',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || c.self.hp <= 0) return false;
        if (!c.koEffectsBlocked && c.targetHpBefore > 0 && c.target.hp <= 0) {
          c.self.hp = effectiveMaxHpOf(c.self);
          restoreAllMovePp(c.self, c.state?.data ?? c.data ?? null);
          c.log?.(`${c.self.name} 击败对手，恢复全部体力与 PP`);
          if (a[0] > 1) h.grantTurn(c.self, 2456, null, { hits: a[0] - 1, spec: { op: 'onKoFullRestore' } });
        } else {
          h.grantTurn(c.self, 2456, null, { hits: a[0], spec: { op: 'onKoFullRestore' } });
        }
        return true;
      },
    },

    // 2526 (魂·罪恶支骸): 咽咎尸骸全生命周期
    2526: {
      shape: '',
      hooks: ['onBattleStart', 'onEntry', 'onLethal', 'actionEnd', 'afterAttack'],
      apply(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        if (c.hook === 'onBattleStart') {
          const st = ensureTraitState(c.self);
          if (st['yanjiu:battleInit']?.a === 1) return false;
          st['yanjiu:battleInit'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
          summonYanjiuCorpse(c.self, 1, c.log);
          return true;
        }
        if (c.hook === 'onEntry') {
          return vanishOneDeadForYanjiu(c.state, c.self, c.log);
        }
        if (c.hook === 'onLethal') {
          if (c.koEffectsBlocked) return false;
          return procYanjiuLethalBoost(c.self, c.state, c.log);
        }
        if (c.hook === 'actionEnd') {
          return procYanjiuActionEnd(c);
        }
        if (c.hook === 'afterAttack') {
          let did = false;
          if (!c.koEffectsBlocked && c.targetHpBefore > 0 && c.target.hp <= 0) {
            did = procYanjiuLethalBoost(c.self, c.state, c.log) || did;
          }
          if (c.target?.hp > 0 && new Set((c.target.statuses || []).map((s) => s.id)).size >= 6) {
            did = procYanjiuActionEnd(c) || did;
          }
          return did;
        }
        return false;
      },
    },
  },
});

registerSpiritPlugin(tianxundao3847);
