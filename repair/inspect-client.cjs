const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '../Seer/Seer/SeerLauncher/Games/NewSeer');
function strings(b, min=4) { return (b.toString('latin1').match(/[\x20-\x7e]{4,}/g)||[]).filter(s=>s.length>=min); }
const data = path.join(root,'Seer_Data');
for (const file of ['StreamingAssets/build_info','ScriptingAssemblies.json','yoo/ConfigPackage/ManifestFiles/PackageManifest_ConfigPackage_20260930183512.bytes','yoo/ConfigPackage/CacheBundleFiles/80/808b915e773503fada2c1840033834d8/__data']) {
 const b = fs.readFileSync(path.join(data,file));
 console.log('\nFILE',file,'size',b.length,'header',b.subarray(0,40).toString('hex'));
 console.log(strings(b).filter(s=>s.length<200).slice(0,file.includes('Manifest')?500:40).join('\n'));
}
const meta = fs.readFileSync(path.join(data,'il2cpp_data/Metadata/global-metadata.dat'));
console.log('\nMETADATA header',meta.subarray(0,16).toString('hex'));
console.log(strings(meta).filter(s=>s.length<200 && /fight|battle|skill|effect|petxml|skillxml|soul|damage|resist/i.test(s)).slice(0,450).join('\n'));
