import test from 'node:test';
import assert from 'node:assert/strict';
import { runStaticAudit } from '../../audit-static.mjs';
import { SKILL_EFFECTS } from '../../effects/registry.mjs';
import { PRIMITIVES, PREDICATES, HOOKS } from '../../traits/index.mjs';
import {
  STAY_STATE_KEYS,
  registerStayStateKeys,
  registerOnLeaveHandler,
  listOnLeaveHandlers,
  runRegisteredOnLeave,
  ensureTraitState,
} from '../../traits/spirit-helpers.mjs';
import { ensureTs } from '../../traits/meta-ops-b13.mjs';
import { createBattle, stepBattle, cloneBattleState } from '../../engine.mjs';

test('static audit: 0 dead spec.ops, 0 orphaned bare fields, 0 .ts alias leaks, valid meta-top20.json', () => {
  const report = runStaticAudit();
  assert.ok(report.fileCount >= 30, `expected >=30 simulator files, got ${report.fileCount}`);
  assert.ok(report.rosterCount > 0, `expected non-empty meta roster, got ${report.rosterCount}`);
  assert.deepEqual(
    report.deadSpecOps,
    [],
    `Found unconsumed dead spec.ops: ${JSON.stringify(report.deadSpecOps)}`,
  );
  assert.deepEqual(
    report.orphanedBareFields,
    [],
    `Found orphaned ._xxx fields (add consumer/producer or document in BARE_FIELD_ALLOWLIST): ${JSON.stringify(report.orphanedBareFields)}`,
  );
  assert.deepEqual(
    report.tsAliasViolations,
    [],
    `Found forbidden fighter.ts alias assignment (breaks cloneBattleState): ${JSON.stringify(report.tsAliasViolations)}`,
  );
  assert.deepEqual(
    report.directSpiritImportViolations,
    [],
    `Found forbidden direct spirit-plugin import (route via RuleCenter/EventCenter/SpecOpRegistry instead): ${JSON.stringify(report.directSpiritImportViolations)}`,
  );
  assert.deepEqual(
    report.rawStageWriteViolations,
    [],
    `Found forbidden raw .stages element write (route via kernel/stage-pipeline.mjs instead): ${JSON.stringify(report.rawStageWriteViolations)}`,
  );
  assert.deepEqual(
    report.rawTypeWriteViolations,
    [],
    `Found forbidden raw fighter .type write (route via kernel/type-pipeline.mjs instead): ${JSON.stringify(report.rawTypeWriteViolations)}`,
  );
  assert.deepEqual(
    report.rawStatusClearViolations,
    [],
    `Found forbidden raw .statuses = [] write (route via statuses.mjs clearStatuses/resetStatuses): ${JSON.stringify(report.rawStatusClearViolations)}`,
  );
  assert.deepEqual(
    report.rawShieldClearViolations,
    [],
    `Found forbidden raw .shield = 0 write (route via effects/ops.mjs breakShield/resetShield): ${JSON.stringify(report.rawShieldClearViolations)}`,
  );
  assert.deepEqual(
    report.ampBoolArgViolations,
    [],
    `Found forbidden applyOutgoingAmp boolean 3rd arg: ${JSON.stringify(report.ampBoolArgViolations)}`,
  );
  assert.deepEqual(
    report.missingSkillGateViolations,
    [],
    `Found skill-gated spec.op missing gate:'skill': ${JSON.stringify(report.missingSkillGateViolations)}`,
  );
  assert.deepEqual(
    report.monsterIdHardcodeViolations,
    [],
    `Exceeded monsterId hardcode ratchet in engine.mjs/effects/: ${JSON.stringify(report.monsterIdHardcodeViolations)}`,
  );
  assert.deepEqual(
    report.metaRosterIssues,
    [],
    `Found meta-top20.json structural issues: ${JSON.stringify(report.metaRosterIssues)}`,
  );
  assert.equal(report.ok, true);
});

test('registries: SKILL_EFFECTS, PRIMITIVES, PREDICATES, HOOKS load cleanly with non-empty valid entries', () => {
  assert.ok(SKILL_EFFECTS.size > 100, `expected >100 skill effects, got ${SKILL_EFFECTS.size}`);
  for (const [id, def] of SKILL_EFFECTS.entries()) {
    assert.ok(Number.isInteger(id) && id > 0, `invalid SKILL_EFFECTS key ${id}`);
    assert.ok(def && typeof def === 'object', `SKILL_EFFECTS[${id}] must be an object`);
  }
  assert.ok(Object.keys(PRIMITIVES).length > 50);
  assert.ok(Object.keys(PREDICATES).length > 20);
  assert.equal(new Set(HOOKS).size, HOOKS.length, 'HOOKS must not contain duplicate names');
});

test('spirit-helpers: ensureTraitState and ensureTs never attach a .ts alias on fighters', () => {
  const f1 = { monsterId: 1 };
  const ts1 = ensureTraitState(f1);
  assert.equal(ts1, f1.traitState);
  assert.equal('ts' in f1, false, 'ensureTraitState must not create fighter.ts alias');

  const f2 = { monsterId: 2 };
  const ts2 = ensureTs(f2);
  assert.equal(ts2, f2.traitState);
  assert.equal('ts' in f2, false, 'ensureTs must not create fighter.ts alias');
});

test('spirit-helpers: declarative registerStayStateKeys and registerOnLeaveHandler auto-clean on switch-out', () => {
  const key = '__test_phase1:stayKey';
  const handlerId = '__test_phase1:leaveHook';
  let calledWith = null;

  registerStayStateKeys([key]);
  registerOnLeaveHandler(handlerId, (fighter) => {
    if (fighter.traitState?.__test_phase1_custom) {
      calledWith = fighter.monsterId;
      delete fighter.traitState.__test_phase1_custom;
    }
  });

  try {
    assert.ok(listOnLeaveHandlers().includes(handlerId));

    // Zero-data synthetic 2v2 team battle to verify engine.mjs resetFighterOnSwitchOut triggers registry
    const learn = [1001, 1002, 1003, 1004].map(ID => ({ ID, LearningLv: 1 }));
    const miniData = {
      monsters: [
        { ID: 1, DefName: '甲', Type: 1, HP: 100, Atk: 100, Def: 100, SpAtk: 100, SpDef: 100, Spd: 100, LearnableMoves: { Move: learn } },
        { ID: 2, DefName: '乙', Type: 1, HP: 100, Atk: 100, Def: 100, SpAtk: 100, SpDef: 100, Spd: 100, LearnableMoves: { Move: learn } },
      ],
      moves: [1001, 1002, 1003, 1004].map(ID => ({
        ID, Name: `撞击${ID}`, Category: 1, Type: 1, Power: 40, MaxPP: 35, Accuracy: 100, Priority: 0, CritRate: 0,
      })),
      types: [{ id: 1, name: '普通', en: ['normal'] }],
      relations: [{ type: 'normal', Opponent: [{ type: 'normal', multiple: 1 }] }],
      effects: [],
      effectIcons: [],
    };
    const mk = (id) => ({
      monsterId: id,
      moveIds: [1001, 1002, 1003, 1004],
      soul: { mode: 'off' },
      stats: { hp: 500, atk: 200, def: 200, spAtk: 200, spDef: 200, spd: 200 },
    });
    const st = createBattle(
      { seed: 7, mode: 'experimental', teams: [[mk(1), mk(2)], [mk(1), mk(2)]] },
      miniData,
    );
    const ts = ensureTraitState(st.fighters[0]);
    ts[key] = { k: 'counter', n: 3 };
    ts.__test_phase1_custom = true;
    ts['__test_phase1:battlePersist'] = 42;

    const cloned = cloneBattleState(st);
    const next = stepBattle(st, [{ type: 'switch', slot: 1 }, 1001], miniData);
    const nextFromClone = stepBattle(cloned, [{ type: 'switch', slot: 1 }, 1001], miniData, structuredClone);

    const bench = next.teams[0][0];
    assert.equal(bench.traitState[key], undefined, 'registered stay-state key must be deleted on switch-out');
    assert.equal(bench.traitState.__test_phase1_custom, undefined, 'registered onLeave handler must run on switch-out');
    assert.equal(bench.traitState['__test_phase1:battlePersist'], 42, 'unregistered battle-scoped keys must persist');
    assert.equal(calledWith, 1);
    assert.deepEqual(next.teams[0][0].traitState, nextFromClone.teams[0][0].traitState);
  } finally {
    STAY_STATE_KEYS.delete(key);
    // Re-register no-op so handler leaves zero side effects for subsequent tests
    registerOnLeaveHandler(handlerId, () => {});
    runRegisteredOnLeave({ traitState: {} }, null);
  }
});
