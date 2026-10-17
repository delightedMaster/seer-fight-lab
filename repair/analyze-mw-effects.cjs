const fs=require('fs');
const methods=JSON.parse(fs.readFileSync('Seer/MW/app-methods.json','utf8'));
const wanted=['31','41','42','21','174','0'];
for(const id of wanted) {
  console.log('\nEFFECT',id);
  for(const m of methods) {
    const idx=m.instructions.findIndex(i=>i.op==='const-string'&&i.text.endsWith(', "'+id+'"'));
    if(idx>=0){console.log(m.class,m.method);console.log(m.instructions.slice(Math.max(0,idx-2),idx+12).map(i=>i.offset+' '+i.op+' '+i.text).join('\n'));}
  }
}
for(const m of methods.filter(m=>m.instructions.some(i=>i.text.includes('insertMoveSideEffect')))) {
  console.log('\nSIDE EFFECT INITIALIZER',m.class,m.method,m.instructions.length);
  fs.writeFileSync('Seer/MW/effect-initializer.disassembly.txt',m.descriptor+'\n'+m.instructions.map(i=>i.offset+' '+i.op+' '+i.text).join('\n'));
  console.log(m.instructions.slice(0,70).map(i=>i.offset+' '+i.op+' '+i.text).join('\n'));
}
