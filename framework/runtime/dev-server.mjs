import http from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import {watch} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {readPublication,readSource,sourceHash as digest,sceneBundleHash} from './publication.mjs';
import {releaseNoteFile,readReleaseNote,createNoteConsumer} from './release-note.mjs';

// Explicit URL allowlist. Values resolve against the game directory, never the request URL.
const browserGameAssets={
  '/':'index.html','/style.css':'style.css','/main.mjs':'main.mjs','/player.mjs':'runtime/player.mjs',
  '/input-host.mjs':'runtime/input-host.mjs','/canvas.mjs':'runtime/canvas.mjs',
  '/listener-host.mjs':'runtime/listener-host.mjs','/engine.js':'runtime/engine/client.js',
  '/engine.wasm':'runtime/dist/engine.wasm',
};
const contentTypes={html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',
  mjs:'text/javascript; charset=utf-8',js:'text/javascript; charset=utf-8',wasm:'application/wasm'};

// gameDir is a directory URL; staticFiles overrides/extends only trusted startup mappings.
export async function startDevServer({gameDir:here,staticFiles={},parse,validateListeners,
  checkDependencies,editor,migration=false,port,urlLabel='GAME_URL'}){
  const protocol=migration?3:2;
  const capabilities={sceneProtocol:protocol,businessMigration:migration?'available':'not-integrated',
    migrationProtocol:migration?1:0,migrationScope:migration?'forward-version/top-level-scalar':null,
    nativeMigrationExport:'not-checked'};
  const migrationFile=new URL('migration.mjs',here);
  const [game,paint,keys]=['game.mjs','renderer.mjs','listeners.json'].map(p=>new URL(p,here));
  const ast=source=>parse(source,{ecmaVersion:2022,sourceType:'module'});
  const inputFile=new URL('input.mjs',here),inputSnapshots=new Map();
  const inputEvent=offer=>`event: input\ndata: ${JSON.stringify(offer)}\n\n`;
  const sources=[inputFile,game,paint,keys,...(migration?[migrationFile]:[])];
  const channels=['scene','input'];
  const notes=channels.map(channel=>releaseNoteFile(here,channel));
  const [takeSceneNote,takeInputNote]=await Promise.all(channels.map(channel=>createNoteConsumer(here,channel)));
  const optional=new Set(notes),filesToScan=[...sources,...notes];
  const readForPublication=file=>optional.has(file)?readReleaseNote(file):readSource(file,file===inputFile||file===migrationFile);
  let inputOffer,writeGeneration=0;
  function valueOf(result){if(result.status==='rejected')throw result.reason;return result.value;}
  // Called only after the entire batch is stable. Validation/installation has no await gap.
  function refreshInput(input,note){
    let hash,error;
    try{
      const source=valueOf(input);hash=digest(source);
      if(!inputSnapshots.has(hash)){
        const {body}=ast(source),top=body[0],f=top?.declaration;
        if(body.length!==1||top?.type!=='ExportNamedDeclaration'||f?.type!=='FunctionDeclaration'||
           f.id?.name!=='installInput'||f.async||f.generator||f.params.length!==1||
           f.params[0].type!=='Identifier'||f.params[0].name!=='api')throw Error('输入模块必须只有 export function installInput(api)');
      }else if(inputSnapshots.get(hash)!==source){throw Error('输入模块版本哈希冲突');}
      if(inputOffer?.hash!==hash||inputOffer?.error){
        inputSnapshots.delete(hash);inputSnapshots.set(hash,source);
        if(inputSnapshots.size>16)inputSnapshots.delete(inputSnapshots.keys().next().value);
      }
    }catch(e){error=e.message;hash??=digest(`input-error:${error}`);}
    const summary=takeInputNote(note,hash);
    if(inputOffer?.hash===hash&&inputOffer.error===error)return;
    inputOffer={hash,...(error?{error}:{}),...(summary?{summary}:{})};
    for(const res of subscribers)send(res,inputEvent(inputOffer));
  }
  const phases=new Set(['boot','boot-error','paint','direct','migrated','synced','retained','installed-error']);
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
  function migrationDeclaration(source){
    const {body}=ast(source),top=body[0],f=top?.declaration;
    if(body.length!==1||top?.type!=='ExportNamedDeclaration'||f?.type!=='FunctionDeclaration'||
       f.id?.name!=='migrate'||f.async||f.generator||f.params.length!==2||
       f.params.some((p,i)=>p.type!=='Identifier'||p.name!==['scene','target'][i]))
      throw Error('迁移模块必须只有 export function migrate(scene,target)');
    // Slice using parser offsets, not a regexp that could match comments or string literals.
    return source.slice(f.start,f.end);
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
  function send(res,chunk){
    if(res.destroyed||res.writableLength>512*1024){res.destroy();subscribers.delete(res);return;}
    res.write(chunk);
  }
  let reading=false,again=false;
  async function refresh(){
    if(reading){again=true;return;}
    reading=true;
    try{
      let source='',paintSource='',listenerText='',migrationText='',error,sceneNote,stage='publish.read';
      try{
        const batch=await readPublication(here,filesToScan,readForPublication,()=>writeGeneration,optional);
        if(!batch)return;
        // Missing/malformed notes simply have no value. Dedupe still uses only code identity.
        const [sceneResult,inputResult]=batch.slice(sources.length);
        sceneNote=sceneResult.value;
        refreshInput(batch[0],inputResult.value);
        [source,paintSource,listenerText]=batch.slice(1,4).map(valueOf);
        if(migration){stage='publish.migration';migrationText=valueOf(batch[4]);}
      }catch(e){error=e.message;}
      const hash=digest(source),paintHash=digest(paintSource),listenerHash=digest(listenerText);
      const migrationHash=migration?digest(migrationText):undefined;
      const parts=[hash,paintHash,listenerHash];if(migration)parts.push(migrationHash);if(error)parts.push(stage,error);
      const bundle=sceneBundleHash(parts);
      const summary=takeSceneNote(sceneNote,error?undefined:bundle);
      if(latest?.bundle===bundle)return;
      const header={protocol,seq:++seq,hash,paintHash,listenerHash,bundle,...(summary?{summary}:{}),...(migration?{migrationProtocol:1,migrationHash}:{})};
      try{
        if(error)throw Error(error);
        stage='publish.game';const shape=shapeOf(source);
        stage='publish.renderer';const schema=schemaOf(paintSource);
        stage='publish.listeners';const bindings=validateListeners(JSON.parse(listenerText));
        stage='publish.migration';const policy=migration?{migrationSource:migrationDeclaration(migrationText)}:{};
        latest={...header,shape,schema,source,paintSource,bindings,...policy};
        // Fresh P3 clients start directly at the latest syntactically valid release. They have no live data to migrate.
        if(!boot||migration)boot=latest;
      }catch(e){latest={...header,stage,error:`${stage}: ${e.message}`};}
      for(const res of subscribers)send(res,`data: ${JSON.stringify(latest)}\n\n`);
    }finally{reading=false;if(again){again=false;void refresh();}}
  }

  const policyAsset=migration?{'/migration-host.mjs':'runtime/migration-host.mjs'}:{};
  const files=new Map(Object.entries({...browserGameAssets,...policyAsset,...staticFiles}).map(([route,name])=>{
    const file=new URL(name,here),type=contentTypes[file.pathname.split('.').pop()]??'application/octet-stream';
    return [route,[file,type]];
  }));
  function json(res,o,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(o));}
  const server=http.createServer(async(req,res)=>{
    try{
      const host=`127.0.0.1:${server.address().port}`, origin=`http://${host}`;
      if(req.headers.host!==host||(req.headers.origin&&req.headers.origin!==origin)){json(res,{error:'local origin required'},403);return;}
      const path=req.url.split('?')[0];res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
      if(editor&&path.startsWith('/edit/')&&await editor.route(req,res,origin))return;
      if(req.method==='GET'){
        if(path==='/scene'){json(res,editor?{...boot,editProtocol:1}:boot);return;}
        const version=/^\/input\/([0-9a-f]{16})\.mjs$/.exec(path)?.[1];
        if(version&&inputSnapshots.has(version)){
          res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8'});res.end(inputSnapshots.get(version));return;
        }
        if(path==='/status'){json(res,{bundle:latest.bundle,boot:boot.bundle,error:latest.error,stage:latest.stage,capabilities,subscribers:subscribers.size,reports:[...reports.values()],input:inputOffer});return;}
        if(path==='/host-events'){
          res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Connection':'keep-alive'});
          subscribers.add(res);res.once('close',()=>subscribers.delete(res));send(res,`retry: 1000\ndata: ${JSON.stringify(latest)}\n\n${inputEvent(inputOffer)}`);return;
        }
        if(files.has(path)){
          const [file,type]=files.get(path);const bytes=await readFile(file);
          res.writeHead(200,{'Content-Type':type});res.end(bytes);return;
        }
        if(path==='/favicon.ico'){res.writeHead(204);res.end();return;}
      }
      if(path==='/receipt'&&req.method==='POST'&&req.headers.origin===origin){
        let bytes=0;const chunks=[];
        for await(const chunk of req){bytes+=chunk.length;if(bytes>8192){json(res,{error:'receipt too large'},413);return;}chunks.push(chunk);}
        const report=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if(typeof report.session!=='string'||!/^[-\w]{1,48}$/.test(report.session)||!phases.has(report.kind))throw Error('invalid receipt');
        // Independent POSTs may arrive out of order when a bad save is immediately reverted.
        const previous=reports.get(report.session);
        if(Number.isSafeInteger(previous?.receiptSequence)&&Number.isSafeInteger(report.receiptSequence)&&report.receiptSequence<=previous.receiptSequence){json(res,{ok:true});return;}
        if(!migration&&!latest.error&&report.bundle===latest.bundle&&report.appliedBundle===latest.bundle&&report.kind!=='retained'&&report.kind!=='installed-error')boot=latest;
        reports.set(report.session,{...report,at:Date.now()});if(reports.size>30)reports.delete(reports.keys().next().value);
        json(res,{ok:true});return;
      }
      json(res,{error:'not found'},404);
    }catch(e){if(!res.headersSent)json(res,{error:e.message},400);else res.end();}
  });

  await stat(files.get('/engine.wasm')[0]);
  if(migration){
    // Inspect the actual served artifact without executing it. The player separately checks the ABI value.
    const module=await WebAssembly.compile(await readFile(files.get('/engine.wasm')[0]));
    const exported=WebAssembly.Module.exports(module).some(x=>x.kind==='function'&&x.name==='arcade_migration_protocol');
    capabilities.nativeMigrationExport=exported?'present':'missing';
    if(!exported)capabilities.businessMigration='unavailable';
  }
  await checkDependencies?.(here);
  const watched=new Set(filesToScan.map(file=>file.pathname.split('/').pop()).concat('.scene-hold'));
  const watcher=watch(fileURLToPath(here),(_,name)=>{
    if(!name||watched.has(String(name))){writeGeneration++;clearTimeout(debounce);debounce=setTimeout(()=>void refresh(),90);}
  });
  try{await refresh();if(!boot)throw Error(`初始场景不可用：${latest?.error??'发布已暂停'}`);}
  catch(e){watcher.close();clearTimeout(debounce);throw e;}
  const fallback=setInterval(()=>void refresh(),1500);fallback.unref();
  const heartbeat=setInterval(()=>{for(const res of subscribers)send(res,': heartbeat\n\n');},15000);heartbeat.unref();
  server.on('close',()=>{editor?.close();watcher.close();clearInterval(fallback);clearInterval(heartbeat);clearTimeout(debounce);});
  server.on('error',e=>{console.error(e.message);watcher.close();process.exitCode=1;});
  server.listen(port,'127.0.0.1',()=>console.log(`${urlLabel}=http://127.0.0.1:${server.address().port}/ bundle=${latest.bundle}`));
  return server;
}
