import http from 'node:http';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {loadData} from './data.mjs';
import {support,learnedIds,skillPools,defaultStats} from './engine.mjs';
const data=loadData();
const catalog={...data,moves:data.moves.map(m=>({...m,support:support(m,data)})),
  monsters:data.monsters.map(m=>({ID:m.ID,DefName:m.DefName,Type:m.Type,stats:defaultStats(m),moveIds:learnedIds(m),regularMoveIds:skillPools(m).regular,fifthMoveIds:skillPools(m).fifth}))};
const payload=JSON.stringify(catalog);
const files=new Map([['/','index.html'],['/app.mjs','app.mjs'],['/style.css','style.css'],['/engine.mjs','engine.mjs'],['/statuses.mjs','statuses.mjs'],['/strategy.mjs','strategy.mjs'],['/strategy-worker.mjs','strategy-worker.mjs'],['/effects/ops.mjs','effects/ops.mjs'],['/effects/registry.mjs','effects/registry.mjs'],['/traits/index.mjs','traits/index.mjs'],['/traits/primitives.mjs','traits/primitives.mjs'],['/traits/predicates.mjs','traits/predicates.mjs'],['/traits/effect-map.mjs','traits/effect-map.mjs']]);
const server=http.createServer((req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  if(path==='/api/catalog') {res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});return res.end(payload);}
  const file=files.get(path);if(!file){res.writeHead(404);return res.end('Not found');}
  const type=file.endsWith('.css')?'text/css':file.endsWith('.mjs')?'text/javascript':'text/html';
  res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store'});res.end(fs.readFileSync(fileURLToPath(new URL(file,import.meta.url))));
});
server.listen(Number(process.env.PORT||4173),'127.0.0.1',()=>console.log('赛尔号基础战斗实验室：http://127.0.0.1:'+server.address().port));
