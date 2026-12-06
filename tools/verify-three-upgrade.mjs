// Release gate: isolated, npm-ci-installed generated projects; never attaches to a player's browser.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

if(!process.env.npm_execpath)throw Error('请使用 npm run verify:three 执行验收');
const root=fileURLToPath(new URL('../',import.meta.url));
const temp=await realpath(await mkdtemp(path.join(tmpdir(),'qjs-three-gate-')));
const env={...process.env,ZIG:'intentionally-unavailable'};
const inspect=p=>p.evaluate(()=>window.gameLab.inspect());
const servers=[];
let browser;

function npm(cwd,...args){
  const result=spawnSync(process.execPath,[process.env.npm_execpath,...args],{cwd,env,stdio:'inherit'});
  if(result.error)throw result.error;
  assert.equal(result.status,0,`npm ${args.join(' ')}`);
}
async function generate(name,options,hasThree){
  const dir=path.join(temp,name);
  npm(root,'run','create:game','--',dir,...options);
  npm(dir,'ci','--no-fund','--no-audit');
  const [pkg,lock]=await Promise.all(['package.json','package-lock.json'].map(async f=>JSON.parse(await readFile(path.join(dir,f),'utf8'))));
  assert.equal(Object.hasOwn(pkg.dependencies??{},'three'),hasThree);
  assert.equal(Object.hasOwn(lock.packages,'node_modules/three'),hasThree);
  assert.equal(existsSync(path.join(dir,'node_modules','three')),hasThree);
  if(hasThree)assert.equal(pkg.dependencies.three,lock.packages['node_modules/three'].version,'pin the standalone Three dependency');
  assert.equal(pkg.scripts.start,'node server.mjs');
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
  // Never mock a successful device/context. Only remove capabilities, recording which real
  // context the adapter acquired on the final visible canvas (it may replace the boot canvas).
  await page.addInitScript(mode=>{
    if(mode==='webgl2'||mode==='none')Object.defineProperty(navigator,'gpu',{value:undefined});
    window.gateContexts=[];
    const original=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(kind,...args){
      if(mode==='none'&&['webgpu','webgl','experimental-webgl','webgl2'].includes(kind))return null;
      const ctx=original.call(this,kind,...args);if(ctx)window.gateContexts.push({canvas:this,kind});return ctx;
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
    await page.waitForFunction(async session=>(await fetch('/status').then(r=>r.json())).reports.some(r=>r.session===session&&r.kind==='boot-error'&&r.stage==='boot.graphics'&&r.mounts===0),receipt.session);
  }else{
    assert.equal(receipt.kind,'boot',JSON.stringify(receipt));
    const s=await inspect(page);assert.equal(s.surface.backend,mode);assert.equal(s.surface.dimension,dimension);
    const acquired=await page.evaluate(()=>window.gateContexts.filter(c=>c.canvas===document.querySelector('#board')).map(c=>c.kind));
    assert.ok(acquired.includes(mode==='canvas2d'?'2d':mode),`actual #board contexts: ${acquired}`);
    if(mode==='canvas2d')assert.ok(!requests.some(p=>/three/i.test(p)),`unexpected Three request: ${requests}`);
  }
  return page;
}
async function pausePopulated(p){
  const start=await inspect(p);
  await p.keyboard.down('ArrowRight');
  await p.waitForFunction(x=>window.gameLab.inspect().frame.player.x>x+3,start.frame.player.x);
  await p.keyboard.up('ArrowRight');await p.keyboard.press('Escape');
  const paused=await inspect(p);assert.equal(paused.frame.phase,'paused');assert.ok(paused.frame.steps>0);
  assert.ok(paused.frame.player.x>start.frame.player.x);assert.equal(paused.frame.round,start.frame.round);
  return paused;
}
function mesh(id,model,color,x,z=0){return ['mesh',id,model,color,[x,0,z],[0,0,0],[1,1,1]];}
function paint(frameSchema,commands){return `export const frameSchema=${JSON.stringify(frameSchema)};\nexport function draw(frame,surface){return ${JSON.stringify(commands)};}\n`;}
const camera=span=>['camera',[0,0,8],[0,0,0],span];
async function swap(project,pages,source,kind,stage){
  const before=await Promise.all(pages.map(inspect));
  // Only this single authored renderer changes. Respect the generated project's publication barrier.
  const hold=path.join(project.dir,'.scene-hold');await writeFile(hold,'',{flag:'wx'});
  try{await writeFile(path.join(project.dir,'renderer.mjs'),source);}finally{assert.equal(await realpath(hold),hold);await rm(hold);}
  return Promise.all(pages.map(async(p,i)=>{
    const old=before[i];await p.waitForFunction(seq=>window.gameLab.inspect().reports.at(-1).receiptSequence>seq,old.reports.at(-1).receiptSequence);
    const now=await inspect(p),r=now.reports.at(-1);
    assert.equal(r.kind,kind,JSON.stringify(r));assert.equal(r.stage,stage,JSON.stringify(r));
    assert.deepEqual(now.frame,old.frame);assert.deepEqual(r.before,r.after);assert.equal(r.before.round,old.frame.round);
    assert.equal(now.revision,old.revision);assert.equal(now.mounts,1);assert.equal(now.input.active,old.input.active);
    assert.ok(now.sameBody&&now.sameCallbacks&&r.sameCallbacks&&r.sameBody);assert.equal(r.session,old.reports.at(-1).session);
    assert.equal(r.appliedBundle,now.bundle);assert.notEqual(r.bundle,old.bundle);
    if(kind==='retained'){assert.equal(now.bundle,old.bundle);assert.equal(now.edition,old.edition);}
    else{assert.equal(now.bundle,r.bundle);assert.equal(now.edition,old.edition+1);}
    return now;
  }));
}
// Read compositor screenshots, not WebGL's transient back buffer or adapter diagnostics.
// Hash decoded RGBA bytes (not PNG encodings); color extents prove the actual mesh moved.
async function pixels(p){
  const png=(await p.locator('#board').screenshot({style:'#release-feed {visibility:hidden !important}'})).toString('base64');
  return p.evaluate(async data=>{
    const bmp=await createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:'image/png'}));
    const canvas=new OffscreenCanvas(bmp.width,bmp.height),ctx=canvas.getContext('2d');ctx.drawImage(bmp,0,0);bmp.close();
    const {width,height}=canvas,rgba=ctx.getImageData(0,0,width,height).data;
    const bins=Object.fromEntries(['red','green','cyan'].map(c=>[c,{n:0,minX:width,maxX:-1,minY:height,maxY:-1}]));
    for(let i=0;i<rgba.length;i+=4){
      const [r,g,b]=[rgba[i],rgba[i+1],rgba[i+2]];
      const hit=r>140&&r>2*g&&r>2*b?'red':g>140&&g>2*r&&g>2*b?'green':g>150&&b>150&&r<g*.75?'cyan':null;
      if(!hit)continue;const bin=bins[hit],x=(i/4)%width,y=Math.floor(i/4/width);
      bin.n++;bin.minX=Math.min(x,bin.minX);bin.maxX=Math.max(x,bin.maxX);bin.minY=Math.min(y,bin.minY);bin.maxY=Math.max(y,bin.maxY);
    }
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',rgba)),b=>b.toString(16).padStart(2,'0')).join('');
    return {width,...bins,digest};
  },png);
}
async function verify3d(project){
  const backends=['webgpu','webgl2'],pages=[],lanes=[];
  for(const backend of backends){
    const p=await open(project,backend,'3d');pages.push(p);lanes.push(await pausePopulated(p));
    assert.ok((await pixels(p)).cyan.n>100,'generated 3D starter mesh visible');
  }
  const schema=lanes[0].frame.frameSchema;
  const commands=(color,x)=>[['fill','#102539'],camera(50),mesh('gate','box',color,x)];
  await swap(project,pages,paint(schema,commands('#ff0000',-1.5)),'paint','applied');
  const left=await Promise.all(pages.map(pixels));
  await swap(project,pages,paint(schema,commands('#00ff00',1.5)),'paint','applied');
  const right=await Promise.all(pages.map(pixels));
  for(let i=0;i<pages.length;i++){
    assert.ok(left[i].red.n>100&&left[i].green.n===0&&left[i].red.maxX<left[i].width/2,'red box at left');
    assert.ok(right[i].green.n>100&&right[i].red.n===0&&right[i].green.minX>right[i].width/2,'green box at right');
    assert.notEqual(right[i].digest,left[i].digest);
  }
  // A valid prefix would visibly move/recolor the object if staging partially applied a bad plan.
  const rejected=await swap(project,pages,paint(schema,[...commands('#ff0000',-1.5),mesh('bad','unknown','#ff0000',0)]),'retained','preflight.paint');
  for(let i=0;i<pages.length;i++){
    assert.deepEqual(rejected[i].frame,lanes[i].frame);assert.equal((await pixels(pages[i])).digest,right[i].digest,'every paused board pixel must survive rejection');
    console.log(`PASS 3d/${backends[i]}: round=${lanes[i].frame.round}, steps=${lanes[i].frame.steps}, x=${lanes[i].frame.player.x}, revision=${lanes[i].revision}, mounts=1, identities preserved; left/red=${left[i].red.n}px -> right/green=${right[i].green.n}px; retained/preflight.paint RGBA=${right[i].digest.slice(0,16)}`);
    await pages[i].close();
  }
}
async function verify2d(project){
  const p=await open(project,'webgl2','2d');const s=await inspect(p);
  assert.ok((await pixels(p)).cyan.n>100,'generated 2D Three starter mesh visible');
  // Same-size planes at different depths must occupy the same pixels under orthographic projection.
  await swap(project,[p],paint(s.frame.frameSchema,[['fill','#102539'],camera(8),mesh('far','plane','#ff0000',-2),mesh('near','plane','#00ff00',2,2)]),'paint','applied');
  const {red,green}=await pixels(p);assert.ok(red.n>100&&green.n>100&&red.maxX<green.minX);
  for(const axis of ['X','Y'])assert.ok(Math.abs((red['max'+axis]-red['min'+axis])-(green['max'+axis]-green['min'+axis]))<=2,`orthographic extents: ${JSON.stringify({red,green})}`);
  console.log(`PASS 2d/three: orthographic equal-sized planes at z=0/2 (${red.n}/${green.n} pixels)`);await p.close();
}
try{
  const defaultGame=await generate('default',[],false);
  const spatial=await generate('spatial',['--dimension','3d'],true);
  const flat=await generate('flat',['--dimension','2d','--renderer','three'],true);
  const windowsChrome='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const executablePath=process.env.CHROMIUM_PATH||(process.platform==='win32'&&existsSync(windowsChrome)?windowsChrome:undefined);
  browser=await chromium.launch({headless:true,executablePath,args:['--enable-unsafe-webgpu','--enable-unsafe-swiftshader']});
  console.log(`Chromium ${browser.version()}`);
  const canvas=await open(defaultGame,'canvas2d','2d');await canvas.close();console.log('PASS default: Canvas2D, no installed/locked/requested Three dependency');
  const missing=await open(spatial,'none','3d');await missing.close();console.log('PASS neither API: boot.graphics, visible support notice, reported mounts=0, no game or input');
  await verify3d(spatial);await verify2d(flat);
}finally{
  try{await browser?.close();}finally{
    await Promise.all(servers.map(async s=>{if(s.pid&&s.exitCode===null&&s.signalCode===null){const done=once(s,'exit');s.kill();await done;}}));
    assert.equal(await realpath(temp),temp);assert.equal(path.dirname(temp),await realpath(tmpdir()));assert.ok(path.basename(temp).startsWith('qjs-three-gate-'));
    await rm(temp,{recursive:true});
  }
}
