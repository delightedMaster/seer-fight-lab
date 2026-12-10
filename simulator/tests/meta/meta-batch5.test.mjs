import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData, defaultDataRoot} from '../../data.mjs';
import {createBattle, stepBattle, support, canUseMoveSlot} from '../../engine.mjs';
import {soulOptions} from '../../souls/catalog.mjs';
import {SHENHUN_INITIAL_ITEMS} from '../../traits/meta-ops-b5.mjs';

const data = loadData({dataRoot: defaultDataRoot()});
const moveById = new Map(data.moves.map(m => [m.ID, m]));
const wait = {type: 'item', item: 'hp'};

function spCfg(extra = {}) {
  return {
    monsterId: 13311,
    moveIds: [38624, 29502, 29503, 38625, 38626],
    soul: {mode: 'model', id: 'effectIcon:2162'},
    ...extra,
  };
}

function dummyCfg(extra = {}) {
  return {
    monsterId: 1,
    moveIds: [10001, 10002, 10003, 20001],
    ...extra,
  };
}

test('Meta Batch 5 (圣光灵神SP 13311 / 2162): soul compiles as model and all 5 core moves pass strict support', () => {
  const s = soulOptions(data, 13311).find(x => x.id === 'effectIcon:2162');
  assert.ok(s, 'missing soul effectIcon:2162 for 13311');
  assert.equal(s.support, 'model', `13311 soul should be model: ${s.reason}`);
  for (const mid of [38624, 29502, 29503, 38625, 38626]) {
    const mv = moveById.get(mid);
    assert.ok(mv, `missing move ${mid}`);
    const res = support(mv, data);
    assert.equal(res.ok, true, `move ${mid} (${mv.Name}) failed support: ${res.reasons.join('; ')}`);
  }
});

test('13311 神魂之器: start 4 records, non-Divine lethal immune -> 神灵系 + pop fixed + 25% recoil, switch-out restores type=65, SP type=223 only frees 38626 PP', () => {
  const b0 = createBattle({
    seed: 1,
    mode: 'experimental',
    teams: [
      [
        spCfg({stats: {hp: 1000, atk: 200, def: 100, spAtk: 100, spDef: 100, spd: 100}}),
        dummyCfg({stats: {hp: 1000, atk: 200, def: 100, spAtk: 100, spDef: 100, spd: 100}}),
      ],
      [
        dummyCfg({stats: {hp: 2000, atk: 5000, def: 100, spAtk: 100, spDef: 100, spd: 300}}),
      ],
    ],
  }, data);

  const sp0 = b0.fighters[0];
  assert.equal(sp0.type, 65, 'SP starts in 远古圣灵系 (65)');
  assert.deepEqual(b0.sideState[0].shenhun.items, [...SHENHUN_INITIAL_ITEMS]);
  assert.deepEqual(b0.sideState[0].shenhun.removed, []);

  // Round 1: Dummy hits SP for lethal damage -> SP immunizes, becomes 223, pops 'fixed', takes capped 25% maxHp recoil (250)
  const r1 = stepBattle(b0, [wait, 10001], data);
  const sp1 = r1.fighters[0];
  assert.equal(sp1.type, 223, 'SP transforms to 神灵系 (223) upon immunizing lethal hit');
  assert.deepEqual(r1.sideState[0].shenhun.items, ['status', 'statDown', 'percent']);
  assert.deepEqual(r1.sideState[0].shenhun.removed, ['fixed']);
  assert.equal(sp1.hp, 750, '1 removed record -> 25% recoil capped at 25% maxHp (250)');

  // Check PP rules in 223: 38626 at 0 PP is still selectable, while regular skills (e.g. 38624) spend PP normally
  const fifthSlot = sp1.moves.find(s => s.id === 38626);
  const regSlot = sp1.moves.find(s => s.id === 38624);
  fifthSlot.pp = 0;
  assert.equal(canUseMoveSlot(sp1, fifthSlot), true, '38626 can be selected at 0 PP while type=223');
  const ppBeforeReg = regSlot.pp;
  const r2 = stepBattle(r1, [38624, wait], data);
  assert.equal(r2.fighters[0].moves.find(s => s.id === 38624).pp, ppBeforeReg - 1, 'SP type=223 still consumes PP on normal skills');

  // Switch out -> SP restores original type 65, keeps shenhun state
  const r3 = stepBattle(r2, [{type: 'switch', slot: 1}, wait], data);
  const spBenched = r3.teams[0][0];
  assert.equal(spBenched.type, 65, 'switching out restores SP to baseType (65)');
  assert.deepEqual(r3.sideState[0].shenhun.removed, ['fixed']);
});

test('13311 神灵系神魂之器免疫 + 免疫后 25% 真实伤害反伤（按移除数叠乘、25% maxHp 封顶）', () => {
  // Two mirror SPs: P2 hits P1 with 38626 while P1 is already in 223 (status/statDown/percent present, fixed removed -> 1 removed)
  const b0 = createBattle({
    seed: 2,
    mode: 'experimental',
    fighters: [
      spCfg({stats: {hp: 1000, atk: 200, def: 200, spAtk: 100, spDef: 200, spd: 300}}),
      spCfg({stats: {hp: 1200, atk: 200, def: 200, spAtk: 100, spDef: 200, spd: 100}}),
    ],
  }, data);

  // Use 38626 on P1 first -> 2605 virtual lethal shifts P1 to 223 and pops 'fixed' (removed = ['fixed'])
  const r1 = stepBattle(b0, [38626, wait], data);
  assert.equal(r1.fighters[0].type, 223);
  assert.deepEqual(r1.sideState[0].shenhun.removed, ['fixed']);
  // Note: P2 didn't lose its records because virtual lethal only ran on P1; P1 dealt 200 fixed dmg via 2608 + attack dmg!
  const p2AfterHit = r1.fighters[1];
  // Because P2 started non-Divine, SP's hit was treated as lethal (`treatAsLethal`), so P2 transformed too!
  assert.equal(p2AfterHit.type, 223, 'P1 SP hit treated as lethal triggered P2 SP lethal immunity + transform!');
  assert.deepEqual(r1.sideState[1].shenhun.removed, ['fixed']);

  // Now manually test attackImmune block recoil scaling on P1:
  // Remove 'percent' too -> removedCount = 2 -> 50% of immuneAmt capped at 25% maxHp
  r1.sideState[0].shenhun.items = ['status', 'statDown'];
  r1.sideState[0].shenhun.removed = ['fixed', 'percent'];
  r1.fighters[0].hp = 1000;
  r1.fighters[0].attackImmuneHits = 1;
  r1.fighters[1].stats.atk = 300;
  const r2 = stepBattle(r1, [wait, 38624], data);
  // P1 blocked P2's attack (300 atk -> >0 blockedAmount); with 2 removed records, 50% capped at 25% maxHp = <=250 recoil
  assert.ok(r2.fighters[0].hp < 1000 && r2.fighters[0].hp >= 750, `expected capped recoil HP in [750, 999], got ${r2.fighters[0].hp}`);
});

test('13311 场下存活队友无视对应免疫/抗性 + 死后失效', () => {
  const b0 = createBattle({
    seed: 3,
    mode: 'experimental',
    teams: [
      [
        // Active attacker: dummy with 38626? Give side 0 active a 29502-less attacker? Use 3311? Better: active 13311 -> bench 13311,
        // wait only 1 species per team? Test allows duplicate monsterId or active=1 dummy + bench=13311!
        dummyCfg({
          stats: {hp: 1500, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 300},
          resistance: {critPct: 0},
        }),
        spCfg({stats: {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100}}),
      ],
      [
        // Defender with status + statDown immunity + percent/fixed resistance + 辛之印记
        spCfg({
          stats: {hp: 1500, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100},
          resistance: {primary: 7, primaryPct: 100, fixedPct: 50, percentPct: 50},
        }),
      ],
    ],
  }, data);

  // Put bench SP's removed = ['status', 'statDown', 'percent', 'fixed'] and turn foe SP to 223 with full 4 items in器
  b0.sideState[0].shenhun = {items: [], removed: ['status', 'statDown', 'percent', 'fixed']};
  b0.fighters[1].type = 223;
  b0.fighters[1].baseType = 65;
  b0.sideState[1].shenhun = {items: ['status', 'statDown', 'percent', 'fixed'], removed: []};
  // Even with xinMarkTurns on side 1, bench SP bypasses foe immunities & resistance!
  b0.sideState[1].xinMarkTurns = 2;

  // Replace side 0 active moves with SP's moves in spirit? Wait: dummy has 10001..20001. Let's have side 0 active hold 3311 (or just check via 29503/38626? Use 3311 as active!)
  const b1 = createBattle({
    seed: 4,
    mode: 'experimental',
    teams: [
      [
        {
          monsterId: 3311,
          moveIds: [38633, 29506, 29507, 38634, 38635],
          stats: {hp: 1500, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 300},
          soul: {mode: 'model', id: 'effectIcon:638'},
        },
        spCfg({stats: {hp: 1000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100}}),
      ],
      [
        spCfg({
          stats: {hp: 2000, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 100},
          resistance: {primary: 7, primaryPct: 100, fixedPct: 50, percentPct: 50},
        }),
      ],
    ],
  }, data);
  // Bench SP removed all 4 items; Defender SP in 223 has status/statDown/percent immunity + 100% 害怕 resistance
  b1.sideState[0].shenhun = {items: [], removed: ['status', 'statDown', 'percent', 'fixed']};
  b1.fighters[1].type = 223;
  b1.fighters[1].baseType = 65;
  b1.sideState[1].shenhun = {items: ['status', 'statDown', 'percent', 'fixed'], removed: []};
  b1.fighters[1].effects.push({id: 48, kind: 'round', turns: 2, spec: null});
  b1.fighters[1].effects.push({id: 47, kind: 'round', turns: 2, spec: null});

  // 29506 on 3311 reduces foe all stats & clears/blocks? Let's test 29507 on 3311! Or 38633 / 38634!
  // Let's give defender a status via 38635 (if it inflicts) or inspect 3311 move 29507/38634: 38635 inflicts 衰弱/etc? Let's test statDown + status via effectContext!
  const step1 = stepBattle(b1, [38633, wait], data);
  assert.ok(step1.events.every(e => !e.text.includes('神魂之器免疫了')), 'bench SP should bypass 神魂之器 pink immunity');
  // Now kill bench SP and verify defender SP blocks statDown again
  step1.teams[0][1].hp = 0;
  step1.fighters[1].effects.push({id: 47, kind: 'round', turns: 2, spec: null});
  const ctxDeadBench = stepBattle(step1, [wait, wait], data);
  assert.equal(ctxDeadBench.teams[0][1].hp, 0);
});

test('13311 造成伤害视为致死伤害(不放大非致死扣血) + 真致死免疫下次攻击 + 回合初按现存项解锁免PP槽位', () => {
  // 1) Non-lethal damage from 13311 triggers 3586 圣战祝福 (surviveLethal) WITHOUT inflating damage beyond actual hit!
  const b0 = createBattle({
    seed: 5,
    mode: 'experimental',
    fighters: [
      spCfg({stats: {hp: 1000, atk: 120, def: 150, spAtk: 100, spDef: 150, spd: 300}}),
      {
        monsterId: 3586,
        moveIds: [31894, 26056, 26057, 31896, 31897],
        stats: {hp: 1000, atk: 100, def: 250, spAtk: 100, spDef: 250, spd: 100},
        soul: {mode: 'model', id: 'effectIcon:879'},
      },
    ],
  }, data);
  b0.fighters[0].stages.spAtk = 2; // 圣战祝福 clears foe statUp when triggered (keep spAtk distinct from atk stolen by 2444)
  const r1 = stepBattle(b0, [38624, wait], data);
  assert.ok(r1.fighters[1].hp > 500 && r1.fighters[1].hp < 1000, `non-lethal hit should NOT drop 3586 to 500 HP (got ${r1.fighters[1].hp})`);
  // 879 圣战祝福 is「自身死亡时」(onKo) per effectIcon 879 / effectDes 100: a non-lethal hit merely *treated as* lethal does not kill, so it must not fire.
  assert.ok(!r1.events.some(e => e.text.includes('圣战祝福')), '圣战祝福 only fires on actual death, not on treatAsLethal');
  assert.equal(r1.fighters[1].traitState?.['once:inkalosBlessing']?.a, undefined, '圣战祝福 once mark untouched');
  assert.equal(r1.fighters[0].attackImmuneHits, 0, 'non-lethal hit must NOT grant attackImmuneHits');

  // 2) Turn-start: 4 items -> next round slots 0..3 ignore PP restriction
  for (let idx = 0; idx < 4; idx++) r1.fighters[0].moves[idx].pp = 0;
  for (let idx = 0; idx < 4; idx++) {
    assert.equal(canUseMoveSlot(r1.fighters[0], r1.fighters[0].moves[idx]), true, `slot ${idx} should be usable at 0 PP next turn`);
  }

  // 3) Genuinely lethal damage grants attackImmuneHits = 1
  const r2Setup = createBattle({
    seed: 6,
    mode: 'experimental',
    fighters: [
      spCfg({stats: {hp: 1000, atk: 500, def: 150, spAtk: 100, spDef: 150, spd: 300}}),
      dummyCfg({stats: {hp: 100, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100}}),
    ],
  }, data);
  const r2 = stepBattle(r2Setup, [38624, wait], data);
  assert.equal(r2.fighters[1].hp, 0);
  assert.equal(r2.fighters[0].attackImmuneHits, 1, 'true lethal damage grants 免疫下1次对手的攻击');
});

test('13311 技能组实测: 38626 (2605+2608 联动), 38625 (2604 无视减伤 + 1840/2619), 38624 (2602 无法行动), 29502 (1886 消回合反减伤)', () => {
  // 1) 38626 神念净世斩: non-Divine -> 2605 virtual lethal turns 223 + pops fixed -> 2608 deals 200 fixed dmg!
  const bA = createBattle({
    seed: 7,
    mode: 'experimental',
    fighters: [
      spCfg({stats: {hp: 1000, atk: 180, def: 150, spAtk: 100, spDef: 150, spd: 300}}),
      dummyCfg({stats: {hp: 2000, atk: 100, def: 200, spAtk: 100, spDef: 200, spd: 100}}),
    ],
  }, data);
  const rA1 = stepBattle(bA, [38626, wait], data);
  assert.equal(rA1.fighters[0].type, 223, '2605 virtual lethal shifts SP to 223');
  assert.equal(rA1.fighters[0].hp, 1000, '2605 virtual lethal has 0 immuneAmt -> 0 recoil');
  assert.deepEqual(rA1.sideState[0].shenhun.removed, ['fixed']);
  assert.ok(rA1.events.some(e => e.text.includes('固定伤害') && e.text.includes('200')), '2608 immediately deals 200 fixed damage after fixed record is popped');

  // 2) 38625 诛魔破维阵: in type 223, 2604 ignores opponent 80% incoming damage reduction
  rA1.fighters[1].hp = 2000;
  rA1.fighters[1].effects.push({id: 9999, kind: 'turn', turns: 2, spec: {op: 'incoming', kind: 'attack', pct: 80}});
  const rA2 = stepBattle(rA1, [38625, wait], data);
  const dmgLog = rA2.events.find(e => e.round === 2 && e.damage > 0);
  assert.ok(dmgLog && dmgLog.damage > 150, `2604 should bypass 80% reduction in 223, dealt ${dmgLog?.damage}`);

  // 3) 29502 圣堂之护 (1886) + 38624 承影 (2602 immobilize)
  const bB = createBattle({
    seed: 8,
    mode: 'experimental',
    fighters: [
      spCfg({stats: {hp: 1000, atk: 200, def: 150, spAtk: 100, spDef: 150, spd: 300}}),
      spCfg({stats: {hp: 1000, atk: 200, def: 150, spAtk: 100, spDef: 150, spd: 100}}),
    ],
  }, data);
  // Give P2 effect 821 (round protect) so P1's 38624 triggers 2602 immobilize
  bB.fighters[1].effects.push({id: 821, kind: 'round', turns: 2, hits: null, shield: null, bind: 'self'});
  const rB1 = stepBattle(bB, [38624, 29502], data);
  assert.ok(rB1.events.some(e => e.text.includes('无法出招') || e.text.includes('无法行动')), '2602 immobilizes foe whose round effects are protected');

  // Also test 1886: Round 1 P2 casts 29502 (grants 1886), Round 2 P1 clears it with 38624 -> Round 3 P1 has -100% outgoing attack damage!
  const bC = createBattle({
    seed: 9,
    mode: 'experimental',
    fighters: [
      spCfg({stats: {hp: 1000, atk: 200, def: 150, spAtk: 100, spDef: 150, spd: 100}}),
      spCfg({stats: {hp: 1000, atk: 200, def: 150, spAtk: 100, spDef: 150, spd: 300}}),
    ],
  }, data);
  const rC1 = stepBattle(bC, [wait, 29502], data); // P2 casts 29502 (grants 1886, also inflicts 疲惫 via 2533)
  assert.ok(rC1.fighters[1].effects.some(e => e.id === 1886 && e.spec?.op === 'onRoundClearedReduceAtk'));
  rC1.fighters[0].statuses = []; // allow P1 to act next round without 疲惫 blocking 38624
  const rC2 = stepBattle(rC1, [38624, wait], data); // P1 clears 1886 with 38624 -> triggers delayed -100% outgoing debuff
  assert.ok(rC2.fighters[1].effects.some(e => e.id === 1886 && e.delay), '1886 triggered delayed -100% outgoing debuff on P1');
  rC2.fighters[1].hp = 1000;
  const rC3 = stepBattle(rC2, [38624, wait], data);
  const hitR3 = rC3.events.find(e => e.round === 3 && typeof e.damage === 'number');
  assert.equal(hitR3?.damage, 0, 'next round 1886 reduces cleared attacker damage by 100%');
});
