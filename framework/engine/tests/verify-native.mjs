// Native/JS bridge acceptance only. Synthetic counter/record modules, no game, server or browser.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createPrivateBinding} from '../private-binding.mjs';
const dist = new URL('../../dist/',import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json',dist)));
assert.equal(manifest.abi,1);
function wasm(name) {
  const bytes=readFileSync(new URL(name,dist));
  const digest=createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest,manifest.artifacts[name].sha256);
  if(name==='engine.wasm') assert.equal(digest,manifest.sha256);
  return bytes;
}
// Keep production client classic-script compatible. Evaluate only our local, trusted bridge here.
const createEngine=Function(readFileSync(new URL('../client.js',import.meta.url),'utf8')+'\nreturn createEngine;')();
const main=wasm('engine.wasm'), optional=wasm('private-binding.wasm');
const counter=step=>`export function startGame(id) {
  globalThis.starts=(globalThis.starts||0)+1;
  let state={score:0,tag:'initial'};
  function bump(n){state.score+=n;}
  function tick(){bump(${step});}
  function input(key){if(key==='count')bump(3);}
  function view(){return {id,score:state.score,tag:state.tag};}
  return {tick,input,view};
}`;
const modules=source=>[{file:'counter.mjs',source,plainGame:true}];
const vm=await createEngine(main,modules(counter(2))), shadow=await createEngine(main,modules(counter(5)),{shadow:true});
const rows=(...patches)=>patches.map(statePatch=>({points:null,shield:null,statePatch}));
try {
  const a=vm.open('A'), b=vm.open('B'), probe=shadow.open('probe'); assert.deepEqual([a,b],[0,1]);
  vm.tick(a); vm.key(b,'count');
  const target=vm.candidate(counter(5)); const rev=vm.revision();
  vm.prepare(rev,target,rows({tag:'A2'},{tag:'B2'}));
  assert.deepEqual(shadow.projectView(probe,vm.preparedViewData(b)),{id:'B',score:3,tag:'B2'});
  vm.commit(rev); vm.tick(a);
  assert.deepEqual(vm.frame(a),{id:'A',score:7,tag:'A2'});
  assert.deepEqual(vm.frame(b),{id:'B',score:3,tag:'B2'});
  const rejected=vm.candidate(counter(9));
  assert.throws(()=>vm.prepare(vm.revision(),rejected,rows({tag:'must-not-commit'},{tag:{nested:true}})),/scalar/);
  assert.deepEqual(vm.frame(a),{id:'A',score:7,tag:'A2'});
  assert.equal(vm.revision(),rev+1); assert.equal(vm.starts(),2);
  for(const i of [a,b]) assert(vm.same(i)&&vm.rootIdentity(i));
  const p=vm.newPainter('export function draw(f,s){return [[f.score,s.w]]}');
  assert.deepEqual(p.draw(vm.frame(a),{w:20}),[[7,20]]); p.close();
  console.log('standard: 2 original lanes (A score=7, B score=3); starts=2, revision=2, callbacks/roots retained, shadow/painter OK; rejected second-lane patch preserved A');
} finally {vm.close(); shadow.close();}

// Projection is a proof about the candidate view and each reachable helper,
// not an equality check on the sample frame. Neither global reads nor inherited
// realm state are represented by the detached cell vector. No candidate code
// is run in the live VM for these checks.
{
  const source=(value,helper='return state;')=>`export function startGame(id){
    globalThis.best=13; let state={score:2};
    function record(){${helper}} function tick(){state.score++;}
    function input(s){if(s==='change')Object.values=Object.keys;}
    function view(){return {id, value:${value}};} return {tick,input,view};}`;
  const old=source('record().score'), live=await createEngine(main,modules(old));
  try {
    const i=live.open('nonempty');live.tick(i);const before=live.frame(i),r=live.revision();
    for(const [value,h] of [['globalThis.best'],['typeof absentProjectionVar'],['Date.now()'],['Math.random()'],
      ['record().score','return globalThis.best;'],['record().constructor'],['Object']]){
      const v=live.candidate(source(value,h));live.prepare(r,v,rows({}));
      assert.throws(()=>live.preparedViewData(i),/unproven/);live.abort();
      assert.deepEqual(live.frame(i),before);assert.equal(live.revision(),r);assert(live.same(i)&&live.rootIdentity(i));
    }
    const next=source('[Object.keys(record()),Object.values(record()),Object.entries(record()),state.score*2]');
    const v=live.candidate(next), shadow=await createEngine(main,modules(next),{shadow:true});
    try {
      const p=shadow.open('probe');live.prepare(r,v,rows({}));const bytes=live.preparedViewData(i);
      assert.deepEqual(shadow.projectView(p,bytes),{id:'nonempty',value:[['score'],[3],[['score',3]],6]});
      shadow.key(p,'change');assert.throws(()=>shadow.projectView(p,bytes),/mismatch/);
      live.abort();live.key(i,'change');live.prepare(r,v,rows({}));
      assert.throws(()=>live.preparedViewData(i),/unproven/);live.abort();assert.deepEqual(live.frame(i),before);
    } finally {shadow.close();}
    console.log('projection: checked direct/helper bytecode and pristine Object enumeration on both realms; unproven dependencies retained the nonempty lane');
  } finally {live.close();}
}

// Finite computations, independent budgets for mount, pinned input/tick/view
// and JSON encoding. The *same* long ordinary live tick still finishes.
{
  const work='for(let k=0;k<450000;k++) state.n++;';
  const source=hook=>`export function startGame(id){let state={n:0};${hook==='open'?work:''}
    function tick(){${hook==='tick'?work:'state.n++;'}}
    function input(s){${hook==='input'?work:'state.n++;'}}
    function encode(){${hook==='encode'?work:''} return state.n;}
    function view(){${hook==='view'?work:''}return ${hook==='encode'?'{toJSON:encode}':'{n:state.n}'};}
    return {tick,input,view};}`;
  for(const hook of ['open','input','tick','view','encode']){
    const vm=await createEngine(main,modules(source(hook)),{shadow:true});
    try{
      assert.equal(vm.shadowBudgeted,true);
      assert.throws(()=>{const i=vm.open('probe');if(hook==='input')vm.key(i,'x');if(hook==='tick')vm.tick(i);vm.frame(i);},/execution budget exhausted/);
    }finally{vm.close();}
  }
  const live=await createEngine(main,modules(source('tick')));
  try{const i=live.open('live');live.tick(i);assert.deepEqual(live.frame(i),{n:450000});}finally{live.close();}
  // Only the nonempty imported state takes the costly branch. A finite plain
  // helper tree avoids unbounded loops and stays inside the projection subset.
  const fan=Array.from({length:10},(_,k)=>`function f${k}(){${k?`f${k-1}();f${k-1}();f${k-1}();return f${k-1}();`:'return 1;'}}`).join(' ');
  const branch=op=>`export function startGame(id){let state={n:0};${fan}
    function tick(){state.n++;}function view(){return {id,n:state.n${op}0?f9():0};}return {tick,view};}`;
  const source0=branch('<'), source1=branch('>');
  const original=await createEngine(main,modules(source0)), probe=await createEngine(main,modules(source1),{shadow:true});
  try {
    const a=original.open('A'), b=probe.open('probe');original.tick(a);const before=original.frame(a),r=original.revision();
    assert.deepEqual(probe.frame(b),{id:'probe',n:0});original.prepare(r,original.candidate(source1),rows({}));
    const data=original.preparedViewData(a);
    assert.throws(()=>probe.projectView(b,data),/shadow projected view: execution budget exhausted/);
    original.abort();assert.deepEqual(original.frame(a),before);assert.equal(original.revision(),r);assert(original.same(a));
  } finally {probe.close();original.close();}
  console.log('shadow fuel: finite factory/input/tick/view/toJSON and imported view work interrupted; ordinary live tick completed');
}

// A pre-registered two-module class/8x8 representation transition, not a game.
function typed(ver) {return `import {Enemy} from 'record${ver}.mjs'; export {Enemy}; export function startGame(id){
  let body=[${ver===1?'17':'{x:1,y:2}'}]; let enemy=new Enemy();
  function tick(){enemy.n++;} function input(s){enemy.n+=s.length;}
  function view(){return {id,cell:body[0],n:enemy.n,kind:enemy.tag()};}
  return {tick,input,view,enemy,body,collisionBody:body};
}`;}
const typedModules=[1,2].flatMap(v=>[
  {file:`record${v}.mjs`,source:`export class Enemy {constructor(){this.n=0;} tag(){return ${v};}}`},
  {file:`typed${v}.mjs`,source:typed(v),game:true,coordinates:v===2},
]);
const adapter=await createEngine(main,typedModules);
try {
  const i=adapter.open('record');adapter.tick(i);
  assert.equal(adapter.frame(i).n,1);
  adapter.prepare(1,1,[{points:[{x:1,y:2}],shield:null}]); adapter.commit(1);
  assert.deepEqual(adapter.frame(i),{id:'record',cell:{x:1,y:2},n:1,kind:2});
  assert(adapter.same(i)&&adapter.rootIdentity(i));
  console.log('catalog adapter: preloaded class module, shared array coordinate transform and prototype replacement preserve the original roots');
} finally { adapter.close(); }

function single(n,scalar=false,array=false) {return `export function startGame(id){
  globalThis.starts=(globalThis.starts||0)+1;
  let score=0; ${scalar?'let budget=0;':''} ${array?'let marks=[];':''}
  function tick(){score+=${n};${scalar?'budget+=1;':''}}
  function input(s){score+=s.length;}
  function view(){return {id,score${scalar?',budget':''}${array?',marks':''}};}
  return {tick,view,input};
}`;}
const lab=await createPrivateBinding(await WebAssembly.compile(optional),single(1));
try {
  const a=lab.open('A'),b=lab.open('B');lab.tick(a);lab.key(b,'xy');
  assert.equal(lab.patch(single(2)).code,0);
  lab.tick(a); assert.equal(lab.view(a).score,3);
  const source=single(2,true);
  const init='(old,patch)=>{patch.initBinding("startGame/budget",old.score+10)}';
  assert.equal(lab.apply(source,init,'budget',1).code,1);
  const receipt=lab.apply(source,init,'budget');assert.equal(receipt.code,0,receipt.detail);
  const arraySource=single(2,true,true);
  const bad=lab.applyArray(arraySource,'(old,patch)=>{patch.initBinding("startGame/marks",[old.id==="B"?null:0])}','marks');
  assert.equal(bad.code,4,bad.detail); assert.equal(lab.version(),3);
  const arr=lab.applyArray(arraySource,'(old,patch)=>{patch.initBinding("startGame/marks",[old.score])}','marks');
  assert.equal(arr.code,0,arr.detail);lab.gc();
  assert.deepEqual(lab.view(a),{id:'A',score:3,budget:13,marks:[3]});
  assert.deepEqual(lab.view(b),{id:'B',score:2,budget:12,marks:[2]});
  assert(lab.same(a)&&lab.same(b)); assert.equal(lab.starts(),2);
  console.log('opt-in: direct bytecode edit + private int32 + int32[] applied, stale revision and invalid second lane rejected; score anchors A=3/B=2, starts=2, identities retained');
} finally {lab.close();}
