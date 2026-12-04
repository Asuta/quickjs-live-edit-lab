'use strict';
(async function startPlayer(){
  const $=id=>document.getElementById(id), board=$('board'), g=board.getContext('2d');
  const [wasm,first]=await Promise.all([fetch('/arcade.wasm').then(r=>r.arrayBuffer()),fetch('/boot').then(r=>r.json())]);
  const moduleFor=source=>[{file:'orchard.mjs',source,plainGame:true}];
  const vm=await createEngine(wasm,moduleFor(first.source));const lane=vm.open('orchard');
  const session=crypto.randomUUID(), catalog=new Map([[first.hash,0]]);let actual=first, disk=first, lastSeq=first.seq, timer=null, chain=Promise.resolve(), applying=false, best=0;
  try{best=Math.max(0,Number(localStorage.getItem('orchard-best'))||0)}catch{}
  let frame, reports=[];
  function apple(x,y,k){g.fillStyle='#ed805d';g.beginPath();g.ellipse(x+k*.39,y+k*.58,k*.24,k*.28,-.25,0,Math.PI*2);g.ellipse(x+k*.61,y+k*.58,k*.24,k*.28,.25,0,Math.PI*2);g.fill();g.fillStyle='#bcdb83';g.beginPath();g.ellipse(x+k*.57,y+k*.22,k*.18,k*.07,-.6,0,Math.PI*2);g.fill()}
  function render(){const f=frame=vm.frame(lane),k=board.width/f.width;g.fillStyle='#193d32';g.fillRect(0,0,board.width,board.height);
    for(let y=0;y<f.height;y++)for(let x=0;x<f.width;x++){g.fillStyle=(x+y)%2?'#214537':'#24483a';g.fillRect(x*k+1,y*k+1,k-2,k-2);g.fillStyle='#385a46';g.fillRect(x*k+k*.48,y*k+k*.48,2,2)}
    for(let i=f.body.length-1;i>=0;i--){const n=f.body[i],x=n%f.width*k,y=Math.floor(n/f.width)*k;g.fillStyle=i===0?'#e4ed9e':i%2?'#b3d878':'#9cc66e';g.beginPath();g.roundRect(x+1.5,y+1.5,k-3,k-3,i?5:8);g.fill();if(!i){const dx=[0,1,0,-1][f.direction],dy=[-1,0,1,0][f.direction];for(const s of [-1,1]){g.fillStyle='#1d3d30';g.beginPath();g.arc(x+k*(.5+dx*.22-dy*s*.19),y+k*(.5+dy*.22+dx*s*.19),k*.077,0,Math.PI*2);g.fill()}}}
    for(const cell of f.foods??(f.food>=0?[f.food]:[]))apple(cell%f.width*k,Math.floor(cell/f.width)*k,k);
    if(f.score>best){best=f.score;try{localStorage.setItem('orchard-best',String(best))}catch{}}
    for(const [id,v] of Object.entries({score:f.score,best,length:f.body.length,eaten:f.eaten,steps:f.steps,phase:{ready:'待出发',playing:'巡游中',paused:'已暂停',lost:'本局结束',won:'果园通关'}[f.phase]}))$(id).textContent=v;
    $('overlay').hidden=f.phase==='playing';$('title').textContent={ready:'准备出发',paused:'稍作休息',lost:'本局结束',won:'果园丰收'}[f.phase]||'';
    $('tip').textContent=f.reason?f.reason+' · '+f.score+' 分':f.phase==='paused'?'蛇身、果实和分数都留在这里。':'吃掉前方的红苹果，让蛇慢慢长大。';
    $('primary').textContent=f.phase==='paused'?'继续巡游 →':f.phase==='lost'||f.phase==='won'?'再玩一局 →':'开始游戏 →';$('primary').disabled=false;
    $('toggle').disabled=['won','lost'].includes(f.phase);$('toggle').textContent=f.phase==='playing'?'暂停游戏':f.phase==='paused'?'继续游戏':'开始游戏';$('reset').disabled=!['won','lost','paused'].includes(f.phase);
    if(f.phase!=='playing'){clearTimeout(timer);timer=null}else if(timer===null){timer=setTimeout(()=>{timer=null;vm.tick(lane);render()},f.speed)}
    const editable=/const wrapWalls = (true|false);/.test(actual.source);$('wrap').disabled=applying||!editable;$('wrap').textContent=/const wrapWalls = true;/.test(actual.source)?'关闭上下通道 →':'开启上下通道 →';
  }
  const key=action=>{vm.key(lane,action);render()};
  function begin(){if(['lost','won'].includes(frame.phase))key('restart');key('toggle');board.focus()}
  $('primary').onclick=begin;$('toggle').onclick=()=>{key('toggle');board.focus()};$('reset').onclick=()=>{key('restart');board.focus()};
  const keys={arrowup:'up',w:'up',arrowright:'right',d:'right',arrowdown:'down',s:'down',arrowleft:'left',a:'left'};
  document.addEventListener('keydown',e=>{if(e.repeat||e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return;const d=keys[e.key.toLowerCase()];if(d){e.preventDefault();key(d)}else if(e.code==='Space'&&(e.target===board||e.target===document.body)){e.preventDefault();key('toggle')}});
  for(const b of document.querySelectorAll('[data-dir]'))b.onclick=()=>{key(b.dataset.dir);board.focus()};
  let touch=null;board.onpointerdown=e=>{board.focus();touch=[e.clientX,e.clientY];board.setPointerCapture(e.pointerId)};board.onpointercancel=()=>touch=null;board.onpointerup=e=>{if(!touch)return;const dx=e.clientX-touch[0],dy=e.clientY-touch[1];touch=null;if(Math.max(Math.abs(dx),Math.abs(dy))>14)key(Math.abs(dx)>Math.abs(dy)?dx>0?'right':'left':dy>0?'down':'up')};
  function record(kind,offer,detail,before,after){const info=f=>f&&({phase:f.phase,round:f.round,steps:f.steps,score:f.score,length:f.body.length,head:f.body[0],food:f.food,foods:(f.foods??(f.food>=0?[f.food]:[])).slice(),body:f.body.slice(),turns:f.turns.slice()});const receipt={session,kind,offered:offer.hash,applied:actual.hash,revision:vm.revision(),mounts:vm.starts(),sameCallbacks:vm.same(lane),sameBody:vm.rootIdentity(lane),before:info(before),after:info(after),detail};reports.push(receipt);if(reports.length>20)reports.shift();$('notice').textContent=kind==='retained'?'保留旧局 · '+detail:kind==='boot'?'已接入本地源码监听。':'第 '+vm.revision()+' 版 · '+(kind==='direct'?'直接热换':'已迁移后热换')+'，继续本局。';$('receipt').textContent=JSON.stringify(receipt,null,2);void fetch('/receipt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(receipt)}).catch(()=>{});return receipt}
  async function probe(source){let check;try{check=await createEngine(wasm,moduleFor(source));const i=check.open('probe:food-list-v1');check.key(i,'toggle');check.tick(i);const f=check.frame(i);if(f.width!==18||f.height!==18||!Array.isArray(f.body)||!f.body.every(n=>Number.isInteger(n)&&n>=0&&n<324)||!Array.isArray(f.turns)||!Number.isFinite(f.speed)||f.speed<35||typeof f.score!=='number'||!['ready','playing','paused','lost','won'].includes(f.phase)||!check.rootIdentity(i))throw Error('绘制/时钟契约不兼容')}finally{check?.close()}}
  // Compilation/probe may yield. Capture the actual scene only after it finishes; native prepare+commit is one synchronous turn between ticks.
  async function apply(offer){if(offer.hash===actual.hash)return;applying=true;render();let before,committed=false;
    try{if(offer.error)throw Error(offer.error);if(offer.shape!==actual.shape)throw Error('初始化或根对象结构改变；没有对应迁移计划');
      let target=catalog.get(offer.hash);if(target===undefined){await probe(offer.source);target=vm.candidate(offer.source);catalog.set(offer.hash,target)}
      before=vm.frame(lane);const rev=vm.revision(), direct=vm.compatible(target),detail=vm.prepare(rev,target,[{points:null,shield:null}]);vm.commit(rev);committed=true;actual=offer;
      record(direct?'direct':'migrated',offer,detail,before,vm.frame(lane));
    }catch(e){if(!committed){vm.abort();const f=vm.frame(lane);record('retained',offer,String(e.message||e),before||f,f)}else{$('notice').textContent='新版本已提交，但读取回执失败：'+e.message}}
    finally{applying=false;render()}
  }
  function enqueue(offer){chain=chain.then(()=>apply(offer));return chain}
  $('wrap').onclick=async()=>{const base=actual;const source=base.source.replace(/const wrapWalls = (true|false);/,(_,s)=>'const wrapWalls = '+(s==='false')+';');const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(source)))).slice(0,8).map(x=>x.toString(16).padStart(2,'0')).join('');if(base===actual)await enqueue({...actual,source,hash});board.focus()};
  const stream=new EventSource('/updates');stream.onopen=()=>{$('network').textContent='源码已连接';$('signal').className='up'};stream.onerror=()=>{$('network').textContent='重连中 · 可继续玩';$('signal').className=''};stream.onmessage=e=>{const offer=JSON.parse(e.data);if(offer.seq===lastSeq&&offer.hash===disk.hash)return;lastSeq=offer.seq;disk=offer;void enqueue(offer)};
  render();board.focus();record('boot',first,'首次开局',null,frame);
  window.orchard={inspect:()=>({frame:vm.frame(lane),revision:vm.revision(),mounts:vm.starts(),sameCallbacks:vm.same(lane),sameBody:vm.rootIdentity(lane),applied:actual.hash,reports:structuredClone(reports)})};
  window.addEventListener('pagehide',()=>stream.close(),{once:true});
})().catch(e=>{document.getElementById('notice').textContent='启动失败：'+e.message;document.getElementById('tip').textContent=e.message});
