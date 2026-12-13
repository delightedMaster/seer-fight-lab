// Meta Top 20 Batch 2A skill SideEffects: 灭战神决·盖亚 (4766), 混元天尊 (3788), 武心婵 (4500).
import {STAT_KEYS, applyOutgoingAmp, clearMoveSlotsPp, hasStatUp} from './ops.mjs';
import {STATUS_DEFS, CLIENT_STATUS_NAMES, engineStatusFromClient} from '../statuses.mjs';
import {putStatus, rollStatusChance, STATUS_LISTS} from './conditional-status.mjs';

export const META_BATCH2A_SHAPES = {
  // 灭战神决·盖亚 (4766)
  733: 'D',
  1693: 'tfn',
  2291: 'ttp',
  2292: 'p',
  2293: 'n',
  2294: '',
  2298: '',
  2299: '',
  2300: 'cD',
  // 混元天尊 (3788)
  1165: 'tt',
  1215: 'd',
  1256: 'nDnp',
  1269: 'tf',
  1328: 'cpcp',
  1432: '',
  1434: '',
  1435: '',
  1437: '',
  // 武心婵 (4500)
  1984: 'tp',
  1985: 'p',
  1986: 'n',
  1987: 'p',
  1988: 'n',
  1990: 'd',
  1991: 'd',
  1992: '',
  1993: 'tn',
  1994: 'tnt',
  1995: '',
};

const roll = (c, p) => c.random() * 100 < p;
const eng = idx => engineStatusFromClient(idx);
const ALL_RANDOM_IDS = STATUS_LISTS[176].names.map(name => eng(CLIENT_STATUS_NAMES.indexOf(name))).filter(Boolean);
const CTRL_RANDOM_IDS = ALL_RANDOM_IDS.filter(id => STATUS_DEFS[id]?.control);

function ensureTs(f) {
  if (!f.traitState) f.traitState = {};
  return f.traitState;
}

// --- 灭战神决·盖亚 武道 helpers ---
// wudaoPath: 0 = 血之道, 1 = 邪之道, 2 = 天之道
export function getWudao(f) {
  const st = f?.traitState?.['wudao:state'];
  return st ? {path: st.n ?? 0, reversed: st.p === 1, blockedDmg: st.l ?? 0, buffNext: st.b ?? 0} : null;
}

export function evolveWudao(f, ctx) {
  const st = ensureTs(f);
  const rec = st['wudao:state'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  const names = ['血之道', '邪之道', '天之道'];
  const nextPath = rec.p === 1 ? ((rec.n ?? 0) + 2) % 3 : ((rec.n ?? 0) + 1) % 3;
  rec.n = nextPath;
  st['wudao:state'] = rec;
  ctx.log?.(`${f.name} 的武道衍化为「${names[nextPath]}」`);
  if (rec.b > 0) {
    rec.b -= 1;
    for (const k of STAT_KEYS) f.stages[k] = Math.min(6, (f.stages[k] ?? 0) + 1);
    ctx.log?.(`${f.name} 衍化武道触发全属性+1`);
  }
  rec.steps = ((rec.steps ?? 0) + 1) % 3;
  if (rec.steps === 0) {
    for (const slot of f.moves || []) {
      if ((slot.maxPp ?? 0) > 0) slot.pp = slot.maxPp;
    }
    ctx.log?.(`${f.name} 完成一次完整武道轨迹衍化，恢复全部 PP`);
  }
  return true;
}

// --- 混元天尊 辛 helpers ---
export function isXinAlive(f) {
  const rec = f?.traitState?.['xin:hp'];
  return Boolean(rec && rec.a === 1 && rec.n > 0);
}
export function isXinDead(f) {
  const rec = f?.traitState?.['xin:hp'];
  return Boolean(rec && rec.a === 1 && rec.n <= 0);
}

// --- 武心婵 龙鳞 helpers ---
export function getScales(f) {
  const st = f?.traitState?.['wuxin:scales'];
  const bits = st?.n ?? 0;
  return {
    red: Boolean(bits & 1),
    yellow: Boolean(bits & 2),
    blue: Boolean(bits & 4),
    white: Boolean(bits & 8) && (st?.l ?? 0) > 0,
    countTri: ((bits & 1) ? 1 : 0) + ((bits & 2) ? 1 : 0) + ((bits & 4) ? 1 : 0),
    any: Boolean(bits & 7) || (Boolean(bits & 8) && (st?.l ?? 0) > 0),
  };
}

export function grantTriScales(f, log) {
  const st = ensureTs(f);
  const rec = st['wuxin:scales'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
  rec.n = (rec.n ?? 0) | 7;
  st['wuxin:scales'] = rec;
  log?.(`${f.name} 获得红色、黄色、蓝色龙鳞`);
}

function reverseSelfStatDown(c) {
  let flipped = false;
  for (const k of STAT_KEYS) {
    if ((c.self.stages[k] ?? 0) < 0) {
      c.self.stages[k] = -c.self.stages[k];
      flipped = true;
    }
  }
  if (flipped) c.log(`${c.self.name} 反转了自身能力下降状态`);
  return flipped;
}

export function buildMetaBatch2A(h) {
  const after = apply => ({hooks: ['afterAttack'], apply});
  const out = apply => ({hooks: ['outgoing'], apply});
  const prio = apply => ({hooks: ['priority'], apply});

  return {
    // --- 灭战神决·盖亚 (4766) ---
    733: after((c, a) => {
      if (!reverseSelfStatDown(c)) return;
      const sid = eng(a[0]);
      if (sid) putStatus(c, 'foe', sid, null);
    }),
    1693: after((c, a) => {
      h.grantTurn(c.self, 1693, a[0], {
        spec: {op: 'customSkillAura', kind: 'gaiaPinkOrTrue', frac: a[1], trueDmg: a[2]},
      });
      c.log(`${c.self.name} ${a[0]} 回合内使用技能附加对手最大体力 1/${a[1]} 百分比伤害`);
    }),
    2291: after((c, a) => {
      const wd = getWudao(c.self);
      if (wd?.reversed) {
        h.grantTurn(c.self, 2291, a[1], {spec: {op: 'incoming', kind: 'attack', pct: a[2]}});
        c.log(`${c.self.name} 武道逆转，${a[1]} 回合内 ${c.target.name} 攻击伤害减少 ${a[2]}%`);
      } else {
        h.grantTurn(c.target, 2291, a[0], {bind: 'foe', spec: {op: 'healBlock'}});
        c.log(`${c.self.name} 武道正转，${a[0]} 回合内 ${c.target.name} 无法通过技能恢复体力`);
      }
    }),
    2292: after((c, a) => {
      const st = ensureTs(c.self);
      const rec = st['wudao:state'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      if (rec.p !== 1) rec.steps = 0;
      rec.p = 1; // 逆转轨迹
      const cap = Math.floor((c.self.maxHp * a[0]) / 100);
      const feedback = Math.min(cap, rec.l ?? 0);
      rec.l = 0;
      st['wudao:state'] = rec;
      c.log(`${c.self.name} 将武道轨迹改为逆转`);
      if (feedback > 0 && c.target.hp > 0) {
        const dealt = h.hurt(c, c.target, {fixed: feedback}, 'fixed');
        c.log(`${c.self.name} 反馈武道正转期间抵挡的 ${dealt} 点固定伤害`);
      }
    }),
    2293: after((c, a) => {
      const st = ensureTs(c.self);
      const rec = st['wudao:state'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      if (rec.p !== 0) rec.steps = 0;
      rec.p = 0; // 复原为正转
      rec.b = (rec.b ?? 0) + a[0];
      st['wudao:state'] = rec;
      c.log(`${c.self.name} 复原武道轨迹为正转，下 ${a[0]} 次衍化武道时全属性+1`);
    }),
    2294: {hooks: ['onUse'], apply(c) { evolveWudao(c.self, c); }},
    2298: prio((c) => {
      if (!hasStatUp(c.self)) c.priorityAdd += 2;
    }),
    2299: {hooks: ['skillEffect'], apply(c) {
      const res = c.clearRound(c.target);
      if (!res.blocked && res.cleared > 0) {
        const atkSlots = (c.target.moves || []).filter(m => {
          const mv = c.state?.data?.moves?.find?.(x => x.ID === m.id);
          return !mv || [1, 2].includes(Number(mv.Category));
        });
        const targetSlots = atkSlots.length ? atkSlots : c.target.moves;
        const ppBefore = targetSlots.filter(m => (m.pp ?? 0) > 0).length;
        clearMoveSlotsPp(c.target, targetSlots, c);
        const zeroed = Math.max(0, ppBefore - targetSlots.filter(m => (m.pp ?? 0) > 0).length);
        c.log(`${c.self.name} 消除回合类效果成功，令 ${c.target.name} ${zeroed} 个攻击技能 PP 归零`);
      }
    }},
    2300: after((c, a) => {
      // 攻击伤害被限制（被免疫/抵挡/护盾吸收导致实际扣血为0或低于预期）
      if (c.hit && c.damageCapped && c.target.hp > 0 && rollStatusChance(c, a[0])) {
        const sid = eng(a[1]);
        if (sid) putStatus(c, 'foe', sid, null);
      }
    }),

    // --- 混元天尊 (3788) ---
    1165: after((c, a) => {
      h.grantTurn(c.self, 1165, a[0], {
        spec: {op: 'onFoeAttackBlockStatus', blockTurns: a[1]},
      });
      c.log(`${c.self.name} ${a[0]} 回合内受攻击后令对手下 ${a[1]} 回合属性技能无效`);
    }),
    1215: after((c, a) => {
      const cleared = c.clearShieldBarrier(c.target);
      if ((cleared.shield + cleared.barrier) > 0) {
        const mult = c.self.hp < c.target.hp ? 2 : 1;
        h.buffAll(c, -a[0] * mult, c.target);
      }
    }),
    1256: after((c, a) => {
      if (c.dealt < a[0]) {
        const sid = eng(a[1]);
        if (sid && putStatus(c, 'foe', sid, null)) return true;
      }
      h.grantTurn(c.self, 1256, null, {
        hits: a[2],
        spec: {op: 'outgoingMul', a: 1 + a[3] / 100, attacksOnly: true, extra: true},
      });
      c.log(`${c.self.name} 下 ${a[2]} 次攻击技能伤害额外提升 ${a[3]}%`);
    }),
    1269: after((c, a) => {
      h.grantTurn(c.self, 1269, a[0], {
        spec: {op: 'onFoeAttackDrain', frac: a[1]},
      });
      c.log(`${c.self.name} ${a[0]} 回合内对手使用攻击技能时吸取其最大体力 1/${a[1]}`);
    }),
    1328: out((c, a) => {
      const st = ensureTs(c.self);
      const rec = st['counter:1328'] ?? {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0};
      const chance = Math.min(a[3], a[0] + rec.n * a[2]);
      rec.n += 1;
      st['counter:1328'] = rec;
      if (roll(c, chance)) {
        c.outgoingMul *= a[1];
        c.log(`${c.self.name} 触发 ${chance}% 概率，本次伤害提升至 ${a[1]} 倍`);
      }
    }),
    1432: after((c) => {
      const chance = isXinDead(c.self) ? 100 : 50;
      if (roll(c, chance)) {
        const turns = c.movedFirst ? 2 : 3;
        c.self.effects.push({id: 821, kind: 'round', turns, hits: null, shield: null, bind: 'self'});
        c.log(`${c.self.name} 2 回合内回合类效果无法被消除`);
      }
    }),
    1434: after((c) => {
      if (isXinDead(c.self)) {
        h.grantTurn(c.self, 1434, null, {hits: 1, spec: {op: 'incoming', kind: 'attack', pct: 50}});
        c.log(`${c.self.name} 辛已死亡，下 1 次受到的攻击伤害减少 50%`);
      }
    }),
    1435: after((c) => {
      if (isXinAlive(c.self) && reverseSelfStatDown(c)) {
        h.grantTurn(c.target, 1435, 2, {spec: {op: 'blockStatus', chance: 100}});
        c.log(`${c.self.name} 反转成功，${c.target.name} 2 回合内属性技能无效`);
      }
    }),
    1437: {
      hooks: ['outgoing', 'afterAttack'],
      apply(c) {
        if (c.hook === 'outgoing') {
          if (isXinDead(c.self)) applyOutgoingAmp(c, 50, true);
        } else if (c.hook === 'afterAttack') {
          if (isXinAlive(c.self) && c.dealt > 0 && c.self.hp > 0) {
            const g = h.skillHeal(c, c.self, Math.floor(c.dealt * 0.5));
            if (g > 0) c.log(`${c.self.name} 辛存活，将 50% 攻击伤害转化为 ${g} 点体力`);
          }
        }
      },
    },

    // --- 武心婵 (4500) ---
    1984: after((c, a) => {
      h.grantTurn(c.self, 1984, a[0], {spec: {op: 'incoming', kind: 'attack', pct: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内受到的攻击伤害额外减少 ${a[1]}%`);
    }),
    1985: out((c, a) => {
      const sc = getScales(c.self);
      const pct = (sc.red || sc.white) ? a[0] * 2 : a[0];
      applyOutgoingAmp(c, pct, false);
    }),
    1986: after((c, a) => {
      const sc = getScales(c.self);
      const dmg = (sc.red || sc.white) ? a[0] * 2 : a[0];
      const dealt = h.hurt(c, c.target, {fixed: dmg}, 'fixed');
      c.log(`${c.target.name} 受到 ${dealt} 点固定伤害`);
    }),
    1987: after((c, a) => {
      const sc = getScales(c.self);
      const pct = (sc.red || sc.white) ? a[0] * 2 : a[0];
      const dealt = h.applyPink(c, c.target, Math.floor((c.self.maxHp * pct) / 100));
      c.log(`${c.target.name} 受到 ${dealt} 点百分比伤害`);
    }),
    1988: after((c, a) => {
      const sc = getScales(c.self);
      const pool = (sc.yellow || sc.white) ? [...CTRL_RANDOM_IDS] : [...ALL_RANDOM_IDS];
      for (let i = 0; i < a[0] && pool.length; i++) {
        const j = Math.floor(c.random() * pool.length);
        const sid = pool.splice(j, 1)[0];
        putStatus(c, 'foe', sid, null);
      }
    }),
    1990: after((c, a) => {
      const sc = getScales(c.self);
      const delta = (sc.blue || sc.white) ? -a[0] * 2 : -a[0];
      h.buffAll(c, delta, c.target);
    }),
    1991: after((c, a) => {
      const sc = getScales(c.self);
      const delta = sc.any ? a[0] * 2 : a[0];
      h.buffAll(c, delta, c.self);
    }),
    1992: after((c) => {
      const sc = getScales(c.self);
      if (!sc.any) grantTriScales(c.self, c.log);
    }),
    1993: after((c, a) => {
      h.grantTurn(c.self, 1993, a[0], {spec: {op: 'customSkillAura', kind: 'trueDmg', amount: a[1]}});
      c.log(`${c.self.name} ${a[0]} 回合内使用技能附加 ${a[1]} 点真实伤害`);
    }),
    1994: after((c, a) => {
      const sc = getScales(c.self);
      if (sc.countTri > 0) {
        h.delayedAura(c, 1994, a[0], {op: 'priority', a: sc.countTri * a[1]}, c.self);
      }
      if (sc.white) {
        h.delayedAura(c, 1994, a[2], {op: 'switchBlock', actsOn: 'foe'}, c.self);
        h.delayedAura(c, 1994, a[2], {op: 'priorityBlock', actsOn: 'foe'}, c.self);
        c.log(`${c.self.name} 持有白色龙鳞，${c.target.name} 下 ${a[2]} 回合无法主动切换且先制失效`);
      }
    }),
    1995: after((c) => {
      const sc = getScales(c.self);
      const st = ensureTs(c.self);
      const triCount = sc.countTri;
      const hadWhite = sc.white;
      if (st['wuxin:scales']) { st['wuxin:scales'].n = 0; st['wuxin:scales'].l = 0; }
      if (triCount > 0) {
        c.self.effects.push({id: 821, kind: 'round', turns: triCount, hits: null, shield: null, bind: 'self'});
        h.grantTurn(c.self, 1995, triCount, {spec: {op: 'lockStatUp'}});
        if (c.target?.hp > 0) {
          h.grantTurn(c.target, 1995, triCount, {spec: {op: 'lockStatDown'}});
        }
        c.log(`${c.self.name} 解放 ${triCount} 种三色龙鳞，获得 ${triCount} 回合回合类与能力提升保护并锁定对手能力下降`);
      }
      if (hadWhite) {
        h.grantTurn(c.self, 1995, null, {hits: 1, spec: {op: 'outgoingMul', a: 2, attacksOnly: true}});
        if (c.target.hp > 0) {
          h.hurt(c, c.target, {fixed: 300}, 'fixed');
          h.applyPink(c, c.target, Math.floor(c.self.maxHp * 0.3));
          const pool = [...CTRL_RANDOM_IDS];
          for (let i = 0; i < 2 && pool.length; i++) {
            const j = Math.floor(c.random() * pool.length);
            putStatus(c, 'foe', pool.splice(j, 1)[0], null);
          }
          h.buffAll(c, -2, c.target);
        }
        c.log(`${c.self.name} 解放白色龙鳞，爆发 300 固伤 + 30% 粉伤 + 双控 + 全属性-2 + 下次攻击伤害翻倍`);
      }
    }),
  };
}
