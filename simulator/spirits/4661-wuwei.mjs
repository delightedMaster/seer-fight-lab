/**
 * #4661 无为觉者 (effectIcon:1862) — Single-file autonomous spirit plugin.
 *
 * - 魂印（`effectIcon:1862` / `effectId:2260`，`boss无效`）：
 *   1. 战斗开始时（`onBattleStart`）：六维全部变为六维总和的一半（一次性重算）。
 *   2. 常驻 PP 规则：选招无视 PP 限制（`RULE_CHANNELS.FREE_PP_SLOT`），且行动后 PP 消耗改为
 *      当前 PP 与已损 PP 反转（`RULE_CHANNELS.FORCES_ZERO_PP_EXEC`）。
 *   3. 使用技能时的 PP 二元分支：
 *      - 非 0 PP 技能（`beforeSkill`）：命中前解除非附属异常状态（`clearStatuses(..., { preserveAffiliated: true })`，
 *        修复 Gap Audit `4661 S3-1`）并获得 1 次异常免疫；
 *      - 0 PP 技能：必中且强制执行命中效果（变威力第五可穿盔/龙威），使用后若未击败对手则叠 1 层「万相乖离」
 *        （上限 6 层，依次将第五技 `37460` 演化为 `13739~13744`，经 `RULE_CHANNELS.RESOLVE_EFFECTIVE_MOVE`）。
 *   4. 击败对手后（`RULE_CHANNELS.ON_KO_TEAM_EFFECT` `postDeath`）：重置「万相乖离」并令对方阵亡精灵全部消逝。
 *   5. 战阶结束时（`battlePhaseEnd`）：若当回合自身未使用技能，结算所有满足条件的「无为」效果（`SE#2190`）并耗尽对应技能 PP。
 * - 专属核心技能 SideEffects（4 项；共享 SE 2163/931/39/2190/48/47/2099/663/893/1647/843/1604/700/1083/1248/456
 *   与 `1257` 留存原批次）：
 *   - 179  (无相谛):   若属性相同则技能威力提升{0}（实机为无条件变威力：move.Power + a[0]）
 *   - 1711 (千秋虔):   解除自身能力下降状态，解除成功则{0}%令对手{1}（臣服）
 *   - 1868 (千秋虔):   若对手当回合切换精灵则{0}%令对手{1}（臣服），未触发则{2}%令对手{3}（束缚）
 *   - 185  (千秋虔):   若击败{0}（臣服）的对手，则为对方下个出战精灵附加{0}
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
  hasStatUp,
} from '../kernel/index.mjs';
import { putStatus } from '../effects/conditional-status.mjs';
import { clearSelfDown } from '../effects/conditional-stage.mjs';
import { STATUS_DEFS, clearStatuses, engineStatusFromClient } from '../statuses.mjs';

export const WUWEI_ID = 4661;
export const WUWEI_FIFTH_CHAIN = Object.freeze([37460, 13739, 13740, 13741, 13742, 13743, 13744]);

const eng = (idx) => engineStatusFromClient(idx);
const roll = (c, p) => c.random() * 100 < p;

function hasAbnormal(f) {
  return (f?.statuses?.length ?? 0) > 0;
}

// ==================== 无为觉者 (4661 / 1862) Helpers ====================

export function isWuweiSoul(fighter, state = null) {
  return Boolean(
    fighter
    && fighter.monsterId === WUWEI_ID
    && fighter.soul?.id === 'effectIcon:1862'
    && fighter.traits?.length > 0
    && (state?.boss ?? 0) === 0
  );
}

export function wuweiGualiLayers(fighter) {
  return Math.max(0, Math.min(6, fighter?.traitState?.['wuwei:guali']?.n ?? 0));
}

export function resolveWuweiFifthMove(fighter, move, data, getMoveById, state = null) {
  if (!isWuweiSoul(fighter, state) || move?.ID !== 37460 || !data) return move;
  const tier = wuweiGualiLayers(fighter);
  if (tier <= 0) return move;
  return getMoveById(data, WUWEI_FIFTH_CHAIN[tier]) || move;
}

export function onWuweiKill(state, killer, victimSide, log) {
  if (!isWuweiSoul(killer, state) || killer.hp <= 0) return false;
  const ts = ensureTraitState(killer);
  const prev = wuweiGualiLayers(killer);
  ts['wuwei:guali'] = { k: 'counter', a: 1, p: 0, l: 0, b: state.round ?? 0, e: 0, n: 0 };
  const team = Array.isArray(state.teams?.[victimSide])
    ? state.teams[victimSide]
    : (state.fighters?.[victimSide] ? [state.fighters[victimSide]] : []);
  let vanishedCnt = 0;
  for (const m of team) {
    if (m && m.hp <= 0 && !m.vanished) {
      m.vanished = true;
      vanishedCnt++;
    }
  }
  log?.(`${killer.name} 击败对手，万相乖离重置（${prev}→0）${vanishedCnt > 0 ? `并令对方 ${vanishedCnt} 只阵亡精灵消逝` : ''}`);
  return true;
}

// ==================== 单文件插件注册 ====================

export const wuwei4661 = defineSpirit({
  id: WUWEI_ID,
  slug: 'wuwei',
  name: '无为觉者',
  soulId: 'effectIcon:1862',
  coreMoveIds: [37458, 28780, 28781, 37459, 37460],
  soulTextIncludes: ['万相乖离', '无为效果'],
  families: ['meta-wuwei-4661'],
  assumptions: [
    '无为觉者（1862）：开战时六维全部变为六维总和的一半；选招无视PP限制且行动后PP消耗改为当前PP与已损PP反转；使用非0PP技能命中前解异常并获1次免控；使用0PP技能必中、强制执行命中效果(无相谛变威力可穿盔/龙威)且使用后叠1层万相乖离(1~6层依次进化第五技至五衰，击败对手后重置并令敌阵亡精灵消逝)；当回合未使用技能则战阶末结算所有满足条件的无为效果并耗尽对应技能PP',
  ],

  rules: {
    // S2: 选招无视 PP 限制（消费阶段返回 undefined 以免遮蔽其他规则的免扣原因文本）
    [RULE_CHANNELS.FREE_PP_SLOT]: {
      priority: 20,
      fn: ({ fighter, state, phase }) => (phase === 'consume' ? undefined : isWuweiSoul(fighter, state)),
    },

    // S2 / S3-2: 0 PP 技能强制执行命中效果且行动后 PP 反转
    [RULE_CHANNELS.FORCES_ZERO_PP_EXEC]: {
      priority: 20,
      fn: ({ fighter, state }) => isWuweiSoul(fighter, state),
    },

    // S3-2: 第五技能按万相乖离层数（1~6）演化至 13739~13744
    [RULE_CHANNELS.RESOLVE_EFFECTIVE_MOVE]: {
      priority: 20,
      fn: ({ fighter, move, data, getMoveById, state }) => {
        if (!isWuweiSoul(fighter, state)) return undefined;
        const r = resolveWuweiFifthMove(fighter, move, data, getMoveById, state);
        return r !== move ? r : undefined;
      },
    },

    // S3-2: 击败对手后重置万相乖离并令对方阵亡精灵全部消逝
    [RULE_CHANNELS.ON_KO_TEAM_EFFECT]: {
      priority: 20,
      fn: ({ phase, state, koSide, log }) => {
        if (phase !== 'postDeath' || !(koSide === 0 || koSide === 1)) return false;
        return onWuweiKill(state, state.fighters?.[1 - koSide], koSide, log);
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self) return false;
      const ts = ensureTraitState(self);
      if (ts['wuwei:statSplit']?.a === 1) return false;
      const st = self.stats || {};
      const sum = (self.maxHp ?? 0) + (st.atk ?? 0) + (st.def ?? 0) + (st.spAtk ?? 0) + (st.spDef ?? 0) + (st.spd ?? 0);
      const half = Math.max(1, Math.floor(sum / 2));
      self.maxHp = half;
      self.hp = half;
      self.stats = { atk: half, def: half, spAtk: half, spDef: half, spd: half };
      ts['wuwei:statSplit'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: half };
      ctx.log?.(`${self.name} 魂印发动：所有能力值变为总和的一半（全能力 ${half}）`);
      return true;
    },

    beforeSkill(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      const ppBefore = ctx.ppBefore ?? ctx.slot?.pp ?? 0;
      if (ppBefore > 0) {
        // Gap Audit 4661 S3-1: 保留 tab-3 附属类异常，不误清附属异常
        const removed = hasAbnormal(self) ? clearStatuses(self, ctx, { preserveAffiliated: true }) : [];
        if (!Array.isArray(self.effects)) self.effects = [];
        const existing = self.effects.find((e) => !e.delay && e.spec?.op === 'immuneStatusCharges');
        if (existing) existing.spec.left = Math.max(existing.spec.left ?? 0, 1);
        else {
          self.effects.push({
            id: 1862, kind: 'turn', turns: null, hits: null, shield: null,
            bind: 'self', countBased: true, origin: 'soul',
            spec: { op: 'immuneStatusCharges', left: 1 },
          });
        }
        ctx.log?.(`${self.name} 使用非 0 PP 技能，${removed.length > 0 ? '解除异常状态并' : ''}免疫下次受到的异常状态`);
        return true;
      }
      return false;
    },

    afterSkill(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      if (!self || self.hp <= 0) return false;
      // 若本次 0 PP 技能已击败对手，击败后重置万相乖离（§10 晚于使用后），不得再叠回 1 层
      if (ctx.target && ctx.target.hp <= 0) return false;
      const ppBefore = ctx.ppBefore ?? 0;
      if (ppBefore === 0) {
        const ts = ensureTraitState(self);
        const cur = wuweiGualiLayers(self);
        const next = Math.min(6, cur + 1);
        ts['wuwei:guali'] = { k: 'counter', a: 1, p: 0, l: 0, b: getRound(ctx), e: 0, n: next };
        ctx.log?.(`${self.name} 使用 0 PP 技能，触发「万相乖离」（当前 ${next}/6 层）`);
        return true;
      }
      return false;
    },

    battlePhaseEnd(ctx) {
      if (!isPvpBattle(ctx) || isApprox(ctx)) return false;
      const self = getSelf(ctx);
      const foe = getFoe(ctx);
      const state = ctx.state;
      if (!self || self.hp <= 0) return false;
      const round = getRound(ctx);
      // 仅当回合自身未使用技能时触发「无为」
      if (self._usedSkillRound === round) return false;

      const moveById = state?.data?.moves ? new Map(state.data.moves.map((m) => [m.ID, m])) : null;
      const fallbackWuwei = new Map([[37458, 3], [28780, 4], [28781, 5], [37459, 6]]);
      let any = false;

      for (const sl of self.moves || []) {
        if (!sl || !(sl.pp > 0)) continue;
        let wuweiKind = null;
        const mv = moveById?.get(sl.id);
        if (mv?.SideEffect?.includes(2190)) {
          const idx = mv.SideEffect.indexOf(2190);
          // 2190 is always the last effect on 37458/28780/28781/37459
          wuweiKind = idx === mv.SideEffect.length - 1 ? mv.SideEffectArg?.at(-1) : fallbackWuwei.get(sl.id);
        } else {
          wuweiKind = fallbackWuwei.get(sl.id) ?? null;
        }
        if (!wuweiKind) continue;

        if (wuweiKind === 3 && hasAbnormal(self)) {
          sl.pp = 0;
          if (foe && foe.hp > 0) {
            if (!Array.isArray(foe.effects)) foe.effects = [];
            foe.effects.push({
              id: 2190, kind: 'turn', turns: 1, delay: 1, hits: null, shield: null,
              bind: 'target', origin: 'soul', spec: { op: 'switchBlock' },
            });
            ctx.log?.(`${self.name} 触发「无为·孑身诫」（耗尽 PP），令 ${foe.name} 下回合无法主动切换精灵`);
          }
          any = true;
        } else if (wuweiKind === 4 && foe && foe.hp > 0 && foe._usedSkillRound !== round) {
          sl.pp = 0;
          for (const fsl of foe.moves || []) {
            if (fsl.pp > 0) fsl.pp = Math.max(0, fsl.pp - 2);
          }
          ctx.log?.(`${self.name} 触发「无为·十玄释」（耗尽 PP），令 ${foe.name} 所有技能 PP 减少 2 点`);
          any = true;
        } else if (wuweiKind === 5 && foe && foe.hp > 0 && hasStatUp(foe)) {
          sl.pp = 0;
          ctx.clearRound(foe);
          ctx.log?.(`${self.name} 触发「无为·百法拜」（耗尽 PP），消除 ${foe.name} 的回合类效果`);
          any = true;
        } else if (wuweiKind === 6 && self.hp < self.maxHp && foe && foe.hp > 0) {
          sl.pp = 0;
          if (!Array.isArray(foe.effects)) foe.effects = [];
          foe.effects.push({
            id: 2190, kind: 'turn', turns: 1, delay: 1, hits: null, shield: null,
            bind: 'target', origin: 'soul', spec: { op: 'priority', a: -2 },
          });
          ctx.log?.(`${self.name} 触发「无为·千秋虔」（耗尽 PP），令 ${foe.name} 下回合先制 -2`);
          any = true;
        }
      }
      return any;
    },
  },

  sideEffects: {
    // 179 (无相谛): 若属性相同则技能威力提升{0}（实机为无条件变威力：move.Power + a[0]）
    179: {
      shape: 'n',
      label: '属性相同变威力提升',
      power(c, a) {
        c.power = (c.power ?? c.move?.Power ?? 0) + a[0];
        return true;
      },
    },

    // 1711 (千秋虔): 解除自身能力下降状态，解除成功则{0}%令对手{1}（臣服）
    1711: {
      shape: 'cD',
      label: '解弱成功概率令对手异常',
      after(c, a, h) {
        const cleared = clearSelfDown({ ...c, h });
        if (!Object.keys(cleared).length) return false;
        const sid = eng(a[1]);
        if (sid && c.target?.hp > 0 && roll(c, a[0])) {
          putStatus(c, 'foe', sid, null);
        }
        return true;
      },
    },

    // 1868 (千秋虔): 若对手当回合切换精灵则{0}%令对手{1}（臣服），未触发则{2}%令对手{3}（束缚）
    1868: {
      shape: 'cDcD',
      label: '抓切换或未触发施加异常',
      after(c, a) {
        if (!c.target || c.target.hp <= 0) return false;
        const foeSwitchedThisRound = c.target._switchedInRound === (c.state?.round ?? -1);
        if (foeSwitchedThisRound) {
          const sid = eng(a[1]);
          if (sid && roll(c, a[0])) return putStatus(c, 'foe', sid, null);
          return false;
        }
        const sid = eng(a[3]);
        if (sid && roll(c, a[2])) return putStatus(c, 'foe', sid, null);
        return false;
      },
    },

    // 185 (千秋虔): 若击败{0}（臣服）的对手，则为对方下个出战精灵附加{0}
    185: {
      shape: 'D',
      label: '击败特定异常对手令下只登场附着',
      after(c, a) {
        if (!(c.targetHpBefore > 0 && c.target?.hp <= 0) || c.koEffectsBlocked) return false;
        const sid = eng(a[0]);
        if (!sid) return false;
        const hadTargetStatus = (c.target.statuses || []).some((s) => s.id === sid);
        if (!hadTargetStatus || !c.state) return false;
        const foeSide = c.side === 0 ? 1 : (c.side === 1 ? 0 : c.state.fighters?.indexOf(c.target));
        if (foeSide === 0 || foeSide === 1) {
          const ss = ensureSideStateObj(c.state, foeSide);
          const list = ss.pendingEntryStatuses ?? [];
          list.push(sid);
          ss.pendingEntryStatuses = list;
          c.log?.(`${c.self.name} 击败处于「${STATUS_DEFS[sid]?.name ?? sid}」的对手，对方下只出战精灵将被附加该状态`);
          return true;
        }
        return false;
      },
    },
  },
});

registerSpiritPlugin(wuwei4661, { replace: true });
