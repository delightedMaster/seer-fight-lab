/**
 * Single-File Spirit Plugin: 3741 上古魔尊·库贝萨 (effectIcon:1016)
 *
 * Self-contained module owning 3741's:
 *   - Soul text matching & 7 standard timing hooks (including 29246 荒予咒缚 realtime switch)
 *   - Cross-spirit rule (`NON_RED_SOUL_SURVIVE` for status-endure 1 HP on pink/true lethal)
 *   - Exclusive skill SideEffects (`2395`, `2393`, `2388`, `2394`, `1393`; shared `34`/`1400`/`1978` remain in `effects/`)
 */
import {
  RULE_CHANNELS,
  defineSpirit,
  registerSpiritPlugin,
  ensureTraitState,
  isPvpBattle,
} from '../kernel/index.mjs';
import { countStatusSkillBlocks, installRuneChainOrCurse } from '../effects/meta-batch7a.mjs';
import { clearStatuses } from '../statuses.mjs';

const KUBESA_ID = 3741;

export function kubesaHasSpellSeal(fighter) {
  if (!fighter || fighter.monsterId !== KUBESA_ID) return false;
  return fighter.traitState?.['kubesa:spellSeal']?.a === 1
    || Boolean(fighter.moves?.some(s => s.id === 29246));
}

export function kubesaCanEndureLethal(fighter, state) {
  if (!fighter || fighter.monsterId !== KUBESA_ID || !isPvpBattle(state)) return false;
  if (kubesaHasSpellSeal(fighter)) return (fighter.statuses?.length ?? 0) > 0;
  const rec = fighter.traitState?.['kubesa:endureRound'];
  return Boolean(rec && rec.e === state?.round && rec.n === 1);
}

function kubesaHighActive(self, foe, state) {
  if (kubesaHasSpellSeal(self)) return Boolean(foe && foe.hp > 0 && self.hp > foe.hp);
  const rec = self.traitState?.['kubesa:highRound'];
  return Boolean(rec && rec.e === state?.round && rec.n === 1);
}

function kubesaLowActive(self, foe, state) {
  if (kubesaHasSpellSeal(self)) return Boolean(foe && foe.hp > 0 && self.hp < foe.hp);
  const rec = self.traitState?.['kubesa:lowRound'];
  return Boolean(rec && rec.e === state?.round && rec.n === 1);
}

export const kubesaPlugin = defineSpirit({
  id: KUBESA_ID,
  slug: 'kubesa',
  name: '上古魔尊·库贝萨',
  soulId: 'effectIcon:1016',
  coreMoveIds: [32670, 29246, 22193, 26430, 32673],
  soulMatch: (text) => (text.includes('残留1点体力') || text.includes('保留1点体力')) && text.includes('200-400'),
  families: ['meta-kubesa-1016'],
  assumptions: [
    '上古魔尊·库贝萨（1016）：未带荒予咒缚(29246)按回合开始时判定异常死残1血解异常(boss无效)、高血+50%攻伤且附20%-40%已损百分比伤害(boss有效)、低血-50%受攻且战阶末回200-400体力(boss有效)；携带29246时移除“回合开始时”限制改为上述条件实时判定，并将符文锁链升级为3回合单次触发符文咒印',
  ],

  rules: {
    [RULE_CHANNELS.NON_RED_SOUL_SURVIVE]: {
      priority: 30,
      fn: ({ fighter, amount, hpBefore, state }) => (
        fighter?.monsterId === KUBESA_ID && kubesaCanEndureLethal(fighter, state) && amount >= hpBefore
      ),
    },
    [RULE_CHANNELS.BYPASS_COUNTER_REWRITE]: {
      priority: 30,
      fn: ({ fighter }) => fighter?.monsterId === KUBESA_ID,
    },
  },

  timings: {
    onEntry(ctx) {
      if (!isPvpBattle(ctx.state)) return false;
      const has29246 = Boolean(ctx.self.moves?.some(s => s.id === 29246));
      if (!has29246) return false;
      const ts = ensureTraitState(ctx.self);
      ts['kubesa:spellSeal'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1 };
      ctx.log?.(`${ctx.self.name} 携带「荒予咒缚」，移除魂印回合开始时限制（转为实时判定）并将符文锁链升级为符文咒印`);
      return true;
    },

    turnStart(ctx) {
      if (kubesaHasSpellSeal(ctx.self)) return false;
      const ts = ensureTraitState(ctx.self);
      const r = ctx.state?.round ?? 0;
      if (isPvpBattle(ctx.state) && (ctx.self.statuses?.length ?? 0) > 0) {
        ts['kubesa:endureRound'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: r, n: 1 };
      }
      if (ctx.foe && ctx.foe.hp > 0) {
        if (ctx.self.hp > ctx.foe.hp) {
          ts['kubesa:highRound'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: r, n: 1 };
        } else if (ctx.self.hp < ctx.foe.hp) {
          ts['kubesa:lowRound'] = { k: 'counter', a: 1, p: 0, l: 0, b: 0, e: r, n: 1 };
        }
      }
      return true;
    },

    surviveLethal(ctx) {
      if (!kubesaCanEndureLethal(ctx.self, ctx.state)) return false;
      if (!kubesaHasSpellSeal(ctx.self) && ctx.self.traitState?.['kubesa:endureRound']) {
        ctx.self.traitState['kubesa:endureRound'].n = 0;
      }
      ctx.self.hp = 1;
      clearStatuses(ctx.self, ctx);
      ctx.surviveKeep = 1;
      ctx.log?.(`${ctx.self.name} 异常残留 1 点体力并立即解除异常状态`);
      return true;
    },

    modifyOutgoing: {
      approx: false,
      fn(ctx) {
        if (!kubesaHighActive(ctx.self, ctx.foe, ctx.state)) return false;
        if (![1, 2].includes(ctx.move?.Category)) return false;
        ctx.outgoingMul *= 1.5;
        return true;
      },
    },

    modifyIncoming: {
      approx: false,
      fn(ctx) {
        if (!kubesaLowActive(ctx.self, ctx.foe, ctx.state)) return false;
        ctx.incomingMul *= 0.5;
        return true;
      },
    },

    afterSkill(ctx) {
      if (!kubesaHighActive(ctx.self, ctx.foe, ctx.state)) return false;
      if (!ctx.foe || ctx.foe.hp <= 0) return false;
      const lost = Math.max(0, ctx.foe.maxHp - ctx.foe.hp);
      if (lost <= 0) return false;
      const pct = 20 + ctx.random() * 20;
      const dealt = ctx.damage(ctx.foe, Math.floor((lost * pct) / 100), { channel: 'percent', source: ctx.self });
      ctx.log?.(`${ctx.self.name} 附加 ${ctx.foe.name} 已损体力 ${pct.toFixed(0)}% 的 ${dealt} 点百分比伤害`);
      return dealt > 0;
    },

    battlePhaseEnd(ctx) {
      if (ctx.self.hp <= 0 || !kubesaLowActive(ctx.self, ctx.foe, ctx.state)) return false;
      const amt = 200 + Math.floor(ctx.random() * 201);
      const gained = ctx.heal?.(ctx.self, amt) ?? 0;
      ctx.log?.(`${ctx.self.name} 战斗阶段结束随机恢复 ${gained} 点体力`);
      return gained > 0;
    },
  },

  sideEffects: {
    // 2395: 携带此技能时，每次登场时移除自身专属特性中的“回合开始时”，之后自身的符文锁链效果改为符文咒印
    2395: {
      shape: '',
      after() { return true; },
    },
    // 2393: {0}回合内，双方每处于1种属性技能无效状态，自身造成的技能伤害额外提升{1}%
    2393: (h) => ({
      shape: 'tp',
      hooks: ['afterAttack', 'outgoing'],
      apply(c, a) {
        if (c.hook === 'afterAttack') {
          h.grantTurn(c.self, 2393, a[0], { spec: { op: 'statusBlockCountAmp', pct: a[1] } });
          return true;
        }
        return false;
      },
    }),
    // 2388: 解除自身所处的异常状态并消耗自身当前体力的{0}%，本次技能附加自身最大体力值{1}%的{2}系属性伤害
    2388: {
      shape: 'ppn',
      after(c, a, h) {
        if (c.self.statuses?.length) {
          clearStatuses(c.self, c);
          c.log(`${c.self.name} 解除自身异常状态`);
        }
        const spend = Math.floor((c.self.hp * a[0]) / 100);
        c.self.hp = Math.max(1, c.self.hp - spend);
        const raw = Math.floor((c.self.maxHp * a[1]) / 100);
        const mult = c.effectiveness ? c.effectiveness(a[2], c.target.type) : 1;
        let ampMul = 1;
        for (const effect of c.self.effects || []) {
          if (effect.kind !== 'turn' || effect.delay || (effect.turns != null && effect.turns <= 0) || effect.spec?.actsOn) continue;
          if (effect.spec?.op === 'statusBlockCountAmp') {
            const cnt = countStatusSkillBlocks(c.self) + countStatusSkillBlocks(c.target);
            if (cnt > 0) ampMul *= 1 + (cnt * effect.spec.pct) / 100;
          }
        }
        const baseAmt = Math.floor(raw * mult);
        const amt = ampMul !== 1 ? Math.floor(baseAmt * ampMul) : baseAmt;
        const n = h.hurt(c, c.target, { fixed: amt }, 'attribute');
        c.log(`${c.target.name} 受到 ${n} 点系别属性伤害（×${mult}${ampMul !== 1 ? `，封属增伤 ×${ampMul}` : ''}）`);
        return n > 0;
      },
    },
    // 2394: 技能无效时，触发1次符文锁链
    2394: (h) => ({
      shape: '',
      hooks: ['voided'],
      apply(c) {
        return installRuneChainOrCurse({
          self: c.self,
          grantTurn: (f, id, turns, opts) => h.grantTurn(f, id, turns, opts),
          log: c.log,
        }, 2);
      },
    }),
    // 1393: {0}回合内每回合使用技能则令对手防御-{1}、速度-{2}，未触发则附加对手最大体力1/{3}的百分比伤害
    1393: {
      shape: 'tnnf',
      skillEffect(c, a, h) {
        h.skillGate(c, 1393, a[0], { op: 'roundStatDownOrPercent', def: a[1], spd: a[2], frac: a[3] });
        return true;
      },
    },
  },
});

registerSpiritPlugin(kubesaPlugin);
