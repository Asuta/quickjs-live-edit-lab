// Framework release gate only. Generate/install/start an isolated game outside the checkout;
// never drive a player's page, substitute a fixture world, or synthesize collision facts.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {sourceHash,sceneBundleHash} from '../framework/runtime/publication.mjs';

const npmCli=process.env.npm_execpath;
if(!npmCli)throw Error('请使用 npm run verify:phaser 执行验收');
const root=fileURLToPath(new URL('../',import.meta.url));
const tmpRoot=await realpath(tmpdir()),temp=await mkdtemp(path.join(tmpRoot,'qjs-phaser-gate-'));
const project=path.join(temp,'standalone'),env={...process.env,ZIG:'intentionally-unavailable'};
const read=name=>readFile(path.join(project,name),'utf8');
let browser,server,serverClosed;

function npm(cwd,...args){
  const r=spawnSync(process.execPath,[npmCli,...args],{cwd,env,stdio:'inherit',timeout:300000,killSignal:'SIGKILL'});
  if(r.error)throw r.error;assert.equal(r.status,0,`npm ${args.join(' ')}`);
}
function bounded(p,ms,reason){
  let timer;
  return Promise.race([p,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(reason())),ms);})]).finally(()=>clearTimeout(timer));
}
async function start(){
  // npm start itself has shell/server descendants. Use a private process group on Unix,
  // and terminate just this npm PID's descendant tree on Windows.
  server=spawn(process.execPath,[npmCli,'start'],{cwd:project,env:{...env,PORT:'0'},stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});
  serverClosed=new Promise(resolve=>server.once('close',resolve));
  let log='';return bounded(new Promise((resolve,reject)=>{
    const output=b=>{log=(log+b).slice(-8192);const url=/GAME_URL=(http:\/\/127\.0\.0\.1:\d+\/)/.exec(log)?.[1];if(url)resolve(url);};
    server.stdout.on('data',output);server.stderr.on('data',output);
    server.once('error',reject);server.once('exit',(code,signal)=>reject(Error(`npm start exited (${code??signal}): ${log}`)));
  }),20000,()=>`npm start timeout: ${log}`);
}
async function stop(){
  if(!server?.pid)return;
  if(server.exitCode===null&&server.signalCode===null){
    if(process.platform==='win32'){
      const r=spawnSync('taskkill.exe',['/pid',String(server.pid),'/t','/f'],{timeout:8000,encoding:'utf8'});
      if(r.error)throw r.error;if(r.status!==0)console.warn(`taskkill: ${r.stderr||r.stdout}`);
    }else process.kill(-server.pid,'SIGKILL');
  }
  await bounded(serverClosed,8000,()=>`npm start PID ${server.pid} did not close`);
}
function executablePath(){
  if(process.env.CHROMIUM_PATH)return process.env.CHROMIUM_PATH;
  const bundled=chromium.executablePath();
  if(!existsSync(bundled)&&process.platform==='win32'){
    const chrome=path.join(process.env.ProgramFiles||'C:/Program Files','Google','Chrome','Application','chrome.exe');
    if(existsSync(chrome))return chrome;
  }
  return bundled;
}
function replaceOnce(s,old,replacement){assert.equal(s.split(old).length,2,`expected one '${old}' in generated game`);return s.replace(old,replacement);}

// Keep actual objects inside Chromium. Only finite data and reference-comparison results
// cross the transport: comparing serialized copies or adapter-assigned labels is not identity.
async function capture(page){
  return page.evaluateHandle(async()=>{
    const P=await import('/phaser.esm.js');
    const {sceneKey,objects}=window.gameLab.inspect().host;
    const {game,scene,world,orb,body}=objects;
    if(!(game instanceof P.Game&&scene instanceof P.Scene&&world instanceof P.Physics.Arcade.World&&body instanceof P.Physics.Arcade.Body))throw Error('expected a real Phaser Game/Scene/Arcade World/Body');
    const stage=document.querySelector('main > section.stage'),wrap=stage?.querySelector('.board-wrap'),board=wrap?.querySelector('#board');
    if(!board||game.canvas!==board)throw Error('the generated HTML stage no longer owns the Phaser canvas');
    const witness={stage,wrap,board,game,sceneKey,scene,world,orb,body,worldSteps:0,railHits:0};
    // Observe Phaser's own post-step collision flags without modifying physics or input.
    world.on('worldstep',()=>{witness.worldSteps++;if(body.touching.up||body.touching.down||body.blocked.up||body.blocked.down)witness.railHits++;});
    return witness;
  });
}
async function snapshot(page,witness){
  const s=await page.evaluate(old=>{
    const {host,frame,input,bundle,edition,revision,mounts,sameBody,sameCallbacks,fault,latestReports}=window.gameLab.inspect();
    const {game,scene,world,orb,body}=host.objects;
    const same=game===old.game&&scene===old.scene&&world===old.world&&orb===old.orb&&body===old.body;
    const activeBoard=game.canvas===old.board&&document.querySelector('#board')===old.board&&old.board.parentElement===old.wrap&&old.stage.isConnected&&old.stage.contains(old.wrap);
    const active=activeBoard&&game.scene.isActive(old.sceneKey)&&game.scene.getScene(old.sceneKey)===scene&&scene.sys.game===game&&scene.physics.world===world&&world.bodies.contains(body)&&orb.body===body&&body.gameObject===orb;
    const xy=v=>({x:v.x,y:v.y});
    return {frame,input,bundle,edition,revision,mounts,sameBody,sameCallbacks,fault,receipt:latestReports.game,same,active,
      bodyCount:host.crates,crateIds:host.cratePoses.map(entry=>entry.id),
      physics:{steps:host.steps,contacts:host.contacts,position:xy(body.position),center:xy(body.center),velocity:xy(body.velocity),visiblePosition:xy(orb),worldSteps:old.worldSteps,railHits:old.railHits}};
  },witness);
  assert.ok(s.same&&s.active,'the original live Phaser game, scene, world, orb and registered body must remain active');
  assert.equal(s.mounts,1);assert.ok(s.sameCallbacks&&s.sameBody);assert.equal(s.fault,null);
  return s;
}
async function playToContact(page,witness,before,points){
  // The starter bounces off a real Arcade collider. Only press the generated UI buttons;
  // do not move bodies, call VM input/tick, feed fake events, or step a replacement clock.
  await page.locator('#primary').click();
  await page.waitForFunction(count=>window.gameLab.inspect().frame.contacts>count,before.frame.contacts);
  await page.locator('#pause').click();
  await page.waitForFunction(()=>window.gameLab.inspect().frame.phase==='paused'&&!document.querySelector('#primary').disabled);
  const now=await snapshot(page,witness);
  assert.equal(now.frame.phase,'paused');assert.equal(now.frame.round,before.frame.round);
  const ticks=now.frame.steps-before.frame.steps;
  assert.ok(ticks>0);assert.equal(now.physics.worldSteps-before.physics.worldSteps,ticks,'one actual Arcade worldstep per VM live tick');
  assert.equal(now.physics.steps-before.physics.steps,ticks,'host step diagnostics must agree');
  assert.ok(now.physics.railHits>before.physics.railHits,'Phaser itself observed a rail contact');
  const delta=now.physics.contacts-before.physics.contacts;
  assert.ok(delta>0);assert.equal(now.frame.contacts-before.frame.contacts,delta,'host facts reached the same VM lane');
  assert.deepEqual(now.frame.player,now.physics.visiblePosition,'VM pose reflects the actual Phaser orb');
  assert.equal(now.frame.score-before.frame.score,delta*points,'active QuickJS rule scored the physical contacts');
  assert.notEqual(now.physics.velocity.y,0,'test a paused body with momentum, not the spawn defaults');
  return now;
}
async function release(page,witness,old,source,hashes,kind,stage){
  const offered=sceneBundleHash([sourceHash(source),...hashes]);
  const hold=path.join(project,'.scene-hold');await writeFile(hold,'',{flag:'wx'});
  try{await writeFile(path.join(project,'game.mjs'),source);}finally{assert.equal(await realpath(hold),hold);await rm(hold);}
  await page.waitForFunction(({offered,previous})=>{const r=window.gameLab.inspect().latestReports.game;return r.bundle===offered&&r.receiptSequence>previous;},{offered,previous:old.receipt.receiptSequence});
  const now=await snapshot(page,witness),r=now.receipt;
  assert.equal(r.kind,kind,JSON.stringify(r));assert.equal(r.stage,stage,JSON.stringify(r));
  assert.equal(r.session,old.receipt.session);assert.equal(r.mounts,1);assert.ok(r.sameCallbacks&&r.sameBody);
  assert.equal(r.appliedBundle,now.bundle);assert.deepEqual(r.before,r.after);
  for(const k of ['score','steps','round','phase'])assert.equal(r.before[k],old.frame[k],`receipt ${k}`);
  assert.deepEqual(now.physics,old.physics,'preflighting/presenting a paused release must not step, reposition, or reset the body');
  assert.deepEqual(now.input,old.input);return now;
}

async function verify(url,version){
  const page=await browser.newPage();page.setDefaultTimeout(20000);
  page.on('pageerror',e=>console.error('Phaser page error:',e.message));
  await page.goto(url);await page.waitForFunction(()=>window.gameLab?.inspect().input?.active||document.querySelector('#receipt')?.textContent.includes('boot-error'));
  assert.equal(await page.evaluate(()=>window.gameLab?.inspect().latestReports.game.kind),'boot',await page.locator('#receipt').textContent());
  const witness=await capture(page),boot=await snapshot(page,witness);
  assert.equal(boot.frame.phase,'ready');assert.equal(boot.frame.contacts,0);assert.equal(boot.frame.score,0);
  const old=await playToContact(page,witness,boot,1);
  const initial=await read('game.mjs');
  // One release changes both the rule and the declared layout: the new block must
  // appear without a refresh while the orb and the other live bodies keep their pose.
  const withBlock=replaceOnce(initial,"{id:'crate-a',type:'crate'","{id:'crate-x',type:'crate',x:620,y:150,w:30,h:30,color:'#b9d36f'},\n      {id:'crate-a',type:'crate'");
  const good=replaceOnce(withBlock,'function collisionPoints(){return 1;}','function collisionPoints(){return 5;}');
  const hashes=await Promise.all(['renderer.mjs','listeners.json','migration.mjs'].map(async f=>sourceHash(await read(f))));
  const applied=await release(page,witness,old,good,hashes,'direct','applied');
  assert.notEqual(applied.bundle,old.bundle);assert.equal(applied.edition,old.edition+1);
  assert.equal(applied.frame.collisionPoints,5);assert.equal(old.frame.collisionPoints,1);
  assert.equal(applied.bodyCount,old.bodyCount+1,'a declared block must appear without a host edit');
  assert.ok(applied.crateIds.includes('crate-x'),'the new block must be a live Arcade body');
  for(const k of ['round','score','steps','contacts','phase','player','axis','pressedControls','dataVersion'])assert.deepEqual(applied.frame[k],old.frame[k],k);
  const scored=await playToContact(page,witness,applied,5);
  // Valid fresh/shadow frames, invalid *only* when projected onto this nonempty lane.
  const bad=replaceOnce(good,'axis:state.axis','axis:state.contacts>0?2:state.axis');
  const rejected=await release(page,witness,scored,bad,hashes,'retained','preflight.paint');
  assert.match(rejected.receipt.detail,/axis/i,'the paused projection must fail at the host axis validator');
  for(const k of ['bundle','revision','edition','frame'])assert.deepEqual(rejected[k],scored[k],`retained ${k}`);
  assert.equal(rejected.bodyCount,scored.bodyCount,'a retained release must not add or drop blocks');
  const synced=await release(page,witness,rejected,good,hashes,'synced','sync');
  for(const k of ['bundle','revision','edition','frame'])assert.deepEqual(synced[k],scored[k],`synced ${k}`);
  assert.deepEqual(synced.crateIds,scored.crateIds,'sync must not recreate live bodies');
  const resumed=await playToContact(page,witness,synced,5);
  // A missing local engine module must give a boot receipt instead of a blank board.
  // Abort only this separate diagnostic tab's vendor request, not the accepted live lane.
  const missing=await browser.newPage();missing.setDefaultTimeout(20000);
  try{
    await missing.route(new URL('phaser.esm.js',url).href,r=>r.abort());await missing.goto(url);
    await missing.waitForFunction(()=>document.querySelector('#receipt')?.textContent.includes('boot-error'));
    const failure=JSON.parse(await missing.locator('#receipt').textContent());
    assert.equal(failure.kind,'boot-error');assert.equal(failure.stage,'boot.graphics');assert.equal(failure.mounts,0);
    assert.equal(await missing.evaluate(()=>typeof window.gameLab),'undefined');
  }finally{await missing.close();}
  console.log(`PASS Phaser ${version}/Chromium ${browser.version()}: round=${old.frame.round}, old steps=${old.frame.steps}, scores=${old.frame.score} → ${scored.frame.score} → ${resumed.frame.score}; direct/applied → retained/preflight.paint → synced/sync; VM mount=1, callbacks/root and actual scene/world/body retained, paused position and velocity unchanged; missing vendor → boot.graphics/mounts=0.`);
}
try{
  npm(root,'run','create:game','--',project,'--host','phaser');
  npm(project,'ci','--no-audit','--no-fund');
  const pkg=JSON.parse(await read('package.json')),lock=JSON.parse(await read('package-lock.json'));
  assert.equal(pkg.dependencies.phaser,lock.packages['node_modules/phaser'].version);
  const url=await start();
  browser=await chromium.launch({headless:true,executablePath:executablePath(),timeout:30000});
  await bounded(verify(url,pkg.dependencies.phaser),90000,()=>`Phaser browser scenario timed out: ${url}`);
}finally{
  try{if(browser)await bounded(browser.close(),10000,()=> 'Chromium did not close');}finally{
    await stop();
    assert.equal(await realpath(temp),temp);assert.equal(path.dirname(temp),tmpRoot);assert.ok(path.basename(temp).startsWith('qjs-phaser-gate-'));
    await rm(temp,{recursive:true,maxRetries:3,retryDelay:150});
  }
}
