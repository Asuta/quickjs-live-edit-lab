// A bounded, test-only block on a disposable page. The assertion runs from Node while the page is blocked.
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';

async function query(url,path){
  const response=await fetch(new URL(path,url),{signal:AbortSignal.timeout(2000)});
  assert.ok(response.ok,`${path} HTTP ${response.status}`);return response.json();
}
async function findTrace(url,session,check,timeout=10000){
  const end=performance.now()+timeout;
  let last;
  for(;;){
    try{
      const {traces:[trace]}=await query(url,`/hang-trace?session=${session}`);
      if(trace&&check(trace))return trace;
      last=JSON.stringify(trace);
    }catch(error){
      if(error.name!=='TimeoutError'&&!(error instanceof TypeError&&error.message==='fetch failed'))throw error;
      last=String(error);
    }
    assert.ok(performance.now()<end,`watchdog did not reach expected state: ${last}`);
    await delay(120);
  }
}
async function blockPrivateCanvas(page,method){
  await page.evaluate(method=>{
    const prototype=CanvasRenderingContext2D.prototype, original=prototype[method];
    prototype[method]=function(...args){
      if(this.canvas.id!=='board'){
        prototype[method]=original;
        const end=performance.now()+6500;
        while(performance.now()<end){} // finite and restricted to this isolated browser page
        window.watchdogProbeReturned=true;
      }
      return original.apply(this,args);
    };
  },method);
}

export async function verifyHangWatchdog({page,url,stage}){
  const {isolated,session,bundle,render,backend}=await page.evaluate(()=>{
    const game=window.gameLab.inspect();
    return {isolated:crossOriginIsolated,session:game.latestReports.game.session,bundle:game.bundle,
      render:game.render?.hash,backend:game.surface.backend};
  });
  assert.equal(isolated,true,'the generated game serves an isolated document');
  const trace=check=>findTrace(url,session,check);
  const ready=await trace(t=>t.connected&&t.state==='idle'&&t.bundle===bundle&&t.backend===backend);
  if(render)assert.equal(ready.render,render);
  const click=id=>page.locator(`#${id}`).evaluate(el=>el.click());
  await click('primary');await trace(t=>t.state==='responsive'&&t.last.steps>0);
  await click('pause');assert.equal(await page.evaluate(()=>window.gameLab.inspect().frame.phase),'paused');
  const paused=await trace(t=>t.state==='idle'&&t.last.seq>ready.last.seq);
  const later=await trace(t=>t.state==='idle'&&t.last.seq===paused.last.seq&&t.last.ageMs>=2700);
  assert.equal(later.lastStall,null,'pause is not a stall');

  await blockPrivateCanvas(page,stage==='draw.copy'?'drawImage':'fillRect');
  await page.evaluate(()=>{setTimeout(()=>document.querySelector('#primary').click(),0);});
  const stall=await trace(t=>t.state==='suspected-stall'&&t.last.stage===stage);
  assert.equal(stall.session,session);assert.equal(stall.bundle,bundle);assert.equal(stall.backend,backend);
  assert.ok(stall.last.ageMs>=2500&&stall.last.ageMs<6500,'the synchronous operation had not returned yet');
  assert.ok(stall.checkpoints.some(p=>p.stage==='frame.encoded'));
  assert.ok(stall.checkpoints.some(p=>p.stage==='scene.update'));
  assert.equal(stall.lastStall.last.seq,stall.last.seq);
  const status=await query(url,'/status');assert.ok(status.capabilities.hangWatchdog);
  assert.equal(status.hangTrace.find(t=>t.session===session).lastStall.last.stage,stage);
  assert.equal(status.faults.active.some(f=>f.session===session),false,'a stall is not a JS exception');

  const recovered=await trace(t=>t.state==='responsive'&&t.last.seq>stall.last.seq);
  assert.equal(await page.evaluate(()=>window.watchdogProbeReturned),true);
  assert.equal(recovered.lastStall.last.seq,stall.last.seq);
  await page.close();
  const disconnected=await trace(t=>!t.connected);
  assert.equal(disconnected.lastStall.last.seq,stall.last.seq);
  console.log(`PASS ${backend} watchdog: paused idle, ${stage} reported at ${stall.last.ageMs}ms while blocked; retained after recovery and closing`);
}

export async function verifyWatchdogBootAndInput({browser,url,source,publish}){
  const page=await browser.newPage();
  let changed=false;
  try{
    await page.addInitScript(()=>{
      let hidden=true;
      Object.defineProperty(document,'hidden',{get:()=>hidden});
      window.watchdogShow=()=>{hidden=false;document.dispatchEvent(new Event('visibilitychange'));};
    });
    // Switch while the game's async boot is blocked, before it installs the gameplay listener.
    await page.route(new URL('/engine.wasm',url).href,async route=>{
      await page.evaluate(()=>window.watchdogShow());await route.continue();
    });
    await page.goto(url);
    await page.waitForFunction(()=>window.gameLab?.inspect().input?.active);
    const session=await page.evaluate(()=>window.gameLab.inspect().latestReports.game.session);
    const trace=check=>findTrace(url,session,check);
    const idle=await trace(t=>t.connected&&t.state==='idle'&&t.checkpoints.some(p=>p.stage==='input.install'));
    assert.equal(idle.lastStall,null);
    const entry='export function installInput(api) {';
    const blocked=source.replace(entry,`${entry}\n  {const end=performance.now()+6500;while(performance.now()<end){}}`);
    assert.notEqual(blocked,source);
    changed=true;
    await publish(blocked);
    const stall=await trace(t=>t.state==='suspected-stall'&&t.last.stage==='input.install');
    assert.ok(stall.last.seq>idle.last.seq);
    assert.ok(stall.last.ageMs>=2500&&stall.last.ageMs<6500);
    const recovered=await trace(t=>t.state==='idle'&&t.last.seq>stall.last.seq);
    assert.equal(recovered.lastStall.last.seq,stall.last.seq);
    console.log('PASS watchdog: visibility switched during boot, input installation blocked a previously idle page, idle resumed');
  }finally{try{await page.close();}finally{if(changed)await publish(source);}}
}

export async function verifyWatchdogLocalRender({page,url,currentSource,nextSource,nextHash,publish}){
  const initial=await page.evaluate(()=>window.gameLab.inspect());
  const session=initial.latestReports.game.session,render=initial.render.hash;
  const trace=check=>findTrace(url,session,check);
  await trace(t=>t.connected&&t.state==='idle'&&t.render===render);
  try{
    await blockPrivateCanvas(page,'drawImage');
    await publish(nextSource);
    const stall=await trace(t=>t.state==='suspected-stall');
    assert.equal(stall.last.stage,'draw.copy');
    assert.equal(stall.render,render,'the prior render is still mounted during the stall');
    assert.equal(stall.bundle,initial.bundle);
    const candidate={bundle:initial.bundle,render:nextHash};
    assert.deepEqual(stall.last.candidate,candidate);
    assert.ok(stall.lastStall.checkpoints.some(p=>p.stage==='draw.submit'&&p.candidate?.render===nextHash));
    const recovered=await trace(t=>t.state==='idle'&&t.render===nextHash);
    assert.equal(recovered.lastStall.render,render);
    assert.deepEqual(recovered.lastStall.last.candidate,candidate);
    assert.equal(recovered.last.candidate,undefined,'normal checkpoints must not inherit the candidate');
    const applied=await page.evaluate(()=>window.gameLab.inspect());
    assert.equal(applied.render.contextId,initial.render.contextId,'the test must exercise a local part replacement');
    assert.equal(applied.latestReports.render?.stage,'render.applied');
    console.log('PASS watchdog: local Three.js preflight draw.copy carries the candidate hash while retaining the live version');
  }finally{try{await page.close();}finally{await publish(currentSource);}}
}
