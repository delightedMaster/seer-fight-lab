import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from '../../data.mjs';
import {createBattle, stepBattle, cloneBattleState, support, canUseMoveSlot} from '../../engine.mjs';
import {auraPriority} from '../../effects/registry.mjs';
import {hasKuangbao, applyStatus} from '../../statuses.mjs';
import {loadReadyRoster} from '../../../rl/roster.mjs';

const data = loadData();
const moveById = new Map(data.moves.map(m => [m.ID, m]));

test('虐饕伏苍斩：耗血后保底、终伤吸血、免弱补偿与先制绑定', () => {
  const stats = {hp: 1000, atk: 1, def: 1000, spAtk: 1, spDef: 1000, spd: 300};
  const ink = {monsterId: 3586, moveIds: [31894, 26056, 26057, 38119, 31897], stats, soul: {mode: 'off'}};
  const foe = {
    monsterId: 3056, moveIds: [19366, 24779, 24780, 19368, 19369],
    stats: {...stats, hp: 2000}, resistance: {fixedPct: 35}, soul: {mode: 'off'},
  };
  const start = (targetConfig = foe) => {
    const state = createBattle({seed: 83, mode: 'experimental', teams: [[ink, foe], [targetConfig, ink]]}, data);
    state.fighters[0].hp = 600;
    return state;
  };
  const wait = {type: 'item', item: 'pp'};
  const attack = state => stepBattle(state, [38119, wait], data);

  const normal = attack(start());
  assert.deepEqual(normal.fighters.map(f => f.hp), [1000, 965], '红伤 840 + 抗性后固伤 195');
  const next = stepBattle(normal, [wait, wait], data);
  assert.equal(auraPriority(next.fighters[1], moveById.get(19366), next.fighters[0]), -2);
  const switched = stepBattle(next, [{type: 'switch', slot: 1}, wait], data);
  assert.equal(auraPriority(switched.fighters[1], moveById.get(19366), switched.fighters[0]), 0);

  const shielded = start();
  shielded.fighters[0].shield = 300;
  const spentShield = attack(shielded);
  assert.equal(spentShield.fighters[0].shield, 0);
  assert.equal(spentShield.fighters[1].hp, 1325, '有盾时不扣血：红伤 480 + 固伤 195');

  const weakened = start();
  const target = weakened.fighters[1];
  for (const key of Object.keys(target.stages)) target.stages[key] = -6;
  const cappedStages = attack(weakened);
  assert.deepEqual(cappedStages.fighters.map(f => f.hp), [300, 1385], '有弱化：红伤 420 + 固伤 195，不回血');
  assert.ok(!cappedStages.fighters[1].effects.some(fx => fx.id === 2351), '已到 -6 不算免弱');

  const immune = start();
  immune.fighters[1].effects.push({id: 47, kind: 'turn', turns: 4, bind: 'self', spec: {op: 'statDownImmune'}});
  const locked = attack(immune);
  assert.ok(locked.fighters[1].effects.some(fx => fx.id === 2351 && fx.turns === 2 && fx.spec.op === 'switchBlock'));
  assert.throws(() => stepBattle(locked, [wait, {type: 'switch', slot: 1}], data), /无法主动切换/);
  const stillLocked = stepBattle(locked, [wait, wait], data);
  assert.throws(() => stepBattle(stillLocked, [wait, {type: 'switch', slot: 1}], data), /无法主动切换/);
  const unlocked = stepBattle(stillLocked, [wait, wait], data);
  assert.equal(stepBattle(unlocked, [wait, {type: 'switch', slot: 1}], data).active[1], 1);

  const lethal = start();
  lethal.fighters[1].hp = 500;
  const overkill = attack(lethal);
  assert.deepEqual(overkill.fighters.map(f => f.hp), [1000, 0], '红伤 840，吸血不受对手剩余 500 HP 限制');

  const reduced = start();
  reduced.fighters[1].effects.push({id: 491, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 50}});
  assert.deepEqual(attack(reduced).fighters.map(f => f.hp), [720, 1385], '红伤减至 420，吸血不计固伤');

  const targetShielded = start();
  targetShielded.fighters[1].shield = 200;
  assert.deepEqual(attack(targetShielded).fighters.map(f => f.hp), [940, 1165], '只按穿过护盾的 640 红伤吸血');

  const suited = start({...foe, equipment: {suit: 'chenxi_zhixing'}});
  suited.fighters[1].hp = 500;
  suited.fighters[1].stages.atk = -1;
  assert.equal(attack(suited).fighters[1].hp, 0, '336 红伤 + 195 固伤应在晨曦受击回血前完成击败');
});

function fullCfg(monsterId, soulId, moveIds, extra = {}) {
  return {monsterId, moveIds, soul: {mode: 'model', id: soulId}, ...extra};
}

test('All READY roster monsters load with upgraded optimal move sets and strict support', () => {
  const {roster} = loadReadyRoster(data);
  assert.ok(roster.length >= 30, `expected >=30 READY monsters, got ${roster.length}`);
  const expectedFirst = new Map([
    [4186, [38148, 38147, 29188, 29187, 37295]],
    [3550, [31577, 25898, 25899, 31581, 31582]],
    [3896, [37872, 26809, 26810, 33462, 33463]],
    [3516, [38008, 29102, 25873, 38009, 38010]],
    [4000, [38420, 29371, 38421, 38422, 38423]],
    [3711, [38317, 29299, 26358, 38318, 38319]],
    [4800, [38086, 29149, 29150, 38087, 38088]],
    [3586, [31894, 26056, 26057, 38119, 31897]],
    [3788, [32907, 26542, 26543, 32911, 32912]],
    [3673, [26274, 26275, 32340, 32336, 32341]],
    [4643, [37349, 28723, 28722, 37352, 37353]],
    [4911, [38417, 29369, 29370, 38418, 38419]],
    [3524, [38074, 29142, 25892, 38075, 38076]],
  ]);
  for (const [id, moves] of expectedFirst) {
    const entry = roster.find(r => r.id === id);
    assert.ok(entry, `missing monster ${id}`);
    assert.deepEqual(entry.moveIds, moves, `${entry.name} optimal moveIds mismatch`);
    for (const mid of moves) {
      const res = support(moveById.get(mid), data);
      assert.equal(res.ok, true, `${entry.name} move ${mid} failed support: ${res.reasons.join('; ')}`);
    }
  }
});

test('天启帝君 (3550 / 849): 4 条光环全部生效 (1299/1300/1303/1304)、1298 消强扣场下、帝君之阵属性技触发与出战时点', () => {
  const tianqi = fullCfg(3550, 'effectIcon:849', [31577, 25898, 25899, 31581, 31582]);
  const mateA = fullCfg(4995, 'effectIcon:2144', [38548, 29463, 29464, 38549, 38550]);
  const foeA = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const foeB = fullCfg(4911, 'effectIcon:2097', [38417, 29369, 29370, 38418, 38419]);

  const b0 = createBattle({seed: 7, mode: 'experimental', teams: [[tianqi, mateA], [foeA, foeB]]}, data);
  // 出战时帝君之罚已扣敌方场下 foeB 1/3 血
  const foeBPostDeployHp = b0.teams[1][1].hp;
  assert.ok(foeBPostDeployHp < b0.teams[1][1].maxHp, '出战时帝君之罚应先削敌方场下 1/3 血');

  // 1) 轮回之狱 (25898): 属性技能也触发帝君之阵回血+粉伤；且挂上 1299/1300 光环
  const c1 = cloneBattleState(b0);
  c1.fighters[0].hp = Math.floor(c1.fighters[0].maxHp * 0.7);
  c1.teams[0][1].hp = Math.floor(c1.teams[0][1].maxHp * 0.5);
  const foeHpBefore = c1.fighters[1].hp;
  const b1 = stepBattle(c1, [25898, {type: 'item', item: 'pp'}], data);
  assert.ok(b1.fighters[1].hp < foeHpBefore, '帝君之阵应在使用属性技后也造成百分比伤害');
  assert.ok(b1.fighters[0].hp > c1.fighters[0].hp, '帝君之阵应在使用属性技后回复自身体力');

  // 1299: 对手使用属性技时回复己方场下 100 血；对手低伤攻击(<300)削敌方场下 100 血
  const mateHpBeforeStatus = b1.teams[0][1].hp;
  const b2 = stepBattle(b1, [{type: 'item', item: 'pp'}, 24779], data);
  assert.equal(b2.teams[0][1].hp, Math.min(b2.teams[0][1].maxHp, mateHpBeforeStatus + 100), '1299 对手用属性技应回己方场下 100 血');

  const cLowHit = cloneBattleState(b1);
  cLowHit.fighters[1].stages.atk = -6;
  const foeBHpBefore = cLowHit.teams[1][1].hp;
  const bLow = stepBattle(cLowHit, [{type: 'item', item: 'pp'}, 19366], data);
  assert.equal(bLow.teams[1][1].hp, Math.max(1, foeBHpBefore - 100), '1299 对手低伤攻击(<300)应削敌方场下 100 血');

  // 1300: 受击伤害 > 280 时随机附加 2 种异常（或对手免控时清回合）
  const cHighHit = cloneBattleState(b1);
  cHighHit.fighters[0].maxHp = 2000; cHighHit.fighters[0].hp = 2000;
  cHighHit.fighters[1].stages.atk = 6;
  cHighHit.fighters[1].effects.push({id: 48, kind: 'round', turns: 3, hits: null, shield: null, bind: 'self'});
  cHighHit.fighters[1].effects.push({id: 44, kind: 'round', turns: 3, hits: null, shield: null, bind: 'self'});
  const bHigh = stepBattle(cHighHit, [{type: 'item', item: 'pp'}, 19369], data);
  assert.ok(2000 - bHigh.fighters[0].hp > 280, '受击伤害应 > 280');
  assert.equal(bHigh.fighters[1].effects.some(e => e.id === 44), false, '1300 受高伤(>280)且异常被免疫时应补偿消除对手回合类效果');

  // 1303 (终焉时刻): 4 回合每回合末固定伤害吸取 1/3 体力；自身满血时给己方场下回 100 血
  const c3 = cloneBattleState(b0);
  c3.fighters[0].hp = c3.fighters[0].maxHp;
  c3.teams[0][1].hp = Math.floor(c3.teams[0][1].maxHp * 0.5);
  const mateHp3 = c3.teams[0][1].hp;
  const foeHp3 = c3.fighters[1].hp;
  const b3 = stepBattle(c3, [25899, {type: 'item', item: 'pp'}], data);
  assert.ok(b3.fighters[1].hp < foeHp3 - Math.floor(c3.fighters[1].maxHp / 4), '1303 回合末应吸取对手 1/3 体力');
  assert.equal(b3.teams[0][1].hp, Math.min(b3.teams[0][1].maxHp, mateHp3 + 100), '1303 满血吸取时应为己方场下精灵回复 100 血');

  // 1304: 下 2 回合攻击忽略对手 25% 双防 (比较带 1304 光环 vs 去掉光环的伤害)
  const cDefOn = cloneBattleState(b3);
  cDefOn.fighters[1].stages.def = 0;
  cDefOn.fighters[1].hp = 3000; cDefOn.fighters[1].maxHp = 3000;
  const cDefOff = cloneBattleState(cDefOn);
  cDefOff.fighters[0].effects = cDefOff.fighters[0].effects.filter(e => e.spec?.op !== 'ignoreDefPct');
  const rOn = stepBattle(cDefOn, [31581, {type: 'item', item: 'pp'}], data, undefined, {meanRoll: true});
  const rOff = stepBattle(cDefOff, [31581, {type: 'item', item: 'pp'}], data, undefined, {meanRoll: true});
  assert.ok((3000 - rOn.fighters[1].hp) > (3000 - rOff.fighters[1].hp), '1304 应忽略对手 25% 双防提高攻击伤害');

  // 1298 (天地尽灭): 消强成功扣除敌方随机场下精灵 1/4 最大体力（留 1 血）
  const c4 = cloneBattleState(b0);
  c4.fighters[1].stages.atk = 2;
  const foeBHp4 = c4.teams[1][1].hp;
  const b4 = stepBattle(c4, [31577, {type: 'item', item: 'pp'}], data);
  assert.equal(b4.fighters[1].stages.atk, 0, '1298 应消除对手能力提升');
  assert.equal(b4.teams[1][1].hp, Math.max(1, foeBHp4 - Math.floor(c4.teams[1][1].maxHp / 4)), '1298 消强成功应扣敌方场下 1/4 最大体力');
});

test('镇世·乔特鲁德 (4186 / 2028): 受异常尝试分支、免控收窄、玄源全伤害斩杀不回血及觉醒 4 技', () => {
  const qiao = fullCfg(4186, 'effectIcon:2028', [38148, 38147, 29188, 29187, 37295]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 19, mode: 'experimental', fighters: [qiao, foe]}, data);

  // 1) 当回合受到异常附加尝试（即使被免控挡掉没挂上）：走回合结束后回 20% 血 + 吸 PP
  const c1 = cloneBattleState(b0);
  c1.fighters[0].hp = Math.floor(c1.fighters[0].maxHp * 0.5);
  c1.fighters[0].effects.push({id: 48, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
  const logs = [];
  const applied = applyStatus(c1.fighters[0], 5, 2, t => logs.push(t), c1.fighters[1], false, () => 0.5);
  assert.equal(applied, false, '免控挡掉麻痹');
  assert.equal(c1.fighters[0]._statusAttemptedThisRound, true, '即使被免控挡掉也应记录当回合受异常尝试');
  const hpBefore = c1.fighters[0].hp;
  const b1 = stepBattle(c1, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  assert.ok(b1.fighters[0].hp >= hpBefore + Math.floor(c1.fighters[0].maxHp * 0.2), '受异常尝试回合结束后应回复 20% 血');

  // 2) 玄源之龍：非致死伤害后对手残血 < 20% 白龙上限 -> 改血归 0 穿常规免死 + 只加 20% 上限不回血
  const c2 = cloneBattleState(b0);
  const maxBefore = c2.fighters[0].maxHp;
  c2.fighters[0].hp = Math.floor(maxBefore * 0.6);
  const hpStart2 = c2.fighters[0].hp;
  c2.fighters[1].stages.spDef = 6;
  c2.fighters[1].hp = Math.floor(maxBefore * 0.18);
  const b2 = stepBattle(c2, [38148, {type: 'item', item: 'pp'}], data);
  assert.equal(b2.fighters[1].hp, 0, '玄源之龍应斩杀残血对手');
  if (b2.fighters[0].traitState?.['qiao:xuanyuan']?.a === 0) {
    assert.equal(b2.fighters[0].maxHp, maxBefore + Math.floor(maxBefore * 0.2), '玄源牺牲应提升 20% 体力上限');
    assert.ok(b2.fighters[0].hp <= hpStart2, `玄源牺牲只加体力上限、绝不回血 (start=${hpStart2}, got=${b2.fighters[0].hp})`);
  }

  // 3) 2359 / 2358: 金祖/玄源阵亡时 0-PP 可选且分别穿盔/无视强化
  const c3 = cloneBattleState(b0);
  c3.fighters[0].traitState['qiao:jinzu'].a = 0;
  c3.fighters[0].traitState['qiao:xuanyuan'].a = 0;
  const sJinlin = c3.fighters[0].moves.find(m => m.id === 38148);
  const sXuanyu = c3.fighters[0].moves.find(m => m.id === 38147);
  sJinlin.pp = 0;
  sXuanyu.pp = 0;
  assert.equal(canUseMoveSlot(c3.fighters[0], sJinlin), true, '金祖阵亡时金鳞开天应不受 PP 限制');
  assert.equal(canUseMoveSlot(c3.fighters[0], sXuanyu), true, '玄源阵亡时玄羽悼唁应不受 PP 限制');

  // 4) 2361 (玄羽悼唁): 吸强追加自身狂暴(id 36)，当回合即可吃狂暴翻倍
  const c4 = cloneBattleState(b0);
  c4.fighters[1].stages.atk = 2;
  c4.fighters[1].maxHp = 4000; c4.fighters[1].hp = 4000;
  const b4 = stepBattle(c4, [38147, {type: 'item', item: 'pp'}], data);
  assert.equal(hasKuangbao(b4.fighters[0]), true, '2361 吸强成功应令自身陷入狂暴');

  // 5) 1932 + 1531 (真血神湮): 免疫反弹除狂暴外异常，且 5 回合出手附 20% 最大体力真伤
  const c5 = cloneBattleState(b0);
  const b5 = stepBattle(c5, [29188, {type: 'item', item: 'pp'}], data);
  assert.equal(applyStatus(b5.fighters[0], 5, 2, () => {}, b5.fighters[1], false, () => 0.5), false, '1932 应免疫并反弹麻痹');
  assert.equal(applyStatus(b5.fighters[0], 36, 2, () => {}, b5.fighters[1], false, () => 0.5), true, '1932 不免疫狂暴');

  // 6) 2360 + 1414 (王·龙予狂宴): 消除成功获通用挡伤+反弹等量真伤；断双方回合令双方狂暴
  const c6 = cloneBattleState(b0);
  c6.fighters[1].shield = 300;
  c6.fighters[1].effects.push({id: 44, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
  const b6 = stepBattle(c6, [29187, {type: 'item', item: 'pp'}], data);
  assert.equal(b6.fighters[1].shield, 0, '2360 应消除对手护盾');
  assert.equal(hasKuangbao(b6.fighters[0]), true, '1414 断回合成功应令自身狂暴');
  assert.equal(hasKuangbao(b6.fighters[1]), true, '1414 断回合成功应令对手狂暴');
  assert.ok(b6.fighters[0].attackDamageImmuneHits >= 1, '2360 消除成功应获得免疫下次攻击伤害（走伤害管线以触发弹伤）');
});

test('伽玛星魂 二律背反 (1784): 通用挡非暴击伤且后出手延续到下回合', () => {
  const gamma = fullCfg(3896, 'effectIcon:1959', [37872, 26809, 26810, 33462, 33463]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const b0 = createBattle({seed: 31, mode: 'experimental', fighters: [gamma, foe]}, data);
  // 让伽玛后出手（速度大幅降低，对手也用先手 19366）
  b0.fighters[0].stats.spd = 100;
  b0.fighters[1].stats.spd = 900;
  const b1 = stepBattle(b0, [37872, 19366], data);
  // 后出手 1784 应延续到下回合 (初始 2 回合，回合末扣 1 剩余 1)
  const nc = b1.fighters[0].effects.find(e => e.spec?.op === 'nonCritBlock');
  assert.ok(nc && nc.turns >= 1, '伽玛后出手二律背反 1784 应延续到下回合');
  // 下回合对手非暴击攻击被 1784 挡掉
  const gammaHpBefore = b1.fighters[0].hp;
  const b2 = stepBattle(b1, [{type: 'item', item: 'pp'}, 19366], data, undefined, {meanRoll: true});
  assert.equal(b2.fighters[0].hp, gammaHpBefore, '1784 应挡下对手非致命一击攻击伤害');
});

test('薇尔诗 沙海之萌芽 (2488/2498/1347/2492) & 圣光莫妮卡 觉醒 3 技 (736/1485/2429/2427/1909)', () => {
  // 薇尔诗 2492 0==0 触发锁切+封属；2498 断回合未触发异常增伤；2488 上回合真伤变神灵系
  const wei = fullCfg(4000, 'effectIcon:2098', [38420, 29371, 38421, 38422, 38423]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const bw0 = createBattle({seed: 55, mode: 'experimental', fighters: [wei, foe]}, data);
  bw0.fighters[0].shield = 0; bw0.fighters[0].barrier = 0;
  bw0.fighters[1].shield = 0; bw0.fighters[1].barrier = 0;
  bw0.fighters[1].maxHp = 5000; bw0.fighters[1].hp = 5000;
  bw0.fighters[1].effects.push({id: 48, kind: 'round', turns: 3, hits: null, shield: null, bind: 'self'});
  bw0.fighters[1].stages.atk = 2;
  bw0.roundTrueDmg = 100; // 上回合受过真伤 -> 本回合 prevRoundTrueDmg > 0
  const bw1 = stepBattle(bw0, [38420, {type: 'item', item: 'pp'}], data);
  assert.ok(bw1.fighters[1].effects.some(e => e.spec?.op === 'switchBlock'), '2492 0==0 应触发锁切');
  assert.ok(bw1.fighters[1].effects.some(e => e.spec?.op === 'blockStatus'), '2492 0==0 应触发封属');
  assert.equal(bw1.fighters[1].stages.atk, -2, '1347 应反转对手能力提升');

  // 圣光莫妮卡 1485 (万籁悦性): 对手无强化时既不触发睡眠也不触发空定（不受 1485 任何控场）
  const monica = fullCfg(3711, 'effectIcon:2072', [38317, 29299, 26358, 38318, 38319]);
  const bmNoUp = createBattle({seed: 62, mode: 'experimental', fighters: [monica, foe]}, data);
  const bmNoUp1 = stepBattle(bmNoUp, [38317, {type: 'item', item: 'pp'}], data);
  assert.equal(bmNoUp1.fighters[1].statuses.some(s => s.id === 8 || s.id === 40 || s.id === 36), false, '1485 对手无能力提升时不应附加睡眠或空定');

  // 圣光莫妮卡 2427 耗半宁界封属 + 1909 满血且高半血回合末再满血
  const bm0 = createBattle({seed: 61, mode: 'experimental', fighters: [monica, foe]}, data);
  assert.equal(bm0.fighters[0].traitState?.['counter:ningjie']?.n, 4, '莫妮卡登场应有 4 道宁界之律');
  bm0.fighters[0].hp = Math.floor(bm0.fighters[0].maxHp * 0.6); // > 50%
  const bm1 = stepBattle(bm0, [38318, 19366], data);
  assert.equal(bm1.fighters[0].traitState?.['counter:ningjie']?.n, 2, '2427 消耗一半宁界 (4->2)');
  assert.equal(bm1.fighters[0].hp, bm1.fighters[0].maxHp, '1909 高半血回合结束后应再次重置为满血');
  assert.ok(bm1.fighters[0].effects.some(e => e.id === 2427 && e.spec?.op === 'blockStatus'), '2427 应附加剩余层数回合封属');
});

test('混沌地王 (2319)、英卡洛斯 (2353/2350)、混元天尊 (789/1431)、无极圣武 (2345/2195/2342)、乔列尼德 (1289)', () => {
  // 2319: 对手免粉(天启帝君) -> 先加封邪之嶂再种留魂之蛊
  const lai = fullCfg(3516, 'effectIcon:1985', [38008, 29102, 25873, 38009, 38010]);
  const tianqi = fullCfg(3550, 'effectIcon:849', [31577, 25898, 25899, 31581, 31582]);
  const bl0 = createBattle({seed: 81, mode: 'experimental', fighters: [lai, tianqi]}, data);
  const bl1 = stepBattle(bl0, [38009, {type: 'item', item: 'pp'}], data);
  assert.ok((bl1.fighters[0].traitState?.['counter:fengxie']?.n ?? 0) >= 1, '2319 对手免粉时自身应获封邪之嶂');
  assert.ok((bl1.fighters[1].traitState?.['counter:liuhunGu']?.n ?? 0) >= 1, '2319 对手免粉时应为其种留魂之蛊');

  // 2353 + 2350 (英卡洛斯 虐饕伏苍斩): 无盾扣 30% 体力不致死 + 保底红伤 + 对手无弱化吸血
  const ink = fullCfg(3586, 'effectIcon:879', [31894, 26056, 26057, 38119, 31897]);
  const foe = fullCfg(3056, 'effectIcon:410', [19366, 24779, 24780, 19368, 19369]);
  const bi0 = createBattle({seed: 83, mode: 'experimental', fighters: [ink, foe]}, data);
  bi0.fighters[0].shield = 0;
  bi0.fighters[0].hp = 100; // 低血，2353 最多扣到 1，不自杀；已损血大，2350 保底红伤极高且回血
  bi0.fighters[1].maxHp = 4000; bi0.fighters[1].hp = 4000;
  const bi1 = stepBattle(bi0, [38119, {type: 'item', item: 'pp'}], data);
  assert.ok(bi1.fighters[0].hp > 1, '2353 不致死且 2350 对手无弱化时应吸血回血');
  assert.ok(4000 - bi1.fighters[1].hp >= 600, '2350 保底红伤应按已损体力 120% 生效');

  // 2345 / 2195 / 2342 (无极圣武 鋭武铭戈): 英雄之耀>=3 免 PP，消强每级附 40 固伤，断回合先-2
  const wuji = fullCfg(4800, 'effectIcon:2009', [38086, 29149, 29150, 38087, 38088]);
  const bw0 = createBattle({seed: 85, mode: 'experimental', fighters: [wuji, foe]}, data);
  bw0.fighters[0].traitState['counter:heroGlory'].n = 3;
  const s38086 = bw0.fighters[0].moves.find(m => m.id === 38086);
  s38086.pp = 0;
  assert.equal(canUseMoveSlot(bw0.fighters[0], s38086), true, '2345 英雄之耀>=3 鋭武铭戈应免 PP');
  bw0.fighters[1].stages.atk = 3;
  bw0.fighters[1].effects.push({id: 44, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
  const bw1 = stepBattle(bw0, [38086, {type: 'item', item: 'pp'}], data);
  assert.equal(bw1.fighters[1].stages.atk, 0, '2342 应消除对手强化');
  assert.ok(bw1.fighters[1].effects.some(e => e.id === 2195 && e.spec?.op === 'priority' && e.spec?.a === -2), '2195 断回合成功应挂对手下 2 回合先-2');

  // 1289 (乔列尼德 洪荒龙威): 双倍弹弱并附加对手下 1 次技能无效
  const qln = fullCfg(3524, 'effectIcon:2005', [38074, 29142, 25892, 38075, 38076]);
  const bq0 = createBattle({seed: 89, mode: 'experimental', fighters: [qln, foe]}, data);
  bq0.fighters[0].stages.atk = -2;
  const bq1 = stepBattle(bq0, [25892, {type: 'item', item: 'pp'}], data);
  assert.equal(bq1.fighters[0].stages.atk, 0, '1289 应解除自身弱化');
  assert.equal(bq1.fighters[1].stages.atk, -4, '1289 应双倍反馈给对手 (-4)');
  assert.ok(bq1.fighters[1].effects.some(e => e.id === 1289 && e.spec?.op === 'blockAttack'), '1289 反馈成功应令对手下 1 次技能无效');

  // 789 + 1431 (混元天尊 神泣): 断回合成功对手下 2 回合受伤翻倍
  const hunyuan = fullCfg(3788, 'effectIcon:1061', [32907, 26541, 26542, 32910, 32912]);
  const bh0 = createBattle({seed: 91, mode: 'experimental', fighters: [hunyuan, foe]}, data);
  bh0.fighters[1].effects.push({id: 44, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
  const bh1 = stepBattle(bh0, [32907, {type: 'item', item: 'pp'}], data);
  assert.ok(bh1.fighters[1].effects.some(e => e.id === 789 && e.spec?.op === 'incoming' && e.spec?.pct === -100), '789 断回合成功应令对手下 2 回合受伤翻倍');
});
