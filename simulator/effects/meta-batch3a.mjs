// Meta BP Batch 3A skill SideEffects: 镇世·乔特鲁德 (4186), 无极圣武 (4800), 混沌地王莱茵哈特 (3516).
import {STAT_KEYS, applyOutgoingAmp, breakShield, clearMoveSlotsPp, hasStatUp} from './ops.mjs';
import {reverseStatDowns} from '../kernel/stage-pipeline.mjs';
import {clearStatuses, engineStatusFromClient} from '../statuses.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {grantImmuneStatusCharges} from './meta-batch1.mjs';
import {procShieldBreakAuras} from './meta-batch1b.mjs';

export const META_BATCH3A_SHAPES = {
  // 镇世·乔特鲁德 (4186)
  816: 'n',
  840: 'f',
  883: 'pp',
  1531: 'tnn',
  1669: 'dc',
  1670: 'cDc',
  1672: 'n',
  // 无极圣武 (4800)
  783: 'tf',
  1663: 'n',
  1955: 'n',
  2237: 'n',
  2252: 'n',
  2274: 'n',
  2343: '',
  2344: '',
  2346: '',
  2347: '',
  2348: '',
  // 混沌地王莱茵哈特 (3516)
  605: 'bnp',
  1077: 'tDt',
  1087: 't',
  1280: 'ppp',
  1281: '',
  1626: 'p',
  1752: 'nnn',
  2318: '',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = idx => engineStatusFromClient(idx);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}
function ensureSideState(state, side) {
  if (!state.sideState) state.sideState = [{}, {}];
  return state.sideState[side];
}

export function heroGloryLayers(f) {
  return Math.max(0, Math.min(5, f?.traitState?.['counter:heroGlory']?.n ?? 0));
}

export function wuzhuTurns(f) {
  return (f?.effects || []).find(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'wuzhu')?.turns ?? 0;
}

export function weiqieTurns(f) {
  return (f?.effects || []).find(e => !e.delay && (e.turns == null || e.turns > 0) && e.spec?.op === 'weiqie')?.turns ?? 0;
}

export function grantWeiqie(target, turns, log) {
  if (!(turns > 0)) return false;
  const ex = (target.effects || []).find(e => e.spec?.op === 'weiqie');
  if (ex) ex.turns = Math.max(ex.turns ?? 0, turns);
  else target.effects.push({id: 2009, kind: 'turn', turns, hits: null, shield: null, bind: 'target', origin: 'soul', spec: {op: 'weiqie'}});
  log?.(`${target.name} 陷入 ${turns} 回合「威怯」（非真实伤害额外减少 60%）`);
  return true;
}

export function grantWuzhu(target, turns, log) {
  if (!(turns > 0)) return false;
  const ex = (target.effects || []).find(e => e.spec?.op === 'wuzhu');
  if (ex) ex.turns = Math.max(ex.turns ?? 0, turns);
  else target.effects.push({id: 2009, kind: 'turn', turns, hits: null, shield: null, bind: 'target', origin: 'soul', spec: {op: 'wuzhu'}});
  log?.(`${target.name} 被附加 ${turns} 回合「武诛」`);
  return true;
}

function reverseSelfStatDown(c) {
  const { changed: flipped } = reverseStatDowns(c, c.self, { respectLock: true });
  if (flipped) c.log(`${c.self.name} 反转了自身能力下降状态`);
  return flipped;
}

export function buildMetaBatch3A(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const pow = apply => ({hooks: ['power'], apply});

  return {
    // =================== 镇世·乔特鲁德 (4186) ===================
    816: after((c, a) => {
      c.grantAttackDamageImmune(c.self, {hits: a[0]});
      h.grantTurn(c.self, 816, null, {hits: a[0], spec: {op: 'reflectAttackExact'}});
      c.log(`${c.self.name} 免疫下 ${a[0]} 次攻击伤害并反弹等量体力扣除`);
    }),
    840: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
        const foeSide = c.state.fighters.indexOf(c.target);
        if (foeSide >= 0) {
          ensureSideState(c.state, foeSide).entryDrainFrac = a[0];
          c.log(`${c.self.name} 击败对手，对方下只精灵出战时将被吸取最大体力 1/${a[0]}`);
        }
      }
    }),
    883: after((c, a) => {
      if (c.hit && c.state) {
        const foeSide = c.state.fighters.indexOf(c.target);
        if (foeSide >= 0) {
          const ss = ensureSideState(c.state, foeSide);
          ss.nextMaxHpCutPct = Math.min(a[1], (ss.nextMaxHpCutPct ?? 0) + a[0]);
          c.log(`${c.self.name} 削减对方下只精灵最大体力 ${ss.nextMaxHpCutPct}%`);
        }
      }
    }),
    1531: after((c, a) => {
      if (a[2] === 1) {
        h.grantTurn(c.self, 1531, a[0], {spec: {op: 'customSkillAura', kind: 'percentTrueDmg', pct: a[1]}});
        c.log(`${c.self.name} ${a[0]} 回合内使用技能附加自身最大体力 ${a[1]}% 真实伤害`);
      } else {
        h.grantTurn(c.self, 1531, a[0], {spec: {op: 'customSkillAura', kind: 'fixedDmg', amount: a[1]}});
        c.log(`${c.self.name} ${a[0]} 回合内使用技能附加 ${a[1]} 点固定伤害`);
      }
    }),
    1669: after((c, a) => {
      const alive = c.self.teamAlive ?? 1;
      const dbl = roll(c, Math.min(100, alive * a[1]));
      h.buffAll(c, dbl ? a[0] * 2 : a[0], c.self);
    }),
    1670: {hooks: ['skillEffect'], apply(c, a) {
      const bonus = c.foeCounters ? a[2] : 0;
      const sid = eng(a[1]);
      if (sid && rollStatusChance(c, Math.min(100, a[0] + bonus)) && putStatus(c, 'foe', sid, null)) return;
      c.clearRound(c.target);
    }},
    1672: after((c, a) => {
      if (c.self.hp < c.self.maxHp && c.target.hp > 0) {
        const {removed, gained} = h.skillDrain(c, c.target, a[0], 'fixed');
        h.logDrain(c, removed, gained);
      }
    }),

    // =================== 无极圣武 (4800) ===================
    783: after((c, a) => {
      h.grantTurn(c.self, 783, a[0], {spec: {op: 'onStatUpClearedPink', frac: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内能力提升被消除或吸取时附加对手 1/${a[1]} 百分比伤害`);
    }),
    1663: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0 && c.state) {
        const idx = c.state.fighters?.indexOf(c.target) ?? -1;
        const foeSide = idx >= 0 ? idx : (c.side != null ? 1 - c.side : -1);
        if (foeSide >= 0) {
          const ss = ensureSideState(c.state, foeSide);
          const loss = a[0] || 5;
          ss.nextSwitchInPpLoss = (ss.nextSwitchInPpLoss ?? 0) + loss;
          c.log(`${c.self.name} 击败对手，对手下只登场精灵将额外损失随机 ${loss} 点技能 PP`);
        }
      }
    }),
    1955: after((c, a) => {
      if (!c.state?.teams) return;
      const side = c.side ?? c.state.fighters.indexOf(c.self);
      const act = c.state.active?.[side];
      if (side < 0) return;
      let count = 0;
      for (let k = 0; k < c.state.teams[side].length; k++) {
        const m = c.state.teams[side][k];
        if (k !== act && m.hp > 0) { m.hp = Math.min(m.maxHp, m.hp + a[0]); count++; }
      }
      if (count > 0) c.log(`${c.self.name} 为己方 ${count} 只场下精灵各恢复 ${a[0]} 点体力`);
    }),
    2237: pow((c, a) => {
      const selfAlive = c.self.teamAlive ?? 1;
      const foeAlive = c.target.teamAlive ?? 1;
      if (selfAlive === 1 && foeAlive > selfAlive) {
        c.power += (foeAlive - selfAlive) * a[0];
      }
    }),
    2252: after((c, a) => {
      if (c.targetHpBefore > 0 && c.target.hp <= 0) {
        grantImmuneStatusCharges(h, c, c.self, 2252, a[0]);
      }
    }),
    2274: after((c, a) => {
      let restored = 0;
      for (const slot of c.self.moves || []) {
        const cap = slot.maxPp ?? 5;
        if (cap > slot.pp) { restored += cap - slot.pp; slot.pp = cap; }
      }
      if (restored > 0 && c.target.hp > 0) {
        const {removed, gained} = h.skillDrain(c, c.target, restored * a[0], 'fixed');
        c.log(`${c.self.name} 恢复全部 ${restored} 点 PP，吸取 ${removed} 体力（恢复 ${gained}）`);
      }
    }),
    2343: after((c) => {
      const wt = weiqieTurns(c.target);
      if (wt > 0 && c.target.hp > 0) {
        // 绑自身、后延：先手当回合即封技，后手时晚 1 回合生效。
        const delay = c.movedFirst === false ? 1 : 0;
        h.grantTurn(c.self, 2343, wt, {delay, spec: {op: 'blockAttack', actsOn: 'foe', chance: 100}});
        h.grantTurn(c.self, 2343, wt, {delay, spec: {op: 'blockStatus', actsOn: 'foe', chance: 100}});
        c.log(`${c.target.name} 因 ${wt} 回合威怯，${wt} 回合内所有技能无效`);
      }
    }),
    2344: after((c) => {
      if (c.self.hp <= 0) return;
      const side = c.side ?? c.state?.fighters?.indexOf(c.self);
      if (side >= 0 && c.state?.teams) {
        for (const mate of c.state.teams[side]) {
          if (mate !== c.self && mate.hp > 0) {
            for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd']) mate.stats[k] += 65;
            mate.maxHp += 65;
            mate.hp += 65;
            // 英雄之诫（下场保留）：特性概率 ≤50%→0% / >50%→100%、最高异常抗性 100%、失去全免抗性
            ensureTs(mate)['wuji:heroPrecept'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
            if (mate.resistance) {
              const priPct = mate.resistance.primary != null ? (mate.resistance.primaryPct ?? 0) : -1;
              const secPct = mate.resistance.secondary != null ? (mate.resistance.secondaryPct ?? 0) : -1;
              if (secPct > priPct && mate.resistance.secondary != null) {
                mate.resistance.secondaryPct = 100;
              } else if (mate.resistance.primary != null) {
                mate.resistance.primaryPct = 100;
              }
              mate.resistance.otherPct = 0; // 失去全免抗性
            }
          }
        }
        c.log(`${c.self.name} 耀武辉遗消逝，为己方队友附加「英雄之诫」（全能力+65、特性概率极化、最高异常抗性100%、失去全免抗性）`);
      }
      c.self.vanished = true;
      c.damage(c.self, c.self.hp, {channel: 'recoil', source: c.self});
    }),
    2346: {
      hooks: ['onUse'],
      apply(c) {
        if (heroGloryLayers(c.self) >= 3 && c.self.statuses?.length) {
          clearStatuses(c.self, c);
          c.log(`${c.self.name} 英雄之耀≥3，使用时解除自身异常状态`);
        }
      },
    },
    2347: {
      hooks: ['onUse'],
      apply(c) {
        if (heroGloryLayers(c.self) >= 3) {
          c.clearRound(c.self);
          c.log(`${c.self.name} 英雄之耀≥3，使用时消除自身回合类效果`);
        }
      },
    },
    2348: after((c) => {
      if (c.self.hp > c.target.hp && c.target.hp > 0) grantWeiqie(c.target, 3, c.log);
    }),

    // =================== 混沌地王莱茵哈特 (3516) ===================
    605: after((c, a) => {
      const cond = a[0] === 1 ? c.self.hp > c.target.hp : c.self.hp < c.target.hp;
      if (cond && c.target.hp > 0) {
        const ref = a[1] === 0 ? c.self.hp : c.self.maxHp;
        const dealt = h.applyPink(c, c.target, Math.floor((ref * a[2]) / 100));
        c.log(`${c.target.name} 受到 ${dealt} 点百分比伤害`);
      }
    }),
    1077: after((c, a) => {
      h.grantTurn(c.self, 1077, a[0], {spec: {op: 'onFoeAttackStatusOrBlock', statusIdx: a[1], blockTurns: a[2]}});
      c.log(`${c.self.name} ${a[0]} 回合内对手攻击后触发异常，未触发则令其下 ${a[2]} 回合属性技无效`);
    }),
    1087: after((c, a) => {
      if (reverseSelfStatDown(c) && c.target.hp > 0) {
        h.delayedAura(c, 1087, a[0], {op: 'blockAttack'}, c.target);
        h.delayedAura(c, 1087, a[0], {op: 'blockStatus', chance: 100}, c.target);
        c.log(`${c.self.name} 反转成功，${c.target.name} 下 ${a[0]} 回合技能无效`);
      }
    }),
    1280: after((c, a) => {
      const st = ensureTs(c.self);
      const rec = st['counter:1280'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      const pct = Math.min(a[2], a[0] + rec.n * a[1]);
      rec.n += 1;
      st['counter:1280'] = rec;
      const dealt = h.applyPink(c, c.target, Math.floor((c.self.hp * pct) / 100));
      c.log(`${c.self.name} 附加自身当前体力 ${pct}%（${dealt} 点）百分比伤害`);
    }),
    1281: after((c) => {
      const sh = c.self.shield ?? 0;
      if (sh <= 0) return;
      breakShield(c.self, c.target, c);
      h.hurt(c, c.target, {fixed: sh}, 'fixed');
      if (sh > 300) {
        h.applyPink(c, c.target, Math.floor(c.self.maxHp / 3));
      } else {
        const g = h.skillHeal(c, c.self, Math.floor(c.self.maxHp / 3));
        h.applyPink(c, c.target, g);
      }
      c.log(`${c.self.name} 消耗全部 ${sh} 点护盾造成固伤并追加 1/3 百分比伤害`);
    }),
    1626: after((c, a) => {
      if (c.movedFirst === false && (c.self.shieldLostThisRound ?? 0) > 0 && c.target.hp > 0) {
        const ref = Math.floor((c.self.shieldLostThisRound * a[0]) / 100);
        const dealt = h.applyPink(c, c.target, ref);
        c.log(`${c.self.name} 后手将护盾承伤的 ${a[0]}%（${dealt} 点）以百分比伤害反弹`);
      }
    }),
    1752: after((c, a) => {
      c.addShield(c.self, a[0]);
      h.grantTurn(c.self, 1752, null, {spec: {op: 'onShieldBreakDrainPp', drain: a[1], ppZero: a[2]}});
    }),
    2318: after((c) => {
      const sh = c.self.shield ?? 0;
      if (sh <= 0) return;
      breakShield(c.self, c.target, c, { triggerBreak: false });
      const bonus = Math.floor(sh / 400) * 40;
      const dealt = h.applyPink(c, c.target, sh + bonus);
      c.log(`${c.self.name} 主动击破全部 ${sh} 点护盾，附加 ${dealt} 点百分比伤害`);
      // 视为护盾被击破 -> 触发魂印护盾击破效果 + 1752 护盾消失效果!
      procShieldBreakAuras(c.self, c.target, c);
    }),
  };
}
