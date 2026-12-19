/**
 * Single-File Spirit Plugin: 4762 湮灭之主·咤克斯 (effectIcon:1973)
 *
 * Self-contained module owning 4762's:
 *   - Soul text matching & 7 standard timing hooks
 *   - Cross-spirit rules (`BLOCKS_STATUS_GLOBAL` for 10-layer 魔王咒怨 control immunity,
 *     `IMMUNE_INSTANT_KILL` for bag Zhakesi converting foe instant-kill into +1 魔王咒怨)
 *   - EventCenter watcher (`INSTANT_KILL_RESOLVED` for 魔王咒怨 same-HP teammate sweep)
 *   - Exclusive skill SideEffects (`698`, `803`, `2295`, `2296`)
 */
import {
  RULE_CHANNELS,
  BATTLE_EVENTS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  ensureSideStateObj,
  fighterSide,
  isPvpBattle,
  hasTraitOp,
} from '../kernel/index.mjs';
import {
  applyOutgoingAmp,
  clearFoeStatUps,
  clearStageSign,
  replenishGuards,
  devilCurseLayers,
  addDevilCurse,
} from '../effects/ops.mjs';
import { STATUS_DEFS, engineStatusFromClient } from '../statuses.mjs';
import { putStatus, rollStatusChance } from '../effects/conditional-status.mjs';

export { devilCurseLayers, addDevilCurse };

const ZHAKESHI_ID = 4762;
const eng = (idx) => engineStatusFromClient(idx);

function teamOf(state, side) {
  if (Array.isArray(state?.teams?.[side])) return state.teams[side];
  return state?.fighters?.[side] ? [state.fighters[side]] : [];
}

function hasZhakesiSoul(fighter) {
  return hasTraitOp(fighter, 'spirit:4762:modifyOutgoing') || hasTraitOp(fighter, 'zhakesiOutgoing');
}

/**
 * 魔王咒怨 (effectDes 292)：自身触发秒杀时，额外选择对方所有当前体力与原秒杀目标相等的精灵为目标。
 */
export function applyDevilCurseSameHpKill(state, attacker, target, origHp, log, syncTeamCountsFn = null) {
  if (!state || !isPvpBattle(state) || !attacker || !(origHp > 0)) return 0;
  if (devilCurseLayers(attacker) < 1) return 0;
  const tgtSide = fighterSide(state, target);
  if (tgtSide < 0 || !Array.isArray(state.teams?.[tgtSide])) return 0;
  let extra = 0;
  for (const mate of state.teams[tgtSide]) {
    if (mate && mate !== target && mate.hp > 0 && mate.hp === origHp) {
      mate.hp = 0;
      extra += 1;
      log?.(`${attacker.name}「魔王咒怨」触发，额外秒杀同体力（${origHp}）的 ${mate.name}！`);
    }
  }
  if (extra > 0) {
    if (typeof syncTeamCountsFn === 'function') {
      syncTeamCountsFn(state);
    } else {
      for (const s of [0, 1]) {
        const team = state.teams?.[s];
        if (!Array.isArray(team)) continue;
        const dead = team.filter(m => m.hp <= 0).length;
        for (const m of team) m.teamDead = dead;
        if (state.fighters?.[s]) state.fighters[s].teamDead = dead;
      }
    }
  }
  return extra;
}

export const zhakesiPlugin = defineSpirit({
  id: ZHAKESHI_ID,
  slug: 'zhakesi',
  name: '湮灭之主·咤克斯',
  soulId: 'effectIcon:1973',
  coreMoveIds: [37912, 29047, 29048, 37913, 37914],
  soulTextIncludes: ['魔王咒怨', '令对手的体力上限减少35%'],
  families: ['meta-zhakesi-1973'],
  assumptions: [
    '湮灭之主·咤克斯（1973）：开局对方每有1只瞬杀特性精灵获1层魔王咒怨；在包内对方秒杀改使自身获1层；触发秒杀额外选中对方所有同体力精灵；受击满血消对手回合与强化，残血获已损血 50% 护盾护罩且回合末回等量血；击败全能力+35 并获 2 层魔王咒怨；阵亡削对手 35% 体力上限。',
  ],

  rules: {
    // 10+ 层魔王咒怨：免疫控制类异常（对持有该印记的所有精灵均生效，含 4761 琉梦 SE #2305）
    [RULE_CHANNELS.BLOCKS_STATUS_GLOBAL]: {
      priority: 45,
      fn: ({ fighter, id, battle }) => (
        isPvpBattle(battle) && devilCurseLayers(fighter) >= 10 && Boolean(STATUS_DEFS[id]?.control)
      ),
    },
    // 位于出战背包时：对手的秒杀效果改为使自身获得 1 层魔王咒怨
    [RULE_CHANNELS.IMMUNE_INSTANT_KILL]: {
      priority: 30,
      fn: ({ state, attacker, tgtSide, log }) => {
        if (!isPvpBattle(state) || tgtSide < 0) return false;
        const attSide = attacker ? fighterSide(state, attacker) : 1 - tgtSide;
        if (attSide === tgtSide) return false;
        const bagZhakesi = teamOf(state, tgtSide).filter(
          f => f && f.monsterId === ZHAKESHI_ID && !f.vanished && hasZhakesiSoul(f),
        );
        if (bagZhakesi.length === 0) return false;
        for (const z of bagZhakesi) {
          addDevilCurse(z, 1, log);
          log?.(`${z.name} 位于出战背包，将对手的秒杀效果改为自身获得 1 层「魔王咒怨」`);
        }
        return true;
      },
    },
  },

  events: {
    // 触发秒杀成功时：额外秒杀对方所有与原目标同体力的精灵
    [BATTLE_EVENTS.INSTANT_KILL_RESOLVED]: {
      priority: 20,
      fn: (ev, ctx) => {
        const p = ev.payload;
        if (!p || p.blocked) return;
        applyDevilCurseSameHpKill(ctx?.state, p.attacker, p.target, p.origHp, ctx?.log);
      },
    },
  },

  timings: {
    onBattleStart(ctx) {
      if (!isPvpBattle(ctx.state)) return false;
      const st = ensureTraitState(ctx.self);
      if (st['once:zhakesiShunshaScan']) return false;
      st['once:zhakesiShunshaScan'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
      const mySide = ctx.side >= 0 ? ctx.side : fighterSide(ctx.state, ctx.self);
      if (mySide < 0) return false;
      let cnt = 0;
      for (const m of teamOf(ctx.state, 1 - mySide)) {
        if (m && m.characteristic === 'shunsha') cnt += 1;
      }
      if (cnt > 0) addDevilCurse(ctx.self, cnt, ctx.log);
      return cnt > 0;
    },

    modifyOutgoing(ctx) {
      if (!isPvpBattle(ctx.state)) return false;
      if (!ctx.move || ![1, 2].includes(Number(ctx.move.Category))) return false;
      const layers = devilCurseLayers(ctx.self);
      if (layers <= 0) return false;
      applyOutgoingAmp(ctx, layers * 5, { extra: false });
      if (!ctx.approx && ctx.foe && ctx.random() * 100 < layers * 3) {
        // 新保底伤害时点（时点一览 §5.1 第 10 步）：晚于大部分增伤、早于减伤
        ctx.preReduceFloor = Math.max(ctx.preReduceFloor ?? 0, ctx.foe.maxHp);
      }
      return true;
    },

    modifyIncoming(ctx) {
      if (!isPvpBattle(ctx.state)) return false;
      const layers = devilCurseLayers(ctx.self);
      if (layers <= 0) return false;
      ctx.reduceAddPct = (ctx.reduceAddPct ?? 0) + layers * 5;
      return true;
    },

    beforeFoeSkill(ctx) {
      if (!isPvpBattle(ctx.state) || ctx.self.hp <= 0 || !ctx.foe) return false;
      if (ctx.self.hp >= ctx.self.maxHp) {
        ctx.clearRound?.(ctx.foe);
        clearFoeStatUps(ctx, ctx.foe);
      } else {
        const half = Math.floor((ctx.self.maxHp - ctx.self.hp) * 0.5);
        if (half > 0) replenishGuards(ctx, 1973, half, half);
      }
      return true;
    },

    afterAttack(ctx) {
      if (!isPvpBattle(ctx.state) || ctx.koEffectsBlocked) return false;
      if (ctx.foe && ctx.foe.hp <= 0) {
        const ts = ensureTraitState(ctx.self);
        const koKey = `${ctx.state?.round ?? 0}:${ctx.foe.monsterId}:${ctx.foe.name}`;
        if (ts['zax:lastKoBoost'] === koKey) return false;
        ts['zax:lastKoBoost'] = koKey;
        // 5 场实机抓包铁证：击败对手仅提升全能力 +35 与 maxHp +35，当前 hp 不变
        for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) ctx.self.stats[k] += 35;
        ctx.self.maxHp += 35;
        addDevilCurse(ctx.self, 2, ctx.log);
        return true;
      }
      return false;
    },

    battlePhaseEnd(ctx) {
      if (!isPvpBattle(ctx.state) || ctx.self.hp <= 0) return false;
      if (ctx.foe?._usedSkillRound !== ctx.state.round) return false;
      const tot = (ctx.self.shield ?? 0) + (ctx.self.barrier ?? 0);
      if (tot > 0 && ctx.self.hp < ctx.self.maxHp) {
        ctx.heal(ctx.self, tot);
        return true;
      }
      return false;
    },

    onKo(ctx) {
      if (!isPvpBattle(ctx.state) || !ctx.foe || ctx.foe.hp <= 0) return false;
      const cut = Math.floor(ctx.foe.maxHp * 0.35);
      ctx.foe.maxHp = Math.max(1, ctx.foe.maxHp - cut);
      ctx.foe.hp = Math.min(ctx.foe.hp, ctx.foe.maxHp);
      ctx.log(`${ctx.self.name} 阵亡反噬，削减 ${ctx.foe.name} 35%（-${cut}）体力上限`);
      return true;
    },
  },

  sideEffects: {
    // 击败触发下只上场概率控场
    698: {
      shape: 'cD',
      after(c, a) {
        if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
          const foeSide = c.state.fighters.indexOf(c.target);
          if (foeSide >= 0) {
            ensureSideStateObj(c.state, foeSide).entryStatusChance = { chance: a[0], statusId: eng(a[1]) };
          }
        }
      },
    },
    // 概率控场，未触发则回血 + 限伤
    803: {
      shape: 'cDftn',
      after(c, a, h) {
        const sid = eng(a[1]);
        if (sid && rollStatusChance(c, a[0]) && putStatus(c, 'foe', sid, null)) return;
        h.skillHeal(c, c.self, Math.floor(c.self.maxHp / Math.max(1, a[2])));
        h.grantTurn(c.self, 803, a[3], { spec: { op: 'incoming', kind: 'attack', cap: a[4] } });
      },
    },
    // 2295 绝灭·万物哀鸣：废除第五、回满对手血、耗尽全部 PP 转为魔王咒怨；层数 > 5 直接秒杀对手
    2295: {
      shape: '',
      skillEffect(c) {
        const pp = Math.max(0, c.slot?.pp ?? 0);
        if (c.slot) { c.slot.pp = 0; c.slot.maxPp = 0; c.slot.locked = true; }
        if (c.self) {
          ensureTraitState(c.self)['zax:fifthLocked'] = { k: 'mark', a: 1, p: 0, l: 1, b: c.state?.round ?? 0, e: 0 };
        }
        if (c.target.hp > 0) c.target.hp = c.target.maxHp;
        const layers = pp ? addDevilCurse(c.self, pp, c.log) : devilCurseLayers(c.self);
        if (layers > 5 && c.target.hp > 0) {
          c.log(`${c.self.name} 魔王咒怨（${layers} 层 > 5）触发绝灭秒杀！`);
          if (c.strike) {
            const team = c.state.teams?.[1 - c.side] ?? [c.target];
            const totalMaxHp = team.reduce((sum, m) => sum + (m.vanished ? 0 : m.maxHp), 0);
            c.strike.preReduceFloor = Math.max(c.strike.preReduceFloor ?? 0, totalMaxHp);
          }
          c.instantKill?.(c.target);
        }
      },
    },
    // 2296 限界归无：技效时点（红伤前）同步对方最低体力上限并削减其余五维，避免先击杀在场目标误落场下
    2296: {
      shape: '',
      skillEffect(c) {
        if (!c.state?.teams) return;
        const foeSide = c.state.fighters.indexOf(c.target);
        if (foeSide < 0) return;
        const lowest = c.state.teams[foeSide].filter(m => m.hp > 0).sort((x, y) => x.maxHp - y.maxHp)[0];
        if (lowest && lowest.maxHp < c.self.maxHp) {
          const diff = c.self.maxHp - lowest.maxHp;
          lowest.maxHp += diff;
          lowest.hp += diff;
          const cut = Math.min(50, diff);
          for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) {
            lowest.stats[k] = Math.max(1, lowest.stats[k] - cut);
          }
          c.log(`${c.self.name} 限界归无：${lowest.name} 体力上限同步 +${diff}，其余能力 -${cut}`);
        }
      },
    },
  },
});

registerSpiritPlugin(zhakesiPlugin);
export default zhakesiPlugin;
