// One resource owner per live lane. Nothing registers itself at module import time.
const stage = Symbol('stage'), adopt = Symbol('adopt');
const need = (v,m) => { if (!v) throw Error(m); };
const sync = v => { need(!v || typeof v.then !== 'function','事务 hook 不得异步'); return v; };
const ms = n => need(Number.isSafeInteger(n) && n > 0 && n <= 0x7fffffff,'计时周期无效');
const errorText = e => String(e?.message ?? e);
function runAll(fns) {
  const problems = [];
  for (const fn of fns) { try { sync(fn()); } catch (e) { problems.push(errorText(e)); } }
  return problems;
}
export function remainingTime(policy,oldPeriod,remaining,newPeriod) {
  ms(oldPeriod); ms(newPeriod); need(Number.isFinite(remaining),'剩余时间无效'); const left = Math.max(0,remaining);
  if (policy === 'restart') return newPeriod;
  if (policy === 'keep-remaining') return left;
  if (policy === 'keep-fraction') return newPeriod * Math.min(1,left / oldPeriod);
  throw Error('未知 timer 策略');
}
const browserClock = {now:()=>performance.now(), set:(fn,ms)=>setTimeout(fn,ms), clear:id=>clearTimeout(id)};

/** Inject a dedicated listenerHost (prepare/commit/abort/close) and its pure declaration
 * validator if using events. Do not share ownership of an independently published list. */
export function createResourceOwner({revision,onTimer,clock = browserClock,audio = () => null,listenerHost,validateListeners,attachment} = {}) {
  need(typeof revision === 'function','需要当前版本读取器');
  if (listenerHost) need(typeof validateListeners === 'function','需要监听清单验证器');
  let timer = null, gain = null, node = null, closed = false, epoch = 0, sequence = 0;
  const tasks = new Map();
  function checkOpen() { need(!closed,'资源所有者已关闭'); }
  function validate(spec) {
    checkOpen(); need(spec && Object.keys(spec).every(k => ['period','gain','events','attachment'].includes(k)),'资源声明有未知字段');
    ms(spec.period); need(typeof spec.gain === 'boolean' && Array.isArray(spec.events),'资源声明不完整');
    if (listenerHost) sync(validateListeners(spec.events)); else need(!spec.events.length,'未接入监听能力');
    if (Object.hasOwn(spec,'attachment')) need(typeof spec.attachment === 'boolean','无效的附属节点声明');
    if (node || spec.attachment) {
      need(attachment?.parent?.isConnected && typeof attachment.create === 'function','缺少附属节点挂载能力');
      if (node) need(node.parentNode === attachment.parent,'已登记节点不再归此挂载点所有');
    }
    if (spec.gain) { const ctx = audio(); need(ctx && ctx.state !== 'closed' && typeof ctx.createGain === 'function','缺少已启用的音频上下文'); }
  }
  function schedule(period,remaining) {
    const fresh = {period, deadline:clock.now() + remaining, id:null};
    fresh.id = clock.set(() => {
      if (closed || timer !== fresh) return;
      timer = null; epoch++; onTimer();
    },Math.max(0,remaining));
    return fresh;
  }
  function arm(period) {
    checkOpen(); ms(period); need(typeof onTimer === 'function','未接入计时交付');
    const old = timer; timer = schedule(period,period); if (old) clock.clear(old.id); epoch++;
  }
  // The producer may ignore cancellation; its late value STILL cannot enter the live lane.
  function start(work,deliver) {
    checkOpen(); need(typeof work === 'function' && typeof deliver === 'function','需要任务体与同步交付函数');
    const t = {id:++sequence,accept:revision(),controller:new AbortController()}; tasks.set(t.id,t); epoch++;
    const cancelled = new Promise(resolve => t.controller.signal.addEventListener('abort',()=>resolve(null),{once:true}));
    let body; try { body = work(t.controller.signal); } catch(e) { body = Promise.reject(e); }
    const completed = Promise.race([body,cancelled]).then(value => {
      if (closed || t.controller.signal.aborted) return {status:'cancelled'};
      if (t.accept !== revision()) return {status:'discarded'};
      sync(deliver(value)); return {status:'delivered'};
    }).finally(() => { tasks.delete(t.id); epoch++; });
    t.completed = completed;
    return {id:t.id,completed,cancel:()=>t.controller.abort()};
  }
  function inspect() { return {epoch,closed,gain:!!gain,attachment:!!node,timer:timer && {period:timer.period,remaining:Math.max(0,timer.deadline-clock.now())},
    events:listenerHost?.inspect?.() ?? [], pending:[...tasks.values()].map(({id,accept})=>({id,accept}))}; }
  return {inspect,validate,arm,start,
    [stage](spec,policy,undo,after) {
      validate(spec);
      if (listenerHost) {
        const tx = sync(listenerHost.prepare(spec.events)); undo.push(()=>tx.abort()); after.push(()=>tx.commit());
      }
      if (spec.attachment && !node) {
        const fresh = sync(attachment.create()); need(fresh && !fresh.parentNode,'需要未挂载的新节点');
        undo.push(()=>{ node = null; fresh.remove(); }); attachment.parent.append(fresh); node = fresh;
      } else if (!spec.attachment && node) {
        const old = node, sibling = old.nextSibling; old.remove(); node = null;
        undo.push(()=>{ attachment.parent.insertBefore(old,sibling); node = old; });
      }
      if (spec.gain && !gain) {
        const ctx = audio(), fresh = ctx.createGain(); undo.push(()=>{ gain = null; fresh.disconnect(); });
        fresh.gain.value = 0; fresh.connect(ctx.destination); gain = fresh;
      } else if (!spec.gain && gain) {
        const old = gain; gain = null; undo.push(()=>{ gain = old; }); after.push(()=>old.disconnect());
      }
      if (timer && timer.period !== spec.period) {
        // Preserve the old handle AND deadline until native commit; no callback can interleave this turn.
        const old = timer, left = old.deadline-clock.now();
        const fresh = schedule(spec.period,remainingTime(policy,old.period,left,spec.period)); timer = fresh;
        undo.push(()=>{ timer = old; clock.clear(fresh.id); }); after.push(()=>clock.clear(old.id));
      }
    },
    [adopt](from,to,pending) {
      epoch++;
      for (const t of tasks.values()) {
        if (t.accept !== from) continue; // Never revive a previously discarded task.
        if (pending === 'finish') t.accept = to;
        else if (pending === 'cancel') t.controller.abort();
      }
    },
    async close() {
      if (closed) return; closed = true; epoch++;
      const active = [...tasks.values()];
      const errors = runAll([()=>listenerHost?.close(),()=>{ if(timer)clock.clear(timer.id);timer=null; },()=>{ gain?.disconnect();gain=null; },()=>{ node?.remove();node=null; },...active.map(t=>()=>t.controller.abort())]);
      await Promise.allSettled(active.map(t=>t.completed)); if(errors.length)throw Error(errors.join('; '));
    }};
}

/** Coordinate ALL participating lanes with an atomic native transaction. prepare(plan,from)
 * stages a candidate, abort() drops it, commit(from) either throws BEFORE writing or installs
 * a new, never-reused revision. epoch() changes on any relevant live scene mutation. */
export function createResourceHandoff({owners,revision,epoch,prepare,abort,commit}) {
  need(Array.isArray(owners) && owners.length && new Set(owners).size === owners.length,'需要不同的资源所有者');
  const lanes = [...owners]; let sequence = 0, ticket = null;
  const stamp = () => ({revision:revision(),epoch:epoch(),owners:lanes.map(o=>o.inspect().epoch)});
  const unchanged = s => {const x=stamp();return x.revision===s.revision && x.epoch===s.epoch && x.owners.every((n,i)=>n===s.owners[i]);};
  function preview(input) {
    ticket = null; let stage = 'resources.preflight';
    try {
      const data = structuredClone(input), {specs,timer,pending,plan} = data, stampBefore = stamp();
      need(['keep-fraction','keep-remaining','restart'].includes(timer) && ['discard','finish','cancel'].includes(pending),'资源迁移策略不完整');
      need(Array.isArray(specs) && specs.length === lanes.length,'每个局必须有独立资源声明'); lanes.forEach((o,i)=>o.validate(specs[i]));
      stage = 'native.preflight';
      const prepareErrors = runAll([()=>prepare(plan,stampBefore.revision)]);
      // A failing prepare may have left a candidate. Only successful abort proves retention.
      const abortErrors = runAll([abort]);
      if (abortErrors.length) return {status:'unknown',stage:'native.abort',reason:[...prepareErrors,...abortErrors].join('; ')};
      if (prepareErrors.length) return {status:'retained',stage,reason:prepareErrors[0]};
      need(unchanged(stampBefore),'预检期间现场已变化');
      ticket = {id:++sequence,data,stamp:stampBefore}; return {status:'prepared',ticket:ticket.id};
    } catch(e) { return {status:'retained',stage,reason:errorText(e)}; }
  }
  function apply(id) {
    if (!ticket || ticket.id !== id) return {status:'retained',stage:'ticket',reason:'票据不存在或已经使用'};
    const t = ticket; ticket = null; const {specs,plan,timer,pending} = t.data, from = t.stamp.revision;
    const undo = [], after = []; let prepared = false, phase = 'ticket';
    try {
      need(unchanged(t.stamp),'票据过期'); lanes.forEach((o,i)=>o.validate(specs[i]));
      phase = 'native.prepare'; prepared = true; sync(prepare(plan,from));
      phase = 'resources.stage'; lanes.forEach((o,i)=>o[stage](specs[i],timer,undo,after));
      phase = 'native.commit'; sync(commit(from));
    } catch(e) {
      const problems = runAll([...undo.reverse(), ...(prepared ? [abort] : [])]);
      return {status:problems.length ? 'unknown' : 'retained',stage:phase,reason:[errorText(e),...problems].join('; ')};
    }
    // Never report retained once native commit has returned. Try every cleanup/policy even on error.
    const problems = runAll([...after,()=>{
      const to = revision(); need(Number.isSafeInteger(to) && to > from,'提交后版本未前进');
      const failures = runAll(lanes.map(o=>()=>o[adopt](from,to,pending))); if(failures.length)throw Error(failures.join('; '));
    }]);
    return problems.length ? {status:'installed-error',stage:'resources.finalize',reason:problems.join('; ')} : {status:'committed',ticket:id};
  }
  return {preview,apply};
}
