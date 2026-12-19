/**
 * #4643 蓓丽安特 (effectIcon:1844) — Single-file autonomous spirit plugin.
 *
 * - 魂印（PVP）：
 *   1. 战斗开始开启星执（默认记录最高控制类异常抗性，缺省睡眠 id 8）；
 *   2. 自身受控或阵亡化身为「星执者」（初始能量 = 最大体力，队友阵亡 +300）；
 *   3. 队友使用技能后消耗 15%（至少 150）能量造成真实伤害；
 *   4. 回合结束消耗 15%（至少 150）能量恢复体力；
 *   5. 自身/在场精灵异常状态全转化为星赐。
 * - 专属核心技能 SideEffects:
 *   - 1203: 造成伤害低于 {0} 则下 {1} 次技能先制 +{2} (from meta-batch6.mjs)
 *   - 1654: 击败对手则对手下只登场精灵首次技能附加效果失效 (from meta-batch2b.mjs)
 *   - 1908: {0}% 受到自身最大体力 1/{1} 百分比伤害，未触发则造成对手最大体力 1/{3} 百分比伤害 (from meta-batch2b.mjs)
 *   - 2102: {0} 回合内使用技能后 {1}% 随机附加 {2} 种弱化类异常 (from meta-batch2b.mjs)
 *   - 2167: 消除对手异常并使对手陷入 2 回合记录异常；若为控制类吸取对手 1/{0} 体力，否则 {1} 回合封属性技能 (from meta-batch2b.mjs)
 *   - 2168: {0} 回合内若记录异常为控制类附加 {1} 点固定伤害并等量回血，否则附加 {1} 点真实伤害 (from meta-batch2b.mjs)
 *   - 2169: 若记录异常为控制类全属性 +{0}*2，否则全属性 +{0} 且 {1} 回合全属性不低于当前值 (lockStatUp) (from meta-batch2b.mjs)
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
} from '../kernel/index.mjs';
import {
  STATUS_DEFS,
  applyStatus,
  clearStatuses,
} from '../statuses.mjs';

export const BELIANTE_1844_ASSUMPTION = '蓓丽安特（1844）：战斗开始开启星执（默认记录睡眠转 3 回合星赐）；阵亡化身为星执者（初始能量=最大体力，队友阵亡+300，技能后耗 15% 至少 150 造真伤，回合末耗 15% 至少 150 回血，异常全转星赐）。';

const roll = (c, p) => c.random() * 100 < p;

function ensureSideState(state, side) {
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}

function resolveResistanceSlotId(val) {
  if (val == null || val === '') return null;
  if (typeof val === 'number') return STATUS_DEFS[val] ? val : null;
  const found = Object.entries(STATUS_DEFS).find(([, def]) => def?.name === String(val).trim());
  return found ? Number(found[0]) : null;
}

/**
 * 解析蓓丽安特异常抗性的唯一最高项（检查 primary / secondary / tertiary 或 byStatusId）。
 * 若存在两项及以上并列最高、最高项不高于 otherPct 或无有效抗性，则返回 null（并列最高不记录）。
 */
export function resolveUniqueHighestStatusResist(res) {
  if (!res || typeof res !== 'object') return null;
  const entries = [];
  if (res.byStatusId && typeof res.byStatusId === 'object') {
    for (const [k, v] of Object.entries(res.byStatusId)) {
      const id = resolveResistanceSlotId(Number(k));
      const pct = Number(v);
      if (id != null && Number.isFinite(pct) && pct > 0) entries.push([id, pct]);
    }
  } else {
    const slots = [
      [res.primary, res.primaryPct ?? 55],
      [res.secondary, res.secondaryPct ?? 18],
      [res.tertiary, res.tertiaryPct],
    ];
    for (const [rawId, rawPct] of slots) {
      const id = resolveResistanceSlotId(rawId);
      const pct = rawPct != null ? Number(rawPct) : -1;
      if (id != null && Number.isFinite(pct) && pct > 0) entries.push([id, pct]);
    }
  }
  if (!entries.length) return null;
  const otherPct = Number(res.otherPct ?? 0);
  let maxPct = -1;
  let maxIds = [];
  for (const [id, pct] of entries) {
    if (pct > maxPct) {
      maxPct = pct;
      maxIds = [id];
    } else if (pct === maxPct && !maxIds.includes(id)) {
      maxIds.push(id);
    }
  }
  if (maxPct <= 0 || maxPct <= otherPct || maxIds.length !== 1) return null;
  return maxIds[0];
}

export function starRecordedStatus(state, side) {
  const sk = state?.sideState?.[side]?.starKeeper;
  if (sk && 'recordedStatusId' in sk) return sk.recordedStatusId;
  return null;
}

export function compileBelianteSoul(text) {
  if (!text.includes('星执者') || !text.includes('解放星执')) return null;
  const rules = [
    { hook: 'onBattleStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'belianteEntry' }] },
    { hook: 'onKo', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'belianteOnKo' }] },
  ];
  return { supported: true, rules, families: ['meta-beliante-1844'], assumptions: [BELIANTE_1844_ASSUMPTION] };
}

export const beliante4643 = defineSpirit({
  id: 4643,
  slug: 'beiliante',
  name: '蓓丽安特',
  soulId: 'effectIcon:1844',
  coreMoveIds: [37349, 28723, 28722, 37352, 37353, 28721, 37350, 37351],
  soulMatch: (text) => typeof text === 'string' && text.includes('星执者') && text.includes('解放星执'),
  soulTextIncludes: ['星执者', '解放星执'],
  families: ['meta-beliante-1844'],
  assumptions: [BELIANTE_1844_ASSUMPTION],
  compilerPriority: 200,

  rules: {
    // 队友阵亡（非蓓丽安特自身）为星执者补充 300 点能量
    [RULE_CHANNELS.ON_KO_TEAM_EFFECT]: {
      priority: 30,
      fn({ phase, state, fighter, koSide, log }) {
        if (phase !== 'preDeath' || koSide < 0 || !fighter || fighter.monsterId === 4643) return false;
        const sk = state?.sideState?.[koSide]?.starKeeper;
        if (!sk?.active) return false;
        sk.energy += 300;
        log?.(`${fighter.name} 阵亡，星执者获得 300 点能量（当前 ${sk.energy}）`);
        return true;
      },
    },
    // S5 星执者使用技能后真伤：提升至 finally 使用级，miss/被无效仍结算
    [RULE_CHANNELS.ON_SKILL_USED_FINALLY]: {
      priority: 30,
      fn({ state, self, target, side, damage, log }) {
        const sk = state?.sideState?.[side]?.starKeeper;
        if (!sk?.active || !(sk.energy > 0) || !self || self.hp <= 0 || !target || target.hp <= 0) return false;
        const spend = Math.min(sk.energy, Math.max(150, Math.floor(sk.energy * 0.15)));
        sk.energy -= spend;
        const td = damage(target, spend, { channel: 'trueDamage', source: self });
        log?.(`星执者消耗 ${spend} 点能量，对 ${target.name} 造成 ${td} 点真实伤害（剩余能量 ${sk.energy}）`);
        if (sk.energy <= 0) {
          sk.active = false;
          delete sk.recordedStatusId;
          delete self._starConvertStatus;
          log?.('星执者能量耗尽消失');
        }
        return true;
      },
    },
  },

  primitives: {
    // =================== 蓓丽安特 (1844) ===================
    belianteEntry(_node, ctx) {
      if (ctx.approx || !ctx.state) return false;
      const side = ctx.side ?? ctx.state.fighters.indexOf(ctx.self);
      if (side < 0) return false;
      const ss = ensureSideState(ctx.state, side);
      if (!ss.starKeeper) {
        // 战斗开始记录自身异常抗性的唯一最高项（检查 primary/secondary/tertiary 数值 ID；并列最高不记录）
        const recId = resolveUniqueHighestStatusResist(ctx.self.resistance);
        ss.starKeeper = { active: false, recordedStatusId: recId, energy: 0 };
        if (recId != null) {
          ctx.self._starConvertStatus = recId;
          ctx.log(`${ctx.self.name} 战斗开始开启「星执」（记录异常：${STATUS_DEFS[recId]?.name ?? recId}）`);
        } else {
          delete ctx.self._starConvertStatus;
          ctx.log(`${ctx.self.name} 战斗开始开启「星执」（异常抗性无唯一最高项，未记录异常）`);
        }
      }
      return true;
    },

    belianteOnKo(_node, ctx) {
      if (ctx.approx || ctx.self.hp > 0 || !ctx.state) return false;
      const side = ctx.state.fighters.indexOf(ctx.self);
      if (side < 0) return false;
      const ss = ensureSideState(ctx.state, side);
      const energy = ctx.self.maxHp;
      ctx.self.vanished = true;
      ss.starKeeper = {
        active: true,
        recordedStatusId: ss.starKeeper?.recordedStatusId ?? null,
        energy,
      };
      ctx.log(`${ctx.self.name} 被击败，解放星执化身为「星执者」（初始能量 ${energy}）`);
      return true;
    },
  },

  soulRules: [
    { hook: 'onBattleStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'belianteEntry' }] },
    { hook: 'onKo', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'belianteOnKo' }] },
  ],

  sideEffects: {
    // 1203: 造成伤害低于 {0} 则下 {1} 次技能先制 +{2}
    1203: (h) => ({
      shape: 'nnn',
      hooks: ['afterAttack'],
      apply(c, a) {
        if ((c.dealt ?? 0) < a[0]) {
          h.delayedAura(c, 1203, a[1], { op: 'priority', a: a[2] });
          c.log(`${c.self.name} 伤害低于 ${a[0]}，下 ${a[1]} 次技能先制 +${a[2]}`);
        }
      },
    }),

    // 1654: 击败对手则对手下只登场精灵首次技能附加效果失效
    1654: () => ({
      shape: 'n',
      hooks: ['afterAttack'],
      apply(c, a) {
        if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
          const side = c.side ?? c.state.fighters.indexOf(c.self);
          if (side >= 0) {
            ensureSideState(c.state, side).foeNextNoEffect = a[0];
            c.log(`${c.self.name} 击败对手，对手下只登场精灵首次技能附加效果失效`);
          }
        }
      },
    }),

    // 1908: {0}% 受到自身最大体力 1/{1} 百分比伤害，未触发则造成对手最大体力 1/{3} 百分比伤害
    1908: (h) => ({
      shape: 'cfcf',
      hooks: ['afterAttack'],
      apply(c, a) {
        if (roll(c, a[0])) {
          const lost = c.damage(c.self, Math.floor(c.self.maxHp / a[1]), { channel: 'percent', source: c.self });
          c.log(`${c.self.name} 承受自身最大体力 1/${a[1]}（${lost} 点）百分比伤害`);
        } else {
          const dealt = h.applyPink(c, c.target, Math.floor(c.self.maxHp / a[3]));
          c.log(`${c.target.name} 受到 ${dealt} 点百分比伤害`);
        }
      },
    }),

    // 2102: {0} 回合内使用技能后 {1}% 随机附加 {2} 种弱化类异常
    2102: (h) => ({
      shape: 'tcn',
      hooks: ['afterAttack'],
      apply(c, a) {
        h.grantTurn(c.self, 2102, a[0], {
          spec: { op: 'customSkillAura', kind: 'randomWeakStatus', chance: a[1], count: a[2], phase: 'afterAttack' },
        });
        c.log(`${c.self.name} ${a[0]} 回合内使用技能后 ${a[1]}% 随机附加 ${a[2]} 种弱化类异常`);
      },
    }),

    // 2167: 将对手所有异常转化为星执记录异常；若控制类吸取 1/{0} 最大体力，否则 {1} 回合封属性技能
    2167: (h) => ({
      shape: 'ft',
      hooks: ['skillEffect'],
      apply(c, a) {
        const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? 0;
        const recId = starRecordedStatus(c.state, side);
        const recDef = recId != null ? STATUS_DEFS[recId] : null;
        if (!recDef) return false;
        if (c.target.statuses?.length) {
          const convTurns = c.target.statuses.reduce((m, s) => Math.max(m, s.turns ?? 0), 0) || null;
          clearStatuses(c.target, c);
          applyStatus(c.target, recId, convTurns, c.log, c.self, false, c.random, { convert: true });
        }
        if (recDef.control) {
          const { removed, gained } = h.skillDrain(c, c.target, Math.floor(c.target.maxHp / a[0]));
          h.logDrain(c, removed, gained);
        } else {
          h.grantTurn(c.target, 2167, a[1], { bind: 'foe', spec: { op: 'blockStatus', chance: 100 } });
          c.log(`${c.target.name} ${a[1]} 回合内属性技能无效`);
        }
        return true;
      },
    }),

    // 2168: 附加固伤+回血或真伤（无记录时仅附加固定伤害）
    2168: (h) => ({
      shape: 'tn',
      hooks: ['afterAttack'],
      apply(c, a) {
        const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? 0;
        const recId = starRecordedStatus(c.state, side);
        const recDef = recId != null ? STATUS_DEFS[recId] : null;
        const kind = recDef ? (recDef.control ? 'fixedAndHeal' : 'trueDmg') : 'fixedDmg';
        h.grantTurn(c.self, 2168, a[0], {
          spec: { op: 'customSkillAura', kind, amount: a[1], phase: 'afterAttack' },
        });
        const label = kind === 'fixedAndHeal' ? '固定伤害并等量回血' : (kind === 'trueDmg' ? '真实伤害' : '固定伤害');
        c.log(`${c.self.name} ${a[0]} 回合内附加 ${a[1]} 点${label}`);
      },
    }),

    // 2169: 强化全属性，控制类翻倍，非控制类附加 lockStatUp
    2169: (h) => ({
      shape: 'dt',
      hooks: ['afterAttack'],
      apply(c, a) {
        const side = c.side ?? c.state?.fighters?.indexOf(c.self) ?? 0;
        const recId = starRecordedStatus(c.state, side);
        const recDef = recId != null ? STATUS_DEFS[recId] : null;
        const isCtrl = Boolean(recDef?.control);
        const isNonCtrl = Boolean(recDef && !recDef.control);
        h.buffAll(c, isCtrl ? a[0] * 2 : a[0], c.self);
        if (isNonCtrl) {
          c.self.effects.push({ id: 821, kind: 'round', turns: a[1], hits: null, shield: null, bind: 'self' });
          h.grantTurn(c.self, 2169, a[1], { spec: { op: 'lockStatUp' } });
        }
      },
    }),
  },
});

registerSpiritPlugin(beliante4643);
