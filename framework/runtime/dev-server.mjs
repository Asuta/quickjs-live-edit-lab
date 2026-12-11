import http from 'node:http';
import {open,readFile,stat} from 'node:fs/promises';
import {constants,watch,watchFile,unwatchFile} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {readPublication,readSource,LISTENER_BYTES,sourceHash as digest,sceneBundleHash} from './publication.mjs';
import {renderPartFingerprints} from './render-fingerprints.mjs';
import {createProjectAssets,bindProjectAssets} from './project-assets.mjs';
import {openFaultHistory,validSession} from './fault-history.mjs';
import {createHangTraceHistory,maxTraceBytes} from './hang-trace-history.mjs';
import {releaseNoteFile,readReleaseNote,createNoteConsumer} from './release-note.mjs';

// Explicit URL allowlist. Values resolve against the game directory, never the request URL.
const browserGameAssets={
  '/':'index.html','/style.css':'style.css','/main.mjs':'main.mjs','/player.mjs':'runtime/player.mjs',
  '/input-host.mjs':'runtime/input-host.mjs','/canvas.mjs':'runtime/canvas.mjs','/hud.mjs':'runtime/hud.mjs',
  '/listener-host.mjs':'runtime/listener-host.mjs','/style-host.mjs':'runtime/style-host.mjs','/engine.js':'runtime/engine/client.js',
  '/performance-panel.mjs':'runtime/performance-panel.mjs','/performance-sampler.mjs':'runtime/performance-sampler.mjs',
  '/engine.wasm':'runtime/dist/engine.wasm',
  '/hang-trace.mjs':'runtime/hang-trace.mjs','/hang-trace-worker.mjs':'runtime/hang-trace-worker.mjs',
  '/hang-trace-protocol.mjs':'runtime/hang-trace-protocol.mjs',
};
const contentTypes={html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',
  mjs:'text/javascript; charset=utf-8',js:'text/javascript; charset=utf-8',wasm:'application/wasm'};

// gameDir is a directory URL; staticFiles overrides/extends only trusted startup mappings.
export async function startDevServer({gameDir:here,staticFiles={},parse,validateListeners,
  checkDependencies,editor,migration=false,renderModule,port,urlLabel='GAME_URL',hangWatchdog=true}){
  // Startup chooses one project-root file, never a URL or path from a request.
  if(renderModule!==undefined&&(typeof renderModule!=='string'||!/^[-\w]+(?:\.[-\w]+)*\.mjs$/.test(renderModule)))
    throw Error('renderModule 必须是项目根目录下的 .mjs 文件名');
  const renderFile=renderModule===undefined?null:new URL(renderModule,here);
  const protocol=migration?3:2;
  const capabilities={sceneProtocol:protocol,businessMigration:migration?'available':'not-integrated',
    migrationProtocol:migration?1:0,migrationScope:migration?'forward-version/top-level-scalar':null,
    nativeMigrationExport:'not-checked',hangWatchdog:!!hangWatchdog};
  const migrationFile=new URL('migration.mjs',here);
  const [game,paint,keys]=['game.mjs','renderer.mjs','listeners.json'].map(p=>new URL(p,here));
  const ast=source=>parse(source,{ecmaVersion:2022,sourceType:'module'});
  const inputFile=new URL('input.mjs',here),inputSnapshots=new Map();
  const inputEvent=offer=>`event: input\ndata: ${JSON.stringify(offer)}\n\n`;
  const renderSnapshots=new Map();
  const renderEvent=offer=>`event: render\ndata: ${JSON.stringify(offer)}\n\n`;
  const publicationEvent=(scene,render,changed)=>`event: publication\ndata: ${JSON.stringify({scene,render,changed})}\n\n`;
  const sources=[inputFile,game,paint,keys,...(migration?[migrationFile]:[]),...(renderFile?[renderFile]:[])];
  const channels=['scene','input'];
  const notes=channels.map(channel=>releaseNoteFile(here,channel));
  const [takeSceneNote,takeInputNote]=await Promise.all(channels.map(channel=>createNoteConsumer(here,channel)));
  const projectAssets=renderFile?await createProjectAssets(here):null;
  const assetConfig=renderFile?new URL('render-assets.json',here):null;
  const filesToScan=[...sources,...notes,...(renderFile?[assetConfig]:[])];
  const optional=new Set([...notes,assetConfig]);
  function readForPublication(file){
    if(file===assetConfig)return projectAssets.read();
    if(optional.has(file))return readReleaseNote(file);
    return readSource(file,file===inputFile||file===migrationFile||file===renderFile,file===keys?LISTENER_BYTES:undefined);
  }
  let inputOffer,renderOffer,writeGeneration=0;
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
  // Browser ESM is trusted project code, never evaluated by the server or bundled into QuickJS.
  // Its immutable URL lives under /render/, not next to the authored file. Static imports and
  // re-exports must name JS routes from the server allowlist (e.g. /three/three.webgpu.js).
  // Linking, dynamic imports and startup failures are still the browser host's responsibility.
  let parsedRender;
  function refreshRender(result,assetsResult){
    let offer,hash;
    try{
      const source=valueOf(result);hash=digest(source);
      if(parsedRender?.source!==source){
        parsedRender={source};
        try{
          const parsed=ast(source);
          for(const n of parsed.body){
            if(!n.source)continue;
            const url=n.source.value;
            if(!url.startsWith('/')||url.startsWith('//')||!files.get(url)?.[1].startsWith('text/javascript;'))
              throw Error(`浏览器画法只支持已映射的站内绝对 JS 模块路径：${url}`);
          }
          parsedRender.parts=renderPartFingerprints(source,parsed);
        }catch(e){parsedRender.error=e;}
      }
      if(parsedRender.error)throw parsedRender.error;
      let publication;
      try{
        publication=valueOf(assetsResult);
        offer=bindProjectAssets(hash,parsedRender.parts,publication);
      }catch(e){hash=digest(JSON.stringify(['render-assets-error',hash,e.assetHash,e.message]));throw e;}
      const snapshot=renderSnapshots.get(offer.hash);
      if(snapshot&&(snapshot.source!==source||JSON.stringify(snapshot.offer)!==JSON.stringify(offer)))throw Error('浏览器画法版本哈希冲突');
      for(const [url,file] of publication?.files??[]){
        const previous=findAsset(url);
        if(previous&&previous.bytes!==file.bytes&&!previous.bytes.equals(file.bytes))throw Error('资源内容哈希冲突');
      }
      if(renderOffer?.hash===offer.hash&&!renderOffer.error)return;
      renderSnapshots.delete(offer.hash);
      renderSnapshots.set(offer.hash,{source,offer,files:publication?.files});
    }catch(e){offer={hash:hash??digest(`render-error:${e.message}`),error:e.message};}
    if(renderOffer?.hash===offer.hash&&renderOffer.error===offer.error)return;
    renderOffer=offer;
    for(const res of subscribers)send(res,renderEvent(renderOffer));
  }
  function findAsset(url){
    for(const snapshot of renderSnapshots.values()){
      const file=snapshot.files?.get(url);
      if(file)return file;
    }
  }
  const phases=new Set(['boot','boot-error','paint','direct','migrated','synced','retained','installed-error']);
  const subscribers=new Set(), reports=new Map(),subscriberSessions=new WeakMap();
  const onlineSessions=()=>new Set([...subscribers].map(res=>subscriberSessions.get(res)).filter(Boolean));
  const faultHistory=await openFaultHistory(here),hangTrace=createHangTraceHistory();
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
    // Older hosts embed the bare declaration. New hosts restore every original character up
    // to its end, including comments, line terminators and the export keyword on the same line.
    return {migrationSource:source.slice(f.start,f.end),migrationPrefix:source.slice(0,f.start)};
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
  function selectBoot(){boot=renderFile?{...latest,render:renderOffer}:latest;}
  function refreshScene(batch,sceneNote){
    let source,paintSource='',listenerText='',migrationText='',error,stage='publish.read';
    try{
      source=valueOf(batch[1]);
      paintSource=valueOf(batch[2]);
      listenerText=valueOf(batch[3]);
      if(migration){stage='publish.migration';migrationText=valueOf(batch[4]);}
    }catch(e){error=e.message;}
    const hash=digest(source??''),paintHash=digest(paintSource),listenerHash=digest(listenerText);
    const migrationHash=migration?digest(migrationText):undefined;
    const parts=[hash,paintHash,listenerHash];if(migration)parts.push(migrationHash);if(error)parts.push(stage,error);
    const bundle=sceneBundleHash(parts);
    const summary=takeSceneNote(sceneNote,error?undefined:bundle);
    if(latest?.bundle===bundle)return;
    const sourceBytes=source===undefined?undefined:Buffer.byteLength(source);
    const header={protocol,seq:++seq,hash,paintHash,listenerHash,bundle,sourceBytes,...(summary?{summary}:{}),...(migration?{migrationProtocol:1,migrationHash}:{})};
    try{
      if(error)throw Error(error);
      stage='publish.game';const shape=shapeOf(source);
      stage='publish.renderer';const schema=schemaOf(paintSource);
      stage='publish.listeners';const bindings=validateListeners(JSON.parse(listenerText));
      stage='publish.migration';const policy=migration?migrationDeclaration(migrationText):{};
      latest={...header,shape,schema,source,paintSource,bindings,...policy};
    }catch(e){latest={...header,stage,error:`${stage}: ${e.message}`};}
  }
  let reading=false,again=false;
  async function refresh(){
    if(reading){again=true;return;}
    reading=true;
    try{
      let batch;
      try{
        for(let attempt=0;attempt<3;attempt++){
          batch=await readPublication(here,filesToScan,readForPublication,()=>writeGeneration,optional);
          // A changed handle invalidates the whole batch. Under sustained writes the next poll retries.
          if(!renderFile||batch?.at(-1)?.reason!==projectAssets.retry)break;
          batch=null;
        }
      }catch(e){
        // A metadata failure is not a stable snapshot. Keep the last pair and retry on watch/poll.
        if(!latest)throw e;
        console.error('发布快照读取失败',e.message);return;
      }
      if(!batch)return;
      const oldScene=latest,oldRender=renderOffer;
      // Notes follow all sources, including the optional renderer. Rejected note reads have no value.
      const [sceneResult,inputResult]=batch.slice(sources.length);
      refreshInput(batch[0],inputResult.value);
      if(renderFile)refreshRender(batch[sources.length-1],batch.at(-1));
      refreshScene(batch,sceneResult.value);
      const changed={scene:latest!==oldScene,render:renderOffer!==oldRender};
      if(!changed.scene&&!changed.render)return;
      // Fresh P3 clients boot the latest valid scene. P2 retains its acknowledged bundle;
      // only advance its render half if that bundle actually occurs in this stable batch.
      if(!latest.error&&(!boot||!renderOffer?.error&&(migration||renderFile&&boot.bundle===latest.bundle)))selectBoot();
      // A rejected scene or unacknowledged P2 offer can leave /scene pinned for many saves.
      // Its immutable renderer must remain fetchable even if the ordinary cache turns over.
      if(renderSnapshots.size>16){
        for(const hash of renderSnapshots.keys())if(hash!==boot?.render?.hash){renderSnapshots.delete(hash);break;}
      }
      const legacy=changed.scene?`data: ${JSON.stringify(latest)}\n\n`:'';
      const paired=renderFile?publicationEvent(latest,renderOffer,changed):'';
      for(const res of subscribers)send(res,legacy+paired);
    }finally{reading=false;if(again){again=false;void refresh();}}
  }

  const policyAsset=migration?{'/migration-host.mjs':'runtime/migration-host.mjs'}:{};
  const renderAsset=renderFile?{'/browser-render-host.mjs':'runtime/browser-render-host.mjs',
    '/render-parts.mjs':'runtime/render-parts.mjs','/browser-assets.mjs':'runtime/browser-assets.mjs',
    '/render-bindings.mjs':'runtime/render-bindings.mjs'}:{};
  const files=new Map(Object.entries({...browserGameAssets,...policyAsset,...renderAsset,...staticFiles}).map(([route,name])=>{
    const file=new URL(name,here),type=contentTypes[file.pathname.split('.').pop()]??'application/octet-stream';
    return [route,[file,type]];
  }));
  // Snapshot the bytes at the mapped path. Keep the URL directory unchanged for relative url() and @import.
  const styleFile=files.get('/style.css')[0],styleSnapshots=new Map();
  const styleEvent=offer=>`event: style\ndata: ${JSON.stringify(offer)}\n\n`;
  let styleOffer,lastStyleHash,styleReading=false,styleGeneration=0,styleDebounce;
  async function readStyle(file){
    const handle=await open(file,constants.O_RDONLY|(constants.O_NONBLOCK??0));
    try{
      if(!(await handle.stat()).isFile())throw Error('样式表必须是普通文件');
      return await handle.readFile();
    }finally{await handle.close();}
  }
  async function refreshStyle(){
    if(styleReading)return;
    styleReading=true;
    let hash,error;
    try{
      const batch=await readPublication(here,[styleFile],readStyle,()=>styleGeneration,new Set([styleFile]));
      if(!batch)return;
      const bytes=valueOf(batch[0]);hash=digest(bytes);
      const previous=styleSnapshots.get(hash);
      if(previous&&!previous.equals(bytes))throw Error('样式版本哈希冲突');
      if(hash!==lastStyleHash){
        styleSnapshots.delete(hash);styleSnapshots.set(hash,bytes);lastStyleHash=hash;
        if(styleSnapshots.size>16)styleSnapshots.delete(styleSnapshots.keys().next().value);
      }
    }catch(e){error=e.message;hash??=digest(`style-error:${error}`);}
    finally{styleReading=false;}
    if(styleOffer?.hash===hash&&styleOffer.error===error)return;
    styleOffer=error?{hash,error}:{hash};
    for(const res of subscribers)send(res,styleEvent(styleOffer));
  }
  function scheduleStyle(){
    styleGeneration++;clearTimeout(styleDebounce);styleDebounce=setTimeout(()=>void refreshStyle(),90);
  }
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
        if(renderFile&&path==='/render'){json(res,renderOffer);return;}
        if(renderFile&&path.startsWith('/render-assets/')){
          const asset=findAsset(path);
          if(!asset){json(res,{error:'not found'},404);return;}
          res.writeHead(200,{'Content-Type':asset.type,'Cache-Control':'private, max-age=31536000, immutable'});
          res.end(asset.bytes);return;
        }
        if(renderFile&&path.startsWith('/render/')){
          const version=/^\/render\/([0-9a-f]{16})\.mjs$/.exec(path)?.[1];
          if(!renderSnapshots.has(version)){json(res,{error:'not found'},404);return;}
          res.writeHead(200,{'Content-Type':contentTypes.mjs,'Cache-Control':'private, max-age=31536000, immutable'});
          res.end(renderSnapshots.get(version).source);return;
        }
        if(path==='/style.css'){
          const version=new URL(req.url,origin).searchParams.get('__style_snapshot');
          const hash=version??lastStyleHash,bytes=styleSnapshots.get(hash);
          if(!bytes){json(res,{error:'not found'},404);return;}
          if(version!==null)res.setHeader('Cache-Control','private, max-age=31536000, immutable');
          res.setHeader('Server-Timing',`style-snapshot;desc="${hash}"`);
          res.writeHead(200,{'Content-Type':contentTypes.css});res.end(bytes);return;
        }
        if(path==='/status'){
          const online=onlineSessions();
          json(res,{bundle:latest.bundle,boot:boot.bundle,error:latest.error,stage:latest.stage,capabilities,subscribers:subscribers.size,
            sessions:[...online],reports:[...reports.values()].flatMap(channels=>[...channels.values()]),faults:faultHistory.query(online),
            input:inputOffer,render:renderOffer,style:styleOffer,hangTrace:hangTrace.query(online)});return;
        }
        if(path==='/hang-trace'){
          const session=new URL(req.url,origin).searchParams.get('session');
          if(session!==null&&!validSession(session)){json(res,{error:'invalid trace session'},400);return;}
          json(res,{traces:hangTrace.query(onlineSessions(),{session,full:true})});return;
        }
        if(path==='/faults'){
          const params=new URL(req.url,origin).searchParams,session=params.get('session'),limit=Number(params.get('limit')??30);
          if(session!==null&&!validSession(session)||!Number.isSafeInteger(limit)||limit<1||limit>480){json(res,{error:'invalid fault query'},400);return;}
          json(res,faultHistory.query(onlineSessions(),{session,limit,full:true}));return;
        }
        if(path==='/host-events'){
          const session=new URL(req.url,origin).searchParams.get('session');
          if(validSession(session))subscriberSessions.set(res,session);
          res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Connection':'keep-alive'});
          subscribers.add(res);res.once('close',()=>subscribers.delete(res));
          const paired=renderFile?renderEvent(renderOffer)+publicationEvent(latest,renderOffer,{scene:true,render:true}):'';
          const style=styleOffer?styleEvent(styleOffer):'';
          send(res,`retry: 1000\ndata: ${JSON.stringify(latest)}\n\n${inputEvent(inputOffer)}${paired}${style}`);return;
        }
        if(files.has(path)){
          const [file,type]=files.get(path);const bytes=await readFile(file);
          if(hangWatchdog&&(path==='/'||path==='/hang-trace-worker.mjs')){
            res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
            if(path==='/')res.setHeader('Cross-Origin-Opener-Policy','same-origin');
          }
          if(path==='/'&&type===contentTypes.html){
            // Pin the starter's first stylesheet request to the snapshot chosen for this document.
            const href=lastStyleHash?`/style.css?__style_snapshot=${lastStyleHash}`:'/style.css';
            res.writeHead(200,{'Content-Type':type});res.end(bytes.toString('utf8').replaceAll('/style.css?__style_snapshot=current',href));return;
          }
          res.writeHead(200,{'Content-Type':type});res.end(bytes);return;
        }
        if(path==='/favicon.ico'){res.writeHead(204);res.end();return;}
      }
      if(path==='/hang-trace'&&req.method==='POST'){
        if(!hangWatchdog){json(res,{error:'watchdog disabled'},404);return;}
        if(req.headers.origin!==origin){json(res,{error:'local origin required'},403);return;}
        let bytes=0;const chunks=[];
        for await(const chunk of req){bytes+=chunk.length;if(bytes>maxTraceBytes){json(res,{error:'trace too large'},413);return;}chunks.push(chunk);}
        if(!hangTrace.record(JSON.parse(Buffer.concat(chunks).toString('utf8')))){json(res,{error:'invalid trace'},400);return;}
        json(res,{ok:true});return;
      }
      if(path==='/fault'&&req.method==='POST'&&req.headers.origin===origin){
        let bytes=0;const chunks=[];
        for await(const chunk of req){bytes+=chunk.length;if(bytes>32768){json(res,{error:'fault too large'},413);return;}chunks.push(chunk);}
        await faultHistory.record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        json(res,{ok:true});return;
      }
      if(path==='/receipt'&&req.method==='POST'&&req.headers.origin===origin){
        let bytes=0;const chunks=[];
        for await(const chunk of req){bytes+=chunk.length;if(bytes>8192){json(res,{error:'receipt too large'},413);return;}chunks.push(chunk);}
        const report=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if(typeof report.session!=='string'||!/^[-\w]{1,48}$/.test(report.session)||!phases.has(report.kind))throw Error('invalid receipt');
        const channel=report.channel??'game';
        if(channel!=='game'&&channel!=='render'&&channel!=='style')throw Error('invalid receipt channel');
        if(channel==='style'&&!['paint','synced','retained'].includes(report.kind))throw Error('invalid style receipt');
        const channels=reports.get(report.session)??new Map();
        // Independent POSTs may arrive out of order, even across the two halves of one pair.
        const previous=channels.get(channel);
        if(Number.isSafeInteger(previous?.receiptSequence)&&Number.isSafeInteger(report.receiptSequence)&&report.receiptSequence<=previous.receiptSequence){json(res,{ok:true});return;}
        if(channel==='game'&&!migration&&!latest.error&&!renderOffer?.error&&report.bundle===latest.bundle&&report.appliedBundle===latest.bundle&&report.kind!=='retained'&&report.kind!=='installed-error')selectBoot();
        channels.set(channel,{...report,at:Date.now()});
        reports.delete(report.session);reports.set(report.session,channels);
        if(reports.size>30)reports.delete(reports.keys().next().value);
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
    if(!name||String(name)==='.scene-hold')scheduleStyle();
    if(!name||watched.has(String(name))){writeGeneration++;clearTimeout(debounce);debounce=setTimeout(()=>void refresh(),90);}
  });
  // Follow the mapped file across atomic replacements and missing/recreated parent directories.
  let styleWatcher;
  try{styleWatcher=watchFile(styleFile,{persistent:false,interval:200},scheduleStyle);}
  catch{/* The periodic scan still reports inaccessible mappings and retries. */}
  const stopWatching=()=>{
    watcher.close();if(styleWatcher)unwatchFile(styleFile,scheduleStyle);
    clearTimeout(debounce);clearTimeout(styleDebounce);
  };
  try{await Promise.all([refresh(),refreshStyle()]);if(!boot)throw Error(`初始场景不可用：${latest?.error??'发布已暂停'}`);}
  catch(e){stopWatching();throw e;}
  const fallback=setInterval(()=>{void refresh();void refreshStyle();},1500);fallback.unref();
  const heartbeat=setInterval(()=>{for(const res of subscribers)send(res,': heartbeat\n\n');},15000);heartbeat.unref();
  server.on('close',()=>{editor?.close();stopWatching();clearInterval(fallback);clearInterval(heartbeat);});
  server.on('error',e=>{console.error(e.message);stopWatching();process.exitCode=1;});
  server.listen(port,'127.0.0.1',()=>console.log(`${urlLabel}=http://127.0.0.1:${server.address().port}/ bundle=${latest.bundle}`));
  return server;
}
