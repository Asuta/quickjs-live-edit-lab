import {describeFrame,prepare,confirm} from '/edit-model.mjs';

export function attachEditor({session,vm,lane,activeBundle,enqueue,preview,render,freeze,available,board}){
  const key=crypto.randomUUID(), done=new Map();let generation=null,closed=false;
  const es=new EventSource(`/edit/events?session=${session}&key=${key}`);
  const led=document.getElementById('edit-state');
  function note(s){if(led)led.textContent=s;}
  async function ack(q,receipt){
    try{const res=await fetch('/edit/ack',{method:'POST',headers:{'Content-Type':'application/json','X-Scene-Edit':'1'},
      body:JSON.stringify({id:q.id,session,key,generation:q.generation,receipt}),signal:AbortSignal.timeout(5000)});
      if(!res.ok)throw Error(String(res.status));
    }catch{note('回执未送达；不要重发修改');}
  }
  function run(q){
    let entered=false;
    try{
      if(closed||generation!==q.generation||Date.now()>q.expires)throw Error('现场指令已过期');
      const f=vm.frame(lane);if(!f||f.editor?.version!==1)throw Error('当前玩法不支持现场编辑');
      const scope={session,round:f.round,bundle:activeBundle()},scene=describeFrame(f);
      if(q.kind==='inspect')return {status:'inspected',...scope,scene};
      if(!available())throw Error('游戏处于错误状态');
      if(q.round!==scope.round||q.bundle!==scope.bundle)throw Error('页面已重开或玩法已换版，保留原局');
      if(q.expectEpoch!==undefined&&q.expectEpoch!==f.editor.epoch)throw Error('预检之后有其他现场编辑，请重新预检');
      let ops=q.ops;
      if(typeof q.plan==='string'){
        // Use a disposable, interrupt-budgeted QuickJS realm with only JSON values. Never execute
        // developer source with browser eval, Node imports or references to the running game.
        const planner=vm.newPainter(`const plan=(\n${q.plan}\n);export function draw(snapshot){const ops=plan(snapshot);if(!Array.isArray(ops))throw Error('plan must return an ops array');return [ops];}`);
        try{[ops]=planner.draw(scene,{});}finally{planner.close();}
      }
      const plan=prepare(f,ops);
      if(new TextEncoder().encode(JSON.stringify(plan.projected)).length>54000)throw Error('编辑后超过现场帧容量');
      preview(plan.projected); // Validate offscreen before touching the VM. No await in this transaction.
      if(q.kind==='preview')return {status:'previewed',...scope,ops,epoch:f.editor.epoch,changes:plan.changes,typeChanges:plan.typeChanges};
      if(Date.now()>q.expires)throw Error('预检后指令已过期');
      entered=true;vm.key(lane,'@scene-edit/1 '+JSON.stringify(plan.write));
      const updated=vm.frame(lane),actual=confirm(updated,plan);
      const r={status:'applied',...scope,...actual};
      try{render(updated);}catch(e){r.presentationError=e.message;freeze(e);}
      return r;
    }catch(e){if(entered)freeze(e);return {status:entered?'unknown':'retained',session,reason:String(e.message??e)};}
  }
  es.onmessage=e=>{
    let q;try{q=JSON.parse(e.data);}catch{return;}
    if(q.kind==='hello'){generation=q.generation;note('一次性现场通道已连接');return;}
    if(!['inspect','preview','apply'].includes(q.kind)||q.session!==session||q.generation!==generation)return;
    enqueue(()=>{
      if(closed)return;
      const tag=q.generation+':'+q.id;
      if(done.has(tag)){const previous=done.get(tag);if(previous)void ack(q,previous);return;}
      if(done.size>=8192){void ack(q,{status:'retained',reason:'页面指令账本已满'});return;}
      done.set(tag,null);const r=run(q);done.set(tag,r);void ack(q,r);
      // The broker owns the long-term receipt. Keep tombstones, not thousands of full snapshots.
      if(done.size>48){const keys=[...done.keys()];done.set(keys[keys.length-49],null);}
      note({inspected:'已读取当前局',previewed:'预检通过 · 未改现场',applied:'现场操作已执行',retained:'保留原局',unknown:'结果不明 · 不要重发'}[r.status]);
    });
  };
  es.onerror=()=>note('现场通道正在重连');
  const link=document.getElementById('edit-link');if(link){link.hidden=false;link.href='/editor?session='+session;}
  return {close(){closed=true;es.close();done.clear();}};
}
