// Framework release gate. Only creates a standalone project in a private temporary directory.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn,spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readPublication,sourceHash} from '../framework/runtime/publication.mjs';
import {chromium,expect} from 'playwright/test';
import {verifyFaultHistory,verifyFaultReporting,verifyOfflineBootReport} from './verify-fault-reporting.mjs';
import {verifyInputFaults} from './verify-input-faults.mjs';
import {verifySizeUpgrade} from './verify-size-upgrade.mjs';
import {verifyFramePacing} from './verify-frame-pacing.mjs';
import {verifyHudUpgrade} from './verify-hud-upgrade.mjs';
import {verifyStyleUpgrade} from './verify-style-upgrade.mjs';
import {verifyHangWatchdog,verifyWatchdogBootAndInput} from './verify-hang-watchdog.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)),temp=await mkdtemp(path.join(tmpdir(),'qjs-framework-'));
const safe=await realpath(temp),project=path.join(temp,'starter'),opts={env:{...process.env,ZIG:'intentionally-unavailable'},stdio:'inherit'};
let browser,server;
const read=name=>readFile(path.join(project,name),'utf8');
const inspect=p=>p.evaluate(()=>window.gameLab.inspect());
function replace(text,a,b){assert.ok(text.includes(a),a);return text.replace(a,b);}
function run(args,cwd){const r=spawnSync(process.execPath,args,{...opts,cwd});if(r.error)throw r.error;assert.equal(r.status,0,args.join(' '));}
async function start(){
  server=spawn(process.execPath,['server.mjs'],{cwd:project,env:{...opts.env,PORT:'0'},stdio:['ignore','pipe','pipe']});
  return new Promise((resolve,reject)=>{let log='';const timer=setTimeout(()=>reject(Error('server start timeout: '+log)),12000);
    const fail=e=>{clearTimeout(timer);reject(e);};server.once('error',fail);server.once('exit',c=>fail(Error('server exit '+c+': '+log)));
    server.stderr.on('data',b=>log+=b);server.stdout.on('data',b=>{log+=b;const url=/GAME_URL=(http:\/\/127\.0\.0\.1:\d+\/)/.exec(log)?.[1];if(url){clearTimeout(timer);resolve(url);}});});
}
// Node polls only for asynchronous delivery. A frozen browser clock must never be asked to poll via rAF.
const eventually=fn=>expect.poll(fn,{timeout:12000});
async function open(url,controlled=false){
  const p=await browser.newPage();
  if(controlled){await p.clock.install({time:new Date('2030-01-01T00:00:00Z')});await p.clock.pauseAt(new Date('2030-01-02T00:00:00Z'));}
  await p.goto(url);await eventually(()=>p.evaluate(()=>window.gameLab?.inspect().input?.active)).toBeTruthy();return p;
}
async function publish(files,notes={}){const hold=path.join(project,'.scene-hold');await writeFile(hold,'',{flag:'wx'});try{
  for(const [name,text] of Object.entries(files))await writeFile(path.join(project,name),text);
  for(const [channel,text] of Object.entries(notes))run(['runtime/release-note.mjs',channel,text],project);
}finally{assert.equal(await realpath(hold),path.join(safe,'starter','.scene-hold'));await rm(hold);}}
async function change(p,files,kind,stage,notes){const prior=(await inspect(p)).latestReports.game.bundle;await publish(files,notes);
  await eventually(async()=>(await inspect(p)).latestReports.game.bundle).not.toBe(prior);
  const s=await inspect(p),r=s.latestReports.game;assert.equal(r.kind,kind,JSON.stringify(r));assert.equal(r.stage,stage,JSON.stringify(r));
  assert.equal(s.mounts,1);assert.ok(s.sameBody&&s.sameCallbacks);return s;
}
// Force a complete hold/create/write/remove cycle between reads. No reliance on debounce timing.
async function verifyPublication(){
  const dir=path.join(temp,'batch');await mkdir(dir);
  const base=pathToFileURL(dir+path.sep),hold=new URL('.scene-hold',base);
  const files=['game','paint'].map(f=>new URL(f,base));
  await Promise.all(files.map(f=>writeFile(f,'old')));
  let first=true;
  const batch=await readPublication(base,files,async f=>{
    const source=await readFile(f,'utf8');
    if(f===files[0]&&first){
      first=false;await writeFile(hold,'',{flag:'wx'});
      await Promise.all(files.map(file=>writeFile(file,'new release')));
      assert.equal(await realpath(hold),path.join(safe,'batch','.scene-hold'));await rm(hold);
    }
    return source;
  },()=>0); // File stamps must work even if the watcher coalesces the whole batch.
  assert.deepEqual(batch.map(r=>r.value),['new release','new release']);
  // A batch that begins during the scan and stays open must suppress even a read-error offer.
  const pending=await readPublication(base,files,async file=>{
    if(file===files[0]){await writeFile(hold,'',{flag:'wx'});throw Error('partial save');}
    return readFile(file,'utf8');
  },()=>0);
  assert.equal(pending,null);
  assert.equal(await readPublication(base,files,()=>assert.fail('held source read'),()=>0),null);
}
try{
  await verifyFaultHistory();
  await verifyPublication();
  if(!process.env.npm_execpath)throw Error('请使用 npm run verify:upgrade 执行验收');
  run([process.env.npm_execpath,'run','create:game','--',project,'--title','临时框架验收'],root);
  run([process.env.npm_execpath,'ci','--no-audit','--no-fund'],project);
  assert.equal(JSON.parse(await read('package.json')).scripts.start,'node server.mjs');
  const url=await start();browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  await verifyOfflineBootReport(browser,url);
  const watchdogPage=await open(url);
  try{await verifyHangWatchdog({page:watchdogPage,url,stage:'draw.submit'});}
  finally{await watchdogPage.close();}
  const watchdogInputSource=await read('input.mjs');
  await verifyWatchdogBootAndInput({browser,url,source:watchdogInputSource,publish:source=>publish({'input.mjs':source})});
  await eventually(async()=>(await fetch(new URL('status',url)).then(r=>r.json())).input.hash).toBe(sourceHash(watchdogInputSource));
  const diagnosticPage=await open(url,true);
  try{await verifyFaultReporting({page:diagnosticPage,url,source:await read('game.mjs'),change,inspect});}
  finally{await diagnosticPage.close();}
  const inputPage=await open(url,true);
  try{await verifyInputFaults({page:inputPage,url,inputSource:await read('input.mjs'),gameSource:await read('game.mjs'),publish,change,inspect});}
  finally{await inputPage.close();}
  const sizePage=await open(url,true);
  try{await verifySizeUpgrade({page:sizePage,url,source:await read('game.mjs'),inspect,change});}
  finally{await sizePage.close();}
  await verifyFramePacing(browser,{dir:project,url},'2d');
  const perfPage=await open(url,true);
  try{
    const panel=perfPage.locator('.qjs-performance-panel');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveCSS('position','absolute');
    await expect(panel).toHaveCSS('pointer-events','none');
    assert.equal(await panel.evaluate(p=>p.parentElement.querySelector('#board')?.id),'board');
    await expect(panel).toContainText(/GPU\s*不可用/);
    await expect(panel).toHaveAttribute('data-phase','ready');
    await perfPage.locator('#primary').evaluate(button=>button.click());
    await perfPage.clock.runFor(900);
    await expect(panel).toHaveAttribute('data-phase','playing');
    await expect(panel).toContainText(/帧间隔\s*\d+[.]\d+\s*ms/);
    await expect(panel).toContainText(/CPU\s*\d+[.]\d+\s*ms/);
    for(const label of ['输入','玩法','更新','提交','HUD'])await expect(panel).toContainText(new RegExp(`${label}\\s*\\d+\\.\\d{2}`));
    await expect(panel).toContainText(/物理\s*—/);
    // The adapter's bare board pointerdown handler focuses the canvas without sending a command.
    // Advance the test clock only inside that callback so its CPU cost has exactly one source.
    await perfPage.evaluate(()=>{
      const board=document.getElementById('board'), now=performance.now.bind(performance);
      let workMs=0;
      Object.defineProperty(performance,'now',{configurable:true,value:()=>now()+workMs});
      board.focus=()=>{workMs+=12;};
      try { board.dispatchEvent(new PointerEvent('pointerdown')); } finally { delete board.focus; }
    });
    await perfPage.clock.runFor(200);
    const inputTiming=await panel.innerText();
    const inputMs=Number(/输入\s+(\d+\.\d+)/.exec(inputTiming)?.[1]);
    const cpuMs=Number(/CPU\s+(\d+\.\d+)/.exec(inputTiming)?.[1]);
    assert.ok(inputMs>0 && cpuMs>=inputMs, `isolated device work belongs to input and total CPU: ${inputTiming}`);
    await perfPage.keyboard.press('Escape');await perfPage.clock.runFor(100);
    await expect(panel).toHaveAttribute('data-phase','paused');
    const paused=await panel.innerText();
    await perfPage.clock.runFor(2000);
    assert.equal(await panel.innerText(),paused,'no frame or timer samples an idle game');
    assert.doesNotMatch(paused,/NaN|三角面/);
    console.log('PASS performance panel: Canvas 2D, passive overlay, mean frame and CPU times, unavailable GPU and stable pause');
  }finally{await perfPage.close();}
  const p=await open(url,true);assert.equal((await fetch(url+'edit/sessions')).status,404); // opt-in tools are off
  const feed=p.locator('#release-feed'), entries=feed.locator('.release-note');
  assert.equal(await feed.count(),1);assert.equal(await entries.count(),0);
  await feed.evaluate(log=>{
    window.addedReleaseNotes=[];
    new MutationObserver(records=>{for(const r of records)for(const n of r.addedNodes)window.addedReleaseNotes.push(n.textContent);}).observe(log,{childList:true});
  });
  await p.keyboard.down('ArrowRight');await p.clock.runFor(200);assert.ok((await inspect(p)).frame.player.x>106);
  await p.keyboard.up('ArrowRight');await p.keyboard.press('Escape');
  const old=await inspect(p);assert.equal(old.frame.phase,'paused');assert.ok(old.frame.steps>0);
  const initial=await read('game.mjs'),code=replace(replace(initial,'function speed(){return 3;}','function speed(){return 6;}'),"KeyD:'right'","KeyD:'right',KeyL:'right'");
  const sceneSummary='移动速度已提高，支持 <L> 键向右';
  const a=await change(p,{'game.mjs':code},'direct','applied',{scene:sceneSummary});
  assert.equal(await entries.first().textContent(),sceneSummary);assert.equal(await entries.locator('*').count(),0);
  const bounds=await p.locator('#board').boundingBox(),note=await entries.first().boundingBox();
  assert.ok(note.x>=bounds.x+bounds.width/2 && note.y>=bounds.y && note.y<bounds.y+40);
  assert.equal(await entries.first().evaluate(el=>getComputedStyle(el).pointerEvents),'none');
  assert.deepEqual(a.frame.player,old.frame.player);assert.equal(a.frame.steps,old.frame.steps);
  assert.equal(a.frame.round,old.frame.round);assert.equal(a.frame.score,old.frame.score);assert.equal(a.input.active,old.input.active);assert.equal(a.frame.speed,6);assert.ok(a.frame.captureKeys.includes('KeyL'));
  await p.keyboard.press('Escape');await p.keyboard.down('l');assert.ok((await inspect(p)).frame.pressedControls.includes('right'));await p.keyboard.up('l');await p.keyboard.press('Escape');
  const before=await inspect(p),upgrade=replace(code,'dataVersion:1,migrationFields:[]',"dataVersion:2,migrationFields:['checkpoint'],checkpoint:state.checkpoint??0");
  const policy=`export function migrate(scene,target){if(scene.dataVersion!==1||target.dataVersion!==2)throw Error('unknown transition');return {checkpoint:scene.steps};}`;
  const originalPolicy=await read('migration.mjs');
  const throwingPolicy=['// Authored migration with leading comments.','','export function migrate(scene,target){',"  throw Error('migration fixture');",'}'].join('\n');
  const thrown=await change(p,{'game.mjs':upgrade,'migration.mjs':throwingPolicy},'retained','migration.plan');
  assert.match(thrown.latestReports.game.detail,/migration fixture[\s\S]*at migrate \(migration\.mjs:4:\d+\)/);
  assert.deepEqual(thrown.frame,before.frame);assert.equal(thrown.revision,before.revision);
  const invalid='export function migrate(scene,target){return {undeclared:1};}';
  const bad=await change(p,{'game.mjs':upgrade,'migration.mjs':invalid},'retained','migration.plan');assert.deepEqual(bad.frame,before.frame);assert.equal(bad.bundle,before.bundle);assert.equal(bad.revision,before.revision);
  const restored=await change(p,{'game.mjs':code,'migration.mjs':originalPolicy},'synced','sync');
  assert.deepEqual(restored.frame,before.frame);assert.equal(restored.bundle,before.bundle);
  assert.equal(restored.edition,before.edition);assert.equal(restored.revision,before.revision);
  assert.match(await p.locator('#notice').textContent(),/已与当前局同步/);
  const restoredOffer=await fetch(url+'scene').then(r=>r.json());
  assert.equal(restoredOffer.bundle,before.bundle);assert.ok(!Object.hasOwn(restoredOffer,'summary'),'manual scene rollback replayed old label');
  const latest=restored.latestReports.game;
  await eventually(async()=>{
    const status=await fetch(url+'status').then(r=>r.json());
    return status.reports.some(r=>(r.channel??'game')==='game'&&r.session===latest.session&&r.kind==='synced'&&r.receiptSequence===latest.receiptSequence);
  }).toBe(true);
  // A late request from the preceding rejection must not overwrite the synchronized receipt.
  const recorded=await p.evaluate(async stale=>{
    const response=await fetch('/receipt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(stale)});
    if(!response.ok)throw Error('receipt rejected');
    return (await fetch('/status').then(r=>r.json())).reports.find(r=>(r.channel??'game')==='game'&&r.session===stale.session);
  },bad.latestReports.game);
  assert.equal(recorded.receiptSequence,latest.receiptSequence);assert.equal(recorded.kind,'synced');
  const globalView=replace(code,'speed:speed(),player:', 'best:globalThis.best??0,speed:speed(),player:');
  const unproven=await change(p,{'game.mjs':globalView},'retained','preflight.project');
  assert.deepEqual(unproven.frame,before.frame);assert.equal(unproven.revision,before.revision);
  const interruptedCode=replace(code,'state.steps++;','for(let i=0;i<450000;i++)state.steps++;');
  const interrupted=await change(p,{'game.mjs':interruptedCode},'retained','preflight.sample');
  assert.match(interrupted.latestReports.game.detail,/interrupt|budget|超时|预算/i);
  assert.deepEqual(interrupted.frame,before.frame);assert.equal(interrupted.bundle,before.bundle);
  const paint=await read('renderer.mjs'),invalidPaint=replace(paint,'const {x,y}=frame.player;',"if(frame.phase==='paused'&&frame.checkpoint>0)throw Error('projection rejected');const {x,y}=frame.player;");
  const rejected=await change(p,{'game.mjs':upgrade,'renderer.mjs':invalidPaint,'migration.mjs':policy},'retained','preflight.paint');assert.deepEqual(rejected.frame,before.frame);assert.equal(rejected.revision,before.revision);
  assert.deepEqual(await p.evaluate(()=>window.addedReleaseNotes),[sceneSummary]); // refusals and sync stay silent
  const b=await change(p,{'renderer.mjs':paint},'migrated','applied');assert.notEqual(await entries.first().textContent(),sceneSummary);
  assert.equal(b.frame.checkpoint,before.frame.steps);assert.deepEqual(b.frame.player,before.frame.player);assert.equal(b.frame.score,before.frame.score);assert.equal(b.frame.round,before.frame.round);
  const noReplay=await change(p,{'migration.mjs':"export function migrate(scene,target){throw Error('unexpected rerun');}"},'direct','applied');assert.deepEqual(noReplay.frame,b.frame);assert.equal(noReplay.revision,b.revision);
  assert.equal(await entries.first().textContent(),'迁移策略已更新');
  const inputSource=await read('input.mjs'),inputA=inputSource+'\n// release A\n';
  const inputReleases=[[inputA,'输入适配器更新 A'],[inputSource+'\n// release B\n'],[inputA],[inputSource+'\n// release C\n','输入适配器更新 C']];
  const added=()=>p.evaluate(()=>window.addedReleaseNotes),expected=await added();
  for(const [source,summary] of inputReleases){
    // Only advance presentation time explicitly; even four consecutive 1.5s server polls cannot age these rows.
    await p.clock.runFor(250);
    // Manual saves of B and then the exact old A leave A's original note file untouched.
    await publish({'input.mjs':source},summary?{input:summary}:{});
    await eventually(async()=>(await inspect(p)).input.active).toBe(sourceHash(source));
    const state=await inspect(p);assert.equal(state.input.kind,'applied');assert.equal(state.input.summary,summary);
    assert.deepEqual(state.frame,b.frame);assert.equal(state.mounts,1);assert.ok(state.sameBody&&state.sameCallbacks);
    expected.push(summary??'输入已更新');
    assert.deepEqual(await added(),expected); // observer records actual insertions, even when labels repeat
    assert.deepEqual(await entries.allTextContents(),expected.slice(-3).reverse());
  }
  // B, restored A and C were born 250ms apart. Each expires at its own 3000ms deadline, with gameplay paused.
  const remaining=expected.slice(-3).reverse();
  await p.clock.runFor(2499);assert.deepEqual(await entries.allTextContents(),remaining);
  for(const step of [1,250,250]){
    await p.clock.runFor(step);remaining.pop();assert.deepEqual(await entries.allTextContents(),remaining);
  }
  assert.deepEqual((await inspect(p)).frame,b.frame);
  const fresh=await open(url);assert.equal((await inspect(fresh)).frame.checkpoint,0);assert.equal(await fresh.locator('#release-feed .release-note').count(),0);
  await verifyStyleUpgrade(p,fresh,await read('style.css'),source=>writeFile(path.join(project,'style.css'),source));
  await fresh.close();
  await verifyHudUpgrade(p,await read('game.mjs'),source=>publish({'game.mjs':source}),()=>p.clock.runFor(120));
  console.log(`PASS standalone: stable multi-file publication, direct/applied, retained + revert/synced without stale scene label, stale receipt ignored, unproven projection and over-budget candidate retained, failed paint retained, migrated/applied; round=${b.frame.round}, steps=${b.frame.steps}, mounts=${b.mounts}, identities preserved, input A→B→A manual rollback used default note, paused feed newest-first/limit 3/3000ms expiry, fresh defaults`);
}finally{
  await browser?.close();if(server&&server.exitCode===null&&server.signalCode===null){const done=once(server,'exit');server.kill();await done;}
  if(await realpath(temp)===safe&&path.dirname(safe)===await realpath(tmpdir())&&path.basename(safe).startsWith('qjs-framework-'))await rm(safe,{recursive:true});
}
