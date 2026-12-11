/**
 * Chongju-Calibrated Seer Peak Script Bot (`PeakScript V2`).
 *
 * Combines:
 *   1. Open-source Peak script `.ini` rules (`BP.ini`, `切换.ini`, per-foe overrides in `精灵出招/*.ini`)
 *   2. 67-pet Chongju 80-battle empirical + semantic combo library (`rl/peak-combos-67p.json`)
 *   3. Zero-lookahead Chongju-style 7-layer condition tree (<0.05ms/step):
 *        - PP emergency refill (vitality potion when core/fifth moves run dry)
 *        - Priority kill execute (never wastes a turn healing when priority KO is available)
 *        - Role-calibrated HP potion healing (`stall_heal` / `standard_heal` / `no_heal` with loop cap)
 *        - Regular kill execute
 *        - Low-frequency defensive switching when badly type-countered
 *        - Opponent stat-boost response (dispel/steal priority move when foe posStages >= +2)
 *        - Empirical entry opener, optional immunity maintenance, and high-frequency 2~4 move core cycles
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isTeamBattle, getMoveById} from '../simulator/engine.mjs';
import {hasStatusImmunity} from '../simulator/statuses.mjs';
import {
  getLegalActionMask,
  previewAttackDamage,
  previewMatchup,
} from './encoder.mjs';

export const DEFAULT_OPEN_SOURCE_PEAK_DIR =
  process.env.SEER_PEAK_SCRIPT_DIR ||
  path.resolve('Seer/seer_cfg/Peak/开源狂野出招');

const COMBO_67P_PATH = fileURLToPath(new URL('./peak-combos-67p.json', import.meta.url));
const COMBO_30P_PATH = fileURLToPath(new URL('./peak-combos-30p.json', import.meta.url));
export const DEFAULT_COMBO_SUPPLEMENT_PATH = fs.existsSync(COMBO_67P_PATH)
  ? COMBO_67P_PATH
  : COMBO_30P_PATH;

const gbkDecoder = new TextDecoder('gbk');

function readIniText(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.toString('utf8').slice(1);
  }
  return gbkDecoder.decode(buf);
}

function parseIniSections(text) {
  const sections = Object.create(null);
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      cur = line.slice(1, -1).trim();
      if (!sections[cur]) sections[cur] = Object.create(null);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0 && cur) {
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      sections[cur][k] = v ? v.split(/\s+/) : [];
    }
  }
  return sections;
}

function mergeDefaultTokens(existingMap, defaultArr, overrideDefault) {
  const tokens = Array.isArray(defaultArr) && defaultArr.length ? defaultArr.map(String) : null;
  if (!tokens) return existingMap ?? null;
  if (!existingMap) return new Map([['default', tokens]]);
  if (overrideDefault || !existingMap.has('default')) {
    const cloned = new Map(existingMap);
    cloned.set('default', tokens);
    return cloned;
  }
  return existingMap;
}

/**
 * Load open-source Peak `.ini` rules + Chongju-calibrated 67-pet rule library.
 */
export function loadPeakScriptBot(
  data,
  scriptDir = DEFAULT_OPEN_SOURCE_PEAK_DIR,
  comboSupplementPath = DEFAULT_COMBO_SUPPLEMENT_PATH,
) {
  const nameToId = new Map();
  for (const m of data.monsters || []) {
    if (m?.DefName) nameToId.set(m.DefName.trim(), m.ID);
  }

  const bp = {ban: [], lead: [], deploy: []};
  const deathSwitch = new Map(); // foeId (number) or 'default' -> number[]
  const customSwitch = new Map(); // myMonsterId -> Map(foeId|'default' -> number[])
  const monsterScripts = new Map(); // monsterId -> rule object
  const supplementSwitchRank = new Map(); // monsterId -> priority bonus

  const hasOpenSource = Boolean(scriptDir && fs.existsSync(scriptDir));
  if (hasOpenSource) {
    // 1. BP.ini
    const bpPath = path.join(scriptDir, 'BP.ini');
    if (fs.existsSync(bpPath)) {
      const sec = parseIniSections(readIniText(bpPath))['BP'] || {};
      bp.ban = (sec['禁用'] || []).map(Number).filter(Number.isFinite);
      bp.lead = (sec['首发'] || []).map(Number).filter(Number.isFinite);
      bp.deploy = (sec['出战'] || []).map(Number).filter(Number.isFinite);
    }

    // 2. 切换.ini
    const swPath = path.join(scriptDir, '切换.ini');
    if (fs.existsSync(swPath)) {
      const secs = parseIniSections(readIniText(swPath));
      const ds = secs['死亡切换'] || {};
      for (const [k, vals] of Object.entries(ds)) {
        const ids = vals.map(Number).filter(Number.isFinite);
        if (k === '默认') deathSwitch.set('default', ids);
        else if (/^\d+$/.test(k)) deathSwitch.set(Number(k), ids);
      }
      for (const [secName, entries] of Object.entries(secs)) {
        if (!/^\d+$/.test(secName)) continue;
        const mp = new Map();
        for (const [k, vals] of Object.entries(entries)) {
          const ids = vals.map(Number).filter(Number.isFinite);
          if (k === '默认') mp.set('default', ids);
          else if (/^\d+$/.test(k)) mp.set(Number(k), ids);
        }
        customSwitch.set(Number(secName), mp);
      }
    }

    // 3. 精灵出招/*.ini
    const moveDir = path.join(scriptDir, '精灵出招');
    if (fs.existsSync(moveDir)) {
      for (const file of fs.readdirSync(moveDir)) {
        if (!file.endsWith('.ini')) continue;
        const monName = file.slice(0, -4).trim();
        const monId = nameToId.get(monName);
        if (!monId) continue;
        const secs = parseIniSections(readIniText(path.join(moveDir, file)));
        const parseSection = (raw) => {
          if (!raw) return null;
          const map = new Map();
          for (const [k, tokens] of Object.entries(raw)) {
            if (!tokens.length) continue;
            if (k === '技能' || k === '默认') map.set('default', tokens);
            else if (/^\d+$/.test(k)) map.set(Number(k), tokens);
          }
          return map.size ? map : null;
        };
        monsterScripts.set(monId, {
          name: monName,
          source: 'open_source_ini',
          healProfile: 'standard_heal',
          ppPriority: false,
          maintainImmunity: false,
          entry: parseSection(secs['登场']),
          kill: parseSection(secs['击杀']),
          onFoeBoost: null,
          onNoImmunity: null,
          cycle: parseSection(secs['循环']),
        });
      }
    }
  }

  // 4. Merge Chongju-calibrated 67-pet rule library (retains per-foe .ini overrides while upgrading defaults & heal/PP/boost profiles)
  let supplementCount = 0;
  let chongjuCount = 0;
  if (comboSupplementPath && fs.existsSync(comboSupplementPath)) {
    const sup = JSON.parse(fs.readFileSync(comboSupplementPath, 'utf8'));
    if (Array.isArray(sup.defaultSwitchOrder)) {
      const total = sup.defaultSwitchOrder.length;
      sup.defaultSwitchOrder.forEach((id, idx) => {
        supplementSwitchRank.set(Number(id), (total - idx) / Math.max(1, total));
      });
    }
    for (const [idStr, rule] of Object.entries(sup.monsters || {})) {
      const monId = Number(idStr);
      if (!Number.isFinite(monId)) continue;
      const existing = monsterScripts.get(monId);
      const isEmpirical = typeof rule.source === 'string' && rule.source.startsWith('chongju_empirical');
      if (isEmpirical) chongjuCount++;
      const overrideDefault = isEmpirical || !existing;

      monsterScripts.set(monId, {
        name: rule.name || existing?.name || String(monId),
        source: isEmpirical ? rule.source : (existing ? existing.source : (rule.source || 'combo_supplement')),
        healProfile: rule.healProfile || existing?.healProfile || 'standard_heal',
        ppPriority: Boolean(rule.ppPriority ?? existing?.ppPriority ?? false),
        maintainImmunity: Boolean(rule.maintainImmunity ?? existing?.maintainImmunity ?? false),
        entry: mergeDefaultTokens(existing?.entry, rule.entry, overrideDefault),
        kill: mergeDefaultTokens(existing?.kill, rule.kill, overrideDefault),
        onFoeBoost: Array.isArray(rule.onFoeBoost) && rule.onFoeBoost.length ? rule.onFoeBoost.map(String) : null,
        onNoImmunity: Array.isArray(rule.onNoImmunity) && rule.onNoImmunity.length ? rule.onNoImmunity.map(String) : null,
        cycle: mergeDefaultTokens(existing?.cycle, rule.cycle, overrideDefault),
      });
      supplementCount++;
    }
  }

  return {
    loaded: hasOpenSource || supplementCount > 0,
    scriptDir,
    bp,
    deathSwitch,
    customSwitch,
    monsterScripts,
    supplementSwitchRank,
    coveredCount: monsterScripts.size,
    supplementCount,
    chongjuCount,
  };
}

/** Per-environment script execution cursor (tracks entry turn, cycle pointer, switches, and consecutive heals per side). */
export function createPeakScriptMemory() {
  return [
    {lastRound: -1, lastMonId: null, lastFoeId: null, entryDone: false, cycleIdx: 0, consecSwitches: 0, consecHeals: 0, turnsOnField: 0},
    {lastRound: -1, lastMonId: null, lastFoeId: null, entryDone: false, cycleIdx: 0, consecSwitches: 0, consecHeals: 0, turnsOnField: 0},
  ];
}

function posStageSum(fighter) {
  const st = fighter?.stages;
  if (!st) return 0;
  let sum = 0;
  for (const k of ['atk', 'def', 'spAtk', 'spDef', 'spd', 'acc']) {
    const v = Number(st[k] || 0);
    if (v > 0) sum += v;
  }
  return sum;
}

function getMoveSlot(self, actionIdx) {
  const regSlots = self.moves.filter(m => !m.fifth);
  const fifthSlot = self.moves.find(m => m.fifth);
  return actionIdx < 4 ? regSlots[actionIdx] : (actionIdx === 4 ? fifthSlot : null);
}

function pickScriptSwitchAction(state, side, legal, scriptCfg, data, moveById) {
  const swLegal = legal.filter(i => i >= 7);
  if (!swLegal.length) return null;
  const self = state.fighters[side];
  const foe = state.fighters[1 - side];
  const team = state.teams[side];

  // Build priority list from: custom per-monster switch -> [死亡切换][foeId] -> [死亡切换][默认] -> BP.出战
  const priorityIds = [];
  const custom = self ? scriptCfg.customSwitch.get(self.monsterId) : null;
  if (custom) {
    for (const id of custom.get(foe?.monsterId) || []) priorityIds.push(id);
    for (const id of custom.get('default') || []) priorityIds.push(id);
  }
  for (const id of scriptCfg.deathSwitch.get(foe?.monsterId) || []) priorityIds.push(id);
  for (const id of scriptCfg.deathSwitch.get('default') || []) priorityIds.push(id);
  for (const id of scriptCfg.bp.deploy || []) priorityIds.push(id);

  for (const wantedId of priorityIds) {
    for (const a of swLegal) {
      const cand = team[a - 7];
      if (cand && cand.hp > 0 && cand.monsterId === wantedId) return a;
    }
  }

  // Fallback / 67-pet switch selector: type-matchup + survival + Wild/Sports tier tie-break
  let bestAct = swLegal[0];
  let bestScore = -Infinity;
  for (const a of swLegal) {
    const cand = team[a - 7];
    if (!cand || cand.hp <= 0) continue;
    const mu = previewMatchup(cand, foe, data, moveById);
    const tierBonus = scriptCfg.supplementSwitchRank?.get(cand.monsterId) ?? 0;
    const score = (mu.bestOffFactor - 0.75 * mu.worstDefFactor)
      + 0.65 * (cand.hp / Math.max(1, cand.maxHp))
      + (mu.bestCandDmg >= foe.hp && mu.bestCandDmg > 0 ? 1.5 : 0)
      - (mu.worstFoeDmg >= cand.hp ? 1.2 : 0)
      + 0.45 * tierBonus;
    if (score > bestScore) { bestScore = score; bestAct = a; }
  }
  return bestAct;
}

function mapMoveTokenToLegalAction(token, self, foe, legal, data, moveById) {
  if (token === '5') {
    return legal.includes(4) ? 4 : null;
  }
  if (token === '1000001') {
    return legal.includes(5) ? 5 : null;
  }
  if (token === '100070') {
    if (legal.includes(6) && (self.moves || []).some(m => m.pp <= 1)) return 6;
    return legal.includes(5) ? 5 : (legal.includes(6) ? 6 : null);
  }
  if (!/^\d+$/.test(token)) return null;
  const moveId = Number(token);
  const regSlots = self.moves.filter(m => !m.fifth);
  const fifthSlot = self.moves.find(m => m.fifth);

  // 1. Exact ID match
  if (fifthSlot && fifthSlot.id === moveId && legal.includes(4)) return 4;
  for (let i = 0; i < regSlots.length && i < 4; i++) {
    if (regSlots[i]?.id === moveId && legal.includes(i)) return i;
  }

  // 2. Semantic role match if the roster carries an alternate move set for this monster
  const targetMv = moveById.get(moveId) ?? getMoveById(null, moveId);
  if (!targetMv) return null;
  const wantStatus = Number(targetMv.Category) === 4;
  const wantPrio = Number(targetMv.Priority ?? 0) > 0;

  let bestAct = null;
  let bestScore = -Infinity;
  for (const a of legal) {
    if (a >= 5) continue;
    const slot = a < 4 ? regSlots[a] : fifthSlot;
    const mv = slot ? (moveById.get(slot.id) ?? getMoveById(null, slot.id)) : null;
    if (!mv) continue;
    const isStatus = Number(mv.Category) === 4;
    const isPrio = Number(mv.Priority ?? 0) > 0;
    let sc = 0;
    if (wantStatus === isStatus) sc += 100;
    if (wantPrio && isPrio) sc += 60;
    if (!wantStatus && !isStatus) {
      sc += previewAttackDamage(self, foe, mv, data).dmg * 0.05;
    } else if (wantStatus && isStatus) {
      const tSet = new Set(targetMv.SideEffect || []);
      for (const e of mv.SideEffect || []) if (tSet.has(e)) sc += 25;
    }
    if (sc > bestScore) { bestScore = sc; bestAct = a; }
  }
  return bestAct;
}

/** Find immediate KO attack actions (split into priority KO vs any KO). */
function findKillActions(self, foe, legal, data, moveById) {
  let prioKillAct = null;
  let prioKillScore = -Infinity;
  let anyKillAct = null;
  let anyKillScore = -Infinity;
  for (const a of legal) {
    if (a >= 5) continue;
    const slot = getMoveSlot(self, a);
    const mv = slot ? (moveById.get(slot.id) ?? getMoveById(null, slot.id)) : null;
    if (!mv || Number(mv.Category) === 4) continue;
    const {dmg} = previewAttackDamage(self, foe, mv, data);
    if (dmg < foe.hp || dmg <= 0) continue;
    const prio = Number(mv.Priority ?? 0);
    const sc = prio * 1000 + dmg + (a === 4 ? 50 : 0);
    if (prio > 0 && sc > prioKillScore) {
      prioKillScore = sc;
      prioKillAct = a;
    }
    if (sc > anyKillScore) {
      anyKillScore = sc;
      anyKillAct = a;
    }
  }
  return {prioKillAct, anyKillAct};
}

/** Decide whether to use PP potion (action 6) based on Chongju script PP discipline. */
function shouldUsePpPotion(self, legal, monRule, moveById) {
  if (!legal.includes(6)) return false;
  const moves = self.moves || [];
  let totalAtkPp = 0;
  let hasZeroAtk = false;
  for (const m of moves) {
    const mv = moveById.get(m.id) ?? getMoveById(null, m.id);
    if (mv && Number(mv.Category) !== 4) {
      totalAtkPp += Math.max(0, Number(m.pp || 0));
      if (Number(m.pp || 0) <= 0) hasZeroAtk = true;
    }
  }
  // All attack moves dry -> mandatory PP refill
  if (totalAtkPp <= 0) return true;
  if (!hasZeroAtk) return false;

  // Check if primary scripted cycle moves (top 2 distinct moves) ran dry
  const seq = monRule?.cycle?.get('default') || [];
  if (seq.length) {
    const keyIds = new Set();
    for (const tok of seq) {
      if (tok === '5') {
        const fifth = moves.find(m => m.fifth);
        if (fifth) keyIds.add(fifth.id);
      } else if (/^\d+$/.test(tok)) {
        keyIds.add(Number(tok));
      }
      if (keyIds.size >= 2) break;
    }
    let dryKeyCount = 0;
    for (const m of moves) {
      if (keyIds.has(m.id) && Number(m.pp || 0) <= 0) dryKeyCount++;
    }
    if (monRule?.ppPriority && dryKeyCount >= 1) return true;
    if (dryKeyCount >= Math.min(2, keyIds.size)) return true;
  }
  return totalAtkPp <= 1;
}

/** Decide whether to use HP potion (action 5) using empirical Chongju heal profiles. */
function shouldUseHpPotion(self, foe, legal, monRule, mem, anyKillAct) {
  if (!legal.includes(5)) return false;
  const maxHp = Math.max(1, Number(self.maxHp || 1));
  const hpRatio = Number(self.hp || 0) / maxHp;
  if (hpRatio >= 0.85) return false;
  const profile = monRule?.healProfile || 'standard_heal';
  const foeHpRatio = Number(foe.hp || 0) / Math.max(1, Number(foe.maxHp || 1));

  if (profile === 'stall_heal') {
    if (mem.consecHeals >= 3) return false;
    if (hpRatio < 0.65) return true;
    if (mem.turnsOnField >= 2 && hpRatio < 0.78 && foeHpRatio > 0.25 && anyKillAct == null) return true;
    return false;
  }
  if (profile === 'no_heal') {
    if (mem.consecHeals >= 1 || anyKillAct != null) return false;
    return hpRatio < 0.16 && foeHpRatio > 0.35;
  }
  // standard_heal
  if (mem.consecHeals >= 2 || anyKillAct != null) return false;
  return hpRatio < 0.42;
}

/**
 * Pure script-style fallback for monsters outside the 67-pet library:
 *   - Turn-1 status/immunity opener if healthy
 *   - Otherwise highest-damage / fifth attack (with priority KO preference)
 */
function pickGenericScriptFallback(state, side, legal, mem, data, moveById) {
  const self = state.fighters[side];
  const foe = state.fighters[1 - side];

  if (!mem.entryDone && self.hp > self.maxHp * 0.55 && !hasStatusImmunity(self)) {
    for (const a of legal) {
      if (a >= 4) continue;
      const slot = getMoveSlot(self, a);
      const mv = slot ? (moveById.get(slot.id) ?? getMoveById(null, slot.id)) : null;
      if (mv && Number(mv.Category) === 4) {
        mem.entryDone = true;
        return a;
      }
    }
  }
  mem.entryDone = true;

  let bestAct = legal[0];
  let bestScore = -Infinity;
  for (const a of legal) {
    if (a >= 5) continue;
    const slot = getMoveSlot(self, a);
    const mv = slot ? (moveById.get(slot.id) ?? getMoveById(null, slot.id)) : null;
    if (!mv) continue;
    const {dmg} = previewAttackDamage(self, foe, mv, data);
    const prio = Number(mv.Priority ?? 0);
    let sc = dmg;
    if (dmg >= foe.hp && dmg > 0) sc += 500 + prio * 100;
    else if (a === 4) sc += 40;
    else if (prio > 0) sc += 15;
    if (sc > bestScore) { bestScore = sc; bestAct = a; }
  }
  return bestAct;
}

/**
 * Pick an action for `peak_script` bot using Chongju-calibrated condition rules + Peak script tables.
 */
export function pickPeakScriptAction(state, side, scriptCfg, memory, data, moveById) {
  const K = isTeamBattle(state) ? state.teams[side].length : 1;
  const mask = getLegalActionMask(state, side, K);
  const legal = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) legal.push(i);
  if (!legal.length) return 5;

  const mem = memory[side];
  if (state.round <= 1 && mem.lastRound > 1) {
    mem.lastMonId = null;
    mem.lastFoeId = null;
    mem.entryDone = false;
    mem.cycleIdx = 0;
    mem.consecSwitches = 0;
    mem.consecHeals = 0;
    mem.turnsOnField = 0;
  }
  mem.lastRound = state.round ?? 0;

  // Forced replacement phase -> [死亡切换]
  if (state.phase === 'switch') {
    if (!state.pendingSwitch?.[side]) return 5;
    const sw = pickScriptSwitchAction(state, side, legal, scriptCfg, data, moveById);
    mem.lastMonId = null;
    mem.entryDone = false;
    mem.cycleIdx = 0;
    mem.consecSwitches = 0;
    mem.consecHeals = 0;
    mem.turnsOnField = 0;
    return sw ?? legal[0];
  }

  const self = state.fighters[side];
  const foe = state.fighters[1 - side];
  if (mem.lastMonId !== self.monsterId) {
    mem.lastMonId = self.monsterId;
    mem.lastFoeId = foe.monsterId;
    mem.entryDone = false;
    mem.cycleIdx = 0;
    mem.consecHeals = 0;
    mem.turnsOnField = 1;
  } else {
    mem.turnsOnField = (mem.turnsOnField || 0) + 1;
    if (mem.lastFoeId !== foe.monsterId) {
      mem.lastFoeId = foe.monsterId;
      mem.cycleIdx = 0;
    }
  }

  const monRule = scriptCfg.monsterScripts.get(self.monsterId) || null;
  const finish = (action, {switched = false, healed = false} = {}) => {
    mem.consecSwitches = switched ? mem.consecSwitches + 1 : 0;
    mem.consecHeals = healed ? mem.consecHeals + 1 : 0;
    return action;
  };

  // Layer 1: PP emergency refill (empirical Chongju vitality-potion discipline)
  if (shouldUsePpPotion(self, legal, monRule, moveById)) {
    mem.entryDone = true;
    return finish(6);
  }

  // Layer 2: Priority KO execute (always take guaranteed priority KO first)
  const {prioKillAct, anyKillAct} = findKillActions(self, foe, legal, data, moveById);
  if (prioKillAct != null) {
    mem.entryDone = true;
    return finish(prioKillAct);
  }

  // Layer 3: Role-calibrated HP potion healing (stall_heal / standard_heal / no_heal)
  if (shouldUseHpPotion(self, foe, legal, monRule, mem, anyKillAct)) {
    return finish(5, {healed: true});
  }

  // Layer 4: Non-priority guaranteed KO
  if (anyKillAct != null) {
    mem.entryDone = true;
    return finish(anyKillAct);
  }

  // Layer 5: Low-frequency defensive voluntary switch when badly type-countered
  if (
    isTeamBattle(state) &&
    mem.consecSwitches < 1 &&
    legal.some(i => i >= 7) &&
    self.hp > self.maxHp * 0.42
  ) {
    const mu = previewMatchup(self, foe, data, moveById);
    if (mu.worstDefFactor >= 2 && mu.bestOffFactor <= 1 && mu.bestCandDmg < foe.hp) {
      const sw = pickScriptSwitchAction(state, side, legal, scriptCfg, data, moveById);
      if (sw != null) {
        const cand = state.teams[side][sw - 7];
        if (cand && previewMatchup(cand, foe, data, moveById).worstDefFactor <= 1) {
          return finish(sw, {switched: true});
        }
      }
    }
  }

  const resolveList = (tokens) => {
    for (const tok of tokens) {
      if (tok === '切走') {
        if (isTeamBattle(state) && mem.consecSwitches < 1) {
          const sw = pickScriptSwitchAction(state, side, legal, scriptCfg, data, moveById);
          if (sw != null) return {action: sw, switched: true, healed: false};
        }
        continue;
      }
      const act = mapMoveTokenToLegalAction(tok, self, foe, legal, data, moveById);
      if (act != null) return {action: act, switched: false, healed: act === 5};
    }
    return null;
  };

  if (!monRule) {
    return finish(pickGenericScriptFallback(state, side, legal, mem, data, moveById));
  }

  // Layer 6: Opponent stat-boost response (dispel/steal priority move when foe is boosted >= +2)
  if (monRule.onFoeBoost && posStageSum(foe) >= 2) {
    const res = resolveList(monRule.onFoeBoost);
    if (res) {
      mem.entryDone = true;
      return finish(res.action, res);
    }
  }

  // Layer 7a: [登场] empirical Turn-1 opener
  if (!mem.entryDone && monRule.entry) {
    mem.entryDone = true;
    const entryTokens = monRule.entry.get(foe.monsterId) || monRule.entry.get('default');
    if (entryTokens) {
      const res = resolveList(entryTokens);
      if (res) return finish(res.action, res);
    }
  }
  mem.entryDone = true;

  // Layer 7b: Immunity maintenance for monsters that rely on active immunity buffs
  if (
    monRule.maintainImmunity &&
    monRule.onNoImmunity &&
    !hasStatusImmunity(self) &&
    self.hp > self.maxHp * 0.55 &&
    foe.hp > foe.maxHp * 0.35
  ) {
    const res = resolveList(monRule.onNoImmunity);
    if (res) return finish(res.action, res);
  }

  // Layer 7c: [击杀] execute when foe is low HP
  if (monRule.kill && foe.hp <= foe.maxHp * 0.38) {
    const killTokens = monRule.kill.get(foe.monsterId) || monRule.kill.get('default');
    if (killTokens) {
      const res = resolveList(killTokens);
      if (res) return finish(res.action, res);
    }
  }

  // Layer 7d: [循环] Chongju high-frequency core loop
  if (monRule.cycle) {
    const seq = monRule.cycle.get(foe.monsterId) || monRule.cycle.get('default');
    if (seq && seq.length) {
      for (let attempt = 0; attempt < seq.length; attempt++) {
        const tok = seq[(mem.cycleIdx + attempt) % seq.length];
        const res = resolveList([tok]);
        if (res) {
          mem.cycleIdx = (mem.cycleIdx + attempt + 1) % seq.length;
          return finish(res.action, res);
        }
      }
    }
  }

  return finish(pickGenericScriptFallback(state, side, legal, mem, data, moveById));
}
