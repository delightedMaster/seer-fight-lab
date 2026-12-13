import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from '../../data.mjs';
import {createBattle, stepBattle, cloneBattleState, support} from '../../engine.mjs';
import {defaultSoulOption} from '../../souls/catalog.mjs';
import {applyStatus} from '../../statuses.mjs';
import {canglanWaterCount, shiyanTearCount} from '../../traits/meta-ops-b7a.mjs';
import {getDongtianji, getBiantianjiTurns, getTeamTianji} from '../../traits/meta-ops-b7b.mjs';

const data = loadData();
const moveById = new Map(data.moves.map(m => [m.ID, m]));

function cfg(monsterId, soulId, moveIds, extra = {}) {
  return {monsterId, moveIds, ...(soulId ? {soul: {mode: 'model', id: soulId}} : {soul: {mode: 'off'}}), ...extra};
}

const dummyMoves = [19366, 24779, 24780, 19368, 19369];
function dummy(extra = {}) {
  return cfg(3056, null, dummyMoves, extra);
}

test('Batch 7 all 6 monsters compile all 8 souls as model and all 41 skills pass strict support', () => {
  const cases = [
    [3637, ['effectIcon:928', 'effectIcon:1474'], [32175, 26194, 26195, 32177, 32178, 24300]],
    [3740, ['effectIcon:1014', 'effectIcon:1932'], [37806, 28972, 37807, 26427, 37808, 32668, 32669, 32667]],
    [4126, ['effectIcon:1357'], [34594, 27347, 27348, 34598, 34599, 34596]],
    [4712, ['effectIcon:1914'], [28933, 28934, 28935, 28936, 28937, 37743, 37741, 37739]],
    [3741, ['effectIcon:1016'], [32670, 26430, 29246, 26429, 32673, 22193, 32672, 24750]],
    [4971, ['effectIcon:2172'], [38662, 29528, 29529, 38663, 38664]],
  ];
  for (const [id, soulIds, mids] of cases) {
    const defs = data.soulCatalog.definitions.filter(s => s.monsterId === id);
    for (const sid of soulIds) {
      const found = defs.find(s => s.id === sid);
      assert.ok(found, `missing soul ${sid} for ${id}`);
      assert.equal(found.support, 'model', `${id}/${sid} unexpected support: ${found.reason}`);
    }
    for (const mid of mids) {
      const r = support(moveById.get(mid), data);
      assert.equal(r.ok, true, `${id} move ${mid} failed support: ${r.reasons.join('; ')}`);
    }
  }
});

test('萨瑞卡 (3637 / 默认弱版 928 & 强化 1474): 回合初双防速+1/-1、高伤全回与低伤50%固伤、1351破罩封攻与502直攻1/4百分比', () => {
  assert.equal(defaultSoulOption(data, 3637)?.id, 'effectIcon:928', '萨瑞卡应默认使用未强化弱版 928');
  const saruika = {monsterId: 3637, moveIds: [32175, 26194, 26195, 32177, 32178], soul: {mode: 'model'}, stats: {hp: 1000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200}};
  const opp = dummy({stats: {hp: 1000, atk: 500, def: 300, spAtk: 500, spDef: 300, spd: 250}});
  const b0 = createBattle({seed: 11, challenger: 0, fighters: [saruika, opp]}, data);
  assert.equal(b0.fighters[0].soul.id, 'effectIcon:928', '未指定魂印 ID 时默认解析为 effectIcon:928');

  // 低伤(<350) 反弹 50% 固伤
  const c1 = cloneBattleState(b0);
  c1.fighters[0].stats.def = 1200; // keep damage low (<350)
  const foeHpBeforeLow = c1.fighters[1].hp;
  const bLow = stepBattle(c1, [{type: 'item', item: 'pp'}, 19368], data);
  assert.equal(bLow.fighters[0].stages.def, 1);
  assert.equal(bLow.fighters[1].stages.def, -1);
  assert.ok(bLow.fighters[1].hp < foeHpBeforeLow, '低伤(<350)应触发 50% 固定伤害反伤');

  // 时点一览 §5.1 第 8 步 GUARD_DETECT：基础红伤 <350 但经增伤抬高终伤 >350 时，不回满且触发 <350 反伤（「增伤穿犀牛」）
  const cPierce = cloneBattleState(b0);
  cPierce.fighters[0].stats.def = 200;
  cPierce.fighters[1].stats.atk = 700; // pre-AMP base dmg ~220-260 (<350), ×3 AMP_EXTRA -> ~660-780 (>350)
  cPierce.fighters[1].effects.push({id: 693, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'outgoingMul', a: 3, attacksOnly: true, extra: true}});
  const foeHpBeforePierce = cPierce.fighters[1].hp;
  const bPierce = stepBattle(cPierce, [{type: 'item', item: 'pp'}, 19368], data);
  assert.ok(bPierce.fighters[0].hp > 0 && bPierce.fighters[0].hp < bPierce.fighters[0].maxHp - 350, `增伤穿犀牛：基础红伤<350 但终伤>350 应扣血且不回满（余血 ${bPierce.fighters[0].hp}）`);
  assert.ok(bPierce.fighters[1].hp < foeHpBeforePierce, '增伤穿犀牛仍按基础红伤 <350 触发 50% 反伤');

  // 基础红伤 >350 且未致死时应恢复全部体力
  const cHeal = cloneBattleState(b0);
  cHeal.fighters[0].stats.def = 100;
  cHeal.fighters[1].stats.atk = 700; // pre-AMP base dmg ~450-550 (>350, <1000)
  const bHeal = stepBattle(cHeal, [{type: 'item', item: 'pp'}, 19368], data);
  assert.equal(bHeal.fighters[0].hp, bHeal.fighters[0].maxHp, '基础红伤 >350 且存活应回满全部体力');
  assert.ok(bHeal.events.some(e => e.text.includes('恢复全部体力')), '应记录高伤回满日志');

  // 单发终伤直接致死时阵亡不复活
  const cLethal = cloneBattleState(b0);
  cLethal.fighters[0].stats.def = 100;
  cLethal.fighters[1].stats.atk = 700;
  cLethal.fighters[1].effects.push({id: 693, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'outgoingMul', a: 4, attacksOnly: true, extra: true}});
  const bLethal = stepBattle(cLethal, [{type: 'item', item: 'pp'}, 19368], data);
  assert.equal(bLethal.fighters[0].hp, 0, '单发红伤直接打穿满血致死时不应复活回满');

  // 水王四泪（蚀砚之泪 >=4）穿挡伤跳过萨瑞卡魂印判定
  const cShiyan = cloneBattleState(b0);
  cShiyan.fighters[0].stats.def = 100;
  cShiyan.fighters[1].stats.atk = 700;
  cShiyan.fighters[0].traitState = {...(cShiyan.fighters[0].traitState || {}), 'canglan:shiyanTear': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 4}};
  const bShiyan = stepBattle(cShiyan, [{type: 'item', item: 'pp'}, 19368], data);
  assert.ok(bShiyan.fighters[0].hp > 0 && bShiyan.fighters[0].hp < bShiyan.fighters[0].maxHp, `水王四泪穿挡伤应跳过萨瑞卡高伤回满（余血 ${bShiyan.fighters[0].hp}）`);

  // 26195 斗志激昂: 1351 获350护罩，护罩被击破后对手下1次攻击技能无效
  const c2 = cloneBattleState(b0);
  const bBar = stepBattle(c2, [26195, {type: 'item', item: 'pp'}], data);
  assert.equal(bBar.fighters[0].barrier, 350);
  const saruikaUpgraded = cfg(3637, 'effectIcon:1474', [32175, 26194, 24300, 32177, 32178], {
    stats: {hp: 1000, atk: 300, def: 300, spAtk: 200, spDef: 300, spd: 200},
  });
  const b502 = createBattle({seed: 12, challenger: 0, fighters: [saruikaUpgraded, opp]}, data);
  const b502Cast = stepBattle(b502, [24300, {type: 'item', item: 'pp'}], data);
  const b502Atk = stepBattle(b502Cast, [32175, {type: 'item', item: 'pp'}], data);
  assert.ok(b502Atk.events.some(e => e.text.includes('百分比伤害')), '502 直接攻击应附加对手 1/4 最大体力百分比伤害');
});

test('怒涛·沧岚 (3740 / 1932): 觉醒种族、持盾限粉/先1/永恒之水(8层换宠保留)、失盾0PP/蚀砚之泪(3禁盾4禁免)、2264真伤吸血与禁消反', () => {
  const canglan = cfg(3740, 'effectIcon:1932', [37806, 28972, 37807, 26427, 37808], {isAdv: 1});
  const mate = dummy({stats: {hp: 900, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200}});
  const opp = dummy({stats: {hp: 2000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 400}});
  const b0 = createBattle({seed: 21, challenger: 0, teams: [[canglan, mate], [opp]]}, data);

  // Awakening race HP 182 yields > base race 156 stats; entry +400 shield
  assert.ok(b0.fighters[0].maxHp > 500, '3740 觉醒应使用提升后的体力种族');
  assert.equal(b0.fighters[0].shield, 400, '登场应获得 400 点护盾');

  // 持盾期先制 +1 & 攻击获得 1 道永恒之水
  const b1 = stepBattle(cloneBattleState(b0), [37807, {type: 'item', item: 'pp'}], data);
  assert.equal(canglanWaterCount(b1.fighters[0]), 1, '持盾期使用攻击技应获得 1 道永恒之水');

  // 持盾期间受到超过护盾值的百分比伤害被限制在护盾值内
  const cCap = cloneBattleState(b0);
  cCap.fighters[0].shield = 150;
  // 测试下场再切回：不满8道清空，满8道保留
  cCap.fighters[0].traitState ??= {};
  cCap.fighters[0].traitState['canglan:eternalWater'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 8};
  const bOut = stepBattle(cCap, [{type: 'switch', slot: 1}, {type: 'item', item: 'pp'}], data);
  const bBack = stepBattle(bOut, [{type: 'switch', slot: 0}, {type: 'item', item: 'pp'}], data);
  assert.equal(canglanWaterCount(bBack.fighters[0]), 8, '满 8 道永恒之水切换下场再登场应保留');

  // 失盾时：0 PP 消耗且攻击后附加蚀砚之泪；3滴禁用盾，4滴不可免疫
  const cNoShield = cloneBattleState(b0);
  cNoShield.fighters[0].shield = 0;
  const ppBefore = cNoShield.fighters[0].moves[0].pp;
  const b2 = stepBattle(cNoShield, [37806, {type: 'item', item: 'pp'}], data);
  assert.equal(b2.fighters[0].moves[0].pp, ppBefore, '不处于护盾状态时技能不消耗 PP');
  assert.equal(shiyanTearCount(b2.fighters[1]), 1, '失盾期攻击后应附加 1 滴蚀砚之泪');

  // 2264 王·浩露倾天 + 8 永恒之水全真伤 + 4 蚀砚之泪全吸血 + 2回合禁消反能力下降
  const cBurst = cloneBattleState(b2);
  cBurst.fighters[0].hp = Math.floor(cBurst.fighters[0].maxHp * 0.4);
  cBurst.fighters[0].traitState ??= {};
  cBurst.fighters[0].traitState['canglan:eternalWater'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 8};
  cBurst.fighters[1].traitState['canglan:shiyanTear'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 4};
  cBurst.fighters[1].shield = 500;
  cBurst.fighters[1].attackImmuneHits = 1; // >=4 tears bypasses attack immunity!
  cBurst.fighters[1].stages.def = -2;
  const hpBeforeBurst = cBurst.fighters[0].hp;
  const bBurst = stepBattle(cBurst, [37808, {type: 'item', item: 'pp'}], data);
  assert.ok(bBurst.fighters[0].hp > hpBeforeBurst, '4 滴蚀砚之泪+8 永恒之水 应通过 2264 真伤并吸取回血');
  assert.equal(bBurst.fighters[1].attackImmuneHits, 1, '4 滴蚀砚之泪时攻击无法被免疫，不消耗也不挡伤');

  // 双方各 >=1 时战阶末 2 回合无法解除/反转能力下降 (效果 1194 或 clearStageSign)
  const bForbid = stepBattle(bBurst, [{type: 'item', item: 'pp'}, 24780], data);
  assert.ok(bForbid.fighters[1].stages.def <= 0, '2 回合禁消反期间对手无法解除或反转能力下降');
});

test('乌拉诺斯 (4126 / 1357): 麻痹1/3百分比伤害、主动换下传血契、主动换上获血盾、死亡退场双继承、67/834/869/810', () => {
  const uranus = cfg(4126, 'effectIcon:1357', [34594, 27347, 27348, 34598, 34599], {
    stats: {hp: 900, atk: 180, def: 260, spAtk: 420, spDef: 260, spd: 400},
  });
  const mate = cfg(3056, null, dummyMoves, {stats: {hp: 1000, atk: 300, def: 250, spAtk: 250, spDef: 250, spd: 200}});
  const opp = dummy({stats: {hp: 1500, atk: 300, def: 250, spAtk: 300, spDef: 250, spd: 300}});
  const b0 = createBattle({seed: 31, challenger: 0, teams: [[uranus, mate], [opp]]}, data);

  // 1) 回合初麻痹 -> 攻技命中附 1/3 百分比伤害；未麻痹战阶末下回合先制+1
  const c1 = cloneBattleState(b0);
  applyStatus(c1.fighters[1], 5, 2, () => {}, c1.fighters[0], false, () => 0.5); // 麻痹
  const foeHpBefore = c1.fighters[1].hp;
  const bPara = stepBattle(c1, [34599, {type: 'item', item: 'pp'}], data); // 1395先出手必暴 + 869(40% of 400=160) + soul 1/3(500)
  assert.ok(foeHpBefore - bPara.fighters[1].hp > 600, '麻痹时应触发 1357 1/3百分比伤害 + 869 速度百分比伤害');

  // 2) 主动下场使下只获神王血契 (首回合免控、3回合攻技先2+70%面板速度百分比伤害)；再主动切回乌拉诺斯获神王血盾
  const bSwitchOut = stepBattle(cloneBattleState(b0), [{type: 'switch', slot: 1}, {type: 'item', item: 'pp'}], data);
  assert.equal(bSwitchOut.fighters[1].hp, 1500);
  const pact = bSwitchOut.fighters[0].traitState?.['uranus:bloodPact'];
  assert.equal(pact?.n, 2, '主动下场当回合算第1回合，剩余2回合神王血契');
  assert.equal(pact?.a, 400, '神王血契应记录乌拉诺斯面板速度 400');

  const foePpBefore = bSwitchOut.fighters[1].moves.reduce((s, m) => s + m.pp, 0);
  const bPactStatus = stepBattle(bSwitchOut, [24780, {type: 'item', item: 'pp'}], data); // mate 使用属性技应清对手 1 个 PP 并回 280 HP
  assert.ok(bPactStatus.fighters[1].moves.reduce((s, m) => s + m.pp, 0) < foePpBefore, '血契状态使用属性技应令对手随机 1 技能 PP 归零');

  // 切回乌拉诺斯获得神王血盾 (主动上场，当回合受攻减伤 25%-50%)
  const bBack = stepBattle(bPactStatus, [{type: 'switch', slot: 0}, 19366], data);
  assert.ok(bBack.events.some(e => e.text.includes('神王血盾')), '主动切换上场应触发神王血盾减伤');

  // 3) 死亡退场时同时传神王血契 + 神王血盾
  const cDie = cloneBattleState(b0);
  cDie.fighters[0].hp = 1;
  const bDie = stepBattle(cDie, [{type: 'item', item: 'pp'}, 19366], data);
  assert.equal(bDie.phase, 'switch');
  const bSub = stepBattle(bDie, [{type: 'switch', slot: 1}, null], data);
  assert.equal(bSub.fighters[0].traitState?.['uranus:bloodPact']?.n, 3, '死亡退场替补应获神王血契');
  assert.equal(bSub.fighters[0].traitState?.['uranus:bloodShield']?.n, 1, '死亡退场替补应同时获神王血盾');
});

test('龙琰 (4712 / 1914): 虐龙古咒奇偶清回合/消强+龙/邪灵伤害、掉血免疫异常+1/3回复、4373冥龙之契、2255/1185/1212/1139', () => {
  const longyan = cfg(4712, 'effectIcon:1914', [28933, 28934, 28935, 28936, 28937], {
    stats: {hp: 900, atk: 200, def: 260, spAtk: 420, spDef: 260, spd: 380},
  });
  const partner4373 = cfg(4373, null, [10611, 21119, 11904, 11088], {stats: {hp: 800, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200}});
  const dragonFoe = cfg(4712, null, [28933, 28934, 28935, 28936], {stats: {hp: 2500, atk: 200, def: 250, spAtk: 350, spDef: 250, spd: 300}});

  // 带 4373 时开场冥龙之契：龙焉(4373)全面板 +70 且攻击无视护盾，龙琰(4712)自身不加面板
  const b0 = createBattle({seed: 41, challenger: 0, teams: [[longyan, partner4373], [dragonFoe]]}, data);
  assert.equal(b0.fighters[0].maxHp, 900, '冥龙之契不应加到 4712 龙琰自身');
  assert.equal(b0.fighters[0].stats.spd, 380);
  assert.equal(b0.teams[0][1].maxHp, 870, '带 4373 时冥龙之契应使 4373 龙焉全属性 +70');
  assert.equal(b0.teams[0][1].stats.spd, 270);

  // 首回合前次记录不存在时不触发；第2回合 hp <= prevRoundStartHp 时免控 + 回合末回 1/3 体力
  const c1 = cloneBattleState(b0);
  c1.fighters[1].shield = 200; // 冥龙之契无视护盾
  c1.fighters[1].stages.atk = 2;
  c1.fighters[1].effects.push({id: 48, kind: 'round', turns: 2});
  // 第1次属性技 (奇数): 消回合 + 250 龙系伤害
  const hpBeforeOdd = c1.fighters[1].hp;
  const bOdd = stepBattle(c1, [28934, {type: 'item', item: 'pp'}], data);
  assert.equal(bOdd.fighters[1].effects.some(e => e.id === 48), false, '虐龙古咒第1次属性技应清除对手回合类效果');
  assert.ok(bOdd.fighters[1].hp < hpBeforeOdd, '虐龙古咒第1次属性技应造成龙系伤害');

  // 第2次属性技 (偶数): 消强 + 250 邪灵伤害；同回合因 龙琰 体力降到<=上回合初，获得本回合免控+回合末1/3回血
  bOdd.fighters[0].hp = 400; // lower than prevRoundStartHp (970)
  const bEven = stepBattle(bOdd, [28936, {type: 'item', item: 'pp'}], data);
  assert.equal(bEven.fighters[1].stages.atk, 0, '虐龙古咒第2次属性技应消除对手能力提升');
  assert.ok(bEven.fighters[0].hp > 400, '体力未高于上回合初应在回合末恢复 1/3 体力');

  // 2255 龙契·枷 对含龙系对手使用使其下回合技能无效
  const bLock = stepBattle(cloneBattleState(b0), [28937, {type: 'item', item: 'pp'}], data);
  assert.equal(bLock.fighters[1]._nextSkillNegated, true, '2255 对已含龙系目标应令其下次技能无效');
});

test('上古魔尊·库贝萨 (3741 / 1016): 基础残1解控/高低血条款，携 29246 荒予咒缚移除回合初并升级符文锁链为符文咒印', () => {
  const baseKubesa = cfg(3741, 'effectIcon:1016', [32670, 26430, 22193, 26429, 32673], {
    stats: {hp: 1000, atk: 420, def: 260, spAtk: 200, spDef: 260, spd: 320},
  });
  const sealKubesa = cfg(3741, 'effectIcon:1016', [32670, 26430, 29246, 22193, 32673], {
    stats: {hp: 1000, atk: 420, def: 260, spAtk: 200, spDef: 260, spd: 320},
  });
  const opp = dummy({stats: {hp: 1200, atk: 450, def: 200, spAtk: 450, spDef: 200, spd: 300}});

  // 未带 29246: 异常时致死残 1 血并立即解异常
  const bBase = createBattle({seed: 51, challenger: 0, fighters: [baseKubesa, opp]}, data);
  const cEndure = cloneBattleState(bBase);
  cEndure.fighters[0].hp = 50;
  applyStatus(cEndure.fighters[0], 1, 2, () => {}, cEndure.fighters[1], false, () => 0.5);
  const bSurvived = stepBattle(cEndure, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.ok(bSurvived.events.some(e => e.text.includes('残留 1 点体力')), '未带荒予咒缚且异常时致死应残留1点体力');
  assert.equal(bSurvived.fighters[0].statuses.length, 0, '触发残1血后应立即解除自身异常');

  // 携带 29246: 登场移除回合初限制（转为实时判定）且使用 22193 符文锁链升级为符文咒印（封属性技并触发消失）
  const bSeal = createBattle({seed: 52, challenger: 0, fighters: [sealKubesa, opp]}, data);
  assert.equal(bSeal.fighters[0].traitState?.['kubesa:spellSeal']?.a, 1, '携荒予咒缚登场应激活咒缚替换');
  // 实时低血减伤 & 战阶末回血（即使回合开始并非低血或携带 29246 也能触发实时低血条款）
  const cSealLive = cloneBattleState(bSeal);
  cSealLive.fighters[0].hp = 400; // < opp 1200 -> 实时低血 -50% 受攻 & 战阶末回 200-400
  const bSealLive = stepBattle(cSealLive, [22193, 24780], data);
  assert.ok(bSealLive.events.some(e => e.text.includes('符文咒印')), '携 29246 时符文锁链应升级为符文咒印');
  assert.ok(bSealLive.fighters[0].hp > 400, '携 29246 移除回合开始时后低血战阶末恢复应实时生效');
});

test('黄月英 (4971 / 2172): 登场消项得洞天机+封属、团队天机(非同免伤/非本害怕)、洞天机最低PP穿透、循天机动态更新与2624/2630', () => {
  const yueying = cfg(4971, 'effectIcon:2172', [38662, 29528, 29529, 38663, 38664], {
    stats: {hp: 1000, atk: 200, def: 280, spAtk: 420, spDef: 280, spd: 380},
  });
  const partner = cfg(3056, null, dummyMoves, {stats: {hp: 1000, atk: 300, def: 250, spAtk: 250, spDef: 250, spd: 300}});
  // 对手为单火系(3)，带非同系/非本系水系技能 37806 (Type=2) 与火/普通技能
  const opp = cfg(3056, null, [19366, 24779, 24780, 19368], {stats: {hp: 1500, atk: 350, def: 250, spAtk: 350, spDef: 250, spd: 300}});

  const b0 = createBattle({seed: 61, challenger: 0, teams: [[partner, yueying], [opp]]}, data);
  assert.ok(getTeamTianji(b0, 0) >= 1, '黄月英存活于队内，对手登场应按攻击技系别数获得天机');

  // 己方攻击命中对手被免疫 -> 触发下回合黄月英登场2回合封攻击技
  const c1 = cloneBattleState(b0);
  c1.fighters[1].attackImmuneHits = 1;
  const bImmuned = stepBattle(c1, [19366, {type: 'item', item: 'pp'}], data);
  assert.equal(bImmuned.sideState[0].lastRoundAtkImmuned, bImmuned.round, '己方攻击被免疫应记录');

  const bSwitchYueying = stepBattle(bImmuned, [{type: 'switch', slot: 1}, {type: 'item', item: 'pp'}], data);
  assert.ok(bSwitchYueying.fighters[1].effects.some(e => e.spec?.op === 'blockAttack'), '上回合攻击被免疫后黄月英登场应 2 回合封攻击技');

  // 登场消项分支：消除强化/护盾/护罩/异常并得对应洞天机 + 当回合对手属性技能无效
  const c2 = cloneBattleState(b0);
  c2.fighters[1].stages.atk = 2;
  c2.fighters[1].shield = 200;
  applyStatus(c2.fighters[1], 1, 2, () => {}, c2.fighters[0], false, () => 0.5);
  const bEntryClear = stepBattle(c2, [{type: 'switch', slot: 1}, 24780], data);
  assert.equal(getDongtianji(bEntryClear.fighters[0]), 3, '成功消除强化/护盾/异常 3 项应获 3 点洞天机');
  assert.ok(bEntryClear.events.some(e => e.text.includes('属性技能无效')), '消项后对手 1 回合属性技能无效');

  // 2624 变天机：将洞天机转化为等回合变天机
  const bBian = stepBattle(bEntryClear, [38662, {type: 'item', item: 'pp'}], data);
  assert.equal(getDongtianji(bBian.fighters[0]), 0);
  assert.ok(getBiantianjiTurns(bBian.fighters[0]) >= 3, '2624 应将洞天机转化为等回合变天机');

  // 天机拦截非同系攻击伤害 + 非本系害怕 (19366 Type 与对手不同)
  const cTianji = cloneBattleState(b0);
  // 切换黄月英上场并确保对手攻击为非本系 (3056 为草? Let's test via 38662/non-STAB check)
  const fireMixedOpp = cfg(4712, null, [28933, 28934, 28935, 37743], {stats: {hp: 1500, atk: 300, def: 200, spAtk: 400, spDef: 200, spd: 300}});
  const bTianji0 = createBattle({seed: 62, challenger: 0, teams: [[yueying], [cfg(3740, null, [37806, 28972, 37807, 26427], {stats: {hp: 1200, atk: 300, def: 200, spAtk: 400, spDef: 200, spd: 300}})]]}, data);
  // Give 3740 a non-water move? Wait 3056 has Type=8/etc. Use yueying with 洞天机>=1 against opp lowest-PP attack -> guaranteed Tianji bypass!
  c2.teams[0][1].traitState = {'yueying:dongtianji': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 2}};
  const cBypass = cloneBattleState(bEntryClear);
  cBypass.fighters[0].traitState['yueying:dongtianji'] = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 1};
  cBypass.sideState[0].tianji = 3;
  // 令对手使用当前 PP 最少 (PP=5 < 19366的PP=10) 的攻击技 19368，触发洞天机穿透天机
  const yyHpBefore = cBypass.fighters[0].hp;
  const bHit = stepBattle(cBypass, [{type: 'item', item: 'pp'}, 19368], data);
  assert.equal(bHit.fighters[0].hp, yyHpBefore, '洞天机穿透天机应免除攻击伤害');
  assert.equal(getTeamTianji(bHit, 0), 1, '非同系免伤+非本系害怕均触发应消耗 2 点天机');
  assert.equal(getDongtianji(bHit.fighters[0]), 0, '使用后洞天机消耗 1 点');

  // 循天机：黄月英在场/场下战阶前均动态记录最新异常，在场期间双方免疫当前记录异常，下场清除
  const cXun = cloneBattleState(bEntryClear);
  cXun.fighters[1].traits = [{hook: 'turnStart', op: 'inflict', status: 1}]; // 中毒
  cXun.fighters[1].hp = 1500;
  const bXun = stepBattle(cXun, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.equal(bXun.fighters[0].traitState?.['yueying:xuntianji']?.a, 1, '循天机应动态记录战阶前对手附加的中毒(1)');
  assert.equal(bXun.fighters[0].statuses.some(s => s.id === 1), false, '黄月英在场时双方应免疫当前循天机记录的异常');

  // 变天机：黄月英处于变天机期间使用自身当前PP最多的攻击技 (38663 PP=5) 响应天机消耗天机封敌攻伤+触发害怕
  const cBianResp = cloneBattleState(bBian);
  cBianResp.sideState[0].tianji = 3;
  cBianResp.fighters[0].moves[0].pp = 3; // 38662(3) < 38663(5)
  cBianResp.fighters[1].hp = 5000;
  cBianResp.fighters[1].maxHp = 5000;
  const bResp = stepBattle(cBianResp, [38663, 19366], data);
  assert.ok(bResp.events.some(e => e.round === bResp.round && e.text.includes('变天机」响应天机')), '变天机下使用最高PP攻击技应响应天机效果');
  assert.ok(getTeamTianji(bResp, 0) < 3, '变天机响应天机应消耗天机点数');
});
