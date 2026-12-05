import {createSurface} from '/canvas.mjs';
import {createListenerHost} from '/listener-host.mjs';
import {createInputHost,releaseSummary} from '/input-host.mjs';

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

const bootstrap={stage:'boot.fetch',session:crypto.randomUUID()};

const $=id=>document.getElementById(id);
async function load(url){const r=await fetch(url);if(!r.ok)throw Error(`${url}: HTTP ${r.status}`);return r;}
async function boot(attach){
  const [wasm,first]=await Promise.all([load('/engine.wasm').then(r=>r.arrayBuffer()),load('/scene').then(r=>r.json())]);
  Object.assign(bootstrap,{stage:'boot.protocol',protocol:first?.protocol,bundle:first?.bundle});
  if(first?.protocol!==3)throw Error('需要场景协议 3，无法使用旧宿主');
  const {requireOffer,requireMigrationEngine,declaration,applyRelease}=await import('/migration-host.mjs');
  requireOffer(first);bootstrap.stage='boot.engine';
  const board=$('board'),canvas=createSurface(board),session=bootstrap.session;
  const engine=(source,options)=>window.createEngine(wasm,[{file:'game.mjs',source,plainGame:true}],options);
  const vm=await engine(first.source);
  try{requireMigrationEngine(vm);}catch(e){vm.close();throw e;}
  bootstrap.stage='boot.scene';
  const lane=vm.open('game'),catalog=new Map([[first.hash,0]]);
  let activeDeclaration=declaration(vm.frame(lane));
  const owned=createListenerHost(board,command),reports=[];
  let active=first,painter=vm.newPainter(first.paintSource),edition=1,seq=0,seen=first.bundle,frame;
  let raf=null,last=null,debt=0,closed=false,fault=false;
  const phases={ready:'待开始',playing:'进行中',paused:'已暂停',won:'已完成',lost:'已结束'};
  function stage(p,offer,f){
    if(!f||f.frameSchema!==offer.schema||!Object.hasOwn(phases,f.phase)||!Number.isFinite(f.score)||!Number.isInteger(f.round))
      throw Error('帧缺少约定的 schema、phase、score 或 round');
    canvas.stage(p.draw(f,canvas.surface));
  }
  function stop(){if(raf!==null)cancelAnimationFrame(raf);raf=last=null;debt=0;}
  function clock(){if(closed||fault||document.hidden||frame?.phase!=='playing')stop();else if(raf===null)raf=requestAnimationFrame(loop);}
  const touchButtons=[...document.querySelectorAll('[data-hold]')];
  function show(f){
    for(const b of touchButtons)b.classList.toggle('pressed',f.pressedControls?.includes(b.dataset.hold)??false);
    canvas.present();$('score').textContent=f.score;$('phase').textContent=phases[f.phase];
    $('primary').disabled=f.phase==='playing';$('primary').textContent=({ready:'开始',paused:'继续',won:'再玩一局',lost:'再玩一局'})[f.phase]??'进行中';
    $('pause').disabled=f.phase!=='playing'&&f.phase!=='paused';$('pause').textContent=f.phase==='paused'?'继续':'暂停';
    frame=f;clock();
  }
  function render(){const f=vm.frame(lane);stage(painter,active,f);show(f);}
  function freeze(e){fault=true;stop();$('notice').textContent='运行出错，保留最后画面：'+e.message;}
  function loop(now){
    raf=null;
    try{
      const step=1000/60;debt+=last===null?0:Math.min(now-last,step*4);last=now;
      if(debt>=step){let f;do{debt-=step;vm.tick(lane);f=vm.frame(lane);}while(debt>=step&&f.phase==='playing');stage(painter,active,f);show(f);}else clock();
    }catch(e){freeze(e);}
  }
  function command(signal){if(!closed&&!fault){try{vm.key(lane,typeof signal==='string'?signal:JSON.stringify(signal));render();}catch(e){freeze(e);}}}
  const releaseFeed=createReleaseFeed($('release-feed'));
  const inputHost=createInputHost({board,command,captureKey:code=>frame?.captureKeys?.includes(code)??false,
    primary:$('primary'),pause:$('pause'),reset:$('reset'),touchButtons},r=>{
      $('input-state').textContent=`${r.kind} · ${r.active?.slice(0,8)??'—'} · ${r.detail}`;
      if(r.kind==='applied'&&r.offered===r.active)releaseFeed.add(r.summary??'输入已更新');
    });
  const snapshot=f=>f&&({phase:f.phase,round:f.round,steps:f.steps,score:f.score,dataVersion:f.dataVersion??1});
  let receiptSequence=0;
  function receipt(offer,{kind,stage,detail,before,after,listenerDelta,migration},previous){
    const applied=previous&&active===offer&&stage==='applied'&&['direct','paint','migrated'].includes(kind);
    const summary=applied?releaseSummary(offer.summary):undefined;
    const r={session,receiptSequence:++receiptSequence,kind,stage,bundle:offer.bundle,appliedBundle:active.bundle,edition,revision:vm.revision(),mounts:vm.starts(),
      sameCallbacks:vm.same(lane),sameBody:vm.rootIdentity(lane),before:snapshot(before),after:snapshot(after),listenerDelta,migration,detail,...(summary?{summary}:{})};
    reports.push(r);if(reports.length>20)reports.shift();$('receipt').textContent=JSON.stringify(r,null,2);
    $('notice').textContent=kind==='retained'?`更新失败 [${stage}]，保留第 ${edition} 版：${detail}`:
      kind==='installed-error'?`第 ${edition} 版已安装但已暂停 [${stage}]：${detail}`:`第 ${edition} 版 · ${detail}`;
    void fetch('/receipt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(r)}).catch(()=>{});
    if(applied)releaseFeed.add(summary??sceneFallback(previous,offer));
  }
  function apply(offer,turn){
    if(closed||turn!==seq)return;
    if(offer.bundle===active.bundle){
      receipt(offer,{kind:fault?'installed-error':'synced',stage:'sync',before:frame,after:frame,
        detail:fault?'源码已与当前版本同步，运行仍暂停':'源码已与当前局同步'});
      return;
    }
    const previous=active,isCurrent=()=>!closed&&turn===seq;
    return applyRelease({offer,active,vm,lane,engine,owned,painter,catalog,activeDeclaration,isCurrent,
      stageFrame:stage,present:show,freeze,
      install(next,trial,decl){active=next;activeDeclaration=decl;edition++;fault=false;if(trial){painter.close();painter=trial;}},
      report(r){if(r.kind==='retained'&&seq===turn){seen=null;r.before??=frame;r.after??=frame;}receipt(offer,r,isCurrent()?previous:null);}});
  }
  render();const tx=owned.prepare(first.bindings);tx.commit();receipt(first,{kind:'boot',stage:'boot',detail:'场景已就绪',after:frame,listenerDelta:tx.delta});
  let pending=Promise.resolve();
  const enqueue=fn=>{const result=pending.then(()=>{if(closed)throw Error('场景已关闭');return fn();});pending=result.catch(()=>{});return result;};
  let detach;
  try{
    detach=attach?.({vm,lane,session,board,available:()=>!closed&&!fault,activeBundle:()=>active.bundle,
      readFrame:()=>vm.frame(lane),preview(f){const trial=vm.newPainter(active.paintSource);try{stage(trial,active,f);}finally{trial.close();}},render,freeze,enqueue});
    if(detach!==undefined&&typeof detach!=='function')throw Error('attach 必须同步登记，并返回清理函数或 undefined');
  }catch(e){closed=true;stop();releaseFeed.close();inputHost.close();owned.close();painter.close();vm.close();throw e;}
  const stream=new EventSource('/host-events');
  stream.onmessage=e=>{const offer=JSON.parse(e.data);if(offer.bundle===seen)return;seen=offer.bundle;const turn=++seq;void enqueue(()=>apply(offer,turn)).catch(e=>{if(!closed)freeze(e);});};
  stream.addEventListener('input',e=>void inputHost.update(JSON.parse(e.data)));
  stream.onopen=()=>{$('network').textContent='热更新已连接';};stream.onerror=()=>{$('network').textContent='重连中 · 可继续玩';};
  document.addEventListener('visibilitychange',clock);
  window.gameLab={inspect:()=>({frame:vm.frame(lane),input:inputHost.inspect(),edition,bundle:active.bundle,revision:vm.revision(),mounts:vm.starts(),
    sameCallbacks:vm.same(lane),sameBody:vm.rootIdentity(lane),reports:structuredClone(reports)})};
  window.addEventListener('pagehide',e=>{if(!e.persisted){closed=true;stop();stream.close();
    try{detach?.();}finally{releaseFeed.close();inputHost.close();owned.close();document.removeEventListener('visibilitychange',clock);painter.close();vm.close();}}});
}
export function startPlayer({attach}={}){return boot(attach).catch(e=>{
  const r={...bootstrap,kind:'boot-error',appliedBundle:null,detail:e.message};
  $('notice').textContent=`启动失败 [${r.stage}]：${r.detail}`;$('network').textContent='未启动';$('receipt').textContent=JSON.stringify(r,null,2);
  if(r.protocol===3)void fetch('/receipt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(r)}).catch(()=>{});
});}
