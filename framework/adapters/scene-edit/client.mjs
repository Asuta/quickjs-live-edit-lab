import {confirm,sync} from './model.mjs';
import {operationId} from './uuid.mjs';
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
const message = error => String(error?.message ?? error).slice(0,1024);
function need(ok, why) { if (!ok) throw Error(why); }

// Use the engine's budgeted painter realm as a one-shot JSON function. Not browser eval,
// Node import, or a general hostile-code sandbox. A plan cannot see the live lane.
export function runPlanner(vm, source, scene) {
  need(typeof source === 'string' && source.length && !source.includes('\0') && new TextEncoder().encode(source).length <= 8192,'脚本为空或超限');
  const planner = vm.newPainter(`const plan=(\n${source}\n);export function draw(snapshot){const ops=plan(snapshot);if(!Array.isArray(ops))throw Error('plan must return an ops array');return [ops];}`);
  try { return planner.draw(scene,{})[0]; } finally { planner.close(); }
}

// Transport-independent, synchronous transaction. Hooks are trusted local code, not input.
export function createExecutor({session,vm,readFrame,activeBundle,available,preview,render,freeze,adapter}) {
  for (const f of [readFrame,activeBundle,available,preview,render,freeze,adapter?.describe,adapter?.project,adapter?.commit,adapter?.model?.prepare])
    need(typeof f === 'function' && f.constructor.name !== 'AsyncFunction','现场适配器缺少同步 hook');
  function sample(frame) {
    const snapshot = sync(adapter.describe(frame));
    need(snapshot && Number.isSafeInteger(snapshot.round) && snapshot.round > 0 && Number.isSafeInteger(snapshot.epoch) && snapshot.epoch >= 0 && snapshot.scene,'现场未接入编辑协议');
    return snapshot;
  }
  function halt(e) { try { sync(freeze(e)); } catch {} }
  return function execute(q) {
    let entered = false;
    try {
      need(['inspect','apply','preview'].includes(q.kind) && q.session === session && Number.isFinite(q.expires) && Date.now() <= q.expires,'目标错误或指令已过期');
      const frame = sync(readFrame()), snapshot = sample(frame), {round,epoch,scene} = snapshot;
      const scope = {session,round,bundle:sync(activeBundle())};
      if (q.kind === 'inspect') { const r = {status:'inspected',...scope,epoch,scene}; need(bytes(r) <= 60000,'现场超过回执容量'); return r; }
      need(sync(available()),'现场不可写');
      need(round === q.round && scope.bundle === q.bundle,'页面已重开或玩法已换版');
      need(q.expectEpoch === undefined || q.expectEpoch === epoch,'其他编辑已发生，请重新预检');
      const ops = typeof q.plan === 'string' ? runPlanner(vm,q.plan,scene) : q.ops;
      const batch = sync(adapter.model.prepare(scene,ops));
      const {write,projected} = sync(adapter.project(frame,batch,snapshot));
      need(write !== undefined && bytes(projected) <= 54000,'投影超出现场帧容量或缺少写入计划');
      sync(preview(projected));
      const preflight = {status:'previewed',...scope,ops,epoch,changes:batch.changes,typeChanges:batch.typeChanges};
      need(bytes(preflight) <= 60000,'编辑超过回执容量');
      need(Date.now() <= q.expires,'预检后指令已过期');
      if (q.kind === 'preview') return preflight;
      entered = true; sync(adapter.commit(write,snapshot)); // No await until authoritative readback.
      const updated = sync(readFrame()), actual = confirm(sample(updated),snapshot,batch);
      const receipt = {status:'applied',...scope,...actual};
      try { sync(render(updated)); } catch (e) { receipt.presentationError = message(e); halt(e); }
      return receipt;
    } catch (e) { if (entered) halt(e); return {status:entered ? 'unknown' : 'retained',session,reason:message(e)}; }
  };
}

export function attachEditor(options) {
  const {session,enqueue,note = () => {}} = options, execute = createExecutor(options);
  const key = crypto.randomUUID(), done = new Map(); let generation = null, closed = false;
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
    if (q.kind === 'hello') { generation = q.generation; note('编辑通道已连接'); return; }
    if (!['inspect','preview','apply'].includes(q.kind) || q.session !== session || q.generation !== generation) return;
    q.id = operationId(q.id); if (!q.id) return;
    Promise.resolve(enqueue(() => {
      if (closed || generation !== q.generation) return;
      const tag = q.generation + ':' + q.id;
      if (done.has(tag)) { const previous = done.get(tag); if (previous) void ack(q,previous); return; }
      if (done.size >= 8192) { void ack(q,{status:'retained',reason:'页面指令账本已满'}); return; }
      done.set(tag,null); const result = execute(q); done.set(tag,result); void ack(q,result);
      if (done.size > 48) { const keys = [...done.keys()]; done.set(keys[keys.length-49],null); }
      note(result.status);
    })).catch(()=>{ if (!closed) note('调度未确认；查询原 UUID，不要重发'); });
  };
  es.onerror = () => note('编辑通道正在重连');
  return {close(){ closed = true; es.close(); done.clear(); }};
}
