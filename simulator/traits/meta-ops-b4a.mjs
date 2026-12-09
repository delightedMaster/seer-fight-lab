// Meta Top 30 Batch 4A soul primitives:
// 帝录天锋 (2090), 帝皇铠甲 (2125), 魂帝·天循道 (1620), 圣灵守护奥斯卡 (1030), 魔灵王·斯摩亚蒂 (847).
import {applyChanneledDamage, clearStageSign, addStage} from '../effects/ops.mjs';
import {applyStatusResult} from '../statuses.mjs';
import {wuxingMarkCount, grantWuxingMark} from '../effects/meta-batch4a.mjs';

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

function triggerDiluEntryEffects(ctx, count) {
  const self = ctx.self;
  const foe = ctx.foe;
  const n = Math.min(5, Math.max(0, count));
  if (n >= 1) {
    self.effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'damageCap', max: Math.max(1, Math.floor(self.maxHp * 0.25))}});
  }
  if (n >= 2) {
    self.effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'outgoingMul', a: 2, attacksOnly: true}});
  }
  if (n >= 3) {
    self.effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'critImmune'}});
  }
  if (n >= 4 && foe) {
    foe.effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target', origin: 'soul',
      spec: {op: 'healReduce', pct: 50}});
  }
  if (n >= 5) {
    self.effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul',
      spec: {op: 'turnEndDrainAllFoePp', amount: 1}});
  }
  if (n > 0) ctx.log(`${self.name} 触发第 ${n} 阶登场效果（持续 2 回合）`);
}

export function installMetaB4APrimitives(PRIMITIVES) {
  Object.assign(PRIMITIVES, {
    // =================== 帝录天锋 (2090) ===================
    diluEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      const ent = st['dilu:entries'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      ent.n += 1;
      st['dilu:entries'] = ent;
      if (ent.n < 6) triggerDiluEntryEffects(ctx, ent.n);
      return true;
    },

    diluTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (ctx.self.hp * 2 > ctx.self.maxHp && ctx.foe?.hp > 0) {
        let dropped = false;
        for (const k of ['atk', 'spAtk', 'spd']) {
          if (ctx.canStage?.(ctx.foe, -1) !== false && addStage(ctx.foe, k, -1)) dropped = true;
        }
        if (!dropped) {
          const ent = st['dilu:entries']?.n ?? 1;
          if (ent < 6) triggerDiluEntryEffects(ctx, ent);
          if (ctx.self.statuses?.length) ctx.self.statuses = [];
        }
      } else if (ctx.self.hp * 2 < ctx.self.maxHp) {
        st['dilu:lowHp'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
      }
      st['dilu:highDmg'] = {k: 'mark', a: 0, p: 0, l: 0, b: -1, e: 0};
      return true;
    },

    diluPrio(_node, ctx) {
      if (ctx.self.traitState?.['dilu:lowHp']?.b === (ctx.state?.round ?? 0)) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    diluPower(_node, ctx) {
      if (ctx.self.traitState?.['dilu:lowHp']?.b === (ctx.state?.round ?? 0) && ctx.move && [1, 2].includes(Number(ctx.move.Category))) {
        ctx.outgoingMul *= 2;
        return true;
      }
      return false;
    },

    diluAfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.foe || ctx.foe.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (ctx.dealt > 300) {
        st['dilu:highDmg'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
        const amt = Math.floor(ctx.foe.maxHp / 3);
        const d = applyChanneledDamage(ctx, ctx.foe, amt, 'percent');
        if (d > 0) ctx.heal(ctx.self, d);
      } else if (ctx.dealt === 0 && st['dilu:lowHp']?.b === round) {
        const d = applyChanneledDamage(ctx, ctx.foe, ctx.foe.hp, 'percent');
        if (d > 0) ctx.heal(ctx.self, d);
        ctx.log(`${ctx.self.name} 低血 0 攻伤触发反吸 ${d} 点体力`);
      }
      return true;
    },

    diluTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const round = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['dilu:highDmg']?.b !== round) {
        addStage(ctx.self, 'spAtk', 1);
        addStage(ctx.self, 'spd', 1);
        ctx.log(`${ctx.self.name} 本回合未造成高于 300 攻伤，特攻+1、速度+1`);
        return true;
      }
      return false;
    },

    // =================== 帝皇铠甲 (2125) ===================
    emperorArmorEntry(_node, ctx) {
      if (ctx.approx || !ctx.state) return false;
      const side = ctx.state.fighters.indexOf(ctx.self);
      if (side < 0) return false;
      const allMarks = ['金之肃革', '木之伸曲', '水之润下', '火之炎上', '土之稼穑'];
      const before = wuxingMarkCount(ctx.state);
      let added = 0;
      for (const name of allMarks) {
        if (wuxingMarkCount(ctx.state) >= 4) break;
        if (!(ctx.state.sideState?.[side]?.wuxing?.[name] > 0)) {
          grantWuxingMark(ctx.state, side, name, 5, ctx.log);
          added++;
        }
      }
      const marks = Math.min(3, before > 0 ? Math.max(1, added || before) : Math.min(3, wuxingMarkCount(ctx.state)));
      const statusPool = [5, 13, 16, 20, 9]; // 麻痹/感染/冰封/焚烬/石化
      for (let i = 0; i < marks; i++) {
        let cleared = false;
        if (i === 0 && ctx.foe) cleared = (ctx.clearRound?.(ctx.foe)?.cleared ?? 0) > 0;
        else if (i === 1 && ctx.foe) cleared = clearStageSign(ctx.foe, 'up');
        else if (i === 2 && ctx.self.statuses?.length) { ctx.self.statuses = []; cleared = true; }
        if (cleared && ctx.foe?.hp > 0) {
          const sid = statusPool[Math.floor(ctx.random() * statusPool.length)];
          const r = applyStatusResult(ctx.foe, sid, null, ctx.log, ctx.self, ctx.random);
          if (!r.succeeded) {
            ctx.foe.effects.push({id: 2125, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'target', spec: {op: 'blockAttack'}});
            ctx.foe.effects.push({id: 2125, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'target', spec: {op: 'blockStatus', chance: 100}});
          }
        } else {
          ctx.heal(ctx.self, 100);
        }
      }
      return true;
    },

    emperorArmorTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      if (st['armor:koHeal']?.a === 1) {
        const frac = st['armor:koHeal'].n || 1;
        st['armor:koHeal'].a = 0;
        const g = ctx.heal(ctx.self, Math.floor(ctx.self.maxHp / Math.max(1, frac)));
        st['armor:lastHeal'] = {k: 'counter', a: 1, p: 0, l: 0, b: ctx.state?.round ?? 0, e: 0, n: g};
        ctx.log(`${ctx.self.name} 击败回血触发，恢复 ${g} 点体力`);
        return true;
      }
      return false;
    },

    // =================== 魂帝·天循道 (1620) ===================
    hundiTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      if ((ctx.foe?.statuses?.length ?? 0) > 0) {
        st['hundi:foeStatusDrain'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
      }
      return true;
    },

    hundiPrio(_node, ctx) {
      const round = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['hundi:lowHitBoost']?.b === round) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    hundiOutgoing(_node, ctx) {
      const round = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['hundi:lowHitBoost']?.b === round) {
        ctx.outgoingMul *= 2;
        return true;
      }
      return false;
    },

    hundiAfterAttack(_node, ctx) {
      if (ctx.approx || !ctx.hit || !ctx.foe || ctx.foe.hp <= 0) return false;
      const round = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['hundi:foeStatusDrain']?.b === round) {
        const d = applyChanneledDamage(ctx, ctx.foe, Math.floor(ctx.foe.maxHp / 3), 'percent');
        if (d > 0) ctx.heal(ctx.self, d);
        ctx.log(`${ctx.self.name} 命中异常对手，吸取 ${d} 点体力`);
        return true;
      }
      return false;
    },

    hundiAfterHit(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe || ctx.foe.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (ctx.dealt > 300) {
        ctx.clearRound?.(ctx.foe);
        const ref = applyChanneledDamage(ctx, ctx.foe, ctx.dealt, 'percent');
        applyStatusResult(ctx.foe, 6, null, ctx.log, ctx.self, ctx.random); // 疲惫
        ctx.log(`${ctx.self.name} 受高伤反制：消回合、反弹 ${ref} 粉伤并尝试令对手疲惫`);
      } else {
        st['hundi:lowHitBoost'] = {k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: 0};
      }
      return true;
    },

    // =================== 圣灵守护奥斯卡 (740 / 1030) ===================
    oscarTurnStart(node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0 || !ctx.foe) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      const has2125 = ctx.self.moves?.some(m => m.id === 37198);
      const prevGuar = st['oscar:guaranteeBlock'];
      const guarActive = prevGuar?.a === 1 && (!node.nextRoundOnly || prevGuar.b === round);
      const guaranteed = has2125 || guarActive;
      const chance = guaranteed ? 100 : 50;
      if (ctx.random() * 100 < chance) {
        st['oscar:guaranteeBlock'] = {k: 'mark', a: 0, p: 0, l: 0, b: 0, e: 0};
        ctx.foe.effects.push({
          id: node.soulId ?? 1030, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'target', origin: 'soul',
          spec: {op: 'blockStatus', chance: 100},
        });
      } else {
        st['oscar:guaranteeBlock'] = {k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: 0};
      }
      return true;
    },

    oscarOutgoing(node, ctx) {
      const round = ctx.state?.round ?? 0;
      if (ctx.self.traitState?.['oscar:doubleNext']?.b === round) {
        const ampPct = node.ampPct ?? 100;
        ctx.outgoingMul *= 1 + ampPct / 100;
        return true;
      }
      return false;
    },

    oscarAfterAttack(_node, ctx) {
      if (ctx.approx || !(ctx.dealt > 0) || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      const pct = st['oscar:doubleNext']?.b === round ? 1.0 : 0.5;
      const g = ctx.heal(ctx.self, Math.floor(ctx.dealt * pct));
      if (g < 300) {
        st['oscar:doubleNext'] = {k: 'mark', a: 1, p: 0, l: 0, b: round + 1, e: 0};
      }
      return true;
    },

    // =================== 魔灵王·斯摩亚蒂 (847) ===================
    molingEntry(_node, ctx) {
      if (ctx.approx) return false;
      const st = ensureTs(ctx.self);
      if (st['once:molingEntry']) return false;
      st['once:molingEntry'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
      // 首次出战登场：无效对手下次攻击技能（不可穿盔，走 blockAttack actsOn:'foe'）
      ctx.self.effects.push({
        id: 847, kind: 'turn', turns: null, hits: 1, shield: null, bind: 'self', origin: 'soul',
        spec: {op: 'blockAttack', actsOn: 'foe', left: 1},
      });
      const cleared = ctx.foe ? (ctx.clearRound?.(ctx.foe)?.cleared ?? 0) > 0 : false;
      if (cleared) {
        st['moling:entryFear'] = {k: 'mark', a: 1, p: 0, l: 0, b: 0, e: 0};
      }
      return true;
    },

    molingTurnStart(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      const st = ensureTs(ctx.self);
      const round = ctx.state?.round ?? 0;
      if (st['moling:entryFear']?.a === 1) {
        st['moling:entryFear'].a = 0;
        if (ctx.foe?.hp > 0) applyStatusResult(ctx.foe, 7, null, ctx.log, ctx.self, ctx.random); // 害怕
      }
      if (ctx.self.hp * 2 > ctx.self.maxHp) {
        ctx.self.effects.push({
          id: 847, kind: 'turn', turns: 1, hits: null, shield: null, bind: 'self', origin: 'soul',
          spec: {op: 'lockRound'},
        });
      } else if (ctx.self.hp * 2 < ctx.self.maxHp) {
        st['moling:lowHp'] = {k: 'mark', a: 1, p: 0, l: 0, b: round, e: 0};
      }
      return true;
    },

    molingPrio(_node, ctx) {
      if (ctx.self.traitState?.['moling:lowHp']?.b === (ctx.state?.round ?? 0)) {
        ctx.priorityAdd += 1;
        return true;
      }
      return false;
    },

    molingTurnEnd(_node, ctx) {
      if (ctx.approx || ctx.self.hp <= 0) return false;
      if (ctx.self.traitState?.['moling:lowHp']?.b === (ctx.state?.round ?? 0)) {
        const g = ctx.heal(ctx.self, Math.floor(ctx.self.maxHp / 3));
        ctx.log(`${ctx.self.name} 低血回合末恢复 ${g} 点体力`);
        return true;
      }
      return false;
    },
  });
}
