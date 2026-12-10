import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {loadData} from '../../data.mjs';
import {createBattle, stepBattle, RULE_VERSION} from '../../engine.mjs';
import {effectiveCharacteristicChance} from '../../equipment/characteristics.mjs';
import {loadReadyRoster} from '../../../rl/roster.mjs';
import {
  evaluatePeakStateA,
  evaluateTransitionValueA,
  getTeacherPolicy,
  auditRosterMoveLimitations,
} from '../../../rl/teacher.mjs';

const dataRoot = process.env.SEER_DATA_DIR || fileURLToPath(new URL('../../../data', import.meta.url));
const data = loadData({dataRoot});
const moveById = new Map(data.moves.map(m => [m.ID, m]));

function makeSyntheticWorld() {
  const mkMove = (id, name, category, power, priority = 0, sideEffect = [], sideEffectArg = []) => ({
    ID: id,
    Name: name,
    Category: category,
    Type: 1,
    MaxPP: 20,
    Power: power,
    Priority: priority,
    MustHit: 1,
    Accuracy: 100,
    CritRate: 0,
    SideEffect: sideEffect,
    SideEffectArg: sideEffectArg,
  });
  const moves = [
    mkMove(1, '物攻轻击', 1, 60, 0),
    mkMove(2, '特攻轻击', 2, 60, 0),
    mkMove(3, '物攻重击', 1, 150, 0),
    mkMove(4, '属性空过', 4, 0, 0),
    mkMove(5, '免控护盾', 4, 0, 0, [48], [3]),
    mkMove(6, '狮盔格挡', 4, 0, 1, [46], [1]),
    mkMove(7, '属性观察', 4, 0, 0),
  ];
  const mkMon = (id, name) => ({
    ID: id,
    DefName: name,
    Type: 1,
    HP: 120,
    Atk: 120,
    Def: 100,
    SpAtk: 120,
    SpDef: 100,
    Spd: 100,
    LearnableMoves: {Move: moves.map(m => ({ID: m.ID}))},
  });
  const synthData = {
    monsters: [mkMon(100, '测试甲'), mkMon(101, '测试乙'), mkMon(4797, '极渊DS-001'), mkMon(4762, '湮灭之主·咤克斯')],
    moves,
    effects: [],
    types: [{id: 1, en: ['normal']}],
    relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    gems: [],
    soulCatalog: {available: false, definitions: []},
  };
  const synthMoveById = new Map(moves.map(m => [m.ID, m]));
  return {synthData, synthMoveById};
}

test('DS-001 (4797) 算力乱流 >=100% triggers deterministically under meanRoll: true without EV double-counting', () => {
  const {synthData, synthMoveById} = makeSyntheticWorld();
  const panel = {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200};
  const slowPanel = {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100};

  // 1) DS-001 with 算力乱流 + 颤栗 (100% active-toxic Fear)
  const bTurb = createBattle({
    seed: 1,
    mode: 'experimental',
    fighters: [
      {monsterId: 4797, moveIds: [1, 2, 3, 4], stats: panel, characteristic: 'zhanli'},
      {monsterId: 101, moveIds: [1, 2, 3, 4], stats: slowPanel},
    ],
  }, synthData);
  bTurb.fighters[0].traitState = {
    'ds:compute': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 50},
    'ds:turbulence': {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0},
  };
  const afterTurb = stepBattle(bTurb, [1, 4], synthData, undefined, {silent: true, meanRoll: true});
  assert.ok(afterTurb.fighters[1].statuses.some(s => s.id === 7), 'meanRoll: true 下 100% 颤栗应正常触发害怕');
  assert.equal(effectiveCharacteristicChance(afterTurb.fighters[0], afterTurb, 0), 100);
  const vEv = evaluateTransitionValueA(bTurb, [1, 4], afterTurb, synthData, synthMoveById, {probTraitEv: true});
  const vRaw = evaluateTransitionValueA(bTurb, [1, 4], afterTurb, synthData, synthMoveById, {probTraitEv: false});
  assert.equal(vEv, vRaw, '100% 特性已在 stepBattle 内结算，不应二次计入 EV');

  // 2) Leaf state valuation values DS-001 compute >= 50 (next-turn 算力乱流) higher than 0 compute
  const bNoComp = structuredClone(bTurb);
  bNoComp.fighters[0].traitState = {
    'ds:compute': {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n: 0},
  };
  const sWithComp = evaluatePeakStateA(bTurb, synthData, synthMoveById);
  const sWithoutComp = evaluatePeakStateA(bNoComp, synthData, synthMoveById);
  assert.ok(sWithComp > sWithoutComp, `DS-001 保留 50 算力应高于 0 算力 (${sWithComp} vs ${sWithoutComp})`);

  // 3) DS-001 with 瞬杀 under 算力限制 (no foe 瞬杀) gets 0% chance & 0 EV delta
  const bLim = createBattle({
    seed: 1,
    mode: 'experimental',
    fighters: [
      {monsterId: 4797, moveIds: [1, 2, 3, 4], stats: panel, characteristic: 'shunsha'},
      {monsterId: 101, moveIds: [1, 2, 3, 4], stats: slowPanel},
    ],
  }, synthData);
  bLim.fighters[0].traitState = {
    'ds:limit': {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0},
    'ds:turbulence': {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0},
  };
  const afterLim = stepBattle(bLim, [1, 4], synthData, undefined, {silent: true, meanRoll: true});
  assert.ok(afterLim.fighters[1].hp > 0, '算力限制下 DS-001 瞬杀不应触发');
  assert.equal(
    evaluateTransitionValueA(bLim, [1, 4], afterLim, synthData, synthMoveById, {probTraitEv: true}),
    evaluateTransitionValueA(bLim, [1, 4], afterLim, synthData, synthMoveById, {probTraitEv: false}),
  );

  // 4) DS-001 with 瞬杀 + 算力共振 (foe also has 瞬杀) + 算力乱流 -> 100% instakill even under meanRoll: true
  const bRes = createBattle({
    seed: 1,
    mode: 'experimental',
    fighters: [
      {monsterId: 4797, moveIds: [1, 2, 3, 4], stats: panel, characteristic: 'shunsha'},
      {monsterId: 101, moveIds: [1, 2, 3, 4], stats: slowPanel, characteristic: 'shunsha'},
    ],
  }, synthData);
  bRes.fighters[0].traitState = {
    'ds:limit': {k: 'mark', a: 0, p: 0, l: 1, b: 0, e: 0},
    'ds:turbulence': {k: 'mark', a: 1, p: 0, l: 0, b: 1, e: 0},
  };
  const afterRes = stepBattle(bRes, [1, 4], synthData, undefined, {silent: true, meanRoll: true});
  assert.equal(afterRes.fighters[1].hp, 0, '算力共振解除限制 + 算力乱流下 meanRoll: true 应触发 100% 瞬杀');
});

test('evaluateTransitionValueA models <100% 瞬杀 EV and respects 狮盔/英雄之诫/玄武免瞬/咤克斯拦截', () => {
  const {synthData, synthMoveById} = makeSyntheticWorld();
  const panel = {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200};
  const foePanel = {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100};

  // Normal 3% 瞬杀 adds positive EV on connecting attack
  const b0 = createBattle({
    seed: 1,
    mode: 'experimental',
    fighters: [
      {monsterId: 100, moveIds: [1, 2, 3, 4], stats: panel, characteristic: 'shunsha'},
      {monsterId: 101, moveIds: [1, 2, 3, 4], stats: foePanel},
    ],
  }, synthData);
  const next0 = stepBattle(b0, [1, 4], synthData, undefined, {silent: true, meanRoll: true});
  const vEv = evaluateTransitionValueA(b0, [1, 4], next0, synthData, synthMoveById, {probTraitEv: true});
  const vBase = evaluateTransitionValueA(b0, [1, 4], next0, synthData, synthMoveById, {probTraitEv: false});
  assert.ok(vEv > vBase + 0.005, `3% 瞬杀命中健康目标应带来正期望收益 (${vEv} vs ${vBase})`);

  // Blocked by 狮盔 (attackImmuneHits) -> 0 EV delta
  const bBlk = structuredClone(b0);
  bBlk.fighters[1].attackImmuneHits = 1;
  const nextBlk = stepBattle(bBlk, [1, 4], synthData, undefined, {silent: true, meanRoll: true});
  assert.equal(
    evaluateTransitionValueA(bBlk, [1, 4], nextBlk, synthData, synthMoveById, {probTraitEv: true}),
    evaluateTransitionValueA(bBlk, [1, 4], nextBlk, synthData, synthMoveById, {probTraitEv: false}),
    '攻击被狮盔免疫时瞬杀不应计入 EV',
  );

  // Zeroed by 英雄之诫 (<=50% -> 0%) -> 0 EV delta
  const bHero = structuredClone(b0);
  bHero.fighters[0].traitState = {'wuji:heroPrecept': {k: 'mark', a: 1, p: 0, l: 1, b: 0, e: 0}};
  const nextHero = stepBattle(bHero, [1, 4], synthData, undefined, {silent: true, meanRoll: true});
  assert.equal(
    evaluateTransitionValueA(bHero, [1, 4], nextHero, synthData, synthMoveById, {probTraitEv: true}),
    evaluateTransitionValueA(bHero, [1, 4], nextHero, synthData, synthMoveById, {probTraitEv: false}),
    '英雄之诫下 3% 瞬杀归零不应计入 EV',
  );

  // Intercepted by 玄武 xuanwu:immuneKill -> 0 EV delta
  const nextXw = structuredClone(next0);
  nextXw.fighters[1].traitState = {'xuanwu:immuneKill': {k: 'mark', a: 1, p: 0, l: 0, b: nextXw.round, e: 0}};
  assert.equal(
    evaluateTransitionValueA(b0, [1, 4], nextXw, synthData, synthMoveById, {probTraitEv: true}),
    evaluateTransitionValueA(b0, [1, 4], nextXw, synthData, synthMoveById, {probTraitEv: false}),
    '玄武当回合免疫秒杀时瞬杀不应计入 EV',
  );

  // Intercepted by opponent bag 咤克斯 (4762) -> negative EV delta (gives foe 魔王咒怨)
  const bZks = createBattle({
    seed: 1,
    mode: 'experimental',
    teams: [
      [
        {monsterId: 100, moveIds: [1, 2, 3, 4], stats: panel, characteristic: 'shunsha'},
        {monsterId: 101, moveIds: [1, 2, 3, 4], stats: panel},
      ],
      [
        {monsterId: 101, moveIds: [1, 2, 3, 4], stats: foePanel},
        {monsterId: 4762, moveIds: [1, 2, 3, 4], stats: foePanel},
      ],
    ],
  }, synthData);
  bZks.teams[1][1].traits = [{op: 'zhakesiOutgoing'}];
  const nextZks = stepBattle(bZks, [1, 4], synthData, undefined, {silent: true, meanRoll: true});
  const vZksEv = evaluateTransitionValueA(bZks, [1, 4], nextZks, synthData, synthMoveById, {probTraitEv: true});
  const vZksBase = evaluateTransitionValueA(bZks, [1, 4], nextZks, synthData, synthMoveById, {probTraitEv: false});
  assert.ok(vZksEv < vZksBase, `对方背包存在咤克斯时瞬杀反赠咒怨应为微负 EV (${vZksEv} vs ${vZksBase})`);
});

test('evaluateTransitionValueA & getTeacherPolicy value <100% 颤栗/静电 (8% active-toxic) on physical moves only', () => {
  const {synthData, synthMoveById} = makeSyntheticWorld();
  const panel = {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200};
  const foePanel = {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100};

  const b0 = createBattle({
    seed: 1,
    mode: 'experimental',
    fighters: [
      {monsterId: 100, moveIds: [1, 2, 4, 7], stats: panel, characteristic: 'zhanli'},
      {monsterId: 101, moveIds: [1, 2, 4, 7], stats: foePanel},
    ],
  }, synthData);

  // Physical move (1) gets positive EV; equal-power special move (2) gets 0 EV delta
  const nextPhys = stepBattle(b0, [1, 4], synthData, undefined, {silent: true, meanRoll: true});
  const nextSpec = stepBattle(b0, [2, 4], synthData, undefined, {silent: true, meanRoll: true});
  const vPhysEv = evaluateTransitionValueA(b0, [1, 4], nextPhys, synthData, synthMoveById, {probTraitEv: true});
  const vPhysBase = evaluateTransitionValueA(b0, [1, 4], nextPhys, synthData, synthMoveById, {probTraitEv: false});
  const vSpecEv = evaluateTransitionValueA(b0, [2, 4], nextSpec, synthData, synthMoveById, {probTraitEv: true});
  const vSpecBase = evaluateTransitionValueA(b0, [2, 4], nextSpec, synthData, synthMoveById, {probTraitEv: false});
  assert.ok(vPhysEv > vPhysBase, `物攻触发 8% 颤栗 EV 应大于基准 (${vPhysEv} vs ${vPhysBase})`);
  assert.equal(vSpecEv, vSpecBase, '特攻不触发颤栗，EV 增量应为 0');

  // Round immunity (id 48) blocks active-toxic -> 0 EV delta
  const bImm = structuredClone(b0);
  bImm.fighters[1].effects.push({id: 48, kind: 'round', turns: 3});
  const nextImm = stepBattle(bImm, [1, 4], synthData, undefined, {silent: true, meanRoll: true});
  assert.equal(
    evaluateTransitionValueA(bImm, [1, 4], nextImm, synthData, synthMoveById, {probTraitEv: true}),
    evaluateTransitionValueA(bImm, [1, 4], nextImm, synthData, synthMoveById, {probTraitEv: false}),
    '无弹控常规回合免控 (id 48) 阻挡颤栗，EV 增量应为 0',
  );

  // Reflect-only immunity does NOT block active-toxic -> still positive EV delta
  const bRefl = structuredClone(b0);
  bRefl.fighters[1].effects.push({id: 191, kind: 'round', turns: 3, reflectStatus: true});
  const nextRefl = stepBattle(bRefl, [1, 4], synthData, undefined, {silent: true, meanRoll: true});
  const vReflEv = evaluateTransitionValueA(bRefl, [1, 4], nextRefl, synthData, synthMoveById, {probTraitEv: true});
  const vReflBase = evaluateTransitionValueA(bRefl, [1, 4], nextRefl, synthData, synthMoveById, {probTraitEv: false});
  assert.ok(vReflEv > vReflBase, '颤栗为主动毒穿透弹控，仍应计入正 EV');

  // Teacher chooses physical move (index 0) over identical-damage special move (index 1) deterministically
  const pol1 = getTeacherPolicy(b0, 0, synthData, synthMoveById, {depth2: false, probTraitEv: true});
  const pol2 = getTeacherPolicy(b0, 0, synthData, synthMoveById, {depth2: false, probTraitEv: true});
  assert.equal(pol1.action, 0, '携带颤栗时教师应优先选择等威力物攻而非特攻');
  assert.deepEqual(pol1, pol2, '启用 probTraitEv 时策略必须 100% 确定性无方差抖动');
});

test('evaluateTransitionValueA models <100% 回神 (8% full-heal at <= 1/8 HP)', () => {
  const {synthData, synthMoveById} = makeSyntheticWorld();
  const panel = {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200};
  const foePanel = {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100};

  const b0 = createBattle({
    seed: 1,
    mode: 'experimental',
    fighters: [
      {monsterId: 100, moveIds: [1, 2, 3, 4], stats: panel},
      {monsterId: 101, moveIds: [1, 2, 3, 4], stats: foePanel, characteristic: 'huishen'},
    ],
  }, synthData);
  // Set defender HP so move 1 (60 pow -> ~56 dmg) leaves defender at ~100 HP (<= 125 = 1/8 of 1000)
  b0.fighters[1].hp = 150;
  const nextLow = stepBattle(b0, [1, 4], synthData, undefined, {silent: true, meanRoll: true});
  assert.ok(nextLow.fighters[1].hp > 0 && nextLow.fighters[1].hp * 8 <= nextLow.fighters[1].maxHp);
  const vEv = evaluateTransitionValueA(b0, [1, 4], nextLow, synthData, synthMoveById, {probTraitEv: true});
  const vBase = evaluateTransitionValueA(b0, [1, 4], nextLow, synthData, synthMoveById, {probTraitEv: false});
  assert.ok(vEv < vBase - 0.005, `将回神对手打入 <=1/8 血线应扣减攻击方期望价值 (${vEv} vs ${vBase})`);

  // When defender remains above 1/8 HP -> 0 EV delta
  const bHigh = structuredClone(b0);
  bHigh.fighters[1].hp = 500;
  const nextHigh = stepBattle(bHigh, [1, 4], synthData, undefined, {silent: true, meanRoll: true});
  assert.ok(nextHigh.fighters[1].hp * 8 > nextHigh.fighters[1].maxHp);
  assert.equal(
    evaluateTransitionValueA(bHigh, [1, 4], nextHigh, synthData, synthMoveById, {probTraitEv: true}),
    evaluateTransitionValueA(bHigh, [1, 4], nextHigh, synthData, synthMoveById, {probTraitEv: false}),
    '未落入 <=1/8 血线时回神 EV 增量应为 0',
  );
});

test('READY core roster has zero move limitations (skipLimitations check & negative detection)', () => {
  const {roster} = loadReadyRoster(data);
  assert.ok(roster.length >= 30, `核心池至少包含 30 只 READY 精灵，实际 ${roster.length}`);
  const issues = auditRosterMoveLimitations(roster, data);
  assert.deepEqual(issues, [], `核心池不应存在未实现技能限制: ${JSON.stringify(issues)}`);

  // Verify real createBattle with skipLimitations: false yields 0 move-level limitations across roster
  for (let i = 0; i < roster.length; i += 2) {
    const a = roster[i];
    const b = roster[(i + 1) % roster.length];
    const st = createBattle({
      seed: 100 + i,
      mode: 'experimental',
      skipLimitations: false,
      fighters: [a.config, b.config],
    }, data);
    const moveLims = (st.limitations || []).filter(l => l.moveId != null);
    assert.deepEqual(moveLims, [], `${a.name} vs ${b.name} 不应有技能级未实现限制`);
  }

  // Negative test: auditRosterMoveLimitations must flag a move with unimplemented warnings
  const limitedMove = data.moves.find(m => Array.isArray(m.SideEffect) && m.SideEffect.length > 0 && auditRosterMoveLimitations([{id: 9999, name: '测试', moveIds: [m.ID]}], data).length > 0);
  assert.ok(limitedMove, '应能在全量技能表中找到含未实现提示的技能用于反向验证');
  const detected = auditRosterMoveLimitations([{id: 9999, name: '测试精灵', moveIds: [limitedMove.ID]}], data);
  assert.equal(detected.length, 1);
  assert.equal(detected[0].moveId, limitedMove.ID);
});

test('teacher-batch-worker.mjs preserves skipLimitations compatibility and exposes roster_limitations', async () => {
  const proc = spawn(process.execPath, ['rl/teacher-batch-worker.mjs'], {
    cwd: fileURLToPath(new URL('../../..', import.meta.url)),
    env: {...process.env, SEER_DATA_DIR: dataRoot},
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let buf = '';
  const pending = [];
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', chunk => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line && pending.length) pending.shift()(JSON.parse(line));
    }
  });
  const rpc = (req) => new Promise((resolve, reject) => {
    pending.push(resolve);
    proc.stdin.write(JSON.stringify(req) + '\n', err => { if (err) reject(err); });
  });

  try {
    const info = await rpc({cmd: 'info'});
    assert.equal(info.ok, true);
    assert.deepEqual(info.roster_limitations, []);

    const fast = await rpc({id: 'fast', teamA: [0, 1], teamB: [2, 3], seed: 7, bot0: 'teacher_d1', bot1: 'teacher_d1', maxSteps: 6});
    assert.equal(fast.ok, true);
    assert.equal(fast.result.moveLimitations, undefined);

    const checked = await rpc({id: 'chk', teamA: [0, 1], teamB: [2, 3], seed: 7, bot0: 'teacher_d1', bot1: 'teacher_d1', maxSteps: 6, skipLimitations: false});
    assert.equal(checked.ok, true);
    assert.deepEqual(checked.result.moveLimitations, []);
  } finally {
    proc.stdin.end();
    proc.kill();
  }
});

test('teacher 2-ply remains deterministic and fast on real DS-001 vs 玄武 matchup', () => {
  const {roster} = loadReadyRoster(data);
  const ds = roster.find(r => r.id === 4797);
  const xw = roster.find(r => r.id === 4995);
  assert.ok(ds && xw, 'READY 池中应包含 4797 极渊DS-001 和 4995 镇世神岳·玄武');
  const st = createBattle({
    seed: 42,
    mode: 'experimental',
    skipLimitations: true,
    fighters: [ds.config, xw.config],
  }, data);
  const t0 = performance.now();
  const p1 = getTeacherPolicy(st, 0, data, moveById, {depth2: true});
  const p2 = getTeacherPolicy(st, 0, data, moveById, {depth2: true});
  const elapsed = performance.now() - t0;
  assert.deepEqual(p1, p2, '真实 2-ply 对局下教师策略应完全确定');
  assert.ok(elapsed < 2000, `两次 2-ply 决策应在 2s 内完成，实际 ${elapsed.toFixed(1)}ms`);
});

test('docs/skill-coverage.json and docs/skill-limitations.json are refreshed to current RULE_VERSION with 0 failures', () => {
  const cov = JSON.parse(fs.readFileSync(new URL('../../../docs/skill-coverage.json', import.meta.url), 'utf8'));
  const lim = JSON.parse(fs.readFileSync(new URL('../../../docs/skill-limitations.json', import.meta.url), 'utf8'));
  assert.equal(cov.rules, RULE_VERSION);
  assert.equal(lim.rules, RULE_VERSION);
  for (const [key, range] of Object.entries(cov.ranges)) {
    assert.deepEqual(range.failures, [], `docs/skill-coverage.json range ${key} 应为 0 failures`);
  }
});
