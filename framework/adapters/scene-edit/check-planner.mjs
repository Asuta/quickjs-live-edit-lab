// Run only with the project's own trusted engine bridge and distribution. The planner
// sources below go to WASM via runPlanner; they are never imported as Node modules.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runPlanner} from './client.mjs';
const args=process.argv.slice(2);
if(args.length!==0 && args.length!==2)throw Error('check-planner.mjs [<trusted client.js> <engine.wasm>]');
const [bridge,wasm]=args.length?args:[new URL('../../engine/client.js',import.meta.url),new URL('../../dist/engine.wasm',import.meta.url)];
const source=await readFile(bridge,'utf8');
const {createEngine}=await import('data:text/javascript;base64,'+Buffer.from(source+'\nexport {createEngine};').toString('base64'));
const engine=await createEngine(await readFile(wasm),[{file:'document.mjs',source:'export function startGame(){ function view(){return null;} return {view}; }',plainGame:true}]);
const scene={objects:[{id:'volume',value:2}]};
try {
  assert.deepEqual(runPlanner(engine,'s => [{op:"set",id:s.objects[0].id,fields:{value:3}}]',scene),[{op:'set',id:'volume',fields:{value:3}}]);
  assert.throws(()=>runPlanner(engine,'() => {while(true){}}',scene),/interrupt/i);
  assert.deepEqual(runPlanner(engine,'s => {s.objects[0].value++;return [s.objects[0].value]}',scene),[3]);assert.equal(scene.objects[0].value,2);
} finally {engine.close();}
console.log('planner: real QuickJS success, interrupt, fresh realm after failure, detached JSON: OK');
