import http from 'node:http';
import fs from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {loadData} from './data.mjs';
import {buildCatalog} from './catalog.mjs';
const files=new Map([['/','index.html'],['/app.mjs','app.mjs'],['/style.css','style.css'],['/engine.mjs','engine.mjs'],['/statuses.mjs','statuses.mjs'],['/strategy.mjs','strategy.mjs'],['/autoplay.mjs','autoplay.mjs'],['/strategy-search.mjs','strategy-search.mjs'],['/stat-presets.mjs','stat-presets.mjs'],['/default-moves.mjs','default-moves.mjs'],['/strategy-worker.mjs','strategy-worker.mjs'],['/effects/ops.mjs','effects/ops.mjs'],['/effects/registry.mjs','effects/registry.mjs'],['/traits/index.mjs','traits/index.mjs'],['/traits/primitives.mjs','traits/primitives.mjs'],['/traits/predicates.mjs','traits/predicates.mjs'],['/traits/effect-map.mjs','traits/effect-map.mjs']]);
for(const file of ['effects/validation.mjs','souls/catalog.mjs','souls/compile.mjs','records.mjs','equipment/index.mjs','equipment/suits.mjs','equipment/goggles.mjs']) files.set('/'+file,file);
export function createLabServer(data) {
  const payload=JSON.stringify(buildCatalog(data));
  return http.createServer((req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  if(path==='/api/catalog') {res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});return res.end(payload);}
  const file=files.get(path);if(!file){res.writeHead(404);return res.end('Not found');}
  const type=file.endsWith('.css')?'text/css':file.endsWith('.mjs')?'text/javascript':'text/html';
  res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store'});res.end(fs.readFileSync(fileURLToPath(new URL(file,import.meta.url))));
  });
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const server=createLabServer(loadData());
  server.listen(Number(process.env.PORT||4173),'127.0.0.1',()=>console.log('赛尔号基础战斗实验室：http://127.0.0.1:'+server.address().port));
}

