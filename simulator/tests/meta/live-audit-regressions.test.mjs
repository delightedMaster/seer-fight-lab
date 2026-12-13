// Regression tests for 70-spirit pool audit bugs confirmed by live Peak battle captures.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadData} from '../../data.mjs';
import {createBattle, stepBattle, previewTurnOrder} from '../../engine.mjs';

const data = loadData();
const WAIT = {type: 'item', item: 'pp'};

function cfg(monsterId, soulId, moveIds, extra = {}) {
  return {
    monsterId,
    moveIds,
    soul: soulId ? {mode: 'model', id: soulId} : {mode: 'off'},
    ...extra,
  };
}

test('1. SE #906 (4163 34779 / 5000 31140 / 4676 37511): ramps +step% per use up to cap% and resets on switch-out (live: match_20261212_222635_17 T38,T45)', () => {
  // Use 5000 圣灵谱尼 31140 (SE #906 args=[15, 10, 45]) with soul off for clean percent-damage measurement.
  const puni = cfg(5000, null, [31140, 25678, 31141, 25679, 31143], {
    stats: {hp: 1200, atk: 100, def: 400, spAtk: 100, spDef: 400, spd: 500},
  });
  const ally = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 1200, atk: 200, def: 400, spAtk: 200, spDef: 400, spd: 300},
  });
  const dummy = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 10000, atk: 100, def: 9999, spAtk: 100, spDef: 9999, spd: 100},
  });
  let st = createBattle({seed: 7, mode: 'experimental', teams: [[puni, ally], [dummy]]}, data);

  const expectedPcts = [15, 25, 35, 45, 45];
  for (let i = 0; i < expectedPcts.length; i++) {
    st.fighters[1].hp = 10000;
    const prevEvents = st.events.length;
    st = stepBattle(st, [31140, WAIT], data);
    const roundLogs = st.events.slice(prevEvents).map(e => e.text).join('\n');
    assert.ok(
      roundLogs.includes(`最大体力 ${expectedPcts[i]}%`),
      `use #${i + 1} should deal ${expectedPcts[i]}% percent damage, got:\n${roundLogs}`,
    );
    assert.ok(!roundLogs.includes('实验限制'), 'SE #906 should no longer emit limitation warning');
  }

  // Switch out and back in -> ramp resets back to 15%
  st = stepBattle(st, [{type: 'switch', slot: 1}, WAIT], data);
  st = stepBattle(st, [{type: 'switch', slot: 0}, WAIT], data);
  st.fighters[1].hp = 10000;
  const prevEvents = st.events.length;
  st = stepBattle(st, [31140, WAIT], data);
  const resetLogs = st.events.slice(prevEvents).map(e => e.text).join('\n');
  assert.ok(resetLogs.includes('最大体力 15%'), `after switch-out SE #906 must reset to 15%, got:\n${resetLogs}`);
});

test('2. #4800 无极圣武 (2009): attack skills permanently ignore foe +spd stages even without 武诛; status skills do not (live: match_20261212_220349_07 T24-T26)', () => {
  const wuji = cfg(4800, 'effectIcon:2009', [38086, 29149, 29150, 38087, 38088], {
    stats: {hp: 1400, atk: 600, def: 400, spAtk: 200, spDef: 400, spd: 460},
  });
  const foe = cfg(3788, null, [32907, 26542, 26543, 32911, 32912], {
    stats: {hp: 2000, atk: 400, def: 400, spAtk: 400, spDef: 400, spd: 420},
  });
  let st = createBattle({seed: 19, mode: 'experimental', fighters: [wuji, foe]}, data);
  // Strip 武诛 from foe and give foe +3 speed stage (420 * 2.5 = 1050 >> 460, while base 420 < 460)
  st.fighters[1].effects = st.fighters[1].effects.filter(e => e.spec?.op !== 'wuzhu');
  st.fighters[1].stages.spd = 3;

  // Attack skill (38088 圣武·虚极拓世, prio 0) vs foe status/attack (26543 天造草昧, prio 0) -> Wuji moves FIRST
  const atkOrder = previewTurnOrder(st, [38088, 26543], data);
  assert.equal(atkOrder.first, 0, 'Wuji attack skill must ignore foe +3 spd stage and act first');

  // Status skill (29149 乱武天傀, prio 0) vs foe attack (32912 混沌·生死判, prio 0) -> Wuji moves SECOND
  const statusOrder = previewTurnOrder(st, [29149, 32912], data);
  assert.equal(statusOrder.first, 1, 'Wuji status skill must NOT ignore foe +3 spd stage');

  // Verify actual stepBattle execution order matches T24 (attack -> first)
  const stAtk = stepBattle(st, [38088, 26543], data);
  const uses = stAtk.events.filter(e => e.round === 1 && e.text?.includes('使用「'));
  assert.ok(uses.length >= 2 && uses[0].text.includes('无极圣武'), `Wuji must act first in stepBattle, got: ${uses.map(u => u.text).join(' -> ')}`);
});

test('3. SE #585 (技能使用成功时): voided status move must NOT grant stat stages (live: match_20261210_195609_01 T11 & 215239_02 T29)', () => {
  const gaia = cfg(3056, null, [19366, 24779, 24780, 19368, 19369], {
    stats: {hp: 1200, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 300},
  });
  const foe = cfg(3586, null, [31894, 26056, 26057, 38119, 31897], {
    stats: {hp: 1500, atk: 400, def: 400, spAtk: 200, spDef: 400, spd: 500},
  });
  let st = createBattle({seed: 31, mode: 'experimental', fighters: [gaia, foe]}, data);
  // Block status skills on Gaia (24780 霸威冠宇 has SE #585 [+1 all])
  st.fighters[0].effects.push({
    id: 9999, kind: 'turn', turns: 2, hits: null, shield: null, bind: 'target',
    spec: {op: 'blockStatus', chance: 100},
  });
  st = stepBattle(st, [24780, WAIT], data);
  assert.equal(st.fighters[0].stages.atk, 0, 'SE #585 must NOT raise atk when voided by blockStatus');
  assert.equal(st.fighters[0].stages.spd, 0, 'SE #585 must NOT raise spd when voided by blockStatus');

  // When not blocked, 24780 succeeds and grants +1 all
  st.fighters[0].effects = [];
  st = stepBattle(st, [24780, WAIT], data);
  assert.equal(st.fighters[0].stages.atk, 1, 'SE #585 must raise atk when skill succeeds');
  assert.equal(st.fighters[0].stages.spd, 1, 'SE #585 must raise spd when skill succeeds');
});

test('4. #3613 芳馨·茉蕊儿 SE #2123 (37195 王·千春共绽): when foe has NO round effects, falls back to draining 1/3 foe maxHp (live: match_20261212_210624_05 T48)', () => {
  const moru = cfg(3613, null, [37193, 28646, 26131, 37194, 37195], {
    stats: {hp: 1200, atk: 200, def: 400, spAtk: 400, spDef: 400, spd: 500},
  });
  const foe = cfg(4762, null, [37912, 29047, 29048, 37913, 37914], {
    stats: {hp: 3000, atk: 300, def: 500, spAtk: 300, spDef: 500, spd: 200},
  });
  let st = createBattle({seed: 43, mode: 'experimental', fighters: [moru, foe]}, data);
  st.fighters[0].hp = 600; // missing 600 HP so drain heal is clearly observable
  st.fighters[1].effects = []; // NO round effects on foe
  st = stepBattle(st, [37195, WAIT], data);
  assert.equal(st.fighters[0].hp, 1200, `2123 must heal Moruier to full via 1/3 drain when foe has no round effects (hp=${st.fighters[0].hp})`);
  assert.ok(st.events.some(e => e.text?.includes('吸取') && e.text?.includes('1000')), `2123 must drain 1/3 of 3000 = 1000 HP, logs: ${st.events.map(e => e.text).join(' | ')}`);
});
