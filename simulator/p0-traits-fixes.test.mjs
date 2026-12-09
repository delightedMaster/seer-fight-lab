import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from './data.mjs';
import {createBattle, stepBattle, cloneBattleState, effectiveness} from './engine.mjs';
import {soulOptions} from './souls/catalog.mjs';
import {applyStatus} from './statuses.mjs';
import {longyanIgnoresShield} from './traits/meta-ops-b7a.mjs';
import {hasComputeLimit} from './effects/meta-batch2b.mjs';
import {dihuangRole} from './effects/meta-batch3b.mjs';
import {
  hasDs001ResonanceMatch,
  isDs001ComputeLimited,
  effectiveCharacteristicChance,
} from './equipment/characteristics.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const wait = {type: 'item', item: 'pp'};

function cfg(monsterId, soulId, moveIds, extra = {}) {
  return {
    monsterId,
    moveIds,
    soul: soulId ? {mode: 'model', id: soulId} : {mode: 'off'},
    ...extra,
  };
}

const dummyMoves = [19366, 24779, 24780, 19368, 19369];
function dummy(extra = {}) {
  return cfg(3056, null, dummyMoves, extra);
}

// 1. 3740 怒涛·沧岚 (lastAttackTakenRound / lastAttackTaken?.r)
test('P0-1: 3740 怒涛·沧岚 (1932 & 1014) 战阶末受攻判盾免 vs 未受攻回血造伤', () => {
  for (const soulId of ['effectIcon:1932', 'effectIcon:1014']) {
    const canglan = cfg(3740, soulId, [37806, 28972, 37807, 26427, 37808], {
      stats: {hp: 1000, atk: 200, def: 250, spAtk: 400, spDef: 250, spd: 300},
    });
    const opp = dummy({stats: {hp: 1500, atk: 300, def: 250, spAtk: 300, spDef: 250, spd: 200}});
    const b0 = createBattle({seed: 101, challenger: 0, fighters: [canglan, opp]}, data);

    // 1a) 本回合受攻（lastAttackTakenRound === state.round）-> 战阶末获下 1 次攻击免疫，不回血
    const cHit = cloneBattleState(b0);
    cHit.fighters[0].hp = 600;
    cHit.fighters[0].lastAttackTakenRound = 1;
    const bHit = stepBattle(cHit, [wait, wait], data);
    assert.ok(bHit.fighters[0].attackImmuneHits >= 1, `${soulId}: 本回合受攻(lastAttackTakenRound)应获得下1次攻击免疫`);
    assert.equal(bHit.fighters[0].hp, 600, `${soulId}: 本回合受攻分支不应触发未受击回血`);

    // 1b) 兼容旧对象结构 lastAttackTaken = {r: state.round}
    const cLegacy = cloneBattleState(b0);
    cLegacy.fighters[0].hp = 600;
    cLegacy.fighters[0].lastAttackTaken = {r: 1};
    const bLegacy = stepBattle(cLegacy, [wait, wait], data);
    assert.ok(bLegacy.fighters[0].attackImmuneHits >= 1, `${soulId}: 兼容 lastAttackTaken.r 也应获得攻击免疫`);

    // 1c) 本回合未受攻（即使上回合受过攻 lastAttackTakenRound=0）-> 战阶末回血并造伤，不获攻击免疫
    const cMiss = cloneBattleState(b0);
    cMiss.fighters[0].hp = 600;
    cMiss.fighters[0].lastAttackTakenRound = 0;
    cMiss.fighters[0].lastAttackTaken = 150;
    const foeHpBefore = cMiss.fighters[1].hp;
    const bMiss = stepBattle(cMiss, [wait, wait], data);
    assert.equal(bMiss.fighters[0].attackImmuneHits, 0, `${soulId}: 本回合未受攻不应获攻击免疫`);
    assert.ok(bMiss.fighters[0].hp > 600, `${soulId}: 本回合未受攻应回复体力`);
    assert.ok(bMiss.fighters[1].hp < foeHpBefore, `${soulId}: 本回合未受攻应对敌造成等量回复伤害`);
  }
});

// 2. 4712 龙琰 (冥龙之契对象应为 4373 龙焉)
test('P0-2: 4712 龙琰 冥龙之契只加成 4373 龙焉全面板+70与攻击无视护盾，不加 4712 自身', () => {
  const longyan = cfg(4712, 'effectIcon:1914', [28933, 28934, 28935, 28936, 28937], {
    stats: {hp: 900, atk: 200, def: 260, spAtk: 420, spDef: 260, spd: 380},
  });
  const partner4373 = cfg(4373, null, [10611, 21119, 11904, 11088], {
    stats: {hp: 800, atk: 250, def: 200, spAtk: 250, spDef: 200, spd: 200},
  });
  const foe = dummy({stats: {hp: 2000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 150}});

  const b0 = createBattle({seed: 102, challenger: 0, teams: [[longyan, partner4373], [foe]]}, data);
  const f4712 = b0.teams[0][0];
  const f4373 = b0.teams[0][1];

  // 4712 自身不受冥龙之契加成
  assert.equal(f4712.maxHp, 900);
  assert.equal(f4712.stats.atk, 200);
  assert.equal(f4712.stats.spd, 380);
  assert.equal(longyanIgnoresShield(f4712), false);

  // 4373 龙焉全面板 +70 且攻击无视护盾
  assert.equal(f4373.maxHp, 870);
  assert.equal(f4373.hp, 870);
  assert.equal(f4373.stats.atk, 320);
  assert.equal(f4373.stats.def, 270);
  assert.equal(f4373.stats.spAtk, 320);
  assert.equal(f4373.stats.spDef, 270);
  assert.equal(f4373.stats.spd, 270);
  assert.equal(longyanIgnoresShield(f4373), true);

  // 切 4373 上场攻击带护盾对手，护盾被无视（对手直接掉血且护盾未消耗）
  const bSw = stepBattle(b0, [{type: 'switch', slot: 1}, wait], data);
  bSw.fighters[1].shield = 500;
  const foeHpBefore = bSw.fighters[1].hp;
  const bAtk = stepBattle(bSw, [10611, wait], data);
  assert.equal(bAtk.fighters[1].shield, 500, '4373 龙焉在冥龙之契下攻击应无视对手护盾');
  assert.ok(bAtk.fighters[1].hp < foeHpBefore, '4373 龙焉应穿透护盾直接造成伤害');
});

// 3. 4797 极渊DS-001 (算力限制禁用瞬杀/回神/顽强；算力共振解除限制并+10%临时体力上限直到下场)
test('P0-3: 4797 极渊DS-001 算力限制与算力共振方向修正及+10%临时体力上限', () => {
  const dsBase = {hp: 1000, atk: 400, def: 260, spAtk: 200, spDef: 260, spd: 380};
  const ds = cfg(4797, 'effectIcon:1987', [38018, 29107, 29108, 38019, 38020], {
    stats: dsBase,
    characteristic: 'shunsha',
  });
  const mate = dummy({stats: {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200}});
  const foeNoShun = dummy({stats: {hp: 2500, atk: 200, def: 250, spAtk: 200, spDef: 250, spd: 150}, characteristic: 'jianying'});
  const foeWithShunBench = dummy({stats: {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 150}, characteristic: 'shunsha'});

  // 3a) 对手全队无瞬杀 -> 不触发算力共振 -> 算力限制持续生效：瞬杀概率=0，maxHp 不加，38020(2322) 红伤为 0
  const bNoRes0 = createBattle({seed: 103, mode: 'experimental', teams: [[ds, mate], [foeNoShun]]}, data);
  assert.equal(hasComputeLimit(bNoRes0.fighters[0]), true);
  assert.equal(hasDs001ResonanceMatch(bNoRes0.fighters[0], bNoRes0, 0), false);
  assert.equal(isDs001ComputeLimited(bNoRes0.fighters[0], bNoRes0, 0), true);
  const bNoRes1 = stepBattle(bNoRes0, [38020, wait], data);
  assert.equal(hasComputeLimit(bNoRes1.fighters[0]), true, '无同特性时不解除算力限制');
  assert.equal(bNoRes1.fighters[0].maxHp, 1000, '未触发算力共振不增加临时体力上限');
  assert.equal(effectiveCharacteristicChance(bNoRes1.fighters[0], bNoRes1, 0), 0, '算力限制下瞬杀概率应为 0');
  assert.ok(bNoRes1.events.some(e => e.text.includes('处于算力限制')), '未共振时 2322 应受算力限制零攻伤');

  // 3b) 对手场下有瞬杀 -> 回合初触发算力共振：解除算力限制 + 临时+10%体力上限(1000->1100) + 瞬杀在乱流下100% + 2322正常造伤
  const bRes0 = createBattle({seed: 103, mode: 'experimental', teams: [[ds, mate], [foeNoShun, foeWithShunBench]]}, data);
  assert.equal(hasDs001ResonanceMatch(bRes0.fighters[0], bRes0, 0), true);
  bRes0.fighters[0].hp = 500;
  const bRes1 = stepBattle(bRes0, [wait, wait], data);
  assert.equal(hasComputeLimit(bRes1.fighters[0]), false, '算力共振应解除算力限制');
  assert.equal(bRes1.fighters[0].maxHp, 1100, '算力共振应增加 10% 临时体力上限 (1000->1100)');
  assert.ok(bRes1.fighters[0].hp <= 700, '临时体力上限提升本身不应直接回血（仅可能含回合末20%回200）');
  assert.equal(effectiveCharacteristicChance(bRes1.fighters[0], bRes1, 0), 100, '解除限制+算力乱流后瞬杀应为 100%');

  // 2322 (38020) 在解除算力限制后不再零红伤，且瞬杀 100% 直接击杀对手
  const bRes2 = stepBattle(bRes1, [38020, wait], data);
  assert.equal(bRes2.events.some(e => e.round === 2 && e.text.includes('处于算力限制')), false, '解除限制后 2322 不应再触发算力限制零伤');
  assert.equal(bRes2.fighters[1].hp, 0, '解除限制+算力乱流下瞬杀应 100% 触发击杀对手');

  // 下场再重新登场：先清除上次在场的 10% 临时上限（若对方仍有同特性则再次触发共振仍是 1100 而非叠到 1210；若不再匹配则回落为 1000 且重新进入算力限制）
  const bOut = stepBattle(bRes1, [{type: 'switch', slot: 1}, wait], data);
  const bBackSameFoe = stepBattle(cloneBattleState(bOut), [{type: 'switch', slot: 0}, wait], data);
  assert.equal(bBackSameFoe.fighters[0].maxHp, 1100, '重新登场应先回退旧临时上限再重算，不会叠加至 1210');
  const bOutNoMatch = cloneBattleState(bOut);
  bOutNoMatch.teams[1][1].characteristic = 'jianying';
  const bBackNoMatch = stepBattle(bOutNoMatch, [{type: 'switch', slot: 0}, wait], data);
  assert.equal(bBackNoMatch.fighters[0].maxHp, 1000, '重新登场无共振匹配时应回退为 1000 原始体力上限');
  assert.equal(hasComputeLimit(bBackNoMatch.fighters[0]), true, '重新登场无共振匹配时应重新进入算力限制');
});

// 4. 13311 圣光灵神SP (2606 传参错位修复)
test('P0-4: 13311 圣光灵神SP 效果 2606 正确传入 (subject, c.state) 识别神魂之器免控并附加疲惫', () => {
  const sp = cfg(13311, 'effectIcon:2162', [38624, 29502, 29503, 38625, 38626], {
    stats: {hp: 1500, atk: 200, def: 200, spAtk: 100, spDef: 200, spd: 350},
  });
  const foe = dummy({stats: {hp: 3000, atk: 150, def: 300, spAtk: 150, spDef: 300, spd: 100}});

  // 4a) 38626 的 2606 参数为 [0, 1, 7]（若自身【不处于】异常状态免疫效果，则令对手疲惫）
  // SP 处于神灵系且神魂之器含 'status'（仅靠神魂之器拥有异常免疫）：修复传参后应识别到免控 -> 不触发疲惫
  const b0 = createBattle({seed: 104, mode: 'experimental', fighters: [sp, foe]}, data);
  b0.fighters[0].type = 223;
  b0.fighters[0].baseType = 65;
  b0.sideState[0].shenhun = {items: ['status'], removed: ['fixed', 'percent', 'statDown']};
  const b1 = stepBattle(b0, [38626, wait], data);
  assert.equal(b1.fighters[1].statuses.some(s => s.id === 6), false, 'SP 靠神魂之器拥有 status 免控时，2606(不处于免控)不应触发疲惫');

  // 4b) 神魂之器已移除 'status' 且无任何其他免控 -> 2606 判定未处于异常免疫 -> 触发令对手疲惫(engine id 6)
  const bNoImm0 = createBattle({seed: 104, mode: 'experimental', fighters: [sp, foe]}, data);
  bNoImm0.fighters[0].type = 223;
  bNoImm0.fighters[0].baseType = 65;
  bNoImm0.sideState[0].shenhun = {items: [], removed: ['fixed', 'percent', 'statDown', 'status']};
  const bNoImm1 = stepBattle(bNoImm0, [38626, wait], data);
  assert.ok(bNoImm1.fighters[1].statuses.some(s => s.id === 6), 'SP 无异常免疫时，2606 应触发令对手疲惫(engine id 6)');
});

// 5. 4186 镇世·乔特鲁德 (2360 王·龙予狂宴 弹伤正常触发)
test('P0-5: 4186 镇世·乔特鲁德 2360 改用 grantAttackDamageImmune 使 reflectAttackExact 弹伤触发', () => {
  const qiao = cfg(4186, 'effectIcon:2028', [38148, 38147, 29188, 29187, 37295], {
    stats: {hp: 1500, atk: 200, def: 220, spAtk: 400, spDef: 220, spd: 380},
  });
  const foe = dummy({stats: {hp: 2500, atk: 420, def: 220, spAtk: 420, spDef: 220, spd: 200}});
  const b0 = createBattle({seed: 105, mode: 'experimental', fighters: [qiao, foe]}, data);

  // 对手有护盾，4186 先手放 29187 (2360 消除成功 -> grantAttackDamageImmune + reflectAttackExact)，随后同回合对手用 19369 攻击
  b0.fighters[1].shield = 200;
  const b1 = stepBattle(b0, [29187, wait], data);
  assert.equal(b1.fighters[0].attackDamageImmuneHits, 1, '2360 应授予 attackDamageImmuneHits 而非跳过伤害管线的 attackImmuneHits');
  assert.equal(b1.fighters[0].attackImmuneHits, 0);

  const qiaoHpBefore = b1.fighters[0].hp;
  const foeHpBefore = b1.fighters[1].hp;
  const b2 = stepBattle(b1, [wait, 19369], data);
  assert.equal(b2.fighters[0].hp, qiaoHpBefore, '4186 应免疫对手的攻击伤害');
  assert.ok(b2.fighters[1].hp < foeHpBefore, '2360 免疫攻击伤害后应反弹等量真实伤害给对手');
  assert.ok(b2.events.some(e => e.round === 2 && e.text.includes('反弹免疫的攻击伤害')), '应记录反弹真实伤害日志');
});

// 6. 4950 帝皇之戎 (2581 群辰·万煌戎行 系别 ID 78/74 与主副位+100面板切换)
test('P0-6: 4950 帝皇之戎 2581 修正系别为圣灵战斗(78)/战斗自然(74)并切换主位+100能力加成', () => {
  const dh = cfg(4950, 'effectIcon:2149', [38566, 29466, 29467, 38568, 38567], {
    stats: {hp: 1200, atk: 400, def: 260, spAtk: 200, spDef: 260, spd: 320},
  });
  const foe = dummy({stats: {hp: 2500, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 200}});

  const b0 = createBattle({seed: 106, mode: 'experimental', fighters: [dh, foe]}, data);
  assert.equal(dihuangRole(b0.fighters[0]), 0, '首发为主位帝皇之钺(0)');
  assert.equal(b0.fighters[0].stats.atk, 500, '帝皇之钺主位 atk +100');
  assert.equal(b0.fighters[0].stats.spd, 320);

  // 第一次 38568 (2581): 切到帝皇之御(1) -> bestAltType=[74](战斗自然), atk-100 / spd+100
  const b1 = stepBattle(b0, [38568, wait], data);
  assert.equal(dihuangRole(b1.fighters[0]), 1);
  const altFx1 = b1.fighters[0].effects.find(e => e.id === 2581 && e.spec?.op === 'bestAltType');
  assert.deepEqual(altFx1?.spec?.types, [74], '帝皇之御主位应挂战斗自然系(74)');
  assert.equal(b1.fighters[0].stats.atk, 400, '切为帝皇之御后移除钺的 +100 atk');
  assert.equal(b1.fighters[0].stats.spd, 420, '切为帝皇之御后获得御的 +100 spd');

  // 第二次 38568 (2581): 切回帝皇之钺(0) -> bestAltType=[78](圣灵战斗), spd-100 / atk+100
  const b2 = stepBattle(b1, [38568, wait], data);
  assert.equal(dihuangRole(b2.fighters[0]), 0);
  const altFx2 = b2.fighters[0].effects.find(e => e.id === 2581 && e.spec?.op === 'bestAltType');
  assert.deepEqual(altFx2?.spec?.types, [78], '帝皇之钺主位应挂圣灵战斗系(78)');
  assert.equal(b2.fighters[0].stats.atk, 500, '切回帝皇之钺后恢复 +100 atk');
  assert.equal(b2.fighters[0].stats.spd, 320, '切回帝皇之钺后移除御的 +100 spd');
});

// 7. 4000 薇尔诗 (2500 [20,12,9,10,223] & 2494 冰系伤害与日志)
test('P0-7: 4000 薇尔诗 2500 含超能(10)不含圣灵(16)，2494 结算冰系克制伤害与正确日志', () => {
  const wei = cfg(4000, 'effectIcon:2098', [38420, 29371, 38421, 38422, 38423], {
    stats: {hp: 1200, atk: 200, def: 260, spAtk: 520, spDef: 260, spd: 360},
  });

  // 7a) 2500 向未来的祈愿：对单战斗系(11)目标，超能(10)克制为 2x，圣灵(16)为 0.5x，其余自然(0.5)/光(1)/冰(1)/神灵(0.5)均 <=1x
  assert.equal(effectiveness(10, 11, data), 2);
  assert.equal(effectiveness(16, 11, data), 0.5);
  const fightingFoe = cfg(4766, null, [37909, 29045, 29046, 37910], {
    stats: {hp: 5000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100},
  });
  const bFight = createBattle({seed: 107, mode: 'experimental', fighters: [wei, fightingFoe]}, data);
  const bFightAfter = stepBattle(bFight, [38423, wait], data, undefined, {meanRoll: true});
  const dmgVsFighting = 5000 - bFightAfter.fighters[1].hp;

  // 对比对单机械系(6)目标：自然(0.5)/光(0.5)/冰(0.5)/超能(0.5)/神灵(0.5) 最高 0.5x，伤害应远低于对战斗系(2x)
  const steelFoe = cfg(4766, null, [37909, 29045, 29046, 37910], {
    stats: {hp: 5000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100},
  });
  const bSteel = createBattle({seed: 107, mode: 'experimental', fighters: [wei, steelFoe]}, data);
  bSteel.fighters[1].type = 6; // 机械系
  const bSteelAfter = stepBattle(bSteel, [38423, wait], data, undefined, {meanRoll: true});
  const dmgVsSteel = 5000 - bSteelAfter.fighters[1].hp;
  assert.ok(dmgVsFighting > dmgVsSteel * 3, `2500 对战斗系应取超能(10)2x克制 (${dmgVsFighting} vs 机械0.5x ${dmgVsSteel})`);

  // 7b) 2494 白皑之纷争：上回合受攻伤后按冰系(9)计算克制倍数并输出冰系伤害日志
  const grassFoe = dummy({stats: {hp: 5000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100}});
  const bGrass = createBattle({seed: 108, mode: 'experimental', fighters: [wei, grassFoe]}, data);
  bGrass.fighters[1].type = 1; // 草系：冰(9)克制 2x
  bGrass.fighters[0].lastAttackTaken = 100;
  const bGrassAfter = stepBattle(bGrass, [29371, wait], data);
  const dmgGrass = 5000 - bGrassAfter.fighters[1].hp;

  const waterFoe = dummy({stats: {hp: 5000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100}});
  const bWater = createBattle({seed: 108, mode: 'experimental', fighters: [wei, waterFoe]}, data);
  bWater.fighters[1].type = 2; // 水系：冰(9)微弱 0.5x
  bWater.fighters[0].lastAttackTaken = 100;
  const bWaterAfter = stepBattle(bWater, [29371, wait], data);
  const dmgWater = 5000 - bWaterAfter.fighters[1].hp;

  // spAtk=520 -> floor(520/260)=2 -> 170 * 4 = 680; 草 2x = 1360, 水 0.5x = 340
  assert.equal(dmgGrass, 1360, '2494 对草系应造成 680 * 2 = 1360 点冰系伤害');
  assert.equal(dmgWater, 340, '2494 对水系应造成 680 * 0.5 = 340 点冰系伤害');
  assert.ok(bGrassAfter.events.some(e => e.text.includes('冰系伤害')), '2494 日志应为冰系伤害');
  assert.equal(bGrassAfter.events.some(e => e.text.includes('电系固定伤害')), false, '2494 不应再输出错误的电系固定伤害');
});

// 8. 4766 灭战神决·盖亚 (2291 healBlock 拼写修正)
test('P0-8: 4766 灭战神决·盖亚 2291 武道正转挂载 healBlock 并实际阻止对手技能回血', () => {
  const gaia = cfg(4766, 'effectIcon:1967', [37909, 29045, 29046, 37910, 37911], {
    stats: {hp: 1200, atk: 250, def: 260, spAtk: 200, spDef: 260, spd: 400},
  });
  // 对手 3056 携带 24779 圣甲气魄（含技能回血且不自清回合效果）
  const foe = dummy({
    stats: {hp: 2500, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100},
  });
  const b0 = createBattle({seed: 109, mode: 'experimental', fighters: [gaia, foe]}, data);
  const b1 = stepBattle(b0, [37911, wait], data);
  assert.ok(b1.fighters[1].effects.some(e => e.id === 2291 && e.spec?.op === 'healBlock'), '2291 应挂载 op=healBlock');
  assert.equal(b1.fighters[1].effects.some(e => e.spec?.op === 'blockHeal'), false, '不应存在错误拼写 blockHeal');

  // 下回合对手残血使用 24779 (含技能回血)，被 healBlock 阻止回复
  b1.fighters[1].hp = 500;
  const b2 = stepBattle(b1, [wait, 24779], data);
  assert.equal(b2.fighters[1].hp, 500, 'healBlock 生效期间对手无法通过技能恢复体力');
});

// 9. 4677 星辰万象·天启星魂 (802 immuneControl & 覆宙星回 120 神秘·轮回系伤害)
test('P0-9: 4677 天启星魂 802 挂载 immuneControl 拦截控场，覆宙星回改为 120 神秘·轮回系(123)伤害', () => {
  const star = cfg(4677, 'effectIcon:1879', [37512, 37513, 37514, 37515, 28810], {
    stats: {hp: 1500, atk: 250, def: 260, spAtk: 400, spDef: 260, spd: 380},
  });
  const foe = dummy({stats: {hp: 2000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 150}});
  const b0 = createBattle({seed: 110, mode: 'experimental', fighters: [star, foe]}, data);

  // 9a) 37513 宙始星刻 (effect 802) -> op === 'immuneControl'
  const b1 = stepBattle(b0, [37513, wait], data);
  // Clear 魂印 星赐/星哲 so we specifically test 802's immuneControl
  b1.fighters[0].statuses = [];
  assert.ok(b1.fighters[0].effects.some(e => e.id === 802 && e.spec?.op === 'immuneControl'), '802 应挂载 op=immuneControl');
  assert.equal(b1.fighters[0].effects.some(e => e.spec?.op === 'immuneControlStatus'), false);
  const ctrlOk = applyStatus(b1.fighters[0], 7, 2, () => {}, b1.fighters[1], false, () => 0.5); // 害怕(控制类)
  assert.equal(ctrlOk, false, '802 immuneControl 应拦截控制类异常（害怕）');
  const nonCtrlOk = applyStatus(b1.fighters[0], 2, 2, () => {}, b1.fighters[1], false, () => 0.5); // 烧伤(非控制类)
  assert.equal(nonCtrlOk, true, '802 immuneControl 不应拦截烧伤等非控制类异常');

  // 9b) 星盘回返期触发覆宙星回：120 * effectiveness(123, foe.type)，不回血、不计入真伤
  const cRet = cloneBattleState(b0);
  cRet.fighters[0].statuses = []; // 清除登场星哲以免干扰“覆宙星回不回血”校验
  cRet.fighters[0].hp = 900;
  cRet.fighters[0].traitState['counter:starDial'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 12};
  cRet.fighters[0].traitState['star:returning'] = {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0};
  cRet.fighters[1].type = 11; // 战斗系：校验神秘·轮回(123)克制倍数
  const expectedMult = effectiveness(123, 11, data);
  const expectedDmg = Math.floor(120 * expectedMult);
  const bRet = stepBattle(cRet, [wait, wait], data);
  assert.equal(2000 - bRet.fighters[1].hp, expectedDmg, `覆宙星回应造成 120 × ${expectedMult} = ${expectedDmg} 点神秘·轮回系伤害`);
  assert.equal(bRet.fighters[0].hp, 900, '覆宙星回不应回血');
  assert.equal(bRet.fighters[0].traitState['counter:starDial'].n, 11, '星盘刻度应回返 1 刻 (12->11)');
  assert.ok(bRet.events.some(e => e.text.includes('神秘·轮回系伤害')), '应记录神秘·轮回系伤害日志');
});

// 10. 3425 圣灵守护奥斯卡 (740 +50% 与 1030 +100% 拆分)
test('P0-10: 3425 圣灵守护奥斯卡 740 (+50%增伤/下回合必封) 与 1030 (+100%增伤/下次必封) 独立拆分', () => {
  const opts = soulOptions(data, 3425);
  const s740 = opts.find(x => x.id === 'effectIcon:740');
  const s1030 = opts.find(x => x.id === 'effectIcon:1030');
  assert.equal(s740?.support, 'model');
  assert.equal(s1030?.support, 'model');
  assert.deepEqual(s740.families, ['meta-oscar-740']);
  assert.deepEqual(s1030.families, ['meta-oscar-1030']);

  const oscarStats = {hp: 1500, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 360};
  const foeStats = {hp: 5000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100};
  const moveList = [38525, 25635, 25636, 31056, 37198];

  const bBase = createBattle({seed: 111, mode: 'experimental', fighters: [
    cfg(3425, null, moveList, {stats: oscarStats}),
    dummy({stats: foeStats}),
  ]}, data);
  const dBase = 5000 - stepBattle(bBase, [38525, wait], data, undefined, {meanRoll: true}).fighters[1].hp;

  const b740 = createBattle({seed: 111, mode: 'experimental', fighters: [
    cfg(3425, 'effectIcon:740', moveList, {stats: oscarStats}),
    dummy({stats: foeStats}),
  ]}, data);
  // 预置上回合吸血 <300 触发的 oscar:doubleNext 指向第 1 回合
  b740.fighters[0].traitState = {'oscar:doubleNext': {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0}};
  const d740 = 5000 - stepBattle(b740, [38525, wait], data, undefined, {meanRoll: true}).fighters[1].hp;

  const b1030 = createBattle({seed: 111, mode: 'experimental', fighters: [
    cfg(3425, 'effectIcon:1030', moveList, {stats: oscarStats}),
    dummy({stats: foeStats}),
  ]}, data);
  b1030.fighters[0].traitState = {'oscar:doubleNext': {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0}};
  const d1030 = 5000 - stepBattle(b1030, [38525, wait], data, undefined, {meanRoll: true}).fighters[1].hp;

  assert.equal(d740, Math.floor(dBase * 1.5), `740 下回合应增伤 50% (expected ${Math.floor(dBase * 1.5)}, got ${d740})`);
  assert.equal(d1030, Math.floor(dBase * 2.0), `1030 下回合应增伤 100% (expected ${Math.floor(dBase * 2.0)}, got ${d1030})`);
});
