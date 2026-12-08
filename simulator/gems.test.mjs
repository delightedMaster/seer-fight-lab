import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createBattle, stepBattle, previewTurnOrder, applyCritDamage} from './engine.mjs';
import {makeBattleRecord, replayBattleRecord} from './records.mjs';
import {expectedDamage, actionPriorityValue, compactData} from './strategy.mjs';
import {
  DEFAULT_GEMS, listGems, listGemFamilies, gemById,
  PEAK_SKILL_STONE_KEYS, moveStoneIdForMonster, buildStoneMoveVariants, resolveMoveStoneMove,
} from './equipment/index.mjs';
import {peakResistance} from './resistance.mjs';
import {applyStatus} from './statuses.mjs';

const types = [
  {id: 1, en: ['normal'], cn: '普通'},
  {id: 2, en: ['fire'], cn: '火'},
  {id: 3, en: ['water'], cn: '水'},
  {id: 4, en: ['grass'], cn: '草'},
  {id: 5, en: ['ghost'], cn: '暗影'},
];

const MUL = {
  normal: {normal: 1, fire: 1, water: 1, grass: 1, ghost: 0},
  fire: {normal: 1, fire: 0.5, water: 0.5, grass: 2, ghost: 1},
  water: {normal: 1, fire: 2, water: 0.5, grass: 0.5, ghost: 1},
  grass: {normal: 1, fire: 0.5, water: 2, grass: 0.5, ghost: 1},
  ghost: {normal: 0, fire: 1, water: 1, grass: 1, ghost: 2},
};

const relations = Object.entries(MUL).map(([type, opp]) => ({
  type,
  Opponent: Object.entries(opp).map(([t, multiple]) => ({type: t, multiple})),
}));

function makeWorld(movePatch = {}, {A = {}, B = {}} = {}) {
  const moves = [1, 2, 3, 4, 5, 6].map(ID => ({
    ID,
    Name: ['固威攻', '变威攻', '属性技', '微弱火攻', '第五特攻', '无效普攻'][ID - 1],
    Category: ID === 3 ? 4 : 1,
    Type: [1, 1, 1, 2, 2, 1][ID - 1],
    MaxPP: 10,
    Power: [100, 0, 0, 100, 150, 100][ID - 1],
    Priority: 0,
    MustHit: true,
    Accuracy: 100,
    CritRate: 0,
    SideEffect: ID === 2 ? [118] : [],
    SideEffectArg: ID === 2 ? [100, 100] : [],
    ...(movePatch[ID] ?? {}),
  }));
  const stats = {hp: 1000, atk: 300, def: 200, spAtk: 300, spDef: 200, spd: 250};
  const monsters = [1, 2].map(ID => ({
    ID,
    DefName: ID === 1 ? '甲方' : '乙方',
    Type: ID === 1 ? (A.Type ?? 1) : (B.Type ?? 1),
    regularMoveIds: [1, 2, 3, 4, 6],
    fifthMoveIds: [5],
    stats,
    ...(ID === 1 ? A : B),
  }));
  return {
    data: {
      types,
      relations,
      effects: [
        {id: 14, argsNum: 1, info: '冻伤'},
        {id: 29, argsNum: 1, info: '固伤'},
        {id: 118, argsNum: 2, info: '威力区间'},
        {id: 583, argsNum: 1, info: '归零PP'},
        {id: 756, argsNum: 2, info: '异常'},
        {id: 1237, argsNum: 0, info: '双方归零PP'},
        {id: 1528, argsNum: 1, info: '真伤'},
      ],
      moves,
      monsters,
      gems: DEFAULT_GEMS,
    },
    stats,
  };
}

function makePair(opts = {}) {
  const {data, stats} = makeWorld(opts.moves, opts.monsters);
  const fighters = [0, 1].map(i => ({
    monsterId: i + 1,
    moveIds: opts.moveIds?.[i] ?? [1, 2, 3, 4],
    stats: opts.panel?.[i] ?? stats,
    ...(opts.equipment?.[i] ? {equipment: opts.equipment[i]} : {}),
  }));
  const state = createBattle({seed: opts.seed ?? 1, challenger: 0, boss: opts.boss ?? 0, fighters}, data);
  return {state, data};
}

test('DEFAULT_GEMS matches data/client-decoded/gems.json across all 36 families / 245 gems', () => {
  const jsonPath = 'data/client-decoded/gems.json';
  if (fs.existsSync(jsonPath)) {
    const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8')).data.Gems.Gem;
    assert.equal(DEFAULT_GEMS.length, raw.length);
    for (let i = 0; i < raw.length; i++) {
      assert.equal(DEFAULT_GEMS[i].ID, raw[i].ID);
      assert.equal(DEFAULT_GEMS[i].Category, raw[i].Category);
      assert.equal(DEFAULT_GEMS[i].Lv, raw[i].Lv);
      assert.equal(DEFAULT_GEMS[i].Name, raw[i].Name);
      assert.equal(DEFAULT_GEMS[i].SkillEffects[0].Effect.EffectId, raw[i].SkillEffects[0].Effect.EffectId);
      assert.deepEqual(DEFAULT_GEMS[i].SkillEffects[0].Effect.Param ?? null, raw[i].SkillEffects[0].Effect.Param ?? null);
    }
  }
  assert.equal(listGems().length, 245);
  assert.equal(listGemFamilies().length, 36);
  assert.equal(gemById(1800130).name, '威力宝石Lv10');
});

test('gem slot validation: fifth skills and unequipped moves reject gems; records replay identically', () => {
  const {data, stats} = makeWorld();
  assert.throws(() => createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4, 5], stats, equipment: {gems: {5: 1800130}}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats},
    ],
  }, data), /第五技能不能装备刻印宝石/);

  assert.throws(() => createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats, equipment: {gems: {6: 1800130}}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats},
    ],
  }, data), /宝石只能绑定到已携带的普通技能/);

  const initial = {
    seed: 42,
    challenger: 0,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats, equipment: {gems: {1: 1800130}}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats},
    ],
  };
  const b0 = createBattle(initial, data);
  const b1 = stepBattle(b0, [1, 3], data);
  const rec = makeBattleRecord(initial, [[1, 3]], b1, data);
  const replayed = replayBattleRecord(rec, data);
  assert.equal(replayed.fighters[1].hp, b1.fighters[1].hp);
  assert.equal(replayed.fighters[0].moves[0].gemId, 1800130);
});

test('威力宝石 (1402..1411) adds flat power exempt from burn/traits and ignores 变威力 & status moves', () => {
  // Burn reduces move Power (100 -> 50) BEFORE 威力宝石Lv10 (+30 -> 80).
  const fixedPlain = makePair({seed: 3});
  const fixedGem = makePair({seed: 3, equipment: [{gems: {1: 1800130}}, null]});
  applyStatus(fixedPlain.state.fighters[0], 3, 2, () => {});
  applyStatus(fixedGem.state.fighters[0], 3, 2, () => {});
  const rPlain = stepBattle(fixedPlain.state, [1, 3], fixedPlain.data);
  const rGem = stepBattle(fixedGem.state, [1, 3], fixedGem.data);
  const dPlain = 1000 - rPlain.fighters[1].hp;
  const dGem = 1000 - rGem.fighters[1].hp;
  // Same roll/seed: 50 power vs 80 power -> 80/50 boost!
  assert.ok(dGem > dPlain);
  // Compare exact ratio against expected power 80 with trait modifyOutgoing +50% power (which still scales base 100, NOT gem +30)
  const burnedTraitGem = makePair({seed: 3, equipment: [{gems: {1: 1800130}}, null]});
  burnedTraitGem.state.fighters[0].traits = [{op: 'mulPower', hook: 'modifyOutgoing', pct: 50}];
  applyStatus(burnedTraitGem.state.fighters[0], 3, 2, () => {});
  const rTraitGem = stepBattle(burnedTraitGem.state, [1, 3], burnedTraitGem.data);
  const dTraitGem = 1000 - rTraitGem.fighters[1].hp;
  // Base power: 100 * 0.5 * 1.5 = 75, then +30 = 105 (whereas if gem was scaled: (50+30)*1.5 = 120)
  assert.ok(dTraitGem > dGem && dTraitGem < Math.floor(dGem * 1.5));

  // Variable power (move 2: sideEffect 118 -> 100) MUST NOT gain 威力宝石 bonus.
  const varPlain = makePair({seed: 3});
  const varGem = makePair({seed: 3, equipment: [{gems: {2: 1800130}}, null]});
  assert.equal(
    stepBattle(varGem.state, [2, 3], varGem.data).fighters[1].hp,
    stepBattle(varPlain.state, [2, 3], varPlain.data).fighters[1].hp,
  );
});

test('绝命宝石 (1707) boosts super-effective hits including 变威力 (PVP only); 逆命宝石 (1712..1716) neutralizes weak fixed-power hits only', () => {
  // Monster B is Grass (4), Move 4 is Fire (2 -> 2x vs Grass). Move 2 override to Fire + sideEffect 118 (变威力).
  const moves = {2: {Type: 2, SideEffect: [118], SideEffectArg: [100, 100]}};
  const base = makePair({seed: 5, moves, monsters: {B: {Type: 4}}, equipment: [null, null]});
  const gem = makePair({seed: 5, moves, monsters: {B: {Type: 4}}, equipment: [{gems: {2: 1800230}}, null]}); // 绝命宝石Ⅴ +25%
  const d0 = 1000 - stepBattle(base.state, [2, 3], base.data).fighters[1].hp;
  const d1 = 1000 - stepBattle(gem.state, [2, 3], gem.data).fighters[1].hp;
  assert.equal(d1, Math.floor(d0 * 1.25));

  // PVE (boss=1): 绝命宝石 is inactive
  const pve = makePair({seed: 5, boss: 1, moves, monsters: {B: {Type: 4}}, equipment: [{gems: {2: 1800230}}, null]});
  assert.equal(1000 - stepBattle(pve.state, [2, 3], pve.data).fighters[1].hp, d0);

  // 逆命宝石Ⅴ (1800225, 25%): Monster B is Water (3), Move 4 is Fire (2 -> 0.5x weak)
  // Find a seed whose random roll triggers 逆命 (<25). Fixed-power Move 4 turns 0.5x -> 1x; var-power Move 2 stays 0.5x!
  let foundSeed = null;
  for (let s = 1; s < 50; s++) {
    const t0 = makePair({seed: s, monsters: {B: {Type: 3}}, equipment: [null, null]});
    const t1 = makePair({seed: s, monsters: {B: {Type: 3}}, equipment: [{gems: {4: 1800225}}, null]});
    const dmg0 = 1000 - stepBattle(t0.state, [4, 3], t0.data).fighters[1].hp;
    const dmg1 = 1000 - stepBattle(t1.state, [4, 3], t1.data).fighters[1].hp;
    if (dmg1 > dmg0 * 1.5) { foundSeed = s; break; }
  }
  assert.ok(foundSeed != null, 'expected at least one seed to trigger 25% 逆命宝石');

  // On variable-power Fire move vs Water, 逆命宝石 MUST NOT neutralize
  const varWeak0 = makePair({seed: foundSeed, moves, monsters: {B: {Type: 3}}});
  const varWeak1 = makePair({seed: foundSeed, moves, monsters: {B: {Type: 3}}, equipment: [{gems: {2: 1800225}}, null]});
  assert.equal(
    1000 - stepBattle(varWeak1.state, [2, 3], varWeak1.data).fighters[1].hp,
    1000 - stepBattle(varWeak0.state, [2, 3], varWeak0.data).fighters[1].hp,
  );
});

test('真目宝石 (2184..2188), 疾风宝石 (1912..1916), 迅雷宝石 (1917..1921)', () => {
  // 疾风Ⅴ (1800255: self hp < 150 -> prio +1) & 迅雷Ⅴ (1800260: target hp < 150 -> prio +1)
  const g1 = makePair({seed: 1, equipment: [{gems: {1: 1800255}}, null]});
  g1.state.fighters[0].hp = 120;
  g1.state.fighters[0].stats.spd = 100; // slower than B
  const pOrder = previewTurnOrder(g1.state, [1, 1], g1.data);
  assert.equal(pOrder.first, 0);
  const g1Step = stepBattle(g1.state, [1, 1], g1.data);
  assert.ok(g1Step.events[0].text.includes('甲方'));

  const g2 = makePair({seed: 1, equipment: [{gems: {1: 1800260}}, null]});
  g2.state.fighters[1].hp = 140;
  g2.state.fighters[0].stats.spd = 100;
  assert.equal(previewTurnOrder(g2.state, [1, 1], g2.data).first, 0);

  // 真目Ⅴ (1800270: +10% accuracy and ignore up to 5 negative accuracy stages in PVP)
  const accMoves = {1: {MustHit: false, Accuracy: 100}};
  let hitsBase = 0, hitsGem = 0;
  for (let s = 1; s <= 40; s++) {
    const b0 = makePair({seed: s, moves: accMoves});
    const b1 = makePair({seed: s, moves: accMoves, equipment: [{gems: {1: 1800270}}, null]});
    b0.state.fighters[0].stages.accuracy = -5;
    b1.state.fighters[0].stages.accuracy = -5;
    if (stepBattle(b0.state, [1, 3], b0.data).fighters[1].hp < 1000) hitsBase++;
    if (stepBattle(b1.state, [1, 3], b1.data).fighters[1].hp < 1000) hitsGem++;
  }
  assert.equal(hitsGem, 40);
  assert.ok(hitsBase < 30);
});

test('活力维持 (1703), 活力消耗 (1704), 活力恢复 (1705), 活力保留 (2517..2521), 竭力宝石 (2215)', () => {
  // 活力保留Ⅴ (1800305: 100% keep 2 PP for first 2 rounds when cleared by 583/1237)
  const movesZero = {3: {SideEffect: [583], SideEffectArg: [1]}};
  const keepBattle = makePair({
    seed: 1,
    moves: movesZero,
    equipment: [{gems: {1: 1800305}}, null],
  });
  // Only leave move 1 for A by zeroing others, or test 1237 (all moves cleared)
  keepBattle.data.moves[2].SideEffect = [1237];
  keepBattle.data.moves[2].SideEffectArg = [];
  const afterR1 = stepBattle(keepBattle.state, [1, 3], keepBattle.data);
  assert.equal(afterR1.fighters[0].moves[0].pp, 2); // retained 2 PP!
  assert.equal(afterR1.fighters[0].moves[1].pp, 0); // unbound move cleared to 0!

  // 竭力Ⅴ (1800285: +8% per 20% PP consumed) on move 1 (MaxPP 10 -> after consuming 1 PP, 10% = 0 steps; at pp=6 before cast -> 5/10=50% = 2 steps = +16%)
  const fullPp = makePair({seed: 9, equipment: [{gems: {1: 1800285}}, null]});
  const lowPp = makePair({seed: 9, equipment: [{gems: {1: 1800285}}, null]});
  lowPp.state.fighters[0].moves[0].pp = 6; // after cast pp=5 => 50% consumed => floor(50/20)=2 => +16%
  const dFull = 1000 - stepBattle(fullPp.state, [1, 3], fullPp.data).fighters[1].hp;
  const dLow = 1000 - stepBattle(lowPp.state, [1, 3], lowPp.data).fighters[1].hp;
  assert.equal(dLow, Math.floor(dFull * 1.16));

  // 活力消耗Ⅴ (1800210: 20%) & 活力恢复Ⅴ (1800215: 20%) & 活力维持Ⅴ (1800205: 25%)
  let savedPp = false, drainedOpp = false, restoredSelf = false;
  for (let s = 1; s <= 40; s++) {
    const m = makePair({seed: s, equipment: [{gems: {1: 1800205, 4: 1800210, 2: 1800215}}, null]});
    m.state.fighters[0].moves[1].pp = 5;
    const sA = stepBattle(m.state, [1, 3], m.data);
    if (sA.fighters[0].moves[0].pp === 10) savedPp = true;
    const m2 = makePair({seed: s, equipment: [{gems: {4: 1800210}}, null]});
    const sB = stepBattle(m2.state, [4, 3], m2.data);
    if (sB.fighters[1].moves[0].pp === 9) drainedOpp = true;
    const m3 = makePair({seed: s, equipment: [{gems: {2: 1800215}}, null]});
    m3.state.fighters[0].moves[0].pp = 5;
    const sC = stepBattle(m3.state, [2, 3], m3.data);
    if (sC.fighters[0].moves[0].pp === 6) restoredSelf = true;
  }
  assert.ok(savedPp && drainedOpp && restoredSelf);
});

test('致命一击 (543), 爆伤 (2216), 追命 (1706), 强能 (2183), 秘咒 (2511..2515), 失力 (2516), 护盾/护罩回溯 (2522/2523)', () => {
  // 追命Ⅴ (1800220: 20% maxHP drain when hit deals 0 attack dmg in PVP): ghost B immune to normal move 6
  const zm = makePair({seed: 2, moveIds: [[1, 2, 3, 6], [1, 2, 3, 4]], monsters: {B: {Type: 5}}, equipment: [{gems: {6: 1800220}}, null]});
  zm.state.fighters[0].hp = 500;
  const zmAfter = stepBattle(zm.state, [6, 3], zm.data);
  assert.equal(zmAfter.fighters[1].hp, 800); // drained 200 (20% of 1000)
  assert.equal(zmAfter.fighters[0].hp, 700);

  // 致命一击Lv10 (1800100: +8% crit rate) & 强能Ⅴ (1800275: +25% when statUp in PVP only)
  let critBase = 0, critGemCount = 0;
  for (let s = 1; s <= 120; s++) {
    const a0 = makePair({seed: s});
    const a1 = makePair({seed: s, equipment: [{gems: {1: 1800100}}, null]});
    if (stepBattle(a0.state, [1, 3], a0.data).events.some(e => e.crit)) critBase++;
    if (stepBattle(a1.state, [1, 3], a1.data).events.some(e => e.crit)) critGemCount++;
  }
  assert.ok(critGemCount > critBase);

  const qnBase = makePair({seed: 9});
  const qnGem = makePair({seed: 9, equipment: [{gems: {1: 1800275}}, null]});
  const qnPve = makePair({seed: 9, boss: 1, equipment: [{gems: {1: 1800275}}, null]});
  qnBase.state.fighters[0].stages.atk = 1;
  qnGem.state.fighters[0].stages.atk = 1;
  qnPve.state.fighters[0].stages.atk = 1;
  const q0 = 1000 - stepBattle(qnBase.state, [1, 3], qnBase.data).fighters[1].hp;
  const q1 = 1000 - stepBattle(qnGem.state, [1, 3], qnGem.data).fighters[1].hp;
  const qPve = 1000 - stepBattle(qnPve.state, [1, 3], qnPve.data).fighters[1].hp;
  assert.equal(q1, Math.floor(q0 * 1.25));
  assert.equal(qPve, q0);

  // 爆伤Ⅴ (1800290: +25% crit damage)
  const critPlain = makePair({seed: 7});
  const critGem = makePair({seed: 7, equipment: [{gems: {1: 1800290}}, null]});
  critPlain.state.fighters[0].mustCritHits = 1;
  critGem.state.fighters[0].mustCritHits = 1;
  const cp = 1000 - stepBattle(critPlain.state, [1, 3], critPlain.data).fighters[1].hp;
  const cg = 1000 - stepBattle(critGem.state, [1, 3], critGem.data).fighters[1].hp;
  // Base incoming = cp/2; with 225% crit damage it becomes Math.floor(incoming * 225 / 100)
  assert.equal(cg, applyCritDamage(Math.floor(cp / 2), 25, 0));

  // 秘咒Ⅴ (1800295: >50% chance status gets +25%; <=50% not boosted)
  const movesStatus = {
    3: {SideEffect: [756], SideEffectArg: [75, 1]}, // 75% freeze (>50%)
    4: {Category: 4, Power: 0, SideEffect: [756], SideEffectArg: [20, 1]}, // 20% (<=50%)
  };
  const mz = makePair({seed: 1, moves: movesStatus, equipment: [{gems: {1: 1800295}}, null]});
  const mz1 = stepBattle(mz.state, [1, 1], mz.data); // A uses move 1 -> gains nextStatusBoost
  assert.ok(mz1.fighters[0].nextStatusBoost);
  // First try <=50% status (move 4 -> 20%): does NOT consume nextStatusBoost
  const mz2 = stepBattle(mz1, [4, 1], mz.data);
  assert.ok(mz2.fighters[0].nextStatusBoost);
  // Next try >50% status (move 3 -> 75% + 25% = 100%): consumes nextStatusBoost and guaranteed freeze!
  const mz3 = stepBattle(mz2, [3, 1], mz.data);
  assert.ok(mz3.events.some(e => e.text.includes('秘咒宝石')));
  assert.equal(mz3.fighters[1].statuses.some(s => s.id === 1), true);
  assert.equal(mz3.fighters[0].nextStatusBoost, null);

  // 失力Ⅴ (1800300: foe -1 level => -4% atk dmg, max -40%): B has -6 total stages => -24% dmg when A acts first
  const shiliBase = makePair({seed: 4});
  const shiliGem = makePair({seed: 4, equipment: [{gems: {3: 1800300}}, null]});
  shiliBase.state.fighters[0].stats.spd = 400;
  shiliGem.state.fighters[0].stats.spd = 400;
  shiliBase.state.fighters[1].stages.atk = -3;
  shiliBase.state.fighters[1].stages.def = -3; // total 6 down => 24%
  shiliGem.state.fighters[1].stages.atk = -3;
  shiliGem.state.fighters[1].stages.def = -3;
  const dNoSl = 1000 - stepBattle(shiliBase.state, [3, 1], shiliBase.data).fighters[0].hp;
  const dWithSl = 1000 - stepBattle(shiliGem.state, [3, 1], shiliGem.data).fighters[0].hp;
  assert.equal(dWithSl, Math.floor(dNoSl * 0.76));

  // 护盾回溯Ⅴ (1800310) & 护罩回溯Ⅴ (1800315): 25% of previous round lost shield/barrier, max 120
  const backtrack = makePair({seed: 5, equipment: [{gems: {3: 1800310, 4: 1800315}}, null]});
  backtrack.state.fighters[0].shield = 200;
  backtrack.state.fighters[0].barrier = 800;
  const r1 = stepBattle(backtrack.state, [3, 1], backtrack.data);
  // B's attack absorbed some shield from A
  const shieldLost = r1.fighters[0].shieldLostThisRound;
  assert.ok(shieldLost > 0);
  // Clear barrier via pink/barrier damage? Test direct shieldLostThisRound & barrierLostThisRound on state directly:
  r1.fighters[0].barrierLostThisRound = 400;
  const r2 = stepBattle(r1, [3, 3], backtrack.data);
  const expectedShieldGain = Math.min(120, Math.floor(shieldLost * 25 / 100));
  assert.equal(r2.fighters[0].shield, (200 - shieldLost) + expectedShieldGain);
  const r3 = stepBattle(r2, [4, 3], backtrack.data);
  // On round 3, barrier backtrack happens only if lost in round 2; let's check move 4 on round 2:
  r1.fighters[0].barrier = 0;
  const r2Barrier = stepBattle(r1, [4, 3], backtrack.data);
  assert.equal(r2Barrier.fighters[0].barrier, 100); // floor(400 * 25 / 100) = 100
});

test('strategy.mjs aligns with gems: expectedDamage, actionPriorityValue, compactData', () => {
  const {data} = makeWorld({2: {Type: 2, SideEffect: [118], SideEffectArg: [100, 100]}});
  const {state} = makePair({
    seed: 1,
    moves: {2: {Type: 2, SideEffect: [118], SideEffectArg: [100, 100]}},
    monsters: {B: {Type: 4}}, // B Grass -> Move 2 Fire is 2x
    equipment: [{gems: {1: 1800130, 2: 1800230, 3: 1800255}}, null],
  });
  const compacted = compactData(state, data);
  assert.equal(compacted.gems.length, 3);

  // 疾风Ⅴ priority in actionPriorityValue
  state.fighters[0].hp = 100;
  assert.equal(actionPriorityValue(state, 3, 0, compacted), 1);

  // 威力宝石Lv10 (+30) raises expectedDamage of fixed-power Move 1, NOT variable Move 2
  const basePair = makePair({seed: 1, moves: {2: {Type: 2, SideEffect: [118], SideEffectArg: [100, 100]}}, monsters: {B: {Type: 4}}});
  const eFixed0 = expectedDamage(basePair.state.fighters[0], basePair.state.fighters[1], basePair.data.moves[0], basePair.data, basePair.state).dealt;
  const eFixed1 = expectedDamage(state.fighters[0], state.fighters[1], data.moves[0], compacted, state).dealt;
  assert.ok(eFixed1 > eFixed0);

  // 绝命Ⅴ (+25%) raises 变威力 super-effective expectedDamage
  const eVar0 = expectedDamage(basePair.state.fighters[0], basePair.state.fighters[1], basePair.data.moves[1], basePair.data, basePair.state).dealt;
  const eVar1 = expectedDamage(state.fighters[0], state.fighters[1], data.moves[1], compacted, state).dealt;
  assert.equal(eVar1, Math.floor(eVar0 * 1.25));
});

test('max 3 gems per fighter, Peak Skill Stones (神秘-S/机械-S/电-S), and 秘咒Ⅴ on 1365 + 18% resist pierce', () => {
  const {data, stats} = makeWorld({
    // Add 1365 (艾夏拉净灵咒式 80% 睡眠) on move 1 & priority +3 on move 4
    1: {SideEffect: [1365], SideEffectArg: [80, 8, 20, 5]},
    4: {Priority: 3},
  });
  data.effects.push({id: 1365, argsNum: 4, info: '净灵咒概率睡眠'});
  // Make types 5(电), 6(机械), 14(神秘) exist in synthetic world
  data.types.push({id: 5, en: ['elec']}, {id: 6, en: ['mech']}, {id: 14, en: ['myst']});
  for (const t of ['elec', 'mech', 'myst']) {
    data.relations.push({type: t, Opponent: data.types.map(x => ({type: x.en[0], multiple: 1}))});
  }

  // 1) 单宠至多 3 颗宝石硬校验
  assert.throws(() => createBattle({
    seed: 1,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, 3, 4], stats, equipment: {gems: {1: 1800126, 2: 1800265, 3: 1800205, 4: 1800255}}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats},
    ],
  }, data), /至多给 3 个普通技能装备刻印宝石/);

  // 2) 技能石：神秘-S / 机械-S / 电-S 自动按物/特攻匹配，可装宝石，单宠至多 1 颗
  const physMon = {...data.monsters[0], Atk: 150, SpAtk: 80};
  const spMon = {...data.monsters[0], Atk: 80, SpAtk: 150};
  const shenmiPhys = moveStoneIdForMonster('shenmi_s', physMon);
  const jixieSp = moveStoneIdForMonster('jixie_s', spMon);
  const dianPhys = moveStoneIdForMonster('dian_s', physMon);
  assert.equal(resolveMoveStoneMove(shenmiPhys).Category, 1);
  assert.equal(resolveMoveStoneMove(shenmiPhys).Power, 160);
  assert.equal(resolveMoveStoneMove(shenmiPhys).MaxPP, 2);
  assert.equal(resolveMoveStoneMove(jixieSp).Category, 2);
  assert.equal(resolveMoveStoneMove(dianPhys).Type, 5);

  // buildStoneMoveVariants 保留先3（move 4），只替换槽 0/1/2 => 1 + 3*3 = 10 种
  const variants = buildStoneMoveVariants([1, 2, 3, 4, 5], physMon, data, PEAK_SKILL_STONE_KEYS);
  assert.equal(variants.length, 10);
  assert.ok(variants.every(v => v.moveIds[3] === 4 && v.moveIds[4] === 5));

  // 允许带 1 颗技能石并给技能石绑宝石
  const stoneState = createBattle({
    seed: 2,
    fighters: [
      {monsterId: 1, moveIds: [1, 2, shenmiPhys, 4, 5], stats, equipment: {gems: {[shenmiPhys]: 1800205}}},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats},
    ],
  }, data);
  const afterStone = stepBattle(stoneState, [shenmiPhys, 3], data);
  assert.ok(afterStone.fighters[1].hp < 1000, 'skill stone deals attack damage');
  assert.throws(() => createBattle({
    seed: 2,
    fighters: [
      {monsterId: 1, moveIds: [shenmiPhys, dianPhys, 3, 4], stats},
      {monsterId: 2, moveIds: [1, 2, 3, 4], stats},
    ],
  }, data), /至多携带 1 颗技能石/);

  // 3) 秘咒Ⅴ 绑定在 1365（80% 睡眠）上：80%+25% -> 100%，且击穿 18% 副抗 -> 20 个不同种子全部 100% 命中睡眠！
  const secSleepRes = peakResistance({primary: '疲惫', secondary: '睡眠'}); // 睡眠 18% 副抗
  let sleepWithMz = 0;
  let sleepPlain = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const sMz = createBattle({
      seed,
      fighters: [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...stats, spd: 300}, equipment: {gems: {1: 1800295}}},
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats, resistance: secSleepRes},
      ],
    }, data);
    const nMz = stepBattle(sMz, [1, 3], data);
    if (nMz.fighters[1].statuses.some(s => s.id === 8)) sleepWithMz++;

    const sPlain = createBattle({
      seed,
      fighters: [
        {monsterId: 1, moveIds: [1, 2, 3, 4], stats: {...stats, spd: 300}},
        {monsterId: 2, moveIds: [1, 2, 3, 4], stats, resistance: secSleepRes},
      ],
    }, data);
    const nPlain = stepBattle(sPlain, [1, 3], data);
    if (nPlain.fighters[1].statuses.some(s => s.id === 8)) sleepPlain++;
  }
  assert.equal(sleepWithMz, 30, '秘咒Ⅴ on 1365 must boost 80%->100% and pierce 18% secondary resistance (30/30)');
  assert.ok(sleepPlain < 30, 'without 秘咒Ⅴ, 80% * 82% = 65.6% should miss sleep on some seeds');
});
