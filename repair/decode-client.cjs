/** Decode configurations using field types and read order recovered from Parse IL.
 * Does not load or execute any game assembly. Rejects unknown layouts and trailing bytes.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'data/client-extracted');
const output = path.join(root, 'data/client-decoded');
const types = JSON.parse(fs.readFileSync(path.join(root,'data/client-code/config-il.json'),'utf8'));
const byName = new Map(types.map(t=>[t.name,t]));
const byToken = new Map(types.map(t=>[t.token,t]));
const schemas = {};
const fieldName = s => s.startsWith('<') ? s.slice(1,s.indexOf('>')) : s;
function signature(hex) {
  const b=Buffer.from(hex,'hex');let p=1;
  function compressed() {
    const x=b[p++];if(!(x&128))return x;
    if((x&192)===128)return ((x&63)<<8)|b[p++];
    return (((x&31)*16777216)+(b[p++]<<16)+(b[p++]<<8)+b[p++]);
  }
  function read() {
    const x=b[p++],primitive={2:'bool',4:'i8',5:'u8',6:'i16',7:'u16',8:'i32',9:'u32',10:'i64',11:'u64',12:'f32',13:'f64',14:'string'};
    if(primitive[x])return {kind:primitive[x]};
    if(x===29)return {kind:'array',element:read()};
    if(x===18){const v=compressed(),token=0x02000000+(v>>>2);if((v&3)!==0||!byToken.has(token))throw Error('Unsupported type token '+v);return {kind:'object',type:byToken.get(token).name};}
    throw Error('Unsupported field signature '+hex);
  }
  const result=read();if(p!==b.length)throw Error('Trailing field signature '+hex);return result;
}
function schema(name) {
  if(schemas[name])return schemas[name];
  const t=byName.get(name);if(!t)throw Error('Missing type '+name);
  const parse=t.methods.find(m=>m.name==='Parse'&&m.signature==='2002011D051008');
  if(!parse)throw Error('No supported Parse method in '+name);
  const fields=[],seen=new Set();
  for(let i=0;i<parse.il.length;i++) {
    const ins=parse.il[i],target=ins.arg?.name;
    if(!target)continue;
    let field;
    if((ins.op==='call'||ins.op==='callvirt')&&target.startsWith(name+'::set_'))field=target.slice((name+'::set_').length);
    else if(ins.op==='stfld')field=target.split('::').at(-1);
    if(!field||seen.has(field))continue;
    const def=t.fields.find(f=>fieldName(f.name)===field);
    let format;
    if(def)format=signature(def.signature);
    else if(field==='data') {
      const arr=parse.il.slice(0,i).findLast(x=>x.op==='newarr');
      if(!arr||!byName.has(arr.arg.name))throw Error('Unknown inherited data layout '+name);
      format={kind:'array',element:{kind:'object',type:arr.arg.name}};
    } else throw Error('Unknown assigned field '+field+' in '+name);
    seen.add(field);fields.push({name:field,...format,ilOffset:ins.offset});
  }
  if(!fields.length)throw Error('No readable fields in '+name);
  schemas[name]={typeToken:t.token,parseMethodToken:parse.token,fields};
  for(const f of fields) {
    const leaf=f.kind==='array'?f.element:f;
    if(leaf.kind==='object')schema(leaf.type);
  }
  return schemas[name];
}
class Reader {
  constructor(b){this.b=b;this.p=0;}
  take(n){if(!Number.isInteger(n)||n<0||this.p+n>this.b.length)throw Error('Truncated data at '+this.p+' requesting '+n);const s=this.b.subarray(this.p,this.p+n);this.p+=n;return s;}
  flag(){const v=this.take(1)[0];if(v>1)throw Error('Invalid presence flag '+v+' at '+(this.p-1));return v===1;}
  value(f,optional=true){
    if(f.kind==='object'){if(optional&&!this.flag())return null;const obj={};for(const field of schema(f.type).fields)obj[field.name]=this.value(field);return obj;}
    if(f.kind==='array'){if(!this.flag())return null;const n=this.take(4).readInt32LE();if(n<0||n>1000000)throw Error('Invalid array length '+n);return Array.from({length:n},()=>this.value(f.element,false));}
    if(f.kind==='string'){const n=this.take(2).readUInt16LE();const bytes=this.take(n);return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
    const specs={bool:[1,'readUInt8'],i8:[1,'readInt8'],u8:[1,'readUInt8'],i16:[2,'readInt16LE'],u16:[2,'readUInt16LE'],i32:[4,'readInt32LE'],u32:[4,'readUInt32LE'],i64:[8,'readBigInt64LE'],u64:[8,'readBigUInt64LE'],f32:[4,'readFloatLE'],f64:[8,'readDoubleLE']};
    const [n,method]=specs[f.kind]||[];if(!n)throw Error('Unsupported '+f.kind);const v=this.take(n)[method]();return typeof v==='bigint'?v.toString():f.kind==='bool'?!!v:v;
  }
}
function encode(f,value,optional=true) {
  if(f.kind==='object'){if(optional&&value===null)return Buffer.from([0]);return Buffer.concat([...(optional?[Buffer.from([1])]:[]),...schema(f.type).fields.map(x=>encode(x,value[x.name]))]);}
  if(f.kind==='array'){if(value===null)return Buffer.from([0]);const n=Buffer.alloc(4);n.writeInt32LE(value.length);return Buffer.concat([Buffer.from([1]),n,...value.map(x=>encode(f.element,x,false))]);}
  if(f.kind==='string'){const b=Buffer.from(value,'utf8'),n=Buffer.alloc(2);n.writeUInt16LE(b.length);return Buffer.concat([n,b]);}
  const specs={bool:[1,'writeUInt8'],i8:[1,'writeInt8'],u8:[1,'writeUInt8'],i16:[2,'writeInt16LE'],u16:[2,'writeUInt16LE'],i32:[4,'writeInt32LE'],u32:[4,'writeUInt32LE'],i64:[8,'writeBigInt64LE'],u64:[8,'writeBigUInt64LE'],f32:[4,'writeFloatLE'],f64:[8,'writeDoubleLE']};
  const [n,method]=specs[f.kind],b=Buffer.alloc(n);b[method](f.kind==='bool'?Number(value):['i64','u64'].includes(f.kind)?BigInt(value):value);return b;
}
const roots=new Map();
for(const t of types){const getter=t.methods.find(m=>m.name==='get_fileName');const name=getter?.il.find(i=>i.op==='ldstr')?.arg.name;if(name)roots.set(name,t.name);}
fs.mkdirSync(output,{recursive:true});
const wanted=process.argv.slice(2);
const names=wanted.includes('--all')?JSON.parse(fs.readFileSync(path.join(source,'inventory.json'),'utf8')).map(x=>x.name):wanted.length?wanted:['monsters','moves','skill_effect','effectInfo','effectDes','petEffectIcon','effectIcon','battle_effects','typesRelation','skillTypes','nature','mintmark','resistance','effectbuff','effectag','petbook','hide_moves','sp_hide_moves','addmoves','new_monster_level','suit','btl_condition','PetFightSkinSkillReplace','pet_advance','move_change','move_stones'];
const results=[];
for(const name of names) {
  try {
    const type=roots.get(name);if(!type)throw Error('No root type mapped from get_fileName');
    schema(type);const b=fs.readFileSync(path.join(source,name+'.bytes')),r=new Reader(b);
    // The Parse root itself is instantiated by the client, not presence-prefixed.
    const f={kind:'object',type},data=r.value(f,false);
    if(r.p!==b.length)throw Error('Trailing bytes: consumed '+r.p+' / '+b.length);
    const roundtrip=encode(f,data,false);if(!roundtrip.equals(b))throw Error('Byte-for-byte roundtrip failed');
    const rows=findRecords(data);
    const result={name,status:'decoded',rootType:type,sourceBytes:b.length,bytesConsumed:r.p,sha256:crypto.createHash('sha256').update(b).digest('hex'),roundtripExact:true,records:rows?.length??null};
    fs.writeFileSync(path.join(output,name+'.json'),JSON.stringify({source:result,data},null,2)+'\n');
    results.push(result);console.log(name,rows?.length??'nested','records',b.length,'bytes OK');
  } catch(e){results.push({name,status:'failed',error:e.message});console.log(name,'FAILED',e.message);}
}
fs.writeFileSync(path.join(output,'summary.json'),JSON.stringify(results,null,2)+'\n');
fs.writeFileSync(path.join(output,'schema.json'),JSON.stringify({source:'GameLogic.dll Parse methods and field signatures',assemblySha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'data/client-code/gamelogic.dll'))).digest('hex'),types:schemas},null,2)+'\n');
function findRecords(data){if(Array.isArray(data))return data;if(data&&typeof data==='object'){for(const v of Object.values(data))if(Array.isArray(v))return v;for(const v of Object.values(data)){const found=findRecords(v);if(found)return found;}}return null;}
