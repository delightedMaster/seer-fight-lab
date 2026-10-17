/** Keep MW/H5 supplemental evidence separate from original Unity definitions. */
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert/strict');
const root=path.resolve(__dirname,'..'),mw=path.join(root,'Seer/MW');
const output=path.join(root,'data/mw-effects');fs.mkdirSync(output,{recursive:true});
const json=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const original=json(path.join(root,'data/client-decoded/unresolved-references.json')).skillEffects;
const official=json(path.join(mw,'h5-data/moves.json'));
const legacy=official.MovesTbl.SideEffects.SideEffect;
assert.equal(new Set(legacy.map(e=>e.ID)).size,legacy.length);
const methods=json(path.join(mw,'app-methods.json'));
const getDes=methods.find(m=>m.class.endsWith('/MoveDataBase;')&&m.method==='getDes');
const packed=getDes.instructions.find(i=>i.op==='packed-switch-payload');
const dispatch=getDes.instructions.find(i=>i.offset===6124&&i.op==='packed-switch');
assert.ok(dispatch&&packed);
assert.equal(getDes.instructions.find(i=>i.offset===5950).text,'v10, "174"');
assert.equal(getDes.instructions.find(i=>i.offset===5968).text,'v12, 7');
const case7=dispatch.offset+packed.targets[packed.keys.indexOf(7)]*2;
const special174=getDes.instructions.find(i=>i.offset===case7);
assert.equal(special174.op,'const-string');
const template174=special174.text.match(/^[^,]+, "(.*)"$/)[1];
assert.ok(template174.includes('b占位'));
const source=json(path.join(mw,'h5-data/moves.json.source.json'));
const apk=json(path.join(mw,'download-provenance.json'));
const packageInfo=json(path.join(mw,'package-info.json'));
const supplement=[21,31,41,42,174].map(effectId=>{
 const record=legacy.find(e=>Number(e.ID)===1000000+effectId);assert.ok(record);
 return {effectId,status:'description_recovered_not_gameplay_validated',sourceRecord:record,
   description:record.des,help:record.help??null,
   referenceCount:original.filter(r=>r.effectId===effectId).length,
   source:{...source,jsonPath:'MovesTbl.SideEffects.SideEffect',recordId:record.ID},
   ...(effectId===174?{mwFallbackTemplate:template174,mwEvidence:{dex:'classes.dex',class:getDes.class,method:getDes.method,templateByteOffset:case7},note:'MW adds a dummy b placeholder. Parameter order and actual battle timing must be checked before execution.'}:{})};
});
const zeroRefs=original.filter(e=>e.effectId===0);
assert.equal(zeroRefs.length,1);
const skill=official.MovesTbl.Moves.Move.find(m=>m.ID===zeroRefs[0].skillId);
assert.equal(skill.SideEffect,'48 47  427');
const evidence={effectId:0,status:'unresolved_nonzero_template_not_present',references:zeroRefs,officialSkill:skill,
 explanation:'Official SideEffect string has two consecutive spaces. Unity array contains an extra zero at that token position. This suggests an empty-token conversion artifact; it does not establish runtime handling.',
 normalizedNonemptyTokens:skill.SideEffect.trim().split(/\s+/).map(Number),
 preserveOriginalUnityArray:true,source};
const missing=original.filter(r=>!supplement.some(s=>s.effectId===r.effectId));
assert.equal(missing.length,1);assert.equal(missing[0].effectId,0);
const report={date:'2026-10-09',apk:{...packageInfo,...apk},legacyDescriptionRecords:legacy.length,
 mapping:'MW getDes pads decimal effect IDs with prefix 100...; for the observed IDs this maps to 1000000 + effectId.',
 previousMissingReferences:original.length,recoveredEffectIds:supplement.map(s=>s.effectId),recoveredReferences:original.length-missing.length,
 unresolvedReferences:missing,descriptionsOnly:true,supplementalEffects:supplement,zeroEvidence:evidence};
fs.writeFileSync(path.join(output,'supplemental-effects.json'),JSON.stringify(report,null,2)+'\n');
fs.writeFileSync(path.join(output,'legacy-side-effects.json'),JSON.stringify({source,records:legacy},null,2)+'\n');
fs.writeFileSync(path.join(output,'zero-token-evidence.json'),JSON.stringify(evidence,null,2)+'\n');
console.log(JSON.stringify({legacyRecords:legacy.length,ids:supplement.map(s=>s.effectId),recoveredReferences:original.length-missing.length,unresolvedReferences:missing},null,2));
