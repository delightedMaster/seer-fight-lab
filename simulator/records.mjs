import {RULE_VERSION, createBattle, stepBattle, challengerOf} from './engine.mjs';

export function makeBattleRecord(initial, actions, battle, data) {
  const selected=new Set(battle.fighters.map(f=>f.soul?.id).filter(Boolean));
  const soulCatalog=data.soulCatalog ? {...data.soulCatalog,
    definitions:data.soulCatalog.definitions.filter(d=>selected.has(d.id) && battle.fighters.some(f=>f.monsterId===d.monsterId))} : null;
  const challenger=challengerOf(battle);
  const source=initial?.challenger===0||initial?.challenger===1?'fixed':'seed';
  const identity={
    challenger,
    challengerSide:challenger===0?'A':'B',
    challengedSide:challenger===0?'B':'A',
    source,
    label:`A 方为${challenger===0?'挑战方':'被挑战方'}，B 方为${challenger===1?'挑战方':'被挑战方'}（${source==='fixed'?'手动指定':'未知身份，本局按种子确定'}）`,
  };
  return structuredClone({rules:RULE_VERSION,mode:battle.mode,challenger,identity,
    notice:'本记录按所选魂印版本与当前实验规则结算；关闭、未支持或未校准的机制见 limitations。',
    limitations:battle.limitations,initial,actions,battle,soulCatalog});
}

export function replayBattleRecord(record, data) {
  if(record.rules!==RULE_VERSION) throw Error('记录规则版本与当前引擎不一致');
  const source=record.soulCatalog ? {...data,soulCatalog:record.soulCatalog} : data;
  return record.actions.reduce((s,actions)=>stepBattle(s,actions,source),createBattle(record.initial,source));
}
