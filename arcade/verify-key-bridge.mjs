import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';

// Exercise the same /player.js boundary as an already-open pre-I-key page.
export async function verifyLegacyKeyBridge(browser,url){
  const legacy=await browser.newPage();
  try{
    const currentHost=await readFile(new URL('scene-player.js',import.meta.url),'utf8');
    const startLine=currentHost.indexOf("  document.addEventListener('keydown',");
    const endLine=currentHost.indexOf("  for(const b of document.querySelectorAll('[data-dir]'))",startLine);
    assert.ok(startLine>=0&&endLine>startLine);
    const oldListener="  document.addEventListener('keydown',e=>{if(e.repeat||e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return;const d=keys[e.key.toLowerCase()];if(d){e.preventDefault();command(d)}else if(e.code==='Space'&&(e.target===board||e.target===document.body)){e.preventDefault();command('toggle')}});\n";
    const htmlScript=(currentHost.slice(0,startLine)+oldListener+currentHost.slice(endLine)).replace('owned.prepare(first.bindings)','owned.prepare([])'); // The old document never owned I/P DOM listeners.
    await legacy.route(url+'player.js',r=>r.fulfill({contentType:'text/javascript',body:htmlScript}));
    let navigations=0;legacy.on('framenavigated',f=>{if(f===legacy.mainFrame())navigations++});
    await legacy.goto(url);await legacy.waitForFunction(()=>!!window.orchard);
    await legacy.clock.install({time:new Date('2026-01-01T12:00:00Z')});await legacy.clock.pauseAt(new Date('2026-01-01T12:00:01Z'));
    const state=()=>legacy.evaluate(()=>orchard.inspect());
    await legacy.locator('#board').focus();await legacy.keyboard.press('ArrowRight');await legacy.clock.runFor(526);
    const start=await state();assert.equal(start.frame.score,10);
    await legacy.keyboard.press('i');assert.deepEqual((await state()).frame,start.frame);
    const cdp=await legacy.context().newCDPSession(legacy);
    const bridge=await readFile(new URL('legacy-key-bridge.js',import.meta.url),'utf8');
    await cdp.send('Debugger.enable');
    const line=htmlScript.slice(0,startLine).split('\n').length-1;
    await cdp.send('Debugger.setBreakpointByUrl',{url:url+'player.js',lineNumber:line,columnNumber:oldListener.indexOf('if(e.repeat')});
    const paused=once(cdp,'Debugger.paused',{signal:AbortSignal.timeout(4000)});const press=legacy.keyboard.press('i');
    try{
      const [event]=await paused;
      const evaluate=()=>cdp.send('Debugger.evaluateOnCallFrame',{callFrameId:event.callFrames[0].callFrameId,expression:bridge,returnByValue:true});
      const first=await evaluate();assert.equal(first.exceptionDetails,undefined,JSON.stringify(first.exceptionDetails));assert.match(first.result.value,/继续运行/);
      const repeat=await evaluate();assert.equal(repeat.result.value,'I / P 键过渡监听已注册');
    }finally{await cdp.send('Debugger.disable');await press;await cdp.detach()}
    assert.deepEqual((await state()).frame,start.frame);
    await legacy.keyboard.press('i');const reversed=await state();
    assert.deepEqual(reversed.frame.body,start.frame.body.slice().reverse());assert.equal(reversed.frame.score,start.frame.score);assert.equal(reversed.frame.direction,3);
    assert.equal(reversed.mounts,1);assert.ok(reversed.sameBody&&reversed.sameCallbacks);assert.equal(navigations,1);
    await legacy.keyboard.press('p');assert.deepEqual((await state()).frame,start.frame);
    await legacy.evaluate(()=>document.getElementById('board')[Symbol.for('orchard.legacy-key-i')].abort());
    await legacy.keyboard.press('i');await legacy.keyboard.press('p');assert.deepEqual((await state()).frame,start.frame);
    await legacy.keyboard.press('ArrowUp');await legacy.clock.runFor(reversed.frame.speed);assert.equal((await state()).frame.direction,0);
    return {navigations,mounts:reversed.mounts,score:reversed.frame.score};
  }finally{await legacy.close()}
}
