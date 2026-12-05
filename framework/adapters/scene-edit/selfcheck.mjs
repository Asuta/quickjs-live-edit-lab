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
console.log('scene-edit: preview/reject/commit/readback, expiry, conditional writes, bounded local types, mixed-case UUID dedup/dispatch/ack/query and peer ledger: OK');
