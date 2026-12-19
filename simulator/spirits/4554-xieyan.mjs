/**
 * #4554 圣谕邪魇 (effectIcon:1764) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:1764`，`boss无效`）：
 *   1. S1-1 双形态常驻防护（`onBattleStart` 默认圣谕形态，下场保留）：
 *      - 圣谕形态：`BLOCKS_STATUS`（除主动毒特性外免控）+ `IMMUNE_PINK`（免固定伤害）；
 *      - 邪魇形态：`BLOCKS_STAT_DOWN`（免弱）+ `IMMUNE_PINK`（免百分比伤害）。
 *   2. S1-2 登场或实际切换形态时（`onEntry` / `setXieyanForm`）：下次攻击先制 +1、必中且无视攻击免疫（穿盔，属性技不消耗）。
 *   3. S2-1 主动进攻挂同形态印记（`RULE_CHANNELS.ON_SKILL_HIT`，修复 Gap Audit L228）：
 *      早于 `skillEffect`（`SE#2062` 墟埪），使单发 `墟埪` 即可凑齐圣诰+邪诲引爆湮灭！
 *   4. S2-2 对手未选技回合反消/吸挂反形态印记（`BLOCKS_CLEAR_ROUND` + `BLOCKS_CLEAR_STAT_UP`）。
 *   5. S3-1 / S3-2 圣诰/邪诲全局受击后结算（`RULE_CHANNELS.ON_POST_ATTACK_DAMAGE_MARK`）：
 *      - 圣诰每层独立 70% 疲惫；
 *      - 邪诲每层独立受 floor(redDmg * 0.7) 百分比伤害并按**实际 `dealt`** 回血给攻击方（修复 Gap Audit L227）；
 *      - 红伤 > 技能原本威力时圣诰/邪诲各减 1 层。
 *   6. S3-3 湮灭回合末扣层（`RULE_CHANNELS.ON_ROUND_LIFECYCLE`，`phase === 'postRound'`）。
 * - 专属核心技能 SideEffects（10 项；共享 SE 2059, 2068 与通用 SE 3 留存原批次）：
 *   - 2062 (墟埪), 2063 (净世新生), 2064 (神明送葬), 1378 (神明送葬), 2077 (神明送葬),
 *   - 2065 (此身即无间), 2078 (此身即无间), 857 (圣邪之虚妄, 经 `applyHeroPreceptChance`),
 *   - 1725 (圣邪之虚妄), 2066 (圣邪之虚妄)
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  fighterSide,
  isApprox,
  getSelf,
  hasStatUp,
  reconcileObservedStageRoll,
} from '../kernel/index.mjs';
import { applyChanneledDamage, clearMoveSlotsPp } from '../effects/ops.mjs';
import { reverseFoeUp } from '../effects/conditional-stage.mjs';
import { applyHeroPreceptChance } from '../equipment/characteristics.mjs';
import { applyStatusResult } from '../statuses.mjs';

export const XIEYAN_4554_ID = 4554;

const isMovedFirst = (c) => (c.turnIndex != null ? c.turnIndex === 0 : c.movedFirst === true);
const isMovedLast = (c) => (c.turnIndex != null ? c.turnIndex > 0 : c.movedFirst === false);

// ==================== #4554 圣谕邪魇 Helpers ====================

export function hasXieyanSoul(f, state = null) {
  return Boolean(
    f
    && f.monsterId === XIEYAN_4554_ID
    && f.soul?.id === 'effectIcon:1764'
    && f.traits?.length > 0
    && (state?.boss ?? 0) === 0,
  );
}

export function xieyanForm(f) {
  return f?.traitState?.['xy:form']?.v ?? 'shengyu';
}

export function setXieyanForm(f, form, log) {
  if (!f) return false;
  const next = form === 'xieyan' ? 'xieyan' : 'shengyu';
  if (xieyanForm(f) === next) return false;
  const st = ensureTraitState(f);
  st['xy:form'] = { k: 'state', a: 1, v: next };
  st['xy:nextAtk'] = { k: 'times', a: 1 };
  log?.(`${f.name} 切换为「${next === 'shengyu' ? '圣谕' : '邪魇'}形态」，下次攻击先制 +1、必中且无视攻击免疫`);
  return true;
}

export function xieyanBlocksStatus(fighter, state, { isActiveToxic = false } = {}) {
  return hasXieyanSoul(fighter, state) && xieyanForm(fighter) === 'shengyu' && !isActiveToxic;
}

export function xieyanBlocksStatDown(fighter, state) {
  return hasXieyanSoul(fighter, state) && xieyanForm(fighter) === 'xieyan';
}

export function xieyanBlocksPink(fighter, state, channel) {
  if (!hasXieyanSoul(fighter, state)) return false;
  const form = xieyanForm(fighter);
  return (form === 'shengyu' && channel === 'fixed') || (form === 'xieyan' && channel === 'percent');
}

export function getXieyanMarks(target) {
  const m = target?.traitState?.['xy:marks'];
  if (!m) return { shenggao: 0, xiehui: 0, pendingDec: 0 };
  return {
    shenggao: Math.max(0, Math.min(3, m.shenggao ?? 0)),
    xiehui: Math.max(0, Math.min(3, m.xiehui ?? 0)),
    pendingDec: Math.max(0, m.pendingDec ?? 0),
  };
}

export function addXieyanMark(target, kind, n = 1, log = null) {
  if (!target || !(n > 0) || (kind !== 'shenggao' && kind !== 'xiehui')) return 0;
  const st = ensureTraitState(target);
  if (!st['xy:marks']) st['xy:marks'] = { shenggao: 0, xiehui: 0, pendingDec: 0 };
  const m = st['xy:marks'];
  const before = m[kind] ?? 0;
  m[kind] = Math.max(0, Math.min(3, before + n));
  if (m[kind] > before) {
    const label = kind === 'shenggao' ? '圣诰' : '邪诲';
    log?.(`${target.name} 被附加 ${m[kind] - before} 层「${label}」（当前 ${m[kind]}/3）`);
  }
  return m[kind];
}

export function xieyanOnSelfAttackHit(self, target, state, log) {
  if (!hasXieyanSoul(self, state) || self.hp <= 0 || !target || target.hp <= 0) return false;
  const kind = xieyanForm(self) === 'xieyan' ? 'xiehui' : 'shenggao';
  addXieyanMark(target, kind, 1, log);
  return true;
}

export function xieyanBlocksClearOnFoeNoSkill(target, foe, state, log) {
  if (!hasXieyanSoul(target, state) || !state) return false;
  const foeSide = fighterSide(state, foe);
  if (foeSide < 0) return false;
  if (state._roundChoiceKinds?.[foeSide] !== 'none') return false;
  const oppKind = xieyanForm(target) === 'xieyan' ? 'shenggao' : 'xiehui';
  log?.(`${target.name} 魂印生效：对手本回合未选择技能，阻挡消除并附加 1 层「${oppKind === 'shenggao' ? '圣诰' : '邪诲'}」`);
  if (foe && foe.hp > 0) addXieyanMark(foe, oppKind, 1, log);
  return true;
}

export function triggerXieyanAnnihilate(self, target, maxTimes, ctx) {
  if (!target || target.hp <= 0 || !(maxTimes > 0)) return 0;
  const m = target.traitState?.['xy:marks'];
  if (!m) return 0;
  const dmgCtx = ctx?.self === self ? ctx : { ...ctx, self };
  let triggered = 0;
  while (triggered < maxTimes && target.hp > 0) {
    const availSg = (m.shenggao ?? 0) - (m.pendingDec ?? 0);
    const availXh = (m.xiehui ?? 0) - (m.pendingDec ?? 0);
    if (availSg < 1 || availXh < 1) break;
    triggered += 1;
    m.pendingDec = (m.pendingDec ?? 0) + 1;
    const dealt = applyChanneledDamage(dmgCtx, target, 238, 'trueDamage');
    if (target.hp > 0) {
      if (!Array.isArray(target.effects)) target.effects = [];
      target.effects = target.effects.filter(
        (e) => !(e.id === 1764 && (e.spec?.op === 'immobilize' || e.spec?.op === 'healReduce' || e.spec?.op === 'healBlock')),
      );
      target.effects.push({
        id: 1764, kind: 'turn', turns: 1, hits: null, shield: null,
        bind: 'target', origin: 'soul', spec: { op: 'immobilize' },
      });
      target.effects.push({
        id: 1764, kind: 'turn', turns: 1, hits: null, shield: null,
        bind: 'target', origin: 'soul', spec: { op: 'healReduce', pct: 100 },
      });
    }
    ctx?.log?.(`${self?.name ?? '圣谕邪魇'} 触发第 ${triggered} 次「湮灭」：对 ${target.name} 造成 ${dealt} 点真实伤害，当回合无法行动且禁疗`);
  }
  return triggered;
}

/**
 * S3-1 / S3-2 (Gap Audit L227): 邪诲按实际造成粉伤 `dealt` 回血给攻击方（而非名义 `pctDmg`）。
 */
export function procXieyanMarksAfterDamage(attacker, target, move, redDmg, ctx) {
  if (!attacker || !target || target.hp <= 0) return false;
  const m = target.traitState?.['xy:marks'];
  if (!m) return false;
  const sg = Math.max(0, m.shenggao ?? 0);
  const xh = Math.max(0, m.xiehui ?? 0);
  if (sg <= 0 && xh <= 0) return false;

  const rand = ctx?.random ?? Math.random;
  const dmgCtx = ctx?.self === attacker ? ctx : { ...ctx, self: attacker };
  let fired = false;

  // 1a. 圣诰：每层独立判定 70% 疲惫（引擎 ID 6）
  for (let i = 0; i < sg; i++) {
    if (target.hp <= 0) break;
    if (rand() * 100 < 70) {
      const ignoreImmunity = Boolean(attacker?._shenhunIgnoreStatus);
      if (!ignoreImmunity && ctx?.blocksStatus?.(target, 6)) {
        ctx?.log?.(`${target.name} 免疫异常，圣诰触发的疲惫未生效`);
      } else {
        applyStatusResult(target, 6, null, ctx?.log, attacker, rand, { ignoreImmunity });
      }
    }
    fired = true;
  }

  // 1b. 邪诲：每层独立结算 floor(redDmg * 0.7) 百分比伤害并按实际 dealt 回血给 attacker
  if (redDmg > 0 && xh > 0) {
    const pctDmg = Math.floor(redDmg * 0.7);
    if (pctDmg > 0) {
      for (let i = 0; i < xh; i++) {
        if (target.hp <= 0) break;
        const dealt = applyChanneledDamage(dmgCtx, target, pctDmg, 'percent');
        const gained = dealt > 0 && attacker.hp > 0 && ctx?.heal ? ctx.heal(attacker, dealt) : 0;
        ctx?.log?.(`「邪诲」触发：对 ${target.name} 造成 ${dealt} 点百分比伤害，${attacker.name} 恢复 ${gained} 点体力`);
        fired = true;
      }
    }
  }

  // 2. 红伤 > 技能原本威力时圣诰/邪诲各降 1 层
  if (redDmg > (move?.Power ?? 0)) {
    m.shenggao = Math.max(0, (m.shenggao ?? 0) - 1);
    m.xiehui = Math.max(0, (m.xiehui ?? 0) - 1);
    ctx?.log?.(`${target.name} 所受红伤（${redDmg}）高于技能威力（${move?.Power ?? 0}），圣诰/邪诲各减 1 层（剩余 ${m.shenggao}/${m.xiehui}）`);
  }

  return fired;
}

export function flushXieyanAnnihilateEnd(fighter, log) {
  const m = fighter?.traitState?.['xy:marks'];
  if (!m || !(m.pendingDec > 0)) return false;
  const dec = m.pendingDec;
  m.shenggao = Math.max(0, (m.shenggao ?? 0) - dec);
  m.xiehui = Math.max(0, (m.xiehui ?? 0) - dec);
  m.pendingDec = 0;
  log?.(`${fighter.name} 回合结束结算湮灭扣层（-${dec}），剩余圣诰 ${m.shenggao} / 邪诲 ${m.xiehui}`);
  return true;
}

// ==================== 单文件插件注册 ====================

export const xieyan4554 = defineSpirit({
  id: XIEYAN_4554_ID,
  slug: 'xieyan',
  name: '圣谕邪魇',
  soulId: 'effectIcon:1764',
  coreMoveIds: [36851, 28441, 28442, 36856, 36857],
  soulTextIncludes: ['圣谕形态', '邪魇形态'],
  families: ['meta-xieyan-4554'],
  assumptions: [
    '圣谕邪魇（1764）：开战进入圣谕形态（下场保留）；每次登场或切换形态时下次攻击先制+1、必中且无视攻击免疫；己选技回合攻击命中时（早于 skillEffect）附1层同形态圣诰/邪诲，敌未选技回合免疫消强/消回合/吸强并成功时附1层反形态圣诰/邪诲；邪诲按实际造成粉伤回血',
  ],
  compilerPriority: 200,

  // 注意：xy:form / xy:marks / xy:nextAtk 需跨切换保留，绝不可放入 stay
  state: {},

  rules: {
    // S1-1: 圣谕形态免异常（主动毒特性除外）
    [RULE_CHANNELS.BLOCKS_STATUS]: {
      priority: 90,
      fn: ({ fighter, battle, activeToxic }) =>
        (battle?.boss ?? 0) === 0 && xieyanBlocksStatus(fighter, battle, { isActiveToxic: activeToxic }),
    },

    // S1-1: 邪魇形态免能力下降
    [RULE_CHANNELS.BLOCKS_STAT_DOWN]: {
      priority: 80,
      fn: ({ fighter, battle }) => (battle?.boss ?? 0) === 0 && xieyanBlocksStatDown(fighter, battle),
    },

    // S1-1: 圣谕形态免固伤 / 邪魇形态免百分比伤害
    [RULE_CHANNELS.IMMUNE_PINK]: {
      priority: 20,
      fn: ({ fighter, state, channel, log }) => {
        if (!xieyanBlocksPink(fighter, state, channel)) return false;
        log?.(`${fighter.name} 形态免疫了本次${channel === 'percent' ? '百分比' : '固定'}伤害`);
        return true;
      },
    },

    // S2-2: 对手未选技回合免疫消回合，并附加反形态印记
    [RULE_CHANNELS.BLOCKS_CLEAR_ROUND]: {
      priority: 20,
      fn: ({ target, foe, state, log }) => xieyanBlocksClearOnFoeNoSkill(target, foe, state, log),
    },

    // S2-2: 对手未选技回合免疫消强/吸强，并附加反形态印记
    [RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP]: {
      priority: 20,
      fn: ({ victim, target, attacker, state, log }) =>
        xieyanBlocksClearOnFoeNoSkill(victim ?? target, attacker, state, log),
    },

    // S2-1 (Gap Audit L228): 攻击命中时先于 skillEffect (SE#2062 墟埪) 附加同形态印记，支持单发凑组引爆湮灭
    [RULE_CHANNELS.ON_SKILL_HIT]: {
      priority: 20,
      fn: ({ state, self, target, isAttack, log }) => {
        if (!isAttack || !self || !target || self.hp <= 0 || target.hp <= 0) return false;
        return xieyanOnSelfAttackHit(self, target, state, log);
      },
    },

    // S3-1 / S3-2 (Gap Audit L227): 受击后全局结算圣诰/邪诲（邪诲按实际 dealt 回血）
    [RULE_CHANNELS.ON_POST_ATTACK_DAMAGE_MARK]: {
      priority: 20,
      fn: ({ attacker, target, move, dealt, ctx, log }) =>
        procXieyanMarksAfterDamage(attacker, target, move, dealt, ctx ?? { log }),
    },

    // S3-3: 回合结束结算湮灭扣层
    [RULE_CHANNELS.ON_ROUND_LIFECYCLE]: {
      priority: 20,
      fn: ({ phase, endOrder, fs, log }) => {
        if (phase !== 'postRound') return false;
        let fired = false;
        for (const f of endOrder ?? fs ?? []) {
          if (f && f.hp > 0 && flushXieyanAnnihilateEnd(f, log)) fired = true;
        }
        return fired;
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      if ((ctx.state?.boss ?? 0) !== 0 || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const st = ensureTraitState(self);
      if (!st['xy:form']) st['xy:form'] = { k: 'state', a: 1, v: 'shengyu' };
      return true;
    },

    onEntry(ctx) {
      if ((ctx.state?.boss ?? 0) !== 0 || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const st = ensureTraitState(self);
      if (!st['xy:form']) st['xy:form'] = { k: 'state', a: 1, v: 'shengyu' };
      st['xy:nextAtk'] = { k: 'times', a: 1 };
      ctx.log?.(`${self.name} 登场（${xieyanForm(self) === 'shengyu' ? '圣谕' : '邪魇'}形态），下次攻击先制 +1、必中且无视攻击免疫`);
      return true;
    },

    priority(ctx) {
      if ((ctx.state?.boss ?? 0) !== 0) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      if (self.traitState?.['xy:nextAtk']?.a === 1 && [1, 2].includes(Number(ctx.move?.Category))) {
        ctx.priorityAdd = (ctx.priorityAdd ?? 0) + 1;
        return true;
      }
      return false;
    },

    beforeSkill(ctx) {
      if ((ctx.state?.boss ?? 0) !== 0 || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      if (self.traitState?.['xy:nextAtk']?.a === 1 && [1, 2].includes(Number(ctx.move?.Category))) {
        self.traitState['xy:nextAtk'].a = 0;
        ctx.mustHit = true;
        ctx.ignoreAttackImmune = true;
        ctx.log?.(`${self.name} 触发形态增益：本次攻击必定命中且无视攻击免疫`);
        return true;
      }
      return false;
    },
  },

  // 仅注册 10 项 4554 专属 SideEffect（共享 SE 2059, 2068 与通用 SE 3 留存原批次）
  sideEffects: {
    // 2062 (墟埪): 断回合挂圣诰 / 反强挂邪诲，双满足或任一失败则触发 1 次湮灭
    2062: {
      shape: '',
      label: '墟埪',
      skillEffect(c, _a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        const hasTurn = (c.target.effects || []).some(
          (e) => (e.kind === 'round' || e.kind === 'turn') && !e.countBased && !e.origin && (e.turns == null || e.turns > 0),
        ) || (c.target.attackImmuneTurns ?? 0) > 0
          || (c.target.attackDamageImmuneTurns ?? 0) > 0
          || (c.target.mustCritTurns ?? 0) > 0;

        let clearFailed = false;
        if (hasTurn) {
          const res = c.clearRound(c.target);
          clearFailed = Boolean(res?.blocked || (res?.cleared ?? 0) === 0);
          addXieyanMark(c.target, 'shenggao', 1, c.log);
        }

        const hasBoost = hasStatUp(c.target);
        let reverseFailed = false;
        if (hasBoost) {
          const rev = reverseFoeUp({ ...c, h });
          reverseFailed = !Object.values(rev || {}).some(Boolean);
          addXieyanMark(c.target, 'xiehui', 1, c.log);
        }

        if ((hasTurn && hasBoost) || (hasTurn && clearFailed) || (hasBoost && reverseFailed)) {
          triggerXieyanAnnihilate(c.self, c.target, 1, c);
        }
        return hasTurn || hasBoost;
      },
    },

    // 2063 (净世新生): 切换为圣谕形态
    2063: {
      shape: '',
      label: '切换圣谕形态',
      after(c) {
        return setXieyanForm(c.self, 'shengyu', c.log);
      },
    },

    // 2064 (神明送葬): 切换为邪魇形态
    2064: {
      shape: '',
      label: '切换邪魇形态',
      after(c) {
        return setXieyanForm(c.self, 'xieyan', c.log);
      },
    },

    // 1378 (神明送葬): 全属性+{0}，{1}%概率翻倍，未触发则{2}回合内每回合{3..8}
    1378: {
      shape: 'nptvvvvvv',
      label: '每回合能力提升',
      after(c, a, h) {
        const vec = a.slice(3, 9);
        const falseOps = [{ fighter: c.self, delta: a[0] }];
        const gameOrder = ['atk', 'def', 'spAtk', 'spDef', 'spd'];
        for (let i = 0; i < 5; i++) {
          if (vec[i]) falseOps.push({ fighter: c.self, delta: vec[i], keys: [gameOrder[i]] });
        }
        const doubled = reconcileObservedStageRoll(c, a[1], [{ fighter: c.self, delta: a[0] * 2 }], falseOps);
        const delta = doubled ? a[0] * 2 : a[0];
        h.buffAll(c, delta, c.self);
        if (!doubled) {
          h.skillGate(c, 1378, a[2], { op: 'stageVec', vec });
        }
        return true;
      },
    },

    // 2077 (神明送葬): {0}回合内使用技能吸取对手{1}点体力，低血翻倍，实扣 < {3} 附真伤与当前形态印记
    2077: {
      shape: 'tnfn',
      label: '持续吸体与180线真伤挂层',
      after(c, a, h) {
        h.grantTurn(c.self, 2077, a[0], {
          spec: { op: 'xieyan2077Drain', amount: a[1], halfDenom: a[2], thresh: a[3] },
        });
        c.log?.(`${c.self.name} ${a[0]} 回合内使用技能吸取对手 ${a[1]} 点体力`);
        return true;
      },
    },

    // 2065 (此身即无间): 圣谕形态随机清 2 技能 PP，邪魇形态 2 回合封属
    2065: {
      shape: '',
      label: '形态分流清PP或封属',
      after(c, _a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        if (xieyanForm(c.self) === 'shengyu') {
          const avail = (c.target.moves || []).filter((sl) => sl && sl.pp > 0);
          const picked = h.pickSome(avail, 2, c.random);
          if (!picked.length) return false;
          clearMoveSlotsPp(c.target, picked, c);
          c.log?.(`${c.self.name} 圣谕形态触发，令 ${c.target.name} ${picked.length} 个技能 PP 归零`);
          return true;
        }
        h.grantTurn(c.target, 2065, 2, { spec: { op: 'blockStatus', chance: 100 } });
        c.log?.(`${c.self.name} 邪魇形态触发，令 ${c.target.name} 2 回合内属性技能无效`);
        return true;
      },
    },

    // 2078 (此身即无间): 吸取对手{0}点体力，实扣 < 180 附加 1 层反形态印记
    2078: {
      shape: 'n',
      label: '吸体与180线反形态挂层',
      after(c, a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        const hpBefore = c.target.hp;
        const { removed, gained } = h.skillDrain(c, c.target, a[0], 'fixed');
        h.logDrain(c, removed, gained);
        const lost = Math.max(0, hpBefore - c.target.hp);
        if (lost < 180 && c.target.hp > 0) {
          const oppKind = xieyanForm(c.self) === 'xieyan' ? 'shenggao' : 'xiehui';
          addXieyanMark(c.target, oppKind, 1, c.log);
        }
        return true;
      },
    },

    // 857 (圣邪之虚妄): {0}%使对手全属性-{1}，先出手则{2}%使对手全属性-{3}（经 applyHeroPreceptChance 处理）
    857: {
      shape: 'cncn',
      label: '概率全属性下降（先手强化）',
      after(c, a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        const [rawCh, amt] = isMovedFirst(c) ? [a[2], a[3]] : [a[0], a[1]];
        const ch = applyHeroPreceptChance(c.self, rawCh);
        if (ch <= 0 || (ch < 100 && c.random() * 100 >= ch) || c.blocksStatDown?.(c.target)) return false;
        return h.buffAll(c, -amt, c.target);
      },
    },

    // 1725 (圣邪之虚妄): 附加对手上回合造成攻击伤害{0}%的百分比伤害，后出手提升{1}%
    1725: {
      shape: 'pp',
      label: '反弹上回合攻伤百分比伤',
      after(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const foeLastAtkDmg = c.target._lastRoundAttackDmgDealt ?? 0;
        if (!(foeLastAtkDmg > 0)) return false;
        const pct = isMovedLast(c) ? a[0] + a[1] : a[0];
        const dmg = Math.floor((foeLastAtkDmg * pct) / 100);
        if (dmg <= 0) return false;
        const n = applyChanneledDamage(c, c.target, dmg, 'percent');
        c.log?.(`${c.target.name} 受到上回合攻伤 ${pct}% 的百分比伤害（${n} 点）`);
        return n > 0;
      },
    },

    // 2066 (圣邪之虚妄): 尽可能触发湮灭直至对手的圣诰、邪诲其中之一消失（最多 a[0] 次）
    2066: {
      shape: 'n',
      label: '连爆湮灭',
      after(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        return triggerXieyanAnnihilate(c.self, c.target, a[0], c) > 0;
      },
    },
  },
});

registerSpiritPlugin(xieyan4554, { replace: true });
