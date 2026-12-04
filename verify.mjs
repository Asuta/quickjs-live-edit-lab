import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import fs from 'node:fs';import {createHash} from 'node:crypto';
const browser=await chromium.launch({channel:'chromium'});const report={browser:browser.version(),wasmSHA256:createHash('sha256').update(fs.readFileSync('build/game.wasm')).digest('hex'),checks:[]};const errors=[];
try{
  const page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message));await page.clock.install();await page.clock.pauseAt(new Date(Date.now()+1000));
  await page.goto(new URL('./demo.html',import.meta.url).href);await page.waitForFunction(()=>window.lab||window.labError,undefined,{polling:30,timeout:8000});assert.equal(await page.evaluate(()=>window.labError),undefined);
  const read=i=>page.evaluate(i=>lab.snap(i),i), tick=i=>page.evaluate(i=>lab.step(i),i), edit=i=>page.evaluate(i=>lab.edit(i),i);
  const timer=async n=>{await page.evaluate(()=>lab.timer(true));await page.clock.runFor(n*200);await page.evaluate(()=>lab.timer(false))};
  await page.evaluate(()=>{window.saved={canvas:lab.canvas(0),callback:lab.callback(0)};});
  const control=await page.evaluate(()=>lab.open());for(let j=0;j<5;j++)await tick(control);assert.equal((await read(control)).alive,false);report.checks.push({case:'unpatched boundary',result:await read(control)});
  await timer(4);const before=await read(0);assert.deepEqual(before,{label:'A',head:5,tail:4,score:1,alive:true,steps:4});
  await page.click('#wrap');assert.equal(await page.evaluate(()=>lab.version()),2);assert.deepEqual(await read(0),before);await timer(1);
  const wrapped=await read(0);assert.deepEqual(wrapped,{label:'A',head:0,tail:5,score:1,alive:true,steps:5});assert.equal((await read(1)).head,0);
  assert.equal(await page.evaluate(()=>lab.canvas(0)===saved.canvas&&lab.callback(0)===saved.callback&&lab.same(0)&&lab.same(1)),true);
  assert.deepEqual(await page.evaluate(()=>Array.from(lab.canvas(0).getContext('2d').getImageData(25,32,1,1).data)),[254,224,150,255]);report.checks.push({case:'native tick / canvas identity, rendered head and scheduled callback',before,after:wrapped});
  await timer(5);assert.equal((await read(0)).head,5);await page.click('#budget');assert.equal(await page.evaluate(()=>lab.version()),3);assert.equal((await read(0)).passes,undefined);assert.equal((await read(1)).passes,undefined);
  const fresh=await page.evaluate(()=>lab.open());assert.equal((await read(fresh)).passes,0);
  await page.click('#grant');assert.equal((await read(0)).passes,1);assert.equal((await read(1)).passes,undefined);assert.equal((await read(fresh)).passes,0);
  assert.equal(await page.evaluate(()=>lab.give(0,-1,99)),1);assert.equal((await read(0)).passes,1);
  const stateBeforeReject=await read(0);assert.equal(await edit(3),2);assert.equal(await page.evaluate(()=>lab.badSyntax()),-2);assert.deepEqual(await read(0),stateBeforeReject);assert.equal(await page.evaluate(()=>lab.version()),3);
  await timer(1);const a=await read(0),b=await read(1),c=await read(fresh);
  assert.equal(a.head,0);assert.equal(a.passes,0);assert.equal(a.alive,true);assert.equal(a.score,2);assert.equal(a.steps,11);
  assert.equal(b.head,5);assert.equal(b.alive,false);assert.equal(b.score,2);assert.equal(c.passes,0);
  assert.equal(await page.evaluate(()=>lab.canvas(0)===saved.canvas&&lab.same(0)&&lab.same(1)&&lab.same(3)),true);
  report.checks.push({case:'instance-only migration and fresh defaults',before:stateBeforeReject,A:a,B:b,newGame:c},{case:'closure-layout rejection + syntax rejection + stale assignment',layoutCode:2,syntaxCode:-2,staleWriteCode:1});
  for(let i=0;i<6;i++)await tick(0);assert.equal((await read(0)).alive,false);report.checks.push({case:'credit spent, next collision uses retained v3, not rejected v4',A:await read(0)});assert.deepEqual(errors,[]);
  await page.screenshot({path:'build/verified.png'});
  // Independent live author edit: the v1 session is already ticking when the agent produces this source.
  // This variant is NOT in the offline demo's built-in list of patches.
  const live=await browser.newPage();await live.goto(new URL('./demo.html',import.meta.url).href);await live.waitForFunction(()=>window.lab);
  await live.evaluate(()=>{lab.step(0);window.originalCanvas=lab.canvas(0);window.originalHostTick=lab.callback(0)});
  const observed=await live.evaluate(()=>lab.snap(0));assert.deepEqual([observed.head,observed.score,observed.steps],[2,0,1]);
  const raw=fs.readFileSync('games/01-wall.js','utf8');assert.ok(raw.includes('state.score++;'));const newText=raw.replace('state.score++;','state.score += 7;');fs.writeFileSync('build/agent-bonus.js',newText);
  await live.locator('#author').setInputFiles('build/agent-bonus.js');await live.waitForFunction(()=>lab.version()==='自选源码');
  assert.deepEqual(await live.evaluate(()=>lab.snap(0)),observed);await live.evaluate(()=>lab.step(0));const bonus=await live.evaluate(()=>lab.snap(0));assert.deepEqual([bonus.head,bonus.score,bonus.steps],[3,7,2]);assert.equal(await live.evaluate(()=>lab.same(0)&&originalCanvas===lab.canvas(0)&&originalHostTick===lab.callback(0)),true);
  report.checks.push({case:'novel author file generated after mount: fruit now worth 7, unchanged identity',before:observed,after:bonus});
  fs.writeFileSync('results.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
}finally{await browser.close()}
