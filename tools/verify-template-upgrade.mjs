// Framework release gate. Only creates a standalone project in a private temporary directory.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn,spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {readPublication} from '../framework/runtime/publication.mjs';
import {chromium} from 'playwright';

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
async function open(url){const p=await browser.newPage();await p.goto(url);await p.waitForFunction(()=>window.gameLab?.inspect().input?.active,null,{timeout:12000});return p;}
async function publish(files){const hold=path.join(project,'.scene-hold');await writeFile(hold,'',{flag:'wx'});try{
  for(const [name,text] of Object.entries(files))await writeFile(path.join(project,name),text);
}finally{assert.equal(await realpath(hold),path.join(safe,'starter','.scene-hold'));await rm(hold);}}
async function change(p,files,kind,stage){const prior=(await inspect(p)).reports.at(-1).bundle;await publish(files);
  await p.waitForFunction(prev=>window.gameLab.inspect().reports.at(-1).bundle!==prev,prior,{timeout:12000});
  const s=await inspect(p),r=s.reports.at(-1);assert.equal(r.kind,kind,JSON.stringify(r));assert.equal(r.stage,stage,JSON.stringify(r));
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
  await verifyPublication();
  if(!process.env.npm_execpath)throw Error('请使用 npm run verify:upgrade 执行验收');
  run([process.env.npm_execpath,'run','create:game','--',project,'--title','临时框架验收'],root);
  run([process.env.npm_execpath,'ci','--no-audit','--no-fund'],project);
  assert.equal(JSON.parse(await read('package.json')).scripts.start,'node server.mjs');
  const url=await start();browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  const p=await open(url);assert.equal((await fetch(url+'edit/sessions')).status,404); // opt-in tools are off
  await p.keyboard.down('ArrowRight');await p.waitForFunction(()=>window.gameLab.inspect().frame.player.x>106);await p.keyboard.up('ArrowRight');await p.keyboard.press('Escape');
  const old=await inspect(p);assert.equal(old.frame.phase,'paused');assert.ok(old.frame.steps>0);
  const initial=await read('game.mjs'),code=replace(replace(initial,'function speed(){return 3;}','function speed(){return 6;}'),"KeyD:'right'","KeyD:'right',KeyL:'right'");
  const a=await change(p,{'game.mjs':code},'direct','applied');assert.deepEqual(a.frame.player,old.frame.player);assert.equal(a.frame.steps,old.frame.steps);
  assert.equal(a.frame.round,old.frame.round);assert.equal(a.frame.score,old.frame.score);assert.equal(a.input.active,old.input.active);assert.equal(a.frame.speed,6);assert.ok(a.frame.captureKeys.includes('KeyL'));
  await p.keyboard.press('Escape');await p.keyboard.down('l');assert.ok((await inspect(p)).frame.pressedControls.includes('right'));await p.keyboard.up('l');await p.keyboard.press('Escape');
  const before=await inspect(p),upgrade=replace(code,'dataVersion:1,migrationFields:[]',"dataVersion:2,migrationFields:['checkpoint'],checkpoint:state.checkpoint??0");
  const policy=`export function migrate(scene,target){if(scene.dataVersion!==1||target.dataVersion!==2)throw Error('unknown transition');return {checkpoint:scene.steps};}`;
  const originalPolicy=await read('migration.mjs');
  const invalid='export function migrate(scene,target){return {undeclared:1};}';
  const bad=await change(p,{'game.mjs':upgrade,'migration.mjs':invalid},'retained','migration.plan');assert.deepEqual(bad.frame,before.frame);assert.equal(bad.bundle,before.bundle);assert.equal(bad.revision,before.revision);
  const restored=await change(p,{'game.mjs':code,'migration.mjs':originalPolicy},'synced','sync');
  assert.deepEqual(restored.frame,before.frame);assert.equal(restored.bundle,before.bundle);
  assert.equal(restored.edition,before.edition);assert.equal(restored.revision,before.revision);
  assert.match(await p.locator('#notice').textContent(),/已与当前局同步/);
  const latest=restored.reports.at(-1);
  await p.waitForFunction(async receipt=>{
    const status=await fetch('/status').then(r=>r.json());
    return status.reports.some(r=>r.session===receipt.session&&r.kind==='synced'&&r.receiptSequence===receipt.receiptSequence);
  },latest);
  // A late request from the preceding rejection must not overwrite the synchronized receipt.
  const recorded=await p.evaluate(async stale=>{
    const response=await fetch('/receipt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(stale)});
    if(!response.ok)throw Error('receipt rejected');
    return (await fetch('/status').then(r=>r.json())).reports.find(r=>r.session===stale.session);
  },bad.reports.at(-1));
  assert.equal(recorded.receiptSequence,latest.receiptSequence);assert.equal(recorded.kind,'synced');
  const globalView=replace(code,'speed:speed(),player:', 'best:globalThis.best??0,speed:speed(),player:');
  const unproven=await change(p,{'game.mjs':globalView},'retained','preflight.project');
  assert.deepEqual(unproven.frame,before.frame);assert.equal(unproven.revision,before.revision);
  const interruptedCode=replace(code,'state.steps++;','for(let i=0;i<450000;i++)state.steps++;');
  const interrupted=await change(p,{'game.mjs':interruptedCode},'retained','preflight.sample');
  assert.match(interrupted.reports.at(-1).detail,/interrupt|budget|超时|预算/i);
  assert.deepEqual(interrupted.frame,before.frame);assert.equal(interrupted.bundle,before.bundle);
  const paint=await read('renderer.mjs'),invalidPaint=replace(paint,'const {x,y}=frame.player;',"if(frame.phase==='paused'&&frame.checkpoint>0)throw Error('projection rejected');const {x,y}=frame.player;");
  const rejected=await change(p,{'game.mjs':upgrade,'renderer.mjs':invalidPaint,'migration.mjs':policy},'retained','preflight.paint');assert.deepEqual(rejected.frame,before.frame);assert.equal(rejected.revision,before.revision);
  const b=await change(p,{'renderer.mjs':paint},'migrated','applied');assert.equal(b.frame.checkpoint,before.frame.steps);assert.deepEqual(b.frame.player,before.frame.player);assert.equal(b.frame.score,before.frame.score);assert.equal(b.frame.round,before.frame.round);
  const noReplay=await change(p,{'migration.mjs':"export function migrate(scene,target){throw Error('unexpected rerun');}"},'direct','applied');assert.deepEqual(noReplay.frame,b.frame);assert.equal(noReplay.revision,b.revision);
  const fresh=await open(url);assert.equal((await inspect(fresh)).frame.checkpoint,0);
  console.log(`PASS standalone: stable multi-file publication, direct/applied, retained + revert/synced, stale receipt ignored, unproven projection and over-budget candidate retained, failed paint retained, migrated/applied; round=${b.frame.round}, mounts=${b.mounts}, identities preserved, fresh defaults`);
}finally{
  await browser?.close();if(server&&server.exitCode===null&&server.signalCode===null){const done=once(server,'exit');server.kill();await done;}
  if(await realpath(temp)===safe&&path.dirname(safe)===await realpath(tmpdir())&&path.basename(safe).startsWith('qjs-framework-'))await rm(safe,{recursive:true});
}
