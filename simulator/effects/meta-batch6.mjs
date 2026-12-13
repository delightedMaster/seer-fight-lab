// Meta Top 30 Awakening / Bond / Optimal-Loadout Batch 6 skill SideEffects (32 effects):
// 736, 789, 1203, 1289, 1347, 1414, 1431, 1485, 1558, 1665, 1784, 1909, 1932, 2195, 2222,
// 2319, 2342, 2345, 2350, 2353, 2358, 2359, 2360, 2361, 2365, 2380, 2427, 2428, 2429, 2488, 2492, 2498.
import {
  STAT_KEYS, applyOutgoingAmp, clearStageSign, addStage, hasStatUp, hasStatDown, clearMoveSlotsPp,
} from './ops.mjs';
import {engineStatusFromClient} from '../statuses.mjs';
import {putStatus, rollStatusChance} from './conditional-status.mjs';
import {takeFoeUp} from './conditional-stage.mjs';
import {procStatUpClearedAuras} from './meta-batch1.mjs';
import {isXinDead} from './meta-batch2a.mjs';
import {ningjieLayers} from './meta-batch2b.mjs';
import {heroGloryLayers} from './meta-batch3a.mjs';

export const META_BATCH6_SHAPES = {
  // 圣光莫妮卡(觉) (3711)
  736: 't',
  1485: 'cDcD',
  1558: 'tp',
  1909: 'pp',
  2380: 'n',
  2427: '',
  2428: '',
  2429: 'n',
  // 混元天尊 (3788)
  789: 't',
  1431: '',
  // 蓓丽安特 (4643)
  1203: 'nnn',
  // 乔列尼德(觉) (3524)
  1289: 'n',
  // 薇尔诗 (4000)
  1347: 'D',
  2488: '',
  2492: 't',
  2498: 'DDnn',
  // 镇世·乔特鲁德(觉) (4186)
  1414: 'D',
  1665: 'dp',
  1932: 'tD',
  2222: 'p',
  2358: '',
  2359: '',
  2360: 'p',
  2361: 'D',
  2365: '',
  // 伽玛星魂(绊) (3896)
  1784: 't',
  // 无极圣武 (4800)
  2195: 'tn',
  2342: 'nn',
  2345: '',
  // 混沌地王莱茵哈特(觉) (3516)
  2319: 'ppn',
  // 战之狂热·英卡洛斯 (3586)
  2350: 'p',
  2353: 'p',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = idx => engineStatusFromClient(idx);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

export function buildMetaBatch6(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});
  const prio = apply => ({hooks: ['priority'], apply});

  return {
    // =================== 圣光莫妮卡(觉) (3711) ===================
    736: {hooks: ['skillEffect'], apply(c, a) {
      const count = STAT_KEYS.filter(k => (c.target.stages?.[k] ?? 0) > 0).length;
      if (clearStageSign(c.target, 'up')) {
        c.log(`${c.target.name} 的能力提升被清除`);
        if (count > 0) procStatUpClearedAuras(c.target, c.self, count, c);
        h.grantTurn(c.self, 736, a[0], {spec: {op: 'blockStatus', actsOn: 'foe', chance: 100}});
        c.log(`${c.self.name} 消强成功，${a[0]} 回合内令 ${c.target.name} 属性技能无效`);
      }
    }},
    1485: after((c, a) => {
      if (!hasStatUp(c.target)) return;
      const s1 = eng(a[1]);
      if (s1 && rollStatusChance(c, a[0]) && putStatus(c, 'foe', s1, null)) return;
      const s2 = eng(a[3]);
      if (s2 && rollStatusChance(c, a[2])) putStatus(c, 'foe', s2, null);
    }),
    1558: after((c, a) => {
      h.delayedAura(c, 1558, a[0], {op: 'critAmpAdd', pct: a[1]});
      c.log(`${c.self.name} 下 ${a[0]} 回合致命一击伤害额外提升 ${a[1]}%`);
    }),
    1909: after((c, a) => {
      if (c.self.hp <= 0) return;
      const wasAbove = c.self.hp * 100 > c.self.maxHp * a[1];
      const nextHp = Math.max(1, Math.min(c.self.maxHp, Math.floor((c.self.maxHp * a[0]) / 100)));
      c.self.hp = nextHp;
      c.log(`${c.self.name} 体力重置为最大体力的 ${a[0]}%（${nextHp}）`);
      if (wasAbove) {
        c.self.effects.push({
          id: 1909, kind: 'pending', turns: null, hits: null, shield: null, bind: 'self',
          spec: {op: 'postEndSetHpPct', pct: a[0]},
        });
      }
    }),
    2380: after((c, a) => {
      h.grantTurn(c.self, 2380, null, {spec: {op: 'forceHitCrit', left: a[0]}});
      c.log(`${c.self.name} 下 ${a[0]} 次致命一击视为命中并强制执行命中效果`);
    }),
    2427: after((c) => {
      const cur = ningjieLayers(c.self);
      if (cur <= 0) return;
      const spent = Math.floor(cur / 2);
      const remain = cur - spent;
      // 宁界之律达到 5 层时锁定不再消耗
      if (cur < 5 && c.self.traitState?.['counter:ningjie']) {
        c.self.traitState['counter:ningjie'].n = remain;
      }
      if (remain > 0) {
        h.grantTurn(c.self, 2427, remain, {spec: {op: 'blockStatus', actsOn: 'foe', chance: 100}});
        c.log(`${c.self.name} 剩余 ${remain} 道宁界之律，令 ${c.target.name} ${remain} 回合内属性技能命中效果失效`);
      }
    }),
    2428: after((c) => {
      const side = c.side ?? c.state?.fighters?.indexOf(c.self);
      const team = (side >= 0 && c.state?.teams?.[side]) ? c.state.teams[side] : [c.self];
      const totalQionghua = team.reduce((sum, m) => sum + Math.max(0, m?.traitState?.['counter:qionghua']?.n ?? 0), 0);
      const cur = ningjieLayers(c.self);
      if (cur < totalQionghua && cur < 5) {
        const st = ensureTs(c.self);
        const rec = st['counter:ningjie'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: cur};
        rec.n = Math.min(5, cur + totalQionghua);
        st['counter:ningjie'] = rec;
        c.log(`${c.self.name} 宁界之律低于己方琼华之庇（${totalQionghua}），获得 ${totalQionghua} 道宁界之律（当前 ${rec.n}）`);
      }
    }),
    2429: after((c, a) => {
      const hasRound = (c.target.effects || []).some(
        e => (e.kind === 'round' || e.kind === 'turn') && !e.countBased && !e.origin && (e.turns == null || e.turns > 0)
      );
      if (!hasRound) return;
      const avail = (c.target.moves || []).filter(m => m.pp > 0);
      const picked = h.pickSome(avail, a[0], c.random);
      const cleared = clearMoveSlotsPp(c.target, picked, c);
      if (cleared > 0) c.log(`${c.target.name} 处于回合类效果，${cleared} 项技能 PP 归零`);
    }),

    // =================== 混元天尊 (3788) ===================
    789: {hooks: ['skillEffect'], apply(c, a) {
      const res = c.clearRound(c.target);
      if (!res?.blocked && (res?.cleared ?? 0) > 0) {
        h.delayedAura(c, 789, a[0], {op: 'incoming', kind: 'attack', pct: -100}, c.target);
        h.delayedAura(c, 789, a[0], {op: 'incoming', kind: 'pink', pct: -100}, c.target);
        c.log(`${c.self.name} 断回合成功，${c.target.name} 下 ${a[0]} 回合受到的伤害翻倍`);
      }
    }},
    1431: {
      hooks: ['priority', 'outgoing'],
      apply(c) {
        if (!isXinDead(c.self)) return;
        if (c.hook === 'priority') c.priorityAdd += 1;
        else c.extraCritRate = Math.max(c.extraCritRate ?? 0, 0.25);
      },
    },

    // =================== 蓓丽安特 (4643) ===================
    1203: after((c, a) => {
      if ((c.dealt ?? 0) < a[0]) {
        h.delayedAura(c, 1203, a[1], {op: 'priority', a: a[2]});
        c.log(`${c.self.name} 伤害低于 ${a[0]}，下 ${a[1]} 次技能先制 +${a[2]}`);
      }
    }),

    // =================== 乔列尼德(觉) (3524) ===================
    1289: after((c, a) => {
      // 双倍弹弱（实测弹弱不受锁弱化影响）
      const drops = {};
      for (const k of STAT_KEYS) {
        if ((c.self.stages?.[k] ?? 0) < 0) drops[k] = c.self.stages[k];
      }
      if (!Object.keys(drops).length) return;
      clearStageSign(c.self, 'down');
      let appliedAny = false;
      if (!c.blocksStatDown?.(c.target) && c.canStage(c.target, -1)) {
        for (const [k, v] of Object.entries(drops)) {
          const prev = c.target.stages[k];
          addStage(c.target, k, v * 2);
          if (c.target.stages[k] !== prev) appliedAny = true;
        }
      }
      if (appliedAny) {
        h.grantTurn(c.target, 1289, null, {hits: a[0], spec: {op: 'blockAttack'}});
        h.grantTurn(c.target, 1289, null, {hits: a[0], spec: {op: 'blockStatus', chance: 100}});
        c.log(`${c.self.name} 双倍反馈能力下降成功，${c.target.name} 下 ${a[0]} 次技能无效`);
      }
    }),

    // =================== 薇尔诗 (4000) ===================
    1347: after((c, a) => {
      if (!hasStatUp(c.target)) return;
      if (!c.blocksStatDown?.(c.target) && c.canStage(c.target, -1)) {
        let reversed = false;
        for (const k of STAT_KEYS) {
          if ((c.target.stages[k] ?? 0) > 0) {
            c.target.stages[k] = -c.target.stages[k];
            reversed = true;
          }
        }
        if (reversed) {
          c.log(`${c.self.name} 反转了 ${c.target.name} 的能力提升状态`);
          const sid = eng(a[0]);
          if (sid) putStatus(c, 'foe', sid, null);
          return;
        }
      }
      if (clearStageSign(c.target, 'up')) {
        c.log(`${c.self.name} 反转失败，改为消除 ${c.target.name} 的能力提升状态`);
      }
    }),
    2488: {
      hooks: ['priority', 'outgoing'],
      apply(c) {
        if ((c.state?.prevRoundTrueDmg ?? 0) > 0) {
          if (c.hook === 'priority') c.priorityAdd += 3;
          else { c.overrideMoveType = 223; c.forceStab = true; }
        }
      },
    },
    2492: after((c, a) => {
      const shieldCleared = (c.self.shield ?? 0) + (c.target.shield ?? 0);
      const barrierCleared = (c.self.barrier ?? 0) + (c.target.barrier ?? 0);
      c.self.shield = 0;
      c.self.barrier = 0;
      c.target.shield = 0;
      c.target.barrier = 0;
      if (shieldCleared === barrierCleared && c.target.hp > 0) {
        h.grantTurn(c.target, 2492, a[0], {spec: {op: 'switchBlock'}});
        h.grantTurn(c.target, 2492, a[0], {spec: {op: 'blockStatus', chance: 100}});
        c.log(`${c.self.name} 消除护盾与护罩数额相等（${shieldCleared}），${c.target.name} ${a[0]} 回合内无法主动切换且属性技能无效`);
      }
    }),
    // 2498 必须在伤害结算前执行（outgoing），每未触发 1 种异常当次攻击伤害翻倍 1 次（乘算 ×2 / ×4）
    2498: out((c, a) => {
      if (c.clearRound(c.target).cleared > 0) {
        let missed = 0;
        const s1 = eng(a[0]);
        if (!s1 || !putStatus(c, 'foe', s1, null)) missed++;
        const s2 = eng(a[1]);
        if (!s2 || !putStatus(c, 'foe', s2, null)) missed++;
        const doublings = Math.floor(missed / Math.max(1, a[2])) * a[3];
        if (doublings > 0) {
          c.ampExtraMuls.push(2 ** doublings);
          c.log(`${c.self.name} 断回合未触发 ${missed} 种异常，当次攻击伤害 ×${2 ** doublings}`);
        }
      }
    }),

    // =================== 镇世·乔特鲁德(觉) (4186) ===================
    1414: {hooks: ['skillEffect'], apply(c, a) {
      const r1 = c.clearRound(c.self).cleared > 0;
      const r2 = c.clearRound(c.target).cleared > 0;
      if (r1 || r2) {
        const sid = eng(a[0]);
        if (sid) {
          putStatus(c, 'self', sid, null);
          putStatus(c, 'foe', sid, null);
        }
      }
    }},
    1665: after((c, a) => {
      const side = c.side ?? c.state?.fighters?.indexOf(c.self);
      const dead = (side >= 0 && c.state?.teams?.[side])
        ? c.state.teams[side].filter(m => m.hp <= 0 && !m.vanished).length
        : (c.self.teamDead ?? 0);
      const dbl = dead > 0 && roll(c, Math.min(100, dead * a[1]));
      h.buffAll(c, dbl ? a[0] * 2 : a[0], c.self);
    }),
    1932: after((c, a) => {
      const exemptId = eng(a[1]);
      h.grantTurn(c.self, 1932, a[0], {spec: {op: 'immuneReflectExcept', exemptId}});
      c.log(`${c.self.name} ${a[0]} 回合内免疫并反弹除特定异常外的所有异常状态`);
    }),
    2222: out((c, a) => {
      if (c.target.hp >= c.target.maxHp) applyOutgoingAmp(c, a[0], false);
    }),
    2358: out((c) => {
      if (c.self.traitState?.['qiao:xuanyuan']?.a === 0 && !c.self.traitState?.['qiao:xuanyuan']?.v) {
        c.ignoreFoeUp = true;
      }
    }),
    2359: out((c) => {
      if (c.self.traitState?.['qiao:jinzu']?.a === 0 && !c.self.traitState?.['qiao:jinzu']?.v) {
        c.ignoreAttackImmune = true;
      }
    }),
    2360: after((c, a) => {
      let clearedAny = false;
      if (clearStageSign(c.self, 'up')) clearedAny = true;
      if (clearStageSign(c.self, 'down')) clearedAny = true;
      if (clearStageSign(c.target, 'up')) clearedAny = true;
      if (clearStageSign(c.target, 'down')) clearedAny = true;
      if ((c.self.shield ?? 0) > 0) { c.self.shield = 0; clearedAny = true; }
      if ((c.self.barrier ?? 0) > 0) { c.self.barrier = 0; clearedAny = true; }
      if ((c.target.shield ?? 0) > 0) { c.target.shield = 0; clearedAny = true; }
      if ((c.target.barrier ?? 0) > 0) { c.target.barrier = 0; clearedAny = true; }
      if (clearedAny) {
        if (c.target.hp > 0) {
          const d = h.hurt(c, c.target, {percentMax: a[0], of: 'target'}, 'percent');
          c.log(`${c.self.name} 消除成功，对 ${c.target.name} 附加 ${d} 点百分比伤害`);
        }
        // 免疫下次攻击伤害（走伤害管线，与 816 万龙朝息一致）+ 反弹免疫量的真实伤害
        c.grantAttackDamageImmune(c.self, {hits: 1});
        h.grantTurn(c.self, 2360, null, {hits: 1, spec: {op: 'reflectAttackExact'}});
      }
    }),
    // 2361 必须在伤害结算前执行（outgoing），吸强成功使自身狂暴当回合即可吃翻倍
    2361: out((c, a) => {
      const took = takeFoeUp({...c, h});
      if (Object.keys(took).length > 0) {
        const sid = eng(a[0]);
        if (sid) putStatus(c, 'self', sid, null);
      }
    }),
    2365: {
      hooks: ['voided', 'miss'],
      apply(c) {
        h.grantTurn(c.self, 2365, null, {spec: {op: 'nextAttackMakeDragon', left: 2}});
        c.log(`${c.self.name} 技能无效，下 2 次攻击将令对手变为龙系`);
      },
    },

    // =================== 伽玛星魂(绊) (3896) ===================
    1784: after((c, a) => {
      // 实测：非先出手（对手本回合不再行动）时延续到下回合；通用挡伤（可被穿盔）
      const turns = c.movedFirst !== true ? a[0] + 1 : a[0];
      h.grantTurn(c.self, 1784, turns, {hits: 1, spec: {op: 'nonCritBlock'}});
      c.log(`${c.self.name} 获得 ${turns} 回合免疫下 1 次非致命一击攻击伤害`);
    }),

    // =================== 无极圣武 (4800) ===================
    2195: {hooks: ['skillEffect'], apply(c, a) {
      if (c.clearRound(c.target).cleared > 0) {
        h.delayedAura(c, 2195, a[0], {op: 'priority', a: -a[1]}, c.target);
        c.log(`${c.self.name} 断回合成功，${c.target.name} 下 ${a[0]} 回合先制 -${a[1]}`);
      }
    }},
    2342: after((c, a) => {
      const levels = STAT_KEYS.reduce((s, k) => s + Math.max(0, c.target.stages?.[k] ?? 0), 0);
      const count = STAT_KEYS.filter(k => (c.target.stages?.[k] ?? 0) > 0).length;
      if (levels > 0 && clearStageSign(c.target, 'up')) {
        if (count > 0) procStatUpClearedAuras(c.target, c.self, count, c);
        const dmg = Math.floor(levels / Math.max(1, a[0])) * a[1];
        if (dmg > 0 && c.target.hp > 0) {
          const dealt = h.hurt(c, c.target, {fixed: dmg}, 'fixed');
          c.log(`${c.self.name} 消除 ${levels} 级强化，附加 ${dealt} 点固定伤害`);
        }
      }
    }),
    2345: prio((c) => {
      if (heroGloryLayers(c.self) >= 3) c.priorityAdd += 1;
    }),

    // =================== 混沌地王莱茵哈特(觉) (3516) ===================
    2319: after((c, a) => {
      const worms = Math.max(0, c.target.traitState?.['counter:liuhunGu']?.n ?? 0);
      const pct = a[0] + worms * a[1];
      const dualDef = (c.self.stats?.def ?? 300) + (c.self.stats?.spDef ?? 300);
      const amt = Math.floor((dualDef * pct) / 100);
      const dealt = c.target.hp > 0 ? h.applyPink(c, c.target, amt, 'percent') : 0;
      if (dealt <= 0 && c.target.hp > 0) {
        // 先增加自身封邪之嶂，再按当前层数为对手种下留魂之蛊
        const selfSt = ensureTs(c.self);
        const fx = selfSt['counter:fengxie'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
        fx.n = Math.min(4, (fx.n ?? 0) + (a[2] || 1));
        selfSt['counter:fengxie'] = fx;
        const foeSt = ensureTs(c.target);
        const gu = foeSt['counter:liuhunGu'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
        gu.n = Math.min(4, (gu.n ?? 0) + fx.n);
        foeSt['counter:liuhunGu'] = gu;
        c.log(`${c.target.name} 未受百分比伤害，${c.self.name} 封邪之嶂增至 ${fx.n} 层并为对手种下留魂之蛊（当前 ${gu.n} 只）`);
      }
    }),

    // =================== 战之狂热·英卡洛斯 (3586) ===================
    2350: {
      hooks: ['skillEffect', 'afterAttackDamage'],
      apply(c, a) {
        if (c.hook === 'skillEffect' && c.hit && c.strike) {
          const lost = Math.max(0, c.self.maxHp - c.self.hp);
          const noDown = !hasStatDown(c.target);
          const pct = noDown ? a[0] * 2 : a[0];
          c.strike.preReduceFloor = Math.max(c.strike.preReduceFloor ?? 0, Math.floor((lost * pct) / 100));
          c.strike.heal2350 = noDown;
        } else if (c.hook === 'afterAttackDamage') {
          if (c.strike?.heal2350 && c.strikeDamage > 0 && c.self.hp > 0) {
            const g = h.skillHeal(c, c.self, c.strikeDamage);
            c.log(`${c.self.name} 虐饕伏苍斩将 ${c.strikeDamage} 点攻击伤害恢复为 ${g} 点体力`);
          }
        }
      },
    },
    2353: {
      hooks: ['skillEffect', 'afterAttackDamage'],
      apply(c, a) {
        if (!c.strike) return;
        if (c.hook === 'skillEffect') {
          if (!c.hit || c.self.hp <= 0) return;
          if (c.self.shield > 0) {
            c.strike.fixed2353 = c.self.shield;
            c.self.shield = 0;
            c.log(`${c.self.name} 消耗 ${c.strike.fixed2353} 点护盾`);
          } else {
            const spent = Math.min(Math.floor((c.self.maxHp * a[0]) / 100), c.self.hp - 1);
            c.strike.fixed2353 = spent;
            c.self.hp -= spent;
            if (spent > 0) c.log(`${c.self.name} 消耗自身 ${spent} 点体力`);
          }
        } else if (c.strike.fixed2353 > 0 && c.target.hp > 0) {
          const d = h.hurt(c, c.target, {fixed: c.strike.fixed2353}, 'fixed');
          c.log(`${c.self.name} 虐饕伏苍斩附加 ${d} 点固定伤害`);
        }
      },
    },
  };
}
