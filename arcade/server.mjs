import http from 'node:http';
import {readFile, stat} from 'node:fs/promises';
import {watch} from 'node:fs';
import {basename,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {parse} from 'acorn';
import {validateListeners} from './listener-host.mjs';

const here=dirname(fileURLToPath(import.meta.url)), src=resolve(process.env.ARCADE_GAME||resolve(here,'game.mjs'));
const renderer=resolve(process.env.ARCADE_RENDERER||resolve(here,'renderer.mjs'));
const manifest=resolve(process.env.ARCADE_LISTENERS||resolve(here,'listeners.json'));
const hold=resolve(dirname(src),'.scene-hold');
const port=Number(process.env.ARCADE_PORT??4388), digest=s=>createHash('sha256').update(s).digest('hex').slice(0,16);
function describe(source) {
  if(Buffer.byteLength(source)>65536||source.includes('\0'))throw Error('源码超限或含 NUL');
  const ast=parse(source,{ecmaVersion:2022,sourceType:'module'});
  const f=ast.body[0]?.declaration;
  if(ast.body.length!==1||ast.body[0].type!=='ExportNamedDeclaration'||f?.type!=='FunctionDeclaration'||f.id?.name!=='startGame'||f.async||f.generator)throw Error('只支持单一同步 startGame 导出');
  // Do not silently accept edited initializers without migrating old live cells.
  const leaves=f.body.body.filter(n=>n.type==='FunctionDeclaration');
  if(!['tick','input','view'].every(k=>leaves.some(n=>n.id?.name===k)))throw Error('缺少 tick / input / view');
  f.body.body=f.body.body.filter(n=>n.type!=='FunctionDeclaration');
  const shell=JSON.stringify(ast,(key,value)=>['start','end','raw'].includes(key)?undefined:value);
  return digest(shell);
}
function paintSchema(source){const ast=parse(source,{ecmaVersion:2022,sourceType:'module'});let schema,draw=false;for(const st of ast.body){if(st.type==='ImportDeclaration')throw Error('独立渲染模块不能导入宿主资源');const d=st.declaration;if(st.type!=='ExportNamedDeclaration'||!d)continue;if(d.type==='FunctionDeclaration'&&d.id.name==='draw'&&!d.async&&!d.generator)draw=true;if(d.type==='VariableDeclaration'&&d.kind==='const')for(const v of d.declarations){if(v.id.name==='frameSchema'&&v.init?.type==='Literal')schema=v.init.value}}
 if(!draw||typeof schema!=='string'||!/^[-\w/@.]{1,80}$/.test(schema))throw Error('渲染模块必须导出 draw 和字面量 frameSchema');return schema}
async function bounded(path){if((await stat(path)).size>65536)throw Error('模块过大');const s=await readFile(path,'utf8');if(Buffer.byteLength(s)>65536||s.includes('\0'))throw Error('模块非法');return s}
const listeners=new Set(),previousScene=new Set(),legacy=new Set(),reports=new Map();let latest,boot,seq=0,debounce,reading=false,again=false;
// v1 can still consume game/painter changes with its original input contract. Never report a v1 listener transaction.
function previousOffer(){const s=latest;const original=!s.error&&s.bindings.length===2&&['i','p'].every(k=>s.bindings.some(b=>b.id==='reverse-'+k&&b.target==='board'&&b.event==='keydown'&&b.key===k&&b.action==='key:'+k));
 if(!original)return {seq:s.seq,hash:s.hash,bundle:s.bundle,error:'此页未接入宿主监听事务；保留当前局，不安装候选。'};
 const {bindings,listenerHash,...legacyScene}=s;return {...legacyScene,protocol:1,bundle:digest(s.hash+':'+s.paintHash)};
}
const oldClient=()=>({seq:latest.seq,hash:'host-'+latest.bundle,error:'本页没有渲染热更新通道，仍可玩旧局。下次打开试玩页即可接入。'});
async function refresh(){if(reading){again=true;return}reading=true;try{
  try{await stat(hold);return}catch(e){if(e.code!=='ENOENT')throw e}
  let source='',paintSource='',manifestText='',err;try{[source,paintSource,manifestText]=await Promise.all([bounded(src),bounded(renderer),bounded(manifest)])}catch(e){err=e.message}
  const hash=digest(err||source),paintHash=digest(paintSource),listenerHash=digest(manifestText),bundle=digest([hash,paintHash,listenerHash].join(':'));if(latest?.bundle===bundle)return;
  try {if(err)throw Error(err);const shape=describe(source),schema=paintSchema(paintSource),bindings=validateListeners(JSON.parse(manifestText));latest={protocol:2,seq:++seq,hash,shape,source,paintSource,paintHash,schema,bindings,listenerHash,bundle};if(!boot)boot=latest;} catch(e){latest={protocol:2,seq:++seq,hash,paintHash,listenerHash,bundle,error:e.message};}
  for(const r of previousScene)r.write('data: '+JSON.stringify(previousOffer())+'\n\n');for(const r of listeners)r.write('data: '+JSON.stringify(latest)+'\n\n');for(const r of legacy)r.write('data: '+JSON.stringify(oldClient())+'\n\n');
}finally{reading=false;if(again){again=false;void refresh()}}}
await refresh();if(!boot)throw Error('初始游戏模块不可用：'+latest.error);
const files=new Map([['/',['index.html','text/html; charset=utf-8']],['/style.css',['style.css','text/css']],['/player.js',['scene-player.js','text/javascript']],['/listener-host.mjs',['listener-host.mjs','text/javascript']],['/canvas.mjs',['canvas.mjs','text/javascript']],['/engine.js',['../studio/client.js','text/javascript']],['/arcade.wasm',['../build/arcade.wasm','application/wasm']]]);
function json(res,o,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(o))}
const server=http.createServer(async(req,res)=>{try{
  const host=`127.0.0.1:${server.address().port}`;
  if(req.headers.host!==host||(req.headers.origin&&req.headers.origin!==`http://${host}`)){res.writeHead(403);res.end();return}
  const path=req.url.split('?')[0];res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  if(req.method==='GET'){
    if(path==='/trial-scene'){const [source,paintSource]=await Promise.all([bounded(resolve(here,'fixtures/single-food.mjs')),bounded(resolve(here,'fixtures/single-renderer.mjs'))]);const hash=digest(source),paintHash=digest(paintSource);json(res,{protocol:2,seq:0,hash,paintHash,listenerHash:boot.listenerHash,bindings:boot.bindings,bundle:digest([hash,paintHash,boot.listenerHash].join(':')),source,paintSource,shape:describe(source),schema:paintSchema(paintSource)});return}
    if(path==='/scene'||path==='/boot'){json(res,boot);return}
    if(path==='/status'){json(res,{file:basename(src),renderer:basename(renderer),offered:latest.hash,paint:latest.paintHash,listenerFile:basename(manifest),listeners:latest.listenerHash,bundle:latest.bundle,subscribers:listeners.size,previousSceneClients:previousScene.size,legacyClients:legacy.size,reports:[...reports.values()]});return}
    if(['/host-events','/scene-events','/updates'].includes(path)){const scene=path==='/host-events',prev=path==='/scene-events',set=scene?listeners:prev?previousScene:legacy;res.writeHead(200,{'Content-Type':'text/event-stream','Connection':'keep-alive'});res.write('retry: 1000\ndata: '+JSON.stringify(scene?latest:prev?previousOffer():oldClient())+'\n\n');set.add(res);req.on('close',()=>set.delete(res));return}
    if(files.has(path)){const [p,t]=files.get(path);const bytes=await readFile(resolve(here,p));res.writeHead(200,{'Content-Type':t});res.end(bytes);return}
  }
  if(path==='/receipt'&&req.method==='POST'&&req.headers.origin===`http://${host}`){let b='',size=0;for await(const chunk of req){size+=chunk.length;if(size>8192){json(res,{error:'too large'},413);return}b+=chunk}const r=JSON.parse(b);if(typeof r.session!=='string'||!/^[\w-]{1,48}$/.test(r.session))throw Error('invalid report');if(!latest.error&&r.bundle===latest.bundle&&r.appliedBundle===latest.bundle&&['direct','migrated','paint','boot'].includes(r.kind))boot=latest;reports.set(r.session,{...r,at:Date.now()});if(reports.size>30)reports.delete(reports.keys().next().value);json(res,{ok:true});return}
  json(res,{error:'not found'},404);
}catch(e){if(!res.headersSent)json(res,{error:e.message},400);else res.end()}});
const watchers=[...new Set([dirname(src),dirname(renderer),dirname(manifest)])].map(dir=>watch(dir,(_,name)=>{if(!name||[src,renderer,manifest,hold].includes(resolve(dir,String(name)))){clearTimeout(debounce);debounce=setTimeout(()=>void refresh(),75)}}));
const fallback=setInterval(()=>void refresh(),1500);fallback.unref();
server.listen(port,'127.0.0.1',()=>console.log('ORCHARD_URL=http://127.0.0.1:'+server.address().port+'/'));
server.on('close',()=>{for(const w of watchers)w.close();clearInterval(fallback);clearTimeout(debounce)});
