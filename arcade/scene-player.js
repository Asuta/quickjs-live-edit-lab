'use strict';
(async function startPlayer(){
  const $=id=>document.getElementById(id),board=$('board');
  let trial=new URLSearchParams(location.search).get('trial')==='1',pendingTrial=null;
  const [{createSurface},{createListenerHost},wasm,first]=await Promise.all([import('/canvas.mjs'),import('/listener-host.mjs'),fetch('/arcade.wasm').then(r=>r.arrayBuffer()),fetch(trial?'/trial-scene':'/scene').then(r=>r.json())]);
  if(first.protocol!==2||first.error)throw Error(first.error||'不兼容的场景协议');
  const canvas=createSurface(board),modules=source=>[{file:'orchard.mjs',source,plainGame:true}],vm=await createEngine(wasm,modules(first.source));
  const lane=vm.open('orchard'),session=crypto.randomUUID(),catalog=new Map([[first.hash,0]]),reports=[];
  let active=first,painter=vm.newPainter(first.paintSource),seq=first.seq,seen=first.bundle,edition=1,timer=null,tail=Promise.resolve(),busy=false,fault=false,best=0,frame;
  const hash=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))).slice(0,8).map(x=>x.toString(16).padStart(2,'0')).join('');
  try{best=Math.max(0,Number(localStorage.getItem('orchard-best'))||0)}catch{}
  function stage(p,offer,f){
    if(!f||f.frameSchema!==offer.schema)throw Error(`玩法输出 ${f?.frameSchema??'无协议'}，画法需要 ${offer.schema}`);
    if(!Number.isFinite(f.speed)||f.speed<35||!['ready','playing','paused','lost','won'].includes(f.phase))throw Error('时钟或输入契约不兼容');
    canvas.stage(p.draw(f,canvas.surface));
  }
  function stop(){clearTimeout(timer);timer=null}
  function hud(f){frame=f;
    if(f.score>best){best=f.score;try{localStorage.setItem('orchard-best',String(best))}catch{}}
    for(const [id,v] of Object.entries({score:f.score,best,length:f.body.length,eaten:f.eaten,steps:f.steps,phase:{ready:'待出发',playing:'巡游中',paused:'已暂停',lost:'本局结束',won:'果园通关'}[f.phase]}))$(id).textContent=v;
    $('overlay').hidden=f.phase==='playing';$('title').textContent={ready:'准备出发',paused:'稍作休息',lost:'本局结束',won:'果园丰收'}[f.phase]||'';
    $('tip').textContent=f.reason?f.reason+' · '+f.score+' 分':f.phase==='paused'?'蛇身、果实和分数都留在这里。':'吃掉前方的红苹果，让蛇慢慢长大。';
    $('primary').textContent=f.phase==='paused'?'继续巡游 →':['lost','won'].includes(f.phase)?'再玩一局 →':'开始游戏 →';$('primary').disabled=false;
    $('toggle').disabled=['won','lost'].includes(f.phase);$('toggle').textContent=f.phase==='playing'?'暂停游戏':f.phase==='paused'?'继续游戏':'开始游戏';$('reset').disabled=!['won','lost','paused'].includes(f.phase);
    if(fault||f.phase!=='playing')stop();else if(timer===null)timer=setTimeout(()=>{timer=null;try{vm.tick(lane);refresh()}catch(e){freeze(e)}},f.speed);
    $('wrap').disabled=busy||!/const wrapWalls = (true|false);/.test(active.source);$('wrap').textContent=/const wrapWalls = true;/.test(active.source)?'关闭穿墙 →':'开启穿墙 →';
  }
  function refresh(){const f=vm.frame(lane);stage(painter,active,f);canvas.present();hud(f)}
  function freeze(e){fault=true;stop();$('notice').textContent='运行中出现未预见的绘制或玩法错误；保留最后一帧，等待修正：'+e.message}
  const info=f=>f&&({phase:f.phase,round:f.round,steps:f.steps,score:f.score,length:f.body.length,head:f.body[0],food:f.food,foods:(f.foods??(f.food>=0?[f.food]:[])).slice(),body:f.body.slice(),turns:f.turns.slice()});
  function receipt(kind,offer,detail,before,after,listenerDelta=null){const r={session,kind,listenerDelta,listenerHash:offer.listenerHash,appliedListeners:active.listenerHash,offered:offer.hash,applied:active.hash,paint:offer.paintHash,appliedPaint:active.paintHash,bundle:offer.bundle,appliedBundle:active.bundle,edition,revision:vm.revision(),mounts:vm.starts(),sameCallbacks:vm.same(lane),sameBody:vm.rootIdentity(lane),before:info(before),after:info(after),detail};reports.push(r);if(reports.length>20)reports.shift();$('notice').textContent=kind==='retained'?'保留旧玩法与画法 · '+detail:kind==='boot'?'玩法和渲染模块均已接入热更新。':`第 ${edition} 版 · ${kind==='paint'?'仅画法热换':kind==='migrated'?'迁移后热换':'直接热换'}，继续本局。`;$('receipt').textContent=JSON.stringify(r,null,2);void fetch('/receipt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(r)}).catch(()=>{});return r}
  function command(action){if(fault)return;try{vm.key(lane,action);refresh()}catch(e){freeze(e)}}
  $('primary').onclick=()=>{if(['lost','won'].includes(frame.phase))command('restart');command('toggle');board.focus()};$('toggle').onclick=()=>{command('toggle');board.focus()};$('reset').onclick=()=>{command('restart');board.focus()};
  const owned=createListenerHost(board,command);
  const keys={arrowup:'up',w:'up',arrowright:'right',d:'right',arrowdown:'down',s:'down',arrowleft:'left',a:'left'};
   document.addEventListener('keydown',e=>{
    if(e.repeat||e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return;
    const key=e.key.toLowerCase(),d=keys[key],onBoard=e.target===board||e.target===document.body;
    if(d){e.preventDefault();command(d)}
    else if(onBoard&&e.code==='Space'){e.preventDefault();command('toggle')}
  });
  for(const b of document.querySelectorAll('[data-dir]'))b.onclick=()=>{command(b.dataset.dir);board.focus()};let touch=null;
  board.onpointerdown=e=>{board.focus();touch=[e.clientX,e.clientY];board.setPointerCapture(e.pointerId)};board.onpointercancel=()=>touch=null;board.onpointerup=e=>{if(!touch)return;const dx=e.clientX-touch[0],dy=e.clientY-touch[1];touch=null;if(Math.max(Math.abs(dx),Math.abs(dy))>14)command(Math.abs(dx)>Math.abs(dy)?dx>0?'right':'left':dy>0?'down':'up')};
  async function apply(offer){if(offer.bundle===active.bundle)return;busy=true;$('wrap').disabled=true;
    let shadow,fresh,before,next,listenerTx,prepared=false,installed=false,detail='';
    try{
      if(offer.error||offer.protocol!==2)throw Error(offer.error||'不兼容的宿主协议');if(offer.shape!==active.shape)throw Error('初始化或根对象结构改变；没有对应迁移计划');
      const changeGame=offer.hash!==active.hash;
      if(!changeGame&&offer.paintHash===active.paintHash){
        before=vm.frame(lane);listenerTx=owned.prepare(offer.bindings);listenerTx.commit();active=offer;edition++;installed=true;
        receipt('direct',offer,'仅提交宿主监听；玩法、画面和计时器均保持原样',before,before,listenerTx.delta);return;
      }
      fresh=vm.newPainter(offer.paintSource);
      // A new painter never sees live JS references; check a fresh round as well as the projected live round.
      shadow=await createEngine(wasm,modules(offer.source));const sample=shadow.open('probe:scene-v1');stage(fresh,offer,shadow.frame(sample));shadow.key(sample,'right');shadow.tick(sample);shadow.tick(sample);stage(fresh,offer,shadow.frame(sample));
      // From here through installation there is no await: input, timers, SSE and browser painting cannot interleave.
      before=vm.frame(lane);const rev=vm.revision();let kind='paint';
      listenerTx=owned.prepare(offer.bindings);
      if(changeGame){let target=catalog.get(offer.hash);if(target===undefined){target=vm.candidate(offer.source);catalog.set(offer.hash,target)}kind=vm.compatible(target)?'direct':'migrated';detail=vm.prepare(rev,target,[{points:null,shield:null}]);prepared=true;next=shadow.projectView(sample,vm.preparedViewData(lane));}
      else{next=before;detail='游戏 VM、输入和步进均未替换'}
      stage(fresh,offer,next); // Validate and paint all commands offscreen before touching the live board.
      if(changeGame){vm.commit(rev);prepared=false;}listenerTx.commit();const previous=painter;painter=fresh;fresh=null;active=offer;edition++;installed=true;fault=false;
      canvas.present();previous.close();hud(next);receipt(kind,offer,detail+'；画法和宿主监听已提交',before,next,listenerTx.delta);
    }catch(e){if(!installed)listenerTx?.abort();if(prepared)vm.abort();if(installed){freeze(e)}else{const f=before??vm.frame(lane);receipt('retained',offer,String(e.message||e),f,f)}}
    finally{fresh?.close();shadow?.close();busy=false;$('wrap').disabled=!/const wrapWalls = (true|false);/.test(active.source)}
  }
  function enqueue(o){tail=tail.then(()=>apply(o));return tail}
  $('wrap').onclick=async()=>{const base=active,source=base.source.replace(/const wrapWalls = (true|false);/,(_,s)=>'const wrapWalls = '+(s==='false')+';');const h=await hash(source),bundle=await hash([h,base.paintHash,base.listenerHash].join(':'));if(base===active)await enqueue({...base,source,hash:h,bundle});board.focus()};
  refresh();const firstListeners=owned.prepare(first.bindings);firstListeners.commit();board.focus();receipt('boot',first,'首次开局',null,frame,firstListeners.delta);
  const stream=new EventSource('/host-events');stream.onopen=()=>{$('network').textContent='玩法 / 画法 / 监听已连接';$('signal').className='up'};stream.onerror=()=>{$('network').textContent='重连中 · 可继续玩';$('signal').className=''};
  $('trial-change').hidden=!trial;$('trial-change').onclick=async()=>{if(!pendingTrial)return;const o=pendingTrial;trial=false;$('trial-change').disabled=true;await enqueue(o);$('trial-change').hidden=true;board.focus()};
  stream.onmessage=e=>{const o=JSON.parse(e.data);if(o.seq===seq&&o.bundle===seen)return;seq=o.seq;seen=o.bundle;if(trial){pendingTrial=o;$('trial-change').disabled=false;$('notice').textContent='验收模式：现在是单果旧版。开局后点击按钮，将玩法和画法一起换成当前磁盘版本。';return}void enqueue(o)};
  window.orchard={inspect:()=>({frame:vm.frame(lane),edition,revision:vm.revision(),mounts:vm.starts(),sameCallbacks:vm.same(lane),sameBody:vm.rootIdentity(lane),applied:active.hash,paint:active.paintHash,listeners:owned.inspect(),listenerHash:active.listenerHash,bundle:active.bundle,reports:structuredClone(reports)})};
  window.addEventListener('pagehide',e=>{if(!e.persisted){stream.close();owned.close()} });
})().catch(e=>{document.getElementById('notice').textContent='启动失败：'+e.message;document.getElementById('tip').textContent=e.message});
