/**
 * Unit tests for #4000 薇尔诗 (effectIcon:2098) autonomous spirit plugin.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, defaultDataRoot } from '../../data.mjs';
import { createBattle, stepBattle } from '../../engine.mjs';
import { applyStatus, engineStatusFromClient } from '../../statuses.mjs';
import { isOffFieldTargetBlocked } from '../../effects/spec-op-handlers.mjs';
import {
  RULE_CHANNELS,
  registerRule,
  unregisterRule,
  queryRuleAny,
  applyRuleMultipliers,
} from '../../kernel/index.mjs';
import { weiershiCountsAliveForTiebreak } from '../../spirits/4000-weiershi.mjs';

const data = loadData({ dataRoot: defaultDataRoot() });
const wait = { type: 'item', item: 'pp' };

const WEI_MOVES = [38420, 29371, 38421, 38422, 38423];
const DUMMY_MOVES = [10001, 10002, 10003, 10004];

function mkWei(overrides = {}) {
  return {
    monsterId: 4000,
    soul: { mode: 'model', id: 'effectIcon:2098' },
    moveIds: WEI_MOVES,
    stats: { hp: 1200, atk: 200, def: 260, spAtk: 520, spDef: 260, spd: 360 },
    ...overrides,
  };
}

function mkDummy(overrides = {}) {
  return {
    monsterId: 4766,
    soul: { mode: 'off' },
    moveIds: [37909, 29045, 29046, 37910],
    stats: { hp: 3000, atk: 520, def: 260, spAtk: 520, spDef: 260, spd: 200 },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// S1: 存活于出战阵容时封锁双方场下指定场上
// ---------------------------------------------------------------------------
test('4000 S1: 存活薇尔诗（在场或场下）全局封锁场下指场上，阵亡或消逝后解除', () => {
  const b1 = createBattle({
    seed: 1,
    mode: 'experimental',
    teams: [[mkDummy(), mkWei()], [mkDummy(), mkDummy()]],
  }, data);
  assert.equal(isOffFieldTargetBlocked(b1), true, '场下存活薇尔诗应触发 OFF_FIELD_BLOCKED');

  b1.teams[0][1].hp = 0;
  assert.equal(isOffFieldTargetBlocked(b1), false, '薇尔诗阵亡后不再封锁场下');

  b1.teams[0][1].hp = 500;
  b1.teams[0][1].vanished = true;
  assert.equal(isOffFieldTargetBlocked(b1), false, '薇尔诗消逝后不再封锁场下');
});

// ---------------------------------------------------------------------------
// S2: 黄金万象（全体存活队友附加、双消成功才获免控、遵守 blocksClearStatUp、胜负判活）
// ---------------------------------------------------------------------------
test('4000 S2: 黄金万象附加给全体存活队友，登场双消成功获 1 回合免异常，未消除成功不获免异常', () => {
  const wei = mkWei({ stats: { hp: 100, atk: 200, def: 100, spAtk: 520, spDef: 100, spd: 100 } });
  const ally1 = mkDummy({ stats: { hp: 1500, atk: 300, def: 260, spAtk: 300, spDef: 260, spd: 200 } });
  const ally2 = mkDummy({ stats: { hp: 1500, atk: 300, def: 260, spAtk: 300, spDef: 260, spd: 200 } });
  const foe = mkDummy({ stats: { hp: 3000, atk: 800, def: 260, spAtk: 800, spDef: 260, spd: 400 } });

  const b0 = createBattle({
    seed: 2,
    mode: 'experimental',
    teams: [[wei, ally1, ally2], [foe]],
  }, data);

  // 对手击杀薇尔诗
  const b1 = stepBattle(b0, [wait, 37909], data);
  assert.equal(b1.teams[0][0].hp, 0, '薇尔诗应已阵亡');
  assert.equal(b1.teams[0][1].traitState?.['wei:goldenWanxiang']?.a, 1, '存活队友 1 应获黄金万象');
  assert.equal(b1.teams[0][2].traitState?.['wei:goldenWanxiang']?.a, 1, '存活队友 2 也应获黄金万象');
  assert.equal(weiershiCountsAliveForTiebreak(b1.teams[0][0]), true, '非消逝阵亡薇尔诗胜负结算视为存活');

  // 给对手挂回合类与能力提升，且监听 ON_STAT_UP_CLEARED
  b1.fighters[1].effects.push({ id: 47, kind: 'round', turns: 3 });
  b1.fighters[1].stages.atk = 2;
  let clearedHookCount = 0;
  const hookId = 'test:4000:s2:onStatUpCleared';
  registerRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, hookId, () => {
    clearedHookCount += 1;
    return true;
  });
  let b2;
  try {
    b2 = stepBattle(b1, [{ type: 'switch', slot: 1 }, wait], data);
  } finally {
    unregisterRule(RULE_CHANNELS.ON_STAT_UP_CLEARED, hookId);
  }
  assert.equal(b2.fighters[0].traitState?.['wei:goldenWanxiang'], undefined, '队友 1 登场应消耗黄金万象');
  assert.equal(b2.teams[0][2].traitState?.['wei:goldenWanxiang']?.a, 1, '队友 2 仍保留黄金万象');
  assert.equal(b2.fighters[1].stages.atk, 0, '黄金万象应消除对手能力提升');
  assert.equal(b2.fighters[1].effects.some((e) => e.id === 47), false, '黄金万象应消除对手回合类效果');
  assert.equal(clearedHookCount, 1, '黄金万象消强应触发 ON_STAT_UP_CLEARED');
  assert.ok(
    b2.fighters[0].effects.some((e) => e.id === 48 || e.spec?.op === 'immuneStatus'),
    '双消成功应追加 1 回合免疫异常',
  );

  // 队友 2 主动切换登场：此时对手无回合类且无强化，消耗黄金万象但不获 1 回合免异常
  b2.fighters[1].effects = [];
  const b3 = stepBattle(b2, [{ type: 'switch', slot: 2 }, wait], data);
  assert.equal(b3.fighters[0].traitState?.['wei:goldenWanxiang'], undefined, '队友 2 登场应消耗黄金万象');
  assert.equal(
    b3.fighters[0].effects.some((e) => e.id === 48 || e.spec?.op === 'immuneStatus'),
    false,
    '未能消除任何回合类或能力提升时不应获得 1 回合免异常',
  );
});

test('4000 S2: 黄金万象遵守 BLOCKS_CLEAR_STAT_UP', () => {
  const b0 = createBattle({
    seed: 3,
    mode: 'experimental',
    teams: [[mkDummy(), mkDummy()], [mkDummy()]],
  }, data);
  b0.teams[0][1].traitState ??= {};
  b0.teams[0][1].traitState['wei:goldenWanxiang'] = { k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0 };
  b0.fighters[1].stages.atk = 3;

  const blockId = 'test:4000:s2:blockClear';
  registerRule(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, blockId, ({ target }) => target === b0.fighters[1] || target.monsterId === 4766);
  let b1;
  try {
    b1 = stepBattle(b0, [{ type: 'switch', slot: 1 }, wait], data);
  } finally {
    unregisterRule(RULE_CHANNELS.BLOCKS_CLEAR_STAT_UP, blockId);
  }
  assert.equal(b1.fighters[1].stages.atk, 3, 'BLOCKS_CLEAR_STAT_UP 应阻止黄金万象消强');
  assert.equal(
    b1.fighters[0].effects.some((e) => e.id === 48 || e.spec?.op === 'immuneStatus'),
    false,
    '消强受阻且无回合类可消时不应获得 1 回合免异常',
  );
});

// ---------------------------------------------------------------------------
// S3 & S4: 相邻存活（空位不视作存活 + 攻击/属性伤害皆触发回 1/3 血与溢出 26% 真伤）& 相邻死亡免弱
// ---------------------------------------------------------------------------
test('4000 S3: 单人队无相邻队友不触发回血；有存活相邻队友时攻击与属性伤害均触发回 1/3 血及溢出 26% 真伤', () => {
  // 1) 单人队：无相邻队友，受击不应回血
  const soloWei = mkWei({ stats: { hp: 1200, atk: 200, def: 400, spAtk: 520, spDef: 400, spd: 100 } });
  const weakFoe = mkDummy({ stats: { hp: 3000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 400 } });
  const bSolo = createBattle({ seed: 4, mode: 'experimental', teams: [[soloWei], [weakFoe]] }, data);
  const bSoloAfter = stepBattle(bSolo, [wait, 37909], data, undefined, { meanRoll: true });
  assert.equal(bSoloAfter.fighters[0].traitState?.['wei:adjAlive']?.a, 0, '单人队无相邻队友，wei:adjAlive 必须为 0');
  assert.ok(bSoloAfter.fighters[0].hp < 1200, '无相邻队友时受击不应回满');
  assert.equal(bSoloAfter.fighters[1].hp, 3000, '无相邻队友时不应触发溢出真伤');

  // 2) 有相邻存活队友：受轻伤回 1/3 最大体力（400），溢出部分造成 26% 真伤
  const bAdj = createBattle({
    seed: 4,
    mode: 'experimental',
    teams: [[soloWei, mkDummy()], [weakFoe]],
  }, data);
  const bAdjAfter = stepBattle(bAdj, [wait, 37909], data, undefined, { meanRoll: true });
  assert.equal(bAdjAfter.fighters[0].traitState?.['wei:adjAlive']?.a, 1);
  assert.equal(bAdjAfter.fighters[0].hp, 1200, '相邻存活受轻伤应回满体力');
  assert.ok(bAdjAfter.fighters[1].hp < 3000, '溢出回血应附加 26% 真实伤害');

  // 3) 属性技能伤害（镜像对手白皑之纷争 SE#2494 channel:'attribute'）也应触发 S3
  const foeWei = mkWei({
    soul: { mode: 'off' },
    stats: { hp: 3000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 500 },
  });
  const bAttr = createBattle({
    seed: 5,
    mode: 'experimental',
    teams: [[soloWei, mkDummy()], [foeWei]],
  }, data);
  // 令敌方薇尔诗上回合受攻击伤害（stat=200 -> 170 冰系属伤 -> 对神灵系 0.5x = 85 点属性伤害）
  bAttr.fighters[1].lastAttackTakenRound = bAttr.round;
  bAttr.fighters[1].lastAttackStat = 200;
  const bAttrAfter = stepBattle(bAttr, [wait, 29371], data);
  // 收到 85 点属性伤害后，S3 回血 400（实际回 85，溢出 315 -> floor(315 * 0.26) = 81 真伤）
  assert.equal(bAttrAfter.fighters[0].hp, 1200, '相邻存活受到属性技能伤害后应恢复至满血');
  assert.equal(bAttrAfter.fighters[1].hp, 3000 - Math.floor((400 - 85) * 0.26), '属性伤害触发 S3 溢出 26% 真伤应精确结算');
});

// ---------------------------------------------------------------------------
// S5 & SE#2497: 隔位空位不发次免；隔位存活同驻场挡异常后用白皑永久全队免该异常
// ---------------------------------------------------------------------------
test('4000 S5 + SE#2497: 无隔位队友不触发登场次免；有隔位存活同驻场挡异常后白皑解控永久全队免疫', () => {
  // 1) 2 人队无隔位队友 -> 登场双方均无 2098 次免
  const bNoGap = createBattle({
    seed: 6,
    mode: 'experimental',
    teams: [[mkWei(), mkDummy()], [mkDummy()]],
  }, data);
  assert.equal(
    bNoGap.fighters[0].effects.some((e) => e.id === 2098 && e.spec?.op === 'immuneStatusCharges'),
    false,
    '无隔位队友时薇尔诗登场不应获得 2098 次免',
  );
  assert.equal(
    bNoGap.fighters[1].effects.some((e) => e.id === 2098 && e.spec?.op === 'immuneStatusCharges'),
    false,
    '无隔位队友时对手也不应获得 2098 次免',
  );

  // 2) 3 人队（slot 0 隔位 slot 2 存活）-> 双方获 2098 次免；同驻场挡烧伤(1)后再中烧伤，白皑解控永久全队免烧伤
  const bGap = createBattle({
    seed: 7,
    mode: 'experimental',
    teams: [[mkWei(), mkDummy(), mkDummy()], [mkDummy()]],
  }, data);
  assert.ok(bGap.fighters[0].effects.some((e) => e.id === 2098 && e.spec?.op === 'immuneStatusCharges'));
  assert.ok(bGap.fighters[1].effects.some((e) => e.id === 2098 && e.spec?.op === 'immuneStatusCharges'));

  // 触发 2098 登场次免抵挡烧伤 (engine id = 1)
  const blocked = applyStatus(bGap.fighters[0], 1, 2, () => {}, bGap.fighters[1], false, () => 0.5);
  assert.equal(blocked, false, '2098 登场次免应拦截首次烧伤');
  assert.equal(bGap.fighters[0].traitState?.['wei:entryImmune']?.n, 1, '应记录 wei:entryImmune = 1');

  // 同一驻场期间再次陷入烧伤，随后使用白皑之纷争 (29371 -> SE#2497)
  const applied = applyStatus(bGap.fighters[0], 1, 2, () => {}, bGap.fighters[1], false, () => 0.5);
  assert.equal(applied, true, '消耗次免后应陷入烧伤');
  const bAfter2497 = stepBattle(bGap, [29371, wait], data);
  assert.equal(bAfter2497.fighters[0].statuses.length, 0, '白皑应解除自身异常');
  for (let k = 0; k < 3; k++) {
    assert.equal(
      bAfter2497.teams[0][k].traitState?.['wei:immune:1']?.a,
      1,
      `己方第 ${k} 只队友应获得永久免疫烧伤`,
    );
    assert.equal(
      queryRuleAny(RULE_CHANNELS.BLOCKS_STATUS_GLOBAL, {
        fighter: bAfter2497.teams[0][k],
        statusId: 1,
        battle: bAfter2497,
      }),
      true,
      `BLOCKS_STATUS_GLOBAL 应对队友 ${k} 返回烧伤永久免疫`,
    );
  }
});

// ---------------------------------------------------------------------------
// S7 / S8 / S9 / S10: 首位损血增伤 / 首位死免百分比 / 末位活回 PP / 末位死免固伤
// ---------------------------------------------------------------------------
test('4000 S7: 首位存活按全队损失体力百分比增伤（满血 +0%，半血 +50%，排除消逝队友）', () => {
  const wei = mkWei({ stats: { hp: 1000, atk: 200, def: 260, spAtk: 500, spDef: 260, spd: 400 } });
  const ally = mkDummy({ stats: { hp: 1000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 200 } });
  const foe = mkDummy({ stats: { hp: 5000, atk: 200, def: 300, spAtk: 200, spDef: 300, spd: 100 } });

  const bFull = createBattle({ seed: 8, mode: 'experimental', teams: [[wei, ally], [foe]] }, data);
  const dmgFull = 5000 - stepBattle(bFull, [38423, wait], data, undefined, { meanRoll: true }).fighters[1].hp;

  const bHalf = createBattle({ seed: 8, mode: 'experimental', teams: [[wei, ally], [foe]] }, data);
  // 全队 2000 血降至 1000 血（损失 50% -> +50% 加算增伤）
  bHalf.teams[0][0].hp = 500;
  bHalf.teams[0][1].hp = 500;
  const dmgHalf = 5000 - stepBattle(bHalf, [38423, wait], data, undefined, { meanRoll: true }).fighters[1].hp;

  assert.ok(dmgHalf > Math.floor(dmgFull * 1.45) && dmgHalf < Math.ceil(dmgFull * 1.55),
    `50% 损血应提升约 50% 伤害（满血 ${dmgFull} vs 半血 ${dmgHalf}）`);
});

test('4000 S8 / S10: 首位死亡通过 IMMUNE_PINK 免疫百分比伤害，末位死亡免疫固定伤害', () => {
  const lead = mkDummy();
  const wei = mkWei();
  const tail = mkDummy();
  const b = createBattle({
    seed: 9,
    mode: 'experimental',
    teams: [[lead, wei, tail], [mkDummy()]],
  }, data);
  b.active[0] = 1;
  b.fighters[0] = b.teams[0][1];

  // 首位死亡，末位存活 -> 免疫 percent，不免 fixed
  b.teams[0][0].hp = 0;
  assert.equal(
    queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: b.fighters[0], channel: 'percent', state: b, fSide: 0 }),
    true,
    '首位死亡应通过 IMMUNE_PINK 免疫百分比伤害',
  );
  assert.equal(
    queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: b.fighters[0], channel: 'fixed', state: b, fSide: 0 }),
    false,
    '末位存活时不应免疫固定伤害',
  );

  // 首位存活，末位死亡 -> 免疫 fixed，不免 percent
  b.teams[0][0].hp = 1000;
  b.teams[0][2].hp = 0;
  assert.equal(
    queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: b.fighters[0], channel: 'fixed', state: b, fSide: 0 }),
    true,
    '末位死亡应通过 IMMUNE_PINK 免疫固定伤害',
  );
  assert.equal(
    queryRuleAny(RULE_CHANNELS.IMMUNE_PINK, { fighter: b.fighters[0], channel: 'percent', state: b, fSide: 0 }),
    false,
    '首位存活时不应免疫百分比伤害',
  );
});

test('4000 S9: 末位存活时对手使用攻击或属性技能后，薇尔诗全技能恢复 1 点 PP', () => {
  const wei = mkWei({ stats: { hp: 1200, atk: 200, def: 400, spAtk: 520, spDef: 400, spd: 100 } });
  const foe = mkDummy({ stats: { hp: 3000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 400 } });
  const hpWait = { type: 'item', item: 'hp' };
  const b0 = createBattle({ seed: 19, mode: 'experimental', teams: [[wei, mkDummy()], [foe]] }, data);
  for (const sl of b0.fighters[0].moves) sl.pp = 1;
  // 对手使用属性技 (29045)
  const b1 = stepBattle(b0, [hpWait, 29045], data);
  for (const sl of b1.fighters[0].moves) {
    assert.equal(sl.pp, 2, '对手使用属性技能后，末位存活应令薇尔诗全技能恢复 1 点 PP');
  }
  // 令末位阵亡 -> 对手再用攻击技不再回 PP
  b1.teams[0][1].hp = 0;
  const b2 = stepBattle(b1, [hpWait, 37909], data);
  for (const sl of b2.fighters[0].moves) {
    assert.equal(sl.pp, 2, '末位阵亡后对手使用技能不应再恢复 PP');
  }
});

// ---------------------------------------------------------------------------
// SE#2489 + SE#2494 + SE#697: 白皑之纷争转神灵享 1.5× STAB & 穿通用锁伤
// ---------------------------------------------------------------------------
test('4000 SE#2489/2494/697: 对手有异常时白皑转神灵系享 1.5x 本系加成并经 697 穿透 SKILL_DAMAGE_CAP', () => {
  const wei = mkWei();
  const grassFoe = mkDummy({ stats: { hp: 5000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100 } });
  const b = createBattle({ seed: 10, mode: 'experimental', fighters: [wei, grassFoe] }, data);
  b.fighters[1].type = 1; // 草系：神灵(223)克制 2x
  b.fighters[1].statuses.push({ id: 7, turns: 2 }); // 对手处于害怕异常（无回合末烧伤扣血）-> 触发 2489
  b.fighters[0].lastAttackTakenRound = b.round;
  b.fighters[0].lastAttackStat = 520; // floor(520/260)=2 -> 170*4 = 680; * 2(克制) * 1.5(本系) = 2040

  const capRuleId = 'test:4000:cap200';
  registerRule(RULE_CHANNELS.SKILL_DAMAGE_CAP, capRuleId, ({ defender, channel }) => (
    defender === b.fighters[1] || channel === 'attribute' ? 200 : null
  ));
  let bAfter;
  try {
    bAfter = stepBattle(b, [29371, wait], data);
  } finally {
    unregisterRule(RULE_CHANNELS.SKILL_DAMAGE_CAP, capRuleId);
  }
  const dmg = 5000 - bAfter.fighters[1].hp;
  assert.equal(dmg, 2040, '白皑触发 2489 转神灵应享 1.5x STAB（680 * 2 * 1.5 = 2040）且 697 穿透 200 锁伤');
  assert.ok(bAfter.events.some((e) => e.text.includes('神灵系伤害')), '日志应标注神灵系伤害');
});

// ---------------------------------------------------------------------------
// SE#2495: 上回合受击 + 本回合后手先受击不得误触发 26% 护盾/护罩
// ---------------------------------------------------------------------------
test('4000 SE#2495: 上回合受攻伤且本回合后手再受击，不得因 lastAttackTakenRound 覆盖而误获护盾护罩', () => {
  const wei = mkWei({ stats: { hp: 1200, atk: 200, def: 400, spAtk: 520, spDef: 400, spd: 100 } });
  const fastFoe = mkDummy({ stats: { hp: 5000, atk: 260, def: 260, spAtk: 260, spDef: 260, spd: 500 } });
  const b0 = createBattle({ seed: 11, mode: 'experimental', fighters: [wei, fastFoe] }, data);

  // 第 1 回合对手攻击命中薇尔诗
  const b1 = stepBattle(b0, [wait, 37909], data, undefined, { meanRoll: true });
  assert.equal(b1.fighters[0].lastAttackTakenRound, 1);

  // 第 2 回合对手先手再次攻击薇尔诗，随后薇尔诗后手使用白皑之纷争 (29371)
  const b2 = stepBattle(b1, [29371, 37909], data, undefined, { meanRoll: true });
  assert.equal(b2.fighters[0].shield ?? 0, 0, '上回合受过攻伤，本回合后手再挨打后用白皑不应获得 26% 护盾');
  assert.equal(b2.fighters[0].barrier ?? 0, 0, '上回合受过攻伤，不应获得 26% 护罩');
  assert.ok(b2.fighters[1].hp < 5000, '同时应正常触发 SE#2494 反打属性伤害');

  // 对照：第 1 回合未受攻伤，第 2 回合后手挨打后用白皑，应正确获得 26% 护盾/护罩
  const bNoHit1 = stepBattle(b0, [wait, wait], data);
  const bNoHit2 = stepBattle(bNoHit1, [29371, 37909], data, undefined, { meanRoll: true });
  const expectGuard = Math.floor(1200 * 0.26);
  assert.equal(bNoHit2.fighters[0].shield, expectGuard, '上回合未受攻伤，即使本回合后手挨打也应获得 26% 护盾');
  assert.equal(bNoHit2.fighters[0].barrier, expectGuard, '应同时获得 26% 护罩');
});

// ---------------------------------------------------------------------------
// SE#2498 & SE#2492: 沙海之萌芽迁至 skillEffect（未命中/封效不提前清回合；盾罩等额判定不被红伤污染）
// ---------------------------------------------------------------------------
test('4000 SE#2498: 沙海之萌芽在 skillEffect 结算断回合与未触发翻倍，被封效/未命中不提前清回合', () => {
  const wei = mkWei({ stats: { hp: 1200, atk: 200, def: 260, spAtk: 500, spDef: 260, spd: 400 } });
  const foe = mkDummy({ stats: { hp: 5000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 100 } });

  // 1) 无回合类基线伤害
  const bBase = createBattle({ seed: 12, mode: 'experimental', fighters: [wei, foe] }, data);
  const dmgBase = 5000 - stepBattle(bBase, [38420, wait], data, undefined, { meanRoll: true }).fighters[1].hp;

  // 2) 有可消回合类且对手免疫烧伤(client 2)与冻伤(client 5) -> 2 种异常均未触发 -> 当次攻击伤害 ×4
  const burnId = engineStatusFromClient(2);
  const frostId = engineStatusFromClient(5);
  const bAmp4 = createBattle({ seed: 12, mode: 'experimental', fighters: [wei, foe] }, data);
  bAmp4.fighters[1].effects.push({ id: 47, kind: 'round', turns: 3 });
  bAmp4.fighters[1].traitState ??= {};
  bAmp4.fighters[1].traitState[`wei:immune:${burnId}`] = { k: 'mark', a: 1, l: 1, p: 0, b: 0, e: 0 };
  bAmp4.fighters[1].traitState[`wei:immune:${frostId}`] = { k: 'mark', a: 1, l: 1, p: 0, b: 0, e: 0 };
  const bAmp4After = stepBattle(bAmp4, [38420, wait], data, undefined, { meanRoll: true });
  const dmgAmp4 = 5000 - bAmp4After.fighters[1].hp;
  assert.equal(bAmp4After.fighters[1].effects.some((e) => e.id === 47), false, '命中应消除对手回合类效果');
  assert.ok(dmgAmp4 >= dmgBase * 3.8 && dmgAmp4 <= dmgBase * 4.2,
    `断回合后 2 种异常均未触发应使本次伤害 ×4（基准 ${dmgBase} vs 翻倍 ${dmgAmp4}）`);

  // 3) 技能被封命中效果（disableHitEffects）时，不得提前消除对手回合类效果
  const bBlocked = createBattle({ seed: 12, mode: 'experimental', fighters: [wei, foe] }, data);
  bBlocked.fighters[0].effects.push({
    id: 9999, kind: 'turn', turns: 1, hits: 1, bind: 'self',
    spec: { op: 'disableHitEffects', attacksOnly: true },
  });
  bBlocked.fighters[1].effects.push({ id: 47, kind: 'round', turns: 3 });
  const bBlockedAfter = stepBattle(bBlocked, [38420, wait], data, undefined, { meanRoll: true });
  assert.equal(
    bBlockedAfter.fighters[1].effects.some((e) => e.id === 47),
    true,
    '技能命中效果失效时，SE#2498 不应提前消除对手回合类效果',
  );
});

test('4000 SE#2492: 沙海之萌芽在 skillEffect 判定护盾=护罩，不被攻击红伤提前打残护盾污染', () => {
  const wei = mkWei({ stats: { hp: 1200, atk: 200, def: 260, spAtk: 500, spDef: 260, spd: 400 } });
  const foe = mkDummy({ stats: { hp: 5000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 100 } });
  const b = createBattle({ seed: 13, mode: 'experimental', fighters: [wei, foe] }, data);
  b.fighters[1].shield = 300;
  b.fighters[1].barrier = 300;
  const bAfter = stepBattle(b, [38420, wait], data, undefined, { meanRoll: true });
  assert.equal(bAfter.fighters[1].shield, 0);
  assert.equal(bAfter.fighters[1].barrier, 0);
  assert.ok(bAfter.fighters[1].effects.some((e) => e.id === 2492 && e.spec?.op === 'switchBlock'), '等额消盾罩应锁切对手');
  assert.ok(bAfter.fighters[1].effects.some((e) => e.id === 2492 && e.spec?.op === 'blockStatus'), '等额消盾罩应封属对手');
});

// ---------------------------------------------------------------------------
// SE#2228: 绑对手 2 回合固定/百分比伤害减少 80%
// ---------------------------------------------------------------------------
test('4000 SE#2228: 80% 减粉绑定在对手身上，薇尔诗切走仍减免对手粉伤、对手切走即消失', () => {
  const wei = mkWei({ stats: { hp: 1200, atk: 200, def: 260, spAtk: 400, spDef: 260, spd: 500 } });
  const ally = mkDummy({ stats: { hp: 3000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 100 } });
  // 37910 含固定/百分比粉伤；改为使用确定性 300 固伤测试或直接检查 PINK_INCOMING_SCALE 与切换生命周期
  const foe1 = mkDummy({
    moveIds: [29045, 37909, 29046, 37910],
    stats: { hp: 3000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 100 },
  });
  const foe2 = mkDummy({ stats: { hp: 3000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 100 } });

  const b0 = createBattle({
    seed: 14,
    mode: 'experimental',
    teams: [[wei, ally], [foe1, foe2]],
  }, data);
  // 令护盾与护罩不等额，避免 SE#2492 触发锁切干扰下回合对手切换验证
  b0.fighters[1].shield = 100;
  b0.fighters[1].barrier = 0;
  // 第 1 回合：薇尔诗施放沙海之萌芽 -> 给对手挂 2 回合 SE#2228，回合末扣减为 1 回合
  const b1 = stepBattle(b0, [38420, wait], data, undefined, { meanRoll: true });
  const fx2228 = b1.fighters[1].effects.find((e) => e.id === 2228 && e.spec?.op === 'foePinkOutgoingReduce');
  assert.ok(fx2228 && fx2228.spec.pct === 80 && fx2228.turns === 1, 'SE#2228 应绑定在对手 c.target 上且第 1 回合末剩余 1 回合');
  assert.equal(b1.fighters[0].effects.some((e) => e.id === 2228), false, '施法者薇尔诗自身不应持有 SE#2228');

  // 第 2 回合：延长 1 回合以便验证切宠后的存活状态与实际粉伤 80% 减免
  fx2228.turns = 2;
  const b2 = stepBattle(b1, [{ type: 'switch', slot: 1 }, wait], data);
  assert.ok(
    b2.fighters[1].effects.some((e) => e.id === 2228 && e.spec?.op === 'foePinkOutgoingReduce'),
    '薇尔诗切走换队友后，对手身上的 2228 减粉仍存在',
  );
  // 验证 PINK_INCOMING_SCALE 对该对手造成的固定/百分比伤害精确减免 80%（1000 -> 200）
  assert.equal(
    applyRuleMultipliers(RULE_CHANNELS.PINK_INCOMING_SCALE, {
      fighter: b2.fighters[0],
      source: b2.fighters[1],
      channel: 'fixed',
      state: b2,
    }, 1000),
    200,
    '对手受 2228 影响时 1000 固定伤害应减免 80% 为 200',
  );
  assert.equal(
    applyRuleMultipliers(RULE_CHANNELS.PINK_INCOMING_SCALE, {
      fighter: b2.fighters[0],
      source: b2.fighters[1],
      channel: 'percent',
      state: b2,
    }, 1000),
    200,
    '对手受 2228 影响时 1000 百分比伤害应减免 80% 为 200',
  );

  // 对手主动切走换 foe2 上场 -> 2228 随 foe1 离场清除，foe2 不受 80% 减粉影响
  const b3 = stepBattle(b1, [wait, { type: 'switch', slot: 1 }], data);
  assert.equal(
    b3.fighters[1].effects.some((e) => e.id === 2228),
    false,
    '对手切走后，替补不应继承 2228 减粉',
  );
  assert.equal(
    applyRuleMultipliers(RULE_CHANNELS.PINK_INCOMING_SCALE, {
      fighter: b3.fighters[0],
      source: b3.fighters[1],
      channel: 'fixed',
      state: b3,
    }, 1000),
    1000,
    '对手替补上场后粉伤不应受原对手 2228 影响',
  );
});

// ---------------------------------------------------------------------------
// SE#1524: 自由之荣光弹弱（遵守自身锁弱、目标全 -6 视为失败不回满、成功回满）
// ---------------------------------------------------------------------------
test('4000 SE#1524: 自由之荣光反馈弱化遵守自身锁弱，目标已 -6 时仅解自身弱不回满，成功反馈回满', () => {
  const wei = mkWei({ stats: { hp: 1200, atk: 200, def: 260, spAtk: 400, spDef: 260, spd: 400 } });
  const foe = mkDummy({ stats: { hp: 5000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 100 } });

  // 1) 成功反馈 -> 回满
  const bOk = createBattle({ seed: 15, mode: 'experimental', fighters: [wei, foe] }, data);
  bOk.fighters[0].hp = 400;
  bOk.fighters[0].stages.atk = -2;
  const bOkAfter = stepBattle(bOk, [38422, wait], data, undefined, { meanRoll: true });
  assert.equal(bOkAfter.fighters[0].stages.atk, 0, '自身弱化应清除');
  assert.equal(bOkAfter.fighters[1].stages.atk, -2, '对手应受到反馈弱化');
  assert.equal(bOkAfter.fighters[0].hp, 1200, '反馈成功应恢复全部体力');

  // 2) 对手对应项已 -6 -> 反馈失败，仅解除自身弱化不回满
  const bCap = createBattle({ seed: 15, mode: 'experimental', fighters: [wei, foe] }, data);
  bCap.fighters[0].hp = 400;
  bCap.fighters[0].stages.atk = -2;
  bCap.fighters[1].stages.atk = -6;
  const bCapAfter = stepBattle(bCap, [38422, wait], data, undefined, { meanRoll: true });
  assert.equal(bCapAfter.fighters[0].stages.atk, 0, '反馈失败仍应解除自身弱化');
  assert.equal(bCapAfter.fighters[0].hp, 400, '对手已 -6 导致反馈失败时不应回满体力');

  // 3) 自身处于锁弱状态 (lockStatDown) -> 无法解除也无法反馈
  const bLock = createBattle({ seed: 15, mode: 'experimental', fighters: [wei, foe] }, data);
  bLock.fighters[0].hp = 400;
  bLock.fighters[0].stages.atk = -2;
  bLock.fighters[0].effects.push({ id: 2075, kind: 'turn', turns: 2, spec: { op: 'lockStatDown' } });
  const bLockAfter = stepBattle(bLock, [38422, wait], data, undefined, { meanRoll: true });
  assert.equal(bLockAfter.fighters[0].stages.atk, -2, '自身锁弱时 SE#1524 不应解除自身弱化');
  assert.equal(bLockAfter.fighters[1].stages.atk, 0, '自身锁弱时不应反馈给对手');
  assert.equal(bLockAfter.fighters[0].hp, 400, '自身锁弱时不应回满体力');
});

// ---------------------------------------------------------------------------
// SE#2501: 乐园之初诞技能无效重算伤害（按每 260 特攻威力翻倍）
// ---------------------------------------------------------------------------
test('4000 SE#2501: 乐园之初诞技能被无效时以 50*2^floor(spAtk/260) 威力重算伤害', () => {
  const wei = mkWei({ stats: { hp: 1200, atk: 200, def: 260, spAtk: 520, spDef: 260, spd: 400 } });
  const foe = mkDummy({ stats: { hp: 5000, atk: 200, def: 260, spAtk: 200, spDef: 260, spd: 100 } });
  const b = createBattle({ seed: 16, mode: 'experimental', fighters: [wei, foe] }, data);
  // 令对手挂 1 次攻击技能无效，触发 2501 voided 重算（spAtk=520 -> 50 * 4 = 200 威力）
  b.fighters[0].effects.push({ id: 9998, kind: 'turn', turns: 1, hits: 1, bind: 'self', spec: { op: 'blockAttack' } });
  const bAfter = stepBattle(b, [38421, wait], data, undefined, { meanRoll: true });
  assert.ok(bAfter.events.some((e) => e.text.includes('200 威力重新结算')), 'spAtk=520 应以 200 威力重新结算');
  assert.ok(bAfter.fighters[1].hp < 5000, '重算后应对目标造成实际伤害');
});
