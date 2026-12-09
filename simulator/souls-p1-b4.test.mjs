import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from './data.mjs';
import {createBattle, stepBattle, legalSwitchSlots} from './engine.mjs';
import {applyStatusResult} from './statuses.mjs';
import {clearMoveSlotsPp} from './effects/ops.mjs';
import {grantWuxingMark, wuxingMarkCount} from './effects/meta-batch4a.mjs';
import {devilCurseLayers, addDevilCurse} from './effects/meta-batch4b.mjs';
import {
  WUXING_MARKS,
  hasWuxingMark,
  checkOffFieldTargetOnField,
  yanjiuCount,
  recordHundiTypeStrip,
  getYanjiuContractBonus,
} from './traits/meta-ops-b4a.mjs';
import {
  qitunLayers,
  hasBafangZhenwudi,
  hasKnightDuel,
  isDuelDefeatActive,
  getSideCrisis,
  executeInstantKill,
} from './traits/meta-ops-b4b.mjs';

const data = loadData();
const moveById = new Map(data.moves.map(m => [m.ID, m]));

function cfg(monsterId, soulId, moveIds, extra = {}) {
  return {
    monsterId,
    moveIds,
    soul: soulId ? {mode: 'model', id: soulId} : {mode: 'off'},
    ...extra,
  };
}

// =========================================================================
// 1. 4930 帝皇铠甲 (2125, effectDes 549-553)
// =========================================================================

test('4930 帝皇铠甲(2125): 登场正确挂4种真实五行印记（无伪标记），仅在附加前场上已有印记时触发断回合/消强/解控与补偿', () => {
  const armor = cfg(4930, 'effectIcon:2125', [38483, 29419, 29420, 38484, 38485]);
  const dummy = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);

  // 1) 空场登场：附加 4 种真实五行印记（己方金/火土，对方木/水），无伪名称，且因附加前无印记不触发消除/回血
  const b0 = createBattle({seed: 101, mode: 'experimental', fighters: [armor, dummy]}, data);
  assert.equal(b0.sideState?.[0]?.wuxing?.[WUXING_MARKS.JIN], 5, '己方应获得 5 回合金之肃革');
  assert.equal(b0.sideState?.[0]?.wuxing?.[WUXING_MARKS.HUOTU], 5, '己方应获得 5 回合火土之烈岩');
  assert.equal(b0.sideState?.[1]?.wuxing?.[WUXING_MARKS.MU], 5, '对方应获得 5 回合木之伸曲');
  assert.equal(b0.sideState?.[1]?.wuxing?.[WUXING_MARKS.SHUI], 5, '对方应获得 5 回合水之掩藏');
  assert.equal(b0.sideState?.[0]?.wuxing?.['水之润下'], undefined, '不得存在伪标记水之润下');
  assert.equal(b0.sideState?.[0]?.wuxing?.['火之炎上'], undefined, '不得存在伪标记火之炎上');
  assert.equal(b0.sideState?.[0]?.wuxing?.['土之稼穑'], undefined, '不得存在伪标记土之稼穑');
  assert.equal(wuxingMarkCount(b0), 4);
  assert.equal(b0.fighters[1].effects.some(e => e.id === 2125), false, '空场登场不应触发封技补偿');

  // 2) 场上已有 1 种印记时帝皇铠甲中切登场：新增 3 种 -> 执行断回合、消强、解自身异常；
  // 对手有免控（48）使追控失败 -> 获封技补偿；自身无异常（第3项消除未成功）-> 回 100 血
  const lead = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const bTeam = createBattle({seed: 102, mode: 'experimental', teams: [[lead, armor], [dummy]]}, data);
  grantWuxingMark(bTeam, 0, WUXING_MARKS.JIN, 5);
  bTeam.teams[0][1].hp = bTeam.teams[0][1].maxHp - 300;
  // 给对手挂回合类效果、能力提升、以及免控
  bTeam.fighters[1].effects.push({id: 48, kind: 'round', turns: 3, hits: null, shield: null, bind: 'self'});
  bTeam.fighters[1].effects.push({id: 9999, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'outgoingMul', a: 1.5}});
  bTeam.fighters[1].stages.atk = 2;
  // 切入帝皇铠甲（对手使用普通攻击）
  const bAfterSwitch = stepBattle(bTeam, [{type: 'switch', slot: 1}, 38391], data);
  assert.equal(bAfterSwitch.fighters[1].stages.atk, 0, '新增 3 种印记应消除对手能力提升');
  // 第 3 项（解自身异常）因帝皇铠甲无异常而失败 -> 恢复 100 血（且对手被封技无法出手伤血）
  assert.ok(bAfterSwitch.fighters[0].hp >= bTeam.teams[0][1].hp + 100 || bAfterSwitch.events.some(e => e.text.includes('恢复 100 点体力')),
    '消除未成功项应触发回血 100');
  assert.ok(bAfterSwitch.events.some(e => e.text.includes('技能无效') || e.text.includes('陷入')),
    '消除成功后应追加五行异常或触发封技补偿');
});

test('4930 帝皇铠甲(2125): 背包4项条件与局内4项核心效果（金留5PP、木阻≤50%异常、水取消场下指向、火土50%穿透+100%唯一主抗）', () => {
  const ally = cfg(4903, null, [38391, 29351, 29352, 38392, 38393], {
    resistance: {primary: 6, primaryPct: 55, secondary: 7, secondaryPct: 18, otherPct: 0},
  });
  const armorBench = cfg(4930, 'effectIcon:2125', [38483, 29419, 29420, 38484, 38485]);
  const foeTianqi = cfg(3550, 'effectIcon:849', [25898, 25899, 31580, 31581, 31582]);
  const foeLead = cfg(4762, null, [37912, 29047, 29048, 37913, 37914]);

  const b = createBattle({seed: 103, mode: 'experimental', teams: [[ally, armorBench], [foeLead, foeTianqi]]}, data);

  // ① 水之掩藏：开局对手场下天启帝君发动帝君之援指定对手在场精灵 -> 帝皇铠甲在包内为其挂 5 回合水之掩藏并立即取消帝君之援
  assert.equal(hasWuxingMark(b, 1, WUXING_MARKS.SHUI), true, '对手场下指定在场精灵时应触发水之掩藏');
  assert.equal(
    b.fighters[1].effects.some(e => e.id === 849 && e.spec?.op === 'priority'),
    false,
    '水之掩藏生效时应取消对手场下帝君之援对在场精灵的效果',
  );
  // 反例：无帝皇铠甲时，帝君之援正常生效
  const bNoArmor = createBattle({seed: 103, mode: 'experimental', teams: [[ally], [foeLead, foeTianqi]]}, data);
  assert.equal(
    bNoArmor.fighters[1].effects.some(e => e.id === 849 && e.spec?.op === 'priority'),
    true,
    '无帝皇铠甲时对手帝君之援应正常生效',
  );

  // ② 金之肃革：通过星盘转动清 PP（engine.mjs:2567 已走 clearMoveSlotsPp）触发背包金之肃革并保留 5 点 PP
  const starSoul = cfg(4677, 'effectIcon:1879', [37512, 37513, 37514, 37515, 28810]);
  const bStar = createBattle({seed: 106, mode: 'experimental', teams: [[ally, armorBench], [starSoul]]}, data);
  bStar.fighters[1].traitState['star:dialGuard'] = {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0};
  for (const sl of bStar.fighters[0].moves) { sl.pp = 10; sl.maxPp = 20; }
  const bStar1 = stepBattle(bStar, [29352, 28810], data);
  assert.equal(hasWuxingMark(bStar1, 0, WUXING_MARKS.JIN), true, '己方被清 PP 时背包帝皇应附加 5 回合金之肃革');
  assert.ok(bStar1.fighters[0].moves.some(sl => sl.pp === 5), '金之肃革生效时被清 PP 技能应保留 5 点 PP');
  assert.ok(bStar1.fighters[0].moves.every(sl => sl.pp >= 5), '金之肃革下没有任何技能 PP 被清为 0');

  // ③ 木之伸曲：对方执行 ≤50% 概率异常附加（15877 不幸之爪 30% 中毒）时，背包帝皇为其附加木之伸曲并直接阻断；100% 异常不受阻断
  const foeLow = cfg(4762, null, [15877, 37912, 29047, 29048, 37914]);
  const allyClean = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const bMu = createBattle({seed: 107, mode: 'experimental', teams: [[allyClean, armorBench], [foeLow]]}, data);
  const bMu1 = stepBattle(bMu, [29352, 15877], data);
  assert.equal(hasWuxingMark(bMu1, 1, WUXING_MARKS.MU), true, '对方执行 ≤50% 概率异常时应为其附加木之伸曲');
  assert.equal(bMu1.fighters[0].statuses.length, 0, '木之伸曲应阻断 ≤50% 概率异常附加');
  assert.ok(bMu1.events.some(e => e.text.includes('木之伸曲')), '战报应记录木之伸曲阻断');
  // 正反对比：100% 概率异常（29047 100% 诅咒）不受木之伸曲阻断
  const bMu100 = stepBattle(bMu1, [{type: 'item', item: 'hp'}, 29047], data);
  assert.ok(bMu100.fighters[0].statuses.length > 0 || bMu100.events.some(e => e.text.includes('诅咒')), '100% 概率异常不应被木之伸曲阻断');

  // ④ 火土之烈岩：己方攻击伤害因免疫归 0 时触发火土之烈岩；生效后无视 50% 减伤且唯一最高主抗升至 100%
  const bHt = createBattle({seed: 108, mode: 'experimental', teams: [[ally, armorBench], [foeLead]]}, data);
  bHt.fighters[1].attackImmuneHits = 1; // 令己方攻击(38392 不穿盔)被免疫归 0
  const bHt1 = stepBattle(bHt, [38392, 29048], data);
  assert.equal(hasWuxingMark(bHt1, 0, WUXING_MARKS.HUOTU), true, '己方攻击伤害因免疫归 0 时应附加 5 回合火土之烈岩');
  assert.equal(bHt1.fighters[0]._huotuActive, true);

  // 唯一最高主抗（疲惫 55% > 害怕 18%）在火土之烈岩下升至 100% 必免
  let fatigueLanded = 0;
  for (let k = 0; k < 20; k++) {
    bHt1.fighters[0].statuses = [];
    const r = applyStatusResult(bHt1.fighters[0], 6, 2, () => {}, bHt1.fighters[1], () => 0.99);
    if (r.succeeded) fatigueLanded++;
  }
  assert.equal(fatigueLanded, 0, '火土之烈岩应将唯一最高抗性（疲惫）提升至 100%');
  // 非最高项（害怕 18%）不升至 100%
  bHt1.fighters[0].statuses = [];
  const secRes = applyStatusResult(bHt1.fighters[0], 7, 2, () => {}, bHt1.fighters[1], () => 0.5);
  assert.equal(secRes.succeeded, true, '非最高抗性项不应被火土之烈岩升至 100%');
  // 并列最高（55% / 55%）不唯一 -> 不升至 100%
  bHt1.fighters[0].resistance = {primary: 6, primaryPct: 55, secondary: 7, secondaryPct: 55, otherPct: 0};
  bHt1.fighters[0].statuses = [];
  const tieRes = applyStatusResult(bHt1.fighters[0], 6, 2, () => {}, bHt1.fighters[1], () => 0.8);
  assert.equal(tieRes.succeeded, true, '存在并列最高抗性时不应升至 100%');

  // 50% 穿透减伤对比：同一受击方挂 60% 减伤，有火土之烈岩时伤害应高于无火土之烈岩
  const bCmpA = createBattle({seed: 109, mode: 'experimental', fighters: [ally, foeLead]}, data);
  const bCmpB = createBattle({seed: 109, mode: 'experimental', fighters: [ally, foeLead]}, data);
  bCmpA.fighters[1].effects.push({id: 127, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self', spec: {op: 'incoming', kind: 'attack', pct: 60}});
  bCmpB.fighters[1].effects.push({id: 127, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self', spec: {op: 'incoming', kind: 'attack', pct: 60}});
  grantWuxingMark(bCmpB, 0, WUXING_MARKS.HUOTU, 5);
  const rA = stepBattle(bCmpA, [38391, 29048], data);
  const rB = stepBattle(bCmpB, [38391, 29048], data);
  const dmgA = bCmpA.fighters[1].maxHp - rA.fighters[1].hp;
  const dmgB = bCmpB.fighters[1].maxHp - rB.fighters[1].hp;
  assert.ok(dmgB > dmgA * 1.4, `火土之烈岩 50% 穿透 60% 减伤后伤害应显著提升（有火土 ${dmgB} vs 无火土 ${dmgA}）`);
});

// =========================================================================
// 2. 4995 镇世神岳·玄武 (2144, effectDes 571, 572)
// =========================================================================

test('4995 镇世神岳·玄武(2144): 开局双防转化、在包主动切视作驱逐、系别不可剥离、无强免秒杀', () => {
  const xuanwu = cfg(4995, 'effectIcon:2144', [38548, 29463, 29464, 38549, 38550], {
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 300, spDef: 400, spd: 350},
  });
  const allyLead = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const foeLead = cfg(4911, null, [29369, 29370, 25563, 38418, 38419]);
  const foeBench = cfg(4762, null, [37912, 29047, 29048, 37913, 37914]);

  // 1) 开局在场下也完成双防 15% (+120) 转化（速度不变）
  const b0 = createBattle({seed: 201, mode: 'experimental', teams: [[allyLead, xuanwu], [foeLead, foeBench]]}, data);
  const xw = b0.teams[0][1];
  assert.equal(xw.stats.atk, 520, '开局双防 15%（120）应加到攻击');
  assert.equal(xw.stats.def, 520, '开局双防 15%（120）应加到防御');
  assert.equal(xw.maxHp, 1120, '开局双防 15%（120）应加到体力上限');
  assert.equal(xw.stats.spd, 350, '速度不应获得双防转化');

  // 2) 在包内存活时，双方主动下场均视作驱逐下场
  const bSw = stepBattle(b0, [38391, {type: 'switch', slot: 1}], data);
  const swEvt = bSw.events.find(e => e.switchSlot === 1);
  assert.equal(swEvt?.expelled, true, '玄武存活在包时，对方主动下场应视作驱逐下场');
  assert.equal(bSw.fighters[1]._voluntarySwitchIn, undefined);
  // 反例：玄武阵亡后，主动下场不再视作驱逐
  const bDeadXw = createBattle({seed: 201, mode: 'experimental', teams: [[allyLead, xuanwu], [foeLead, foeBench]]}, data);
  bDeadXw.teams[0][1].hp = 0;
  const bSwNormal = stepBattle(bDeadXw, [38391, {type: 'switch', slot: 1}], data);
  const swEvtNormal = bSwNormal.events.find(e => e.switchSlot === 1);
  assert.equal(swEvtNormal?.expelled, false, '玄武阵亡后，主动下场不再视作驱逐');

  // 3) 在包内存活时，己方系别不可被对手剥离（如 2365 变龙系）
  const bType = createBattle({seed: 202, mode: 'experimental', teams: [[allyLead, xuanwu], [foeLead]]}, data);
  const origType = bType.fighters[0].type;
  bType.fighters[1].effects.push({id: 2365, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', spec: {op: 'nextAttackMakeDragon', left: 1}});
  const bType1 = stepBattle(bType, [29352, 38418], data);
  assert.equal(bType1.fighters[0].type, origType, '玄武存活在包时，己方系别不可被对手剥离');
  // 反例：玄武阵亡后，系别可被剥离为龙系(15)
  bType.teams[0][1].hp = 0;
  const bType2 = stepBattle(bType, [29352, 38418], data);
  assert.equal(bType2.fighters[0].type, 15, '玄武阵亡后，己方系别可被剥离为龙系');

  // 4) 回合初无强化 -> 当回合免疫秒杀；有强化时不免疫
  const bKill = createBattle({seed: 203, mode: 'experimental', fighters: [xuanwu, foeLead]}, data);
  const bKill1 = stepBattle(bKill, [29463, 29370], data); // 29463 结束时玄武无强化 -> 回合初挂了免疫秒杀
  // 直接在回合 1 验证无强化玄武当回合免疫秒杀
  const bKillTest = createBattle({seed: 204, mode: 'experimental', fighters: [xuanwu, foeLead]}, data);
  // 跑 1 回合（双方用不会强化玄武的招），检查回合初标记
  const bKillStep = stepBattle(bKillTest, [38548, 29370], data);
  assert.equal(bKillStep.fighters[0].traitState['xuanwu:immuneKill']?.b, 1, '无强化回合初应记录当回合免疫秒杀');
  const killLogs = [];
  const resBlocked = executeInstantKill(bKillStep, bKillStep.fighters[1], bKillStep.fighters[0], m => killLogs.push(m));
  assert.equal(resBlocked, 0, '当回合免疫秒杀生效时秒杀应被阻断');
  assert.ok(bKillStep.fighters[0].hp > 0);
  // 反例：有强化时回合初不获得免疫秒杀
  bKillStep.fighters[0].stages.atk = 1;
  const bKillStep2 = stepBattle(bKillStep, [38548, 29370], data);
  assert.notEqual(bKillStep2.fighters[0].traitState['xuanwu:immuneKill']?.b, 2, '有能力提升时回合初不应获得免秒杀');
});

test('4995 镇世神岳·玄武(2144): <100%异常叠气吞山河(571)满5层永久八方真武帝(572)，以及双方先后手分支+2回合八方真武帝', () => {
  const xuanwu = cfg(4995, 'effectIcon:2144', [38548, 29463, 29464, 38549, 38550], {
    stats: {hp: 1200, atk: 450, def: 450, spAtk: 300, spDef: 450, spd: 300},
  });
  // 4762 携带 15877 不幸之爪 (30% < 100% 中毒) 与 29047 (100% 诅咒)
  const foeProb = cfg(4762, null, [15877, 37912, 29047, 29048, 37914], {
    stats: {hp: 1200, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 600},
  });
  const foeTianqi = cfg(3550, 'effectIcon:849', [25898, 25899, 31580, 31581, 31582], {
    stats: {hp: 1200, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 600},
  });

  // 反例：100% 概率异常（29047 100% 诅咒）不触发气吞山河
  const b100 = createBattle({seed: 2041, mode: 'experimental', fighters: [xuanwu, foeProb]}, data);
  const b100After = stepBattle(b100, [29464, 29047], data);
  assert.equal(qitunLayers(b100After.fighters[0]), 0, '100% 概率异常不应触发气吞山河');

  let b = createBattle({seed: 205, mode: 'experimental', fighters: [xuanwu, foeProb]}, data);
  // 连续 5 回合对手执行 <100% 概率异常 (15877) -> 每回合最多 +1 层气吞山河，满 5 层永久解锁八方真武帝
  for (let r = 1; r <= 5; r++) {
    b.fighters[0].hp = b.fighters[0].maxHp;
    b.fighters[1].hp = b.fighters[1].maxHp;
    b.fighters[0].statuses = [];
    for (const sl of b.fighters[1].moves) sl.pp = sl.maxPp ?? 10;
    b = stepBattle(b, [{type: 'item', item: 'hp'}, 15877], data);
    assert.equal(qitunLayers(b.fighters[0]), r, `第 ${r} 回合应累计 ${r} 层气吞山河`);
  }
  assert.equal(hasBafangZhenwudi(b.fighters[0]), true, '气吞山河满 5 层应本场战斗永久拥有八方真武帝');

  // 八方真武帝效果验证：免疫攻击伤害、固定伤害、百分比伤害，且技能必定命中无视攻击无效
  b.fighters[0].hp = b.fighters[0].maxHp;
  b.fighters[0].effects.push({id: 999, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target', spec: {op: 'blockAttack'}});
  const hpBefore = b.fighters[0].hp;
  const foeHpBefore = b.fighters[1].hp;
  const bBafang = stepBattle(b, [38548, 37912], data);
  assert.equal(bBafang.fighters[0].hp, hpBefore, '八方真武帝应免疫攻击/固伤/粉伤');
  assert.ok(bBafang.fighters[1].hp < foeHpBefore, '八方真武帝应强制执行命中效果，无视攻击技能无效');

  // 双方先手分支：对手先出手且其 PP 最低首位技能为 0 -> 玄武回满 PP 并获得 2 回合八方真武帝
  const bPrio = createBattle({seed: 206, mode: 'experimental', fighters: [xuanwu, foeTianqi]}, data);
  bPrio.fighters[1].moves[1].pp = 0; // 对手最低 PP 技能为 0
  bPrio.fighters[0].moves[0].pp = 1; // 玄武消耗了 PP
  const bPrio1 = stepBattle(bPrio, [29464, 25898], data);
  assert.equal(bPrio1.fighters[0].moves[0].pp, bPrio1.fighters[0].moves[0].maxPp, '双方先手分支对手最低PP为0时玄武应回满全部PP');
  assert.equal(hasBafangZhenwudi(bPrio1.fighters[0]), true, 'PP=0 分支应获得 2 回合八方真武帝');

  // 双方后手分支：对手（天启帝君，免疫百分比伤害）先出手、玄武后出手 -> 玄武回血并附粉伤被免粉 -> 玄武获 2 回合八方真武帝
  // 使用 2v2 队伍避免天启帝君 1v1「帝君之威」封回血
  const benchDummy = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const bPost = createBattle({seed: 207, mode: 'experimental', teams: [[xuanwu, benchDummy], [foeTianqi, benchDummy]]}, data);
  bPost.fighters[0].hp = bPost.fighters[0].maxHp - 300;
  const bPost1 = stepBattle(bPost, [29463, 25899], data);
  assert.equal(hasBafangZhenwudi(bPost1.fighters[0]), true, '后手分支对手免疫百分比伤害时玄武应获得 2 回合八方真武帝');
});

// =========================================================================
// 3. 4911 星光·艾欧丽娅 (2097, effectDes 524, 525)
// =========================================================================

test('4911 星光·艾欧丽娅(2097): 骑士决斗进场解异、强转第五、无第五禁动、阵亡/主动切转落败（危机感+1/封击败与被击败/最后1只失效/自身4回合）', () => {
  const aiou = cfg(4911, 'effectIcon:2097', [29369, 29370, 25563, 38418, 38419], {
    stats: {hp: 1000, atk: 500, def: 400, spAtk: 300, spDef: 400, spd: 550},
  });
  const aiouMate = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const foeZhakesi = cfg(4762, 'effectIcon:1973', [37912, 29047, 29048, 37913, 37914], {
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 500, spDef: 400, spd: 450},
  });
  const foeMate = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);

  // 1) 登场附加骑士决斗，进入时解除异常，且对手下次技能强转为第五技能 (37914)
  const b0 = createBattle({seed: 301, mode: 'experimental', teams: [[aiou, aiouMate], [foeZhakesi, foeMate]]}, data);
  assert.equal(hasKnightDuel(b0.fighters[0]), true, '艾欧登场双方应进入骑士决斗');
  assert.equal(hasKnightDuel(b0.fighters[1]), true);

  // 对手提交非第五技能 37912 -> 应被转化为第五技能 37914
  const b1 = stepBattle(b0, [38419, 37912], data);
  assert.ok(b1.events.some(e => e.text.includes('转化为第五技能')), '骑士决斗下对手下次技能应转化为第五技能');

  // 2) 无可用第五技能时无法行动
  const bNoFifth = createBattle({seed: 302, mode: 'experimental', teams: [[aiou, aiouMate], [foeZhakesi, foeMate]]}, data);
  const foeFifth = bNoFifth.fighters[1].moves.find(m => m.fifth);
  foeFifth.pp = 0; // 对手没有可用第五技能
  const bNoFifth1 = stepBattle(bNoFifth, [29370, 37912], data);
  assert.ok(bNoFifth1.events.some(e => e.text.includes('无可用第五技能')), '无可用第五技能时在骑士决斗下无法行动');

  // 3) 主动下场：骑士决斗 -> 骑士决斗·落败（危机感 +1，对手解除骑士决斗，下场保留）
  const bSw = createBattle({seed: 303, mode: 'experimental', teams: [[aiou, aiouMate], [foeZhakesi, foeMate]]}, data);
  const bSw1 = stepBattle(bSw, [29370, {type: 'switch', slot: 1}], data);
  assert.equal(isDuelDefeatActive(bSw1.teams[1][0]), true, '主动下场后原精灵骑士决斗应转为落败且下场保留');
  assert.equal(hasKnightDuel(bSw1.fighters[0]), false, '对手骑士决斗消失时自身应解除骑士决斗');
  assert.equal(getSideCrisis(bSw1, 1), 1, '骑士决斗·落败应令己方危机感 +1');

  // 4) 骑士决斗·落败封锁击败类效果与被击败类效果，且最后 1 只时失效
  const bDef = createBattle({seed: 304, mode: 'experimental', teams: [[aiou, aiouMate], [foeZhakesi, foeMate]]}, data);
  // 让 foeZhakesi 先主动切出获得落败，再切回场上
  const bDef1 = stepBattle(bDef, [29370, {type: 'switch', slot: 1}], data);
  const bDef2 = stepBattle(bDef1, [29370, {type: 'switch', slot: 0}], data);
  assert.equal(isDuelDefeatActive(bDef2.fighters[1]), true, '切回场上后落败应保留生效');
  // (a) 封被击败类效果：foeZhakesi 阵亡时不触发 zhakesiOnKo（不削减艾欧体力上限）
  const aiouMaxHpBefore = bDef2.fighters[0].maxHp;
  bDef2.fighters[0].stats.atk = 2000; // 足以击穿咤克斯残血护盾直接击杀
  bDef2.fighters[1].hp = 1;
  const bDefKo = stepBattle(bDef2, [38418, 29048], data);
  assert.equal(bDefKo.fighters[1].hp, 0, '艾欧应击杀处于落败的咤克斯');
  assert.equal(bDefKo.fighters[0].maxHp, aiouMaxHpBefore, '骑士决斗·落败应阻断被击败类效果（咤克斯不削艾欧血上限）');
  assert.ok(bDefKo.events.some(e => e.text.includes('无法触发被击败类效果')));

  // (b) 封击败类效果：foeZhakesi 击杀艾欧时不触发 zhakesiAfterAttack（不加 35 能力与 2 层魔王咒怨）
  const bDefKill = createBattle({seed: 305, mode: 'experimental', teams: [[aiou, aiouMate], [foeZhakesi, foeMate]]}, data);
  const bDk1 = stepBattle(bDefKill, [29370, {type: 'switch', slot: 1}], data);
  const bDk2 = stepBattle(bDk1, [29370, {type: 'switch', slot: 0}], data);
  bDk2.fighters[0].hp = 1;
  const layersBefore = devilCurseLayers(bDk2.fighters[1]);
  const atkBefore = bDk2.fighters[1].stats.atk;
  const bDk3 = stepBattle(bDk2, [29370, 37912], data);
  assert.equal(bDk3.fighters[0].hp, 0);
  assert.equal(devilCurseLayers(bDk3.fighters[1]), layersBefore, '骑士决斗·落败应阻断击败类效果（咤克斯击败不加魔王咒怨）');
  assert.equal(bDk3.fighters[1].stats.atk, atkBefore, '骑士决斗·落败应阻断击败类效果（咤克斯击败不加全能力）');

  // (c) 最后 1 只精灵时骑士决斗·落败失效（危机感归 0）
  bDk2.teams[1][1].hp = 0; // 让 foeMate 阵亡，foeZhakesi 成为最后 1 只
  bDk2.teams[1][0].teamAlive = 1;
  assert.equal(isDuelDefeatActive(bDk2.teams[1][0]), false, '自身为最后 1 只存活精灵时，骑士决斗·落败应失效');
  assert.equal(getSideCrisis(bDk2, 1), 0, '落败失效后危机感不再 +1');

  // (d) 艾欧自身骑士决斗·落败仅持续 4 回合
  const bAiouDef = createBattle({seed: 306, mode: 'experimental', teams: [[aiou, aiouMate], [foeZhakesi, foeMate]]}, data);
  let bCur = stepBattle(bAiouDef, [{type: 'switch', slot: 1}, 29048], data);
  assert.equal(isDuelDefeatActive(bCur.teams[0][0]), true, '艾欧主动下场后进入 4 回合落败');
  for (let t = 0; t < 4; t++) {
    bCur.fighters[0].hp = bCur.fighters[0].maxHp;
    bCur.fighters[1].hp = bCur.fighters[1].maxHp;
    bCur = stepBattle(bCur, [29352, 29048], data);
  }
  assert.equal(isDuelDefeatActive(bCur.teams[0][0]), false, '艾欧自身的骑士决斗·落败应在 4 回合后结束');
});

// =========================================================================
// 4. 4762 湮灭之主·咤克斯 (1973, effectDes 292)
// =========================================================================

test('4762 湮灭之主·咤克斯(1973): 开局扫描对方瞬杀、背包免疫秒杀转层数、秒杀额外通杀对方所有同血量精灵', () => {
  const zhakesi = cfg(4762, 'effectIcon:1973', [37912, 29047, 29048, 37913, 37914], {
    stats: {hp: 1100, atk: 450, def: 400, spAtk: 550, spDef: 400, spd: 500},
  });
  const allyLead = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const foe1 = cfg(4903, null, [38391, 29351, 29352, 38392, 38393], {
    characteristic: 'shunsha',
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 400},
  });
  const foe2 = cfg(4911, null, [29369, 29370, 25563, 38418, 38419], {
    characteristic: 'shunsha',
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 400},
  });
  const foe3 = cfg(4930, null, [38483, 29419, 29420, 38484, 38485], {
    characteristic: 'jianying',
    stats: {hp: 850, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 400},
  });

  // ① 战斗开始扫描对方瞬杀特性精灵数（foe1 + foe2 = 2 只，foe3 不是瞬杀）-> 即使咤克斯在场下也获 2 层魔王咒怨
  const b0 = createBattle({seed: 401, mode: 'experimental', teams: [[allyLead, zhakesi], [foe1, foe2, foe3]]}, data);
  assert.equal(devilCurseLayers(b0.teams[0][1]), 2, '开局对方 2 只瞬杀特性精灵，场下咤克斯应获得 2 层魔王咒怨');

  // ② 在包内时对方触发秒杀 -> 改为使咤克斯获得 1 层魔王咒怨，目标不死！
  const logs = [];
  const killRes = executeInstantKill(b0, b0.fighters[1], b0.fighters[0], m => logs.push(m));
  assert.equal(killRes, 0, '咤克斯在包内时应拦截对手秒杀');
  assert.ok(b0.fighters[0].hp > 0, '被秒杀目标应存活');
  assert.equal(devilCurseLayers(b0.teams[0][1]), 3, '对手秒杀应转为咤克斯 +1 层魔王咒怨（2 -> 3）');

  // ③ 咤克斯触发秒杀（通过第五 37914 绝灭·万物哀鸣）：额外选中对方所有同血量精灵（foe1=1000, foe2=1000 同死；foe3=850 存活）
  const bKill = createBattle({seed: 402, mode: 'experimental', teams: [[zhakesi], [foe1, foe2, foe3]]}, data);
  assert.equal(devilCurseLayers(bKill.fighters[0]), 2);
  // 绝灭·万物哀鸣：先回满对手血(1000)再耗 5 PP -> 层数 2+5=7 > 5 -> 秒杀 foe1(hp=1000) -> 通杀同血 foe2(hp=1000)，foe3(hp=850) 存活
  const bKill1 = stepBattle(bKill, [37914, 29352], data);
  assert.equal(bKill1.teams[1][0].hp, 0, '主目标 foe1 (1000 HP) 应被秒杀');
  assert.equal(bKill1.teams[1][1].hp, 0, '同体力场下 foe2 (1000 HP) 应被魔王咒怨连带秒杀');
  assert.equal(bKill1.teams[1][2].hp, 850, '不同体力场下 foe3 (850 HP) 应存活');
});

// =========================================================================
// 5. 4903 帝录天锋 (2090)
// =========================================================================

test('4903 帝录天锋(2090): 补齐第6档(+30%固/粉伤实效)与出战次数/触发次数分离（6次锁登场、免弱回合初突破）', () => {
  const dilu = cfg(4903, 'effectIcon:2090', [38391, 29351, 29352, 38392, 38393], {
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 550, spDef: 400, spd: 500},
  });
  const mate = cfg(4930, null, [38483, 29419, 29420, 38484, 38485]);
  const foe = cfg(4762, null, [37912, 29047, 29048, 37913, 37914], {
    stats: {hp: 1500, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 300},
  });

  // 1) 模拟第 6 次登场（此前触发 5 次）：触发全部 6 阶效果，含第 6 阶 pinkOutgoingAmp 30%
  const b = createBattle({seed: 501, mode: 'experimental', teams: [[mate, dilu], [foe]]}, data);
  b.teams[0][1].traitState = {
    'dilu:entries': {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 5},
    'dilu:triggers': {k: 'counter', a: 1, p: 0, l: 1, b: 0, e: 0, n: 5},
  };
  const b6 = stepBattle(b, [{type: 'switch', slot: 1}, 29048], data);
  assert.equal(b6.fighters[0].traitState['dilu:entries'].n, 6, '出战次数应为 6');
  assert.equal(b6.fighters[0].traitState['dilu:triggers'].n, 6, '触发次数应为 6');
  assert.ok(
    b6.fighters[0].effects.some(e => e.id === 2090 && e.spec?.op === 'pinkOutgoingAmp' && e.spec.pct === 30),
    '第 6 阶登场效果应附加 2 回合 +30% 固/粉伤 (pinkOutgoingAmp)',
  );

  // 2) 验证 pinkOutgoingAmp 确实对粉伤生效（对比有/无第 6 阶时 38393 造成的 >300 攻伤触发 1/3 吸血粉伤）
  const diluHighSpAtk = cfg(4903, 'effectIcon:2090', [38391, 29351, 29352, 38392, 38393], {
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 900, spDef: 400, spd: 500},
  });
  const bPinkNo = createBattle({seed: 502, mode: 'experimental', fighters: [diluHighSpAtk, foe]}, data);
  const bPinkYes = createBattle({seed: 502, mode: 'experimental', fighters: [diluHighSpAtk, foe]}, data);
  bPinkYes.fighters[0].effects.push({id: 2090, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'self', origin: 'soul', spec: {op: 'pinkOutgoingAmp', pct: 30}});
  const pNo = stepBattle(bPinkNo, [38393, 29048], data);
  const pYes = stepBattle(bPinkYes, [38393, 29048], data);
  // 帝录造成 >300 攻伤触发 1/3 最大体力(500)百分比伤害：有 +30% 增粉时粉伤高出 150 点
  assert.ok(pYes.fighters[1].hp < pNo.fighters[1].hp, `第 6 阶 +30% 增粉应提高百分比伤害（有 ${pYes.fighters[1].hp} vs 无 ${pNo.fighters[1].hp}）`);

  // 3) 触发次数 === 6 时，第 7 次登场被锁住不触发登场效果；但高血回合初遇免弱对手重新触发并把 triggers 推至 7，解锁后续登场
  const b7Pre = stepBattle(b6, [{type: 'switch', slot: 0}, 29048], data);
  const b7 = stepBattle(b7Pre, [{type: 'switch', slot: 1}, 29048], data);
  assert.equal(b7.fighters[0].traitState['dilu:entries'].n, 7);
  assert.equal(b7.fighters[0].traitState['dilu:triggers'].n, 6, '触发次数为 6 时登场应被锁住且不增加触发次数');
  assert.equal(b7.fighters[0].effects.some(e => e.id === 2090 && e.spec?.op === 'pinkOutgoingAmp'), false);

  // 对手挂免弱（47）-> 回合初降弱失败 -> 重新触发 6 阶登场效果且 triggers 升为 7
  b7.fighters[1].effects.push({id: 47, kind: 'round', turns: 3, hits: null, shield: null, bind: 'self'});
  const bUnlock = stepBattle(b7, [29352, 29048], data);
  assert.equal(bUnlock.fighters[0].traitState['dilu:triggers'].n, 7, '回合初补偿重新触发应将触发次数推进至 7 突破 6 次锁');
  assert.ok(bUnlock.fighters[0].effects.some(e => e.id === 2090 && e.spec?.op === 'pinkOutgoingAmp' && e.spec.pct === 30));
});

// =========================================================================
// 6. 3847 魂帝·天循道 (1620 & 2526 咽咎尸骸 effectDes 530)
// =========================================================================

test('3847 魂帝·天循道(1620): 魂印受击高/低伤边界与异常吸血，以及 2526 咽咎尸骸召唤/剥离增伤/致死+50能力/6异常秒杀闭环', () => {
  const hundi = cfg(3847, 'effectIcon:1620', [33205, 29011, 26687, 33207, 38455], {
    stats: {hp: 1100, atk: 550, def: 400, spAtk: 350, spDef: 400, spd: 500},
  });
  const mateDead = cfg(4903, null, [38391, 29351, 29352, 38392, 38393]);
  const foe = cfg(4762, null, [37912, 29047, 29048, 37913, 37914], {
    stats: {hp: 1500, atk: 450, def: 400, spAtk: 500, spDef: 400, spd: 350},
  });

  // 1) 战斗开始携带 38455 (SE 2526) 自动召唤 1 具咽咎尸骸
  const b0 = createBattle({seed: 601, mode: 'experimental', teams: [[hundi, mateDead], [foe]]}, data);
  assert.equal(yanjiuCount(b0.fighters[0]), 1, '开局应召唤 1 具咽咎尸骸');

  // 2) 剥离单系别记录使咒骸魂契本场增伤 +50/单系别
  recordHundiTypeStrip(b0.fighters[0], 2);
  assert.equal(getYanjiuContractBonus(b0.fighters[0]), 100, '剥离 2 种单系别应使咒骸魂契本场增伤 +100');

  // 3) 魂帝行动阶段结束时，对手身处 6 种异常 -> 消耗 1 具咽咎尸骸并秒杀对手
  b0.fighters[1].statuses = [
    {id: 1, turns: 2}, {id: 2, turns: 2}, {id: 3, turns: 2},
    {id: 5, turns: 2}, {id: 6, turns: 2}, {id: 7, turns: 2},
  ];
  const bExec = stepBattle(b0, [26687, 29048], data);
  assert.equal(bExec.fighters[1].hp, 0, '对手身处 6 种异常时魂帝行动阶段结束应消耗 1 具咽咎尸骸秒杀对手');
  assert.equal(yanjiuCount(bExec.fighters[0]), 0, '触发 6 异常秒杀后应消耗 1 具咽咎尸骸');

  // 4) 魂帝每回合首次造成致死伤害时，所有能力值提升 50 点（有咽咎尸骸时）
  const bLethal = createBattle({seed: 602, mode: 'experimental', teams: [[hundi], [foe]]}, data);
  bLethal.fighters[1].hp = 10;
  const atkBefore = bLethal.fighters[0].stats.atk;
  const maxHpBefore = bLethal.fighters[0].maxHp;
  const bLethal1 = stepBattle(bLethal, [33205, 29048], data);
  assert.equal(bLethal1.fighters[1].hp, 0);
  assert.equal(bLethal1.fighters[0].stats.atk, atkBefore + 50, '首次造成致死伤害时全能力应 +50');
  assert.equal(bLethal1.fighters[0].maxHp, maxHpBefore + 50, '首次造成致死伤害时体力上限应 +50');

  // 5) 魂帝登场时令双方 1 只阵亡精灵消逝并召唤 1 具咽咎尸骸
  const bEntry = createBattle({seed: 603, mode: 'experimental', teams: [[mateDead, hundi], [foe]]}, data);
  assert.equal(yanjiuCount(bEntry.teams[0][1]), 1, '场下开局已有 1 具');
  bEntry.teams[0][0].hp = 0; // 让首发阵亡，强切魂帝上场（或造一只敌方阵亡替补）
  const foeBench = cfg(4930, null, [38483, 29419, 29420, 38484, 38485]);
  const bEntry2 = createBattle({seed: 604, mode: 'experimental', teams: [[mateDead, hundi], [foe, foeBench]]}, data);
  bEntry2.teams[1][1].hp = 0;
  const bEntrySw = stepBattle(bEntry2, [{type: 'switch', slot: 1}, 29048], data);
  assert.equal(bEntrySw.teams[1][1].vanished, true, '魂帝登场应令 1 只阵亡精灵消逝');
  assert.equal(yanjiuCount(bEntrySw.fighters[0]), 2, '消逝阵亡精灵后应额外召唤 1 具咽咎尸骸（1 -> 2）');

  // 6) 魂印 1620：受攻伤 < 300 时下回合先制+1且增伤 100%；受攻伤 > 300 时消回合 + 100% 粉伤反弹 + 疲惫
  const bLow = createBattle({seed: 605, mode: 'experimental', fighters: [hundi, foe]}, data);
  // 降低对手攻确保 <300 伤害
  bLow.fighters[1].stats.atk = 150;
  const bLow1 = stepBattle(bLow, [26687, 37912], data);
  assert.equal(bLow1.fighters[0].traitState['hundi:lowHitBoost']?.b, 2, '受攻伤 < 300 应预约下回合先+1与增伤100%');

  const bHigh = createBattle({seed: 606, mode: 'experimental', fighters: [hundi, foe]}, data);
  bHigh.fighters[1].stats.spAtk = 900;
  bHigh.fighters[1].effects.push({id: 9998, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self', spec: {op: 'outgoingMul', a: 1.5}});
  const foeHpBefore = bHigh.fighters[1].hp;
  const bHigh1 = stepBattle(bHigh, [26687, 37913], data);
  assert.equal(bHigh1.fighters[1].effects.some(e => e.id === 9998), false, '受攻伤 > 300 应消除对手回合类效果');
  assert.ok(bHigh1.fighters[1].hp < foeHpBefore, '受攻伤 > 300 应反弹 100% 百分比伤害');
  assert.ok(bHigh1.fighters[1].statuses.some(s => s.id === 6), '受攻伤 > 300 应令对手疲惫');
});
