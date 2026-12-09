import assert from 'node:assert/strict';
import {expect} from 'playwright/test';
import {sourceHash} from '../framework/runtime/publication.mjs';

// Run with a fresh, clock-controlled Canvas starter page. publish and change are the
// same real release helpers used by verify:upgrade. Restore both starter sources on exit.
export async function verifyInputFaults({page,url,inputSource,gameSource,publish,change,inspect}){
  const inputHead='export function installInput(api) {',gameHead='const e=JSON.parse(signal);';
  assert.ok(inputSource.includes(inputHead)&&gameSource.includes(gameHead));
  const game=gameSource.replace(gameHead,gameHead+' if(e.faultMarker)throw Error(e.faultMarker);');
  const probe=inputSource.replace(inputHead,inputHead+`
    let sample,mode;
    const flush=()=>{
      window.inputFaultProbe.flushes++;
      if(mode==='throw')throw Error(sample);
      api.command({v:1,type:'keydown',code:'KeyQ',faultMarker:sample});
    };
    for(const type of ['keydown','device-sample','input','compositionupdate'])api.on(window,type,async event=>{
      const test=event.probe;
      if(!test)return;
      if(test.wait)await new Promise(resolve=>window.inputFaultProbe.waiting.set(test.wait,resolve));
      if(test.action==='fail')throw Error(test.marker);
      if(test.action==='command')api.command({v:1,type:'keydown',code:'KeyQ',faultMarker:test.marker});
      if(test.action==='sample'){
        if(test.marker)sample=test.marker;
        mode=test.mode;api.beforeFrame(flush);
      }
    });`);
  const session=(await inspect(page)).latestReports.game.session;
  const history=async()=>{
    const response=await fetch(new URL('faults?session='+encodeURIComponent(session)+'&limit=30',url));
    assert.ok(response.ok);return response.json();
  };
  const poll=fn=>expect.poll(fn,{timeout:12000});
  async function install(source){
    await publish({'input.mjs':source});
    await poll(async()=>(await inspect(page)).input.active).toBe(sourceHash(source));
  }
  const send=(type,options={})=>page.evaluate(({type,options})=>window.inputFaultProbe.send(type,options),{type,options});
  const release=id=>page.evaluate(id=>{const gate=window.inputFaultProbe.waiting;gate.get(id)();gate.delete(id);},id);
  const active=async()=>(await history()).active;
  const secret='editor-value-DO-NOT-PERSIST';
  function redacted(record){
    assert.equal(record.message,'文本输入处理失败');
    for(const field of ['stack','code','eventType'])assert.equal(record[field],undefined,field);
    assert.doesNotMatch(JSON.stringify(record),/KeyQ|KeyV|editor-value-DO-NOT-PERSIST/);
  }
  async function runtimeFailure(stage){
    await poll(async()=>(await active()).find(row=>row.issue==='runtime')?.stage).toBe(stage);
    const row=(await active()).find(row=>row.issue==='runtime');redacted(row);return row;
  }
  await page.evaluate(()=>{
    const input=document.createElement('input');document.body.append(input);
    window.inputFaultProbe={waiting:new Map(),flushes:0,send(type,options){
      const target=options.editable?input:document.getElementById('board');
      const init={bubbles:true,cancelable:true,code:options.code,isComposing:options.composing};
      const event=type==='keydown'||type==='keyup'?new KeyboardEvent(type,init):new Event(type,init);
      event.probe=options;target.dispatchEvent(event);
    }};
  });
  try{
    await change(page,{'game.mjs':game},'direct','applied');await install(probe);
    await send('keydown',{code:'KeyB',action:'fail',marker:'physical B'});
    await send('keydown',{code:'KeyC',action:'fail',marker:'physical C'});
    await send('device-sample',{action:'fail',marker:'custom sample'});
    await send('keydown',{editable:true,code:'KeyV',action:'fail',wait:'private error',marker:secret});
    await send('keydown',{editable:true,code:'KeyQ',action:'fail',marker:secret});
    await send('keydown',{code:'KeyX'});await release('private error');
    await poll(async()=>(await active()).length).toBe(5);
    const rows=await active(),privateRows=rows.filter(row=>row.message==='文本输入处理失败');
    assert.equal(privateRows.length,2);privateRows.forEach(redacted);
    assert.equal(rows.find(row=>row.message==='physical B').code,'KeyB');
    assert.equal(rows.find(row=>row.message==='physical C').code,'KeyC');
    assert.equal(rows.find(row=>row.message==='custom sample').eventType,undefined);
    await send('keydown',{code:'KeyB',wait:'old success'});
    await send('keydown',{code:'KeyB',action:'fail',marker:'retry failed'});
    await poll(async()=>(await active()).some(row=>row.message==='retry failed')).toBe(true);
    await release('old success');
    await send('keydown',{code:'KeyC'});await send('device-sample',{});
    await send('keydown',{editable:true,code:'KeyQ'});
    await poll(async()=>(await active()).map(row=>row.message).sort()).toEqual(['retry failed','文本输入处理失败'].sort());
    await send('keydown',{code:'KeyB'});await send('keydown',{editable:true,code:'KeyV'});
    await poll(async()=>(await active()).length).toBe(0);

    // Two physical sources hold the same action. Only one keyup arrives during the
    // freeze. The owner's clear must remove the second source before the first new tick.
    await send('keydown',{code:'ArrowRight'});await send('keydown',{code:'KeyD'});
    await page.clock.runFor(100);
    const before=await inspect(page);assert.ok(before.frame.steps>0&&before.frame.pressedControls.includes('right'));
    await send('keydown',{editable:true,code:'KeyQ',action:'sample',mode:'throw',marker:secret});
    await send('device-sample',{action:'sample',mode:'throw'});
    await page.clock.runFor(20);
    const frozen=await runtimeFailure('input.beforeFrame');
    assert.equal(await page.evaluate(()=>window.inputFaultProbe.flushes),1);
    await send('keyup',{code:'ArrowRight'});await install(inputSource);
    await poll(async()=>(await history()).recent.find(row=>row.seq===frozen.seq)?.recovered?.inputHash).toBe(sourceHash(inputSource));
    const repaired=await inspect(page);assert.equal(repaired.fault,null);assert.deepEqual(repaired.frame.pressedControls,[]);
    assert.equal(repaired.mounts,1);assert.equal(repaired.frame.round,before.frame.round);assert.ok(repaired.sameBody&&repaired.sameCallbacks);
    await page.clock.runFor(100);const running=await inspect(page);
    assert.ok(running.frame.steps>repaired.frame.steps);assert.equal(running.frame.player.x,repaired.frame.player.x);

    // A public subscription and a composing key deduplicate onto the same callback.
    // Its QuickJS command contains both a physical code and a private error payload.
    await install(probe);
    await send('device-sample',{action:'sample',mode:'command'});
    await send('keydown',{composing:true,code:'KeyQ',action:'sample',mode:'command',marker:secret});
    await page.clock.runFor(20);await runtimeFailure('game.input');
    await change(page,{'game.mjs':game+'\n// repair input probe\n'},'direct','applied');
    await poll(async()=>(await active()).length).toBe(0);

    // Both async callbacks are suspended. Complete the text callback first, after
    // an ordinary physical key was delivered, then finish the outstanding public one.
    await send('input',{action:'command',wait:'text',marker:secret});
    await send('keydown',{code:'KeyB',wait:'public'});await release('text');
    await runtimeFailure('game.input');await release('public');
    assert.ok(!JSON.stringify(await history()).includes(secret));
    console.log('PASS input faults: frozen held sources cleared, private async and batched commands/exceptions redacted, concurrent key and custom-event recovery isolated');
  }finally{
    try{await install(inputSource);}finally{await change(page,{'game.mjs':gameSource},'direct','applied');}
  }
}
