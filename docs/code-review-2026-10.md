# Code review, 2026-10-28

Read-only pass over the battle lab after the catalog stat-preset fix. Scope: `simulator/engine.mjs`, `effects/`, `traits/`, `souls/`, `equipment/`, `stat-presets.mjs`, `catalog.mjs`, `autoplay.mjs`, `strategy*.mjs`, `app.mjs`, tests, `repair/`, and `docs/`. No new battle features. `SEER_DATA_DIR` was not present in this environment, so client-data tests were skipped; synthetic suites were run.

Constraints this review treats as fixed: 1v1 only, HP and PP potions only and unlimited, engine stays small, battles that do not opt into new features stay bit-identical, the 10-round cap is intentional, and there are no per-skill special cases.

## What was fixed in this change

Catalog monsters did not carry race fields. `defaultNatureForMonster` / `defaultMintmarkForMonster` read `Atk` / `SpAtk`, got `0 >= 0`, and always chose adamant + 圣战之锋α. Special attackers were wrong on the UI path (`buildPresetStats` from `app.mjs`) and on the engine path that builds a fighter from catalog data with equipment and no `config.stats` (`engine.mjs` `defaultStats` → `buildPresetStats`). 4439 was 286/252 instead of 185/368. The catalog now copies the raw race record, and the preset path resolves that record before choosing a stat-changing nature and a Holy War α imprint. Nature, imprint, and equipment are each applied once. Panels for 4439, 4774, 4778, 4440, and 3138 match between the raw path and the catalog path, with and without suit/goggles.

Search-only stat indices were also wrong. See the medium finding below; that one-line mismatch is corrected in a separate commit and does not change `stepBattle`.

## Findings

### High — catalog default panel (fixed)

`simulator/stat-presets.mjs` (`resolveRacialBases`, `defaultNatureForMonster`, `defaultMintmarkForMonster`, `buildPresetStats`) and `simulator/catalog.mjs` (`racialFields`).

Before the fix, a catalog row only had `plainStats` and a finished `stats` panel. Auto nature never saw the race record, so every pet looked physical. `createBattle` without `config.stats` but with equipment took the same path (`engine.mjs` around the `defaultStats` call in `fighter`). Explicit `natureId` / `mintmarkId` hid it, which is why the older catalog test stayed green.

### Medium — solver stat index 4/5 (fixed, search only)

`simulator/effects/ops.mjs` keeps two orders on purpose:

- `STAT_KEYS` is `atk, def, spAtk, spDef, accuracy, spd` (internal iteration).
- `GAME_STAT_KEYS` is `atk, def, spAtk, spDef, spd, accuracy` (client effects 4 / 5 / 174).

`effects/registry.mjs` `applyStage` uses `gameStatKey`. `strategy-search.mjs` indexed the internal array, so a speed buff (args `[4, …]`) raised accuracy and an accuracy buff (args `[5, …]`) raised speed. That affected `applyExpectedStages` and `redundantSelfBuff` only. `stepBattle` was already correct (`atktype-cat4.test.mjs`). The search now calls `gameStatKey`. `default-moves.mjs` already used literals 0 and 2; its comment pointed at the wrong array and is corrected.

### Medium — `expectedDamage` is not the engine pipeline

`simulator/strategy.mjs` `expectedDamage` (about lines 87–158) and `projectedScore` (about 160–199) versus `simulator/engine.mjs` `stepBattle` (about 640–812) and `applyIncomingAttack` (about 322–358).

Intentional and documented: mean roll 236/255, no crit sample, suit retaliation via `traitApprox`.

Not the same formula, and the two numbers inside `expectedDamage` disagree with each other:

- `strike` multiplies `hitCount` and then subtracts shield / effect 49 once (`strategy.mjs` around 120–126).
- `dealt` subtracts that shield once and then multiplies `hitCount` (around 127–133).

The engine rolls, shields, and crits per hit (`engine.mjs` around 743–780). One effect-49 shield or one `shield` pool cannot absorb the sum and then get multiplied.

Also absent from the closed form, so the planner and `stepBattle` diverge on these:

- Effect 35 (punishment power), 41 (fire halve), 52 (first-mover force miss), 53/54 (attack multipliers), skill auras.
- Effect 39 PP drain. The engine runs it after order is fixed and before either action (`procRoundStartSkillEffects` in `effects/registry.mjs`, called from `engine.mjs` around 638). A drained slot can skip the action. The search transition never removes PP.
- Effect 6 recoil is a negative `heal` applied after both actions in `projectedScore`. In the engine, recoil is damage during the move, and the other fighter does not act if that drops HP to 0 (`engine.mjs` around 642).

Do not “fix” this by calling `stepBattle` inside `expectedDamage`. The closed form is what keeps the matrix cheap. Align the shield/multi-hit order and the recoil timing first; leave crit as an expectation.

### Medium — search move order drops skill priority and speed ties

`expectedStepState` (`strategy-search.mjs` around 262–281) and `projectedScore` add trait priority and `nextPriority`. `stepBattle` (`engine.mjs` around 614–637) also adds `auraPriority` and `movePriorityAdd`, and on an equal priority and equal speed it spends one RNG draw.

`previewTurnOrder` (`engine.mjs` around 850) clones first, so it does not spend the caller’s RNG. It still does not flip the coin; a tie is reported as a tie. That part is fine. The search treating a tie as “A goes first” is a silent bias, not a battle-state leak.

### Low — planner depth depends on the clock

`searchValue` (`strategy-search.mjs` around 360) stops when `performance.now()` passes `timeBudgetMs`. The same seed can expand fewer nodes on a slow run and return a different matrix. `stepBattle` itself stays seed-deterministic (`engine.mjs` `random`, speed-tie draw included). The determinism test uses a tiny tree and a 2s budget, so it does not catch this.

### Low — manual battle clone

`cloneBattleState` (`engine.mjs` around 515–554) lists every field. Today it copies stats, stages, moves, effects (including `spec` / `delay` / `gate` / `born`), statuses, guards, `traitState`, `nextPriority`, and `moveStreak`. `stepBattle` clones before mutating, and tests check the previous state is unchanged. No cross-round or cross-battle leak showed up. A new fighter field that is not added here will vanish on the next turn. `limitations` is shared by reference; nothing writes it after `createBattle`.

### Low — weakness uses one counter for stacks and duration

`addWeaknessLayer` (`statuses.mjs` around 107–123) stores stacks in `turns`. `tickStatusDurations` (around 286–300) decrements that same field, and `modifyIncomingAttackForStatus` (around 167–172) scales damage by the remaining value. If the real status keeps stacks until it is cleansed, this model both expires and weakens too fast. It is an uncalibrated rule, not an off-by-one in the tick helper.

### Low — two different “is this fire?” checks

Effect 41 halves damage when `move.Type === 3` (`engine.mjs` `FIRE_MOVE_TYPE`, used in `applyIncomingAttack`). Flammable → burn uses the type table name `fire`, and falls back to id 3 only when the type row is missing (`statuses.mjs` `isFireMove`). Tests build fire as id 3. If client data ever uses another id, effect 41 and flammable conversion disagree. Not changed here.

### Low — ETA under one second

`formatEta` in `app.mjs` (around 148) prints a sub-1000 millisecond value as seconds (`约 500 秒剩余`). Display only. Left unchanged.

### Tests that pass without checking the bug

- The old catalog preset test passed `natureId: 'modest'` and `mintmarkId: 'wu_alpha'`, so it never executed auto nature. Replaced by tests that compare raw and catalog panels, including the engine fighter with equipment and no `config.stats`.
- `default-moves.test.mjs` “real data: 布布花 and 巴鲁斯” returns immediately when `SEER_DATA_DIR` is unset, so `npm test` can be green without that assertion.
- `strategy-search.test.mjs` “deeper search favors setup” allows the boost row to be 0.02 worse than the blast row and still pass.
- `equipment.test.mjs` ends the search smoke test at `plan.line.length >= 1`. The suit cases above it are real; that last assertion is not.

`repair/` is offline decoding and inspection. It does not share RNG or battle state with the simulator.

## Checked and left as-is

- Potion order: an item has priority `Infinity` and is resolved before skills; both items resolve A then B with no speed-tie roll (`engine.mjs` around 612–650). PP restore includes the fifth slot. Unlimited uses are the rule.
- Effect 39 does not wait for a hit or for the user to move second. Both sides roll in side order after priority is known. PP is removed from every carried move. Matches `docs/simulator.md`.
- Effect 52 forces a miss only when the aura holder moved first, after PP is spent, and `MustHit` skips it (`foeAuraForcesMiss`, `engine.mjs` around 676).
- Round cap 10: both alive after round 10 is a draw (`engine.mjs` around 827). `maxRounds` can be overridden in tests. Do not change the default.
- 1v1: `createBattle` rejects a roster that is not length 2. Teammate effects throw in strict mode. No bench.
- Damage floor and the 217–255 roll live in one place in the engine. Crit is after the roll, then defense break, so the same hit does not benefit from the break. Multi-hit breaks defense between hits on purpose.
- Neutral natures are not in `NATURES`. Auto choice is only adamant or modest. Holy War α is only 锋 or 舞. IVs are 31 and EVs are 0 on the preset path.
- No per-move `if (move.ID === …)` branch in the engine. Suit behavior is trait primitives.

## Refactor assessment

A refactor is not worth doing as a project right now. The battle loop is the behavior. Splitting it, or folding traits into the effect table, will drift logs unless every change is pinned by a replay. The code is large in two files and duplicated in the solver, and that is the actual cost.

| Area | What | Effort | Risk to bit-identical battles | Do it? |
| --- | --- | --- | --- | --- |
| Stat index in the search | Use `gameStatKey` | Done | None (`stepBattle` untouched) | Done |
| `expectedDamage` shield × hits, effect-6 timing | Make `strike` and `dealt` use one shield pass per hit; apply effect-6 recoil before the other action in `projectedScore` | Small, search only | None if `stepBattle` is not edited | Next, with a test that a 2-hit move does not multiply leftover shield |
| Effect 39 / 52 in the search transition | Optional PP drain and force-miss on the expected step | Small, search only | None | After the shield fix, only if those moves show up in plans |
| One `scale` / stat helper | Copied in `engine.mjs`, `strategy.mjs`, `strategy-search.mjs` | Trivial | Low if it is a pure move | Not worth a change by itself |
| Shared attack function for engine and solver | Engine samples a roll; solver wants 236/255 | Medium | High. Floor order is easy to nudge | Only behind a golden replay of a seeded battle |
| Split `engine.mjs` (~900 lines) or `registry.mjs` (~1150) | `stepBattle` is one ordered procedure; the registry is a table | Large | High for the engine, low for moving registry entries | Leave the engine. The registry is already the extension point |
| Merge traits and skill effects | Both call `effects/ops.mjs` for heal, damage, stages | Large | High | Leave. Souls compile to trait nodes; skills stay SideEffects |
| `cloneBattleState` vs `structuredClone` | Hand copy is faster and was chosen on purpose | Medium | Medium. Missed field or extra random | Add a test that a trait + effect battle clone matches `structuredClone` on the fighter fields. Do not switch the default cloner |
| Clock-based search cutoff | Fixed node budget only, or a seeded fake clock | Small | None for battles; changes plans | Later, if planner tests flake |

Leave alone: the type chart and `combineRelation`, the RNG step (`0x6D2B79F5`), potion rules, the 10-round draw, strict vs experimental gating, soul text compilation, and equipment trait text. Those are either calibrated or explicitly deferred. Rewriting them does not make the engine smaller.

`engine.mjs` should stay the only place that decides action order, when PP is spent, and when a faint cancels the other side. New mechanics belong in the effect registry or a trait primitive, which is already the pattern for suits and souls.
