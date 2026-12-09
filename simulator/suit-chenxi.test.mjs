import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, actingSpeed, previewTurnOrder} from './engine.mjs';
import {buildPresetStats} from './stat-presets.mjs';
import {
  SUITS, SELECTABLE_SUIT_IDS, listSuits, suitById,
  CHENXI_IGNORE_FOE_SPD, CHENXI_OUTGOING_BASE_PCT, CHENXI_OUTGOING_HIGH_PCT,
  CHENXI_FIXED_BASE, CHENXI_FIXED_HIGH,
  CHENXI_INCOMING_BASE_PCT, CHENXI_INCOMING_LOW_PCT,
  CHENXI_HEAL_BASE, CHENXI_HEAL_LOW,
} from './equipment/index.mjs';
import {expectedDamage} from './strategy.mjs';
import {SUIT_POOL, buildPeakFighterConfig, sampleTeamBuildConfigs} from '../rl/builds.mjs';

const chenxiEquip = {suit: 'chenxi_zhixing', goggles: null, title: null};
const yingyiEquip = {suit: 'yingyi_caijue', goggles: null, title: null};

function world(movePatch = {}) {
  const moves = [1, 2, 3, 4].map((ID) => ({
    ID,
    Name: ['弱攻', '强攻', '属性', '微攻'][ID - 1],
    Category: ID === 3 ? 4 : 1,
    Type: 2,
    MaxPP: 20,
    Power: [100, 180, 0, 40][ID - 1],
    Priority: 0,
    MustHit: true,
    Accuracy: 100,
    CritRate: 0,
    SideEffect: [],
    SideEffectArg: [],
    ...(movePatch[ID] ?? {}),
  }));
  const monsters = [1, 2].map((ID) => ({
    ID,
    DefName: ID === 1 ? '晨曦方' : '对手方',
    Type: 1,
    HP: 100, Atk: 100, Def: 100, SpAtk: 80, SpDef: 80, Spd: 80,
    regularMoveIds: [1, 2, 3, 4],
    fifthMoveIds: [],
  }));
  const data = {
    moves,
    effects: [
      {id: 46, argsNum: 1, info: '抵挡1次攻击'},
      {id: 491, argsNum: 2, info: '减伤'},
    ],
    types: [{id: 1, en: ['a']}, {id: 2, en: ['b']}],
    relations: ['a', 'b'].map((type) => ({type, Opponent: [{type: 'a', multiple: 1}, {type: 'b', multiple: 1}]})),
    monsters,
  };
  return {data, monsters};
}

function makeBattle(opts = {}) {
  const {data} = world(opts.moves);
  const panel = opts.panel ?? [
    {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 200},
    {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 100},
  ];
  const fighters = [0, 1].map((i) => ({
    monsterId: i + 1,
    moveIds: [1, 2, 3, 4],
    stats: panel[i],
    ...(opts.equipment?.[i] ? {equipment: opts.equipment[i]} : {}),
  }));
  const state = createBattle({seed: opts.seed ?? 1, boss: opts.boss ?? 0, challenger: opts.challenger ?? 0, fighters}, data);
  return {state, data};
}

test('chenxi_zhixing metadata, panel bonus (+60 HP / +60 Spd), and 晨曦/影翼 two-way selection pool', () => {
  assert.equal(CHENXI_IGNORE_FOE_SPD, 10);
  assert.equal(CHENXI_OUTGOING_BASE_PCT, 10);
  assert.equal(CHENXI_OUTGOING_HIGH_PCT, 20);
  assert.equal(CHENXI_FIXED_BASE, 100);
  assert.equal(CHENXI_FIXED_HIGH, 200);
  assert.equal(CHENXI_INCOMING_BASE_PCT, 10);
  assert.equal(CHENXI_INCOMING_LOW_PCT, 20);
  assert.equal(CHENXI_HEAL_BASE, 100);
  assert.equal(CHENXI_HEAL_LOW, 200);

  const suit = SUITS.chenxi_zhixing;
  assert.equal(suit.id, 'chenxi_zhixing');
  assert.equal(suit.suitId, 447);
  assert.equal(suit.name, '晨曦之星战甲');
  assert.deepEqual(suit.pieces, ['晨曦战盔', '晨曦机甲', '晨曦束腰', '晨曦战靴']);
  assert.deepEqual(suit.bonus, {hp: 60, spd: 60});
  assert.match(suit.description, /速度、体力\+60/);
  assert.match(suit.description, /忽略对手10点速度/);
  assert.match(suit.description, /附加100点固定伤害/);
  assert.match(suit.description, /恢复100点体力/);

  // 选择池去掉皇御，仅保留晨曦与影翼二选一
  assert.deepEqual(SELECTABLE_SUIT_IDS, ['chenxi_zhixing', 'yingyi_caijue']);
  assert.deepEqual(listSuits().map((s) => s.id), ['chenxi_zhixing', 'yingyi_caijue']);
  assert.deepEqual(SUIT_POOL, ['chenxi_zhixing', 'yingyi_caijue']);
  assert.ok(!listSuits().some((s) => s.id === 'huangyu_shenlin'), 'listSuits must exclude huangyu_shenlin');
  // 底层 suitById 保留历史兼容
  assert.equal(suitById('huangyu_shenlin').id, 'huangyu_shenlin');

  // 面板加成测试：+60 HP, +60 Spd，不影响双攻双防
  const racial = {HP: 140, Atk: 130, Def: 110, SpAtk: 80, SpDef: 105, Spd: 135};
  const bare = buildPresetStats(racial, {natureId: 'adamant', mintmarkId: 'feng_alpha'});
  const withChenxi = buildPresetStats(racial, {natureId: 'adamant', mintmarkId: 'feng_alpha', equipment: chenxiEquip});
  assert.equal(withChenxi.hp, bare.hp + 60);
  assert.equal(withChenxi.spd, bare.spd + 60);
  assert.equal(withChenxi.atk, bare.atk);
  assert.equal(withChenxi.def, bare.def);
  assert.equal(withChenxi.spAtk, bare.spAtk);
  assert.equal(withChenxi.spDef, bare.spDef);

  // RL buildPeakFighterConfig 默认套装为晨曦，sampleTeamBuildConfigs 仅采样晨曦与影翼
  const {monsters} = world();
  const entry = {id: 1, moveIds: [1, 2, 3, 4], soulMode: 'off', monster: monsters[0]};
  const defaultCfg = buildPeakFighterConfig(entry, monsters[0]);
  assert.equal(defaultCfg.equipment.suit, 'chenxi_zhixing');
  const seen = new Set();
  let rngState = 12345;
  const rand = () => { rngState = (rngState * 1664525 + 1013904223) >>> 0; return rngState / 0x100000000; };
  for (let i = 0; i < 40; i++) {
    const team = sampleTeamBuildConfigs([entry], [0], rand, {suitWeights: [0.5, 0.5]});
    seen.add(team[0].equipment.suit);
  }
  assert.deepEqual([...seen].sort(), ['chenxi_zhixing', 'yingyi_caijue']);
});

test('chenxi_zhixing: turnStart ignores 10 foe speed only when self has no abnormal status', () => {
  // 晨曦方速度 300，对手方速度 309（快 9 点）-> 晨曦方无异常忽略对手 10 速，有效速度 300 vs 299，晨曦方先手！
  const {state: sOutspeed, data} = makeBattle({
    panel: [
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 309},
    ],
    equipment: [chenxiEquip, null],
  });
  assert.equal(actingSpeed(sOutspeed.fighters[0], sOutspeed.fighters[1], sOutspeed), 300);
  assert.equal(actingSpeed(sOutspeed.fighters[1], sOutspeed.fighters[0], sOutspeed), 299);
  assert.equal(previewTurnOrder(sOutspeed, [1, 1], data).first, 0);

  // 让对手使用强攻（先杀掉血线测试顺序：先手方先在事件日志中出手）
  const r1 = stepBattle(sOutspeed, [1, 1], data);
  const atkEvents = r1.events.filter((e) => e.damage != null);
  assert.equal(atkEvents.length, 2);
  assert.match(atkEvents[0].text, /^对手方 受到/, 'unstatused chenxi holder (300 spd) must act before 309 spd foe');

  // 恰好快 10 点（300 vs 310）-> 扣 10 后同速 (300 vs 300)
  const {state: sTie} = makeBattle({
    panel: [
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 310},
    ],
    equipment: [chenxiEquip, null],
  });
  assert.equal(previewTurnOrder(sTie, [1, 1], data).speedTie, true);

  // 晨曦方处于异常状态（例如烧伤 id=3）时，不忽略对手 10 速 -> 309 速对手先手
  const {state: sStatused} = makeBattle({
    panel: [
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 309},
    ],
    equipment: [chenxiEquip, null],
  });
  sStatused.fighters[0].statuses.push({id: 3, name: '烧伤', turns: 2});
  assert.equal(actingSpeed(sStatused.fighters[1], sStatused.fighters[0], sStatused), 309);
  assert.equal(previewTurnOrder(sStatused, [1, 1], data).first, 1);
  const rStatused = stepBattle(sStatused, [1, 1], data);
  const statusedAtkEvents = rStatused.events.filter((e) => e.damage != null);
  assert.match(statusedAtkEvents[0].text, /^晨曦方 受到/, 'statused chenxi holder must NOT ignore foe 10 speed');

  // 双方均穿晨曦且无异常，同速 300 vs 300 相互抵消仍为同速
  const {state: sMirror} = makeBattle({
    panel: [
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
      {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
    ],
    equipment: [chenxiEquip, chenxiEquip],
  });
  assert.equal(actingSpeed(sMirror.fighters[0], sMirror.fighters[1], sMirror), 290);
  assert.equal(actingSpeed(sMirror.fighters[1], sMirror.fighters[0], sMirror), 290);
  assert.equal(previewTurnOrder(sMirror, [1, 1], data).speedTie, true);
});

test('chenxi_zhixing: outgoing +10%/+20% (strictly >1/2 HP) and afterAttack 100/200 fixed damage (incl. 0-red, excl. status/miss)', () => {
  const {state: sBase, data} = makeBattle({seed: 7});
  const baseRes = stepBattle(sBase, [1, 3], data);
  const baseRed = baseRes.events.find((e) => e.damage != null).damage;

  // 1) 高于 1/2 体力 (1001/2000): 红伤 +20%，攻击后附加 200 固定伤害
  const {state: sHigh} = makeBattle({seed: 7, equipment: [chenxiEquip, null]});
  sHigh.fighters[0].hp = 1001;
  const highRes = stepBattle(sHigh, [1, 3], data);
  const highRed = highRes.events.find((e) => e.damage != null).damage;
  assert.equal(highRed, Math.floor(baseRed * 1.2), 'HP > 1/2 should boost outgoing attack damage by +20%');
  assert.equal(2000 - highRes.fighters[1].hp, highRed + 200, 'HP > 1/2 should deal 200 afterAttack fixed damage');

  // 2) 恰好 1/2 体力 (1000/2000): 不满足“高于1/2”，保持基础 +10% 红伤与 100 固伤
  const {state: sExactHalf} = makeBattle({seed: 7, equipment: [chenxiEquip, null]});
  sExactHalf.fighters[0].hp = 1000;
  const halfRes = stepBattle(sExactHalf, [1, 3], data);
  const halfRed = halfRes.events.find((e) => e.damage != null).damage;
  assert.equal(halfRed, Math.floor(baseRed * 1.1), 'HP === 1/2 must use base +10% outgoing boost');
  assert.equal(2000 - halfRes.fighters[1].hp, halfRed + 100, 'HP === 1/2 must use base 100 fixed damage');

  // 3) 低于 1/2 体力 (999/2000): +10% 红伤与 100 固伤
  const {state: sLow} = makeBattle({seed: 7, equipment: [chenxiEquip, null]});
  sLow.fighters[0].hp = 999;
  const lowRes = stepBattle(sLow, [1, 3], data);
  const lowRed = lowRes.events.find((e) => e.damage != null).damage;
  assert.equal(lowRed, Math.floor(baseRed * 1.1));
  assert.equal(2000 - lowRes.fighters[1].hp, lowRed + 100);

  // 4) 0红攻击（对手开攻击免疫 / 狮盔）仍触发 200 晨曦粉伤，且粉伤走护罩通道
  const {state: sZeroRed} = makeBattle({seed: 7, equipment: [chenxiEquip, null]});
  sZeroRed.fighters[1].attackDamageImmuneHits = 1;
  sZeroRed.fighters[1].barrier = 50;
  const zeroRes = stepBattle(sZeroRed, [1, 3], data);
  assert.equal(zeroRes.events.find((e) => e.damage != null).damage, 0, 'red hit blocked to 0');
  assert.equal(zeroRes.fighters[1].barrier, 0, '200 fixed damage must consume 50 barrier');
  assert.equal(2000 - zeroRes.fighters[1].hp, 150, '0-red attack still deals 200 chenxi fixed damage (minus 50 barrier)');

  // 5) 使用属性技能或未命中不触发晨曦粉伤
  const {state: sStatusMove} = makeBattle({seed: 7, equipment: [chenxiEquip, null]});
  const statusMoveRes = stepBattle(sStatusMove, [3, 3], data);
  assert.equal(statusMoveRes.fighters[1].hp, 2000, 'status move must not trigger chenxi fixed damage');

  const {state: sMiss, data: missData} = makeBattle({
    seed: 7,
    moves: {1: {MustHit: false, Accuracy: 0}},
    equipment: [chenxiEquip, null],
  });
  const missRes = stepBattle(sMiss, [1, 3], missData);
  assert.equal(missRes.fighters[1].hp, 2000, 'missed attack must not trigger chenxi fixed damage');
});

test('chenxi_zhixing: incoming -10%/-20% additive reduction and foe-attack +100/+200 heal with dynamic single-turn threshold crossing', () => {
  // 对手先手攻击晨曦方
  const panel = [
    {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 50},
    {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
  ];
  const {state: sBase, data} = makeBattle({seed: 9, panel});
  const baseDmg = stepBattle(sBase, [3, 1], data).events.find((e) => e.damage != null).damage;

  // 1) 高于 1/2 体力 (1800/2000): 减伤 10%，受击后若仍 >=1/2 则回血 100
  const {state: sHighDef} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sHighDef.fighters[0].hp = 1800;
  const highDefRes = stepBattle(sHighDef, [3, 1], data);
  const highTaken = highDefRes.events.find((e) => e.damage != null).damage;
  assert.equal(highTaken, Math.floor(baseDmg * 0.9), 'HP >= 1/2 reduces incoming attack damage by 10%');
  assert.equal(highDefRes.fighters[0].hp, 1800 - highTaken + 100, 'HP >= 1/2 after hit heals 100 HP');

  // 2) 恰好 1/2 体力 (1000/2000): 受击判定时不是严格低于 1/2 -> 减伤 10%；但扣血后低于 1/2 -> 即时回血 200！
  const {state: sExactHalfDef} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sExactHalfDef.fighters[0].hp = 1000;
  const halfDefRes = stepBattle(sExactHalfDef, [3, 1], data);
  const halfTaken = halfDefRes.events.find((e) => e.damage != null).damage;
  assert.equal(halfTaken, Math.floor(baseDmg * 0.9), 'HP === 1/2 uses base 10% incoming reduction');
  assert.equal(halfDefRes.fighters[0].hp, 1000 - halfTaken + 200, 'dropping strictly below 1/2 triggers doubled 200 heal');

  // 3) 低于 1/2 体力 (999/2000): 减伤 20% 且受击后回血 200；并且验证通用加算减伤（与 50% 通用减伤效果叠加为 70%）
  const {state: sLowDef} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sLowDef.fighters[0].hp = 999;
  const lowDefRes = stepBattle(sLowDef, [3, 1], data);
  const lowTaken = lowDefRes.events.find((e) => e.damage != null).damage;
  assert.equal(lowTaken, Math.floor(baseDmg * 0.8), 'HP < 1/2 reduces incoming attack damage by 20%');
  assert.equal(lowDefRes.fighters[0].hp, 999 - lowTaken + 200, 'HP < 1/2 heals 200 HP after foe attack');

  const {state: sAddStack} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sAddStack.fighters[0].hp = 999;
  sAddStack.fighters[0].effects.push({id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 50}});
  const stackTaken = stepBattle(sAddStack, [3, 1], data).events.find((e) => e.damage != null).damage;
  assert.equal(stackTaken, Math.floor(baseDmg * 0.3), 'chenxi -20% stacks additively with 50% generic reduction -> 70% total');

  // 4) 单回合动态跨血线联动：
  // 晨曦方先处于 1050/2000，对手先手微攻打到 960 (<1/2) -> 晨曦即时回血 200 回到 1160 (>1/2) -> 晨曦方同回合后手攻击享 +20% 增伤与 200 固伤！
  const {state: sCross} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sCross.fighters[0].hp = 1050;
  const crossRes = stepBattle(sCross, [1, 4], data);
  const crossHits = crossRes.events.filter((e) => e.damage != null);
  assert.equal(crossHits.length, 2);
  const crossTaken = crossHits[0].damage;
  assert.ok(1050 - crossTaken < 1000, 'foe first hit must push holder strictly below 1/2 HP');
  assert.equal(crossRes.fighters[0].hp, 1050 - crossTaken + 200, 'holder heals 200 back above 1/2 HP');
  assert.ok(crossRes.fighters[0].hp > 1000, 'holder is now strictly above 1/2 HP');
  assert.equal(2000 - crossRes.fighters[1].hp, crossHits[1].damage + 200, 'holder counter-attack in same turn gets doubled 200 fixed damage');

  // 5) 对手 0 红攻击仍触发晨曦回血；对手属性技 / 未命中 / 致死击杀不触发回血
  const {state: sZeroHeal} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sZeroHeal.fighters[0].hp = 800;
  sZeroHeal.fighters[0].attackDamageImmuneHits = 1;
  const zeroHealRes = stepBattle(sZeroHeal, [3, 1], data);
  assert.equal(zeroHealRes.fighters[0].hp, 1000, '0-red foe attack still triggers 200 chenxi heal when HP < 1/2');

  const {state: sFoeStatus} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sFoeStatus.fighters[0].hp = 800;
  assert.equal(stepBattle(sFoeStatus, [3, 3], data).fighters[0].hp, 800, 'foe status move must not trigger chenxi heal');

  const {state: sLethal} = makeBattle({seed: 9, panel, equipment: [chenxiEquip, null]});
  sLethal.fighters[0].hp = 50;
  assert.equal(stepBattle(sLethal, [3, 2], data).fighters[0].hp, 0, 'KOed holder must not revive via chenxi heal');
});

test('chenxi_zhixing is PvP-only (boss !== 0 disables all combat rules) and strategy expectedDamage works', () => {
  const panel = [
    {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 300},
    {hp: 2000, atk: 200, def: 100, spAtk: 80, spDef: 80, spd: 305},
  ];
  const {state: sBare, data} = makeBattle({seed: 3, boss: 1, panel});
  const bareRes = stepBattle(sBare, [1, 1], data);

  const {state: sPve} = makeBattle({seed: 3, boss: 1, panel, equipment: [chenxiEquip, null]});
  assert.equal(actingSpeed(sPve.fighters[1], sPve.fighters[0], sPve), 305, 'PvE disables 10 speed ignore');
  const pveRes = stepBattle(sPve, [1, 1], data);
  assert.equal(pveRes.fighters[0].hp, bareRes.fighters[0].hp, 'PvE disables chenxi incoming reduction & heal');
  assert.equal(pveRes.fighters[1].hp, bareRes.fighters[1].hp, 'PvE disables chenxi outgoing boost & fixed damage');

  // strategy expectedDamage 正常估值（高血量晨曦预期伤害 > 无套装）
  const {state: sPvpBare} = makeBattle({seed: 3, boss: 0, panel});
  const {state: sPvpChenxi} = makeBattle({seed: 3, boss: 0, panel, equipment: [chenxiEquip, yingyiEquip]});
  const expBare = expectedDamage(sPvpBare.fighters[0], sPvpBare.fighters[1], data.moves[0], data, sPvpBare).dealt;
  const expChenxi = expectedDamage(sPvpChenxi.fighters[0], sPvpChenxi.fighters[1], data.moves[0], data, sPvpChenxi).dealt;
  assert.ok(expChenxi > expBare + 150, `expectedDamage should reflect chenxi +20% & +200 fixed (${expChenxi} vs ${expBare})`);
});
