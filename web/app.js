(async()=>{
  'use strict'; const el=id=>document.getElementById(id); const note=s=>{el('log').textContent=s+'\n'+el('log').textContent};
  const mod=await WebAssembly.compile(Uint8Array.from(atob(WASM),x=>x.charCodeAt(0)));
  let ex; const mem=()=>new DataView(ex.memory.buffer); const api={
    clock_time_get(clock,prec,out){mem().setBigUint64(out,BigInt(Math.trunc((clock===0?Date.now():performance.now())*1e6)),true);return 0},
    random_get(p,n){const b=new Uint8Array(ex.memory.buffer,p,n); for(let i=0;i<n;i+=65536)crypto.getRandomValues(b.subarray(i,i+65536));return 0},
    fd_write(fd,iov,n,out){let total=0;for(let i=0;i<n;i++)total+=mem().getUint32(iov+i*8+4,true);mem().setUint32(out,total,true);return 0},
    environ_sizes_get(c,n){mem().setUint32(c,0,true);mem().setUint32(n,0,true);return 0},environ_get(){return 0},
    fd_close(){return 8}, fd_seek(){return 8}, fd_fdstat_get(){return 8},proc_exit(code){throw Error('WASI exit '+code)},sched_yield(){return 0}
  };
  ex=(await WebAssembly.instantiate(mod,{wasi_snapshot_preview1:api})).exports;ex._initialize();
  const enc=new TextEncoder(),dec=new TextDecoder();function withString(text,fn){const b=enc.encode(text+'\0'),p=ex.malloc(b.length);if(!p)throw Error('WASM allocation failed');try{new Uint8Array(ex.memory.buffer,p,b.length).set(b);return fn(p)}finally{ex.free(p)}}
  function text(p){const b=new Uint8Array(ex.memory.buffer);return dec.decode(b.subarray(p,b.indexOf(0,p)))}
  const start=withString(SOURCES[0],ex.boot);if(start!==0)throw Error('boot '+start+' '+text(ex.lab_error()));
  let version=1, running=false, armedId=null;const ls=[];
  function snap(i){return JSON.parse(text(ex.snapshot(i)))}
  function paint(l){const s=snap(l.id),g=l.canvas.getContext('2d');g.fillStyle='#14242b';g.fillRect(0,0,300,64);for(let x=0;x<6;x++){g.fillStyle=s.head===x?(s.alive?'#fee096':'#fc8879'):s.tail===x?'#abca95':x===3&&s.score===0?'#66d694':'#2b4146';g.fillRect(4+x*50,12,42,42)}l.label.textContent=`位置 ${s.head} / 得分 ${s.score} / 已走 ${s.steps} 步 / 次数 ${s.passes??'未设置'} / ${s.alive?'存活':'撞墙'}`}
  function add(){const label=String.fromCharCode(65+ls.length),id=withString(label,ex.open_game);if(id<0)throw Error('无法开局 '+id);const d=document.createElement('section');d.className='lane';d.innerHTML='<small></small><canvas width="300" height="64"></canvas><div></div>';d.firstChild.textContent='棋盘 '+label;el('lanes').append(d);const l={id,canvas:d.children[1],label:d.children[2]};ls.push(l);paint(l);return id}
  // Each browser callback is a one-time native-to-guest bridge, not a mutable dispatch table.
  // On the C side advance() always calls the exact JSValue captured when the lane was opened.
  const scheduled=[];function register(id){const callback=()=>{if(ex.advance(id)!==0)throw Error(text(ex.lab_error()));paint(ls[id])};scheduled[id]=callback;setInterval(()=>{if(running&&(armedId===null||armedId===id))callback()},200)}
  function open(){const id=add();register(id);return id}open();open();
  function edit(index){const code=withString(SOURCES[index],ex.patch_game);if(code===0){version=index+1;ls.forEach(paint)}note(`申请版本 ${index+1} → ${code===0?'已应用':code===2?'拒绝：布局不兼容':code===1?'拒绝：函数执行中':'编译错误：'+text(ex.lab_error())}`);sync();return code}
  function give(id,expected,value){const rc=ex.grant(id,expected,value);note(`局 ${id===0?'A':id}：次数 ${expected<0?'未设置':expected} → ${value}，${rc===0?'已写入':'前置条件不符，未写入'}`);paint(ls[id]);return rc}
  function sync(){el('summary').textContent=`QuickJS 当前版本 ${version} · ${running?'计时器运行':'计时器暂停'}`;el('wrap').disabled=version!==1;el('budget').disabled=version!==2;el('grant').disabled=version!==3;el('reject').disabled=version!==3}
  el('step').onclick=()=>{scheduled.forEach(f=>f())};el('play').onclick=()=>{armedId=null;running=!running;sync()};el('wrap').onclick=()=>edit(1);el('budget').onclick=()=>edit(2);el('reject').onclick=()=>edit(3);el('grant').onclick=()=>give(0,-1,1);el('fresh').onclick=()=>open();
  el('author').onchange=async e=>{try{const f=e.target.files[0];if(!f)return;if(f.size>65536)throw Error('超过本实验 64 KiB 源码限制');const rc=withString(await f.text(),ex.patch_game);if(rc===0){version='自选源码';ls.forEach(paint);sync()}note(`本地源码 ${f.name}：${rc===0?'已应用':rc===2?'布局不兼容，保留旧局':rc===1?'当前正在执行':'编译失败'}`)}catch(err){note(String(err))}finally{e.target.value=''}};
  window.lab={snap,open,edit,give,same:id=>!!ex.same_callback(id),canvas:id=>ls[id].canvas,callback:id=>scheduled[id],step:id=>scheduled[id](),timer(on,id=null){running=on;armedId=id;sync()},badSyntax:()=>withString('export function }',ex.patch_game),version:()=>version};sync();note('已就绪，两局分别持有旧 tick 与独立的私有步数。');
})().catch(e=>{document.getElementById('summary').textContent='初始化失败：'+e.message;window.labError=String(e);console.error(e)});
