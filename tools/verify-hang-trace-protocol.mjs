import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHangTraceHistory} from '../framework/runtime/hang-trace-history.mjs';
import {elapsed,header,readCheckpoints,silentMs,slots,stages,stallMs,width} from '../framework/runtime/hang-trace-protocol.mjs';

const checkpoint=(seq,stage,ageMs=0)=>({seq,stage,round:1,steps:42,ageMs});
const bundle='0123456789abcdef',session='example';
const sample=(seq,last,extra)=>({session,seq,bundle,backend:'canvas2d',hidden:false,mainAgeMs:0,checkpoints:[last],...extra});

test('watchdog ring tolerates unfinished writes, missing counters and wraparound',()=>{
  const words=new Int32Array(new SharedArrayBuffer(4*(header+slots*width)));
  words.set([0,stages.indexOf('draw.copy'),99,99,12],header);
  words.set([1,stages.indexOf('draw.present'),3,47,16],header+width);
  words.set([-1,stages.indexOf('scene.update'),-1,-1,-4,3,0,0xabcdef01,0xffffffff,0],header+2*width);
  assert.deepEqual(readCheckpoints(words),[
    {seq:0xffffffff,stage:'scene.update',round:null,steps:null,time:0xfffffffc,
      candidate:{bundle:'00000000abcdef01',render:'ffffffff00000000'}},
    {seq:1,stage:'draw.present',round:3,steps:47,time:16},
  ]);
  assert.equal(elapsed(16,0xfffffffc),20);
  assert.equal(elapsed(15,16),0);
});

test('watchdog distinguishes stalls, idle/hidden tabs, and a silent worker; retains the observed stall',()=>{
  let time=20000;
  const history=createHangTraceHistory(()=>time), online=new Set([session]);
  const summary=()=>history.query(online)[0];
  const candidate={bundle,render:'1111111111111111'}, render='2222222222222222';
  const stage={...checkpoint(12,'scene.update',stallMs+100),candidate};
  assert.ok(history.record(sample(1,stage)));
  assert.equal(summary().state,'responsive','a responsive main thread can wait on async work');
  assert.ok(history.record(sample(2,stage,{mainAgeMs:stallMs+30,hidden:true})));
  assert.equal(summary().state,'hidden');assert.equal(summary().lastStall,null);
  assert.ok(history.record(sample(3,stage,{render,mainAgeMs:stallMs+30,checkpoints:[checkpoint(11,'frame.encoded',2700),stage]})));
  const detected=time;
  assert.equal(summary().state,'suspected-stall');
  assert.equal(summary().lastStall.observedAt,detected);
  assert.equal(history.query(online,{session,full:true})[0].lastStall.render,render);
  assert.deepEqual(summary().lastStall.last.candidate,candidate);
  time+=100;
  assert.ok(history.record(sample(4,stage,{mainAgeMs:stallMs+200})));
  assert.equal(history.query(online,{session,full:true})[0].lastStall.checkpoints.length,2);
  assert.ok(history.record(sample(2,checkpoint(9,'between-frames'))));
  assert.equal(summary().seq,4,'ignore a late sample');
  time+=silentMs;
  assert.equal(summary().state,'worker-silent');
  assert.equal(history.query(new Set())[0].state,'disconnected');
  assert.ok(history.record(sample(5,checkpoint(13,'idle',9000),{mainAgeMs:500})));
  assert.equal(summary().state,'idle');assert.equal(summary().lastStall.observedAt,detected);
  assert.ok(history.record(sample(6,checkpoint(13,'idle',12000),{mainAgeMs:3000})));
  assert.equal(summary().state,'suspected-stall','an idle checkpoint does not override a stopped foreground heartbeat');
  assert.equal(summary().lastStall.last.stage,'idle');
  assert.equal(history.query(online,{session:'other'}).length,0);
});

test('watchdog validates the wire payload and bounds in-memory history',()=>{
  const history=createHangTraceHistory(), last=checkpoint(10,'game.tick');
  for(const frame of [null,sample(1,{...last,steps:-1}),sample(2,{...last,stage:'arbitrary'}),
    sample(3,last,{checkpoints:[last,last]}),sample(4,last,{checkpoints:new Array(slots+1).fill(last)}),
    sample(5,last,{session:'../bad'}),sample(6,last,{hidden:'yes'}),sample(7,last,{mainAgeMs:-1})]){
    assert.equal(history.record(frame),false);
  }
  assert.equal(history.query(new Set()).length,0);
  for(let i=0;i<33;i++)assert.ok(history.record(sample(i+1,last,{session:`game-${i}`,bundle:'raw-URL-or-context'})));
  const traces=history.query(new Set());
  assert.equal(traces.length,32);assert.equal(traces[0].session,'game-32');assert.equal(traces[0].bundle,null);
  assert.equal(traces.at(-1).session,'game-1');
});
