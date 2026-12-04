import assert from 'node:assert/strict';import fs from 'node:fs';import {createHash} from 'node:crypto';import {chromium} from 'playwright';
const browser=await chromium.launch({channel:'chromium'});
try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(new URL('../closure-migration.html',import.meta.url).href);await page.waitForFunction(()=>window.demo||window.bootError);assert.equal(await page.evaluate(()=>window.bootError),undefined);
 const report=await page.evaluate(async()=>{
  const {v1,v2,migration}=fixture,checks=[];
  const eq=(a,b,msg)=>{if(JSON.stringify(a)!==JSON.stringify(b))throw Error(`${msg}: actual ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`)};
  const code=(r,c,msg)=>eq(r.code,c,msg+' / '+r.detail);
  const lane=(v,i)=>[v.view(i),v.same(i)];
  const state=v=>[v.version(),v.starts(),lane(v,0),lane(v,1)];
  const vm=window.demo,before=state(vm);eq(before,[1,2,[{score:1},true],[{score:3},true]],'old session');
  document.querySelector('#bad').click();eq(state(vm),before,'late exception rolled back');eq(document.querySelector('#log').textContent.includes('B refuses'),true,'failed on B');
  for(const [src,c,kind] of [[`function(old,p){p.initBinding('wrong',2)}`,4,'wrong binding'],[`function(old,p){}`,4,'missing write'],[`function(old,p){try{p.initBinding('bad',2)}catch{} p.initBinding('startGame/energy',2)}`,4,'caught invalid write'],[`function(old,p){p.initBinding('startGame/energy',2);p.initBinding('startGame/energy',3)}`,4,'duplicate write'],[`function(old,p){p.initBinding('startGame/energy',Infinity)}`,4,'invalid initial value'],[`function(old,p){globalThis.starts=999;old.score=99;throw Error('no')}`,4,'migration has no live game handles'],[`function(){while(true){}}`,4,'interrupt budget']]){code(vm.apply(v2,src),c,kind);eq(state(vm),before,kind+' rollback')}
  code(vm.apply('export function }',migration),5,'compile error');eq(state(vm),before,'compile rollback');
  checks.push({test:'late failure on B + invalid requests + budget + syntax leave both lanes untouched',before,after:state(vm)});
  document.querySelector('#apply').click();eq(vm.version(),2,'commit / '+document.querySelector('#log').textContent);eq(state(vm),[2,2,[{score:1,energy:2},true],[{score:3,energy:5},true]],'two native bindings');
  vm.gc();document.querySelector('#a').click();const shared=state(vm);eq(shared,[2,2,[{score:2,energy:1},true],[{score:3,energy:5},true]],'old tick writes, old view shares, B independent');
  document.querySelector('#fresh').click();eq(vm.starts(),3,'only explicit new C mounted');eq(vm.view(2),{score:0,energy:3},'fresh native initializer');
  checks.push({test:'held tick and view, A/B origin proof, mount count, fresh C',afterATick:shared,C:vm.view(2)});
  const stale=vm.apply(v2,migration,'energy',1);code(stale,1,'repeated commit');eq(vm.starts(),3,'stale did not mount');
  // Insert second let BEFORE score and change capture order. Existing energy must not regain its default.
  const v3=v2.replace('let score = 0;', 'let boost = 7;\n  let score = 0;').replace('energy--; score++;','boost++; score++; energy--;').replace('return { score, energy }','return { boost, score, energy }');
  const second=vm.apply(v3,`function(old,p){p.initBinding('startGame/boost',old.score+10)}`,'boost');code(second,0,'second migration');vm.gc();vm.tick(1);eq(vm.view(0),{boost:12,score:2,energy:1},'A preserved');eq(vm.view(1),{boost:14,score:4,energy:4},'B original and second variables');eq(vm.view(2),{boost:10,score:0,energy:3},'C migrated');const d=vm.open('D');vm.gc();eq(vm.view(d),{boost:7,score:0,energy:3},'future D both source initializers');for(let i=0;i<4;i++)eq(vm.same(i),true,'same functions after GC');
  checks.push({test:'stale rejection + two generations + capture reordering + GC and fresh D',stale,second,A:vm.view(0),B:vm.view(1),C:vm.view(2),D:vm.view(3)});
  // Both callbacks have the same score VALUE here. Only a reference to the same declaration/activation is evidence.
  const swap=await newVM(v1);swap.open('A');swap.open('B');code(swap.apply(v2,`function(old,p){p.initBinding('startGame/energy',old.id==='A'?12:42)}`),0,'equal anchors by value');swap.tick(0);eq(swap.view(0).energy,11,'A cell');eq(swap.view(1).energy,42,'B cell');checks.push({test:'equal old score values still produce distinct native cells',A:swap.view(0),B:swap.view(1)});
  // 'ghost' is not returned on the game object; it survives only via the global keeper list.
  const extra=(src,body)=>src.replace('  return { tick, view };',`  function ghost() { ${body} }\n  (globalThis.keepers ??= []).push(ghost);\n  return { tick, view };`);
  const ghost=await newVM(extra(v1,'return 71;'));ghost.open('A');ghost.open('B');ghost.tick(0);const unchanged=state(ghost);const rejected=ghost.apply(extra(v2,'return energy;'),migration);code(rejected,3,'unowned escaped closure');eq(state(ghost),unchanged,'unowned rollback');ghost.gc();ghost.tick(0);eq(ghost.view(0),{score:2},'old code works after refusal');checks.push({test:'unowned escaped callback refuses entire transaction',rejected,before:unchanged,afterOldTick:state(ghost)});
  const known1=extra(v1,'return score;').replace('return { score };',"return { score, hidden: globalThis.keepers[score ? 0 : 1]() };");
  const known2=extra(v2,'return score + energy;').replace('return { score, energy };',"return { score, energy, hidden: globalThis.keepers[score ? 0 : 1]() };");
  const known=await newVM(known1);known.open('A');known.open('B');known.tick(0);const kr=known.apply(known2,`function(old,p){p.initBinding('startGame/energy',old.id==='A'?2:5)}`);code(kr,0,'anchored escape');known.gc();eq(known.view(0),{score:1,energy:2,hidden:3},'escaped A reads correct shared cell');eq(known.view(1),{score:0,energy:5,hidden:5},'escaped B reads correct shared cell');checks.push({test:'externally held callback with proven anchor also migrates',kr,A:known.view(0),B:known.view(1)});
  // Dropping all saved handles and runtimes exercises native finalizers for old and new arrays.
  for(const game of [known,ghost,swap,vm])game.close();
  checks.push({test:'all four guest runtimes disposed after multiple GC/commit/reject paths'});
  return checks;
 });assert.deepEqual(errors,[]);const result={browser:browser.version(),wasmSha256:createHash('sha256').update(fs.readFileSync(new URL('../build/bindings.wasm',import.meta.url))).digest('hex'),checks:report,pageErrors:errors};fs.writeFileSync(new URL('results.json',import.meta.url),JSON.stringify(result,null,2)+'\n');for(const {test} of report)console.log('PASS',test);console.log('Chromium',result.browser,result.wasmSha256);
}finally{await browser.close()}
