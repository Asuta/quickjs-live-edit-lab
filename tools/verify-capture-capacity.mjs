// Pass a pre-upgrade engine.wasm as an optional argument to exercise both sides of the wire change.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const limit=1024*1024;
const wasm=readFileSync(new URL('../framework/dist/engine.wasm',import.meta.url));
const bridge=readFileSync(new URL('../framework/engine/client.js',import.meta.url),'utf8');
const engine=Function(bridge+'\nreturn createEngine')();
const source=step=>`export function startGame(id){
  globalThis.starts=(globalThis.starts??0)+1;
  let state={score:0,hidden:''};
  function input(s){state.hidden=s;}
  function tick(){state.score+=${step};}
  function view(){return {score:state.score};}
  return {tick,input,view};
}`;
const realm=(wasm,src,shadow=false)=>engine(wasm,[{file:'game.mjs',plainGame:true,source:src}],{shadow});
const rows=[{points:null,shield:null,statePatch:{}}];
const vm=await realm(wasm,source(1));
const target=source(2), shadow=await realm(wasm,target,true), other=await realm(wasm,source(3),true);
try {
  const lane=vm.open('live'), probe=shadow.open('probe'), wrong=other.open('probe');
  vm.tick(lane);const rev=vm.revision(), candidate=vm.candidate(target);
  function packet(payloadBytes){
    vm.key(lane,'x'.repeat(payloadBytes));vm.prepare(rev,candidate,rows);
    try {return vm.preparedViewData(lane);}finally{vm.abort();}
  }
  const initial=limit-4096, sample=packet(initial);
  const exactPadding=initial+limit-sample.byteLength;
  const exact=packet(exactPadding);
  assert.equal(exact.byteLength,limit);
  assert.deepEqual(shadow.projectView(probe,exact),{score:1});
  assert.throws(()=>packet(exactPadding+1),/view capture 1048577 bytes exceeds limit 1048576 bytes/);
  assert.throws(()=>shadow.projectView(probe,new Uint8Array(limit+1)),/1048577.*1048576/);
  assert.deepEqual(vm.frame(lane),{score:1});assert.equal(vm.revision(),rev);
  assert.equal(vm.starts(),1);assert(vm.same(lane)&&vm.rootIdentity(lane));
  const small=packet(10);
  assert.throws(()=>other.projectView(wrong,small),/factory source mismatch/);
  // QuickJS retains the source beginning at the 'function' token. Verify the fingerprint independently.
  assert.deepEqual(Buffer.from(small.subarray(4,36)),createHash('sha256').update(target.slice('export '.length)).digest());
  if(process.argv[2]){
    const oldWasm=readFileSync(process.argv[2]), old=await realm(oldWasm,source(1)), oldShadow=await realm(oldWasm,target,true);
    try {
      const i=old.open('legacy'),p=oldShadow.open('probe');old.tick(i);
      old.prepare(old.revision(),old.candidate(target),rows);
      const legacy=old.preparedViewData(i);
      assert.deepEqual(shadow.projectView(probe,legacy),{score:1});
      assert.throws(()=>other.projectView(wrong,legacy),/mismatch/);
      assert.throws(()=>oldShadow.projectView(p,exact),/1048576.*65536/);
      assert.throws(()=>oldShadow.projectView(p,small));
      assert.deepEqual(oldShadow.projectView(p,legacy),{score:1});old.abort();
    }finally{oldShadow.close();old.close();}
  }
  console.log(`capture: ${exact.byteLength} bytes accepted, one more rejected, source digest and old lane verified${process.argv[2]?', legacy engine checked':''}`);
}finally{other.close();shadow.close();vm.close();}
