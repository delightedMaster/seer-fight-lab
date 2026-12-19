/**
 * #4995 镇世神岳·玄武 (effectIcon:2144) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:2144`，`boss无效`）：
 *   1. 战斗开始时（onBattleStart / onEntry，一次性）：将双防之和的 15% 永久叠加至除速度外的五维（含 maxHp 与 hp）。
 *   2. 存活于出战背包时：
 *      - 双方主动下场均视作驱逐下场（`RULE_CHANNELS.FORCE_VOLUNTARY_SWITCH_AS_EXPEL`）；
 *      - 己方全队系别无法被对手剥离（`RULE_CHANNELS.BLOCK_TYPE_CHANGE`）。
 *   3. 回合开始时（turnStart）：若自身不处于能力提升状态，己方免疫下 1 次异常状态（写入 `sideState.teamImmuneStatusCharges`，
 *      保留 M1 S3 修复）且自身当回合免疫秒杀（`RULE_CHANNELS.IMMUNE_INSTANT_KILL`）。
 *   4. 对手执行概率 < 100% 的异常附加效果时（`RULE_CHANNELS.ON_STATUS_CHANCE`）：获得 1 层「气吞山河」
 *      （每回合至多 1 层，上限 5 层，下场保留；每层 ±20% 加算通用增/减伤；满 5 层永久「八方真武帝」）。
 *   5. 双方先出手时（afterSkill / `ON_FOE_SKILL_COMPLETE`）：令对手 PP 最低首位技能 PP-1；若为 0 则恢复自身全部 PP 并获 2 回合「八方真武帝」。
 *   6. 双方后出手后（afterSkill / `ON_FOE_SKILL_COMPLETE`）：恢复双防之和 25% 的体力并附加**实际恢复量**的百分比伤害
 *      （吃月亮 II 类，保留 M3-C S6 修复）；若对手免疫百分比伤害则改为令对手石化且自身获 2 回合「八方真武帝」。
 *   7. 「八方真武帝」：必中且强制执行命中效果（`RULE_CHANNELS.BYPASS_PRE_CAST_NEGATION`），
 *      免疫攻击/属性/固伤/百分比伤害（攻击伤经 `RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK`，其余经 `modifyDamage`）。
 * - 专属核心技能 SideEffects（10 项；共享 SE 1208/1304/1056/1674/1856/2105 留存原批次）：
 *   - 165  (狭间神识, Cat 4 留 after): 2 回合内每回合双防 +2
 *   - 1119 (记忆铭刻): `skillEffect` 消除双方能力提升（`clearFoeStatUps`，修复 M1-2 / SYS-05），成功则下 1 回合先制 +2
 *   - 1447 (百烈万军破): 自身体力 > 1/3 时 100% 令对手束缚（id:28）
 *   - 1852 (质点仪式, Cat 4 留 after): 有强化则自清强化，无强化则全属性 +1
 *   - 2012 (帕诺·七星阵列): 击败对手则对手下回合攻击技能无效（不可穿击杀盔）
 *   - 2157 (百烈万军破): 防/特防强化分别视为攻/特攻强化（与原有强化相加，上限 +6）
 *   - 2271 (狭间神识, Cat 4 留 after): 4 回合内强化被消/吸 100% 石化，未触发下 2 次必暴
 *   - 2422 (百烈万军破): 额外将自身护盾值计入攻击/特攻值
 *   - 2592 (帕诺·七星阵列): 未造成攻击伤害时附加自身防御值 100% 固定伤害（保留 M2 M5-3 `a[0]===0` 修复）
 *   - 2593 (记忆铭刻): 技能无效时消除对手回合类效果并令对手石化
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
  healSafe,
  hasTraitOp,
  restoreAllMovePp,
  STAT_KEYS,
  clearStageSign,
  wasDamagePreventedOrResisted,
} from '../kernel/index.mjs';
import {
  applyChanneledDamageResult,
  applyOutgoingAmp,
  clearFoeStatUps,
} from '../effects/ops.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';
import { grantTeamStatusImmune } from '../effects/meta-batch1.mjs';
import { applyStatusResult, engineStatusFromClient } from '../statuses.mjs';

export const XUANWU_ID = 4995;

const eng = (idx) => engineStatusFromClient(idx);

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

function teamOf(state, side) {
  if (Array.isArray(state?.teams?.[side])) return state.teams[side];
  const f = state?.fighters?.[side];
  return f ? [f] : [];
}

function statByClientCode(f, code) {
  // Client stat index: 0=atk, 1=def, 2=spAtk, 3=spDef, 4=spd, 5=hp
  const map = ['atk', 'def', 'spAtk', 'spDef', 'spd', 'hp'];
  const k = map[code] ?? 'spd';
  return k === 'hp' ? f.maxHp : (f.stats?.[k] ?? 300);
}

function hasXuanwuSoul(f) {
  if (!f || f.monsterId !== XUANWU_ID || f.vanished) return false;
  return hasTraitOp(f, 'spirit:4995:turnStart')
    || hasTraitOp(f, 'xuanwuTurnStart');
}

// =================== 镇世神岳·玄武 (2144) Helpers ===================

export function hasAliveXuanwuInBag(state) {
  if (!state || !isPvpBattle(state)) return false;
  for (let s = 0; s < 2; s++) {
    for (const f of teamOf(state, s)) {
      if (f && f.hp > 0 && hasXuanwuSoul(f)) {
        return true;
      }
    }
  }
  return false;
}

export function xuanwuBlocksTypeStrip(state, target, source) {
  if (!state || !isPvpBattle(state) || !target) return false;
  const tSide = findSide(state, target);
  if (tSide < 0) return false;
  const sSide = source ? findSide(state, source) : 1 - tSide;
  if (sSide === tSide) return false; // 仅对手剥离受阻
  return teamOf(state, tSide).some((f) => f && f.hp > 0 && hasXuanwuSoul(f));
}

export function qitunLayers(f) {
  return Math.max(0, Math.min(5, f?.traitState?.['counter:qitun']?.n ?? 0));
}

export function hasBafangZhenwudi(f) {
  if (!f) return false;
  if (f.traitState?.['xuanwu:bafangPerm']?.a === 1) return true;
  return (f.effects || []).some((e) => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'bafangZhenwudi');
}

function grantBafangTurns(fighter, turns, log) {
  if (!fighter || fighter.hp <= 0 || !(turns > 0)) return;
  if (!Array.isArray(fighter.effects)) fighter.effects = [];
  const ex = fighter.effects.find((e) => e.spec?.op === 'bafangZhenwudi');
  if (ex) ex.turns = Math.max(ex.turns ?? 0, turns);
  else {
    fighter.effects.push({
      id: 2144,
      kind: 'turn',
      turns,
      hits: null,
      shield: null,
      bind: 'self',
      origin: 'soul',
      spec: { op: 'bafangZhenwudi' },
    });
  }
  log?.(`${fighter.name} 获得 ${turns} 回合「八方真武帝」`);
}

export function gainQitunLayer(fighter, round, log) {
  if (!fighter || fighter.hp <= 0) return false;
  const st = ensureTraitState(fighter);
  const cur = qitunLayers(fighter);
  if (cur >= 5) return false;
  if (st['xuanwu:qitunRound']?.b === round) return false;
  const next = cur + 1;
  st['counter:qitun'] = { k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: next };
  st['xuanwu:qitunRound'] = { k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0 };
  log?.(`${fighter.name} 获得 1 层「气吞山河」（当前 ${next}/5 层）`);
  if (next >= 5) {
    st['xuanwu:bafangPerm'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
    log?.(`${fighter.name}「气吞山河」达到 5 层，本场战斗永久拥有「八方真武帝」！`);
  }
  return true;
}

export function onStatusChanceXuanwu(state, attacker, victim, chancePct, log) {
  if (!state || !isPvpBattle(state) || !victim || victim.hp <= 0) return false;
  if (attacker === victim) return false;
  if (!(chancePct < 100)) return false;
  if (hasXuanwuSoul(victim)) {
    return gainQitunLayer(victim, state.round ?? 0, log);
  }
  return false;
}

function triggerXuanwuActBranch(ctx, actorMovedFirst) {
  const self = getSelf(ctx);
  const foe = getFoe(ctx);
  if (!self || self.hp <= 0 || !foe || actorMovedFirst == null) return false;
  if (actorMovedFirst === true) {
    // 双方先出手时：令对手 PP 值最低的首位技能 PP-1，若为 0 则自身恢复所有 PP 并获 2 回合八方真武帝
    const moves = foe.moves || [];
    let low = null;
    for (const m of moves) {
      if (low == null || m.pp < low.pp) low = m;
    }
    if (low) {
      if (low.pp > 0) {
        low.pp = Math.max(0, low.pp - 1);
        ctx.log?.(`${self.name} 触发先手分支：令 ${foe.name} PP 最低的首位技能 PP-1（剩余 ${low.pp}）`);
      } else {
        restoreAllMovePp(self);
        ctx.log?.(`${self.name} 触发先手分支：对手最低 PP 技能为 0，恢复自身所有 PP`);
        if (!ctx.observed) grantBafangTurns(self, 2, ctx.log);
      }
    }
  } else {
    // 双方后出手后：吃月亮 II 类（实际恢复量 g）+ 免粉改石化与 2 回合八方真武帝
    const amt = Math.floor(((self.stats.def + self.stats.spDef) * 25) / 100);
    const g = healSafe(ctx, self, amt);
    const pinkAmt = g;
    if (pinkAmt > 0 && foe.hp > 0) {
      const res = applyChanneledDamageResult(ctx, foe, pinkAmt, 'percent');
      if (!ctx.observed && wasDamagePreventedOrResisted(res) && res.reason !== 'subjugated') {
        if (!ctx.blocksStatus?.(foe, 9)) {
          applyStatusResult(foe, 9, null, ctx.log, self, ctx.random);
        }
        grantBafangTurns(self, 2, ctx.log);
      }
    }
  }
  return true;
}

function applyXuanwuBattleStart(ctx) {
  if (isApprox(ctx)) return false;
  const self = getSelf(ctx);
  if (!self) return false;
  const st = ensureTraitState(self);
  if (!st['once:xuanwuStat']) {
    st['once:xuanwuStat'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
    const add = Math.floor(((self.stats.def + self.stats.spDef) * 15) / 100);
    for (const k of ['atk', 'def', 'spAtk', 'spDef']) self.stats[k] += add;
    self.maxHp += add;
    self.hp += add;
    ctx.log?.(`${self.name} 双防 15%（+${add}）转化至除速度外全能力`);
  }
  return true;
}

export const xuanwu4995 = defineSpirit({
  id: XUANWU_ID,
  slug: 'xuanwu',
  name: '镇世神岳·玄武',
  soulId: 'effectIcon:2144',
  coreMoveIds: [38548, 29463, 29464, 38549, 38550],
  soulTextIncludes: ['自身双防值的15%提升至速度外的能力值', '八方真武帝'],
  families: ['meta-xuanwu-2144'],
  assumptions: [
    '镇世神岳·玄武（2144）：开局双防 15% 累加至速度外全能力；在包内双方主动下场视作驱逐且己方系别不可被剥离；无强化回合初己方免下 1 次异常且当回合免秒杀；对手执行<100%异常获气吞山河（±20%/层，满5层永久八方真武帝）；双方先手削最低PP首位（为0回满PP+2回合八方真武帝），双方后手回双防25%并附实际恢复量粉伤（免粉改石化+2回合八方真武帝）。',
  ],

  rules: {
    // S3: 回合初无强化时当回合免疫秒杀
    [RULE_CHANNELS.IMMUNE_INSTANT_KILL]: {
      priority: 10,
      fn: ({ state, target, log }) => {
        if (!isPvpBattle(state) || target?.traitState?.['xuanwu:immuneKill']?.b !== (state?.round ?? -1)) return false;
        log?.(`${target.name} 当回合免疫秒杀！`);
        return true;
      },
    },

    // S5 / S6: 对手先/后手行动完成后触发对应分支
    [RULE_CHANNELS.ON_FOE_SKILL_COMPLETE]: {
      priority: 100,
      fn: ({ ctx, actorMovedFirst }) => {
        if (!ctx || isApprox(ctx) || !isPvpBattle(ctx.state)) return false;
        const self = getSelf(ctx);
        if (!self || self.hp <= 0 || !hasXuanwuSoul(self)) return false;
        return triggerXuanwuActBranch(ctx, actorMovedFirst);
      },
    },

    // S2: 存活于背包时阻断对手剥离己方系别
    [RULE_CHANNELS.BLOCK_TYPE_CHANGE]: {
      priority: 10,
      fn: ({ state, target, source }) => xuanwuBlocksTypeStrip(state, target, source),
    },

    // S4: 对手执行概率 < 100% 的异常附加效果时叠「气吞山河」
    [RULE_CHANNELS.ON_STATUS_CHANCE]: {
      priority: 30,
      fn: ({ state, attacker, victim, chance, log }) => {
        const effVictim = victim ?? (state?.fighters && attacker ? (() => {
          const aSide = findSide(state, attacker);
          return aSide >= 0 ? state.fighters[1 - aSide] : null;
        })() : null);
        return onStatusChanceXuanwu(state, attacker, effVictim, chance, log);
      },
    },

    // S2: 存活于背包时双方主动下场视作驱逐下场
    [RULE_CHANNELS.FORCE_VOLUNTARY_SWITCH_AS_EXPEL]: {
      priority: 10,
      fn: ({ state }) => hasAliveXuanwuInBag(state),
    },

    // 八方真武帝: 必中且强制执行命中效果（绕过狮盔/封属/龙威等命中前无效）
    [RULE_CHANNELS.BYPASS_PRE_CAST_NEGATION]: {
      priority: 10,
      fn: ({ fighter, state }) => isPvpBattle(state) && hasBafangZhenwudi(fighter),
    },

    // 八方真武帝: Phase 9 BLOCK 免疫攻击伤害
    [RULE_CHANNELS.INTERCEPT_ATTACK_BLOCK]: {
      priority: 15,
      fn: ({ target, amount, state, log }) => {
        if (!isPvpBattle(state) || !(amount > 0) || !hasBafangZhenwudi(target)) return false;
        log?.(`${target.name}「八方真武帝」免疫攻击伤害`);
        return true;
      },
    },
  },

  timings: {
    // S1 开局双防 15% 转化至除速度外五维
    onBattleStart(ctx) {
      if (!isPvpBattle(ctx)) return false;
      return applyXuanwuBattleStart(ctx);
    },

    onEntry(ctx) {
      if (!isPvpBattle(ctx)) return false;
      return applyXuanwuBattleStart(ctx);
    },

    // S3 无强化回合初己方免下 1 次异常（团队共享次免）+ 当回合免秒杀
    turnStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      const hasUp = STAT_KEYS.some((k) => (self.stages?.[k] ?? 0) > 0);
      if (!hasUp) {
        grantTeamStatusImmune(null, ctx, self, 2144, 1, { mode: 'max' });
        const st = ensureTraitState(self);
        st['xuanwu:immuneKill'] = { k: 'mark', a: 1, p: 0, l: 0, b: getRound(ctx), e: 0 };
      }
      return true;
    },

    // S4 气吞山河每层 +20% 通用增伤（加算）
    modifyOutgoing(ctx) {
      if (!isPvpBattle(ctx) || !ctx.move || ![1, 2].includes(Number(ctx.move.Category))) return false;
      const layers = qitunLayers(getSelf(ctx));
      if (layers <= 0) return false;
      applyOutgoingAmp(ctx, layers * 20, { extra: false });
      return true;
    },

    // S4 气吞山河每层 -20% 通用减伤（加算）
    modifyIncoming(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const layers = qitunLayers(getSelf(ctx));
      if (layers <= 0) return false;
      ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + layers * 20;
      return true;
    },

    // 八方真武帝 免疫固伤/百分比/属性伤害及非自身直伤
    modifyDamage(ctx) {
      if (!isPvpBattle(ctx)) return false;
      const self = getSelf(ctx);
      if (!hasBafangZhenwudi(self)) return false;
      if (ctx.channel === 'fixed' || ctx.channel === 'percent' || ctx.channel === 'attribute'
          || (ctx.channel === 'direct' && ctx.source && ctx.source !== self)) {
        ctx.incomingMul = 0;
        return true;
      }
      return false;
    },

    // S5 / S6 己方先/后手行动后触发对应分支
    afterSkill(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      if (!self || self.hp <= 0 || !foe) return false;
      return triggerXuanwuActBranch(ctx, ctx.movedFirst ?? null);
    },
  },

  sideEffects: {
    // 165 (狭间神识, Cat 4 留 after): {0} 回合内每回合防御和特防 +{1}
    165: {
      shape: 'td',
      label: '每回合双防提升',
      after(c, a, h) {
        h.turnAura(c, 165, a[0], { op: 'stageVec', vec: [0, a[1], 0, a[1], 0, 0] });
        return true;
      },
    },

    // 1119 (记忆铭刻): 消除双方能力提升状态（skillEffect 伤害前，触发对手消强光环），成功则下 {0} 回合先制 +{1}
    1119: {
      shape: 'tn',
      label: '双消强并获下回合先制',
      skillEffect(c, a, h) {
        const c1 = clearStageSign(c.self, 'up');
        const c2 = clearFoeStatUps(c, c.target).changed;
        if (c1 || c2) {
          h.delayedAura(c, 1119, a[0], { op: 'priority', a: a[1] });
          return true;
        }
        return false;
      },
    },

    // 1447 (百烈万军破): 自身体力高于最大体力 1/{0} 时 {1}% 令对手[{2}]（束缚 id:28）
    1447: {
      shape: 'fcD',
      label: '高体力概率束缚对手',
      after(c, a) {
        if (c.self.hp * a[0] > c.self.maxHp && rollStatusChance(c, a[1])) {
          const sid = eng(a[2]);
          if (sid) return putStatus(c, 'foe', sid, null);
        }
        return false;
      },
    },

    // 1852 (质点仪式, Cat 4 留 after): 有强化则消除自身强化，无强化则全属性 +{0}
    1852: {
      shape: 'd',
      label: '强化开关（有则自清/无则全强化）',
      after(c, a, h) {
        const hasUp = STAT_KEYS.some((k) => (c.self.stages?.[k] ?? 0) > 0);
        if (hasUp) return Boolean(clearStageSign(c.self, 'up'));
        h.buffAll(c, a[0], c.self);
        return true;
      },
    },

    // 2012 (帕诺·七星阵列): 击败对手则令对手下回合使用的攻击技能无效（不可穿击杀盔）
    2012: {
      shape: '',
      label: '击败后下回合攻击无效',
      after(c) {
        if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
          const foeSide = findSide(c.state, c.target);
          if (foeSide >= 0) {
            ensureSideStateObj(c.state, foeSide).nextFirstTurnBlockAtk = true;
            return true;
          }
        }
        return false;
      },
    },

    // 2157 (百烈万军破): 将自身的防/特防能力提升分别视为攻/特攻能力提升（相加，上限 +6）
    2157: {
      shape: '',
      label: '双防强化视为双攻强化',
      outgoing(c) {
        const isSp = Number(c.move?.Category) === 2;
        const atkKey = isSp ? 'spAtk' : 'atk';
        const defKey = isSp ? 'spDef' : 'def';
        const defUp = Math.max(0, c.self.stages?.[defKey] ?? 0);
        if (defUp <= 0) return false;
        const rawAtkStage = c.self.stages?.[atkKey] ?? 0;
        const baseStage = (c.invertSelfDown && rawAtkStage < 0) ? -rawAtkStage : rawAtkStage;
        const effStage = Math.min(6, baseStage + defUp);
        if (effStage === baseStage) return false;
        const stageMul = (n) => (n >= 0 ? (2 + n) / 2 : 2 / (2 - n));
        c.outgoingMul *= stageMul(effStage) / stageMul(baseStage);
        return true;
      },
    },

    // 2271 (狭间神识, Cat 4 留 after): {0} 回合内强化被消/吸则 {1}% 令对手[{2}]，未触发下 {3} 次必暴
    2271: {
      shape: 'tcDn',
      label: '强化被消反制石化或必暴',
      after(c, a, h) {
        h.grantTurn(c.self, 2271, a[0], {
          spec: { op: 'onStatUpClearedStatusOrCrit', chance: a[1], statusId: eng(a[2]), hits: a[3] },
        });
        return true;
      },
    },

    // 2422 (百烈万军破): 伤害结算时额外将自身护盾值计入攻击、特攻值
    2422: {
      shape: '',
      label: '护盾值计入双攻',
      outgoing(c) {
        const sh = c.self.shield ?? 0;
        if (sh > 0) {
          const baseAtk = Number(c.move?.Category) === 2 ? (c.self.stats?.spAtk || 300) : (c.self.stats?.atk || 300);
          c.outgoingMul *= (baseAtk + sh) / Math.max(1, baseAtk);
          return true;
        }
        return false;
      },
    },

    // 2592 (帕诺·七星阵列): 未造成攻击伤害时附加自身属性[{1}]值的 {0}%（0 语义为 100%）固定伤害
    2592: {
      shape: 'nn',
      label: '未造成红伤附自身属性固伤',
      after(c, a, h) {
        if ((c.dealt ?? 0) === 0 && c.target.hp > 0) {
          const val = statByClientCode(c.self, a[1]);
          const pct = a[0] > 0 ? a[0] : 100;
          h.hurt(c, c.target, { fixed: Math.floor((val * pct) / 100) }, 'fixed');
          return true;
        }
        return false;
      },
    },

    // 2593 (记忆铭刻): 技能无效时消除对手回合类效果并令对手石化（id:9）
    2593: {
      shape: '',
      label: '无效补偿断回合与石化',
      voided(c) {
        c.clearRound?.(c.target);
        putStatus(c, 'foe', 9, null); // 石化
        return true;
      },
    },
  },
});

registerSpiritPlugin(xuanwu4995, { replace: true });
