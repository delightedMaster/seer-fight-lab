import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {loadData} from './data.mjs';
import {buildCatalog} from './catalog.mjs';
const root=fileURLToPath(new URL('./',import.meta.url));
// Serve index.html plus any .mjs/.css inside simulator/, so newly split modules never 404.
function resolveFile(urlPath) {
  if(urlPath==='/') return path.join(root,'index.html');
  if(!/\.(mjs|css)$/.test(urlPath)) return null;
  let full;try{full=path.resolve(root,'.'+decodeURIComponent(urlPath));}catch{return null;}
  if(!full.startsWith(root)||!fs.existsSync(full)||!fs.statSync(full).isFile()) return null;
  return full;
}
export function createLabServer(data) {
  const payload=JSON.stringify(buildCatalog(data));
  return http.createServer((req,res)=>{
  const urlPath=new URL(req.url,'http://localhost').pathname;
  if(urlPath==='/api/catalog') {res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});return res.end(payload);}
  const file=resolveFile(urlPath);if(!file){res.writeHead(404);return res.end('Not found');}
  const type=file.endsWith('.css')?'text/css':file.endsWith('.mjs')?'text/javascript':'text/html';
  res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store'});res.end(fs.readFileSync(file));
  });
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const server=createLabServer(loadData());
  server.listen(Number(process.env.PORT||4173),'127.0.0.1',()=>console.log('赛尔号基础战斗实验室：http://127.0.0.1:'+server.address().port));
}

