/**
 * Ingress Battle Snapshot Normalization & Shared Capture Utilities (`rl/capture/normalize.mjs`).
 *
 * Establishes a single clean ingress contract for battle payloads originating from:
 *   - `seer-fight-record` live TCP snapshots (overlay HUD)
 *   - Headless offline packet senders (`advisor_server.py`)
 *   - Saved `battle_*.json` offline replay records (`audit:live`, `evaluate_battle_with_checkpoint`)
 *
 * Concentrates field-name aliases (`sp_atk`/`spAtk`, `acc`/`accuracy`, `bench_hp`/`changehps`,
 * `_live` defaults) at the boundary so downstream replay, encoding, and MCTS modules consume
 * one uniform structure without duplicating compatibility branches.
 */

export const SUIT_NAME_TO_ID = new Map([
  ['晨曦之星战甲', 'chenxi_zhixing'],
  ['晨曦之星', 'chenxi_zhixing'],
  ['影翼裁决', 'yingyi_caijue'],
  ['皇御神临战甲', 'huangyu_shenlin'],
]);

export const SUIT_NUM_TO_ID = new Map([
  [447, 'chenxi_zhixing'],
  [462, 'yingyi_caijue'],
  [429, 'huangyu_shenlin'],
]);

export const DEFAULT_FALLBACK_STATS = {atk: 380, def: 320, spAtk: 380, spDef: 320, spd: 340};

export function toSuitId(playerInfo) {
  const s = playerInfo?.suit;
  if (!s) return null;
  if (typeof s === 'string') {
    if (SUIT_NAME_TO_ID.has(s)) return SUIT_NAME_TO_ID.get(s);
    return s;
  }
  if (s.id != null && SUIT_NUM_TO_ID.has(Number(s.id))) return SUIT_NUM_TO_ID.get(Number(s.id));
  if (s.name && SUIT_NAME_TO_ID.has(s.name)) return SUIT_NAME_TO_ID.get(s.name);
  return null;
}

export function buildVocabMap(raw) {
  if (!raw) return null;
  if (raw instanceof Map) return raw;
  const m = new Map();
  for (const [k, v] of Object.entries(raw)) {
    const numK = Number(k);
    m.set(Number.isFinite(numK) && String(numK) === String(k) ? numK : k, Number(v));
  }
  return m;
}

export function clampInt(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, Math.trunc(n)));
}

export function makeCounter(n, extra = null) {
  const base = {k: 'counter', a: 1, p: 0, l: 0, b: 0, e: 0, n};
  return extra ? {...base, ...extra} : base;
}

export function validSkills(skills) {
  if (!Array.isArray(skills)) return [];
  return skills.filter(sk => sk && Number(sk.id ?? 0) > 0);
}

export function findPetSlot(team, {catchTime = 0, petId = 0} = {}) {
  if (catchTime) {
    const i = team.findIndex(p => p.catchTime === catchTime);
    if (i >= 0) return i;
  }
  if (petId) {
    const i = team.findIndex(p => p.monsterId === petId);
    if (i >= 0) return i;
  }
  return -1;
}

export function isActionFailed(act) {
  if (!act) return false;
  const res = Array.isArray(act.skill_result) ? act.skill_result : null;
  const dmg = Number(act.damage ?? 0);
  const isStatusMove = act.skill_power != null && Number(act.skill_power) === 0;
  return Boolean(
    (res && res.includes(1) && !res.includes(2) && (isStatusMove || !(dmg > 0))) ||
    (Number(act.skill_id ?? 0) > 0 && act.atk_times === 0),
  );
}

export function isSkillFailedAction(act) {
  return Boolean(
    act && (
      (Array.isArray(act.skill_result) && act.skill_result.includes(1)) ||
      (Number(act.skill_id ?? 0) > 0 && act.atk_times === 0)
    ),
  );
}

export function normalizeStageDict(raw, fallback = null) {
  const st = raw || {};
  const fb = fallback || {};
  return {
    atk: Number(st.atk ?? fb.atk ?? 0),
    def: Number(st.def ?? fb.def ?? 0),
    spAtk: Number(st.sp_atk ?? st.spAtk ?? fb.spAtk ?? 0),
    spDef: Number(st.sp_def ?? st.spDef ?? fb.spDef ?? 0),
    spd: Number(st.spd ?? fb.spd ?? 0),
    acc: Number(st.acc ?? st.accuracy ?? fb.acc ?? fb.accuracy ?? 0),
  };
}

export function normalizePlayerInfo(rawPlayer) {
  const p = rawPlayer && typeof rawPlayer === 'object' ? rawPlayer : {};
  return {
    ...p,
    pets: Array.isArray(p.pets) ? p.pets : [],
  };
}

export function normalizeLiveMeta(rawLive, {hasResult, hasStarted}) {
  const meta = rawLive && typeof rawLive === 'object' ? rawLive : {};
  return {
    ...meta,
    trigger: meta.trigger || (hasResult ? 'battle_end' : (hasStarted ? 'turn_end' : 'battle_start')),
    pending_switches: Array.isArray(meta.pending_switches) ? meta.pending_switches : [],
    pending_items: Array.isArray(meta.pending_items) ? meta.pending_items : [],
    pending_req_switch: (meta.pending_req_switch && typeof meta.pending_req_switch === 'object')
      ? meta.pending_req_switch
      : {},
  };
}

/**
 * Normalize an incoming battle snapshot / replay JSON into a consistent internal shape.
 * Does not mutate the caller's original object.
 */
export function normalizeBattleSnapshot(rawBattle) {
  const b = rawBattle && typeof rawBattle === 'object' ? rawBattle : {};
  const events = Array.isArray(b.events) ? b.events : [];
  const turns = Array.isArray(b.turns) ? b.turns : [];
  const beginEv = events.find(ev => ev && ev.type === 'battle_begin') || null;
  const hasStarted = Boolean(beginEv) || turns.length > 0;
  const player = normalizePlayerInfo(b.players?.player);
  const enemy = normalizePlayerInfo(b.players?.enemy);

  return {
    ...b,
    battle_id: b.battle_id ?? 0,
    be_challenged: b.be_challenged ?? 0,
    result: b.result ?? null,
    players: {player, enemy},
    events,
    turns,
    _beginEv: beginEv,
    _hasStarted: hasStarted,
    _live: normalizeLiveMeta(b._live, {hasResult: Boolean(b.result), hasStarted}),
  };
}

export function extractBenchHpForSide(turnRec, sideName, snap) {
  if (Array.isArray(snap?.bench_hp) && snap.bench_hp.length) {
    return snap.bench_hp;
  }
  const chAct = (turnRec?.actions || []).find(
    a => a && a.side === sideName && Array.isArray(a.changehps) && a.changehps.length,
  );
  return chAct ? chAct.changehps : null;
}

export function resolveActionIndex(team, activeSlot, action, moveById) {
  if (!action) return null;
  const f = team[activeSlot];
  if (action.action_type === 'switch') {
    const slot = findPetSlot(team, {
      catchTime: Number(action.to_catch_time ?? 0),
      petId: Number(action.to_pet_id ?? 0),
    });
    return slot >= 0 ? 7 + slot : null;
  }
  if (action.action_type === 'item') {
    const ch = Number(action.change_hp ?? 0);
    const name = String(action.item_name || '');
    if (
      ch > 0 ||
      name.includes('体力') ||
      name.includes('急救包') ||
      name.includes('神奇药水') ||
      name.includes('全能恢复') ||
      name.includes('状态解除')
    ) return 5;
    return 6;
  }
  if (action.action_type === 'skill' && f) {
    const sid = Number(action.skill_id ?? 0);
    const reg = f.moves.filter(m => !m.fifth);
    const fifth = f.moves.find(m => m.fifth);
    if (fifth && fifth.id === sid) return 4;
    const ri = reg.findIndex(m => m.id === sid);
    if (ri >= 0 && ri < 4) return ri;
  }
  return null;
}

export function inferTakenAction(turnRec, side, team, activeSlot, moveById) {
  const acts = (turnRec.actions || []).filter(a => a.side === side);
  if (!acts.length) return null;
  for (const kind of ['switch', 'item', 'skill']) {
    const a = acts.find(x => x.action_type === kind);
    if (a) return {idx: resolveActionIndex(team, activeSlot, a, moveById), action: a};
  }
  return null;
}

/**
 * Infer host/challenger identity from authoritative packet flags or observable in-battle tiebreaks.
 * Peak Arena 2503 always sends be_challenged=0, so challenger stays unknown (challengerKnown=false)
 * until an unambiguous tiebreak occurs (e.g., both sides active on forced-first 694 -> host moves first).
 */
export function inferObservedChallenger(battle, moveById) {
  if (Number(battle?.be_challenged ?? 0) !== 0) {
    return {challenger: 1, challengerKnown: true};
  }
  const ffUntil = [-1, -1];
  for (const t of battle?.turns || []) {
    const turnNum = Number(t?.turn ?? 0);
    const acts = t?.actions || [];
    const skills = acts.filter(a => a.action_type === 'skill' && Number(a.skill_id ?? 0) > 0);
    if (skills.length === 2 && turnNum <= ffUntil[0] && turnNum <= ffUntil[1]) {
      const m0 = moveById?.get(Number(skills[0].skill_id));
      const m1 = moveById?.get(Number(skills[1].skill_id));
      if (m0 && m1 && Number(m0.Category) !== 4 && Number(m1.Category) !== 4) {
        const hostSide = skills[0].side === 'enemy' ? 1 : 0;
        return {challenger: 1 - hostSide, challengerKnown: true};
      }
    }
    for (const a of acts) {
      const s = a.side === 'enemy' ? 1 : 0;
      if (a.action_type === 'switch') {
        ffUntil[s] = -1;
      } else if (a.action_type === 'skill') {
        const mv = moveById?.get(Number(a.skill_id ?? 0));
        const se = Array.isArray(mv?.SideEffect)
          ? mv.SideEffect.map(Number)
          : String(mv?.SideEffect || '').split(/[\s,]+/).filter(Boolean).map(Number);
        if (se.includes(694)) ffUntil[s] = turnNum + 2;
      }
    }
  }
  return {challenger: 0, challengerKnown: false};
}
