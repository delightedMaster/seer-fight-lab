import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {loadSoulData, defaultDataRoot} from './data.mjs';
import {isPlayableMonsterId} from './engine.mjs';

export function soulCoverage(catalog) {
  const inRange=catalog.definitions.filter(d=>isPlayableMonsterId(d.monsterId));
  const supported=inRange.filter(d=>d.support==='complete'),model=inRange.filter(d=>d.support==='model');
  const families={},reasons={};
  for(const d of supported)for(const family of d.families)families[family]=(families[family]??0)+1;
  for(const d of inRange.filter(d=>d.support==='unsupported')){
    const reason=d.reason.split('：')[0];reasons[reason]=(reasons[reason]??0)+1;
  }
  return {schema:'soul-coverage-2',rulesVersion:catalog.version,reviewedAgainst:catalog.reviewedAgainst,
    sourcePairs:catalog.definitions.length,simulatorRange:[1,5000],inRange:inRange.length,
    supportedVariants:supported.length,supportedPets:new Set(supported.map(d=>d.monsterId)).size,
    modelVariants:model.length,modelPets:new Set(model.map(d=>d.monsterId)).size,
    unsupportedVariants:inRange.length-supported.length-model.length,calibratedVariants:supported.filter(d=>d.calibrated).length,
    families,reasons,
    model:model.map(d=>({monsterId:d.monsterId,id:d.id,description:d.description,families:d.families,requirements:d.requirements,sources:d.sources,assumptions:d.assumptions})),
    supported:supported.map(d=>({monsterId:d.monsterId,id:d.id,description:d.description,families:d.families,requirements:d.requirements,sources:d.sources}))};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const root=defaultDataRoot(),catalog=loadSoulData(root);
  if(!catalog.available)throw Error(catalog.reason);
  const report=soulCoverage(catalog);
  report.sourceHashes=Object.fromEntries(['effectIcon','petEffectIcon'].map(name=>{
    const file=path.join(root,'client-decoded',name+'.json');
    return [name,createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
  }));
  const output=process.argv[2]??fileURLToPath(new URL('../docs/soul-coverage.json',import.meta.url));
  fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify({supportedPets:report.supportedPets,supportedVariants:report.supportedVariants,modelPets:report.modelPets,modelVariants:report.modelVariants,inRange:report.inRange,output}));
}
