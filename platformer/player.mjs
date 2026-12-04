import {createSurface} from '/canvas.mjs';
import {createListenerHost} from '/listener-host.mjs';

const $=id=>document.getElementById(id);
const board=$('board');
const phases=new Set(['ready','playing','paused','lost','won']);

async function boot(){
  const [wasm,first]=await Promise.all([fetch('/arcade.wasm').then(check).then(r=>r.arrayBuffer()),fetch('/scene').then(check).then(r=>r.json())]);
  function check(r){if(!r.ok)throw Error(`${r.status} ${r.statusText}`);return r;}
  if(first.protocol!==2||first.error)throw Error(first.error||'不兼容的场景协议');
  const canvas=createSurface(board), modules=source=>[{file:'flag-run.mjs',source,plainGame:true}];
  const vm=await window.createEngine(wasm,modules(first.source)), lane=vm.open('flag-run');
  const session=crypto.randomUUID(), catalog=new Map([[first.hash,0]]), held=new Map(), reports=[];
  const owned=createListenerHost(board,command), fixedStep=1000/60;
  let active=first,painter=vm.newPainter(first.paintSource),edition=1,frame,fault=false,closed=false;
  let raf=null,previous=null,debt=0,latestSeq=first.seq,seen=first.bundle,pending=Promise.resolve();

  function stage(p,offer,f){
    if(!f||f.frameSchema!==offer.schema||!phases.has(f.phase)||!Number.isFinite(f.player?.x)||
       !Number.isFinite(f.player.y)||!Number.isFinite(f.player.w)||!Number.isFinite(f.score)||
       !Number.isInteger(f.coins)||!Array.isArray(f.level?.coins)||!Number.isFinite(f.level.finish)||
       f.level.finish<=0)throw Error('玩法视图和画法不兼容');
    canvas.stage(p.draw(f,canvas.surface));
  }
  function stop(){if(raf!==null)cancelAnimationFrame(raf);raf=previous=null;debt=0;}
  function schedule(){if(raf===null&&!fault&&!closed&&!document.hidden&&frame?.phase==='playing')raf=requestAnimationFrame(loop);}
  function hud(f){
    const phaseChanged=frame?.phase!==f.phase;
    if(frame?.score!==f.score)$('score').textContent=String(f.score).padStart(5,'0');
    const total=f.pickups?f.coins+f.pickups.length:f.level.coins.length;
    if(frame?.coins!==f.coins||frame?.pickups?.length!==f.pickups?.length||frame?.level.coins.length!==f.level.coins.length)$('coins').textContent=`${String(f.coins).padStart(2,'0')} / ${total}`;
    $('progress').value=Math.max(0,Math.min(100,(f.player.x+f.player.w/2)/f.level.finish*100));
    frame=f;
    if(phaseChanged){
      const [kicker,title,tip,cta]={
        ready:['WORLD 1–1','出发去插旗','左右移动，跳过断崖，跑到旗杆即可通关。','开始游戏'],
        paused:['PAUSED','在这里歇会儿','当前位置和金币都保留。','继续游戏'],
        lost:['TRY AGAIN','再冲一次',`${f.reason}。这趟得了 ${f.score} 分。`,'再玩一局'],
        won:['STAGE CLEAR','旗杆到手！',`拿到 ${f.coins} 枚金币，得分 ${f.score}。`,'再跑一趟'],
        playing:['','','',''],
      }[f.phase];
      $('overlay').hidden=f.phase==='playing';$('kicker').textContent=kicker;$('overlay-title').textContent=title;$('tip').textContent=tip;
      $('primary').firstChild.nodeValue=cta+' ';
      $('pause').disabled=f.phase!=='playing'&&f.phase!=='paused';$('pause').textContent=f.phase==='paused'?'继续':'暂停';
      $('reset').disabled=f.phase==='ready';
    }
    if(f.phase==='playing')schedule();else stop();
  }
  function render(f){stage(painter,active,f);canvas.present();hud(f);}
  function loop(now){
    raf=null;
    if(fault||closed||frame.phase!=='playing'||document.hidden){stop();return;}
    try{
      if(previous!==null)debt+=Math.min(now-previous,fixedStep*4);
      previous=now;
      if(debt+.01>=fixedStep){
        // Fixed physics step, one painted frame per callback, and no backlog from a hidden tab.
        let f;
        do{vm.tick(lane);f=vm.frame(lane);debt-=fixedStep;}while(f?.phase==='playing'&&debt+.01>=fixedStep);
        render(f);
      }
      schedule();
    }catch(e){freeze(e);}
  }
  function freeze(e){fault=true;stop();$('notice').textContent=`运行出错，已停在最后一帧：${e.message}`;}
  function command(action){
    if(fault||closed)return;
    try{vm.key(lane,action);render(vm.frame(lane));}catch(e){freeze(e);}
  }
  const touchButtons=[...document.querySelectorAll('[data-hold]')];
  function showHeld(){const actions=new Set(held.values());for(const b of touchButtons)b.classList.toggle('pressed',actions.has(b.dataset.hold));}
  function clearHeld(){held.clear();showHeld();command('clear');}
  function press(source,action){if(held.has(source))return;held.set(source,action);showHeld();command(action==='jump'?'jump':`${action}-down`);}
  function release(source){
    const action=held.get(source);if(!action)return;held.delete(source);showHeld();
    if(action!=='jump'&&![...held.values()].includes(action))command(`${action}-up`);
  }
  function focus(){board.focus({preventScroll:true});}
  function toggle(){clearHeld();command('toggle');focus();}
  $('pause').onclick=toggle;
  $('reset').onclick=()=>{clearHeld();command('restart');focus();};
  $('primary').onclick=()=>{
    clearHeld();if(frame.phase==='won'||frame.phase==='lost')command('restart');
    command('toggle');focus();
  };
  const keys={ArrowLeft:'left',KeyA:'left',ArrowRight:'right',KeyD:'right',Space:'jump',ArrowUp:'jump',KeyW:'jump'};
  window.addEventListener('keydown',e=>{
    if(e.ctrlKey||e.metaKey||e.altKey||e.isComposing||e.defaultPrevented)return;
    if(e.code==='Escape'&&!e.repeat&&(frame.phase==='playing'||frame.phase==='paused')){e.preventDefault();toggle();return;}
    const action=keys[e.code];if(!action||e.code==='Space'&&e.target?.closest?.('button,summary'))return;
    e.preventDefault();if(!e.repeat)press(e.code,action);
  });
  window.addEventListener('keyup',e=>release(e.code));
  window.addEventListener('blur',clearHeld);
  document.addEventListener('visibilitychange',()=>{if(document.hidden){clearHeld();stop();}else schedule();});
  for(const b of touchButtons){
    b.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();focus();b.setPointerCapture(e.pointerId);press(`p${e.pointerId}`,b.dataset.hold);};
    b.onpointerup=b.onpointercancel=b.onlostpointercapture=e=>release(`p${e.pointerId}`);
    b.onkeydown=e=>{if(e.code==='Space'||e.code==='Enter'){e.preventDefault();if(!e.repeat)press(e.code,b.dataset.hold);}};
  }
  board.addEventListener('pointerdown',focus);

  const snapshot=f=>f&&({phase:f.phase,round:f.round,steps:f.steps,score:f.score,coins:f.coins,x:f.player.x,y:f.player.y});
  function receipt(kind,offer,detail,before,after,listenerDelta=null){
    const r={session,kind,bundle:offer.bundle,appliedBundle:active.bundle,edition,revision:vm.revision(),
      mounts:vm.starts(),sameCallbacks:vm.same(lane),sameBody:vm.rootIdentity(lane),
      before:snapshot(before),after:snapshot(after),listenerDelta,detail};
    reports.push(r);if(reports.length>20)reports.shift();
    $('notice').textContent={boot:'QuickJS 已就绪。可以边玩边改。',paint:`第 ${edition} 版 · 画法已热换，继续本局。`,
      direct:`第 ${edition} 版 · 直接热换，继续本局。`,migrated:`第 ${edition} 版 · 迁移后热换，继续本局。`,retained:`保留旧局 · ${detail}`}[kind];
    $('receipt').textContent=JSON.stringify(r,null,2);
    void fetch('/receipt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(r)}).catch(()=>{});
  }
  async function apply(offer){
    if(closed||offer.bundle===active.bundle||offer.seq<latestSeq)return;
    let shadow,fresh,listenerTx,prepared=false,installed=false,before;
    try{
      if(offer.error||offer.protocol!==2)throw Error(offer.error||'不兼容的宿主协议');
      if(offer.shape!==active.shape)throw Error('开局配置改变，没有活局迁移方案');
      const changeGame=offer.hash!==active.hash;
      if(!changeGame&&offer.paintHash===active.paintHash){
        listenerTx=owned.prepare(offer.bindings);listenerTx.commit();active=offer;edition++;installed=true;
        receipt('direct',offer,'仅提交监听清单',frame,frame,listenerTx.delta);return;
      }
      fresh=vm.newPainter(offer.paintSource);
      shadow=await window.createEngine(wasm,modules(offer.source));
      if(closed||offer.seq<latestSeq)return;
      const sample=shadow.open('probe:flag-run');
      stage(fresh,offer,shadow.frame(sample));shadow.key(sample,'right-down');shadow.key(sample,'jump');
      for(let i=0;i<6;i++)shadow.tick(sample);
      stage(fresh,offer,shadow.frame(sample));
      // No await from here through commit: key events and simulation ticks cannot interleave.
      before=vm.frame(lane);const rev=vm.revision();let next=before,kind='paint',detail='玩法 VM 未替换';
      listenerTx=owned.prepare(offer.bindings);
      if(changeGame){
        let target=catalog.get(offer.hash);
        if(target===undefined){target=vm.candidate(offer.source);catalog.set(offer.hash,target);}
        kind=vm.compatible(target)?'direct':'migrated';
        detail=vm.prepare(rev,target,[{points:null,shield:null}]);prepared=true;
        next=shadow.projectView(sample,vm.preparedViewData(lane));
      }
      stage(fresh,offer,next);
      if(prepared){vm.commit(rev);prepared=false;}
      listenerTx.commit();const prior=painter;painter=fresh;fresh=null;active=offer;edition++;installed=true;fault=false;
      canvas.present();prior.close();hud(next);
      receipt(kind,offer,`${detail}；画法和监听已提交`,before,next,listenerTx.delta);
    }catch(e){
      if(prepared)vm.abort();
      if(installed)freeze(e);
      else{listenerTx?.abort();const f=before??frame;receipt('retained',offer,e.message,f,f);}
    }finally{fresh?.close();shadow?.close();}
  }
  render(vm.frame(lane));
  const initialListeners=owned.prepare(first.bindings);initialListeners.commit();
  receipt('boot',first,'首次开局',null,frame,initialListeners.delta);
  const stream=new EventSource('/host-events');
  stream.onopen=()=>{$('network').textContent='热更新已连接';$('signal').className='up';};
  stream.onerror=()=>{$('network').textContent='重连中 · 可继续玩';$('signal').className='';};
  stream.onmessage=e=>{
    const offer=JSON.parse(e.data);
    if(offer.seq===latestSeq&&offer.bundle===seen)return;
    latestSeq=offer.seq;seen=offer.bundle;pending=pending.then(()=>apply(offer));
  };
  window.flagRun={inspect:()=>({frame:vm.frame(lane),edition,bundle:active.bundle,revision:vm.revision(),
    mounts:vm.starts(),sameCallbacks:vm.same(lane),sameBody:vm.rootIdentity(lane),reports:structuredClone(reports)})};
  let editor=null;
  window.addEventListener('pagehide',e=>{if(!e.persisted){closed=true;editor?.close();stop();stream.close();owned.close();painter.close();vm.close();}});
  if(first.editProtocol===1){
    try{const {attachEditor}=await import('/edit-client.mjs');
      if(!closed)editor=attachEditor({session,vm,lane,activeBundle:()=>active.bundle,enqueue:fn=>{pending=pending.then(fn,fn);},
        preview:f=>{const probe=vm.newPainter(active.paintSource);try{stage(probe,active,f);}finally{probe.close();}},
        render,freeze,available:()=>!fault&&!closed});
    }catch(e){$('edit-state').textContent='现场通道不可用：'+e.message;}
  }else if($('edit-state'))$('edit-state').textContent='此入口仅支持规则热换';
}

boot().catch(e=>{$('notice').textContent='启动失败：'+e.message;$('network').textContent='未启动';});
