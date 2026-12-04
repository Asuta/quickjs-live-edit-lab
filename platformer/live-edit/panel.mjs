import {examples} from '/edit-examples.mjs';
const $=id=>document.getElementById(id), initial=new URL(location.href).searchParams.get('session');
let generation,scope,prepared,last,busy=false;
function locks(){for(const id of ['refresh','sessions','inspect','fill','recipe','spec','preview','apply','lookup'])$(id).disabled=busy;
  $('inspect').disabled||=!$('sessions').value;$('preview').disabled||=!scope;$('apply').disabled||=!prepared;$('lookup').disabled||=!last;}
function serialized(fn){return async()=>{if(busy)return;busy=true;locks();try{await fn();}catch(e){$('note').textContent=e.message;}finally{busy=false;locks();}};}
async function api(path,data){const req={headers:{'X-Scene-Edit':'1'},signal:AbortSignal.timeout(6000)};
  if(data){req.method='POST';req.headers['Content-Type']='application/json';req.body=JSON.stringify(data);}
  const res=await fetch(path,req),v=await res.json();if(!res.ok)throw Error(v.error??res.status);return v;}
function invalidate(){prepared=null;locks();}
async function list(){const prev=$('sessions').value||initial;const v=await api('/edit/sessions');generation=v.generation;
  $('sessions').replaceChildren(...v.sessions.map(({session})=>new Option(session,session)));
  if(v.sessions.some(x=>x.session===prev))$('sessions').value=prev;scope=prepared=null;$('scene').textContent='请选择并读取当前局';}
async function lookup(){const path=`/edit/result?generation=${last.generation}&id=${last.id}`;return api(path);}
async function issue(kind,payload={}){
  const q={...payload,kind,id:crypto.randomUUID(),generation,session:$('sessions').value};last={id:q.id,generation};
  $('note').textContent='指令 '+q.id+' · 等待现场';const acceptance=await api('/edit/request',q);let result=acceptance;
  const until=Date.now()+6200;while(result.status==='sent'&&Date.now()<until){await new Promise(r=>setTimeout(r,160));result=await lookup();}
  show(result);if(!result.receipt)throw Error('未收到执行回执。请查询上次指令，不要重新执行。');
  if(['retained','unknown'].includes(result.status))throw Error(`${result.status}：${result.receipt.reason}`);
  return result.receipt;
}
function show(r){$('note').textContent=`${r.id} · ${r.status}`;$('result').textContent=JSON.stringify(r.receipt??r,null,2);}
$('refresh').onclick=serialized(list);$('sessions').onchange=()=>{scope=prepared=null;$('scene').textContent='请重新读取现场';locks();};
$('inspect').onclick=serialized(async()=>{scope=prepared=null;const r=await issue('inspect');scope={round:r.round,bundle:r.bundle};
  $('scene').textContent=`第 ${r.round} 局 · ${r.scene.phase} · ${r.bundle}\n`+r.scene.objects.map(o=>`${o.id}  ${o.type}  (${o.x.toFixed(1)}, ${o.y.toFixed(1)})${o.type==='foe'?o.alive?'  巡逻':'  已倒地':''}`).join('\n');});
function fill(){invalidate();$('spec').value=JSON.stringify(examples[$('recipe').value],null,2);}
$('fill').onclick=fill;$('spec').oninput=invalidate;
$('preview').onclick=serialized(async()=>{prepared=null;const spec=JSON.parse($('spec').value);const r=await issue('preview',{ops:spec.ops,plan:spec.plan,...scope});prepared={ops:r.ops,expectEpoch:r.epoch,...scope};});
$('apply').onclick=serialized(async()=>{const spec=prepared;prepared=null;await issue('apply',spec);});
$('lookup').onclick=serialized(async()=>show(await lookup()));fill();void serialized(list)();
