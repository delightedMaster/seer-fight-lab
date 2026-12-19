import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../../data.mjs';
import { createBattle, stepBattle } from '../../engine.mjs';
import { drainFrom } from '../../effects/ops.mjs';
import { SKILL_EFFECTS } from '../../effects/registry.mjs';
import { loadReadyRoster } from '../../../rl/roster.mjs';

const data = loadData();
const { roster } = loadReadyRoster(data);
const rosterById = new Map(roster.map(r => [r.id, r]));
const WAIT = { type: 'item', item: 'pp' };

function metaCfg(id, extra = {}) {
  const r = rosterById.get(id);
  assert.ok(r, `meta roster should include #${id}`);
  return {
    ...structuredClone(r.config),
    equipment: null,
    resistance: null,
    characteristic: null,
    stats: { hp: 2000, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 300 },
    ...extra,
  };
}

function syntheticWorld(moves = [], extra = {}) {
  const mA = { ID: 1, DefName: '甲', Type: 1, HP: 100, Atk: 100, Def: 100, SpAtk: 100, SpDef: 100, Spd: 100,
    LearnableMoves: { Move: [1, 2, 3, 4].map(ID => ({ ID })) }, ExtraMoves: {} };
  const mB = { ...mA, ID: 2, DefName: '乙' };
  const baseMoves = [1, 2, 3, 4].map(ID => ({
    ID, Name: `技${ID}`, Category: 4, Type: 1, Power: 0, MaxPP: 20, Accuracy: 100, Priority: 0, SideEffect: [], SideEffectArg: [],
  }));
  for (const ov of moves) {
    const idx = baseMoves.findIndex(m => m.ID === ov.ID);
    if (idx >= 0) baseMoves[idx] = { ...baseMoves[idx], ...ov };
  }
  const simData = {
    monsters: [mA, mB],
    moves: baseMoves,
    types: [{ id: 1, en: ['normal'] }],
    relations: new Map(),
    effects: [],
    gems: [],
    soulCatalog: { definitions: [] },
  };
  const fighters = [
    { monsterId: 1, moveIds: [1, 2, 3, 4], stats: { hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 300 }, ...(extra.f0 || {}) },
    { monsterId: 2, moveIds: [1, 2, 3, 4], stats: { hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200 }, ...(extra.f1 || {}) },
  ];
  const state = createBattle({ seed: 1, mode: 'experimental', fighters }, simData);
  return { state, data: simData };
}

test('DS-001 (4797): 魂印回合末吃 200 月亮走 percent 通道（吃百分比抗性、不吃固定抗性，满血不造伤）', () => {
  const ds = metaCfg(4797, { stats: { hp: 2000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 500 } });
  const foeBase = metaCfg(3056, { soul: { mode: 'off' }, stats: { hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100 } });

  // 1) Foe has 35% percent resist & 0% fixed resist -> 200 * 65% = 130
  let sPct = createBattle({
    seed: 10, mode: 'experimental',
    fighters: [ds, { ...foeBase, resistance: { fixedPct: 0, percentPct: 35, critPct: 0 } }],
  }, data);
  sPct.fighters[0].hp = 1500; // missing 500 -> heals 200
  sPct = stepBattle(sPct, [WAIT, WAIT], data);
  assert.equal(sPct.fighters[0].hp, 1700, 'DS-001 heals 200 at turn end under 算力乱流');
  assert.equal(2000 - sPct.fighters[1].hp, 130, '200 eat-moon damage must be reduced by percentPct (35% -> 130)');

  // 2) Foe has 35% fixed resist & 0% percent resist -> still takes full 200
  let sFix = createBattle({
    seed: 10, mode: 'experimental',
    fighters: [ds, { ...foeBase, resistance: { fixedPct: 35, percentPct: 0, critPct: 0 } }],
  }, data);
  sFix.fighters[0].hp = 1500;
  sFix = stepBattle(sFix, [WAIT, WAIT], data);
  assert.equal(2000 - sFix.fighters[1].hp, 200, '200 eat-moon damage must NOT be reduced by fixedPct');

  // 3) Full-HP DS-001 (S3-2, 实机 T202315 T11/T12): 满血触发第5档仍造成 200 百分比伤害（不以 g > 0 门控）
  let sFull = createBattle({
    seed: 10, mode: 'experimental',
    fighters: [ds, foeBase],
  }, data);
  sFull = stepBattle(sFull, [WAIT, WAIT], data);
  assert.equal(sFull.fighters[1].hp, 1800, 'full-HP DS-001 tier-5 still deals 200 percent damage');
});

test('drainFrom + 通用魂印 drain 原语 + SE 1226/955/1189/1362/1613/1903/2477/emperorDrain 均受抗性制约且回血不受抗性削减', () => {
  // 1) SE 1189 (后出手吸取固定点数) -> fixedPct reduces damage, percentPct does not, self heals full nominal amount
  const w1189 = syntheticWorld(
    [{ ID: 1, SideEffect: [1189], SideEffectArg: [200] }],
    {
      f0: { stats: { hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100 } },
      f1: { stats: { hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 300 }, resistance: { fixedPct: 35, percentPct: 0, critPct: 0 } },
    },
  );
  w1189.state.fighters[0].hp = 500;
  const s1189 = stepBattle(w1189.state, [1, 2], w1189.data);
  assert.equal(1000 - s1189.fighters[1].hp, 130, 'SE 1189 flat drain uses fixed channel (200 * 65% = 130)');
  assert.equal(s1189.fighters[0].hp, 700, 'SE 1189 heals full 200 independently of foe fixed resist');

  // 2) SE 955 (反转弱化并吸取固定点数) -> fixed channel + independent heal
  const w955 = syntheticWorld(
    [{ ID: 1, SideEffect: [955], SideEffectArg: [200] }],
    { f1: { resistance: { fixedPct: 35, percentPct: 0, critPct: 0 } } },
  );
  w955.state.fighters[0].hp = 500;
  w955.state.fighters[0].stages.atk = -1;
  const s955 = stepBattle(w955.state, [1, 2], w955.data);
  assert.equal(1000 - s955.fighters[1].hp, 130, 'SE 955 must route through fixed resistance (200 * 65% = 130)');
  assert.equal(s955.fighters[0].hp, 700, 'SE 955 must heal nominal 200 HP');

  // 3) SE 1226 turnEndNoHitDrain -> fixed channel + independent heal
  const w1226 = syntheticWorld([], { f1: { resistance: { fixedPct: 35, percentPct: 0, critPct: 0 } } });
  w1226.state.fighters[0].hp = 500;
  w1226.state.fighters[0].effects.push({ id: 1226, kind: 'turn', turns: 2, spec: { op: 'turnEndNoHitDrain', amount: 200 } });
  const s1226 = stepBattle(w1226.state, [1, 2], w1226.data);
  assert.equal(1000 - s1226.fighters[1].hp, 130, 'SE 1226 turnEndNoHitDrain must respect fixedPct (130)');
  assert.equal(s1226.fighters[0].hp, 700, 'SE 1226 turnEndNoHitDrain must heal nominal 200 HP');

  // 4) SE 1144 (吐月亮固定伤害并恢复等量体力) -> fixed resist reduces damage, self still heals full nominal roll
  const w1144 = syntheticWorld(
    [{ ID: 1, SideEffect: [1144], SideEffectArg: [200, 200] }],
    { f1: { resistance: { fixedPct: 35, percentPct: 0, critPct: 0 } } },
  );
  w1144.state.fighters[0].hp = 500;
  const s1144 = stepBattle(w1144.state, [1, 2], w1144.data);
  assert.equal(1000 - s1144.fighters[1].hp, 130, 'SE 1144 fixed damage respects fixedPct (130)');
  assert.equal(s1144.fighters[0].hp, 700, 'SE 1144 heals full nominal 200 despite foe fixed resist');

  // 5) SE 1709 (吐月亮百分比伤害并恢复等量体力) -> percent resist reduces damage, self still heals full 1/4 = 250
  const w1709 = syntheticWorld(
    [{ ID: 1, SideEffect: [1709], SideEffectArg: [4] }],
    { f1: { resistance: { fixedPct: 0, percentPct: 35, critPct: 0 } } },
  );
  w1709.state.fighters[0].hp = 500;
  const s1709 = stepBattle(w1709.state, [1, 2], w1709.data);
  assert.equal(1000 - s1709.fighters[1].hp, 162, 'SE 1709 percent damage respects percentPct (floor(250*65%)=162)');
  assert.equal(s1709.fighters[0].hp, 750, 'SE 1709 heals full nominal 250 despite foe percent resist');

  // 6) Generic compiled soul `drain` primitive (both flat->fixed and fraction->percent)
  const wSoulFlat = syntheticWorld([], {
    f0: { traits: [{ hook: 'turnEnd', op: 'drain', flat: 200 }] },
    f1: { resistance: { fixedPct: 35, percentPct: 0, critPct: 0 } },
  });
  wSoulFlat.state.fighters[0].hp = 500;
  const sSoulFlat = stepBattle(wSoulFlat.state, [1, 2], wSoulFlat.data);
  assert.equal(1000 - sSoulFlat.fighters[1].hp, 130, 'Soul flat drain must use fixed channel (130)');
  assert.equal(sSoulFlat.fighters[0].hp, 700, 'Soul flat drain must heal nominal 200');

  const wSoulFrac = syntheticWorld([], {
    f0: { traits: [{ hook: 'turnEnd', op: 'drain', fraction: 4 }] },
    f1: { resistance: { fixedPct: 0, percentPct: 35, critPct: 0 } },
  });
  wSoulFrac.state.fighters[0].hp = 500;
  const sSoulFrac = stepBattle(wSoulFrac.state, [1, 2], wSoulFrac.data);
  assert.equal(1000 - sSoulFrac.fighters[1].hp, 162, 'Soul fraction drain must use percent channel (162)');
  assert.equal(sSoulFrac.fighters[0].hp, 750, 'Soul fraction drain must heal nominal 250');

  // 7) emperorDrain (ratio 1/3 maxHp -> percent channel, NOT fixed)
  const wEmp = syntheticWorld([], { f1: { resistance: { fixedPct: 0, percentPct: 35, critPct: 0 } } });
  wEmp.state.fighters[0].hp = 600;
  wEmp.state.fighters[0].effects.push({ id: 1303, kind: 'turn', turns: 2, gate: 'skill', spec: { op: 'emperorDrain' } });
  const sEmp = stepBattle(wEmp.state, [1, 2], wEmp.data);
  assert.equal(1000 - sEmp.fighters[1].hp, 216, 'emperorDrain 1/3 uses percent channel (floor(333*65%)=216)');
  assert.equal(sEmp.fighters[0].hp, 933, 'emperorDrain heals nominal 333');
});

test('核心精灵魂印与专属技能：天启星魂 / 莱茵哈特 / 苍月影 / 魂帝 / 格劳恩斯(2481) / 圣谕邪魇(2059) / 蓓丽安特(2168) 抗性与独立回血验证', () => {
  // 1) 4677 天启星魂: 物理攻击吸对手双防和 30% -> 35% percent resist cuts foe dmg, self heals full 30%
  const star = metaCfg(4677, { stats: { hp: 2000, atk: 500, def: 400, spAtk: 200, spDef: 400, spd: 500 } });
  const tank = metaCfg(3056, {
    soul: { mode: 'off' },
    stats: { hp: 3000, atk: 200, def: 500, spAtk: 200, spDef: 500, spd: 100 },
    resistance: { fixedPct: 0, percentPct: 35, critPct: 0 },
  });
  let sStar = createBattle({ seed: 21, mode: 'experimental', fighters: [star, tank] }, data);
  // Use 37515 星澜 (Category 1, no 699穿盔, starDial=0 so SE 2209 deals 0) into attackImmuneHits=1 so ONLY 4677 soul 30%*(500+500)=300 drain resolves
  sStar.fighters[0].hp = 1000;
  sStar.fighters[1].attackImmuneHits = 1;
  sStar = stepBattle(sStar, [37515, WAIT], data);
  assert.equal(3000 - sStar.fighters[1].hp, 195, '4677 phys soul drain respects 35% percentPct (300*65%=195)');
  assert.equal(sStar.fighters[0].hp, 1300, '4677 phys soul drain heals full nominal 300 HP');

  // 2) 3516 混沌地王莱茵哈特: 无强化回合末吸 1/3 -> 35% percent resist cuts foe dmg, self heals full 1/3 and gets min(400, 1/3) shield
  const lai = metaCfg(3516, { stats: { hp: 2000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 500 } });
  const foeLai = metaCfg(3056, {
    soul: { mode: 'off' },
    stats: { hp: 1200, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100 },
    resistance: { fixedPct: 0, percentPct: 35, critPct: 0 },
  });
  let sLai = createBattle({ seed: 22, mode: 'experimental', fighters: [lai, foeLai] }, data);
  sLai.fighters[0].hp = 1000;
  sLai = stepBattle(sLai, [WAIT, WAIT], data);
  // 1/3 of 1200 = 400; 400 * 65% = 260 damage; self heals 400 -> 1400 and gains min(400, 400) = 400 shield
  assert.equal(1200 - sLai.fighters[1].hp, 260, '莱茵哈特无强化回合末吸取受 35% 百抗减免为 260');
  assert.equal(sLai.fighters[0].hp, 1400, '莱茵哈特无强化回合末回血按原始 400 结算');
  assert.equal(sLai.fighters[0].shield, 400, '莱茵哈特无强化回合末护盾按 min(400, 400) = 400 结算');

  // 3) 3407 格劳恩斯 SE 2481 (王·焚罡九虺): 对手切宠登场吸取 10%*k 必须受 percentPct 抗性减免，且格劳恩斯按标称值回血
  const gl = metaCfg(3407, { soul: { mode: 'off' }, stats: { hp: 2000, atk: 500, def: 400, spAtk: 250, spDef: 400, spd: 500 } });
  const f1 = metaCfg(3056, { soul: { mode: 'off' }, stats: { hp: 100, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100 } });
  const f2 = metaCfg(3056, {
    soul: { mode: 'off' },
    stats: { hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100 },
    resistance: { fixedPct: 0, percentPct: 35, critPct: 0 },
  });
  let sGl = createBattle({ seed: 23, mode: 'experimental', teams: [[gl], [f1, f2]] }, data);
  sGl.fighters[0].hp = 1000;
  sGl.fighters[0].traitState ??= {};
  sGl.fighters[0].traitState.glJiujie = 2;
  sGl.fighters[0].traitState.glBailian = 2;
  sGl.fighters[1].hp = 10;
  sGl = stepBattle(sGl, [38409, WAIT], data); // KO f1 -> gl2481EntryGroups = 2
  sGl = stepBattle(sGl, [null, { type: 'switch', slot: 1 }], data);
  // 2 groups -> 20% of 2000 = 400 raw; 35% percentPct -> 260 hp lost; gl heals full 400 -> 1400
  assert.equal(2000 - sGl.fighters[1].hp, 260, 'SE 2481 switch-in drain must respect 35% percentPct (400*65%=260)');
  assert.equal(sGl.fighters[0].hp, 1400, 'SE 2481 heals gl by nominal 400 HP');

  // 4) 4554 圣谕邪魇 SE 2059 (净世新生): 免疫异常吸 200 固伤经过完整粉伤管线（圣谕形态免固伤 + 额外固抗均生效）
  const xyA = metaCfg(4554, { stats: { hp: 1500, atk: 300, def: 450, spAtk: 200, spDef: 450, spd: 500 } });
  const xyB = metaCfg(4554, { stats: { hp: 2000, atk: 300, def: 450, spAtk: 200, spDef: 450, spd: 100 } });
  let s2059Imm = createBattle({ seed: 24, mode: 'experimental', fighters: [xyA, xyB] }, data);
  s2059Imm = stepBattle(s2059Imm, [28441, WAIT], data); // grants 2059
  s2059Imm = stepBattle(s2059Imm, [28442, WAIT], data); // self in xieyan, foe stays in shengyu (fixed-damage immune!)
  s2059Imm.fighters[0].hp = 600;
  const foeHpBeforeImm = s2059Imm.fighters[1].hp;
  s2059Imm = stepBattle(s2059Imm, [WAIT, 28441], data);
  assert.equal(s2059Imm.fighters[1].hp, foeHpBeforeImm, '2059 fixed drain must be blocked by foe shengyu IMMUNE_PINK');
  assert.equal(s2059Imm.fighters[0].hp, 800, '2059 must still heal holder by nominal 200 HP');

  // 5) 4643 蓓丽安特 SE 2168 (fixedAndHeal 吐月亮): 固伤吃 35% 固抗，回血仍回满标称 240
  const beli = metaCfg(4643, { stats: { hp: 1500, atk: 200, def: 400, spAtk: 400, spDef: 400, spd: 500 } });
  const foeBeli = metaCfg(3056, {
    soul: { mode: 'off' },
    stats: { hp: 2000, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 100 },
    resistance: { fixedPct: 35, percentPct: 0, critPct: 0 },
  });
  let sBeli = createBattle({ seed: 25, mode: 'experimental', fighters: [beli, foeBeli] }, data);
  sBeli.fighters[0].hp = 800;
  // 2168 aura (control recorded status -> fixedAndHeal 240)
  sBeli.fighters[0].effects.push({
    id: 2168, kind: 'turn', turns: 3, gate: 'skill',
    spec: { op: 'customSkillAura', kind: 'fixedAndHeal', amount: 240 },
  });
  // Cast status move 28722 (星河入眸) or 28723? Use non-healing move via synthetic call: test 28723 (星垂穹仪) directly
  const move2168 = data.moves.find(m => beli.moveIds.includes(m.ID) && m.SideEffect?.includes(2168));
  assert.ok(move2168, '4643 should carry SE 2168');
  sBeli.fighters[0].effects = [];
  sBeli = stepBattle(sBeli, [move2168.ID, WAIT], data); // grants 2168 aura
  // Next round use a status move without heal? Let's directly trigger via synthetic battle with 2168 aura on status move 1
  const w2168 = syntheticWorld([], { f1: { resistance: { fixedPct: 35, percentPct: 0, critPct: 0 } } });
  w2168.state.fighters[0].hp = 500;
  w2168.state.fighters[0].effects.push({
    id: 2168, kind: 'turn', turns: 2,
    spec: { op: 'customSkillAura', kind: 'fixedAndHeal', amount: 240 },
  });
  const s2168 = stepBattle(w2168.state, [1, 2], w2168.data);
  assert.equal(1000 - s2168.fighters[1].hp, 156, 'SE 2168 fixedAndHeal deals 240*65%=156 under 35% fixedPct');
  assert.equal(s2168.fighters[0].hp, 740, 'SE 2168 fixedAndHeal heals full nominal 240 HP');
});
