import http from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import {watch} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {validateListeners} from '../arcade/listener-host.mjs';
import {createEditBroker} from './live-edit/broker.mjs';
const editor=createEditBroker();

// Use the existing lab's pinned parser dependency, not a separate installation.
const {parse}=createRequire(new URL('../arcade/package.json',import.meta.url))('acorn');
const here=new URL('./',import.meta.url);
const [game,paint,keys,hold]=['game.mjs','renderer.mjs','listeners.json','.scene-hold'].map(p=>new URL(p,here));
const port=Number(process.env.PLATFORMER_PORT??4389);
const digest=s=>createHash('sha256').update(s).digest('hex').slice(0,16);
const ast=source=>parse(source,{ecmaVersion:2022,sourceType:'module'});
const phases=new Set(['boot','paint','direct','migrated','retained']);
const subscribers=new Set(), reports=new Map();
let latest,boot,seq=0,debounce;

function shapeOf(source){
  const parsed=ast(source), [top]=parsed.body, f=top?.declaration;
  if(parsed.body.length!==1||top.type!=='ExportNamedDeclaration'||f?.type!=='FunctionDeclaration'||f.id?.name!=='startGame'||f.async||f.generator)
    throw Error('玩法必须只导出一个同步 startGame');
  const leaf=n=>n.type==='FunctionDeclaration';
  const names=new Set(f.body.body.filter(leaf).map(n=>n.id.name));
  if(!['tick','input','view'].every(k=>names.has(k)))throw Error('玩法缺少 tick / input / view');
  f.body.body=f.body.body.filter(n=>!leaf(n));
  return digest(JSON.stringify(parsed,(k,v)=>['start','end','raw'].includes(k)?undefined:v));
}
function schemaOf(source){
  let draw=false,schema;
  for(const n of ast(source).body){
    if(n.type==='ImportDeclaration'||n.source)throw Error('画法不能导入其它模块');
    if(n.type!=='ExportNamedDeclaration')continue;
    const d=n.declaration;
    if(d?.type==='FunctionDeclaration'&&d.id?.name==='draw'&&!d.async&&!d.generator)draw=true;
    if(d?.type==='VariableDeclaration'&&d.kind==='const')for(const v of d.declarations)
      if(v.id.name==='frameSchema'&&v.init?.type==='Literal')schema=v.init.value;
  }
  if(!draw||typeof schema!=='string'||!/^[-\w/@.]{1,80}$/.test(schema))throw Error('画法必须导出 draw 和字面量 frameSchema');
  return schema;
}
async function bounded(file){
  if((await stat(file)).size>65536)throw Error('模块超出 64 KiB 限制');
  const s=await readFile(file,'utf8');if(Buffer.byteLength(s)>65536||s.includes('\0'))throw Error('模块过大或含 NUL');return s;
}
function send(res,chunk){
  if(res.destroyed||res.writableLength>512*1024){res.destroy();subscribers.delete(res);return;}
  res.write(chunk);
}
let reading=false,again=false;
async function refresh(){
  if(reading){again=true;return;}
  reading=true;
  try{
    let source='',paintSource='',listenerText='',error;
    try{
      try{await stat(hold);return;}catch(e){if(e.code!=='ENOENT')throw e;}
      [source,paintSource,listenerText]=await Promise.all([bounded(game),bounded(paint),bounded(keys)]);
    }catch(e){error=e.message;}
    const hash=digest(error??source),paintHash=digest(paintSource),listenerHash=digest(listenerText);
    const bundle=digest([hash,paintHash,listenerHash].join(':'));
    if(latest?.bundle===bundle)return;
    const header={protocol:2,seq:++seq,hash,paintHash,listenerHash,bundle};
    try{
      if(error)throw Error(error);
      latest={...header,shape:shapeOf(source),schema:schemaOf(paintSource),
        source,paintSource,bindings:validateListeners(JSON.parse(listenerText))};
      if(!boot)boot=latest;
    }catch(e){latest={...header,error:e.message};}
    for(const res of subscribers)send(res,`data: ${JSON.stringify(latest)}\n\n`);
  }finally{reading=false;if(again){again=false;void refresh();}}
}

const files=new Map([
  ['/',['index.html','text/html; charset=utf-8']],['/style.css',['style.css','text/css; charset=utf-8']],
  ['/player.mjs',['player.mjs','text/javascript; charset=utf-8']],
  ['/edit-client.mjs',['live-edit/client.mjs','text/javascript; charset=utf-8']],
  ['/edit-model.mjs',['live-edit/model.mjs','text/javascript; charset=utf-8']],
  ['/editor',['live-edit/panel.html','text/html; charset=utf-8']],
  ['/editor-panel.mjs',['live-edit/panel.mjs','text/javascript; charset=utf-8']],
  ['/edit-examples.mjs',['live-edit/examples.mjs','text/javascript; charset=utf-8']],
  ['/canvas.mjs',['../arcade/canvas.mjs','text/javascript; charset=utf-8']],
  ['/listener-host.mjs',['../arcade/listener-host.mjs','text/javascript; charset=utf-8']],
  ['/engine.js',['../studio/client.js','text/javascript; charset=utf-8']],
  ['/arcade.wasm',['../build/arcade.wasm','application/wasm']],
]);
function json(res,o,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(o));}
const server=http.createServer(async(req,res)=>{
  try{
    const host=`127.0.0.1:${server.address().port}`, origin=`http://${host}`;
    if(req.headers.host!==host||(req.headers.origin&&req.headers.origin!==origin)){json(res,{error:'local origin required'},403);return;}
    const path=req.url.split('?')[0];res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    if(path.startsWith('/edit/')&&await editor.route(req,res,origin))return;
    if(req.method==='GET'){
      if(path==='/scene'){json(res,{...boot,editProtocol:1});return;}
      if(path==='/status'){json(res,{bundle:latest.bundle,boot:boot.bundle,error:latest.error,subscribers:subscribers.size,reports:[...reports.values()]});return;}
      if(path==='/host-events'){
        res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Connection':'keep-alive'});
        subscribers.add(res);res.once('close',()=>subscribers.delete(res));send(res,`retry: 1000\ndata: ${JSON.stringify(latest)}\n\n`);return;
      }
      if(files.has(path)){
        const [file,type]=files.get(path);const bytes=await readFile(new URL(file,here));
        res.writeHead(200,{'Content-Type':type});res.end(bytes);return;
      }
      if(path==='/favicon.ico'){res.writeHead(204);res.end();return;}
    }
    if(path==='/receipt'&&req.method==='POST'&&req.headers.origin===origin){
      let bytes=0;const chunks=[];
      for await(const chunk of req){bytes+=chunk.length;if(bytes>8192){json(res,{error:'receipt too large'},413);return;}chunks.push(chunk);}
      const report=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(typeof report.session!=='string'||!/^[-\w]{1,48}$/.test(report.session)||!phases.has(report.kind))throw Error('invalid receipt');
      if(!latest.error&&report.bundle===latest.bundle&&report.appliedBundle===latest.bundle&&report.kind!=='retained')boot=latest;
      reports.set(report.session,{...report,at:Date.now()});if(reports.size>30)reports.delete(reports.keys().next().value);
      json(res,{ok:true});return;
    }
    json(res,{error:'not found'},404);
  }catch(e){if(!res.headersSent)json(res,{error:e.message},400);else res.end();}
});

await stat(new URL('../build/arcade.wasm',here));
await refresh();if(!boot)throw Error(`初始场景不可用：${latest?.error??'发布已暂停'}`);
const watched=new Set(['game.mjs','renderer.mjs','listeners.json','.scene-hold']);
const watcher=watch(fileURLToPath(here),(_,name)=>{if(!name||watched.has(String(name))){clearTimeout(debounce);debounce=setTimeout(()=>void refresh(),90);}});
const fallback=setInterval(()=>void refresh(),1500);fallback.unref();
const heartbeat=setInterval(()=>{for(const res of subscribers)send(res,': heartbeat\n\n');},15000);heartbeat.unref();
server.on('close',()=>{editor.close();watcher.close();clearInterval(fallback);clearInterval(heartbeat);clearTimeout(debounce);});
server.on('error',e=>{console.error(e.message);watcher.close();process.exitCode=1;});
server.listen(port,'127.0.0.1',()=>console.log(`FLAG_RUN_URL=http://127.0.0.1:${server.address().port}/ bundle=${latest.bundle}`));
