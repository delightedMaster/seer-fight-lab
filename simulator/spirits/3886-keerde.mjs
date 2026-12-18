/**
 * #3886 冰魄·柯尔德 (effectIcon:1971) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，boss 无效，`effectIcon:1971`）：
 *   1. 自身受到的技能伤害（攻击红伤 + 属性伤害）额外减少 60%：
 *      - 减少值 < 200：战斗阶段结束时（battlePhaseEnd）双方受到等量真实伤害；
 *      - 减少值 > 200 且自身拥有寂杀之魄：令对手冻伤 3 回合；
 *      - 减少值 === 200：不触发。
 *   2. 受到真实伤害时获得 1 道「寂杀之魄」（上限 3 道，下场保留；双方任一方异常时无视对手 ≤ 道数（自身异常时 ×3）正先制）。
 *   3. 攻击技能无视对手能力提升（回合初无寂杀之魄时改由自身无视，接入 STAGE_VIEW 同步影响速度与攻防）；
 *      攻击后若对手处于能力提升状态则 100% 令对手冰封，未触发则附加 200 点「肃霜之禁」
 *      （回合初无寂杀之魄时无需冰封未触发，冰封与 200 点肃霜之禁同时触发）。
 *   4. 「肃霜之禁」（上限 200 点）：对手造成的技能伤害（攻+属）不超过该点数；阵亡清空；
 *      触发锁伤或主动切出时减少 `200 - 50 × 冰王寂杀之魄道数`。
 * - 专属核心技能 SideEffects（7 项；SE#747 保留在 `effects/conditional-crit-priority.mjs`）：
 *   - 2265 (王·霜祲霞罚): 1 道寂杀之魄无视自身能力下降（同步接入 STAGE_VIEW），2 道无视护盾，3 道无视伤害限制
 *   - 2268 (凝寒止喧):     连击 90 次，对手每 50 点肃霜之禁 +10 次，自身处于能力提升时翻倍
 *   - 1482 (冰天花葬):     {0}% 令对手{1}，未触发则吸取对手能力提升状态（经 clearFoeStatUps 尊重锁强与触发光环）
 *   - 2143 (王·苍银之棺): 无视自身负先制等级
 *   - 2266 (王·苍银之棺): 为对手附加自身攻击值 {0}% 的肃霜之禁
 *   - 914  (王·苍银之棺): 若对手处于{0}状态则 {1} 回合内 {2}% 令对手使用的技能无效（绑施法者侧 actsOn:'foe'）
 *   - 1478 (傲视千川):     下 {0} 回合令对手无法主动切换精灵（绑施法者侧 actsOn:'foe' + delay:1）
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
  emitBattleLog,
  hasTraitOp,
  STAT_KEYS,
  hasStatUp,
  addStage,
} from '../kernel/index.mjs';
import {
  applyChanneledDamage,
  clearFoeStatUps,
} from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { applyStatusResult, engineStatusFromClient } from '../statuses.mjs';

const KEERDE_ID = 3886;
const eng = (idx) => engineStatusFromClient(idx);

function roundFromState(state, fallback = 0) {
  const r = state?.round ?? state?.turn ?? state?.currentRound ?? fallback;
  return typeof r === 'number' && Number.isFinite(r) ? r : fallback;
}

function hasAnyStatus(f) {
  if (!f || typeof f !== 'object') return false;
  return (Array.isArray(f.statuses) && f.statuses.length > 0) || Boolean(f.status);
}

function safeStatusCtx(c) {
  if (typeof c?.log === 'function' && typeof c?.random === 'function') return c;
  return {
    ...c,
    log: typeof c?.log === 'function' ? c.log : () => {},
    random: typeof c?.random === 'function' ? c.random : Math.random,
  };
}

function fallbackGrantTurn(fighter, id, turns, fields = {}) {
  if (!fighter) return null;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  const effect = {
    id,
    kind: 'turn',
    turns,
    hits: fields.hits ?? null,
    shield: null,
    bind: fields.bind ?? 'self',
  };
  if (turns == null || fields.countBased) effect.countBased = true;
  if (fields.delay) effect.delay = fields.delay;
  if (fields.gate) effect.gate = fields.gate;
  if (fields.born != null) effect.born = fields.born;
  if (fields.spec) effect.spec = fields.spec;
  fighter.effects = fighter.effects.filter((e) => e.id !== id);
  fighter.effects.push(effect);
  return effect;
}

function grantTurnEffect(h, fighter, id, turns, fields = {}) {
  if (h?.grantTurn) return h.grantTurn(fighter, id, turns, fields);
  return fallbackGrantTurn(fighter, id, turns, fields);
}

export function isKeerde1971(f) {
  if (!f || typeof f !== 'object') return false;
  if (hasTraitOp(f, 'spirit:3886:turnStart') || hasTraitOp(f, 'keerdeTurnStart')) return true;
  return f.monsterId === KEERDE_ID
    && (f.soul?.id === 'effectIcon:1971' || (f.traits?.length > 0 && f.soul?.id == null));
}

export function keerdeJishaLayers(f) {
  if (!f || typeof f !== 'object') return 0;
  const ts = f.traitState && typeof f.traitState === 'object' ? f.traitState : null;
  const v = ts?.['counter:jisha']?.n ?? ts?.keerdeJishaLayers ?? 0;
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : 0;
  return Math.max(0, Math.min(3, n));
}

export function keerdeAddJisha(f, delta = 1, log = null) {
  if (!f || typeof f !== 'object') return 0;
  const ts = ensureTraitState(f);
  const prev = keerdeJishaLayers(f);
  const next = Math.max(0, Math.min(3, prev + (typeof delta === 'number' ? delta : 1)));
  ts['counter:jisha'] = { k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: next };
  ts.keerdeJishaLayers = next;
  if (next !== prev) {
    emitBattleLog(log, `${f.name ?? '冰魄·柯尔德'} 获得寂杀之魄（当前 ${next}/3 道）`);
  }
  return next;
}

export function keerdeOnTrueDamageTaken(f, amount, state, log) {
  if (!f || typeof f !== 'object') return false;
  if ((state?.boss ?? 0) !== 0) return false;
  if (!(amount > 0) || !(f.hp > 0) || !isKeerde1971(f)) return false;
  const prev = keerdeJishaLayers(f);
  keerdeAddJisha(f, 1, log ?? null);
  return keerdeJishaLayers(f) > prev || prev >= 3;
}

export function keerdeSushuangOf(f) {
  if (!f || typeof f !== 'object') return 0;
  const ts = f.traitState && typeof f.traitState === 'object' ? f.traitState : null;
  const v = ts?.['counter:sushuang']?.n ?? ts?.keerdeSushuang ?? 0;
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : 0;
  return Math.max(0, Math.min(200, n));
}

export function keerdeAddSushuang(target, amount, log = null) {
  if (!target || typeof target !== 'object' || !(target.hp > 0)) return 0;
  const ts = ensureTraitState(target);
  const prev = keerdeSushuangOf(target);
  const add = typeof amount === 'number' && Number.isFinite(amount) ? Math.floor(amount) : 0;
  if (!(add > 0)) return prev;
  const next = Math.max(0, Math.min(200, prev + add));
  ts['counter:sushuang'] = { k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: next };
  ts.keerdeSushuang = next;
  if (next !== prev) {
    emitBattleLog(log, `${target.name ?? '目标'} 获得 ${next - prev} 点「肃霜之禁」（当前 ${next}/200 点）`);
  }
  return next;
}

export function keerdeClearSushuang(target, log = null) {
  if (!target || typeof target !== 'object') return 0;
  const ts = ensureTraitState(target);
  const prev = keerdeSushuangOf(target);
  delete ts['counter:sushuang'];
  ts.keerdeSushuang = 0;
  if (prev !== 0) {
    emitBattleLog(log, `${target.name ?? '目标'} 的「肃霜之禁」已清空`);
  }
  return 0;
}

export function keerdeDecaySushuang(target, foe, log = null, _reason = 'trigger') {
  if (!target || typeof target !== 'object') return 0;
  const ts = ensureTraitState(target);
  const prev = keerdeSushuangOf(target);
  if (prev <= 0) return 0;
  const jisha = isKeerde1971(foe) ? keerdeJishaLayers(foe) : 0;
  const drop = Math.max(0, 200 - 50 * jisha);
  const next = Math.max(0, prev - drop);
  if (next > 0) {
    ts['counter:sushuang'] = { k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: next };
  } else {
    delete ts['counter:sushuang'];
  }
  ts.keerdeSushuang = next;
  if (next !== prev) {
    emitBattleLog(log, `${target.name ?? '目标'} 的「肃霜之禁」减少 ${prev - next} 点（剩余 ${next} 点）`);
  }
  return prev - next;
}

export function keerdePriorityIgnoreCap(self, foe) {
  if (!isKeerde1971(self) || !(self.hp > 0)) return 0;
  const layers = keerdeJishaLayers(self);
  if (layers <= 0) return 0;
  const selfHasStatus = hasAnyStatus(self);
  const foeHasStatus = hasAnyStatus(foe);
  if (!selfHasStatus && !foeHasStatus) return 0;
  return selfHasStatus ? layers * 3 : layers;
}

export function keerdeOnSkillDamageReduced(self, foe, reducedAmt, state, log, blocksStatus = null, random = null) {
  if (!self || typeof self !== 'object') return false;
  if ((state?.boss ?? 0) !== 0) return false;
  if (!(reducedAmt > 0) || !isKeerde1971(self)) return false;
  const ts = ensureTraitState(self);
  if (reducedAmt < 200) {
    const round = roundFromState(state, getRound(state ? { state } : null));
    const prev = ts.keerdePendingTrueDmg;
    const prevAmt = prev && prev.round === round && typeof prev.amount === 'number' ? prev.amount : 0;
    ts.keerdePendingTrueDmg = { round, amount: prevAmt + reducedAmt };
    return true;
  }
  if (reducedAmt > 200 && keerdeJishaLayers(self) > 0 && foe?.hp > 0) {
    if (!blocksStatus?.(foe, 2)) {
      applyStatusResult(foe, 2, 3, log, self, random);
    }
    return true;
  }
  // reducedAmt === 200: do nothing.
  return false;
}

export function keerdeApplyIncomingSkillCap(state, attacker, defender, incomingDmg, log, { ignoreDamageLimit = false } = {}) {
  if ((state?.boss ?? 0) !== 0 || ignoreDamageLimit || !attacker || typeof incomingDmg !== 'number' || !(incomingDmg > 0)) {
    return { amount: incomingDmg, capped: false };
  }
  const cap = keerdeSushuangOf(attacker);
  if (cap <= 0 || incomingDmg <= cap) {
    return { amount: incomingDmg, capped: false };
  }
  emitBattleLog(log, `${attacker.name ?? '攻击方'} 受「肃霜之禁」限制，本次技能伤害不超过 ${cap} 点`);
  keerdeDecaySushuang(attacker, defender, log, 'cap');
  return { amount: cap, capped: true };
}

function hadJishaThisRound(self, round) {
  const ts = self?.traitState;
  if (ts && ts.keerdeHadJishaRound === round) {
    return Boolean(ts.keerdeHadJisha);
  }
  return keerdeJishaLayers(self) > 0;
}

function stealFoeUpViaStandardPipeline(c) {
  if (!c?.target || !c?.self) return false;
  const res = clearFoeStatUps(c, c.target);
  if (res.blocked) {
    c.log?.(`${c.target.name} 的能力提升受到保护，无法被吸取`);
    return false;
  }
  if (!res.changed) return false;
  const canBoost = !c.canStage || c.canStage(c.self, 1) !== false;
  if (canBoost) {
    for (const [k, delta] of Object.entries(res.clearedMap || {})) {
      if (delta > 0) addStage(c.self, k, delta);
    }
  }
  c.log?.(`${c.self.name} 吸取了 ${c.target.name} 的能力提升`);
  return true;
}

export const keerde3886 = defineSpirit({
  id: KEERDE_ID,
  slug: 'keerde',
  name: '冰魄·柯尔德',
  soulId: 'effectIcon:1971',
  coreMoveIds: [37809, 28973, 37810, 26781, 37811],
  soulTextIncludes: ['寂杀之魄', '肃霜之禁', '自身受到的技能伤害额外减少60%'],
  families: ['meta-keerde-3886'],
  assumptions: [
    '冰魄·柯尔德（1971）：寂杀之魄与肃霜之禁，自身受到的技能伤害额外减少60%（boss无效）',
  ],

  state: {
    onLeave(f, ctx) {
      if (!f || !ctx) return;
      if (ctx.reason === 'ko') {
        keerdeClearSushuang(f, ctx.log ?? null);
      } else if (ctx.reason === 'voluntarySwitch') {
        keerdeDecaySushuang(f, ctx.foe ?? null, ctx.log ?? null, 'switch');
      }
    },
  },

  rules: {
    [RULE_CHANNELS.IGNORE_FOE_PRIORITY]: {
      priority: 50,
      fn: ({ self, foe, foePriority }) => {
        if (!(foePriority > 0)) return false;
        const cap = keerdePriorityIgnoreCap(self, foe);
        return cap > 0 && foePriority <= cap;
      },
    },

    [RULE_CHANNELS.SKILL_DAMAGE_CAP]: {
      priority: 120,
      fn: ({ attacker, defender, amount, channel, ignoreDamageCap, state, log }) => {
        if ((channel !== 'attack' && channel !== 'red' && channel !== 'attribute') || (state?.boss ?? 0) !== 0 || !attacker) {
          return null;
        }
        const cap = keerdeSushuangOf(attacker);
        if (!(cap > 0)) return null;
        const res = keerdeApplyIncomingSkillCap(state, attacker, defender, amount, log, { ignoreDamageLimit: ignoreDamageCap });
        return { amount: res.amount, capped: res.capped, capPresent: true };
      },
    },

    [RULE_CHANNELS.STAGE_VIEW]: {
      priority: 80,
      fn: (view) => {
        const { viewer, move, state } = view;
        if (!viewer || (state?.boss ?? 0) !== 0 || !(viewer.hp > 0)) return false;
        if (move && (move.item || move.switch != null)) return false;
        let touched = false;
        if (isKeerde1971(viewer)) {
          const round = roundFromState(state, 0);
          const isAtk = !move || [1, 2].includes(Number(move.Category));
          if (!hadJishaThisRound(viewer, round) || isAtk) {
            view.ignoreFoeUp = true;
            touched = true;
          }
        }
        if (move && Array.isArray(move.SideEffect) && move.SideEffect.includes(2265) && keerdeJishaLayers(viewer) >= 1) {
          view.ignoreSelfDown = true;
          touched = true;
        }
        return touched;
      },
    },

    [RULE_CHANNELS.ON_TRUE_DAMAGE_TAKEN]: {
      priority: 50,
      fn: ({ fighter, amount, state, log }) => keerdeOnTrueDamageTaken(fighter, amount, state, log),
    },

    [RULE_CHANNELS.ON_SKILL_DAMAGE_REDUCED]: {
      priority: 50,
      fn: ({ defender, attacker, reducedAmount, state, log, random }) =>
        keerdeOnSkillDamageReduced(defender, attacker, reducedAmount, state, log, null, random),
    },
  },

  timings: {
    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || !(self.hp > 0)) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      if (ts.keerdePendingTrueDmg && ts.keerdePendingTrueDmg.round !== round) {
        ts.keerdePendingTrueDmg = { round, amount: 0 };
      }
      ts.keerdeHadJishaRound = round;
      ts.keerdeHadJisha = keerdeJishaLayers(self) > 0 ? 1 : 0;
      return true;
    },

    modifyOutgoing(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || !(self.hp > 0) || !isKeerde1971(self)) return false;
      ctx.ignoreFoeUp = true;
      return true;
    },

    modifyIncoming(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || !isKeerde1971(self)) return false;
      ctx.incomingMul = (ctx.incomingMul ?? 1) * 0.4;
      ctx.keerde60Track = true;
      ctx.trackReducedDamage = true;
      return true;
    },

    modifyDamage(ctx) {
      if (!isPvpBattle(ctx) || ctx.channel !== 'attribute') return false;
      const self = getSelf(ctx);
      if (!self || !isKeerde1971(self)) return false;
      ctx.incomingMul = (ctx.incomingMul ?? 1) * 0.4;
      ctx.keerde60Track = true;
      ctx.trackReducedDamage = true;
      return true;
    },

    beforeFoeSkill(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || !ctx.move || ctx.move.item || ctx.move.switch != null) return false;
      const fx = (self.effects || []).find(
        (e) => e.id === 914 && !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'blockAnySkill' && e.spec?.actsOn === 'foe',
      );
      if (!fx) return false;
      const chance = fx.spec.chance ?? 100;
      if (chance < 100 && (ctx.random?.() ?? Math.random()) * 100 >= chance) return false;
      ctx.skillNegated = true;
      ctx.log?.(`${foe.name} 受「王·苍银之棺」封锁，本次使用的「${ctx.move?.Name ?? '技能'}」无效`);
      return true;
    },

    afterAttack(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || !isKeerde1971(self) || !(foe.hp > 0)) return false;
      if (typeof ctx.dealtDamage === 'number' && !(ctx.dealtDamage > 0)) return false;
      if (typeof ctx.damageDealt === 'number' && !(ctx.damageDealt > 0)) return false;

      const round = getRound(ctx);
      const hadJisha = hadJishaThisRound(self, round);
      if (!hasStatUp(foe)) return false;

      let froze = false;
      if (!ctx.blocksStatus?.(foe, 16)) {
        const res = applyStatusResult(foe, 16, null, ctx.log ?? null, self, ctx.random ?? null);
        froze = res?.succeeded === true;
      }

      if (!hadJisha || !froze) {
        keerdeAddSushuang(foe, 200, ctx.log ?? null);
      }
      return true;
    },

    battlePhaseEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || !foe || !isKeerde1971(self)) return false;
      const ts = ensureTraitState(self);
      const round = getRound(ctx);
      const pending = ts.keerdePendingTrueDmg;
      if (!pending || pending.round !== round || !(pending.amount > 0)) return false;
      const amt = pending.amount;
      ts.keerdePendingTrueDmg = { round, amount: 0 };

      const meta = { channel: 'trueDamage', source: self };
      const dealTrue = (target) => {
        if (typeof ctx.damage === 'function') {
          const r = ctx.damage(target, amt, meta);
          return typeof r === 'number' && Number.isFinite(r) ? r : amt;
        }
        const r = applyChanneledDamage(
          { damage: ctx.damage, self, foe, log: ctx.log ?? null, state: ctx.state ?? null },
          target, amt, 'trueDamage', meta,
        );
        return typeof r === 'number' && Number.isFinite(r) ? r : amt;
      };

      let selfDealt = 0;
      let foeDealt = 0;
      if (self.hp > 0) selfDealt = dealTrue(self);
      if (!meta._keerdeCounted && selfDealt > 0) {
        meta._keerdeCounted = true;
        keerdeOnTrueDamageTaken(self, selfDealt, ctx.state ?? null, ctx.log ?? null);
      }
      if (foe.hp > 0) foeDealt = dealTrue(foe);
      return selfDealt > 0 || foeDealt > 0;
    },
  },

  sideEffects: {
    // 2265 (王·霜祲霞罚): 自身拥有1道寂杀之魄时无视自身能力下降，2道无视护盾，3道无视伤害限制
    2265: {
      shape: '',
      hooks: ['outgoing', 'modifyOutgoing'],
      label: '寂杀之魄无视自身下降/护盾/伤害限制',
      apply(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        const layers = keerdeJishaLayers(c.self);
        if (layers >= 1) c.ignoreSelfDown = true;
        if (layers >= 2) c.ignoreShield = true;
        if (layers >= 3) {
          c.ignoreDamageCap = true;
          c.ignoreDamageLimit = true;
        }
        return layers >= 1;
      },
    },

    // 2268 (凝寒止喧): 连续攻击对手{0}次，对手每有{1}点肃霜之禁额外攻击{2}次，自身处于能力提升状态时效果翻倍
    2268: {
      shape: 'nnn',
      hooks: ['hitCount'],
      label: '按肃霜之禁追加连击次数',
      apply: () => true,
      hitCount(args, _rand, _prio, self, target) {
        const [baseHits, step, perStep] = args;
        const ss = target ? keerdeSushuangOf(target) : 0;
        let hits = baseHits + Math.floor(ss / Math.max(1, step)) * perStep;
        if (STAT_KEYS.some((k) => (self?.stages?.[k] ?? 0) > 0)) hits *= 2;
        return Math.max(1, hits);
      },
    },

    // 1482 (冰天花葬): {0}%令对手{1}，未触发则吸取对手能力提升状态 (boss有效; SYS-05 标准消强管线)
    1482: {
      shape: 'cD',
      label: '概率异常未触发则吸取能力提升',
      after(c, a) {
        if (!c.self || !c.target || c.target.hp <= 0) return false;
        const [chance, stIdx] = a;
        const sid = eng(stIdx);
        const sc = safeStatusCtx(c);
        let inflicted = false;
        if (sid != null && rollStatusChance(sc, chance, { statusId: sid })) {
          inflicted = putStatus(sc, 'foe', sid, null);
        }
        if (inflicted) return true;
        return stealFoeUpViaStandardPipeline(c);
      },
    },

    // 2143 (王·苍银之棺): 无视自身负先制等级
    2143: {
      shape: '',
      hooks: ['priority'],
      label: '无视自身负先制',
      apply(c) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        c.ignoreNegativePriority = true;
        return true;
      },
    },

    // 2266 (王·苍银之棺): 为对手附加自身攻击值{0}%的肃霜之禁
    2266: {
      shape: 'p',
      label: '按自身攻击附加肃霜之禁',
      after(c, a) {
        if ((c.state?.boss ?? 0) !== 0 || c.hit === false || !c.target || c.target.hp <= 0) return false;
        const add = Math.floor(((c.self?.stats?.atk ?? 0) * a[0]) / 100);
        if (!(add > 0)) return false;
        keerdeAddSushuang(c.target, add, c.log);
        return true;
      },
    },

    // 914 (王·苍银之棺): 若对手处于{0}状态则{1}回合内{2}%令对手使用的技能无效（绑施法者侧 actsOn:'foe'，防换人/断回合洗掉）
    914: {
      shape: 'Dtc',
      label: '敌带指定异常则封其技能',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target || c.target.hp <= 0) return false;
        const [stIdx, turns, chance] = a;
        const sid = eng(stIdx);
        if (sid == null) return false;
        if (!(c.target.statuses || []).some((s) => s.id === sid)) return false;
        grantTurnEffect(h, c.self, 914, turns, {
          bind: 'self',
          spec: { op: 'blockAnySkill', actsOn: 'foe', chance },
        });
        c.log?.(`${c.target.name} 处于指定异常状态，${turns} 回合内使用的技能无效`);
        return true;
      },
    },

    // 1478 (傲视千川): 下{0}回合令对手无法主动切换精灵（施法者侧绑定 actsOn:'foe' + delay:1）
    1478: {
      shape: 't',
      label: '令对手无法主动切换精灵',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0 || !c.self || !c.target) return false;
        const [turns] = a;
        grantTurnEffect(h, c.self, 1478, turns, {
          delay: 1,
          bind: 'self',
          spec: { op: 'switchBlock', actsOn: 'foe' },
        });
        c.log?.(`${c.target.name} 下 ${turns} 回合内无法主动切换精灵`);
        return true;
      },
    },
  },
});

registerSpiritPlugin(keerde3886, { replace: true });
