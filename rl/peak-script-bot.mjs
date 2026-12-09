/**
 * Open-Source Seer Peak Script Bot (`开源狂野出招——rfioly&Randy`).
 *
 * Parses the plaintext GBK Peak script directory:
 *   - `BP.ini`        : [BP] 禁用 / 首发 / 出战 priority lists
 *   - `切换.ini`       : [死亡切换] 默认 & per-foeId switch-in priority lists
 *   - `精灵出招/*.ini` : [登场] / [击杀] / [循环] per-foeId & default skill sequences
 *
 * Special tokens supported:
 *   - `5`        : Fifth skill (action index 4)
 *   - `切走`     : Voluntary switch out via `切换.ini`
 *   - `1000001`  : HP potion (action index 5, often used as stall/heal in Peak scripts)
 *   - `100070`   : PP potion (action index 6)
 *   - `<moveId>` : Exact move ID match on active fighter, or semantic role match when
 *                  the roster carries an alternate move set.
 *
 * For monsters outside the open-source wild script's 88-pet library, falls back to a
 * zero-lookahead Peak-style generic script cycle (entry buff/immunity -> attack/fifth cycle,
 * switch when badly type-countered), keeping the bot purely script-driven.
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
export const DEFAULT_COMBO_SUPPLEMENT_PATH =
  fileURLToPath(new URL('./peak-combos-30p.json', import.meta.url));

const gbkDecoder = new TextDecoder('gbk');

function readIniText(filePath) {
  const buf = fs.readFileSync(filePath);
  // UTF-8 BOM check; otherwise decode GBK (standard for Chinese Peak scripts)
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

/**
 * Load open-source Peak script rules into fast lookup maps keyed by monsterId.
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
  const monsterScripts = new Map(); // monsterId -> {entry, kill, cycle, source}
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
          entry: parseSection(secs['登场']),
          kill: parseSection(secs['击杀']),
          cycle: parseSection(secs['循环']),
        });
      }
    }
  }

  // 4. Supplement with researched 24-pet Peak combo loops for uncovered newer monsters
  let supplementCount = 0;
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
      if (!Number.isFinite(monId) || monsterScripts.has(monId)) continue;
      const toMap = (arr) => (Array.isArray(arr) && arr.length ? new Map([['default', arr.map(String)]]) : null);
      monsterScripts.set(monId, {
        name: rule.name || String(monId),
        source: 'combo_supplement',
        entry: toMap(rule.entry),
        kill: toMap(rule.kill),
        cycle: toMap(rule.cycle),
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
  };
}

/** Per-environment script execution cursor (tracks entry turn & cycle pointer per side). */
export function createPeakScriptMemory() {
  return [
    {lastRound: -1, lastMonId: null, lastFoeId: null, entryDone: false, cycleIdx: 0, consecSwitches: 0},
    {lastRound: -1, lastMonId: null, lastFoeId: null, entryDone: false, cycleIdx: 0, consecSwitches: 0},
  ];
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

  // Fallback for uncovered bench monsters: type-matchup switch + competitive tier tie-break
  let bestAct = swLegal[0];
  let bestScore = -Infinity;
  for (const a of swLegal) {
    const cand = team[a - 7];
    if (!cand || cand.hp <= 0) continue;
    const mu = previewMatchup(cand, foe, data, moveById);
    const tierBonus = scriptCfg.supplementSwitchRank?.get(cand.monsterId) ?? 0;
    const score = (mu.bestOffFactor - 0.7 * mu.worstDefFactor)
      + 0.6 * (cand.hp / Math.max(1, cand.maxHp))
      + (mu.bestCandDmg >= foe.hp && mu.bestCandDmg > 0 ? 1.4 : 0)
      - (mu.worstFoeDmg >= cand.hp ? 1.1 : 0)
      + 0.35 * tierBonus;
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
      // Overlap of SideEffect IDs
      const tSet = new Set(targetMv.SideEffect || []);
      for (const e of mv.SideEffect || []) if (tSet.has(e)) sc += 25;
    }
    if (sc > bestScore) { bestScore = sc; bestAct = a; }
  }
  return bestAct;
}

/**
 * Pure script-style fallback for monsters not present in the open-source wild script:
 *   - Turn 1 on field: open status/buff/immunity move if healthy and not already immune
 *   - Badly type-countered + healthy bench: voluntary switch
 *   - Otherwise: cycle priority KO / fifth / highest-damage skill (no simulation lookahead)
 */
function pickGenericScriptFallback(state, side, legal, mem, scriptCfg, data, moveById) {
  const self = state.fighters[side];
  const foe = state.fighters[1 - side];
  const regSlots = self.moves.filter(m => !m.fifth);
  const fifthSlot = self.moves.find(m => m.fifth);

  // Voluntary switch if badly type-countered
  if (isTeamBattle(state) && mem.consecSwitches < 1 && legal.some(i => i >= 7) && self.hp > self.maxHp * 0.4) {
    const mu = previewMatchup(self, foe, data, moveById);
    if (mu.worstDefFactor >= 2 && mu.bestOffFactor <= 1 && mu.bestCandDmg < foe.hp) {
      const sw = pickScriptSwitchAction(state, side, legal, scriptCfg, data, moveById);
      if (sw != null) return {action: sw, switched: true};
    }
  }

  // Turn-1 entry utility move (mimics Peak script [登场] opening buff/immunity)
  if (!mem.entryDone && self.hp > self.maxHp * 0.55 && !hasStatusImmunity(self)) {
    for (const a of legal) {
      if (a >= 4) continue;
      const mv = regSlots[a] ? (moveById.get(regSlots[a].id) ?? getMoveById(null, regSlots[a].id)) : null;
      if (mv && Number(mv.Category) === 4) {
        mem.entryDone = true;
        return {action: a, switched: false};
      }
    }
  }
  mem.entryDone = true;

  // Check if any attack KOs (preferring priority KO)
  let bestAct = legal[0];
  let bestScore = -Infinity;
  for (const a of legal) {
    if (a >= 5) continue;
    const slot = a < 4 ? regSlots[a] : fifthSlot;
    const mv = slot ? (moveById.get(slot.id) ?? getMoveById(null, slot.id)) : null;
    if (!mv) continue;
    const {dmg} = previewAttackDamage(self, foe, mv, data);
    const prio = Number(mv.Priority ?? 0);
    let sc = dmg;
    if (dmg >= foe.hp && dmg > 0) sc += 500 + prio * 100;
    else if (a === 4) sc += 40;
    if (sc > bestScore) { bestScore = sc; bestAct = a; }
  }
  return {action: bestAct, switched: false};
}

/**
 * Pick an action for `peak_script` bot using parsed open-source Peak rules.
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
    return sw ?? legal[0];
  }

  const self = state.fighters[side];
  const foe = state.fighters[1 - side];
  if (mem.lastMonId !== self.monsterId) {
    mem.lastMonId = self.monsterId;
    mem.lastFoeId = foe.monsterId;
    mem.entryDone = false;
    mem.cycleIdx = 0;
  } else if (mem.lastFoeId !== foe.monsterId) {
    mem.lastFoeId = foe.monsterId;
    mem.cycleIdx = 0;
  }

  const monRule = scriptCfg.monsterScripts.get(self.monsterId);
  if (!monRule) {
    const res = pickGenericScriptFallback(state, side, legal, mem, scriptCfg, data, moveById);
    mem.consecSwitches = res.switched ? mem.consecSwitches + 1 : 0;
    return res.action;
  }

  // For supplemented monsters (without explicit per-foe `切走` tables), allow voluntary switch if badly countered
  if (
    monRule.source === 'combo_supplement' &&
    isTeamBattle(state) &&
    mem.consecSwitches < 1 &&
    legal.some(i => i >= 7) &&
    self.hp > self.maxHp * 0.40
  ) {
    const mu = previewMatchup(self, foe, data, moveById);
    if (mu.worstDefFactor >= 2 && mu.bestOffFactor <= 1 && mu.bestCandDmg < foe.hp) {
      const sw = pickScriptSwitchAction(state, side, legal, scriptCfg, data, moveById);
      if (sw != null) {
        const cand = state.teams[side][sw - 7];
        if (cand && previewMatchup(cand, foe, data, moveById).worstDefFactor <= 1) {
          mem.consecSwitches += 1;
          return sw;
        }
      }
    }
  }

  const resolveList = (tokens) => {
    for (const tok of tokens) {
      if (tok === '切走') {
        if (isTeamBattle(state) && mem.consecSwitches < 1) {
          const sw = pickScriptSwitchAction(state, side, legal, scriptCfg, data, moveById);
          if (sw != null) return {action: sw, switched: true};
        }
        continue;
      }
      const act = mapMoveTokenToLegalAction(tok, self, foe, legal, data, moveById);
      if (act != null) return {action: act, switched: false};
    }
    return null;
  };

  // 1. [登场] first turn after entering
  if (!mem.entryDone && monRule.entry) {
    mem.entryDone = true;
    const entryTokens = monRule.entry.get(foe.monsterId) || monRule.entry.get('default');
    if (entryTokens) {
      const res = resolveList(entryTokens);
      if (res) {
        mem.consecSwitches = res.switched ? mem.consecSwitches + 1 : 0;
        return res.action;
      }
    }
  }
  mem.entryDone = true;

  // 2. [击杀] execute when foe is in kill range
  if (monRule.kill && foe.hp <= foe.maxHp * 0.40) {
    const killTokens = monRule.kill.get(foe.monsterId) || monRule.kill.get('default');
    if (killTokens) {
      const res = resolveList(killTokens);
      if (res) {
        mem.consecSwitches = res.switched ? mem.consecSwitches + 1 : 0;
        return res.action;
      }
    }
  }

  // 3. [循环] opponent-specific or default skill loop
  if (monRule.cycle) {
    const seq = monRule.cycle.get(foe.monsterId) || monRule.cycle.get('default');
    if (seq && seq.length) {
      for (let attempt = 0; attempt < seq.length; attempt++) {
        const tok = seq[(mem.cycleIdx + attempt) % seq.length];
        const res = resolveList([tok]);
        if (res) {
          mem.cycleIdx = (mem.cycleIdx + attempt + 1) % seq.length;
          mem.consecSwitches = res.switched ? mem.consecSwitches + 1 : 0;
          return res.action;
        }
      }
    }
  }

  // Final safety fallback if all scripted moves are out of PP
  const fallback = pickGenericScriptFallback(state, side, legal, mem, scriptCfg, data, moveById);
  mem.consecSwitches = fallback.switched ? mem.consecSwitches + 1 : 0;
  return fallback.action;
}
