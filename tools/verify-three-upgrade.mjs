// Release gate: isolated, npm-ci-installed generated projects; never attaches to a player's browser.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {verifyFramePacing} from './verify-frame-pacing.mjs';
import {verifyHudUpgrade} from './verify-hud-upgrade.mjs';
import {installRenderAssetsFixture, verifyRenderAssets} from './verify-render-assets.mjs';
import {verifyRenderParts} from './verify-render-parts.mjs';
import {verifyRenderRecovery} from './verify-render-recovery.mjs';
import {verifyHangWatchdog,verifyWatchdogLocalRender} from './verify-hang-watchdog.mjs';

if(!process.env.npm_execpath)throw Error('请使用 npm run verify:three 执行验收');
const root=fileURLToPath(new URL('../',import.meta.url));
const temp=await realpath(await mkdtemp(path.join(tmpdir(),'qjs-three-gate-')));
const env={...process.env,ZIG:'intentionally-unavailable'};
const inspect=p=>p.evaluate(()=>window.gameLab.inspect());
const hash=source=>createHash('sha256').update(source).digest('hex').slice(0,16);
const servers=[];
let browser;

function npm(cwd,...args){
  const result=spawnSync(process.execPath,[process.env.npm_execpath,...args],{cwd,env,stdio:'inherit'});
  if(result.error)throw result.error;
  assert.equal(result.status,0,`npm ${args.join(' ')}`);
}
async function generate(name,options,hasThree,installFixture){
  const dir=path.join(temp,name);
  npm(root,'run','create:game','--',dir,...options);
  npm(dir,'ci','--no-fund','--no-audit');
  const [pkg,lock]=await Promise.all(['package.json','package-lock.json'].map(async f=>JSON.parse(await readFile(path.join(dir,f),'utf8'))));
  assert.equal(Object.hasOwn(pkg.dependencies??{},'three'),hasThree);
  assert.equal(Object.hasOwn(lock.packages,'node_modules/three'),hasThree);
  assert.equal(existsSync(path.join(dir,'node_modules','three')),hasThree);
  assert.equal(existsSync(path.join(dir,'render-scene.mjs')),hasThree);
  assert.equal(existsSync(path.join(dir,'runtime','three-surface.mjs')),false,'do not distribute the old command renderer');
  if(hasThree)assert.equal(pkg.dependencies.three,lock.packages['node_modules/three'].version,'pin the standalone Three dependency');
  assert.equal(pkg.scripts.start,'node server.mjs');
  if(installFixture)await installFixture(dir);
  const server=spawn(process.execPath,['server.mjs'],{cwd:dir,env:{...env,PORT:'0'},stdio:['ignore','pipe','pipe']});
  servers.push(server);
  const url=await new Promise((resolve,reject)=>{
    let log='';const timer=setTimeout(()=>reject(Error('server start timeout: '+log)),15000);
    function fail(e){clearTimeout(timer);reject(e);}
    server.once('error',fail);server.once('exit',c=>fail(Error(`server exit ${c}: ${log}`)));
    server.stderr.on('data',b=>log+=b);server.stdout.on('data',b=>{log+=b;const hit=/GAME_URL=(http:\/\/127\.0\.0\.1:\d+\/)/.exec(log);if(hit){clearTimeout(timer);resolve(hit[1]);}});
  });
  return {dir,url};
}
async function open({url},mode,dimension){
  const page=await browser.newPage({viewport:{width:960,height:960},reducedMotion:'reduce'});
  page.setDefaultTimeout(30000);
  const requests=[];page.on('request',r=>requests.push(new URL(r.url()).pathname));
  page.on('pageerror',error=>console.error(`${dimension}/${mode} browser error:`,error.message));
  // Only remove capabilities. Native Three renders into a private GPU canvas before
  // presenting to #board, so observe acquired GPU contexts independently of that DOM target.
  await page.addInitScript(mode=>{
    if(mode==='webgl2'||mode==='none')Object.defineProperty(navigator,'gpu',{value:undefined});
    window.gateContexts=[];
    const original=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(kind,...args){
      if(mode==='none'&&['webgpu','webgl','experimental-webgl','webgl2'].includes(kind))return null;
      const ctx=original.call(this,kind,...args);if(ctx)window.gateContexts.push({canvas:this,kind,ctx});return ctx;
    };
  },mode);
  await page.goto(url);
  // Surface a real boot failure immediately instead of waiting 30s for the success sentinel.
  await page.waitForFunction(()=>window.gameLab?.inspect().input?.active||document.querySelector('#receipt').textContent.includes('boot-error'));
  const receipt=JSON.parse(await page.locator('#receipt').textContent());
  if(mode==='none'){
    assert.equal(receipt.kind,'boot-error');assert.equal(receipt.stage,'boot.graphics');assert.equal(receipt.mounts,0);
    assert.match(await page.locator('#notice').textContent(),/此游戏需要 WebGPU 或 WebGL 2/);
    assert.equal(await page.locator('#board').isVisible(),false,'show the startup notice instead of game controls');
    const refused=await page.evaluate(()=>({game:typeof window.gameLab,input:document.querySelector('#input-state').textContent,network:document.querySelector('#network').textContent}));
    assert.equal(refused.game,'undefined');assert.equal(refused.network,'未启动');assert.doesNotMatch(refused.input,/输入已就绪|applied|boot/i);
    assert.ok(!requests.some(p=>p==='/host-events'||/^\/input\/[\da-f]+\.mjs$/.test(p)),'failed boot must not subscribe to scene/input');
    await page.waitForFunction(async session=>(await fetch('/faults?session='+session).then(r=>r.json())).recent.some(e=>e.stage==='boot.graphics'&&e.issue==='boot'&&e.renderHash&&e.message.includes('WebGPU')),receipt.session);
    await page.waitForFunction(async session=>(await fetch('/status').then(r=>r.json())).reports.some(r=>r.session===session&&r.kind==='boot-error'&&r.stage==='boot.graphics'&&r.mounts===0),receipt.session);
  }else{
    assert.notEqual(receipt.kind,'boot-error',JSON.stringify(receipt));
    const s=await inspect(page);assert.equal(s.latestReports.game.kind,'boot',JSON.stringify(receipt));
    assert.equal(s.surface.backend,mode);assert.equal(s.surface.dimension,dimension);
    const acquired=await page.evaluate(mode=>window.gateContexts.filter(c=>mode!=='canvas2d'||c.canvas===document.querySelector('#board')).map(c=>c.kind),mode);
    assert.ok(acquired.includes(mode==='canvas2d'?'2d':mode),`actual contexts: ${acquired}`);
    if(mode==='canvas2d')assert.ok(!requests.some(p=>/three/i.test(p)),`unexpected Three request: ${requests}`);
    else assert.ok(requests.includes(`/render/${s.render.hash}.mjs`),'boot must load the native starter module');
  }
  return page;
}
async function moveAndPause(p,targetX){
  const start=await inspect(p),right=targetX>start.frame.player.x;
  const key=right?'ArrowRight':'ArrowLeft';
  if(start.frame.phase==='paused')await p.keyboard.press('Escape');
  await p.keyboard.down(key);
  try{
    await p.waitForFunction(({right,targetX})=>{
      const {x}=window.gameLab.inspect().frame.player;
      return right?x>=targetX:x<=targetX;
    },{right,targetX});
  }finally{await p.keyboard.up(key);}
  await p.keyboard.press('Escape');
  const paused=await inspect(p);assert.equal(paused.frame.phase,'paused');assert.ok(paused.frame.steps>start.frame.steps);
  assert.equal(paused.frame.round,start.frame.round);return paused;
}
// Check the generated camera through the same legacy module used for the visual baseline.
function variant(starter,cameraType,reject=false){
  return `export async function createScene(ctx){
    const {createScene}=await import('/render/${starter}.mjs');
    const instance=await createScene(ctx);
    if(!(instance.camera instanceof ctx.THREE.${cameraType}))throw Error('unexpected starter camera: '+instance.camera.type);
    return {...instance,update(frame){
      instance.update(frame);
      instance.scene.background=new ctx.THREE.Color(${reject?'0x00ff00':'0xff0000'});
      ${reject?"throw Error('intentional candidate update failure');":''}
    }};
  }\n`;
}
async function publish(project,name,source,game){
  const hold=path.join(project.dir,'.scene-hold');await writeFile(hold,'',{flag:'wx'});
  try{
    if(game!==undefined)await writeFile(path.join(project.dir,'game.mjs'),game);
    await writeFile(path.join(project.dir,name),source);
  }finally{assert.equal(await realpath(hold),hold);await rm(hold);}
}
// Use the generated geometry, camera and materials in the legacy whole-scene fixture.
function legacyStarter(source){
  return source.replace('export function createScene(', 'function createRoot(')
    .replace('export const renderParts =', 'const parts =') + `
export function createScene(ctx) {
  const root = createRoot(ctx);
  const partsToUpdate = Object.values(parts).map(factory => {
    const group = new ctx.THREE.Group();
    const part = factory({...ctx, group, state:{}});
    (part.parent ? root.anchors[part.parent] : root.scene).add(group);
    return part;
  });
  return {...root, update(frame) { root.update(frame); for(const part of partsToUpdate)part.update(frame); }};
}`;
}
async function swap(project,pages,source,kind,stage,game){
  const before=await Promise.all(pages.map(inspect)),offered=hash(source);
  await publish(project,'render-scene.mjs',source,game);
  return Promise.all(pages.map(async(p,i)=>{
    const old=before[i],seq=old.reports.at(-1).receiptSequence;
    await p.waitForFunction(({offered,seq,paired})=>{
      const {render,game}=window.gameLab.inspect().latestReports;
      return render?.renderHash===offered&&render.receiptSequence>seq&&(!paired||game.receiptSequence>seq);
    },{offered,seq,paired:game!==undefined});
    const now=await inspect(p),r=now.latestReports.render;
    assert.equal(r.channel,'render');assert.equal(r.kind,kind,JSON.stringify(r));assert.equal(r.stage,stage,JSON.stringify(r));
    assert.deepEqual(r.before,r.after);assert.equal(r.before.round,old.frame.round);
    for(const key of ['input','fault'])assert.deepEqual(now[key],old[key],key);
    assert.equal(now.mounts,1);assert.ok(now.sameBody&&now.sameCallbacks&&r.sameCallbacks&&r.sameBody);
    assert.equal(r.session,old.reports.at(-1).session);assert.equal(r.appliedBundle,now.bundle);
    assert.equal(r.activeRenderHash,now.render.hash);assert.equal(now.render.backend,old.render.backend);
    if(game===undefined){
      for(const key of ['frame','bundle','edition','revision'])assert.deepEqual(now[key],old[key],key);
      assert.deepEqual(now.latestReports.game,old.latestReports.game,'native save must not publish a game release');
    }else{
      const restored=now.latestReports.game;
      assert.ok(['direct','migrated'].includes(restored.kind),JSON.stringify(restored));assert.equal(restored.stage,'applied');
      assert.equal(restored.session,r.session);assert.equal(restored.appliedBundle,now.bundle);
      assert.equal(restored.activeRenderHash,offered,'game receipt must include the paired whole scene');
      assert.equal(now.edition,old.edition+1);assert.ok(now.revision>old.revision);
      const {partsProbe,...restoredFrame}=old.frame;
      assert.equal(partsProbe,1);assert.deepEqual(now.frame,restoredFrame,'restore the starter view on the same paused game');
    }
    if(kind==='retained'){
      assert.match(r.detail,/intentional candidate update failure/);assert.deepEqual(now.render,old.render);
    }else{assert.equal(now.render.hash,offered);assert.notEqual(now.render.contextId,old.render.contextId);}
    return now;
  }));
}
// Read the player's persistent front canvas, not the private staging target or DOM overlays.
// Include the outer columns to detect clipping at the orthographic movement limits.
async function pixels(p){
  return p.locator('#board').evaluate(async canvas=>{
    const {width,height}=canvas,rgba=canvas.getContext('2d').getImageData(0,0,width,height).data;
    const margin=12,corner=4*(margin*width+margin),background=Array.from(rgba.slice(corner,corner+3));
    let playerPixels=0,minX=width,maxX=-1;
    for(let y=margin;y<height-margin;y++)for(let x=0;x<width;x++){
      const i=4*(y*width+x),r=rgba[i],g=rgba[i+1],b=rgba[i+2];
      if(g>150&&b>150&&r<g*.75){
        playerPixels++;minX=Math.min(minX,x);maxX=Math.max(maxX,x);
      }
    }
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',rgba)),b=>b.toString(16).padStart(2,'0')).join('');
    return {background,playerPixels,minX,maxX,width,digest};
  });
}
function assertPlayerVisible(picture,frame,dimension){
  assert.ok(picture.playerPixels>100,`missing teal player at x=${frame.player.x}: ${picture.playerPixels} pixels`);
  if(dimension==='2d'){
    // Map CSS screenshot pixels back to the starter's 640-wide playing field.
    const scale=640/picture.width,left=picture.minX*scale,right=(picture.maxX+1)*scale;
    const x=frame.player.x;
    assert.ok(Math.abs(left-(x-12))<=1.5&&Math.abs(right-(x+12))<=1.5,
      `expected the full player from ${x-12} to ${x+12}, measured ${left} to ${right}`);
  }
}
async function verifyThree(project,dimension,cameraType){
  const starterSource=await readFile(path.join(project.dir,'render-scene.mjs'),'utf8');
  const gameSource=await readFile(path.join(project.dir,'game.mjs'),'utf8');
  const backends=['webgpu','webgl2'],pages=[],initial=[],before=[];
  for(const backend of backends){
    const p=await open(project,backend,dimension);pages.push(p);
    if(dimension==='2d'){
      for(const edge of [12,628]){
        const {frame}=await moveAndPause(p,edge);assert.equal(frame.player.x,edge);
        assertPlayerVisible(await pixels(p),frame,dimension);
      }
    }
    const lane=await moveAndPause(p,320);assert.equal(lane.render.hash,hash(starterSource));
    assertPlayerVisible(await pixels(p),lane.frame,dimension);initial.push(lane);
  }
  await verifyRenderParts({project,pages,dimension,starter:starterSource,inspect,publish,hash,pixels,gameSource});
  const legacy=legacyStarter(starterSource),legacyHash=hash(legacy);
  // Restore the gameplay source and replace the parts scene in the same publication.
  const lanes=await swap(project,pages,legacy,'paint','render.applied',gameSource);
  for(const [i,p] of pages.entries()){
    const lane=lanes[i];assert.equal(lane.bundle,initial[i].bundle);assert.equal(lane.render.parts,undefined);
    assert.equal(lane.frame.phase,'paused');assert.ok(lane.frame.steps>0);
    const picture=await pixels(p);assertPlayerVisible(picture,lane.frame,dimension);before.push(picture);
  }
  // A render-only return to the parts starter must rebuild the scene on these same pages.
  const restored=await swap(project,pages,starterSource,'paint','render.applied');
  for(const [i,p] of pages.entries()){
    assert.deepEqual(restored[i].render.parts,initial[i].render.parts);
    assertPlayerVisible(await pixels(p),restored[i].frame,dimension);
  }
  await swap(project,pages,variant(legacyHash,cameraType),'paint','render.applied');
  const after=await Promise.all(pages.map(pixels));
  for(const [i,picture] of after.entries()){
    const [r,g,b]=picture.background;assert.ok(r>140&&r>2*g&&r>2*b,`native scene background: ${picture.background}`);
    assertPlayerVisible(picture,lanes[i].frame,dimension);assert.notEqual(before[i].digest,picture.digest);
  }
  await swap(project,pages,variant(legacyHash,cameraType,true),'retained','render.preflight');
  for(const [i,p] of pages.entries()){
    assert.equal((await pixels(p)).digest,after[i].digest,'every paused board pixel must survive rejection');
    const {frame,revision}=lanes[i];
    console.log(`PASS ${dimension}/${backends[i]} ${cameraType}: round=${frame.round}, steps=${frame.steps}, x=${frame.player.x}, score=${frame.score}, revision=${revision}, mounts=1, identities preserved; parts → legacy (GPU ${lanes[i].render.contextId}) → parts (GPU ${restored[i].render.contextId}); render.preflight retained RGBA=${after[i].digest.slice(0,16)}`);
    if(dimension==='3d'&&backends[i]==='webgl2'){
      const game=await readFile(path.join(project.dir,'game.mjs'),'utf8');
      await verifyHudUpgrade(p,game,source=>publish(project,'game.mjs',source));
    }
    await p.close();
  }
}
function verifyRejectedOption(){
  const target=path.join(temp,'unsupported');
  const r=spawnSync(process.execPath,['tools/create-game.mjs',target,'--dimension','3d','--paint','quickjs'],{cwd:root,env,encoding:'utf8'});
  if(r.error)throw r.error;
  assert.equal(r.status,1,r.stderr);assert.match(r.stderr,/--paint/);assert.equal(existsSync(target),false);
}
function browserExecutable(){
  if(process.env.CHROMIUM_PATH)return process.env.CHROMIUM_PATH;
  const bundled=chromium.executablePath();
  if(process.platform==='win32'&&!existsSync(bundled)){
    const chrome=path.join(process.env.ProgramFiles||'C:/Program Files','Google','Chrome','Application','chrome.exe');
    if(existsSync(chrome))return chrome;
  }
  return bundled;
}
try{
  verifyRejectedOption();
  const executablePath=browserExecutable();
  browser=await chromium.launch({headless:true,executablePath,args:['--enable-unsafe-webgpu','--enable-unsafe-swiftshader']});
  console.log(`Chromium ${browser.version()} (${executablePath})`);
  const assets=await generate('assets',['--dimension','3d'],true,installRenderAssetsFixture);
  const loader=spawnSync(process.execPath,['tools/verify-browser-assets.mjs',path.join(assets.dir,'node_modules','three')],{cwd:root,env:{...env,CHROMIUM_PATH:executablePath},stdio:'inherit'});
  if(loader.error)throw loader.error;
  assert.equal(loader.status,0,'browser asset loading and resource ownership gate');
  await verifyRenderAssets({project:assets,open,inspect});
  const defaultGame=await generate('default',[],false);
  const spatial=await generate('spatial',['--dimension','3d'],true);
  const fingerprints=spawnSync(process.execPath,['tools/verify-render-fingerprints.mjs',spatial.dir],{cwd:root,env,stdio:'inherit'});
  if(fingerprints.error)throw fingerprints.error;
  assert.equal(fingerprints.status,0,'render part fingerprint/publication gate');
  const flat=await generate('flat',['--dimension','2d','--renderer','three'],true);
  const canvas=await open(defaultGame,'canvas2d','2d');await canvas.close();console.log('PASS default: Canvas2D, no installed/locked/requested Three dependency');
  const missing=await open(spatial,'none','3d');await missing.close();console.log('PASS neither API: boot.graphics, visible support notice, reported mounts=0, no game or input');
  const watchdogPage=await open(spatial,'webgl2','3d');
  try{await verifyHangWatchdog({page:watchdogPage,url:spatial.url,stage:'draw.copy'});}
  finally{await watchdogPage.close();}
  const currentSource=await readFile(path.join(spatial.dir,'render-scene.mjs'),'utf8');
  const nextSource=currentSource.replace('0x7891a3','0x7892a3');assert.notEqual(nextSource,currentSource);
  const localWatchdogPage=await open(spatial,'webgl2','3d');
  try{await verifyWatchdogLocalRender({page:localWatchdogPage,url:spatial.url,currentSource,nextSource,nextHash:hash(nextSource),
    publish:source=>publish(spatial,'render-scene.mjs',source)});}
  finally{await localWatchdogPage.close();}
  await verifyFramePacing(browser,spatial,'3d');
  await verifyRenderRecovery({project:spatial,open,publish,hash});
  await verifyThree(spatial,'3d','PerspectiveCamera');await verifyThree(flat,'2d','OrthographicCamera');
}finally{
  try{await browser?.close();}finally{
    await Promise.all(servers.map(async s=>{if(s.pid&&s.exitCode===null&&s.signalCode===null){const done=once(s,'exit');s.kill();await done;}}));
    assert.equal(await realpath(temp),temp);assert.equal(path.dirname(temp),await realpath(tmpdir()));assert.ok(path.basename(temp).startsWith('qjs-three-gate-'));
    await rm(temp,{recursive:true});
  }
}
