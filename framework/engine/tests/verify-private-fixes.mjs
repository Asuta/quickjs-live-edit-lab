// Focused checks for the opt-in adapter; no game, server or browser required.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mock} from 'node:test';
import {createPrivateBinding} from '../private-binding.mjs';

const wasm=await WebAssembly.compile(readFileSync(new URL('../../dist/private-binding.wasm',import.meta.url)));
function source(step, tickArg='') {return `export function startGame(id){
  globalThis.starts=(globalThis.starts||0)+1;
  let score=0;
  const seeds={negative:-1,unset:undefined,fraction:1.5,large:4294967296,zero:0,min:-2147483648,max:2147483647};
  const state=id in seeds?{passes:seeds[id]}:{};
  function tick(${tickArg}){score+=${step};}
  function view(){return {score,present:'passes' in state,passes:state.passes};}
  return {tick,view,state};
}`;}

// Observe the native allocator's high-water mark without adding a VM/debug API.
// Capture just our one instantiation and immediately restore the original method.
const instantiate=mock.method(WebAssembly,'instantiate');
let vm,memory;
try {
  vm=await createPrivateBinding(wasm,source(1));
  memory=(await instantiate.mock.calls[0].result).exports.memory;
} finally { instantiate.mock.restore(); }
try {
  const a=vm.open('absent');
  assert.deepEqual(vm.view(a),{score:0,present:false});
  assert.equal(vm.grant(a,-1,0),0);
  assert.equal(vm.grant(a,-1,2),1);
  assert.equal(vm.grant(a,0,99),0);
  assert.deepEqual(vm.view(a),{score:0,present:true,passes:99});

  for(const [label,expected,initial] of [
    ['negative',-1,-1], ['unset',-1,undefined], ['fraction',1,1.5], ['large',0,4294967296],
  ]) {
    const i=vm.open(label), before=vm.view(i);
    assert.equal(before.present,true); assert.equal(before.passes,initial);
    assert.equal(vm.grant(i,expected,1),1,label);
    assert.deepEqual(vm.view(i),before,label);
  }
  for(const [label,expected] of [['min',-2147483648],['max',2147483647]]) {
    const i=vm.open(label);
    assert.equal(vm.grant(i,expected,1),0,label); assert.equal(vm.view(i).passes,1);
  }
  const z=vm.open('zero');
  for(const args of [[z+.5,0,1],[z+2**32,0,1],[z,'0',1],[z,.5,1],[z,NaN,1],
                     [z,2**32,1],[z,-(2**32),1],[z,0,.5],[z,0,'1'],[z,0,2**32],[z,0,100]]) {
    assert.equal(vm.grant(...args),-1,`invalid grant(${args})`);
    assert.equal(vm.view(z).passes,0);
  }

  // Compile small ordinary edits/rejections in one populated VM. WASM pages do
  // not shrink, so compare a steady-state batch after warming the same workload.
  const edits=[source(1),source(2)], incompatible=source(3,'unused');
  function batch(rounds) {
    for(let i=0;i<rounds;i++) {
      const rev=vm.version();
      const ok=vm.patch(edits[i%2]); assert.equal(ok.code,0,ok.detail); assert.equal(ok.version,rev+1);
      const no=vm.patch(incompatible); assert.equal(no.code,2,no.detail); assert.equal(no.version,rev+1);
    }
    vm.gc();
  }
  vm.tick(a); batch(48);
  const warmBytes=memory.buffer.byteLength;
  batch(192);
  const extraPages=(memory.buffer.byteLength-warmBytes)/65536;
  assert.ok(extraPages<=1,`WASM grew by ${extraPages} pages after warm-up`);
  vm.tick(a); assert.deepEqual(vm.view(a),{score:3,present:true,passes:99});
  assert.ok(vm.same(a)); assert.equal(vm.starts(),8);
  console.log(`private binding: exact CAS, invalid inputs unchanged, 240 edits and 240 rejections; ${extraPages} extra WASM pages after warm-up, original lane retained`);
} finally { vm.close(); }
