import {createSurface} from '/canvas.mjs';
import {createHud,validateHud} from '/hud.mjs';
import {createListenerHost} from '/listener-host.mjs';
import {captureInput,createInputHost,mergeInput,releaseSummary} from '/input-host.mjs';
import {createStyleHost} from '/style-host.mjs';
import {createPerformancePanel} from '/performance-panel.mjs';
import {createPerformanceSampler} from '/performance-sampler.mjs';
import {createHangTrace} from '/hang-trace.mjs';

// Presentation only: lifetime and ordering do not consult the VM or the gameplay clock.
function createReleaseFeed(region){
  const timers=new Map();
  function remove(row){clearTimeout(timers.get(row));timers.delete(row);row.remove();}
  return {
    add(text){
      if(!region)return; // An older/custom host can still operate without the optional feed.
      if(timers.size===3)remove(timers.keys().next().value);
      const row=document.createElement('div');row.className='release-note';row.textContent=text;
      region.prepend(row);timers.set(row,setTimeout(()=>remove(row),3000));
    },
    close(){for(const row of timers.keys())remove(row);},
  };
}
const releaseLabels={hash:'玩法已更新',paintHash:'画面已更新',listenerHash:'画布监听已更新',migrationHash:'迁移策略已更新'};
function sceneFallback(previous,offer){
  const changed=Object.keys(releaseLabels).filter(key=>previous[key]!==offer[key]);
  return changed.length===1?releaseLabels[changed[0]]:'游戏内容已更新';
}

const $=id=>document.getElementById(id);
function errorMessage(e){return (typeof e?.message==='string'?e.message:typeof e==='string'?e:'')||'未知运行错误';}
function createFaultReporter(session){
  // Each failing path persists independently until that path recovers.
  const issues=new Map(),queue=[];
  let sequence=0,sending=false,retryTimer=null,retryDelay=250;
  async function deliver(){
    if(sending||!queue.length)return;
    clearTimeout(retryTimer);retryTimer=null;
    sending=true;
    while(queue.length){
      try{
        const response=await fetch('/fault',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(queue[0]),keepalive:true,signal:AbortSignal.timeout(5000)});
        if(response.ok||(response.status>=400&&response.status<500&&![408,429].includes(response.status))){queue.shift();retryDelay=250;continue;}
      }catch{}
      // Boot can fail before EventSource exists. Keep a single retry scheduled while the page is open.
      retryTimer=setTimeout(deliver,retryDelay);retryDelay=Math.min(retryDelay*2,30000);
      break;
    }
    sending=false;
  }
  function send(data){
    const record={session,seq:++sequence,at:Date.now(),...data};
    // During an outage retain the in-flight event and the latest transition for every issue.
    if(queue.length>=64){
      for(let i=queue.length-1;i>0;i--)if(queue[i].issue===data.issue)queue.splice(i,1);
    }
    queue.push(record);if(retryTimer===null)void deliver();
  }
  return {
    retry:deliver,
    failed(key,stage,e,context){
      // Unprintable bytes expand up to sixfold when JSON-escaped. Keep traces under the POST limit.
      const text=(value,limit)=>value.slice(0,limit).toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'�');
      const previous=issues.get(key);
      const data={...context,issue:key,state:'failed',stage,message:text(errorMessage(e),2048),stack:typeof e?.stack==='string'?text(e.stack,4096):undefined};
      if(previous&&previous.stage===stage&&previous.bundle===data.bundle&&previous.renderHash===data.renderHash&&previous.inputHash===data.inputHash&&previous.message===data.message&&previous.code===data.code&&previous.eventType===data.eventType)return;
      issues.set(key,data);send(data);
    },
    recovered(key,context){
      const prior=issues.get(key);
      if(!issues.delete(key))return;
      send({...context,issue:key,state:'recovered',stage:prior.stage,message:'运行已恢复'});
    },
  };
}
async function load(url){const r=await fetch(url);if(!r.ok)throw Error(`${url}: HTTP ${r.status}`);return r;}
async function openSurface(board,dimension,renderer,renderOffer){
  if(dimension!=='2d'&&dimension!=='3d')throw Error(`未知游戏维度：${dimension}`);
  if(renderer==='three'){
    const {createBrowserRenderHost}=await import('/browser-render-host.mjs');
    return createBrowserRenderHost(board,{dimension,offer:renderOffer});
  }
  if(renderer==='canvas2d'&&dimension==='2d')return createSurface(board);
  throw Error(`不支持的渲染配置：${dimension} / ${renderer}`);
}

async function boot({attach,onFrame,dimension='2d',renderer=dimension==='3d'?'three':'canvas2d'},bootstrap,onClose,close,diagnostics,trace){
  const browserRender=renderer==='three';
  const [wasm,first]=await Promise.all([load('/engine.wasm').then(r=>r.arrayBuffer()),load('/scene').then(r=>r.json())]);
  Object.assign(bootstrap,{stage:'boot.protocol',protocol:first?.protocol,bundle:first?.bundle});
  if(first?.protocol!==3)throw Error('需要场景协议 3，无法使用旧宿主');
  const {requireOffer,requireMigrationEngine,declaration,applyRelease}=await import('/migration-host.mjs');
  requireOffer(first);bootstrap.stage='boot.graphics';bootstrap.renderHash=browserRender?first.render?.hash:first.paintHash;
  trace.version(first.bundle,bootstrap.renderHash);
  const performance=createPerformanceSampler();
  const original=$('board'),display=await openSurface(original,dimension,renderer,first.render),session=bootstrap.session;
  onClose(()=>display.close?.());
  const board=display.board??original,performancePanel=createPerformancePanel(board);
  onClose(()=>performancePanel.close());
  bootstrap.surface=display.surface;
  trace.version(first.bundle,bootstrap.renderHash,display.surface.backend);
  bootstrap.stage='boot.engine';
  const engine=(source,options)=>window.createEngine(wasm,[{file:'game.mjs',source,plainGame:true}],options);
  // Cancellation can wake a prepared release after pagehide. Let its finally block abort
  // the native transaction and free its painter before tearing down their QuickJS context.
  let pending=Promise.resolve();
  const vm=await engine(first.source);onClose(()=>{void pending.then(()=>vm.close());});
  requireMigrationEngine(vm);
  bootstrap.stage='boot.scene';
  const lane=vm.open('game'),catalog=new Map([[first.hash,0]]);
  bootstrap.mounts=vm.starts();
  function readFrame(){
    trace.mark('frame.encode');
    const next=vm.frame(lane);trace.mark('frame.encoded',next);return next;
  }
  let activeDeclaration=declaration(readFrame());
  const owned=createListenerHost(board,command),reports=[];onClose(()=>owned.close());
  let active=first,painter=vm.newPainter(first.paintSource),edition=1,seq=0,seen=first.bundle,frame;
  onClose(()=>{void pending.then(()=>painter.close());});
  let raf=null,last=null,debt=0,closed=false,fault=null,holding=false,inFrame=false;
  let pendingFrame=null,pendingInput; // Most recent input projection; frame is the last successful presentation.
  const deferredInput=[], latestReports={};
  onClose(()=>{closed=true;stop();deferredInput.length=0;});
  const hud=$('game-hud'),presentHud=hud&&createHud(hud),legacyScore=$('score');
  const phases={ready:'待开始',playing:'进行中',paused:'已暂停',won:'已完成',lost:'已结束'};
  function updatePerformance(presented=false,refresh=false){
    const phase=fault?'fault':document.hidden?'hidden':holding?'holding':frame?.phase??'ready';
    const sample=performance.update(phase,{presented,refresh});
    if(!sample)return;
    // Diagnostics are deliberately outside of the game's draw/fault boundary.
    try{
      performancePanel.show({...sample,...display.performanceSnapshot?.()});
    }catch(error){console.warn('性能面板采样失败',error);}
  }
  function checkFrame(offer,f){
    if(!f||f.frameSchema!==offer.schema||!Object.hasOwn(phases,f.phase)||!Number.isFinite(f.score)||!Number.isInteger(f.round))
      throw Error('帧缺少约定的 schema、phase、score 或 round');
    validateHud(f.hud);
    if(f.hud?.length&&!hud)throw Error('显示 HUD 需要 #game-hud 容器');
  }
  function stageCanvas(p,f,measure=run=>run(),mark=trace.mark){
    mark('scene.update',f);
    const commands=measure(()=>p.draw(f,display.surface),'update');
    mark('draw.submit',f);display.stage(commands);
  }
  function stage(p,offer,f){checkFrame(offer,f);stageCanvas(p,f);}
  function present(f,commit,mark=trace.mark){
    mark('draw.present',f);if(commit)commit();else display.present();trace.mark('draw.presented',f);
  }
  function updateTraceVersion(){
    trace.version(active.bundle,browserRender?display.inspect().hash:active.paintHash,display.surface.backend);
  }
  function stop(){if(raf!==null)cancelAnimationFrame(raf);raf=last=null;debt=0;}
  function clock(){
    if(closed||fault||holding||document.hidden){stop();return;}
    if(!pendingFrame&&!inputHost.hasPending()&&frame?.phase!=='playing'){stop();return;}
    if(raf===null&&!inFrame)raf=requestAnimationFrame(loop);
  }
  function markRest(f=pendingFrame??frame){
    trace.mark(fault?'fault':document.hidden?'hidden':holding?'release':f?.phase==='playing'?'between-frames':'idle',f);
  }
  function hold(){holding=true;trace.mark('release');stop();updatePerformance();}
  function replayDeferredInput(){
    if(!holding&&!closed&&!fault)for(const {signal,metadata} of deferredInput.splice(0))command(signal,undefined,metadata);
  }
  function resume(){
    holding=false;replayDeferredInput();
    clock();resumed();updatePerformance();markRest();
  }
  const touchButtons=[...document.querySelectorAll('[data-hold]')].filter(b=>!hud?.contains(b));
  function syncFrame(f){
    // Retiring a held HUD button may deliver a release and schedule another frame.
    trace.mark('hud.update',f);frame=f;pendingFrame=null;pendingInput=undefined;
    performance.measure(()=>{
      const pressed=Array.isArray(f.pressedControls)?f.pressedControls:[];
      presentHud?.(f.hud,pressed);
      for(const b of touchButtons)b.classList.toggle('pressed',pressed.includes(b.dataset.hold));
      if(legacyScore)legacyScore.textContent=f.score;
      $('phase').textContent=phases[f.phase];
      $('primary').disabled=f.phase==='playing';$('primary').textContent=({ready:'开始',paused:'继续',won:'再玩一局',lost:'再玩一局'})[f.phase]??'进行中';
      $('pause').disabled=f.phase!=='playing'&&f.phase!=='paused';$('pause').textContent=f.phase==='paused'?'继续':'暂停';
    },'hud');
    onFrame?.(f);clock();
  }
  class DrawError extends Error {
    constructor(cause,failedFrame){super(errorMessage(cause),{cause});this.frame=failedFrame;}
  }
  const adapterFailures=new Set();
  let pausedStage;
  function context(extra,lastFrame=pendingFrame??frame){
    return {bundle:active.bundle,inputHash:inputHost.inspect()?.active??undefined,renderHash:browserRender?display.inspect().hash:active.paintHash,
      round:Number.isSafeInteger(lastFrame?.round)?lastFrame.round:undefined,
      steps:Number.isSafeInteger(lastFrame?.steps)?lastFrame.steps:undefined,...extra};
  }
  function resumed(){if(!holding&&!fault&&pausedStage){pausedStage=null;diagnostics.recovered('runtime',context());}}
  function presentLive(f){
    checkFrame(active,f);
    try{
      performance.measure(()=>{
        if(browserRender)display.stage(f,performance.measure,trace.mark);
        else stageCanvas(painter,f,performance.measure);
        present(f);
      },'submit');
    }
    catch(e){throw new DrawError(e,f);}
    syncFrame(f);
  }
  function render(){
    performance.measure(()=>presentLive(performance.measure(readFrame,'game')));
    trace.mark('performance.sample',frame);updatePerformance(true);markRest();
  }
  function freeze(e,stage='game.frame',extra,privateInput=false){
    if(closed)return;
    const drawing=e instanceof DrawError;
    fault=drawing?'render':'game';pausedStage=drawing&&!stage.startsWith('publish.')?'render.draw':stage;
    trace.mark('fault',drawing?e.frame:undefined);
    diagnostics.failed('runtime',pausedStage,privateInput?'文本输入处理失败':drawing?e.cause:e,context(extra,drawing?e.frame:undefined));
    stop();$('notice').textContent='运行出错，保留最后画面：'+errorMessage(e);updatePerformance();
  }
  function loop(now){
    raf=null;inFrame=true;
    try{
      if(performance.measure(()=>advance(now))){trace.mark('performance.sample',frame);updatePerformance(true);}
    }finally{inFrame=false;clock();markRest();}
  }
  function advance(now){
    let stage='input.beforeFrame',metadata;
    try{
      if(closed||fault||holding||document.hidden)return;
      trace.mark('input.flush');
      performance.measure(()=>inputHost.flush(),'input'); // Sample batched devices before this turn's fixed ticks, not in a second rAF.
      if(closed||fault||holding||document.hidden)return;
      metadata=pendingInput;
      let f=pendingFrame??frame,shouldPresent=pendingFrame!==null;
      if(f.phase==='playing'){
        const step=1000/60;debt+=last===null?0:Math.min(now-last,step*4);last=now;
        while(debt>=step&&f.phase==='playing'){
          debt-=step;stage='game.tick';
          f=performance.measure(()=>{
            trace.mark('game.tick',f);vm.tick(lane);trace.mark('game.ticked');
            stage='game.frame';return readFrame();
          },'game');
          shouldPresent=true;
        }
      }
      // Only ordinary live draws are coalesced; boot, editor and validated releases still
      // present synchronously before reporting success. Paused input gets one display turn.
      stage='game.frame';if(shouldPresent)presentLive(f);
      return shouldPresent;
    }catch(e){freeze(e,stage,metadata?.fields,metadata?.privateInput);}
  }
  function command(signal,event,metadata){
    return performance.measure(()=>handleCommand(signal,event,metadata),'input');
  }
  function handleCommand(signal,event,metadata){
    if(closed)return;
    metadata??=captureInput(event??{type:signal==='clear'?'clear':undefined});
    if(holding){deferredInput.push({signal,metadata});return;}
    // Keep keyups and the retired adapter's final clear until its replacement can run them.
    if(fault){
      if((fault==='render'||pausedStage==='input.beforeFrame')&&(signal==='clear'||['clear','keyup','pointerup','pointercancel','lostpointercapture'].includes(signal?.type)))deferredInput.push({signal,metadata});
      return;
    }
    let stage='game.input';
    try{
      trace.mark('input.command');vm.key(lane,typeof signal==='string'?signal:JSON.stringify(signal));
      stage='game.frame';const next=readFrame();checkFrame(active,next);
      if(next.phase!==(pendingFrame??frame)?.phase){last=null;debt=0;}
      pendingFrame=next;pendingInput=mergeInput(pendingInput,metadata);clock();markRest(next);
    }catch(e){freeze(e,stage,metadata.fields,metadata.privateInput);}
  }
  const releaseFeed=createReleaseFeed($('release-feed'));onClose(()=>releaseFeed.close());
  const inputHost=createInputHost({board,command,captureKey:code=>(pendingFrame??frame)?.captureKeys?.includes(code)??false,
    primary:$('primary'),pause:$('pause'),reset:$('reset'),touchButtons,hud},r=>{
      $('input-state').textContent=`${r.kind} · ${r.active?.slice(0,8)??'—'} · ${r.detail}`;
      if(r.kind==='applied'&&r.offered===r.active)releaseFeed.add(r.summary??'输入已更新');
      if(r.kind==='boot'||r.kind==='applied'){
        diagnostics.recovered('input.install',context());
        for(const issue of adapterFailures)diagnostics.recovered(issue,context());
        adapterFailures.clear();
        if(pausedStage==='input.beforeFrame'){
          fault=null;replayDeferredInput();
          try{
            if(!fault&&!holding){render();resumed();$('notice').textContent='输入已更新，当前局已恢复';}
          }catch(e){freeze(e);}
        }
      }
    },clock,{
      measureInput(run){
        trace.mark('input.command');
        try{return performance.measure(run,'input');}finally{if(!inFrame)markRest();}
      },
      traceInstall(run){
        trace.mark('input.install');
        try{return run();}finally{markRest();}
      },
      unavailable:e=>diagnostics.failed('input.install','input.install',e,context()),
      eventFailed(issue,e,metadata){
        adapterFailures.add(issue);
        diagnostics.failed(issue,'input.event',metadata.privateInput?'文本输入处理失败':e,context(metadata.fields));
      },
      eventSucceeded(issue,metadata){
        adapterFailures.delete(issue);diagnostics.recovered(issue,context(metadata.fields));
      },
    });
  onClose(()=>inputHost.close());
  const snapshot=f=>f&&({phase:f.phase,round:f.round,steps:f.steps,score:f.score,dataVersion:f.dataVersion??1});
  let receiptSequence=0, presentedProjectionPeak=0;
  function receipt(offer,{kind,stage,detail,before,after,listenerDelta,migration,captureBytes,channel,renderHash,activeRenderHash,styleHash,activeStyleHash},previous){
    const applied=previous&&active===offer&&previous.bundle!==offer.bundle&&stage==='applied'&&['direct','paint','migrated'].includes(kind);
    const summary=applied?releaseSummary(offer.summary):undefined;
    const framePeakBytes=Math.max(vm.framePeakBytes?.(lane)??0,presentedProjectionPeak)||undefined;
    const r={session,receiptSequence:++receiptSequence,surface:display.surface,kind,stage,bundle:offer.bundle,appliedBundle:active.bundle,edition,revision:vm.revision(),mounts:vm.starts(),
      usage:{sourceBytes:offer.sourceBytes,captureBytes,framePeakBytes},
      sameCallbacks:vm.same(lane),sameBody:vm.rootIdentity(lane),before:snapshot(before),after:snapshot(after),listenerDelta,migration,detail,...(summary?{summary}:{}),
      ...(browserRender?{activeRenderHash:activeRenderHash??display.inspect().hash}:{}),...(channel?{channel}:{}),
      ...(channel==='render'?{renderHash}:{}),...(channel==='style'?{styleHash,activeStyleHash}:{})};
    const key=channel??'game';latestReports[key]=r;
    reports.push(r);if(reports.length>20)reports.shift();
    $('receipt').textContent=JSON.stringify({...r,byChannel:latestReports},null,2);
    const messages=Object.entries(latestReports).map(([name,item])=>{
      if(name==='style')return item.kind==='retained'?`样式 · [${item.stage}] ${item.detail}`:`样式 · ${item.detail}`;
      const text=item.kind==='retained'?`更新失败 [${item.stage}]，保留第 ${item.edition} 版：${item.detail}`:
        item.kind==='installed-error'?`第 ${item.edition} 版已安装但已暂停 [${item.stage}]：${item.detail}`:`第 ${item.edition} 版 · ${item.detail}`;
      return browserRender?`${name==='render'?'画法':'玩法'} · ${text}`:text;
    });
    if(fault)messages.push('原局因运行错误暂停');
    $('notice').textContent=messages.join(' ｜ ');
    void fetch('/receipt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(r)}).catch(()=>{});
    if(applied)releaseFeed.add(summary??sceneFallback(previous,offer));
  }
  async function apply(offer,turn,renderOffer,signal){
    const current=()=>!closed&&turn===seq;
    if(!current())return;
    if(offer.bundle===active.bundle){
      receipt(offer,{kind:fault?'installed-error':'synced',stage:'sync',before:frame,after:frame,
        detail:fault?'源码已与当前版本同步，运行仍暂停':'源码已与当前局同步'});
      return;
    }
    const previous=active;
    const markCandidate=trace.candidate(offer.bundle,browserRender?renderOffer?.hash:offer.paintHash);
    let graphics,result;
    try{
      markCandidate('release');
      await applyRelease({offer,active,vm,lane,engine,owned,painter,catalog,activeDeclaration,isCurrent:current,
        prepareDisplay:browserRender?async()=>{
          graphics=await display.candidate(renderOffer,signal,undefined,'paired',markCandidate);
          if(current())hold();
        }:undefined,
        stageFrame(p,target,f,final){
          markCandidate('scene.update',f);checkFrame(target,f);
          if(browserRender)return graphics.validate(f,final);
          stageCanvas(p,f,undefined,markCandidate);
        },
        present(f,projectedBytes){
          try{present(f,graphics?.commit,markCandidate);updateTraceVersion();}
          catch(e){throw new DrawError(e,f);}
          if(projectedBytes!==undefined)presentedProjectionPeak=Math.max(presentedProjectionPeak,projectedBytes);
          syncFrame(f);updatePerformance(false,true);
        },freeze,
        install(next,trial,decl){
          active=next;activeDeclaration=decl;edition++;updateTraceVersion();
          if(trial){painter.close();painter=trial;}
          fault=null;
        },
        report(r){
          if(r.kind==='retained'){
            if(!browserRender)display.abort?.();
            if(current()){seen=null;r.before??=frame;r.after??=frame;}
          }
          result=r;receipt(offer,r,current()?previous:null);
          if(r.stage==='applied')resumed();
        }});
      return result;
    }finally{graphics?.close();if(!browserRender)markRest();}
  }
  bootstrap.stage='boot.present';render();bootstrap.stage='boot.listeners';
  const tx=owned.prepare(first.bindings);tx.commit();receipt(first,{kind:'boot',stage:'boot',detail:'场景已就绪',after:frame,listenerDelta:tx.delta});
  let releasePending=false,editorRevision=new AbortController();
  const enqueue=fn=>{const result=pending.then(()=>{if(closed)throw Error('场景已关闭');return fn();});pending=result.catch(()=>{});return result;};
  async function previewThree(f,signal){
    checkFrame(active,f);
    const {hash,backend}=display.inspect();
    if(releasePending)throw Error('新发布已取代现场预检');
    const current=editorRevision.signal;
    const trial=await display.candidate({hash},signal?AbortSignal.any([signal,current]):current,backend);
    try{await trial.validate(f);}finally{trial.close();}
  }
  function previewCanvas(f){
    const trial=vm.newPainter(active.paintSource);
    try{stage(trial,active,f);}finally{trial.close();}
  }
  bootstrap.stage='boot.attach';
  const detach=attach?.({vm,lane,session,board,available:()=>!closed&&!fault&&!releasePending,activeBundle:()=>active.bundle,
    hold:()=>{hold();return resume;},readFrame:()=>vm.frame(lane),preview:browserRender?previewThree:previewCanvas,render,freeze,enqueue});
  if(detach!==undefined&&typeof detach!=='function')throw Error('attach 必须同步登记，并返回清理函数或 undefined');
  if(detach)onClose(detach);
  bootstrap.stage='boot.subscribe';
  const stream=new EventSource(`/host-events?session=${encodeURIComponent(session)}`);onClose(()=>stream.close());
  const styleHost=createStyleHost(result=>{
    receipt(active,{...result,before:frame,after:frame});
    if(result.stage==='style.applied')releaseFeed.add('样式已更新');
  });
  onClose(()=>styleHost.close());
  stream.addEventListener('style',e=>styleHost.update(JSON.parse(e.data)));
  if(!browserRender){
    stream.onmessage=e=>{const offer=JSON.parse(e.data);if(offer.bundle===seen)return;seen=offer.bundle;const turn=++seq;void enqueue(()=>apply(offer,turn)).catch(e=>{if(!closed)freeze(e);});};
  }else{
    let pendingPublication, retryPair=false;
    onClose(()=>pendingPublication?.controller.abort());
    async function swapRender(offer,signal){
      const report=(r,f)=>receipt(active,{...r,channel:'render',renderHash:offer.hash,before:f,after:f});
      const previousHash=display.inspect().hash;
      if(!offer.error&&offer.hash===previousHash&&fault!=='render'){
        report({kind:'synced',stage:'render.synced',detail:'当前浏览器画法已同步'},frame);return;
      }
      const markCandidate=trace.candidate(active.bundle,offer.hash);
      let graphics,f,installed=false,stage='render.prepare';
      try{
        graphics=await display.candidate(offer,signal,undefined,fault==='render'?'recover':'render',markCandidate);stage='render.preflight';
        if(!graphics.finalOnly){const sample=readFrame();checkFrame(active,sample);await graphics.validate(sample);signal.throwIfAborted();}
        // Stop only for the final sample. No VM ticks, input or editor writes can invalidate
        // the exact bitmap while the WebGPU validation scopes are settling.
        hold();
        // A paused input frame may still be waiting for rAF. Bring retained objects and the
        // camera to that accepted frame before drawing a replacement part against them.
        if(graphics.local&&pendingFrame&&!fault)presentLive(pendingFrame);
        f=readFrame();checkFrame(active,f);await graphics.validate(f);signal.throwIfAborted();
        stage='render.present';present(f,graphics.commit,markCandidate);installed=true;updateTraceVersion();
        if(fault==='render')fault=null;
        syncFrame(f);updatePerformance(false,true);resumed();report({kind:'paint',stage:'render.applied',detail:'已在当前局切换浏览器画法'},f);
        if(previousHash!==offer.hash)releaseFeed.add(releaseLabels.paintHash);
      }catch(e){
        if(!signal.aborted){
          installed ||= !!graphics?.installed;
          if(installed)freeze(new DrawError(e,f),'publish.render.present');
          report({kind:installed?'installed-error':'retained',stage,detail:String(e.message??e)},f??frame);
        }
      }finally{graphics?.close();}
    }
    stream.addEventListener('publication',e=>{
      releasePending=true;editorRevision.abort(Error('新发布已取代现场预检'));editorRevision=new AbortController();
      const {scene,render,changed}=JSON.parse(e.data);
      // Carry unfinished work across rapid saves. A rejected pair stays paired for its
      // correction; a standalone rejection must not block the other channel's next offer.
      const work={scene:changed.scene||retryPair||!!pendingPublication?.scene,
        render:changed.render||retryPair||!!pendingPublication?.render,controller:new AbortController()};
      pendingPublication?.controller.abort();pendingPublication=work;
      const turn=++seq,signal=work.controller.signal;
      void enqueue(async()=>{
        if(signal.aborted)return;
        try{
          if(work.scene&&scene.bundle!==active.bundle){
            const paired=work.render&&(render.hash!==display.inspect().hash||!!render.error);
            const target=paired?render:{hash:display.inspect().hash};
            const result=await apply(scene,turn,target,signal);
            if(!result||signal.aborted)return;
            retryPair=paired&&result.kind==='retained';
            if(paired){
              const accepted=result.stage==='applied'&&display.inspect().hash===render.hash&&!render.error;
              receipt(scene,{...result,channel:'render',renderHash:render.hash,
                kind:accepted?'paint':result.kind,stage:accepted?'render.applied':result.stage,
                detail:accepted?'已随玩法切换浏览器画法':result.detail});
            }else if(work.render){await swapRender(render,signal);}
          }else{
            retryPair=false;
            if(work.scene&&latestReports.game?.bundle!==scene.bundle)await apply(scene,turn);
            if(work.render)await swapRender(render,signal);
          }
        }finally{
          if(pendingPublication===work){pendingPublication=null;releasePending=false;}
          resume();
        }
      }).catch(e=>{if(!closed&&!signal.aborted)freeze(e);});
    });
  }
  stream.addEventListener('input',e=>void inputHost.update(JSON.parse(e.data)));
  stream.onopen=()=>{void diagnostics.retry();$('network').textContent='热更新已连接';};stream.onerror=()=>{$('network').textContent='重连中 · 可继续玩';};
  const visibility=()=>{clock();updatePerformance();markRest();};
  document.addEventListener('visibilitychange',visibility);onClose(()=>document.removeEventListener('visibilitychange',visibility));
  window.gameLab={inspect:()=>({frame:vm.frame(lane),surface:display.surface,input:inputHost.inspect(),...(browserRender?{render:display.inspect()}:{}),edition,bundle:active.bundle,revision:vm.revision(),mounts:vm.starts(),
    sameCallbacks:vm.same(lane),sameBody:vm.rootIdentity(lane),fault,latestReports:structuredClone(latestReports),reports:structuredClone(reports)})};
  onClose(()=>{delete window.gameLab;});
  const leave=e=>{if(!e.persisted){closed=true;close();}};
  window.addEventListener('pagehide',leave);onClose(()=>window.removeEventListener('pagehide',leave));
}
export async function startPlayer(options={}){
  // All acquired resources, including a GPU device created before the VM, belong to this page.
  const bootstrap={stage:'boot.fetch',session:crypto.randomUUID(),mounts:0};
  const disposers=[];
  function close(){
    for(const dispose of disposers.splice(0).reverse()){
      try{dispose();}catch(error){console.error('场景资源释放失败',error);}
    }
  }
  const diagnostics=createFaultReporter(bootstrap.session);
  const trace=createHangTrace(bootstrap.session);trace.mark('boot');disposers.push(trace.close);
  try{await boot(options,bootstrap,dispose=>disposers.push(dispose),close,diagnostics,trace);}catch(e){
    diagnostics.failed('boot',bootstrap.stage,e?.cause&&bootstrap.stage==='boot.present'?e.cause:e,{bundle:bootstrap.bundle,renderHash:bootstrap.renderHash});
    close();
    const r={...bootstrap,kind:'boot-error',appliedBundle:null,detail:errorMessage(e)};
    if(r.stage==='boot.graphics'){
      const stage=$('board')?.closest('.stage');if(stage)stage.hidden=true;
      $('input-state').hidden=true;
    }
    for(const button of document.querySelectorAll('#primary,#pause,#reset,[data-hold]'))button.disabled=true;
    $('notice').textContent=`启动失败 [${r.stage}]：${r.detail}`;$('network').textContent='未启动';$('receipt').textContent=JSON.stringify(r,null,2);
    if(r.protocol===3)void fetch('/receipt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(r)}).catch(()=>{});
  }
}
