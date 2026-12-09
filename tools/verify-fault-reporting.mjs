import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {openFaultHistory} from '../framework/runtime/fault-history.mjs';
import {expect} from 'playwright/test';

export async function verifyFaultHistory(){
  const tempRoot=await realpath(tmpdir()),dir=await mkdtemp(path.join(tempRoot,'qjs-faults-'));
  try{
    const directory=pathToFileURL(dir+path.sep),store=await openFaultHistory(directory);
    const fault={session:'page-a',seq:1,issue:'runtime',state:'failed',at:10,stage:'game.input',message:'first',stack:'game.mjs:2:3'};
    const fixed={...fault,seq:3,at:30,state:'recovered',inputHash:'fixed-input'};
    const other={...fault,issue:'input.install',seq:2,at:20,stage:'input.install',message:'unavailable'};
    await Promise.all([store.record(fixed),store.record(other),store.record(fault),store.record(fault)]);
    const reopened=await openFaultHistory(directory),online=new Set(['page-a']);
    const history=reopened.query(online,{full:true});assert.equal(history.recent.length,2);
    assert.deepEqual(history.active.map(e=>e.issue),['input.install']);
    const recovery=history.recent.find(e=>e.issue==='runtime').recovered;
    assert.equal(recovery.at,30);assert.equal(recovery.inputHash,'fixed-input');
    assert.equal(reopened.query(new Set()).active.length,0);
    await assert.rejects(reopened.record({...fault,seq:-1}));
    for(let seq=4;seq<=23;seq++)await reopened.record({...fault,seq,state:seq%2?'recovered':'failed'});
    assert.deepEqual((await openFaultHistory(directory)).query(online).active.map(e=>e.issue),['input.install']);
  }finally{
    if(await realpath(dir)===dir&&path.dirname(dir)===tempRoot&&path.basename(dir).startsWith('qjs-faults-'))await rm(dir,{recursive:true});
  }
}

// The page can lose its server before it subscribes to releases. Accept the fault
// only on the sixth POST to exercise delivery after the initial retry window.
export async function verifyOfflineBootReport(browser,url){
  const page=await browser.newPage();
  try{
    await page.route('**/engine.wasm',route=>route.abort('connectionrefused'));
    let attempts=0,session;
    await page.route('**/fault',route=>{
      const event=route.request().postDataJSON();session=event.session;
      if(++attempts<=5)return route.fulfill({status:503,body:'temporarily unavailable'});
      return route.continue();
    });
    await page.goto(url);
    await expect(page.locator('#notice')).toContainText('boot.fetch');
    await expect.poll(async()=>{
      if(!session)return false;
      const history=await fetch(url+'faults?session='+session).then(r=>r.json());
      return history.recent.some(e=>e.stage==='boot.fetch'&&e.issue==='boot');
    },{timeout:18000}).toBe(true);
    assert.equal(attempts,6);
    console.log('PASS offline boot: pending fault delivered after five failures without reload or an SSE connection');
  }finally{await page.close();}
}

// Exercise the exact author workflow in the temporary starter: get a fault via HTTP,
// reject an edit, fix it in the populated round, then look it up after page reload.
export async function verifyFaultReporting({page,url,source,change,inspect}){
  const errorText='unexpected helm control';
  const bad=source.replace('const e=JSON.parse(signal);',
    `const e=JSON.parse(signal); if(e.type==='keydown'&&e.code==='KeyF')throw TypeError('${errorText}');`);
  assert.notEqual(source,bad);
  const applied=await change(page,{'game.mjs':bad},'direct','applied');
  const session=applied.latestReports.game.session;
  const status=()=>fetch(url+'status').then(r=>r.json());
  const history=()=>fetch(url+'faults?session='+encodeURIComponent(session)).then(r=>r.json());
  await page.keyboard.down('ArrowRight');await page.clock.runFor(100);await page.keyboard.up('ArrowRight');
  const before=await inspect(page);assert.ok(before.frame.steps>0);
  await page.keyboard.press('f');
  await expect.poll(async()=>(await status()).faults.active.find(r=>r.session===session)?.code).toBe('KeyF');
  const failed=(await history()).active[0];
  assert.equal(failed.stage,'game.input');assert.equal(failed.eventType,'keydown');assert.equal(failed.bundle,before.bundle);
  assert.equal(failed.round,before.frame.round);assert.equal(failed.steps,before.frame.steps);
  assert.match(failed.message,/TypeError: unexpected helm control/);
  // The location belongs to the QuickJS game, including the revision when compiled as a candidate.
  const line=bad.split('\n').findIndex(s=>s.includes(errorText))+1;
  assert.match(failed.stack??'',new RegExp(`game\\.mjs(?:\\?revision=\\d+)?:${line}:\\d+`));
  const invalid=bad.replace('speed:speed(),player:', 'best:globalThis.best??0,speed:speed(),player:');
  await change(page,{'game.mjs':invalid},'retained','preflight.project');
  assert.equal((await history()).active[0].seq,failed.seq);
  const repaired=await change(page,{'game.mjs':source},'direct','applied');
  assert.equal(repaired.mounts,1);assert.equal(repaired.frame.round,before.frame.round);
  await expect.poll(async()=>Boolean((await history()).recent[0]?.recovered)).toBe(true);
  const fixed=await history();assert.equal(fixed.active.length,0);assert.equal(fixed.recent[0].recovered.bundle,repaired.bundle);
  assert.equal(fixed.recent[0].message,failed.message);assert.equal(fixed.recent[0].stack,failed.stack);
  await page.reload();await expect.poll(async()=>(await status()).sessions.includes(session)).toBe(false);
  assert.equal((await history()).recent[0].connected,false);
  console.log('PASS runtime fault: /status and session history expose key, game stack, round, build; rejection retains fault, in-place repair and reload retain original error');
}
