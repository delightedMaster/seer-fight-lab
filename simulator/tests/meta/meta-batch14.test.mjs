// Comprehensive unit & live-capture regression tests for Meta Batch 14 (Sparring +5 = 75/75 READY):
// 4510 卫岳, 4840 霞冠·星礼, 4853 梅赫维特, 4355 终末大天使, 4648 星光·鲁斯王
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {createBattle, stepBattle, clearRoundEffects, previewTurnOrder} from '../../engine.mjs';
import {STATUS_DEFS, applyStatus} from '../../statuses.mjs';
import {statusResistancePct} from '../../resistance.mjs';
import {loadReadyRoster} from '../../../rl/roster.mjs';
import {
  weiyueHasYongjun, weiyueHasJueyuan,
  xingliLowPpActive,
  mhwtHasBao, mhwtLyricsOf,
  hasStarSeaMark,
} from '../../traits/meta-ops-b14.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const {roster} = loadReadyRoster(data);
const rosterById = new Map(roster.map(r => [r.id, r]));
const WAIT = {type: 'item', item: 'pp'};

function cleanCfg(id, overrides = {}) {
  const base = rosterById.get(id).config;
  const {stats, soul, ...rest} = overrides;
  return {
    ...structuredClone(base),
    equipment: null,
    resistance: null,
    characteristic: null,
    ...rest,
    ...(soul ? {soul} : {}),
    ...(stats ? {stats: {...structuredClone(base.stats ?? {}), ...stats}} : {}),
  };
}

function dummyCfg(overrides = {}) {
  const {stats, monsterId = 4995, moveIds, ...rest} = overrides;
  const resolvedMoves = moveIds ?? (rosterById.has(monsterId) ? structuredClone(rosterById.get(monsterId).config.moveIds) : [38548, 29463, 29464, 38549, 38550]);
  return {
    monsterId,
    soul: {mode: 'off'},
    moveIds: resolvedMoves,
    stats: {hp: 3000, atk: 350, def: 350, spAtk: 350, spDef: 350, spd: 200, ...stats},
    equipment: null,
    resistance: null,
    characteristic: null,
    ...rest,
  };
}

function makeBattle(left, right, {seed = 42, boss = 0} = {}) {
  return createBattle({
    seed,
    mode: 'experimental',
    boss,
    ...(Array.isArray(left) ? {teams: [left, right]} : {fighters: [left, right]}),
  }, data);
}

// ===========================================================================
// 1. 4510 卫岳 (effectIcon:1723)
// ===========================================================================

test('4510 卫岳: 双防=min(atk,spAtk)、在场敌减疗50%、首回合响应开拥君之盾/绝缘之罩、破盾标记常驻、阵亡双解放与自爆边界', () => {
  const wy = cleanCfg(4510, {stats: {hp: 1000, atk: 540, def: 120, spAtk: 510, spDef: 120, spd: 300}});
  const ally = dummyCfg({stats: {hp: 2000, atk: 500, def: 350, spAtk: 500, spDef: 350, spd: 300}});
  const foe = dummyCfg({stats: {hp: 4000, atk: 500, def: 350, spAtk: 500, spDef: 350, spd: 500}});

  // (a) Permanent def/spDef override = min(atk, spAtk) = 510
  let st = makeBattle([wy, ally], [foe], {seed: 101});
  assert.equal(st.fighters[0].stats.def, 510, '卫岳物防应覆盖为 min(atk, spAtk)');
  assert.equal(st.fighters[0].stats.spDef, 510, '卫岳特防应覆盖为 min(atk, spAtk)');

  // (b) Entry turn: foe uses attack move -> 拥君之盾 opens before hit (+300 shield, Sign 45 stays even if shield breaks!)
  st = stepBattle(st, [WAIT, 38548], data);
  assert.equal(weiyueHasYongjun(st.fighters[0]), true, '首回合对手用攻击技能应开启拥君之盾');
  assert.equal(weiyueHasJueyuan(st.fighters[0]), false, '首回合对手仅用攻击技能不应开启绝缘之罩');
  // Simulate shield broken to 0 -> 拥君之盾 mark MUST stay and 1973 cannot re-open shield!
  st.fighters[0].shield = 0;
  assert.equal(weiyueHasYongjun(st.fighters[0]), true, '护盾清零后拥君之盾标记必须常驻');

  // (c) 28316 落花有意: 1973 opens missing 绝缘之罩 (+300 barrier) but does NOT re-open 拥君之盾 (+0 shield), plus 1935 charge reflect
  st = stepBattle(st, [28316, WAIT], data);
  assert.equal(weiyueHasJueyuan(st.fighters[0]), true, '1973 应开启未持有的绝缘之罩');
  assert.equal(st.fighters[0].shield, 0, '已持有拥君之盾时 1973 不得重复开启 300 护盾');
  assert.equal(st.fighters[0].barrier, 300, '开启绝缘之罩应获得 300 护罩');
  // Immune to 臣服 (28) & 麻痹 (5) while holding both marks
  assert.equal(st.fighters[0].effects.some(e => e.spec?.op === 'reflectStatusCharges' && e.spec.left === 1), true);

  // (d) 28318 岳·命寻星叹 self-KO while holding BOTH marks -> releases +100% atk, +50% pink, -100% foe heal + nextFullHeal/nextFullPp!
  st.fighters[1].stages.atk = 2;
  st.fighters[1].effects.push({id: 47, kind: 'round', turns: 3});
  st.teams[0][1].hp = 500;
  st.teams[0][1].moves[0].pp = 1;
  st = stepBattle(st, [28318, WAIT], data);
  assert.equal(st.teams[0][0].hp, 0, '28318 消耗自身全部体力阵亡');
  assert.ok((st.sideState[0].weiyueAtkAmpUntil ?? 0) >= st.round + 2, '解放拥君之盾应赋予 2 回合己方攻伤 +100%');
  assert.ok((st.sideState[0].weiyuePinkAmpUntil ?? 0) >= st.round + 2, '解放绝缘之罩应赋予 2 回合己方粉伤 +50%');
  assert.ok((st.sideState[1].weiyueHealZeroUntil ?? 0) >= st.round + 2, '双解放应赋予 2 回合对方回血 -100%');
  // Switch ally in -> receives full HP & full PP!
  st = stepBattle(st, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(st.fighters[0].hp, st.fighters[0].maxHp, '断回合成功接力应回满体力');
  assert.equal(st.fighters[0].moves[0].pp, st.fighters[0].moves[0].maxPp, '消强成功接力应回满 PP');

  // (e) Match 2 T4 edge case: Turn 1 immediate 28318 self-KO before foe acts -> 0 shields held -> 0 release!
  let stEdge = makeBattle([wy, ally], [foe], {seed: 102});
  stEdge = stepBattle(stEdge, [28318, WAIT], data);
  assert.equal(stEdge.teams[0][0].hp, 0);
  assert.equal(stEdge.sideState[0]?.weiyueAtkAmpUntil ?? 0, 0, '首回合未获盾罩即自爆不得触发解放');
  assert.equal(stEdge.sideState[0]?.weiyuePinkAmpUntil ?? 0, 0);

  // (f) Match 11 T32-33: Entry turn foe does not use skill -> next turnStart opens BOTH 拥君之盾 & 绝缘之罩!
  let stIdle = makeBattle(wy, foe, {seed: 103});
  stIdle = stepBattle(stIdle, [WAIT, WAIT], data);
  assert.equal(weiyueHasYongjun(stIdle.fighters[0]), false);
  assert.equal(weiyueHasJueyuan(stIdle.fighters[0]), false);
  stIdle = stepBattle(stIdle, [WAIT, WAIT], data);
  assert.equal(weiyueHasYongjun(stIdle.fighters[0]), true, '首回合敌未用技，下回合初自动开拥君之盾');
  assert.equal(weiyueHasJueyuan(stIdle.fighters[0]), true, '首回合敌未用技，下回合初自动开绝缘之罩');

  // (g) Match 7 T11: 1975 流水无情 hit by must-hit attack -> random 臣服/麻痹 applied pre-damage (臣服 zeroes dmg!)
  let sawZeroFromSubjugate = false;
  for (let seed = 1; seed <= 40; seed++) {
    let s7 = makeBattle(cleanCfg(4510, {stats: {hp: 2000, atk: 500, spAtk: 500, spd: 500}}), dummyCfg({stats: {hp: 3000, atk: 500, spd: 100}}), {seed});
    s7 = stepBattle(s7, [28317, WAIT], data);
    s7 = stepBattle(s7, [WAIT, 38550], data); // 38550 is MustHit=1
    if (s7.fighters[1].statuses.some(x => x.id === 28)) {
      assert.equal(s7.fighters[1]._thisRoundAttackDmgDealt, 0, '1975 受击反制臣服应使对手当次攻击伤害归零');
      sawZeroFromSubjugate = true;
      break;
    }
  }
  assert.equal(sawZeroFromSubjugate, true, '1975 受击应能触发臣服反制');
});

// ===========================================================================
// 2. 4840 霞冠·星礼 (effectIcon:2033)
// ===========================================================================

test('4840 霞冠·星礼: 非全强+1且回PP、全强防消(不防吸)且攻前断回合吸强、PP<=1翻倍免控、2100护盾翻倍', () => {
  const xl = cleanCfg(4840, {stats: {hp: 1000, atk: 200, def: 350, spAtk: 500, spDef: 350, spd: 400}});
  const foe = dummyCfg({stats: {hp: 4000, atk: 400, def: 350, spAtk: 400, spDef: 350, spd: 200}});

  // (a) Turn 1: non-full stat-up -> all 6 stats +1 + battlePhaseEnd 15% heal (150) & +1 PP to all moves!
  let st = makeBattle(xl, foe, {seed: 201});
  st.fighters[0].hp = 500;
  st.fighters[0].moves[1].pp = 3;
  st = stepBattle(st, [38161, WAIT], data); // use 38161 (not PP potion) so moves[1] only gets +1 from soul!
  assert.deepEqual(st.fighters[0].stages, {atk: 1, def: 1, spAtk: 1, spDef: 1, spd: 1, accuracy: 1});
  assert.equal(st.fighters[0].hp, 650, 'PP 均 >=2 时战阶结束回血 15%（150）');
  assert.equal(st.fighters[0].moves[1].pp, 4, '非全强回合战阶结束全技能回 1 PP');

  // (b) Turn 2: now full stat-up -> stat-up cannot be cleared, and attacking clears foe round + steals foe stat-up!
  st.fighters[1].stages.atk = 3;
  st.fighters[1].effects.push({id: 47, kind: 'round', turns: 3});
  st = stepBattle(st, [38162, WAIT], data);
  assert.equal(st.fighters[1].stages.atk, 0, '全强攻击前吸取对手强化');
  assert.equal(st.fighters[0].stages.atk, 5, '1(初始)+3(吸强)+1(877先手全属性+1) = 5');
  assert.equal(st.fighters[1].effects.some(e => e.id === 47), false, '全强攻击前消除对手回合类效果');
  // Verify lockStatUpClearOnly blocks clearStageSign
  assert.equal(st.fighters[0].effects.some(e => e.spec?.op === 'lockStatUpClearOnly') || st.fighters[0].traitState.xingliFullUpRound === st.round, true);

  // (c) PP <= 1 dynamic doubling: 30% heal & full status immunity!
  let stLow = makeBattle(xl, foe, {seed: 202});
  stLow.fighters[0].hp = 500;
  stLow.fighters[0].moves[1].pp = 1; // <= 1!
  assert.equal(xingliLowPpActive(stLow.fighters[0], stLow.fighters[1]), true);
  // Use 38161 (not PP potion!) so moves[1].pp stays <= 1
  const stRes = stepBattle(stLow, [38161, WAIT], data);
  assert.equal(stRes.fighters[0].hp, 800, '存在技能 PP<=1 时战阶回血翻倍为 30%（+300）');

  // (d) 2100 礼·幻彗织天: shield > 0 doubles attack damage (2x)
  let sNoSh = makeBattle(xl, foe, {seed: 205});
  let sWithSh = makeBattle(xl, foe, {seed: 205});
  sWithSh.fighters[0].shield = 300;
  sNoSh = stepBattle(sNoSh, [38162, WAIT], data);
  sWithSh = stepBattle(sWithSh, [38162, WAIT], data);
  const dNo = sNoSh.fighters[0]._thisRoundAttackDmgDealt;
  const dSh = sWithSh.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(dSh >= Math.floor(dNo * 1.95) && dSh <= Math.ceil(dNo * 2.05), `2100 护盾翻倍应为 ~2x: ${dNo} -> ${dSh}`);
});

// ===========================================================================
// 3. 4853 梅赫维特 (effectIcon:2038)
// ===========================================================================

test('4853 梅赫维特: 永沐(含阵亡态背包挂曝)、曝减抗/封遗言/消逝、朝曦中切用1号位、唱词共享触发与破黯穿穹、余晖', () => {
  const mh = cleanCfg(4853, {stats: {hp: 1000, atk: 200, def: 350, spAtk: 500, spDef: 350, spd: 450}});
  const lead = dummyCfg({stats: {hp: 2000, atk: 300, def: 350, spAtk: 300, spDef: 350, spd: 200}});
  // Foe with 30% fear move (15756 哀愁百转: Eff 15 [30])
  const foe = dummyCfg({
    monsterId: 4510,
    moveIds: [15756, 28316, 28317, 36613, 28318],
    stats: {hp: 3000, atk: 350, def: 350, spAtk: 350, spDef: 350, spd: 150},
    resistance: {primary: '睡眠', primaryPct: 55, secondary: '害怕', secondaryPct: 35, otherPct: 5},
  });

  // (a) 永沐 triggers even while 梅赫维特 is FAINTED on the bench (Match 1 T13!)
  let st = makeBattle([lead, mh], [foe], {seed: 301});
  st.teams[0][1].hp = 0; // fainted in backpack!
  st = stepBattle(st, [WAIT, 15756], data);
  assert.equal(mhwtHasBao(st.fighters[1]), true, '梅赫维特阵亡位于背包时，对手执行<=50%异常附加仍应附加曝');
  // 曝 reduces <=50% status resistance by 20% (55% stays 55%, 35% -> 15%, 5% -> 0%)
  assert.equal(statusResistancePct(st.fighters[1], 8), 55, '曝不降低 >50% 的异常抗性');
  assert.equal(statusResistancePct(st.fighters[1], 7), 15, '曝应将 <=50% 的异常抗性减少 20%（35->15）');
  assert.equal(statusResistancePct(st.fighters[1], 5), 0, '曝应将 5% 抗性减至 0%');

  // (b) 朝曦: voluntary switch-in immediately executes Slot-1 move (29215 灼目天星) + full HP/PP + 1t reflect vs 曝 + gains Lyric 2!
  let stSw = makeBattle([lead, mh], [foe], {seed: 302});
  stSw.teams[0][1].hp = 400;
  stSw.teams[0][1].moves[1].pp = 1;
  stSw.fighters[1].traitState ??= {};
  stSw.fighters[1].traitState['mhwt:bao'] = {k: 'state', a: 1, p: 0, l: 1, b: 0, e: 0};
  stSw = stepBattle(stSw, [{type: 'switch', slot: 1}, WAIT], data);
  assert.equal(stSw.fighters[0].monsterId, 4853);
  assert.equal(stSw.fighters[0].hp, stSw.fighters[0].maxHp, '朝曦遇曝登场回满体力');
  assert.equal(stSw.fighters[0].moves[1].pp, stSw.fighters[0].moves[1].maxPp, '朝曦遇曝登场回满 PP');
  assert.deepEqual(mhwtLyricsOf(stSw.fighters[0]), [2], '朝曦主动切换用 1 号位 29215 回合末获唱词 2');
  assert.ok(stSw.fighters[1].statuses.some(s => s.id === 20), '朝曦主动切换应在同一回合立即执行 1 号位灼目天星令对手焚烬');

  // (c) Shared lyric triggering + 炽耀 4 lyrics -> 破黯穿穹 (unique*50 typed dmg + dup*50 bench heal + slot-4 lyric vs 曝!)
  let st4 = makeBattle([mh, lead], [foe], {seed: 303});
  st4.teams[0][1].hp = 1000; // benched ally damaged
  st4.fighters[0].traitState ??= {};
  st4.fighters[0].traitState.mhwtLyrics = [1, 2, 2]; // 3 lyrics -> 2378 (fifth 38173) adds 4th distinct lyric (3 or 4)!
  st4.fighters[1].traitState ??= {};
  st4.fighters[1].traitState['mhwt:bao'] = {k: 'state', a: 1, p: 0, l: 1, b: 0, e: 0};
  const foeHpBefore = st4.fighters[1].hp;
  st4 = stepBattle(st4, [38173, WAIT], data);
  // Consumed 4 lyrics: 3 unique ([1,2,3 or 4]) -> 150 typed Ancient/Light dmg; 1 duplicate -> +50 bench ally heal!
  assert.equal(st4.teams[0][1].hp, 1050, '破黯穿穹重复 1 句唱词应为场下队友回 50 血');
  assert.deepEqual(mhwtLyricsOf(st4.fighters[0]), [4], '对手已有曝时，破黯穿穹后应获得 4 号位技能（38172）对应唱词 4');
  assert.ok(st4.fighters[1].hp < foeHpBefore - 150, '破黯穿穹应附加远古·光系额外行动伤害');

  // (d) 曝 blocks onDefeated & causes vanish on death
  const wyFoe = cleanCfg(4510, {stats: {hp: 100, atk: 400, spAtk: 400, spd: 100}});
  let stBaoKo = makeBattle([mh], [wyFoe, lead], {seed: 304});
  stBaoKo.fighters[1].traitState ??= {};
  stBaoKo.fighters[1].traitState['weiyue:yongjun'] = {k: 'state', a: 1, p: 0, l: 1, b: 0, e: 0};
  stBaoKo.fighters[1].traitState['mhwt:bao'] = {k: 'state', a: 1, p: 0, l: 1, b: 0, e: 0};
  stBaoKo = stepBattle(stBaoKo, [38171, WAIT], data);
  assert.equal(stBaoKo.teams[1][0].hp, 0);
  assert.equal(stBaoKo.teams[1][0].vanished, true, '带曝被击败应消逝');
  assert.equal(stBaoKo.sideState[1]?.weiyueAtkAmpUntil ?? 0, 0, '带曝被击败不得触发被击败遗言效果');
});

// ===========================================================================
// 4. 4355 终末大天使 (effectIcon:1579)
// ===========================================================================

test('4355 终末大天使: 无强闪避与诫罚之刻(吸盾罩/降双防/消强归零攻)、低半血先+2与宽恕之刻、1791/1792/1793', () => {
  const aa = cleanCfg(4355, {stats: {hp: 1200, atk: 200, def: 350, spAtk: 500, spDef: 350, spd: 300}});
  const foe = dummyCfg({stats: {hp: 3000, atk: 500, def: 350, spAtk: 500, spDef: 350, spd: 400}});

  // (a) 诫罚之刻 early trigger on foe attack: steals foe shield & barrier, clears stat-up if immuneDown -> sets foe atk=0!
  let st = makeBattle(aa, foe, {seed: 401});
  st.fighters[1].shield = 400;
  st.fighters[1].barrier = 250;
  st.fighters[1].stages.atk = 3;
  st.fighters[1].effects.push({id: 47, kind: 'round', turns: 3}); // immune statDown!
  // Foe uses MustHit attack 38550 -> 诫罚之刻 triggers BEFORE damage -> steals 400sh/250br, clears atk+3, sets atk=0!
  st = stepBattle(st, [WAIT, 38550], data);
  assert.equal(st.fighters[1].shield, 0, '诫罚之刻应吸走对手护盾');
  assert.equal(st.fighters[1].barrier, 0, '诫罚之刻应吸走对手护罩');
  assert.ok(st.fighters[0].barrier > 0 && st.fighters[0].barrier <= 250, '诫罚之刻应获得对手护罩并用于吸收后续粉伤');
  assert.equal(st.fighters[1].stages.atk, 0, '对手免弱时诫罚之刻应消除对手强化');
  assert.ok(st.fighters[1]._thisRoundAttackDmgDealt <= 5, `对手攻/特攻归零后红伤应极微，实测 ${st.fighters[1]._thisRoundAttackDmgDealt}`);

  // (b) 宽恕之刻: HP < 1/2 -> prio +2, heals 2/3 maxHp if statused & cures 疲惫/害怕!
  let stK = makeBattle(aa, foe, {seed: 402});
  stK.fighters[0].hp = 500; // < 600
  stK.fighters[0].statuses.push({id: 6, turns: 2}); // 疲惫
  stK = stepBattle(stK, [WAIT, WAIT], data);
  assert.equal(stK.fighters[0].hp, 1200, '宽恕之刻带异常应回复 2/3 最大体力（500+800->1200）');
  assert.equal(stK.fighters[0].statuses.some(s => s.id === 6), false, '宽恕之刻应解除疲惫状态');

  // (c) 1792 圣临巡礼 live capture exact math: Light/Shadow(69) vs Light(12) ratio=0.625 -> no shield: 300*0.625=187 dmg & 300 shield!
  const lightFoe = dummyCfg({monsterId: 3711, stats: {hp: 3000, atk: 300, def: 350, spAtk: 300, spDef: 350, spd: 100}});
  let st1792 = makeBattle(aa, lightFoe, {seed: 403});
  st1792 = stepBattle(st1792, [27925, WAIT], data);
  // Note: 27925 also activates 1695 (4t eat moon: full HP -> 1/3 maxHp percent = 400); 1792 deals floor(300 * 0.625) = 187!
  assert.equal(st1792.fighters[0].shield, 300, '1792 无盾时应获得 300 点额定护盾（而非实发伤害 187）');
  assert.equal(3000 - st1792.fighters[1].hp, 187 + 400, '1792 对光系应精确打出 187 属伤 + 1695 满血 400 百伤');

  // (d) 1791 归途: clears ONLY shields (preserves barriers!), >600 total -> 100% percent dmg
  let st1791 = makeBattle(aa, foe, {seed: 404});
  st1791.fighters[0].shield = 300;
  st1791.fighters[0].barrier = 200;
  st1791.fighters[1].shield = 400; // total = 700 > 600 -> 100% = 700 percent dmg!
  st1791.fighters[1].barrier = 0;
  st1791 = stepBattle(st1791, [35794, WAIT], data);
  assert.equal(st1791.fighters[0].shield, 0);
  assert.equal(st1791.fighters[1].shield, 0);
  assert.equal(st1791.fighters[0].barrier, 200, '1791 不应消除护罩');

  // (e) 1793 终末·时之彼端: >777 lethal skill hit heals back to full HP!
  let st1793 = makeBattle(
    cleanCfg(4355, {stats: {hp: 1000, atk: 200, def: 150, spAtk: 400, spDef: 150, spd: 500}}),
    dummyCfg({stats: {hp: 4000, atk: 900, def: 350, spAtk: 900, spDef: 350, spd: 100}}),
    {seed: 405},
  );
  st1793.fighters[0].stages.def = 1; // disable dodge so hit lands
  st1793 = stepBattle(st1793, [35796, 38550], data);
  assert.ok(st1793.fighters[1]._thisRoundAttackDmgDealt > 777, '对手应打出高于 777 的致死红伤');
  assert.equal(st1793.fighters[0].hp, 1000, '1793 受到高于 777 致死技能伤害时应主动回满体力保命');
});

// ===========================================================================
// 5. 4648 星光·鲁斯王 (effectIcon:1848)
// ===========================================================================

test('4648 星光·鲁斯王: 全必爆、天敌登场/攻击挂3t不可断星海之浸(封属/50%追伤/草系100%真伤)、100级限1次复活、10020克制精确2倍重写', () => {
  const lsw = cleanCfg(4648, {stats: {hp: 1100, atk: 500, def: 350, spAtk: 200, spDef: 350, spd: 300}});
  // Natural predator check: Water(2) vs Fire(3) -> 2x > 1 -> 星海之浸 applied on entry!
  const fireFoe = dummyCfg({monsterId: 4622, stats: {hp: 3000, atk: 400, def: 350, spAtk: 400, spDef: 350, spd: 200}});
  let stPred = makeBattle(lsw, fireFoe, {seed: 501});
  assert.equal(hasStarSeaMark(stPred.fighters[1]), true, '水系对火系天敌登场应自动附加星海之浸');
  // 星海之浸 cannot be cleared by clearRoundEffects!
  clearRoundEffects(stPred.fighters[1]);
  assert.equal(hasStarSeaMark(stPred.fighters[1]), true, '星海之浸不可被断回合消除');
  // 星海之浸 blocks foe's status move (Cat=4: 28659)!
  stPred = stepBattle(stPred, [WAIT, 28659], data);
  assert.equal(stPred.lastTurnSkillFailed[1], true, '星海之浸应令对手属性技能无效');

  // Match 5 T8 exact live capture reproduction: take lethal red dmg -> Lv100 revive (100% HP/PP + maxHp shield & barrier) -> -6 prio 10020 克制 deals EXACT 2x dmg!
  const nuker = dummyCfg({
    monsterId: 3711,
    stats: {hp: 50000, atk: 200, def: 350, spAtk: 1400, spDef: 350, spd: 500},
  });
  let stCounter = makeBattle(cleanCfg(4648, {stats: {hp: 1099, atk: 500, def: 200, spAtk: 200, spDef: 200, spd: 200}}), nuker, {seed: 502});
  stCounter.fighters[1].stages.spAtk = 5;
  stCounter.fighters[0].moves[0].pp = 1;
  stCounter = stepBattle(stCounter, [10020, 38318], data);
  const rawRedTaken = stCounter.fighters[0]._roundRedDmgTaken;
  const counterDealt = stCounter.fighters[0]._thisRoundAttackDmgDealt;
  assert.ok(rawRedTaken > 1099, `对手应打出溢出致死红伤（如实机 Match 5 T8 5085 伤），实测 ${rawRedTaken}`);
  assert.equal(stCounter.fighters[0].hp, 1099, '100 级免死复活应回满 1099 体力');
  assert.equal(stCounter.fighters[0].shield, 1099, '复活应获得等同最大体力的护盾');
  assert.equal(stCounter.fighters[0].barrier, 1099, '复活应获得等同最大体力的护罩');
  assert.equal(stCounter.fighters[0].moves[0].pp, stCounter.fighters[0].moves[0].maxPp, '复活应恢复所有技能 PP');
  assert.equal(stCounter.fighters[1].stages.spAtk, 0, '复活应消除对手能力提升状态');
  assert.equal(counterDealt, rawRedTaken * 2, `10020 克制应精确重写为受击红伤 2 倍（含溢出伤且不叠暴击）: ${rawRedTaken}*2=${rawRedTaken * 2} vs ${counterDealt}`);

  // Grass burst: 星海之浸 on Grass target disappears and deals 100% true damage!
  const grassFoe = dummyCfg({monsterId: 3613, stats: {hp: 5000, atk: 300, def: 400, spAtk: 300, spDef: 400, spd: 100}});
  let stGrass = makeBattle(lsw, grassFoe, {seed: 503});
  stGrass.fighters[1].traitState ??= {};
  stGrass.fighters[1].traitState['lusiwang:starSea'] = {k: 'turns', a: 1, p: 0, l: 3, b: 0, e: 0};
  stGrass = stepBattle(stGrass, [37387, WAIT], data); // 37387 attack -> bursts StarSea (100% true dmg), then 4648 re-applies 3t StarSea after attack!
  const red = stGrass.fighters[0]._thisRoundAttackDmgDealt;
  assert.equal(5000 - stGrass.fighters[1].hp, red * 2, '草系带星海之浸受击应爆印附加 100% 真实伤害');

  // 1172 星光·浪打千击: 5~10 hits, 20% each -> atk/spd/acc +1 synchronously + 1206 20%/30%/40% maxHp percent dmg!
  let stFifth = makeBattle(lsw, dummyCfg({stats: {hp: 5000, atk: 300, def: 500, spAtk: 300, spDef: 500, spd: 100}}), {seed: 504});
  stFifth = stepBattle(stFifth, [37381, WAIT], data);
  assert.equal(stFifth.fighters[0].stages.atk, stFifth.fighters[0].stages.spd, '1172 攻速命应同步强化');
  assert.equal(stFifth.fighters[0].stages.atk, stFifth.fighters[0].stages.accuracy, '1172 攻速命应同步强化');
  assert.equal(stFifth.fighters[0].stages.def, 0, '1172 不应强化防御');
  assert.equal(hasStarSeaMark(stFifth.fighters[1]), true, '使用攻击技能后应附加 3 回合星海之浸');
});
