// Shared release gate for an already generated, running disposable starter. No live project,
// VM inspection hooks, production counters or extra dev server needed. Separate probe page.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,realpath,rm} from 'node:fs/promises';
import path from 'node:path';
const digest=s=>createHash('sha256').update(s).digest('hex').slice(0,16);

// Boot with real rAF (including Three's GPU initialization). Then control *all* callbacks
// and timestamps as one display, without assuming a particular name for the player's loop.
function installProbe(){
  const nativeRAF=window.requestAnimationFrame.bind(window),nativeCancel=window.cancelAnimationFrame.bind(window);
  const pending=new Map(),ambient=new Set();let next=0,manual=false,now=0;
  function fire(id,time){const entry=pending.get(id);if(entry){pending.delete(id);entry.cb(time);}}
  window.requestAnimationFrame=cb=>{
    const id=++next,entry={cb};pending.set(id,entry);
    if(!manual)entry.native=nativeRAF(time=>fire(id,time));return id;
  };
  window.cancelAnimationFrame=id=>{const entry=pending.get(id);if(entry?.native!==undefined)nativeCancel(entry.native);pending.delete(id);};
  const gate=window.pacingGate={events:[],
    advance(){now+=17;for(const id of [...pending.keys()])fire(id,now);},
    freeze(){manual=true;now=performance.now();for(const e of pending.values())if(e.native!==undefined)nativeCancel(e.native);
      this.advance();this.advance();for(const e of pending.values())ambient.add(e.cb);this.events=[];},
    // An idle host must not keep scheduling callbacks, even one that paints nothing. Three
    // keeps an independent rAF; don't mistake the engine's already-running clock for the host.
    pendingGameCallbacks(){return [...pending.values()].filter(e=>!ambient.has(e.cb)).length;},
    frame(f){if(manual)this.events.push({kind:'frame',phase:f.phase,steps:f.steps,held:[...f.pressedControls]});},
    inInput:false,inputRaster:0,
    inInputStack(fn){this.inInput=true;try{return fn();}finally{this.inInput=false;}},
    key(type,code){this.inInputStack(()=>window.dispatchEvent(new KeyboardEvent(type,{code,bubbles:true,cancelable:true})));},
  };
  // Include private staging draws: Canvas fills its scratch target; Three copies its GPU
  // draw buffer to a private snapshot. Counting only visible copies would miss an eager stage.
  for(const op of ['drawImage','fillRect']){
    const original=CanvasRenderingContext2D.prototype[op];
    CanvasRenderingContext2D.prototype[op]=function(...args){
      const result=original.apply(this,args);if(manual&&gate.inInput)gate.inputRaster++;
      if(manual&&op==='drawImage'&&this.canvas.id==='board')gate.events.push({kind:'present'});return result;
    };
  }
}

export async function verifyFramePacing(browser,{dir,url},dimension){
  const file=path.join(dir,'input.mjs'),hold=path.join(dir,'.scene-hold'),original=await readFile(file,'utf8');
  const head='export function installInput(api) {';assert.ok(original.includes(head),'starter adapter signature');
  const probeInput=original.replace(head,head+`
    const gate=window.pacingGate;
    const flush=()=>{
      gate.events.push({kind:'flush'}); // A stale owner's *callback*, not just its commands, must be suppressed.
      gate.inInputStack(()=>{
        api.command({v:1,type:'keyup',code:'ArrowRight'});
        api.command({v:1,type:'keydown',code:'ArrowLeft'});
      });
    };
    gate.queue=()=>api.beforeFrame(flush);
  `);
  async function publish(source){
    await writeFile(hold,'',{flag:'wx'});
    try{await writeFile(file,source);}finally{assert.equal(await realpath(hold),path.join(await realpath(dir),'.scene-hold'));await rm(hold);}
  }
  const page=await browser.newPage({reducedMotion:'reduce'});
  const waitForInput=hash=>page.waitForFunction(hash=>window.gameLab?.inspect().input?.active===hash,hash,{polling:100,timeout:30000});
  const kinds=r=>r.map(e=>e.kind);
  let restored=false;
  try{
    await page.addInitScript(installProbe);
    // Observe the exact frame handed to presentation, not vm.frame() sampled after the fact.
    // Route only the disposable page's entry; leave the generated host and graphics code untouched.
    const entry=await readFile(path.join(dir,'main.mjs'),'utf8');
    const imported="import {startPlayer} from '/player.mjs';";assert.ok(entry.includes(imported),'starter page entry');
    await page.route(new URL('main.mjs',url).href,r=>r.fulfill({contentType:'text/javascript',body:
      entry.replace(imported,"import {startPlayer as boot} from '/player.mjs';\nfunction startPlayer(options){return boot({...options,onFrame:f=>window.pacingGate.frame(f)});}")}));
    await publish(probeInput);await page.goto(url);await waitForInput(digest(probeInput));
    if(dimension==='3d')await page.waitForFunction(()=>window.gameLab?.inspect().latestReports.render?.stage==='render.synced',null,{polling:100,timeout:30000});
    const boot=await page.evaluate(()=>window.gameLab.inspect());assert.equal(boot.frame.phase,'ready');assert.equal(boot.surface.dimension,dimension);
    if(dimension==='2d')assert.equal(boot.surface.backend,'canvas2d');else assert.ok(['webgpu','webgl2'].includes(boot.surface.backend));
    const start=await page.evaluate(()=>{
      const g=window.pacingGate;g.freeze();g.key('keydown','ArrowLeft');
      const immediate=window.gameLab.inspect().frame,inlineEvents=g.events.splice(0);
      g.advance();return {immediate,inlineEvents,first:g.events.splice(0)};
    });
    assert.equal(start.immediate.phase,'playing');assert.deepEqual(start.immediate.pressedControls,['left']);
    assert.deepEqual(start.inlineEvents,[],'VM input must be synchronous, but not drawing');assert.deepEqual(kinds(start.first),['present','frame']);
    const burst=await page.evaluate(()=>{
      const g=window.pacingGate;g.key('keyup','ArrowLeft');g.key('keydown','ArrowRight');
      g.queue();g.queue();const inlineEvents=g.events.splice(0),prior=window.gameLab.inspect().frame;
      g.advance();return {prior,inlineEvents,events:g.events.splice(0)};
    });
    assert.deepEqual(burst.prior.pressedControls,['right']);assert.deepEqual(burst.inlineEvents,[]);
    assert.deepEqual(kinds(burst.events),['flush','present','frame'],'two registrations of one flush, multiple inputs and a fixed tick must produce just one visible submission');
    const submitted=burst.events.at(-1);assert.ok(submitted.steps>burst.prior.steps,'verify the tested callback actually included a fixed tick');
    assert.deepEqual(submitted.held,['left'],'input from the flush must reach this submitted frame, not the next');
    const paused=await page.evaluate(()=>{
      const g=window.pacingGate;g.key('keydown','Escape');const immediate=window.gameLab.inspect().frame,inline=g.events.splice(0);
      g.advance();const final=g.events.splice(0),pending=g.pendingGameCallbacks();
      g.advance();g.advance();return {immediate,inline,final,pending,idle:g.events.splice(0)};
    });
    assert.equal(paused.immediate.phase,'paused');assert.deepEqual(paused.inline,[]);assert.deepEqual(kinds(paused.final),['present','frame']);
    assert.equal(paused.final.at(-1).phase,'paused');assert.equal(paused.final.at(-1).steps,submitted.steps);
    assert.equal(paused.pending,0,'paused host scheduled another callback');assert.deepEqual(paused.idle,[]);
    // Queue while idle, revoke the adapter via real SSE before the display slot, then try
    // to queue again through the retained old function. Neither registration may execute.
    await page.evaluate(()=>window.pacingGate.queue());await publish(original);restored=true;await waitForInput(digest(original));
    const retired=await page.evaluate(()=>{
      const g=window.pacingGate;g.queue();g.advance();g.advance();return {inputRaster:g.inputRaster,events:g.events,pending:g.pendingGameCallbacks(),state:window.gameLab.inspect()};
    });
    assert.equal(retired.inputRaster,0,'a private stage or visible drawing ran on the synchronous input stack');
    assert.ok(!retired.events.some(e=>e.kind==='flush'),'revoked adapter ran a queued beforeFrame callback');
    assert.equal(retired.pending,0);assert.equal(retired.state.fault,null);assert.equal(retired.state.mounts,1);assert.ok(retired.state.sameBody&&retired.state.sameCallbacks);
    console.log(`PASS ${dimension}/${boot.surface.backend} host pacing: VM input immediate, deduplicated beforeFrame + fixed tick → one visible submit, latest input in frame, paused idle, retired callback suppressed`);
  }finally{try{await page.close();}finally{if(!restored)await publish(original);}}
}
