/**
 * #3432 柯尔霍德 (effectIcon:2150) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP，meta-korhode-2150）：
 *   1. 弥沦之镜被动（korhodeMirrorPassive）：受伤减伤与造伤回血均按占当前体力百分比计算（上限 50%），
 *      累计每满 500 点获得 1 面弥沦之镜（上限 4 面）；
 *   2. 回合开始时：若自身体力低于 1/2，当回合先制 +1 且攻击伤害提升 100%；若高于 1/2 标记 korhodeHigh；
 *   3. 战斗阶段结束：解除对手全部附属类异常（若拥有弥沦之镜则按镜面数转移并回血 30% 及全技能 PP+1）；
 *      若高血标记生效，附加对手当回合执行过的异常，若自身异常数与对手不同且自身有异常，
 *      则解除自身全部异常，为对手附加 (解除数量 * 2) 回合没夜之月。
 * - 专属核心技能 SideEffects (SE #871, #928 为多精灵共享，保留在 shared files):
 *   - 1231: 概率异常，未触发则附加最大体力百分比伤害
 *   - 2001: 对手强化时消除回合类效果并概率附加指定回合异常 (skillEffect)
 *   - 2504: 无视对手正先制，命中后本次在场失效 (RULE_CHANNELS.IGNORE_FOE_PRIORITY)
 *   - 2577: 对手处于指定状态时监控另一状态结束归零体力
 *   - 2578: 将对方的月类星体转移至己方
 *   - 2579: 双方异常回合减 N 并触发异常或没夜之月
 *   - 2590: 按弥沦之镜吸取对手体力并等比增伤
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  registerStayStateKeys,
  ensureTraitState,
} from '../kernel/index.mjs';

registerStayStateKeys(['used:2504']);
import {
  hasStatUp,
  applyOutgoingAmp,
} from '../effects/ops.mjs';
import {
  STATUS_DEFS,
  engineStatusFromClient,
  reduceStatusTurns,
  applyStatusResult,
  clearStatuses,
} from '../statuses.mjs';
import {
  putStatus,
  rollStatusChance,
} from '../effects/conditional-status.mjs';

const eng = (idx) => engineStatusFromClient(idx);

export const KORHODE_2150_ASSUMPTION = '柯尔霍德（2150 觉醒）：受伤减伤与造伤回血均按当前体力比例计算（上限 50%），累计每满 500 获 1 面弥沦之镜（上限 4 面）；没夜之月回合开始按剩余回合数附加魇昧并禁止对柯尔霍德附加非限制类异常。';

export function mirrorCount(fighter) {
  return Math.max(0, Math.min(4, fighter?.traitState?.['counter:mirror']?.n ?? 0));
}

export function addMirrorProgress(fighter, points, log) {
  if (!(points > 0)) return 0;
  const st = ensureTraitState(fighter);
  const pool = st['counter:mirrorPool'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  const mir = st['counter:mirror'] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
  pool.n = (pool.n ?? 0) + Math.floor(points);
  let gained = 0;
  while (pool.n >= 500 && mir.n < 4) {
    pool.n -= 500;
    mir.n++;
    gained++;
  }
  st['counter:mirrorPool'] = pool;
  st['counter:mirror'] = mir;
  if (gained > 0) log?.(`${fighter.name} 获得 ${gained} 面弥沦之镜（当前 ${mir.n} 面）`);
  return gained;
}

export function grantMoonNight(h, c, target, owner, turns) {
  if (!(turns > 0)) return false;
  const existing = (target.effects || []).find((e) => e.spec?.op === 'moonNight');
  if (existing) {
    existing.turns = Math.max(existing.turns ?? 0, turns);
    existing.spec.ownerId = owner.monsterId;
  } else {
    target.effects.push({
      id: 2579,
      kind: 'turn',
      turns,
      hits: null,
      shield: null,
      bind: 'target',
      spec: { op: 'moonNight', celestialKind: 'moon', ownerId: owner.monsterId },
    });
  }
  c.log(`${target.name} 被附加 ${turns} 回合没夜之月`);
  return true;
}

export function compileKorhodeSoul(text) {
  if (!text.includes('弥沦之镜') || !text.includes('没夜之月')) return null;
  const rules = [
    { op: 'korhodeMirrorPassive' },
    { hook: 'modifyIncoming', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'korhodeIncomingReduce' }] },
    { hook: 'afterAttackDamage', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'korhodeOutgoingHeal' }] },
    {
      hook: 'turnStart',
      if: [{ op: 'affectedBoss', value: 0 }],
      then: [
        {
          if: [{ op: 'hpBelow', fraction: 2, rel: 'lt' }],
          then: [
            {
              duration: 'thisTurn',
              actions: [
                { hook: 'priority', op: 'addPriority', n: 1 },
                { hook: 'modifyOutgoing', op: 'mulOutgoing', pct: 100 },
              ],
            },
          ],
        },
        {
          if: [{ op: 'hpBelow', fraction: 2, rel: 'gt' }],
          then: [
            { op: 'markRound', key: 'korhodeHigh' },
          ],
        },
      ],
    },
    { hook: 'turnEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'korhodeTurnEnd' }] },
  ];
  return { supported: true, rules, families: ['meta-korhode-2150'], assumptions: [KORHODE_2150_ASSUMPTION] };
}

export const compileKorhode2150 = compileKorhodeSoul;

export const keerhuode3432 = defineSpirit({
  id: 3432,
  slug: 'keerhuode',
  name: '柯尔霍德',
  soulId: 'effectIcon:2150',
  coreMoveIds: [29465, 38551, 38552, 38553, 25652, 25653],
  soulTextIncludes: ['弥沦之镜', '没夜之月'],
  families: ['meta-korhode-2150'],
  assumptions: [KORHODE_2150_ASSUMPTION],
  compilerPriority: 200,

  primitives: {
    korhodeMirrorPassive() {
      return false;
    },

    // 柯尔霍德 (2150) 受伤按占当前体力百分比减伤（上限50%），累计减伤每500获1面弥沦之镜
    korhodeIncomingReduce(_node, ctx) {
      if (ctx.approx) return false;
      const base = ctx.incoming ?? ctx.incomingBase ?? ctx.strikeDamage ?? 0;
      const hp = Math.max(1, ctx.self.hp);
      if (!(base > 0)) return false;
      const pct = Math.min(50, Math.floor((base * 100) / hp));
      if (pct <= 0) return false;
      ctx.incomingMul *= (100 - pct) / 100;
      const reduced = Math.floor((base * pct) / 100);
      ctx.log(`${ctx.self.name} 魂印减伤 ${pct}%（减少 ${reduced} 点）`);
      addMirrorProgress(ctx.self, reduced, ctx.log);
      return true;
    },

    // 柯尔霍德 (2150) 造伤按占自身体力百分比回血（上限50%），累计回血每500获1面弥沦之镜
    korhodeOutgoingHeal(_node, ctx) {
      if (ctx.approx) return false;
      const dealt = ctx.dealt ?? 0;
      const hp = Math.max(1, ctx.self.hp);
      if (!(dealt > 0)) return false;
      const pct = Math.min(50, Math.floor((dealt * 100) / hp));
      if (pct <= 0) return false;
      const amount = Math.floor((dealt * pct) / 100);
      const gained = ctx.heal(ctx.self, amount);
      if (gained > 0) {
        ctx.log(`${ctx.self.name} 魂印按 ${pct}% 恢复 ${gained} 点体力`);
        addMirrorProgress(ctx.self, gained, ctx.log);
      }
      return gained > 0;
    },

    // 柯尔霍德 (2150) 战斗阶段结束：解除/转移对手附属类异常，以及高血时反附加异常与没夜之月
    korhodeTurnEnd(_node, ctx) {
      if (ctx.approx) return false;
      const self = ctx.self;
      const foe = ctx.foe;
      if (self.hp <= 0 || !foe || foe.hp <= 0) return false;

      // 1. 附属类异常（tab === 3）解除或按弥沦之镜面数转移
      const foeAff = (foe.statuses || []).filter((s) => STATUS_DEFS[s.id]?.tab === 3);
      const mirrors = mirrorCount(self);
      if (foeAff.length) {
        if (mirrors <= 0) {
          foe.statuses = foe.statuses.filter((s) => STATUS_DEFS[s.id]?.tab !== 3);
          ctx.log(`${self.name} 解除了 ${foe.name} 的全部附属类异常状态`);
        } else {
          const pool = foeAff.slice();
          const take = Math.min(mirrors, pool.length);
          const picked = [];
          for (let i = 0; i < take; i++) {
            const j = Math.floor(ctx.random() * pool.length);
            picked.push(pool.splice(j, 1)[0]);
          }
          foe.statuses = foe.statuses.filter((s) => STATUS_DEFS[s.id]?.tab !== 3);
          for (const st of picked) {
            self.statuses = (self.statuses || []).filter((s) => s.id !== st.id);
            self.statuses.push({ ...st });
            const gained = ctx.heal(self, Math.floor(self.maxHp * 0.3));
            for (const slot of self.moves || []) slot.pp = Math.min(slot.maxPp, slot.pp + 1);
            ctx.log(`${self.name} 转移了 ${STATUS_DEFS[st.id]?.name}，恢复 ${gained} 点体力并全技能 PP+1`);
          }
        }
      }

      // 2. 若回合开始时自身体力高于 1/2：附加对手当回合执行过的异常，再比较异常数差并挂没夜之月
      const st = ensureTraitState(self);
      const highMark = st['mark:korhodeHigh'];
      const roundNum = ctx.state?.round ?? ctx.round ?? 0;
      if (highMark?.a === 1 && highMark.b === roundNum) {
        const attempted = Array.isArray(foe.roundInflictIds) ? [...foe.roundInflictIds] : [];
        for (const sid of attempted) {
          const def = STATUS_DEFS[sid];
          if (!def) continue;
          const ignoreImmunity = Boolean(self?._shenhunIgnoreStatus);
          if (ignoreImmunity || !ctx.blocksStatus?.(foe, sid)) {
            applyStatusResult(foe, sid, null, ctx.log, self, ctx.random, { ignoreImmunity });
          }
        }
        const selfCount = self.statuses?.length ?? 0;
        const foeCount = foe.statuses?.length ?? 0;
        if (selfCount !== foeCount && selfCount > 0) {
          const cleared = selfCount;
          clearStatuses(self, ctx);
          const moonTurns = cleared * 2;
          const existing = (foe.effects || []).find((e) => e.spec?.op === 'moonNight');
          if (existing) {
            existing.turns = (existing.turns ?? 0) + moonTurns;
            existing.spec.ownerId = self.monsterId;
          } else {
            foe.effects.push({
              id: 2579,
              kind: 'turn',
              turns: moonTurns,
              hits: null,
              shield: null,
              bind: 'target',
              spec: { op: 'moonNight', celestialKind: 'moon', ownerId: self.monsterId },
            });
          }
          ctx.log(`${self.name} 解除自身 ${cleared} 种异常状态，为 ${foe.name} 附加 ${moonTurns} 回合没夜之月`);
        }
      }
      return true;
    },
  },

  soulRules: [
    { op: 'korhodeMirrorPassive' },
    { hook: 'modifyIncoming', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'korhodeIncomingReduce' }] },
    { hook: 'afterAttackDamage', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'korhodeOutgoingHeal' }] },
    {
      hook: 'turnStart',
      if: [{ op: 'affectedBoss', value: 0 }],
      then: [
        {
          if: [{ op: 'hpBelow', fraction: 2, rel: 'lt' }],
          then: [
            {
              duration: 'thisTurn',
              actions: [
                { hook: 'priority', op: 'addPriority', n: 1 },
                { hook: 'modifyOutgoing', op: 'mulOutgoing', pct: 100 },
              ],
            },
          ],
        },
        {
          if: [{ op: 'hpBelow', fraction: 2, rel: 'gt' }],
          then: [
            { op: 'markRound', key: 'korhodeHigh' },
          ],
        },
      ],
    },
    { hook: 'turnEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'korhodeTurnEnd' }] },
  ],

  rules: {
    [RULE_CHANNELS.IGNORE_FOE_PRIORITY]: {
      fn: ({ self, move, foePriority }) => Boolean(
        move?.SideEffect?.includes(2504) && !self?.traitState?.['used:2504']?.a && foePriority > 0
      ),
      priority: 10,
    },
  },

  sideEffects: {
    // 1231: 概率异常，未触发则附加最大体力百分比伤害
    1231: (h) => ({
      shape: 'cDf',
      label: '概率异常，未触发则附加最大体力百分比伤害',
      hooks: ['afterAttack'],
      apply(c, a) {
        if (rollStatusChance(c, a[0]) && putStatus(c, 'foe', eng(a[1]))) return true;
        const n = h.applyPink(c, c.target, c.target.maxHp / a[2]);
        c.log(`${c.target.name} 受到 ${n} 点百分比伤害`);
        return n > 0;
      },
    }),

    // 2001: 对手强化时消除回合类效果并概率附加指定回合异常
    2001: {
      shape: 'cSt',
      label: '对手强化时消除回合类效果并概率附加指定回合异常',
      hooks: ['skillEffect'],
      apply(c, a) {
        if (!hasStatUp(c.target)) return false;
        const r = c.clearRound(c.target);
        if (r.blocked) c.log(`${c.target.name} 的回合类效果受保护，消除失败`);
        else if (r.cleared === 0) c.log(`${c.target.name} 没有可消除的回合类效果`);
        else c.log(`${c.target.name} 的 ${r.cleared} 个回合类效果被消除`);
        if (!rollStatusChance(c, a[0])) return false;
        return putStatus(c, 'foe', eng(a[1]), a[2]);
      },
    },

    // 2504: 无视对手正先制，命中后本次在场失效
    2504: {
      shape: '',
      label: '无视对手正先制，命中后本次在场失效',
      hooks: ['afterAttack'],
      apply(c) {
        if (!c.self.traitState) c.self.traitState = {};
        c.self.traitState['used:2504'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
        return true;
      },
    },

    // 2578: 将对方的月类星体转移至己方
    2578: {
      shape: '',
      label: '将对方的月类星体转移至己方',
      hooks: ['afterAttack'],
      apply(c) {
        const moons = (c.target.effects || []).filter(
          (e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.celestialKind === 'moon'
        );
        if (!moons.length) return false;
        c.target.effects = c.target.effects.filter((e) => !moons.includes(e));
        for (const moon of moons) {
          c.self.effects.push({ ...moon, bind: 'self', spec: { ...moon.spec } });
        }
        c.log(`${c.self.name} 将对方的月类星体转移至己方`);
        return true;
      },
    },

    // 2579: 双方异常回合减N并触发异常或没夜之月
    2579: (h) => ({
      shape: 'ncDcD',
      label: '双方异常回合减N并触发异常或没夜之月',
      hooks: ['afterAttack'],
      apply(c, a) {
        const endCtx = { damage: c.damage, random: c.random, log: c.log, canStage: c.canStage };
        const selfReduced = reduceStatusTurns(c.self, a[0], endCtx);
        const foeReduced = reduceStatusTurns(c.target, a[0], endCtx);
        let applied = false;
        if (selfReduced && rollStatusChance(c, a[1])) applied = putStatus(c, 'foe', eng(a[2])) || applied;
        if (foeReduced && rollStatusChance(c, a[3])) applied = putStatus(c, 'foe', eng(a[4])) || applied;
        if (!selfReduced && !foeReduced) {
          const turns = 1 + mirrorCount(c.self);
          applied = grantMoonNight(h, c, c.target, c.self, turns) || applied;
        }
        return selfReduced || foeReduced || applied;
      },
    }),

    // 2577: 对手处于指定状态时监控另一状态结束归零体力
    2577: (h) => ({
      shape: 'DDn',
      label: '对手处于指定状态时监控另一状态结束归零体力',
      hooks: ['afterAttack'],
      apply(c, a) {
        const reqId = eng(a[0]);
        const watchId = eng(a[1]);
        if (!(c.target.statuses || []).some((s) => s.id === reqId)) return false;
        h.grantTurn(c.target, 2577, 5, { spec: { op: 'statusExpireKill', statusId: watchId, targetHp: a[2] } });
        c.log(`${c.target.name} 在 5 回合内若${STATUS_DEFS[watchId]?.name}结束，体力值将归 ${a[2]}`);
        return true;
      },
    }),

    // 2590: 按弥沦之镜吸取对手体力并等比增伤
    2590: (h) => ({
      shape: 'pp',
      label: '按弥沦之镜吸取对手体力并等比增伤',
      hooks: ['outgoing', 'afterAttack'],
      apply(c, a) {
        const pct = a[0] + mirrorCount(c.self) * a[1];
        if (c.hook === 'outgoing') {
          return applyOutgoingAmp(c, pct, { extra: true });
        }
        const amount = Math.floor((c.target.maxHp * pct) / 100);
        const { removed, gained } = h.skillDrain(c, c.target, amount);
        h.logDrain(c, removed, gained);
        return removed > 0 || gained > 0;
      },
    }),
  },
});

registerSpiritPlugin(keerhuode3432);
