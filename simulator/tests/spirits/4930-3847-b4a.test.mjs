import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../../data.mjs';
import { createBattle, stepBattle, cloneBattleState } from '../../engine.mjs';
import { getSpiritPlugin, RULE_CHANNELS, queryRuleAny, queryRuleMax } from '../../kernel/index.mjs';
import {
  WUXING_MARKS,
  wuxingMarkCount,
  grantWuxingMark,
  hasWuxingMark,
  hasHuotuMark,
  tickWuxingTurns,
  applyJinWuxingPpKeep,
  onStatusChanceEmperorArmor,
  checkOffFieldTargetOnField,
  onAttackDamageZeroedByDefense,
} from '../../spirits/4930-dihuangkaijia.mjs';
import {
  yanjiuCount,
  yanjiuBonusDamage,
} from '../../spirits/3847-tianxundao.mjs';

const data = loadData();
const wait = { type: 'item', item: 'pp' };

const armorCfg = (overrides = {}) => ({
  monsterId: 4930,
  soul: { mode: 'model', id: 'effectIcon:2125' },
  moveIds: [38483, 29419, 29420, 38484, 38485],
  stats: { hp: 1200, atk: 600, def: 400, spAtk: 300, spDef: 400, spd: 480 },
  ...overrides,
});

const hundiCfg = (overrides = {}) => ({
  monsterId: 3847,
  soul: { mode: 'model', id: 'effectIcon:1620' },
  moveIds: [33205, 29011, 26687, 33207, 38455],
  stats: { hp: 1200, atk: 620, def: 400, spAtk: 300, spDef: 400, spd: 460 },
  ...overrides,
});

const dummyCfg = (overrides = {}) => ({
  monsterId: 3056,
  soul: { mode: 'off' },
  moveIds: [19366, 24779, 24780, 19368],
  stats: { hp: 2000, atk: 450, def: 380, spAtk: 300, spDef: 380, spd: 300 },
  ...overrides,
});

// ============================================================================
// #4930 帝皇铠甲 (effectIcon:2125)
// ============================================================================

test('4930 plugin registration and wuxing 5-turn tick on entry & refresh (S1 / S2-1)', () => {
  const plugin = getSpiritPlugin(4930);
  assert.ok(plugin, '4930 plugin must be registered');
  assert.equal(plugin.soulId, 'effectIcon:2125');

  const b0 = createBattle({
    seed: 1,
    mode: 'experimental',
    fighters: [armorCfg(), dummyCfg()],
  }, data);

  // 登场即挂全 4 种五行印记（5 回合）并同步 _huotuActive
  assert.equal(wuxingMarkCount(b0), 4);
  assert.equal(b0.sideState[0].wuxing[WUXING_MARKS.JIN], 5);
  assert.equal(b0.sideState[0].wuxing[WUXING_MARKS.HUOTU], 5);
  assert.equal(b0.sideState[1].wuxing[WUXING_MARKS.MU], 5);
  assert.equal(b0.sideState[1].wuxing[WUXING_MARKS.SHUI], 5);
  assert.equal(b0.fighters[0]._huotuActive, true);
  assert.equal(queryRuleMax(RULE_CHANNELS.PIERCE_DAMAGE_REDUCTION, { state: b0, side: 0 }), 50);

  // 第 1 回合结束时，所有 4 种印记应正常扣减 5 -> 4（对齐实机 T144550 T23/T27）
  const b1 = stepBattle(b0, [wait, wait], data);
  assert.equal(b1.sideState[0].wuxing[WUXING_MARKS.JIN], 4);
  assert.equal(b1.sideState[0].wuxing[WUXING_MARKS.HUOTU], 4);
  assert.equal(b1.sideState[1].wuxing[WUXING_MARKS.MU], 4);
  assert.equal(b1.sideState[1].wuxing[WUXING_MARKS.SHUI], 4);

  // 再经过 4 个回合（共 5 回合），印记应全部到期清除
  let cur = b1;
  for (let r = 0; r < 4; r++) cur = stepBattle(cur, [wait, wait], data);
  assert.equal(wuxingMarkCount(cur), 0);
  assert.equal(cur.fighters[0]._huotuActive, false);

  // 刷新测试：当回合新刷新的印记在回合末同样扣减 5 -> 4
  grantWuxingMark(cur, 1, WUXING_MARKS.MU, 5);
  tickWuxingTurns(cur, null);
  assert.equal(cur.sideState[1].wuxing[WUXING_MARKS.MU], 4);
});

test('4930 S2-2: entry per-item failed-clear heal (+100 each) & per-failed-status skill block', () => {
  const b0 = createBattle({
    seed: 2,
    mode: 'experimental',
    teams: [
      [dummyCfg(), armorCfg({ stats: { hp: 1200, atk: 600, def: 400, spAtk: 300, spDef: 400, spd: 480 } })],
      [dummyCfg()],
    ],
  }, data);

  // 预置 1 种五行印记（金之肃革），使 4930 登场新增 n = 3 种
  grantWuxingMark(b0, 0, WUXING_MARKS.JIN, 3);
  // 4930 残血且无自身异常（第 3 项解自身异常必失败 -> +100 血）
  b0.teams[0][1].hp = 700;
  // 对手有可消回合类与可消强化（第 1、2 项消除成功），且免疫所有异常（3 次控场全部未触发 -> 3 回合封技）
  b0.fighters[1].effects.push(
    { id: 47, kind: 'round', turns: 3 },
    { id: 48, kind: 'turn', turns: 3, origin: 'soul', spec: { op: 'immuneStatus' } },
  );
  b0.fighters[1].stages.atk = 2;

  const b1 = stepBattle(b0, [{ type: 'switch', slot: 1 }, wait], data);
  const armor = b1.fighters[0];
  const foe = b1.fighters[1];

  // 1 项消除未成功（自身无异常）-> 恢复 100 体力（700 -> 800）
  assert.equal(armor.hp, 800, '每有 1 项消除未成功自身应恢复 100 点体力');
  // 对手强化被清除
  assert.equal(foe.stages.atk, 0, '对手强化应经 clearFoeStatUps 被清除');
  // 3 种异常均未触发 -> 对手获得 3 回合技能无效（经当回合末扣减 1 剩 2 回合）
  const blkAtk = foe.effects.find((e) => e.id === 2125 && e.spec?.op === 'blockAttack');
  const blkSts = foe.effects.find((e) => e.id === 2125 && e.spec?.op === 'blockStatus');
  assert.ok(blkAtk && blkSts, '未触发异常应按失败项数赋予对手技能无效');
  assert.equal(blkAtk.turns, 2, '3 回合技能无效经当回合末扣减后应剩 2 回合');
  assert.equal(blkSts.turns, 2);
});

test('4930 bag rules: Jin PP keep, Mu <=50% status block, Shui off-field cancel, Huotu zeroed attack', () => {
  const b0 = createBattle({
    seed: 3,
    mode: 'experimental',
    teams: [
      [dummyCfg(), armorCfg()],
      [dummyCfg()],
    ],
  }, data);

  // 4930 在场下背包时初始无印记
  assert.equal(wuxingMarkCount(b0), 0);

  // 1) 金之肃革：清 PP 触发挂 5 回合金并保留 5 PP
  const kept = applyJinWuxingPpKeep(b0, b0.fighters[0], { pp: 10 });
  assert.equal(kept, 5);
  assert.equal(hasWuxingMark(b0, 0, WUXING_MARKS.JIN), true);

  // 2) 木之伸曲：对方 <=50% 异常挂 5 回合木并阻断；>50% 不阻断
  const res50 = onStatusChanceEmperorArmor(b0, b0.fighters[1], b0.fighters[0], 50);
  assert.equal(res50.blocked, true);
  assert.equal(hasWuxingMark(b0, 1, WUXING_MARKS.MU), true);
  const res60 = onStatusChanceEmperorArmor(b0, b0.fighters[1], b0.fighters[0], 60);
  assert.equal(res60.blocked, false);

  // 3) 水之掩藏：对方场下指向在场挂 5 回合水并取消
  const cancelled = checkOffFieldTargetOnField(b0, 1, 0);
  assert.equal(cancelled, true);
  assert.equal(hasWuxingMark(b0, 1, WUXING_MARKS.SHUI), true);

  // 4) 火土之烈岩：己方攻击伤害归 0 挂 5 回合火土并开启 _huotuActive
  const triggered = onAttackDamageZeroedByDefense(b0, 0);
  assert.equal(triggered, true);
  assert.equal(hasHuotuMark(b0, 0), true);
  assert.equal(b0.fighters[0]._huotuActive, true);
});

test('4930 SE#2528: KO sets koHeal without premature same-turn pink; full-HP KO deals 0 bonus pink; damaged KO deals heal-based pink', () => {
  // Case A: 4930 残血击杀 -> 击杀回合不挂 outgoingBonusPinkFromHeal；下回合初满血并使下次攻击附实际回血量百分比伤害
  const b0 = createBattle({
    seed: 5,
    mode: 'experimental',
    teams: [
      [armorCfg()],
      [dummyCfg({ stats: { hp: 100, atk: 300, def: 200, spAtk: 200, spDef: 200, spd: 100 } }), dummyCfg()],
    ],
  }, data);
  b0.fighters[0].hp = 800; // 缺血 400
  const b1 = stepBattle(b0, [38485, wait], data, undefined, { meanRoll: true });

  assert.equal(b1.teams[1][0].hp, 0, '对手首发应被第五击杀');
  assert.equal(b1.fighters[0].traitState?.['armor:koHeal']?.a, 1, '击杀后应登记 armor:koHeal');
  assert.equal(
    b1.fighters[0].effects.some((e) => e.spec?.op === 'outgoingBonusPinkFromHeal'),
    false,
    '击杀当回合不应提前附着 outgoingBonusPinkFromHeal',
  );

  // 对手被迫换上第 2 只（先完成 switch 阶段，再进下回合触发 turnStart 回血 400 并攻击附恢复量 100% 百分比伤害）
  const b1Sw = stepBattle(b1, [wait, { type: 'switch', slot: 1 }], data, undefined, { meanRoll: true });
  const b2 = stepBattle(b1Sw, [38483, wait], data, undefined, { meanRoll: true });
  assert.equal(b2.fighters[0].hp, 1200, '下回合开始应回满血 (+400)');
  assert.equal(b2.fighters[0].traitState?.['armor:lastHeal']?.n, 400);
  assert.ok(
    b2.events.some((e) => e.text.includes('恢复量 100% 的百分比伤害')),
    '下回合攻击后应基于实际恢复量 400 结算百分比伤害',
  );

  // Case B: 满血击杀 (gained === 0) -> 下回合初不产生虚假 maxHp 粉伤
  const full0 = createBattle({
    seed: 5,
    mode: 'experimental',
    teams: [
      [armorCfg()],
      [dummyCfg({ stats: { hp: 100, atk: 300, def: 200, spAtk: 200, spDef: 200, spd: 100 } }), dummyCfg()],
    ],
  }, data);
  const full1 = stepBattle(full0, [38485, wait], data, undefined, { meanRoll: true });
  const full1Sw = stepBattle(full1, [wait, { type: 'switch', slot: 1 }], data, undefined, { meanRoll: true });
  const full2 = stepBattle(full1Sw, [38483, wait], data, undefined, { meanRoll: true });
  assert.equal(full2.fighters[0].traitState?.['armor:lastHeal']?.n, 0);
  assert.equal(
    full2.events.some((e) => e.text.includes('恢复量 100% 的百分比伤害')),
    false,
    '满血击杀实际恢复量为 0 时不应退化为 maxHp 强行打粉',
  );
});

test('4930 SE#2530 runs in skillEffect before attack damage (weakness boosts same hit)', () => {
  const mk = (immune) => {
    const b = createBattle({
      seed: 11,
      mode: 'experimental',
      fighters: [armorCfg({ soul: { mode: 'off' } }), dummyCfg()],
    }, data);
    if (immune) {
      b.fighters[1].effects.push({ id: 48, kind: 'turn', turns: 2, origin: 'soul', spec: { op: 'immuneStatus' } });
    }
    return stepBattle(b, [38483, wait], data, undefined, { meanRoll: true });
  };
  const withWeak = mk(false);
  const withoutWeak = mk(true);
  const dmgWithWeak = withWeak.fighters[0]._thisRoundAttackDmgDealt;
  const dmgWithoutWeak = withoutWeak.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(
    dmgWithWeak > dmgWithoutWeak,
    `SE#2530 衰弱位于 skillEffect 应增幅本发乾坤极光伤害 (${dmgWithWeak} vs ${dmgWithoutWeak})`,
  );
});

// ============================================================================
// #3847 魂帝·天循道 (effectIcon:1620)
// ============================================================================

test('3847 plugin registration, ALLOW_KO_AFTER_HIT, and lethal >300 counter', () => {
  const plugin = getSpiritPlugin(3847);
  assert.ok(plugin, '3847 plugin must be registered');
  assert.equal(plugin.soulId, 'effectIcon:1620');
  assert.equal(
    queryRuleAny(RULE_CHANNELS.ALLOW_KO_AFTER_HIT, { target: { monsterId: 3847 }, dealt: 500 }),
    true,
  );
  assert.equal(
    queryRuleAny(RULE_CHANNELS.ALLOW_KO_AFTER_HIT, { target: { monsterId: 3847 }, dealt: 0 }),
    false,
  );

  // 魂帝残血被 >300 高红直接击杀时，仍完整触发断回合 + 100% 百分比弹伤 + 疲惫
  const b0 = createBattle({
    seed: 7,
    mode: 'experimental',
    fighters: [
      hundiCfg({ stats: { hp: 1200, atk: 500, def: 200, spAtk: 200, spDef: 200, spd: 100 } }),
      dummyCfg({ stats: { hp: 2000, atk: 900, def: 380, spAtk: 300, spDef: 380, spd: 600 } }),
    ],
  }, data);
  b0.fighters[0].hp = 350;
  b0.fighters[1].effects.push({ id: 47, kind: 'round', turns: 3 });

  const b1 = stepBattle(b0, [wait, 19368], data, undefined, { meanRoll: true });
  assert.equal(b1.fighters[0].hp, 0, '魂帝应被击杀');
  assert.equal(b1.fighters[1].effects.some((e) => e.id === 47), false, '死前反制应消除对手回合类效果');
  assert.ok(b1.fighters[1].hp < 2000, '死前反制应反弹百分比伤害');
  assert.ok(b1.fighters[1].statuses.some((s) => s.id === 6), '死前反制应令对手疲惫');
});

test('3847 S2-2: opponent attack miss/evade (0 dmg < 300) triggers next-round priority +1 and +100% outgoing amp', () => {
  const b0 = createBattle({
    seed: 13,
    mode: 'experimental',
    fighters: [
      hundiCfg(),
      dummyCfg({ stats: { hp: 2000, atk: 500, def: 380, spAtk: 300, spDef: 380, spd: 600 } }),
    ],
  }, data);
  // 赋予 100% 闪避使对手攻击必然未命中
  b0.fighters[0].effects.push({ id: 1427, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: { op: 'evade', dodge: 100, category: null } });

  const b1 = stepBattle(b0, [wait, 19366], data);
  assert.equal(b1.fighters[0].hp, 1200, '攻击应被闪避');
  assert.equal(
    b1.fighters[0].traitState?.['hundi:lowHitBoost']?.b,
    b1.round + 1,
    '对手攻击闪避/未命中 (0 < 300) 应触发下回合 hundi:lowHitBoost',
  );
});

test('3847 SE#2284: extraAction damage bypasses 35% pink resist, fires while controlled, and aborts when type strip is blocked', () => {
  // 1) 双系对手（3711 圣光莫妮卡 / 4903 等，这里用 3711 圣灵·光双系）免疫异常 -> 剥系 +100 咽咎增益，咒骸魂契当回合造成 350（不吃 35% 固伤抗）
  const monicaCfg = {
    monsterId: 3711,
    soul: { mode: 'off' },
    moveIds: [38317, 29299, 26358, 38318],
    stats: { hp: 2000, atk: 400, def: 380, spAtk: 400, spDef: 380, spd: 200 },
    resistance: { fixedPct: 35, percentPct: 35 },
  };
  const b0 = createBattle({
    seed: 17,
    mode: 'experimental',
    fighters: [hundiCfg(), monicaCfg],
  }, data);
  // 开战自带 1 具咽咎尸骸
  assert.equal(yanjiuCount(b0.fighters[0]), 1);
  // 对手全免控确保 2 个控制异常均未触发，蓄能 4 次咒骸魂契
  b0.fighters[1].effects.push({ id: 48, kind: 'turn', turns: 5, origin: 'soul', spec: { op: 'immuneStatus' } });

  // T1 施放天道宁论 (29011)：SE#2284 剥双系（咽咎 +100）并当回合 extraAction 打出 350（不吃 35% 固伤抗）
  // 屏蔽 1647 吸血以便精准校验 2284 伤害（通过让对手免疫百分比伤害或直接核对事件文本中的咒骸魂契伤害值）
  const b1 = stepBattle(b0, [29011, wait], data);
  assert.equal(b1.fighters[1].type, 8, '对手系别应被剥离为普通系 (8)');
  assert.equal(yanjiuBonusDamage(b1.fighters[0]), 100, '剥双系应累加 +100 咒骸魂契伤害');
  const zhouhaiLog1 = b1.events.find((e) => e.text.includes('咒骸魂契，附加'));
  assert.ok(zhouhaiLog1 && zhouhaiLog1.text.includes('附加 350 点伤害'), `首回合咒骸魂契应不吃 35% 粉抗打出 350，实际: ${zhouhaiLog1?.text}`);

  // T2 令魂帝陷入睡眠（受控无法出招），选择技能后 extraAction 仍应触发咒骸魂契 350 伤害！
  b1.fighters[0].statuses.push({ id: 8, turns: 2 }); // 睡眠
  const hpBeforeT2 = b1.fighters[1].hp;
  const b2 = stepBattle(b1, [33205, wait], data);
  const zhouhaiLog2 = b2.events.find((e) => e.text.includes('咒骸魂契，附加'));
  assert.ok(zhouhaiLog2 && zhouhaiLog2.text.includes('附加 350 点伤害'), `魂帝受控时仍应触发额外行动咒骸魂契 350，实际: ${zhouhaiLog2?.text}`);
  assert.equal(hpBeforeT2 - b2.fighters[1].hp, 350);

  // 2) 对手背包携带镇世神岳·玄武 (4995) 阻断剥系 -> stripRes.blocked === true，不计入咽咎增益、不蓄能咒骸魂契
  const xuanwuCfg = {
    monsterId: 4995,
    soul: { mode: 'model', id: 'effectIcon:2144' },
    moveIds: [38548, 29463, 29464, 38549, 38550],
    stats: { hp: 1500, atk: 400, def: 500, spAtk: 400, spDef: 500, spd: 200 },
  };
  const bx0 = createBattle({
    seed: 19,
    mode: 'experimental',
    teams: [
      [hundiCfg()],
      [monicaCfg, xuanwuCfg],
    ],
  }, data);
  bx0.fighters[1].effects.push({ id: 48, kind: 'turn', turns: 5, origin: 'soul', spec: { op: 'immuneStatus' } });
  const bx1 = stepBattle(bx0, [29011, wait], data);
  assert.notEqual(bx1.fighters[1].type, 8, '玄武在包应阻止剥离系别');
  assert.equal(yanjiuBonusDamage(bx1.fighters[0]), 0, '剥系被阻止时不应误记咽咎增益');
  assert.equal(bx1.fighters[0].traitState?.['hundi:zhouhai'], undefined, '剥系被阻止时不应蓄能咒骸魂契');
});

test('3847 SE#2526 & state.stay: yanjiu persists across switch-out while stay keys clear, plus lethal +50 & 6-status instant kill', () => {
  const b0 = createBattle({
    seed: 23,
    mode: 'experimental',
    teams: [
      [hundiCfg(), dummyCfg()],
      [dummyCfg(), dummyCfg()],
    ],
  }, data);

  assert.equal(yanjiuCount(b0.fighters[0]), 1, '开战自动召唤 1 具咽咎尸骸');
  b0.fighters[0].traitState['yanjiu:bonusDmg'] = { k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 100 };
  b0.fighters[0].traitState['hundi:zhouhai'] = { k: 'counter', a: 1, p: 0, l: 0, b: 1, e: 0, n: 2, base: 250, types: [1], idx: 0 };
  b0.fighters[0].traitState['hundi:lowHitBoost'] = { k: 'mark', a: 1, p: 0, l: 0, b: 2, e: 0 };

  // 主动下场：咽咎相关保留，stay 键自动清除；cloneBattleState 保持确定性
  const cloned = cloneBattleState(b0);
  const b1 = stepBattle(b0, [{ type: 'switch', slot: 1 }, wait], data);
  const b1Clone = stepBattle(cloned, [{ type: 'switch', slot: 1 }, wait], data);
  const benched = b1.teams[0][0];

  assert.equal(yanjiuCount(benched), 1, 'counter:yanjiu 下场保留');
  assert.equal(yanjiuBonusDamage(benched), 100, 'yanjiu:bonusDmg 下场保留');
  assert.equal(benched.traitState['hundi:zhouhai'], undefined, 'hundi:zhouhai 下场清空');
  assert.equal(benched.traitState['hundi:lowHitBoost'], undefined, 'hundi:lowHitBoost 下场清空');
  assert.deepEqual(b1.teams[0][0].traitState, b1Clone.teams[0][0].traitState);

  // 6 异常秒杀：对手挂满 6 种不同异常，魂帝行动结束后消耗 1 具咽咎尸骸秒杀对手并触发致死六维 +50
  const bk0 = createBattle({
    seed: 29,
    mode: 'experimental',
    fighters: [hundiCfg(), dummyCfg({ stats: { hp: 5000, atk: 450, def: 500, spAtk: 300, spDef: 500, spd: 300 } })],
  }, data);
  // 额外召唤 1 具咽咎尸骸（共 2 具），消耗 1 具触发 6 异常秒杀后仍保留 1 具以响应致死 +50
  bk0.fighters[0].traitState['counter:yanjiu'].n = 2;
  const baseMaxHp = bk0.fighters[0].maxHp;
  const baseAtk = bk0.fighters[0].stats.atk;
  bk0.fighters[1].statuses.push(
    { id: 1, turns: 3 },
    { id: 2, turns: 3 },
    { id: 3, turns: 3 },
    { id: 4, turns: 3 },
    { id: 10, turns: 3 },
    { id: 12, turns: 3 },
  );
  const bk1 = stepBattle(bk0, [38455, wait], data);
  assert.equal(bk1.fighters[1].hp, 0, '对手 6 异常应被咽咎尸骸秒杀');
  assert.equal(yanjiuCount(bk1.fighters[0]), 1, '秒杀应消耗 1 具咽咎尸骸 (2 -> 1)');
  assert.equal(bk1.fighters[0].maxHp, baseMaxHp + 50, '致死伤害应令最大体力 +50');
  assert.equal(bk1.fighters[0].stats.atk, baseAtk + 50, '致死伤害应令攻击面板 +50');
});
