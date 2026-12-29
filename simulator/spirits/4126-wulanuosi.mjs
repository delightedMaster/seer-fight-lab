/**
 * Single-File Autonomous Spirit Plugin: #4126 乌拉诺斯 (`effectIcon:1357`)
 *
 * Self-contained module owning 4126's:
 *   - Soul compiler (default priority 200) & 5 soul primitives (`uranusEntry`, `uranusTurnStart`, `uranusAfterAttack`, `uranusBattleEnd`, `uranusKoSwitch`)
 *   - Scoped state lifecycle (`stay`: `uranus:bloodPact`, `uranus:bloodShield`, `uranus:paralyzeRound`; `stayPrefixes`: `skill:869:`)
 *   - Cross-spirit RuleCenter rules (`PRIORITY_DELTA` for bloodPact +2, `ON_FIGHTER_LEAVE_FIELD` for voluntary switch-out `pendingUranusPact`)
 *   - Exclusive skill SideEffects (`834`, `67`, `869`; shared `1399` / `1395` remain in `effects/`)
 *
 * Note on Phase 0/1 compatibility:
 *   - `damage-pipeline.mjs:344-348` still applies `uranus:bloodShield` 25%–50% cut directly during Phase 0/1,
 *     so this plugin deliberately does NOT register `INCOMING_ATTACK_EXTRA_MUL` yet to avoid double-applying.
 *   - Unregisters legacy `'b7a:uranusBloodPact'` on `PRIORITY_DELTA` so bloodPact stays exactly `+2` (not `+4`).
 *
 * Gap-audit fixes applied:
 *   - M1-3 (SE#869): `skill:869:` registered in `state.stayPrefixes` so ramp resets on switch-out.
 *   - M4-2 (SE#834): Uses `h.delayedAura` (`delay: 1`) on Category-4 status move `27348`, with PVP boss-invalid guard.
 *   - M5-3 (SE#67): Deferred via `h.scheduleUnbeaten(c, 67, a, 'ko')` → `unbeatenEnd` so pink/soul KOs also trigger it.
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  unregisterRule,
  ensureTraitState,
  ensureSideStateObj,
  fighterSide,
  isPvpBattle,
  isApprox,
} from '../kernel/index.mjs';

export const URANUS_ID = 4126;
const URANUS_SOUL_ID = 'effectIcon:1357';
const PARALYZE_STATUS_ID = 5;

export const wulanuosiPlugin = defineSpirit({
  id: URANUS_ID,
  slug: 'wulanuosi',
  name: '乌拉诺斯',
  soulId: URANUS_SOUL_ID,
  coreMoveIds: [34599, 34594, 27347, 27348, 34598],
  soulMatch: (text) => typeof text === 'string' && text.includes('神王血契') && (text.includes('神王血盾') || text.includes('神王血咒')),
  families: ['meta-uranus-1357'],
  assumptions: [
    '乌拉诺斯（1357）：回合初对手麻痹则攻技附加1/3百分比伤害，战阶末未麻痹下回合全技先制+1；主动下场传神王血契(首回合免控，3回合攻技先制+2且附70%面板速度百分比伤害/属性消随机1技能PP并回70%面板速度体力)；主动上场自身获神王血盾(首回合受攻随机减伤25%-50%)；死亡退场下只同时获得血契与血盾',
  ],
  soulRules: [
    { hook: 'onEntry', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'uranusEntry' }] },
    { hook: 'turnStart', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'uranusTurnStart' }] },
    { hook: 'afterAttack', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'uranusAfterAttack' }] },
    { hook: 'battlePhaseEnd', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'uranusBattleEnd' }] },
    { hook: 'onKo', if: [{ op: 'affectedBoss', value: 0 }], then: [{ op: 'uranusKoSwitch' }] },
  ],

  state: {
    stay: ['uranus:bloodPact', 'uranus:bloodShield', 'uranus:paralyzeRound'],
    // M1-3 (SYS-12): SE#869 每次触发 +10% 计数器绑定本次在场，离场重置
    stayPrefixes: ['skill:869:'],
  },

  observe(f, ctx, out) {
    const ts = f.traitState;
    out.s0 = (ts?.['uranus:bloodShield']?.n ?? 0) > 0 ? 1 : 0;
    out.s1 = ts?.['uranus:paralyzeRound']?.n === 1 ? 1 : 0;
    const side = ctx?.side ?? fighterSide(ctx?.state, f);
    out.s2 = (side >= 0 && (ctx?.state?.sideState?.[side]?.pendingUranusPact ?? 0) > 0) ? 1 : 0;
    const ramp = ts?.['skill:869:34599']?.n ?? 0;
    out.s3 = Math.min(1, ramp / 6);
  },

  rules: {
    // 神王血契：3 回合内使用攻击技能先制 +2
    [RULE_CHANNELS.PRIORITY_DELTA]: {
      priority: 30,
      fn: ({ fighter, move }) => (
        move && (fighter?.traitState?.['uranus:bloodPact']?.n ?? 0) > 0 && [1, 2].includes(Number(move.Category))
          ? 2
          : 0
      ),
    },

    // 主动切换下场时预约「神王血契」（取代 engine.mjs:2467-2469）
    [RULE_CHANNELS.ON_FIGHTER_LEAVE_FIELD]: {
      priority: 60,
      fn: ({ state, side, fighter, reason }) => {
        if (reason !== 'voluntarySwitch' || !state || !isPvpBattle(state)) return false;
        if (!fighter || fighter.monsterId !== URANUS_ID || fighter.soul?.id !== URANUS_SOUL_ID || fighter.hp <= 0) {
          return false;
        }
        const resolvedSide = side >= 0 ? side : fighterSide(state, fighter);
        if (resolvedSide < 0) return false;
        const ss = ensureSideStateObj(state, resolvedSide);
        if (!ss) return false;
        ss.pendingUranusPact = fighter.stats.spd;
        return true;
      },
    },
  },

  primitives: {
    uranusTurnStart(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const ts = ensureTraitState(ctx.self);
      const paralyzed = Boolean(ctx.foe?.statuses?.some((s) => s.id === PARALYZE_STATUS_ID));
      ts['uranus:paralyzeRound'] = {
        k: 'counter',
        a: paralyzed ? 1 : 0,
        p: 0,
        l: 0,
        b: 0,
        e: ctx.state?.round ?? 0,
        n: paralyzed ? 1 : 0,
      };
      return paralyzed;
    },

    uranusAfterAttack(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const rec = ctx.self.traitState?.['uranus:paralyzeRound'];
      if (!rec || rec.e !== ctx.state?.round || rec.n !== 1) return false;
      if (!ctx.hit || !ctx.foe || ctx.foe.hp <= 0) return false;
      const amt = Math.floor(ctx.foe.maxHp / 3);
      const dealt = ctx.damage(ctx.foe, amt, { channel: 'percent', source: ctx.self });
      ctx.log?.(`${ctx.self.name} 魂印追加 ${dealt} 点百分比伤害`);
      return dealt > 0;
    },

    uranusBattleEnd(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx) || ctx.self.hp <= 0) return false;
      if (ctx.foe?.statuses?.some((s) => s.id === PARALYZE_STATUS_ID)) return false;
      ctx.self.nextPriority = (ctx.self.nextPriority ?? 0) + 1;
      ctx.log?.(`${ctx.self.name} 对手未处于麻痹，下回合所有技能先制 +1`);
      return true;
    },

    uranusEntry(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const ts = ensureTraitState(ctx.self);
      if (ctx.self._voluntarySwitchIn) {
        delete ctx.self._voluntarySwitchIn;
        ts['uranus:bloodShield'] = {
          k: 'counter',
          a: 1,
          p: 0,
          l: 0,
          b: 0,
          e: ctx.state?.round ?? 0,
          n: 1,
        };
        ctx.log?.(`${ctx.self.name} 主动切换上场，获得「神王血盾」`);
        return true;
      }
      return false;
    },

    uranusKoSwitch(_node, ctx) {
      if (isApprox(ctx) || !isPvpBattle(ctx)) return false;
      const side = ctx.side >= 0 ? ctx.side : fighterSide(ctx.state, ctx.self);
      if (side >= 0 && ctx.state) {
        const ss = ensureSideStateObj(ctx.state, side);
        if (ss) {
          ss.pendingUranusPact = ctx.self.stats.spd;
          ss.pendingUranusShield = true;
          ctx.log?.(`${ctx.self.name} 阵亡退场，己方下只出战精灵获得「神王血契」与「神王血盾」`);
        }
      }
      return true;
    },
  },

  sideEffects: {
    // 834 (恣睢暴君, Category 4, boss无效): {0}回合内自身能力提升状态被消除或吸取时，{1}回合内对手属性技能无效
    // M4-2: 使用 delayedAura（delay: 1）挂监控光环，保留 Category-4 `after` 时点
    834: {
      shape: 'tt',
      after(c, a, h) {
        if ((c.state?.boss ?? 0) !== 0) return false;
        h.delayedAura(c, 834, a[0], { op: 'onStatUpClearedBlockStatusSkill', blockTurns: a[1] });
        c.log?.(`${c.self.name} ${a[0]} 回合内能力提升被消除/吸取时，对手 ${a[1]} 回合属性技能无效`);
        return true;
      },
    },

    // 67 (陨雷降世斩, Category 2, boss有效): 当次攻击击败对方时减少对方下次出战精灵的最大体力1/{0}
    // M5-3 (SYS-13): 延迟至 §10 unbeatenEnd('ko') 结算，覆盖粉伤/魂印补刀击杀
    67: {
      shape: 'f',
      after(c, a, h) {
        return h.scheduleUnbeaten(c, 67, a, 'ko');
      },
      unbeatenEnd(c, a) {
        if (!(c.targetHpBefore > 0 && (c.target?.hp ?? 0) <= 0) || !c.state || !(a[0] > 0)) return false;
        if (c.koEffectsBlocked) return false;
        const mySide = c.side >= 0 ? c.side : fighterSide(c.state, c.self);
        if (mySide < 0) return false;
        const oppSs = ensureSideStateObj(c.state, 1 - mySide);
        if (oppSs) oppSs.nextEntryMaxHpCutFrac = Math.max(oppSs.nextEntryMaxHpCutFrac ?? 0, a[0]);
        c.log?.(`击败 ${c.target.name}，对手下次出战精灵最大体力减少 1/${a[0]}`);
        return true;
      },
    },

    // 869 (穹·戾临寰宇, Category 2, boss有效): 附加自身速度{0}%的百分比伤害，每次触发增加{1}%，最高{2}%
    869: {
      shape: 'ppp',
      after(c, a, h) {
        if (!c.target || c.target.hp <= 0) return false;
        const ts = ensureTraitState(c.self);
        const key = `skill:869:${c.move?.ID ?? 0}`;
        const rec = ts[key] ?? { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0 };
        const pct = Math.min(a[2], a[0] + rec.n * a[1]);
        rec.n += 1;
        ts[key] = rec;
        const raw = Math.floor((c.self.stats.spd * pct) / 100);
        const n = h.hurt(c, c.target, { fixed: raw }, 'percent');
        c.log?.(`${c.target.name} 受到速度 ${pct}% 的 ${n} 点百分比伤害`);
        return n > 0;
      },
    },
  },
});

// Phase 0/1: remove legacy `b7a:uranusBloodPact` before registering plugin rule so PRIORITY_DELTA sums to +2 (not +4).
unregisterRule(RULE_CHANNELS.PRIORITY_DELTA, 'b7a:uranusBloodPact');
registerSpiritPlugin(wulanuosiPlugin, { replace: true });
