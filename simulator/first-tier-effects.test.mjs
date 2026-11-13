// 必先 sources (step 2): next-round grants (666 / 83 / 1552 / 777 / 823 / 827 / 1310 / 1817) and same-round low-HP 必先
// (1251 / 1634 / 1412), ranked by FIRST_TIER. Synthetic data; side 0 is always the slower side.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createBattle, stepBattle, forcedTierOf} from './engine.mjs';
import {FIRST_TIER, forcedFirst} from './effects/conditional-crit-priority.mjs';

const BASE = {hp: 1000, atk: 100, def: 100, spAtk: 100, spDef: 100, spd: 100};
const mv = (ID, o = {}) => ({ID, Name: 'm' + ID, Category: 1, Power: 40, Type: 1, MaxPP: 20, Accuracy: 100, MustHit: 1, Priority: 0, CritRate: 0, SideEffect: [], SideEffectArg: [], ...o});
const STATUS = mv(3, {Category: 4, Power: 0});
function duel(m1, {gender, setup = () => {}, m4 = mv(4)} = {}) {
  const moves = [m1, mv(2), STATUS, m4];
  const data = {moves, effects: [], types: [{id: 1, en: ['normal']}], relations: [{type: 'normal', Opponent: [{type: 'normal', multiple: 1}]}],
    monsters: [901, 902].map(ID => ({ID, DefName: String(ID), Type: 1, stats: BASE, regularMoveIds: [1, 2, 3, 4], fifthMoveIds: []}))};
  const s = createBattle({seed: 10, fighters: [901, 902].map((id, i) => ({monsterId: id, stats: {...BASE, spd: i ? 200 : 50}, moveIds: [1, 2, 3, 4],
    soul: {mode: 'off'}, experimental: true, ...(i === 0 && gender ? {gender} : {})}))}, data);
  setup(s);
  return {s, data};
}
const firstSide = st => st.events.filter(e => e.round === st.round).find(e => e.moveId != null)?.side;
// A 「下 N 回合」 grant is stored with a one-round delay; read the stored tier (0 = no grant).
const tierOn = f => Math.max(0, ...(f.effects || []).filter(e => e.spec?.op === 'forceFirst').map(e => e.spec.tier));

test('666 (status skill): next round the slower side attacks first and crits; tier 属性下回合无条件必先', () => {
  const {s, data} = duel(mv(1, {Category: 4, Power: 0, SideEffect: [666]}));
  const r1 = stepBattle(s, [1, 3], data);
  assert.equal(tierOn(r1.fighters[0]), FIRST_TIER.statusNextRound);
  const r2 = stepBattle(r1, [2, 4], data);
  assert.equal(firstSide(r2), 0);
  assert.ok(r2.events.some(e => e.round === 2 && e.text.includes('打出致命一击')));
});

test('83: male → 下两回合必定先手 (all skills); female → must crit; unset → nothing', () => {
  const male = duel(mv(1, {Category: 4, Power: 0, SideEffect: [83]}), {gender: 'male'});
  let st = stepBattle(male.s, [1, 3], male.data);
  st = stepBattle(st, [3, 4], male.data);
  assert.equal(firstSide(st), 0, 'status skill also goes first');
  const female = duel(mv(1, {Category: 4, Power: 0, SideEffect: [83]}), {gender: 'female'});
  const f1 = stepBattle(female.s, [1, 3], female.data);
  assert.equal(tierOn(f1.fighters[0]), 0);
  assert.ok(f1.fighters[0].mustCritTurns > 0);
  const none = duel(mv(1, {Category: 4, Power: 0, SideEffect: [83]}));
  assert.ok(stepBattle(none.s, [1, 3], none.data).events.some(e => e.text.includes('未设置性别')));
});

test('777 / 827 grant 必先 only when the clear succeeds; 827 also doubles next-round attack damage', () => {
  const up = s => { s.fighters[1].stages.atk = 2; };
  for (const [id, args] of [[777, [1]], [827, [1, 1]]]) {
    const hit = duel(mv(1, {SideEffect: [id], SideEffectArg: args}), {setup: up});
    const r1 = stepBattle(hit.s, [1, 3], hit.data);
    assert.equal(tierOn(r1.fighters[0]), FIRST_TIER.attackNextRound, String(id));
    assert.equal(firstSide(stepBattle(r1, [2, 4], hit.data)), 0, String(id));
    const miss = duel(mv(1, {SideEffect: [id], SideEffectArg: args}));
    assert.equal(tierOn(stepBattle(miss.s, [1, 3], miss.data).fighters[0]), 0, `${id} without foe stat-ups`);
  }
  const doubled = duel(mv(1, {SideEffect: [827], SideEffectArg: [1, 1]}), {setup: up});
  const plain = duel(mv(1, {SideEffect: [777], SideEffectArg: [1]}), {setup: up});
  const dealt = d => { const r1 = stepBattle(d.s, [1, 3], d.data); const r2 = stepBattle(r1, [2, 3], d.data); return r1.fighters[1].hp - r2.fighters[1].hp; };
  assert.ok(dealt(doubled) > dealt(plain) * 1.6);
});

test('1310 steals before damage and then grants 必先; 1817 needs a cleared round effect; 823 needs the foe alive', () => {
  const steal = duel(mv(1, {SideEffect: [1310], SideEffectArg: [1]}), {setup: s => { s.fighters[1].stages.atk = 2; }});
  const r1 = stepBattle(steal.s, [1, 3], steal.data);
  const texts = r1.events.map(e => e.text);
  assert.ok(texts.findIndex(t => t.includes('能力提升被吸取')) < texts.findIndex(t => t.includes('点伤害')));
  assert.equal(tierOn(r1.fighters[0]), FIRST_TIER.attackNextRound);
  assert.equal(r1.fighters[0].stole1310, undefined);
  const clear = duel(mv(1, {SideEffect: [1817]}), {setup: s => { s.fighters[1].effects.push({id: 44, kind: 'round', turns: 3, hits: null, shield: null, bind: 'self'}); }});
  assert.equal(tierOn(stepBattle(clear.s, [1, 3], clear.data).fighters[0]), FIRST_TIER.attackNextRound);
  const noClear = duel(mv(1, {SideEffect: [1817]}));
  assert.equal(tierOn(stepBattle(noClear.s, [1, 3], noClear.data).fighters[0]), 0);
  const alive = duel(mv(1, {SideEffect: [823], SideEffectArg: [1]}));
  assert.equal(tierOn(stepBattle(alive.s, [1, 3], alive.data).fighters[0]), FIRST_TIER.attackNextRound);
});

test('same-round low-HP 必先 (1251 / 1634 / 1412) and the higher tier wins between them', () => {
  for (const [id, limit] of [[1251, 200], [1634, 250], [1412, 300]]) {
    const low = duel(mv(1, {SideEffect: [id]}), {setup: s => { s.fighters[0].hp = limit - 1; }});
    assert.equal(firstSide(stepBattle(low.s, [1, 4], low.data)), 0, `${id} below ${limit}`);
    const high = duel(mv(1, {SideEffect: [id]}), {setup: s => { s.fighters[0].hp = limit; }});
    assert.equal(firstSide(stepBattle(high.s, [1, 4], high.data)), 1, `${id} at ${limit}`);
  }
  // Side 0: 1251 (低于 200, tier 3) at 150 HP; side 1 (faster): 1634 (低于 250, tier 2) at 150 HP → side 0 first.
  const both = duel(mv(1, {SideEffect: [1251]}), {m4: mv(4, {SideEffect: [1634]}), setup: s => { s.fighters[0].hp = 150; s.fighters[1].hp = 150; }});
  assert.equal(firstSide(stepBattle(both.s, [1, 4], both.data)), 0);
  assert.equal(forcedTierOf(FIRST_TIER.below300 * 1000 + 3), FIRST_TIER.below300);
});

test('1552 keeps all three grants: 必先, 必中 and 必定致命 for the next 2 rounds', () => {
  const {s, data} = duel(mv(1, {Category: 4, Power: 0, SideEffect: [1552]}));
  const r1 = stepBattle(s, [1, 3], data);
  const ops = r1.fighters[0].effects.map(e => e.spec?.op).sort();
  assert.deepEqual(ops, ['forceFirst', 'sure']);
  assert.ok(r1.fighters[0].mustCritTurns > 0);
  assert.ok(r1.events.some(e => e.text.includes('下 2 回合攻击必定命中')));
  const r2 = stepBattle(r1, [2, 4], data);
  assert.equal(firstSide(r2), 0);
});

test('1630: 攻击条件必先 only when the foe picks an attack; on a hit X% inflicts the status', () => {
  const m1 = mv(1, {SideEffect: [1630], SideEffectArg: [100, 6]});   // client status 6 = 害怕
  const vsAttack = duel(m1);
  const r = stepBattle(vsAttack.s, [1, 4], vsAttack.data);
  assert.equal(firstSide(r), 0, 'slower side goes first against an attack');
  assert.ok(r.fighters[1].statuses.length > 0, 'status on hit');
  const vsStatus = duel(m1);
  const q = stepBattle(vsStatus.s, [1, 3], vsStatus.data);
  assert.equal(firstSide(q), 1, 'no 必先 against a status move');
  assert.equal(q.fighters[1].statuses.length, 0);
  // Tier 攻击条件必先 beats a held 攻击下回合无条件必先 on the other side.
  const tiers = duel(m1, {setup: s => s.fighters[1].effects.push({id: 694, kind: 'turn', turns: 2, spec: {op: 'forceFirst', attacksOnly: true, tier: FIRST_TIER.attackNextRound}})});
  assert.equal(firstSide(stepBattle(tiers.s, [1, 4], tiers.data)), 0);
});

test('801: clear success → 必先 next N rounds and heal by the full damage dealt for M rounds', () => {
  const {s, data} = duel(mv(1, {SideEffect: [801], SideEffectArg: [1, 1]}), {setup: st => { st.fighters[1].stages.atk = 2; st.fighters[0].hp = 500; }});
  const r1 = stepBattle(s, [1, 3], data);
  assert.equal(tierOn(r1.fighters[0]), FIRST_TIER.attackNextRound);
  const before = r1.fighters[0].hp;
  const r2 = stepBattle(r1, [2, 3], data);
  assert.equal(firstSide(r2), 0);
  const dealt = r1.fighters[1].hp - r2.fighters[1].hp;
  assert.equal(r2.fighters[0].hp, Math.min(r2.fighters[0].maxHp, before + dealt));
  const none = duel(mv(1, {SideEffect: [801], SideEffectArg: [1, 1]}));
  assert.equal(tierOn(stepBattle(none.s, [1, 3], none.data).fighters[0]), 0);
});
