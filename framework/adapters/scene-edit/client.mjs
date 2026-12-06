import {confirm,same,sync} from './model.mjs';
import {operationId} from './uuid.mjs';
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
const message = error => String(error?.message ?? error).slice(0,1024);
function need(ok, why) { if (!ok) throw Error(why); }
function jsonValue(value,stack=new Set()){
  if(value===null||typeof value==='string'||typeof value==='boolean')return true;
  if(typeof value==='number')return Number.isFinite(value);
  if(typeof value!=='object'||stack.has(value))return false;
  stack.add(value);
  try{
    if(Array.isArray(value)){
      if(Object.getPrototypeOf(value)!==Array.prototype||Reflect.ownKeys(value).length!==value.length+1)return false;
      for(let i=0;i<value.length;i++){
        const descriptor=Object.getOwnPropertyDescriptor(value,String(i));
        if(!descriptor?.enumerable||!Object.hasOwn(descriptor,'value')||!jsonValue(descriptor.value,stack))return false;
      }
      return true;
    }
    const proto=Object.getPrototypeOf(value);
    if(proto!==Object.prototype&&proto!==null)return false;
    for(const key of Reflect.ownKeys(value)){
      if(typeof key!=='string')return false;
      const descriptor=Object.getOwnPropertyDescriptor(value,key);
      if(!descriptor?.enumerable||!Object.hasOwn(descriptor,'value')||!jsonValue(descriptor.value,stack))return false;
    }
    return true;
  }catch{return false;}finally{stack.delete(value);}
}

// Use the engine's budgeted painter realm as a one-shot JSON function. Not browser eval,
// Node import, or a general hostile-code sandbox. A plan cannot see the live lane.
export function runPlanner(vm, source, scene) {
  need(typeof source === 'string' && source.length && !source.includes('\0') && new TextEncoder().encode(source).length <= 8192,'脚本为空或超限');
  const planner = vm.newPainter(`const plan=(\n${source}\n);export function draw(snapshot){const ops=plan(snapshot);if(!Array.isArray(ops))throw Error('plan must return an ops array');return [ops];}`);
  try { return planner.draw(scene,{})[0]; } finally { planner.close(); }
}

// A synchronous painter keeps the original same-turn API. Only a pending graphics
// preview yields; all authorization, commit and authoritative readback hooks stay synchronous.
export function createExecutor({session,vm,readFrame,activeBundle,available,preview,hold,render,freeze,adapter}) {
  need(typeof preview === 'function','现场适配器缺少预检 hook');
  for (const f of [readFrame,activeBundle,available,render,freeze,adapter?.describe,adapter?.project,adapter?.commit,adapter?.model?.prepare])
    need(typeof f === 'function' && f.constructor.name !== 'AsyncFunction','现场适配器缺少同步 hook');
  function sample(frame) {
    const snapshot = sync(adapter.describe(frame));
    need(snapshot && Number.isSafeInteger(snapshot.round) && snapshot.round > 0 && Number.isSafeInteger(snapshot.epoch) && snapshot.epoch >= 0 && snapshot.scene,'现场未接入编辑协议');
    return snapshot;
  }
  function prepare(frame,snapshot,ops) {
    const batch = sync(adapter.model.prepare(snapshot.scene,ops));
    const {write,projected} = sync(adapter.project(frame,batch,snapshot));
    need(jsonValue(write)&&jsonValue(projected)&&bytes(write)<=54000&&bytes(projected)<=54000,'写入计划和投影必须是有界 JSON 数据');
    // project() may reuse a mutable object. Keep the exact data checked in this turn,
    // not an alias whose contents can change before the second projection/comparison.
    return {batch,write:structuredClone(write),projected:structuredClone(projected)};
  }
  function halt(e) { try { sync(freeze(e)); } catch {} }
  return function execute(q,signal) {
    let entered = false;
    function failed(e) {
      if (entered) halt(e);
      return {status:entered ? 'unknown' : 'retained',session,reason:message(e)};
    }
    function checkTarget(snapshot,epoch) {
      signal?.throwIfAborted();
      need(sync(available()),'现场不可写');
      need(snapshot.round === q.round && sync(activeBundle()) === q.bundle,'页面已重开或玩法已换版');
      need(epoch === undefined || epoch === snapshot.epoch,'其他编辑已发生，请重新预检');
    }
    try {
      signal?.throwIfAborted();
      need(['inspect','apply','preview'].includes(q.kind) && q.session === session && Number.isFinite(q.expires) && Date.now() <= q.expires,'目标错误或指令已过期');
      const frame = sync(readFrame()), snapshot = sample(frame), {round,epoch,scene} = snapshot;
      const scope = {session,round,bundle:sync(activeBundle())};
      if (q.kind === 'inspect') { const r = {status:'inspected',...scope,epoch,scene}; need(bytes(r) <= 60000,'现场超过回执容量'); return r; }
      checkTarget(snapshot,q.expectEpoch);
      const ops = typeof q.plan === 'string' ? runPlanner(vm,q.plan,scene) : q.ops;
      const original = prepare(frame,snapshot,ops);
      const {changes,typeChanges} = original.batch;
      const preflight = {status:'previewed',...scope,ops,epoch,changes,typeChanges};
      need(bytes(preflight) <= 60000,'编辑超过回执容量');

      function finish(current,{write,batch}) {
        need(Date.now() <= q.expires,'预检后指令已过期');
        if (q.kind === 'preview') return preflight;
        entered = true; sync(adapter.commit(write,current)); // No await through readback and confirmation.
        const updated = sync(readFrame()), actual = confirm(sample(updated),current,batch);
        const receipt = {status:'applied',...scope,...actual};
        try { sync(render(updated)); } catch (e) { receipt.presentationError = message(e); halt(e); }
        return receipt;
      }
      const validation = preview(original.projected,signal);
      if (!validation || typeof validation.then !== 'function') return finish(snapshot,original);
      return Promise.resolve(validation).then(async () => {
        function resample(){
          signal?.throwIfAborted();
          need(sync(available()),'现场不可写');
          const f=sync(readFrame()),snap=sample(f);checkTarget(snap,epoch);
          // A script may depend on any exposed field, even one its chosen ops don't touch.
          if(typeof q.plan==='string')need(same(scene,snap.scene),'脚本依赖的现场已变化，请重新预检');
          const next=prepare(f,snap,ops);
          need(same(changes,next.batch.changes)&&same(typeChanges,next.batch.typeChanges)&&
            original.batch.draft.serial===next.batch.draft.serial&&same(original.write,next.write),
            '写入条件已变化，请重新预检');
          return [snap,next];
        }
        const [current,latest]=resample();
        if(same(original.projected,latest.projected))return finish(current,latest);
        need(typeof hold==='function','预检期间现场变化，请重新预检');
        const release=sync(hold());need(typeof release==='function','无法保持现场完成最终预检');
        try{
          const [,locked]=resample();
          await preview(locked.projected,signal);
          const [finalSnapshot,verified]=resample();
          need(same(locked.projected,verified.projected),'最终画面预检后现场再次变化，请重新预检');
          return finish(finalSnapshot,verified);
        }finally{release();}
      }).catch(failed);
    } catch (e) { return failed(e); }
  };
}

export function attachEditor(options) {
  const {session,enqueue,note = () => {}} = options, execute = createExecutor(options);
  const key = crypto.randomUUID(), done = new Map(); let generation = null, closed = false;
  let connection = new AbortController();
  const es = new EventSource(`/edit/events?session=${encodeURIComponent(session)}&key=${key}`);
  async function ack(q,receipt) {
    try {
      const r = await fetch('/edit/ack',{method:'POST',headers:{'Content-Type':'application/json','X-Scene-Edit':'1'},
        body:JSON.stringify({id:q.id,session,key,generation:q.generation,receipt}),signal:AbortSignal.timeout(5000)});
      if (!r.ok) throw Error(String(r.status));
    } catch { note('回执未送达；不要重发修改'); }
  }
  es.onmessage = e => {
    let q; try { q = JSON.parse(e.data); } catch { return; }
    if (closed) return;
    if (q.kind === 'hello') {
      if (generation !== q.generation) {
        connection.abort(Error('编辑服务已换代')); connection = new AbortController();
        generation = q.generation;
      }
      note('编辑通道已连接'); return;
    }
    if (!['inspect','preview','apply'].includes(q.kind) || q.session !== session || q.generation !== generation) return;
    q.id = operationId(q.id); if (!q.id) return;
    Promise.resolve(enqueue(async () => {
      if (closed || generation !== q.generation) return;
      const tag = q.generation + ':' + q.id;
      if (done.has(tag)) { const previous = done.get(tag); if (previous) void ack(q,previous); return; }
      if (done.size >= 8192) { void ack(q,{status:'retained',reason:'页面指令账本已满'}); return; }
      done.set(tag,null);
      const timeout=new AbortController(),signal=AbortSignal.any([timeout.signal,connection.signal]);
      const timer=setTimeout(()=>timeout.abort(Error('现场编辑指令已过期')),Math.max(0,q.expires-Date.now()));
      try{
        const pending = execute(q,signal);
        const result = pending?.then ? await pending : pending;
        if (!closed) done.set(tag,result);
        void ack(q,result);
        if (done.size > 48) { const keys = [...done.keys()]; done.set(keys[keys.length-49],null); }
        note(result.status);
      }finally{clearTimeout(timer);}
    })).catch(()=>{ if (!closed) note('调度未确认；查询原 UUID，不要重发'); });
  };
  es.onerror = () => note('编辑通道正在重连');
  return {close(){ closed = true; connection.abort(Error('编辑通道已关闭')); es.close(); done.clear(); }};
}
