import {createSurface} from '/canvas.mjs';
import {createHud,validateHud} from '/hud.mjs';
import {createListenerHost} from '/listener-host.mjs';
import {createInputHost,releaseSummary} from '/input-host.mjs';
import {createStyleHost} from '/style-host.mjs';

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

async function boot({attach,onFrame,openHost,dimension='2d',renderer=dimension==='3d'?'three':'canvas2d'},bootstrap,onClose,close){
  const browserRender=renderer==='three';
  if(openHost&&browserRender)throw Error('同一玩家只能由一个引擎宿主驱动');
  const drawsFrame=Boolean(openHost)||browserRender;
  const [wasm,first]=await Promise.all([load('/engine.wasm').then(r=>r.arrayBuffer()),load('/scene').then(r=>r.json())]);
  Object.assign(bootstrap,{stage:'boot.protocol',protocol:first?.protocol,bundle:first?.bundle});
  if(first?.protocol!==3)throw Error('需要场景协议 3，无法使用旧宿主');
  const {requireOffer,requireMigrationEngine,declaration,applyRelease}=await import('/migration-host.mjs');
  requireOffer(first);bootstrap.stage='boot.graphics';
  const original=$('board'),session=bootstrap.session;
  const display=openHost?await openHost(original):await openSurface(original,dimension,renderer,first.render);
  onClose(()=>display.close?.());
  // A third-party host delivers one-shot callbacks from its own scene clock. Its
  // display and physics world live for this page, outside the QuickJS release transaction.
  const requestFrame=openHost?display.requestFrame.bind(display):cb=>window.requestAnimationFrame(cb);
  const cancelFrame=openHost?display.cancelFrame.bind(display):handle=>window.cancelAnimationFrame(handle);
  const board=display.board??original;
  bootstrap.surface=display.surface;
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
  let activeDeclaration=declaration(vm.frame(lane));
  const owned=createListenerHost(board,command),reports=[];onClose(()=>owned.close());
  let active=first,painter=vm.newPainter(first.paintSource),edition=1,seq=0,seen=first.bundle,frame;
  onClose(()=>{void pending.then(()=>painter.close());});
  let raf=null,last=null,debt=0,closed=false,fault=null,holding=false,inFrame=false;
  let pendingFrame=null; // Most recent input projection; frame is the last successful presentation.
  const deferredInput=[], latestReports={};
  onClose(()=>{closed=true;stop();deferredInput.length=0;});
  const hud=$('game-hud'),presentHud=hud&&createHud(hud),legacyScore=$('score');
  const phases={ready:'待开始',playing:'进行中',paused:'已暂停',won:'已完成',lost:'已结束'};
  function checkFrame(offer,f){
    if(!f||f.frameSchema!==offer.schema||!Object.hasOwn(phases,f.phase)||!Number.isFinite(f.score)||!Number.isInteger(f.round))
      throw Error('帧缺少约定的 schema、phase、score 或 round');
    validateHud(f.hud);
    if(f.hud?.length&&!hud)throw Error('显示 HUD 需要 #game-hud 容器');
  }
  function stage(p,offer,f){
    checkFrame(offer,f);display.stage(drawsFrame?f:p.draw(f,display.surface));
  }
  function stop(){if(raf!==null)cancelFrame(raf);raf=last=null;debt=0;}
  function clock(){
    if(closed||fault||holding||document.hidden){stop();return;}
    if(!pendingFrame&&!inputHost.hasPending()&&frame?.phase!=='playing'){stop();return;}
    if(raf===null&&!inFrame)raf=requestFrame(loop);
  }
  function hold(){holding=true;stop();}
  function resume(){
    holding=false;
    if(!closed&&!fault)for(const event of deferredInput.splice(0))command(event);
    clock();
  }
  const touchButtons=[...document.querySelectorAll('[data-hold]')].filter(b=>!hud?.contains(b));
  function syncFrame(f){
    // Retiring a held HUD button may deliver a release and schedule another frame.
    frame=f;pendingFrame=null;
    const pressed=Array.isArray(f.pressedControls)?f.pressedControls:[];
    presentHud?.(f.hud,pressed);
    for(const b of touchButtons)b.classList.toggle('pressed',pressed.includes(b.dataset.hold));
    if(legacyScore)legacyScore.textContent=f.score;
    $('phase').textContent=phases[f.phase];
    $('primary').disabled=f.phase==='playing';$('primary').textContent=({ready:'开始',paused:'继续',won:'再玩一局',lost:'再玩一局'})[f.phase]??'进行中';
    $('pause').disabled=f.phase!=='playing'&&f.phase!=='paused';$('pause').textContent=f.phase==='paused'?'继续':'暂停';
    onFrame?.(f);clock();
  }
  class DrawError extends Error {}
  function presentLive(f){
    checkFrame(active,f);
    try{display.stage(drawsFrame?f:painter.draw(f,display.surface));display.present();}
    catch(e){throw new DrawError(e.message,{cause:e});}
    syncFrame(f);
  }
  function render(){presentLive(vm.frame(lane));}
  function freeze(e){fault=e instanceof DrawError?'render':'game';stop();$('notice').textContent='运行出错，保留最后画面：'+e.message;}
  function loop(now){
    raf=null;inFrame=true;
    try{
      if(closed||fault||holding||document.hidden)return;
      inputHost.flush(); // Sample batched devices before this turn's fixed ticks, not in a second rAF.
      if(closed||fault||holding||document.hidden)return;
      let f=pendingFrame??frame,shouldPresent=pendingFrame!==null;
      if(f.phase==='playing'){
        const step=1000/60;debt+=last===null?0:Math.min(now-last,step*4);last=now;
        while(debt>=step&&f.phase==='playing'){
          debt-=step;
          // Only the live fixed step advances external physics. Shadow input/tick/view
          // and all release/preview stage calls receive data and never touch this world.
          if(openHost){
            for(const fact of display.step(f,1/60))vm.key(lane,JSON.stringify(fact));
          }
          vm.tick(lane);f=vm.frame(lane);shouldPresent=true;
        }
      }
      // Only ordinary live draws are coalesced; boot, editor and validated releases still
      // present synchronously before reporting success. Paused input gets one display turn.
      if(shouldPresent)presentLive(f);
    }catch(e){freeze(e);}finally{inFrame=false;clock();}
  }
  function command(signal){
    if(closed)return;
    if(holding){deferredInput.push(signal);return;}
    // Keep releases/blur received while drawing was broken, so keys cannot stick after a repair.
    if(fault){
      if(fault==='render'&&(signal==='clear'||['clear','keyup','pointerup','pointercancel','lostpointercapture'].includes(signal?.type)))deferredInput.push(signal);
      return;
    }
    try{
      vm.key(lane,typeof signal==='string'?signal:JSON.stringify(signal));
      const next=vm.frame(lane);checkFrame(active,next);
      if(next.phase!==(pendingFrame??frame)?.phase){last=null;debt=0;}
      pendingFrame=next;clock();
    }catch(e){freeze(e);}
  }
  const releaseFeed=createReleaseFeed($('release-feed'));onClose(()=>releaseFeed.close());
  const inputHost=createInputHost({board,command,captureKey:code=>(pendingFrame??frame)?.captureKeys?.includes(code)??false,
    primary:$('primary'),pause:$('pause'),reset:$('reset'),touchButtons,hud},r=>{
      $('input-state').textContent=`${r.kind} · ${r.active?.slice(0,8)??'—'} · ${r.detail}`;
      if(r.kind==='applied'&&r.offered===r.active)releaseFeed.add(r.summary??'输入已更新');
    },clock);
  onClose(()=>inputHost.close());
  const snapshot=f=>f&&({phase:f.phase,round:f.round,steps:f.steps,score:f.score,dataVersion:f.dataVersion??1});
  let receiptSequence=0;
  function receipt(offer,{kind,stage,detail,before,after,listenerDelta,migration,channel,renderHash,activeRenderHash,styleHash,activeStyleHash},previous){
    const applied=previous&&active===offer&&previous.bundle!==offer.bundle&&stage==='applied'&&['direct','paint','migrated'].includes(kind);
    const summary=applied?releaseSummary(offer.summary):undefined;
    const r={session,receiptSequence:++receiptSequence,surface:display.surface,kind,stage,bundle:offer.bundle,appliedBundle:active.bundle,edition,revision:vm.revision(),mounts:vm.starts(),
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
    let graphics,result;
    try{
      await applyRelease({offer,active,vm,lane,engine,owned,painter,catalog,activeDeclaration,isCurrent:current,
        prepareDisplay:browserRender?async()=>{
          graphics=await display.candidate(renderOffer,signal);
          if(current())hold();
        }:undefined,
        stageFrame:browserRender?(p,target,f)=>{checkFrame(target,f);return graphics.validate(f);}:stage,
        present(f){
          try{if(graphics)graphics.commit();else display.present();}
          catch(e){throw new DrawError(e.message,{cause:e});}
          syncFrame(f);
        },freeze,
        install(next,trial,decl){
          active=next;activeDeclaration=decl;edition++;
          if(trial){painter.close();painter=trial;}
          fault=null;
        },
        report(r){
          if(r.kind==='retained'){
            if(!browserRender)display.abort?.();
            if(current()){seen=null;r.before??=frame;r.after??=frame;}
          }
          result=r;receipt(offer,r,current()?previous:null);
        }});
      return result;
    }finally{graphics?.close();}
  }
  render();const tx=owned.prepare(first.bindings);tx.commit();receipt(first,{kind:'boot',stage:'boot',detail:'场景已就绪',after:frame,listenerDelta:tx.delta});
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
    try{stage(trial,active,f);}finally{display.abort?.();trial.close();}
  }
  const detach=attach?.({vm,lane,session,board,available:()=>!closed&&!fault&&!releasePending,activeBundle:()=>active.bundle,
    hold:()=>{hold();return resume;},readFrame:()=>vm.frame(lane),preview:browserRender?previewThree:previewCanvas,render,freeze,enqueue});
  if(detach!==undefined&&typeof detach!=='function')throw Error('attach 必须同步登记，并返回清理函数或 undefined');
  if(detach)onClose(detach);
  const stream=new EventSource('/host-events');onClose(()=>stream.close());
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
      let graphics,f,installed=false,stage='render.prepare';
      try{
        graphics=await display.candidate(offer,signal);stage='render.preflight';
        const sample=vm.frame(lane);checkFrame(active,sample);await graphics.validate(sample);signal.throwIfAborted();
        // Stop only for the final sample. No VM ticks, input or editor writes can invalidate
        // the exact bitmap while the WebGPU validation scopes are settling.
        hold();f=vm.frame(lane);checkFrame(active,f);await graphics.validate(f);signal.throwIfAborted();
        graphics.commit();installed=true;
        if(fault==='render')fault=null;
        syncFrame(f);report({kind:'paint',stage:'render.applied',detail:'已在当前局切换浏览器画法'},f);
        if(previousHash!==offer.hash)releaseFeed.add(releaseLabels.paintHash);
      }catch(e){
        if(!signal.aborted){
          if(installed)freeze(e);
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
  stream.onopen=()=>{$('network').textContent='热更新已连接';};stream.onerror=()=>{$('network').textContent='重连中 · 可继续玩';};
  document.addEventListener('visibilitychange',clock);onClose(()=>document.removeEventListener('visibilitychange',clock));
  window.gameLab={inspect:()=>({frame:vm.frame(lane),surface:display.surface,input:inputHost.inspect(),...(browserRender?{render:display.inspect()}:{}),...(openHost?{host:display.inspect()}:{}),edition,bundle:active.bundle,revision:vm.revision(),mounts:vm.starts(),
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
  try{await boot(options,bootstrap,dispose=>disposers.push(dispose),close);}catch(e){
    close();
    const r={...bootstrap,kind:'boot-error',appliedBundle:null,detail:e.message};
    if(r.stage==='boot.graphics'){
      const stage=$('board')?.closest('.stage');if(stage)stage.hidden=true;
      $('input-state').hidden=true;
    }
    for(const button of document.querySelectorAll('#primary,#pause,#reset,[data-hold]'))button.disabled=true;
    $('notice').textContent=`启动失败 [${r.stage}]：${r.detail}`;$('network').textContent='未启动';$('receipt').textContent=JSON.stringify(r,null,2);
    if(r.protocol===3)void fetch('/receipt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(r)}).catch(()=>{});
  }
}
