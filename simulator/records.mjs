import {RULE_VERSION, createBattle, stepBattle} from './engine.mjs';

export function makeBattleRecord(initial, actions, battle, data) {
  const selected=new Set(battle.fighters.map(f=>f.soul?.id).filter(Boolean));
  const soulCatalog=data.soulCatalog ? {...data.soulCatalog,
    definitions:data.soulCatalog.definitions.filter(d=>selected.has(d.id) && battle.fighters.some(f=>f.monsterId===d.monsterId))} : null;
  return structuredClone({rules:RULE_VERSION,mode:battle.mode,
    notice:'本记录按所选魂印版本与当前实验规则结算；关闭、未支持或未校准的机制见 limitations。',
    limitations:battle.limitations,initial,actions,battle,soulCatalog});
}

export function replayBattleRecord(record, data) {
  if(record.rules!==RULE_VERSION) throw Error('记录规则版本与当前引擎不一致');
  const source=record.soulCatalog ? {...data,soulCatalog:record.soulCatalog} : data;
  return record.actions.reduce((s,actions)=>stepBattle(s,actions,source),createBattle(record.initial,source));
}
