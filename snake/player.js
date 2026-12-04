import {guest} from '/guest.js';
const $=id=>document.getElementById(id), field=$('field'), ctx=field.getContext('2d');
const pageId=crypto.randomUUID();let vm,applied='',attempted='',state,lastStep=0,best=0;try{best=Number(localStorage.getItem('qjs-snake-best'))||0}catch{}
function draw(){
  const {body,side,dir,food}=state, u=field.width/side;
  ctx.fillStyle='#182922';ctx.fillRect(0,0,field.width,field.height);
  ctx.fillStyle='#35473b';for(let y=0;y<side;y++)for(let x=0;x<side;x++)ctx.fillRect((x+.5)*u-1,(y+.5)*u-1,2,2);
  if(food>=0){const x=(food%side+.5)*u,y=(Math.floor(food/side)+.5)*u;ctx.fillStyle=state.fruitColor;ctx.beginPath();ctx.arc(x,y+2,u*.30,0,2*Math.PI);ctx.fill();ctx.fillStyle='#c1eb9e';ctx.beginPath();ctx.ellipse(x+4,y-u*.25,5,2.5,-.6,0,2*Math.PI);ctx.fill()}
  for(let i=body.length-1;i>=0;i--){const x=body[i]%side*u,y=Math.floor(body[i]/side)*u;ctx.fillStyle=i===0?state.headColor:state.snakeColor;ctx.beginPath();ctx.roundRect(x+2,y+2,u-4,u-4,i===0?8:5);ctx.fill();if(!i){const dx=[0,1,0,-1][dir],dy=[-1,0,1,0][dir];ctx.fillStyle='#243324';for(const sign of [-1,1]){ctx.beginPath();ctx.arc(x+u*(.5+.19*dx+.18*dy*sign),y+u*(.5+.19*dy+.18*dx*sign),u*.065,0,2*Math.PI);ctx.fill()}}}
  // Guest supplies board decals. Draw above the releasing tail, but below fruit/head.
  ctx.save();ctx.textAlign='center';ctx.textBaseline='middle';ctx.font=`${Math.round(u*.74)}px "Segoe UI Emoji","Apple Color Emoji",sans-serif`;
  for(const {glyph,cells} of state.decals??[])for(const cell of cells){if(cell===food||body.indexOf(cell)>=0&&cell!==body[body.length-1])continue;ctx.fillText(glyph,(cell%side+.5)*u,(Math.floor(cell/side)+.52)*u)}
  ctx.restore();
}
function render(){state=vm.view();draw();field.dataset.steps=state.steps;field.dataset.head=state.body[0];field.dataset.length=state.body.length;field.dataset.status=state.status;
  $('score').textContent=state.score;if(state.score>best){best=state.score;try{localStorage.setItem('qjs-snake-best',String(best))}catch{}}$('best').textContent=best;
  const titles={ready:['准备就绪','向果实出发','开始游戏'],paused:['已暂停','当前进度已保留','继续游戏'],lost:['游戏结束',state.message,'再玩一局'],won:['挑战完成',state.message,'再玩一局']};const info=titles[state.status];$('overlay').hidden=!info;if(info){$('tag').textContent=info[0];$('message').textContent=info[1];$('launch').textContent=info[2]}$('toggle').textContent=info?info[2]:'暂停';$('meta').textContent=`${state.side} × ${state.side}  ·  长度 ${state.body.length}`;
}
function act(a){if(!applied)return;const before=state.status;vm.input(a);render();if(before!==state.status||a==='reset')lastStep=performance.now()}
function toggle(){if(state?.status==='lost'||state?.status==='won')act('reset');act('toggle')}
$('launch').onclick=toggle;$('toggle').onclick=toggle;$('reset').onclick=()=>act('reset');document.querySelectorAll('[data-dir]').forEach(b=>b.onclick=()=>act(b.dataset.dir));
const keys={ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right',w:'up',a:'left',s:'down',d:'right'};
window.addEventListener('keydown',e=>{if(e.ctrlKey||e.metaKey||e.altKey||e.isComposing||e.target?.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName))return;const key=e.key.toLowerCase();const a=keys[e.key]||keys[key];if(a){e.preventDefault();if(!e.repeat)act(a)}else if(e.code==='Space'){e.preventDefault();if(!e.repeat)toggle()}else if(/^[a-z]$/.test(key)&&!e.repeat){act('key:'+key)}});
let touch;field.addEventListener('pointerdown',e=>{touch=[e.clientX,e.clientY];field.setPointerCapture(e.pointerId)});field.addEventListener('pointerup',e=>{if(!touch)return;const x=e.clientX-touch[0],y=e.clientY-touch[1];touch=null;if(Math.max(Math.abs(x),Math.abs(y))>12)act(Math.abs(x)>Math.abs(y)?(x>0?'right':'left'):(y>0?'down':'up'))});field.addEventListener('pointercancel',()=>touch=null);
document.addEventListener('visibilitychange',()=>{if(document.hidden&&state?.status==='running')act('pause')});
function frame(now){if(state?.status==='running'&&now-lastStep>=Math.max(45,Math.min(1200,state.paceMs||210))){vm.tick();render();lastStep=now}requestAnimationFrame(frame)}
function record(packet,result,detail=''){const fields={id:pageId,offered:packet.rev,applied,result,detail,score:state?.score??0,steps:state?.steps??0,sameTick:applied?vm.same():false};fetch('/ack',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(fields)}).catch(()=>{})}
try{
  vm=await guest();const events=new EventSource('/events?id='+pageId);events.onopen=()=>{$('linkState').textContent='● 现场已连接'};events.onerror=()=>{$('linkState').textContent='○ 正在重连'};
  events.addEventListener('theme',e=>{$('theme').href='/style.css?v='+encodeURIComponent(e.data)});
  events.onmessage=e=>{const packet=JSON.parse(e.data);if(packet.rev===attempted)return;attempted=packet.rev;try{
    if(!applied){vm.boot(packet.source);applied=packet.rev;render();for(const id of ['toggle','launch','reset'])$(id).disabled=false;$('receipt').textContent='玩法已载入 · '+applied;record(packet,'loaded');requestAnimationFrame(frame);return}
    if(packet.rev===applied){$('receipt').textContent='当前局已是此版本 · '+applied;record(packet,'unchanged');return}
    const rc=vm.patch(packet.source);if(rc!==0){const why=rc===2?'闭包布局不兼容':rc===1?'函数正在执行':vm.error().slice(0,160);$('receipt').textContent='未应用：'+why+'；当前局继续旧版 '+applied;record(packet,'retained',why);return}
    applied=packet.rev;render();$('receipt').textContent='已原地更新 · '+applied+' · 当前局保留';record(packet,'applied');
  }catch(err){$('receipt').textContent='载入失败：'+err.message;record(packet,'error',String(err.message).slice(0,160))}};
}catch(err){$('receipt').textContent='启动失败：'+err.message;$('linkState').textContent='引擎未启动'}
