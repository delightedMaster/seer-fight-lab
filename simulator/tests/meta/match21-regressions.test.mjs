import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from '../../data.mjs';
import {createBattle, stepBattle, replayObservedTurn} from '../../engine.mjs';
import {hasBafangZhenwudi} from '../../traits/meta-ops-b4b.mjs';

const data = loadData();
const WAIT = 10001;

function cfg(monsterId, soulId, moveIds, extra = {}) {
  return {
    monsterId,
    soul: soulId ? {mode: 'model', id: soulId} : {mode: 'off'},
    moveIds,
    stats: {hp: 1000, atk: 400, def: 350, spAtk: 400, spDef: 350, spd: 300},
    ...extra,
  };
}

test('M21 #1 & #2: 4995 玄武回合初免控次数不无限叠加（上限1），且先手 1->0 不触发回满 PP 与八方真武帝', () => {
  const xw = cfg(4995, 'effectIcon:2144', [38548, 38549, 29463, 29464, 38550], {
    stats: {hp: 1000, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 400},
  });
  const foe = cfg(3577, 'effectIcon:881', [31844, 26032, 31845, 31846, 31847], {
    stats: {hp: 1000, atk: 400, def: 350, spAtk: 200, spDef: 350, spd: 200},
  });
  let st = createBattle({seed: 2101, mode: 'experimental', fighters: [xw, foe]}, data);
  st.fighters[1].moves[1].pp = 1; // 26032 PP=1 (lowest)
  st.fighters[0].moves[0].pp = 10;

  // Turn 1: 玄武先手，foe 26032 1->0 -> 玄武不应回满 PP，不应获得八方真武帝
  st = stepBattle(st, [38548, 31847], data);
  assert.equal(st.fighters[1].moves[1].pp, 0, '对手最低 PP 技能应被扣至 0');
  assert.equal(st.fighters[0].moves[0].pp, 9, '1->0 不应回满玄武 PP');
  assert.equal(hasBafangZhenwudi(st.fighters[0]), false, '1->0 不应触发八方真武帝');

  // Run 3 more idle turns with no stat-ups: immuneStatusCharges (id 2144) must NOT stack > 1
  for (let k = 0; k < 3; k++) {
    st = stepBattle(st, [{type: 'item', item: 'pp'}, {type: 'item', item: 'pp'}], data);
  }
  const immCharges = st.fighters[0].effects.filter(e => e.id === 2144 && e.spec?.op === 'immuneStatusCharges');
  assert.equal(immCharges.length, 1, '玄武回合初免控次数不应重复 push 多条');
  assert.equal(immCharges[0].spec.left, 1, '玄武回合初免控次数上限应为 1');
});

test('M21 #3: 效果 1297（璨星断刃）消除回合类失败时不误吸取 1/3，仅消除成功且疲惫未触发时吸取', () => {
  const guang = cfg(3577, null, [31844, 26032, 31845, 31846, 31847], {
    stats: {hp: 1000, atk: 500, def: 350, spAtk: 200, spDef: 350, spd: 400},
  });
  const foe = cfg(3673, null, [32336, 26275, 32340, 26274, 32341], {
    stats: {hp: 1200, atk: 200, def: 350, spAtk: 400, spDef: 350, spd: 200},
  });
  // Case A: foe has NO round effects -> 1297 clear fails -> NO 1297 drain (only >280 soul percent dmg)
  let stNoRound = createBattle({seed: 2102, mode: 'experimental', fighters: [guang, foe]}, data);
  stNoRound.fighters[0].hp = 100;
  stNoRound = stepBattle(stNoRound, [31844, {type: 'item', item: 'pp'}], data);
  assert.equal(stNoRound.fighters[0].hp, 100, '对手无回合类效果时，璨星断刃 1297 不应吸取回血');

  // Case B: foe HAS a round effect + status immunity (charge) -> clear succeeds, fatigue blocked -> 1297 drains 1/3
  let stBlocked = createBattle({seed: 2103, mode: 'experimental', fighters: [guang, foe]}, data);
  stBlocked.fighters[0].hp = 100;
  stBlocked.fighters[1].effects.push({id: 191, kind: 'turn', turns: 3, hits: null, shield: null, bind: 'self', spec: {op: 'reflectStatus'}});
  stBlocked.fighters[1].effects.push({id: 1440, kind: 'turn', turns: null, hits: null, shield: null, bind: 'self', countBased: true, spec: {op: 'immuneStatusCharges', left: 1}});
  stBlocked = stepBattle(stBlocked, [31844, {type: 'item', item: 'pp'}], data);
  assert.ok(stBlocked.fighters[0].hp > 100, '消除回合类成功且疲惫被免疫时，1297 应触发 1/3 吸取回血');
});

test('M21 #4: 效果 1119（记忆铭刻）在技效时消强，不误消战之狂热受击后魂印随机强化', () => {
  const xw = cfg(4995, 'effectIcon:2144', [38548, 38549, 29463, 29464, 38550], {
    stats: {hp: 1000, atk: 300, def: 400, spAtk: 200, spDef: 400, spd: 400},
  });
  const zhan = cfg(3586, 'effectIcon:879', [31894, 26056, 26057, 38119, 31897], {
    stats: {hp: 1110, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 200},
  });
  let st = createBattle({seed: 2104, mode: 'experimental', fighters: [xw, zhan]}, data);
  st.fighters[1].shield = 500; // ensures 0 red dmg (< 280) -> 战之狂热 soul grants random 3 stats +1
  for (const k of Object.keys(st.fighters[1].stages)) st.fighters[1].stages[k] = 1;
  st = stepBattle(st, [38548, {type: 'item', item: 'pp'}], data);
  const posCount = Object.values(st.fighters[1].stages).filter(v => v > 0).length;
  assert.equal(posCount, 3, '1119 应先消旧强化，再由战之狂热受击<280 留下随机 3 项 +1');
});

test('M21 #5 & #8: 效果 2351（虐饕伏苍斩）在回合末未击败时点结算，且 907 日志打印实际个数而非 true', () => {
  const zhan = cfg(3586, 'effectIcon:879', [31894, 26056, 26057, 38119, 31897], {
    stats: {hp: 1110, atk: 400, def: 350, spAtk: 200, spDef: 350, spd: 500},
  });
  const xw = cfg(4995, 'effectIcon:2144', [38548, 38549, 29463, 29464, 38550], {
    stats: {hp: 1024, atk: 300, def: 450, spAtk: 200, spDef: 450, spd: 200},
  });
  // Case A (133803_16 T24): 战之狂热先手虐饕伏苍斩 -> 对手后手开 29463（挂 47 免弱），回合末 2351 被 47 免疫不弱化
  let st = createBattle({seed: 2105, mode: 'experimental', fighters: [zhan, xw]}, data);
  st.fighters[1].stages.atk = -1; // so 质点仪式 907 succeeds & logs PP zero count
  st = stepBattle(st, [38119, 29463], data);
  assert.equal(st.fighters[1].stages.def, 0, '对手后手开 47 免弱时，回合末 2351 不应弱化对手');
  assert.ok(st.fighters[1].effects.some(e => e.id === 2351 && e.spec?.op === 'switchBlock' && e.turns === 2), '2351 被后手 47 免疫应补偿 2 回合封切');
  const log907 = st.events.map(e => e.text).find(t => t?.includes('反转成功'));
  assert.ok(log907 && !log907.includes('true') && log907.includes('随机 2 个技能'), `907 日志应打印实际个数而非 true: ${log907}`);

  // Case B (M21 T30): 战之狂热先手虐饕伏苍斩(剩4血) -> 玄武后手质点仪式(反转+清强+47)并后手粉伤击杀战之狂热 -> 圣战祝福断掉玄武47 -> 回合末2351令玄武全-1
  let st30 = createBattle({seed: 2106, mode: 'experimental', fighters: [zhan, xw]}, data);
  st30.fighters[0].hp = 337;
  st30.fighters[1].shield = 300;
  st30.fighters[1].stages.atk = -1;
  st30 = stepBattle(st30, [38119, 29463], data);
  assert.equal(st30.fighters[0].hp, 555, '战之狂热应触发圣战祝福恢复至 555');
  assert.equal(st30.fighters[1].stages.atk, -1, '圣战祝福清掉 47 后，回合末 2351 应给玄武挂上全属性 -1');
  assert.equal(st30.fighters[1].stages.def, -1, '玄武防御应为 -1');
});

test('M21 #6: 效果 433（无始源光）为 skillGate，被睡/吃药未出招时不触发，出招时才触发', () => {
  const guang = cfg(3577, 'effectIcon:881', [31844, 26032, 31845, 31846, 31847], {
    stats: {hp: 881, atk: 400, def: 350, spAtk: 200, spDef: 350, spd: 400},
  });
  const ai = cfg(3673, 'effectIcon:959', [32336, 26275, 32340, 26274, 32341], {
    stats: {hp: 1020, atk: 200, def: 350, spAtk: 400, spDef: 350, spd: 300},
  });
  const plain = cfg(4995, null, [38548, 38549, 29463, 29464, 38550], {
    stats: {hp: 1024, atk: 200, def: 350, spAtk: 200, spDef: 350, spd: 100},
  });
  let st = createBattle({seed: 2107, mode: 'experimental', teams: [[guang], [plain, ai]]}, data);
  // T1: 光之惩戒开无始源光 -> 攻击+2 速度+2 等
  st = stepBattle(st, [26032, {type: 'item', item: 'pp'}], data);
  assert.equal(st.fighters[0].stages.atk, 2);
  // T2: 敌方切艾夏拉 -> 常之劫清强并睡眠，光之惩戒被睡未出招 -> 433 不应再加攻速
  st = stepBattle(st, [31844, {type: 'switch', slot: 1}], data);
  assert.equal(st.fighters[0].stages.atk, 0, '被睡未出招时 433 不应触发攻击+1');
  assert.equal(st.fighters[0].stages.spd, 0, '被睡未出招时 433 不应触发速度+1');
});

test('M21 #7: 回合结束对手已阵亡时，烈焰诅咒(22)与束缚(14)不扣 1/8 粉伤且正常结束', () => {
  const a = cfg(3673, null, [32336, 26275, 32340, 26274, 32341], {
    stats: {hp: 1023, atk: 200, def: 350, spAtk: 500, spDef: 350, spd: 400},
  });
  const b = cfg(4995, null, [38548, 38549, 29463, 29464, 38550], {
    stats: {hp: 200, atk: 200, def: 100, spAtk: 200, spDef: 100, spd: 100},
  });
  let st = createBattle({seed: 2108, mode: 'experimental', fighters: [a, b]}, data);
  st.fighters[0].statuses.push({id: 22, turns: 1}, {id: 14, turns: 1}); // 烈焰诅咒(1) + 束缚(1)
  st = stepBattle(st, [32341, 38550], data);
  assert.equal(st.fighters[1].hp, 0, '对手应被击杀');
  assert.equal(st.fighters[0].hp, 1023, '对手已阵亡时烈焰诅咒与束缚均不应扣 1/8 粉伤');
  assert.equal(st.fighters[0].statuses.length, 0, '烈焰诅咒与束缚应正常到期结束');
});

test('M21 Replay: replayObservedTurn 不凭 no-op damage 给玄武假八方真武帝，且命中时消耗 1434 次数', () => {
  const hunyuan = cfg(3788, 'effectIcon:1061', [32907, 26542, 26543, 32911, 32912]);
  const xw = cfg(4995, 'effectIcon:2144', [38548, 38549, 29463, 29464, 38550]);
  const st = createBattle({seed: 2109, mode: 'experimental', teams: [[hunyuan], [xw]]}, data);
  st.fighters[0].traitState['xin:hp'] = {k: 'counter', a: 1, p: 1000, l: 0, b: 0, e: 0, n: 0}; // 辛已死

  // T1: 混元先手天造草昧(挂 1434 hits:1) -> 玄武后手帕诺·七星阵列(攻击命中)
  replayObservedTurn(st, {
    round: 1,
    switches: [],
    items: [],
    skills: [
      {side: 0, moveId: 26543, damage: 0, crit: false, failed: false},
      {side: 1, moveId: 38550, damage: 200, crit: false, failed: false},
    ],
    endSnapshots: [
      {hp: 800, maxHp: 1000, stages: {atk: 1, def: 1, spAtk: 1, spDef: 1, spd: 1, accuracy: 1}},
      {hp: 1000, maxHp: 1000, stages: {}},
    ],
  }, data);
  assert.equal(hasBafangZhenwudi(st.fighters[1]), false, 'replayObservedTurn 中玄武后手不应因 no-op damage 获假八方真武帝');
  assert.equal(st.fighters[0].effects.some(e => e.id === 1434), false, '天造草昧 1434(hits:1) 应在同回合受击时被消耗，不可泄漏到后续回合');
});
