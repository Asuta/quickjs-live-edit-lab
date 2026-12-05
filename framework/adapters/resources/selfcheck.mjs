import assert from 'node:assert/strict';
import {createResourceOwner,createResourceHandoff,remainingTime} from './handoff.mjs';
import {createTargetListeners,declareResources} from './declarations.mjs';
let now=0,seq=0,revision=1,epoch=0,fail=false,pulses=0,events=0,deliveries=0,inPrepare=false;
const handles=new Map(),clock={now:()=>now,set(fn,delay){handles.set(++seq,{fn,at:now+delay});return seq;},clear:id=>handles.delete(id)};
const targets={a:new EventTarget(),b:new EventTarget()}, handlers={update:()=>events++};
const listener=createTargetListeners({targets,handlers,allow:r=>r.type==='change'});
const nodes=[],ctx={state:'running',destination:{},createGain(){const n={gain:{value:1},connect(){this.connected=true;},disconnect(){this.connected=false;}};nodes.push(n);return n;}};
const owner=createResourceOwner({revision:()=>revision,onTimer:()=>pulses++,clock,audio:()=>ctx,listenerHost:listener,validateListeners:listener.validate});
const tx=createResourceHandoff({owners:[owner],revision:()=>revision,epoch:()=>epoch,prepare(){inPrepare=true;},abort(){inPrepare=false;},commit(){assert(inPrepare);if(fail)throw Error('pre-write fault');revision++;inPrepare=false;}});
const spec=(target,period,gain)=>declareResources(api=>{api.listen(target,'change','update');api.period(period);if(gain)api.silentGain();});
const data=(spec,pending)=>({specs:[spec],timer:'keep-fraction',pending,plan:{}});
function preview(s,p){const r=tx.preview(data(s,p));assert.equal(r.status,'prepared',JSON.stringify(r));return r.ticket;}
function apply(s,p){const r=tx.apply(preview(s,p));assert.equal(r.status,'committed',JSON.stringify(r));}
function pending(){let resolve;const task=owner.start(()=>new Promise(res=>{resolve=res;}),()=>deliveries++);return {...task,resolve};}
const first=spec('a',100,false),next=spec('b',200,true);
try {
  apply(first,'finish');owner.arm(100);const oldHandle=seq,oldCallback=handles.get(oldHandle).fn;now=30;
  const oldTask=pending(),stale=preview(next,'cancel');epoch++;assert.equal(tx.apply(stale).status,'retained');
  const rejected=preview(next,'cancel');fail=true;assert.equal(tx.apply(rejected).status,'retained');fail=false;
  assert.equal(tx.apply(rejected).status,'retained');assert.equal(inPrepare,false);assert.equal(handles.size,1);assert(handles.has(oldHandle));assert.equal(handles.get(oldHandle).at,100);
  assert.equal(nodes[0].connected,false);targets.a.dispatchEvent(new Event('change'));targets.b.dispatchEvent(new Event('change'));assert.equal(events,1);assert.equal(owner.inspect().pending.length,1);
  apply(next,'discard');assert.equal(handles.size,1);assert.equal(handles.has(oldHandle),false);assert.equal(handles.get(seq).at,170);oldCallback();assert.equal(pulses,0);assert.equal(nodes.at(-1).connected,true);
  targets.a.dispatchEvent(new Event('change'));assert.equal(events,1);targets.b.dispatchEvent(new Event('change'));assert.equal(events,2);
  const finished=pending();apply(next,'finish');finished.resolve(1);oldTask.resolve(2);assert.equal((await finished.completed).status,'delivered');assert.equal((await oldTask.completed).status,'discarded');assert.equal(deliveries,1);
  const cancelled=pending();apply(first,'cancel');assert.equal((await cancelled.completed).status,'cancelled');cancelled.resolve(3);assert.equal(deliveries,1);assert.equal(nodes.at(-1).connected,false);
  assert.equal(remainingTime('restart',100,70,200),200);assert.equal(remainingTime('keep-remaining',100,70,200),70);
} finally {await owner.close();}
assert.equal(handles.size,0);targets.a.dispatchEvent(new Event('change'));assert.equal(events,2);
// A foreign registration after an owned listener is order-sensitive. Never remove/re-add
// the old listener on prepare: doing so lets the foreign listener run before stopImmediatePropagation.
{
  const trace=[],a=new EventTarget(),b=new EventTarget();let fault=false,adds=0,removes=0;
  class FaultTarget extends EventTarget {
    addEventListener(...args){super.addEventListener(...args);adds++;if(fault)throw Error('bind fault');}
    removeEventListener(...args){super.removeEventListener(...args);removes++;}
  }
  const c=new FaultTarget(),r=(target,action)=>({target,type:'change',action});
  function first(e){trace.push(this===a && e.currentTarget===this?'first':'wrong target');e.stopImmediatePropagation();}
  function shared(e){trace.push(this===b && e.type==='change'?'shared':'wrong receiver');}
  const host=createTargetListeners({targets:{a,b,c},handlers:{first,other:shared,alias:shared},allow:()=>true});
  function observed(target){trace.length=0;target.dispatchEvent(new Event('change'));return [...trace];}
  host.prepare([r('a','first')]).commit();a.addEventListener('change',()=>trace.push('after'));
  try {
    const moved=host.prepare([r('b','first')]);assert.deepEqual(observed(a),['first']);assert.deepEqual(observed(b),[]);
    moved.abort();assert.deepEqual(observed(a),['first']);assert.deepEqual(observed(b),[]);
    fault=true;assert.throws(()=>host.prepare([r('b','first'),r('c','other')]),/bind fault/);assert.equal(adds,removes);
    assert.deepEqual(observed(a),['first']);assert.deepEqual(observed(b),[]);assert.deepEqual(observed(c),[]);
    // Two independent actions and an unowned direct registration share the very same function.
    host.prepare([r('b','other')]).commit();b.addEventListener('change',()=>trace.push('middle'));b.addEventListener('change',shared);
    host.prepare([r('b','other'),r('b','alias')]).commit();assert.deepEqual(observed(b),['shared','middle','shared','shared']);
    host.prepare([r('b','alias')]).commit();assert.deepEqual(observed(b),['middle','shared','shared']);assert.deepEqual(observed(a),['after']);
  } finally {host.close();}
  assert.deepEqual(observed(b),['middle','shared']);
}
// A preview always drops the candidate, even when prepare throws. Cleanup failure
// leaves native state uncertain, invalidates the earlier ticket, and never masks the cause.
{
  let prepareFault=false,abortFault=false,prepareCount=0,abortCount=0;
  const previewOwner=createResourceOwner({revision:()=>1});
  const probe=createResourceHandoff({owners:[previewOwner],revision:()=>1,epoch:()=>0,
    prepare(){prepareCount++;if(prepareFault)throw Error('prepare diagnostic');},
    abort(){abortCount++;if(abortFault)throw Error('abort diagnostic');},commit(){assert.fail('no valid ticket');}});
  const input=data({period:100,events:[],gain:false},'discard');
  try {
    for (const [p,a,wanted] of [
      [true,false,{status:'retained',stage:'native.preflight',reason:'prepare diagnostic'}],
      [false,true,{status:'unknown',stage:'native.abort',reason:'abort diagnostic'}],
      [true,true,{status:'unknown',stage:'native.abort',reason:'prepare diagnostic; abort diagnostic'}],
    ]) {
      prepareFault=false;abortFault=false;const prior=probe.preview(input);assert.equal(prior.status,'prepared');
      prepareFault=p;abortFault=a;assert.deepEqual(probe.preview(input),wanted);assert.equal(probe.apply(prior.ticket).stage,'ticket');
    }
    assert.equal(prepareCount,6);assert.equal(abortCount,6);
  } finally {await previewOwner.close();}
}
console.log('resources: preview prepare/abort failures, stale/consumed tickets, exact timer rollback, native listener order, dormant additions, aliased callbacks, silent gain, discard/finish/cancel: OK');
