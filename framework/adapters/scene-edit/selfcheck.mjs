// Numeric document fixture and in-memory transports. No service, real browser, or VM required.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {createEditBroker} from './broker.mjs';
import {createSceneModel} from './model.mjs';
import {attachEditor,createExecutor} from './client.mjs';
const session=randomUUID(), bundle='0123456789abcdef';
let live={round:1,epoch:3,value:20}, commits=0;
const model=createSceneModel({builtins:{dial:{fields:['value'],validate:r=>{assert(Number.isInteger(r.value)&&r.value>=0&&r.value<=100,'invalid dial value');}}}});
const adapter={model, describe:f=>({round:f.round,epoch:f.epoch,scene:{serial:0,types:[],objects:[{id:'gain',type:'dial',value:f.value}]}}),
  project(f,batch){assert(!batch.typeChanges.length);const write={value:batch.draft.objects[0].value};return {write,projected:{...f,...write,epoch:f.epoch+1}};},
  commit(write){live={...live,...write,epoch:live.epoch+1};commits++;}};
const options={session,readFrame:()=>structuredClone(live),activeBundle:()=>bundle,available:()=>true,preview:f=>assert(f.value>=0),render:()=>{},freeze:()=>{},adapter};
const execute=createExecutor(options);
const q={kind:'preview',session,round:1,bundle,expires:Date.now()+12000,ops:[{op:'set',id:'gain',expect:{value:20},fields:{value:30}}]};
const preview=execute(q);assert.equal(preview.status,'previewed');assert.equal(commits,0);assert.equal(live.value,20);
assert.equal(execute({...q,kind:'apply',ops:[...q.ops,{op:'set',id:'gain',fields:{value:150}}]}).status,'retained');assert.equal(commits,0);
assert.equal(execute({...q,kind:'apply',expires:0}).status,'retained');
const applied=execute({...q,kind:'apply',expectEpoch:preview.epoch,ops:preview.ops});assert.equal(applied.status,'applied');assert.equal(applied.changes[0].after.value,30);
assert.equal(execute({...q,kind:'apply',expectEpoch:preview.epoch}).status,'retained');assert.equal(commits,1);
// Test write independently of projected: a valid frame cannot authorize opaque write data.
let getterReads=0;
const accessor={get value(){getterReads++;return 30;}};
for(const [plan,valid] of [[{v:new Map([['x',30]])},false],[[new ArrayBuffer(4)],false],
  [{v:new Date(0)},false],[{v:accessor},false],[null,true],[false,true],[30,true],['30',true],
  [[30,{v:null}],true],[{v:[true,'30']},true]]){
  const doc={round:1,epoch:3,value:20};let writes=0;
  const run=createExecutor({...options,readFrame:()=>({...doc}),adapter:{...adapter,
    project(f,batch){return {...adapter.project(f,batch),write:plan};},
    commit(write){writes++;assert.deepEqual(write,plan);doc.value=30;doc.epoch++;}}});
  const result=run({...q,kind:'apply'});assert.equal(result.status,valid?'applied':'retained',JSON.stringify(result));
  assert.equal(writes,valid?1:0);assert.equal(doc.value,valid?30:20);assert.equal(doc.epoch,valid?4:3);
}
assert.equal(getterReads,0,'validating an accessor must not invoke user code');
// Drive the asynchronous boundary explicitly. A paused edit can become stale even
// without an editEpoch change (e.g. ordinary gameplay changed a conditional field).
async function duringPreview(change,expected,{kind='apply',op=q.ops[0],expectReason}={}) {
  const doc={round:1,epoch:3,value:20,step:0,writable:true,bundle};
  const barrier=Promise.withResolvers(),controller=new AbortController();
  let writes=0,frozen=false;
  const run=createExecutor({...options,readFrame:()=>structuredClone(doc),available:()=>doc.writable,
    activeBundle:()=>doc.bundle,preview:async()=>barrier.promise,hold:()=>()=>{},freeze:()=>{frozen=true;},
    adapter:{...adapter,project(f,batch,snapshot){
      assert(!f.blocked,'cannot edit in current phase');
      return adapter.project(f,batch,snapshot);
    },commit(write){doc.value=write.value;doc.epoch++;writes++;}}});
  const request={...q,expires:Date.now()+12000,kind,ops:[op]};
  const pending=run(request,controller.signal);
  assert.equal(writes,0);
  change(doc,controller,request);
  barrier.resolve();
  const result=await pending;assert.equal(result.status,expected,JSON.stringify(result));
  if(expectReason)assert.match(result.reason,expectReason);
  assert.equal(writes,expected==='applied'?1:0);assert.equal(frozen,false);
  if(writes){assert.equal(doc.value,30);assert.equal(doc.step,1);}
}
await duringPreview(doc=>doc.step++,'applied');
await duringPreview(doc=>doc.round++,'retained');
await duringPreview(doc=>doc.epoch++,'retained');
await duringPreview(doc=>doc.bundle='fedcba9876543210','retained');
await duringPreview(doc=>doc.writable=false,'retained');
await duringPreview(doc=>doc.value++,'retained',{kind:'preview',expectReason:/前提/});
await duringPreview(doc=>doc.value++,'retained',{op:{op:'set',id:'gain',fields:{value:30}}});
await duringPreview(doc=>doc.blocked=true,'retained',{expectReason:/current phase/});
await duringPreview((doc,controller)=>controller.abort(Error('closed')),'retained',{expectReason:/closed/});
await duringPreview((_doc,_controller,request)=>{request.expires=0;},'retained',{expectReason:/过期/});
// Same write and epoch, but a different projected frame. The first preview is unlocked;
// the final one must sample the paused frame and keep the lock through commit/readback.
for(const rejectPaused of [true,false]){
  const doc={round:1,epoch:3,value:20,phase:'playing',step:0},calls=[];
  const first=Promise.withResolvers(),enteredFinal=Promise.withResolvers(),final=Promise.withResolvers();
  let held=false,writes=0;
  const tick=()=>{if(!held)doc.step++;};
  const run=createExecutor({...options,readFrame:()=>({...doc}),
    hold(){calls.push('hold');held=true;return ()=>{calls.push('release');held=false;};},
    preview(f){
      calls.push(`preview:${f.pose}:${held}`);
      if(f.pose==='moving')return first.promise;
      assert.equal(f.pose,'still');assert.equal(f.step,1);
      if(rejectPaused)throw Error('paused projection rejected'); // synchronous final validator
      enteredFinal.resolve();return final.promise;
    },adapter:{...adapter,project(f,batch){const next=adapter.project(f,batch);
      next.projected.pose=f.phase==='paused'?'still':'moving';return next;
    },commit(write){writes++;calls.push(`commit:${held}`);doc.value=write.value;doc.epoch++;}},
    render(){calls.push(`render:${held}`);}});
  const pending=run({...q,kind:'apply'});assert.deepEqual(calls,['preview:moving:false']);
  tick();doc.phase='paused';first.resolve();
  if(!rejectPaused){
    assert.equal(await Promise.race([enteredFinal.promise.then(()=>true),pending.then(()=>false)]),true,'missing final preview');
    tick();assert.equal(doc.step,1,'frame advanced during final preview');assert.equal(writes,0);final.resolve();
  }
  const result=await pending;assert.equal(result.status,rejectPaused?'retained':'applied',JSON.stringify(result));
  if(rejectPaused)assert.match(result.reason,/paused projection rejected/);
  assert.deepEqual(calls,['preview:moving:false','hold','preview:still:true',...(rejectPaused?[]:['commit:true','render:true']),'release']);
  assert.equal(writes,rejectPaused?0:1);assert.deepEqual(doc,{round:1,epoch:rejectPaused?3:4,value:rejectPaused?20:30,phase:'paused',step:1});
  tick();assert.equal(doc.step,2,'did not release the frame');
}
// The declarative grammar is independent of this dial's projection contract.
const local=createSceneModel({validateLocal:r=>{assert(r.x>=0&&r.y>=0);}}), empty={serial:0,objects:[],types:[]};
const type={name:'local:mark',w:8,h:8,shapes:[{shape:'rect',x:0,y:0,w:8,h:8,color:'#abcdef'}],trigger:'none',actions:[]};
const install=local.prepare(empty,[{op:'define',type},{op:'add',type:type.name,fields:{x:1,y:2}}]);assert.equal(install.changes[0].after.id,'tmp-1');
assert.throws(()=>local.prepare(install.draft,[{op:'undefine',name:type.name}]),/实例/);
assert.throws(()=>local.prepare(empty,[{op:'define',type:{...type,trigger:'custom',actions:[]}}]),/触发/);
assert.deepEqual(local.prepare(install.draft,[{op:'remove',id:'tmp-1'},{op:'undefine',name:type.name}]).draft,{serial:1,objects:[],types:[]});

const origin='http://127.0.0.1:1', broker=createEditBroker(),generation=broker.generation,id='abcdef12-3456-4789-babc-123456789abc',upper=id.toUpperCase(),mixed=id.replace('abc','AbC'),key=randomUUID();
async function route(path,payload) {
  const req=Object.assign(Readable.from(payload?[Buffer.from(JSON.stringify(payload))]:[]),{url:path,method:payload?'POST':'GET',headers:{'content-type':'application/json','x-scene-edit':'1'}});
  const res=Object.assign(new EventEmitter(),{chunks:[],writeHead(status){this.status=status;},write(s){this.chunks.push(s);},end(s){this.json=s&&JSON.parse(s);this.emit('close');}});
  assert(await broker.route(req,res,origin));return res;
}
try {
  const peer=await route(`/edit/events?session=${session}&key=${key}`);assert.equal(peer.chunks.length,1);
  const request={generation,id,session,round:1,bundle,kind:'apply',ops:q.ops};
  const sent=await route('/edit/request',{...request,id:upper});assert.equal(sent.status,202);assert.equal(sent.json.id,id);
  assert.equal(peer.chunks.length,2);assert.equal(JSON.parse(peer.chunks[1].slice('data: '.length)).id,id);
  const duplicate=await route('/edit/request',request);assert.equal(duplicate.status,200);assert.equal(duplicate.json.status,'sent');
  assert.equal((await route('/edit/request',{...request,id:mixed,ops:[]})).status,400);assert.equal(peer.chunks.length,2);
  assert.equal((await route('/edit/ack',{id:mixed,session,generation,key,receipt:applied})).status,200);
  for(const spelling of [id,upper,mixed]){
    const r=await route(`/edit/result?generation=${generation}&id=${spelling}`);assert.equal(r.status,200);assert.equal(r.json.id,id);assert.deepEqual(r.json.receipt,applied);
  }
} finally { broker.close(); }

// The peer ledger also collapses spelling variants, even if its sender is older.
const originalSource=globalThis.EventSource,originalFetch=globalThis.fetch,acks=[];let peer;
globalThis.EventSource=class {constructor(){peer=this;} close(){}};
globalThis.fetch=async (_url,init)=>{acks.push(JSON.parse(init.body));return {ok:true};};
try {
  const channel=attachEditor({...options,enqueue:fn=>fn()});
  const emit=q=>peer.onmessage({data:JSON.stringify(q)}), request={...q,expires:Date.now()+12000,kind:'apply',generation,ops:[{op:'set',id:'gain',expect:{value:30},fields:{value:40}}]};
  try {
    emit({kind:'hello',generation});emit({...request,id:upper});emit({...request,id:mixed});emit({...request,id:'not-a-uuid'});
    assert.equal(commits,2);assert.equal(acks.length,2);assert.equal(acks[0].id,id);assert.equal(acks[0].receipt.status,'applied');assert.deepEqual(acks[0],acks[1]);
  } finally {channel.close();}
} finally {if(originalSource===undefined)delete globalThis.EventSource;else globalThis.EventSource=originalSource;globalThis.fetch=originalFetch;}
console.log('scene-edit: preview/reject/commit/readback, JSON writes, locked final projection, expiry, conditional writes, bounded local types, mixed-case UUID dedup/dispatch/ack/query and peer ledger: OK');
