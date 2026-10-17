// Interpret the extracted IL directly as an independent oracle. Never execute the DLL.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {loadData} from '../simulator/data.mjs';
import {effectiveness} from '../simulator/engine.mjs';
const type=JSON.parse(fs.readFileSync(new URL('../data/client-code/config-il.json',import.meta.url))).find(t=>t.name==='core.config.TypeXMLInfo');
const data=loadData();
const relation=(x,y)=>data.relations.find(r=>r.type===x).Opponent.find(o=>o.type===y).multiple;
function run(name,args){
  const il=type.methods.find(m=>m.name===name).il,indices=new Map(il.map((i,p)=>[i.offset,p])),stack=[],locals=[];
  for(let p=0,steps=0;p<il.length;p++){
    if(++steps>1000) throw Error('IL loop limit');
    const {op,arg}=il[p];
    if(/^ldarg\.[0-3]$/.test(op)) stack.push(args[Number(op.at(-1))]);
    else if(/^ldloc\.[0-3]$/.test(op)) stack.push(locals[Number(op.at(-1))]);
    else if(/^stloc\.[0-3]$/.test(op)) locals[Number(op.at(-1))]=stack.pop();
    else if(op==='ldloc.s') stack.push(locals[arg]);
    else if(op==='stloc.s') locals[arg]=stack.pop();
    else if(/^ldc.i4\.[0-8]$/.test(op)) stack.push(Number(op.at(-1)));
    else if(op==='ldc.r4') stack.push(arg);
    else if(op==='ldlen') stack.push(stack.pop().length);
    else if(op==='conv.i4'||op==='conv.r4') { /* these inputs are exact integers/eighths */ }
    else if(op==='ldelem.ref'){const index=stack.pop(),arr=stack.pop();stack.push(arr[index]);}
    else if(op==='add'||op==='div'){const y=stack.pop(),x=stack.pop();stack.push(op==='add'?x+y:x/y);}
    else if(op==='bne.un'||op==='bne.un.s'||op==='beq.s'){const y=stack.pop(),x=stack.pop();if(op==='beq.s'?x===y:x!==y)p=indices.get(arg)-1;}
    else if(op==='call'){const y=stack.pop(),x=stack.pop();stack.pop();
      if(arg.name.endsWith('::getRelation')) stack.push(relation(x,y));
      else if(arg.name.endsWith('::getDivisor')) stack.push(run('getDivisor',[null,x,y]));
      else throw Error('Unexpected IL call '+arg.name);
    }
    else if(op==='ret') return stack.pop();
    else throw Error('Unsupported IL opcode '+op);
  }
  throw Error('IL did not return');
}
let pairs=0;
for(const a of data.types)for(const b of data.types){
  assert.equal(effectiveness(a.id,b.id,data),run('getRelationsPow',[null,a.en,b.en]),`${a.cn??a.id} -> ${b.cn??b.id}`);pairs++;
}
const report={types:data.types.length,pairs,mismatches:0,oracle:'Interpreted extracted TypeXMLInfo.getRelationsPow and getDivisor IL',scope:'Type effectiveness only; damage formula and STAB are not validated by this check'};
fs.writeFileSync(new URL('../docs/type-mechanics-validation.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
console.log(report);
