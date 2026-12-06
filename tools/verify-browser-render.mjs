// Framework release gate. Only the disposable generated game is edited; no player tab is used.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

if (!process.env.npm_execpath) throw Error('请使用 npm run verify:browser-render 执行验收');
const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await realpath(await mkdtemp(path.join(tmpdir(), 'qjs-render-gate-')));
const project = path.join(temp, 'game'), moduleFile = path.join(project, 'render-scene.mjs'), gameFile = path.join(project, 'game.mjs');
const env = {...process.env, ZIG: 'intentionally-unavailable'};
const hash = source => createHash('sha256').update(source).digest('hex').slice(0, 16);
const inspect = page => page.evaluate(() => window.gameLab.inspect());
const wait = (page, fn, arg) => page.waitForFunction(fn, arg, {polling:100, timeout:30000});
let server, url, browser;

function npm(cwd, ...args) {
  const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {cwd, env, stdio:'inherit'});
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `npm ${args.join(' ')}`);
}
async function start() {
  npm(root, 'run', 'create:game', '--', project, '--dimension', '3d', '--paint', 'browser');
  npm(project, 'ci', '--no-audit', '--no-fund');
  assert.equal(JSON.parse(await readFile(path.join(project, 'package.json'), 'utf8')).scripts.start, 'node server.mjs');
  server = spawn(process.execPath, ['server.mjs'], {cwd:project, env:{...env, PORT:'0'}, stdio:['ignore','pipe','pipe']});
  url = await new Promise((resolve, reject) => {
    let log = ''; const timeout = setTimeout(() => reject(Error(`server start timeout: ${log}`)), 15000);
    server.once('error', e => { clearTimeout(timeout); reject(e); });
    server.once('exit', code => { clearTimeout(timeout); reject(Error(`server exit ${code}: ${log}`)); });
    server.stderr.on('data', bytes => { log += bytes; });
    server.stdout.on('data', bytes => {
      log += bytes;
      const match = /GAME_URL=(http:\/\/127\.0\.0\.1:\d+\/)/.exec(log);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
}
async function json(route) {
  const r = await fetch(new URL(route, url)); assert.ok(r.ok, `${route}: HTTP ${r.status}`); return r.json();
}
async function verifyPublished(source) {
  const expected = hash(source), [offer, status] = await Promise.all([json('/render'), json('/status')]);
  assert.equal(offer.hash, expected); assert.ok(!offer.error, offer.error); assert.deepEqual(status.render, offer);
  const immutable = await fetch(new URL(`/render/${expected}.mjs`, url)); assert.ok(immutable.ok);
  assert.equal(await immutable.text(), source, 'hash address must return exactly the offered module');
  return status;
}
async function publish(source, game, summary) {
  const hold = path.join(project, '.scene-hold'); await writeFile(hold, '', {flag:'wx'});
  try {
    if (game !== undefined) await writeFile(gameFile, game);
    if (source !== undefined) await writeFile(moduleFile, source);
    if (summary) {
      const note = spawnSync(process.execPath, ['runtime/release-note.mjs','scene',summary], {cwd:project,encoding:'utf8'});
      assert.equal(note.status, 0, note.stderr);
    }
  } finally { assert.equal(await realpath(hold), hold); await rm(hold); }
}

const channelOf = r => r.channel ?? 'game'; // Older game receipts do not need an explicit channel.
const wire = r => JSON.parse(JSON.stringify(r)); // undefined optional fields are absent in JSON
async function verifyReceipts(page, state) {
  const ui = JSON.parse(await page.locator('#receipt').textContent());
  const {byChannel, ...latest} = ui;
  assert.deepEqual(latest, wire(state.reports.at(-1)), 'latest receipt must stay at the top level');
  assert.deepEqual(byChannel, wire(state.latestReports), 'inspect and #receipt must expose the same per-channel records');
  for (const channel of ['game','render']) {
    const r = state.reports.findLast(r => channelOf(r) === channel);
    assert.ok(byChannel[channel], `missing ${channel} receipt on page`);
    if (r) assert.deepEqual(byChannel[channel], wire(r)); // bounded history may have evicted a quiet channel
  }
  // POST is asynchronous and the two channels may arrive in either order. Never match just a session.
  await wait(page, async expected => {
    const {reports} = await fetch('/status').then(r => r.json());
    return Object.entries(expected).every(([channel, r]) => reports.some(s => s.session === r.session &&
      (s.channel ?? 'game') === channel && s.receiptSequence === r.receiptSequence));
  }, byChannel);
  const status = await json('/status');
  for (const [channel, r] of Object.entries(byChannel)) {
    const matches = status.reports.filter(s => s.session === r.session && channelOf(s) === channel);
    assert.equal(matches.length, 1, 'exactly one latest record per session + channel');
    const {at, ...reported} = matches[0]; assert.ok(Number.isFinite(at)); assert.deepEqual(reported, r);
  }
  return byChannel;
}

// The only visual difference between the two acceptance scenes is actual THREE.Fog on
// the same bright mesh. Lifecycle probes live in this trusted TEST module, not the runtime.
function fixture({fog=false, fail=false, slow=false, prepare='', update=`
      if (frame.frameSchema !== 'starter/scene@1' || frame.phase !== 'paused' || !frame.steps)
        throw Error('render gate did not receive populated paused starter frame');`} = {}) {
  return `export async function createScene({THREE, renderer, surface, resources}) {
    const id = import.meta.url.split('/').pop().split('.')[0];
    const trace = globalThis.renderGate.traces[id] = {disposed:0, geometryDisposed:0, updates:0};
    globalThis.renderGate.instances[surface.contextId] = trace;
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x142538);
    ${fog ? 'scene.fog = new THREE.Fog(0xef2030, 0.1, 3);' : ''}
    const camera = new THREE.PerspectiveCamera(45, surface.width / surface.height, 0.1, 100);
    camera.position.z = 4;
    const geometry = resources.own(new THREE.PlaneGeometry(2, 2));
    geometry.addEventListener('dispose', () => trace.geometryDisposed++);
    const material = resources.own(new THREE.MeshBasicMaterial({color:0xffffff}));
    scene.add(new THREE.Mesh(geometry, material));
    ${slow ? 'await new Promise(resolve => { globalThis.renderGate.release = resolve; });' : ''}
    ${prepare}
    return {scene, camera, dispose() { trace.disposed++; }, update(frame) {
      trace.updates++;
      ${update}
      ${fail ? "throw Error('intentional gate preflight rejection');" : ''}
    }};
  }\n`;
}

async function open(backend, starter) {
  const page = await browser.newPage({viewport:{width:960, height:960}, deviceScaleFactor:1, reducedMotion:'reduce'});
  await page.addInitScript(mode => {
    // Only disable an API. Never fake a successful backend, context or drawing operation.
    if (mode === 'webgl2') Object.defineProperty(navigator, 'gpu', {value:undefined});
    window.renderGate = {traces:{}, instances:{}, acquired:[]};
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
      const ctx = original.call(this, kind, ...args);
      if (ctx && (kind === 'webgpu' || kind === 'webgl2')) window.renderGate.acquired.push(kind);
      return ctx;
    };
  }, backend);
  page.on('pageerror', e => console.error(`${backend}: ${e.message}`));
  await page.goto(url);
  await wait(page, () => window.gameLab?.inspect().input?.active || document.querySelector('#receipt')?.textContent.includes('boot-error'));
  const ui = JSON.parse(await page.locator('#receipt').textContent()); assert.notEqual(ui.kind, 'boot-error', JSON.stringify(ui));
  const boot = await inspect(page); assert.equal(boot.render.hash, hash(starter)); assert.equal(boot.surface.dimension, '3d');
  assert.equal(boot.surface.backend, backend); assert.ok(await page.evaluate(mode => window.renderGate.acquired.includes(mode), backend));
  // Populate an actual lane, then stop its clock. This is a release invariant, not a gameplay test.
  await page.keyboard.down('ArrowRight');
  await wait(page, () => window.gameLab.inspect().frame.steps > 0);
  await page.keyboard.up('ArrowRight'); await page.keyboard.press('Escape');
  const baseline = await inspect(page); assert.equal(baseline.frame.phase, 'paused'); assert.ok(baseline.frame.steps > 0);
  assert.equal(baseline.mounts, 1); assert.ok(baseline.sameBody && baseline.sameCallbacks);
  await page.evaluate(() => Object.assign(window.renderGate, {lab:window.gameLab, board:document.querySelector('#board')}));
  return {page, backend, baseline, session:ui.session};
}

// A screenshot of the board rectangle includes composed sibling/overlay layers and works for
// transient GPU back buffers. Compare decoded RGBA, not potentially different PNG encodings.
async function pixels(page) {
  // Ignore only the transient release message, not the composited GPU rendering layer.
  const png = (await page.locator('#board').screenshot({style:'#release-feed {visibility:hidden !important}'})).toString('base64');
  return page.evaluate(async data => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], {type:'image/png'}));
    const w = bitmap.width, h = bitmap.height, ctx = new OffscreenCanvas(w, h).getContext('2d');
    ctx.drawImage(bitmap, 0, 0); bitmap.close(); const rgba = ctx.getImageData(0, 0, w, h).data;
    const center = 4 * (Math.floor(h / 2) * w + Math.floor(w / 2));
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', rgba)), b => b.toString(16).padStart(2, '0')).join('');
    return {width:w, height:h, center:Array.from(rgba.slice(center, center + 3)), digest};
  }, png);
}
async function verifyLane(lane, state, receipt) {
  const {page, baseline, session} = lane;
  assert.ok(await page.evaluate(() => window.renderGate.lab === window.gameLab && window.renderGate.board === document.querySelector('#board')),
    'player API and original DOM input target must survive');
  for (const key of ['frame','input','revision','edition','bundle','mounts','sameBody','sameCallbacks'])
    assert.deepEqual(state[key], baseline[key], `${lane.backend}: render-only change altered ${key}`);
  assert.equal(state.surface.backend, lane.backend); assert.equal(state.render.backend, lane.backend);
  assert.equal(receipt.session, session); assert.equal(receipt.appliedBundle, baseline.bundle); assert.equal(receipt.bundle, baseline.bundle);
  for (const key of ['mounts','revision','edition','sameBody','sameCallbacks']) assert.equal(receipt[key], baseline[key], key);
  assert.deepEqual(receipt.before, receipt.after); assert.equal(receipt.before.round, baseline.frame.round);
}
async function release(lanes, source, kind, stage) {
  const old = await Promise.all(lanes.map(({page}) => inspect(page))); const offered = hash(source);
  await publish(source);
  const receipts = await Promise.all(lanes.map(async (lane, i) => {
    const {page} = lane, seq = old[i].reports.at(-1).receiptSequence;
    await wait(page, ({offered, seq}) => window.gameLab.inspect().reports.some(r => r.channel === 'render' && r.renderHash === offered && r.receiptSequence > seq), {offered, seq});
    const state = await inspect(page), receipt = state.reports.at(-1);
    assert.equal(receipt.channel, 'render'); assert.equal(receipt.renderHash, offered);
    assert.equal(receipt.kind, kind, JSON.stringify(receipt)); assert.equal(receipt.stage, stage, JSON.stringify(receipt));
    const active = kind === 'paint' ? offered : old[i].render.hash;
    assert.equal(receipt.activeRenderHash, active); assert.equal(state.render.hash, active);
    if (kind === 'paint') assert.notEqual(state.render.contextId, old[i].render.contextId, 'install a fresh graphics instance');
    else assert.equal(state.render.contextId, old[i].render.contextId, 'keep the actual active instance');
    await verifyLane(lane, state, receipt);
    await verifyReceipts(page, state);
    return receipt;
  }));
  const status = await verifyPublished(source);
  for (const receipt of receipts) assert.equal(status.bundle, receipt.appliedBundle);
}
async function verifyDisposal(lanes, source) {
  await Promise.all(lanes.map(async ({page}) => {
    await wait(page, id => window.renderGate.traces[id]?.disposed > 0, hash(source));
    const trace = await page.evaluate(id => window.renderGate.traces[id], hash(source));
    assert.equal(trace.disposed, 1, 'instance disposed exactly once'); assert.equal(trace.geometryDisposed, 1, 'owned geometry disposed exactly once');
    return trace;
  }));
}

// Publish one coherent save, then identify each response by channel, sequence and offered hash.
// The game, not the server offer, supplies all state/identity evidence.
async function change(lane, {game, render, summary}, channels) {
  const {page, session} = lane, before = await inspect(page), seq = before.reports.at(-1).receiptSequence;
  await publish(render, game, summary);
  await wait(page, ({seq, channels}) => channels.every(c => window.gameLab.inspect().reports.some(r =>
    (r.channel ?? 'game') === c && r.receiptSequence > seq)), {seq, channels});
  const state = await inspect(page), latest = await verifyReceipts(page, state);
  const since = state.reports.filter(r => r.receiptSequence > seq);
  assert.deepEqual(since.map(channelOf).sort(), [...channels].sort(), 'one receipt per changed channel, no spurious releases');
  for (const r of since) {
    assert.equal(r.session, session); assert.equal(r.mounts, 1); assert.ok(r.sameBody && r.sameCallbacks);
    assert.equal(r.appliedBundle, state.bundle); assert.equal(r.activeRenderHash, state.render.hash);
  }
  if (channels.includes('render')) assert.equal(latest.render.renderHash, hash(render));
  if (channels.includes('game')) {
    const offer = await json('/scene'); assert.equal(offer.hash, hash(game)); assert.equal(latest.game.bundle, offer.bundle);
  }
  assert.equal(state.mounts, 1); assert.ok(state.sameCallbacks && state.sameBody);
  assert.ok(await page.evaluate(() => window.renderGate.lab === window.gameLab && window.renderGate.board === document.querySelector('#board')));
  return {before, state, latest};
}
const instance = (page, state) => page.evaluate(id => window.renderGate.instances[id], state.render.contextId);
function retained(before, state) {
  for (const key of ['frame','render','input','bundle','revision','edition','fault'])
    assert.deepEqual(state[key], before[key], `rejected candidate changed active ${key}`);
}
function entityScene(field, options = {}, extra = '') {
  return fixture({...options, update:`
    if (!Number.isFinite(frame.${field}?.x)) throw Error('missing ${field} in candidate frame');
    if (frame.poison) { scene.background.setHex(0x00ff00); trace.poisoned = true; throw Error('private candidate poison'); }
    trace.entity = { ...frame.${field} }; trace.phase = frame.phase;
    ${extra}`});
}
function renameEntity(game, from, to) {
  const result = game.replace(`${from}:body[0]`, `${to}:body[0]`); assert.notEqual(result, game);
  return result;
}

async function reviewReleases(lane) {
  const {page} = lane, original = await readFile(gameFile, 'utf8');
  await page.keyboard.press('Escape'); await wait(page, () => window.gameLab.inspect().frame.phase === 'paused');
  const oldPaint = entityScene('player');
  const old = await change(lane, {render:oldPaint}, ['render']);
  assert.equal(old.latest.render.kind, 'paint'); assert.ok(old.state.frame.steps > 0);
  const oldPixels = await pixels(page), avatar = renameEntity(original, 'player', 'avatar'), avatarPaint = entityScene('avatar', {fog:true});
  // Observe the actual wire batch independently of player callbacks; legacy SSE consumers and
  // the new paired consumer must see the same versions, never a mixed intermediate pair.
  await page.evaluate(() => {
    const events = window.renderGate.events = [], stream = window.renderGate.stream = new EventSource('/host-events');
    for (const event of ['message','render','publication']) stream.addEventListener(event, e => {
      const data = JSON.parse(e.data);
      events.push({event, game:data.scene?.hash ?? (event === 'message' ? data.hash : null),
        render:data.render?.hash ?? (event === 'render' ? data.hash : null), changed:data.changed});
    });
  });
  await wait(page, () => window.renderGate.events.some(e => e.event === 'publication'));
  await page.evaluate(() => {
    window.renderGate.events.length = 0;
    const added=window.renderGate.addedNotes=[];
    new MutationObserver(rows=>{for(const row of rows)for(const node of row.addedNodes)added.push(node.textContent);})
      .observe(document.querySelector('#release-feed'),{childList:true});
  });
  const summary='替换角色字段并同步更新原生画法';
  const pair = await change(lane, {game:avatar, render:avatarPaint, summary}, ['game','render']);
  assert.deepEqual(await page.evaluate(()=>window.renderGate.addedNotes),[summary], 'paired release must display its own note exactly once');
  const events = await page.evaluate(() => { window.renderGate.stream.close(); return window.renderGate.events; });
  assert.deepEqual(events.filter(e => e.event === 'publication'), [{event:'publication', game:hash(avatar), render:hash(avatarPaint), changed:{scene:true,render:true}}]);
  assert.ok(events.some(e => e.event === 'message' && e.game === hash(avatar)) && events.some(e => e.event === 'render' && e.render === hash(avatarPaint)), 'legacy scene and render events must remain available');
  assert.ok(['direct','migrated'].includes(pair.latest.game.kind), JSON.stringify(pair.latest.game));
  assert.equal(pair.latest.render.kind, 'paint'); assert.equal(pair.state.bundle, pair.latest.game.bundle);
  assert.equal(pair.state.render.hash, hash(avatarPaint)); assert.notEqual(pair.state.render.contextId, old.state.render.contextId);
  assert.equal(pair.state.edition, old.state.edition + 1); assert.equal(pair.state.revision, old.state.revision + 1);
  const {player, ...unchanged} = old.state.frame;
  assert.deepEqual(pair.state.frame, {...unchanged, avatar:player}, 'joint release must project the nonempty old game into the new field');
  assert.deepEqual((await instance(page, pair.state)).entity, player);
  const avatarPixels = await pixels(page); assert.notEqual(avatarPixels.digest, oldPixels.digest, 'paired scene was not presented');

  // Leave an observable mutation before throwing. Even a failed draw that does not present can
  // otherwise poison the next frame by mutating the ACTIVE scene. Key this probe by instance, not module hash.
  const poison = avatar.replace('avatar:body[0]', "avatar:body[0],poison:state.phase==='paused'");
  const activeTrace = await instance(page, pair.state);
  const rejected = await change(lane, {game:poison}, ['game']);
  assert.equal(rejected.latest.game.kind, 'retained'); assert.match(rejected.latest.game.detail, /private candidate poison/);
  retained(pair.state, rejected.state); assert.deepEqual(await instance(page, rejected.state), activeTrace, 'active instance saw speculative gameplay frames');
  assert.deepEqual(await page.evaluate(()=>window.renderGate.addedNotes),[summary], 'rejected release must not be announced as applied');
  assert.deepEqual(await pixels(page), avatarPixels);
  const isolated = await change(lane, {render:entityScene('avatar')}, ['render']);
  assert.equal(isolated.latest.render.kind, 'paint'); assert.deepEqual(isolated.latest.game, rejected.latest.game);
  assert.deepEqual(await page.evaluate(()=>window.renderGate.addedNotes),[summary,'画面已更新'], 'render-only apply must not replay a previous scene note');
  assert.equal(isolated.state.bundle, pair.state.bundle); assert.deepEqual(isolated.state.frame, pair.state.frame);

  const pawn = renameEntity(avatar, 'avatar', 'pawn').replace('state.steps++;', 'state.steps++; state.score++;');
  const badPaint = entityScene('pawn', {fog:true}, "if (frame.phase === 'paused' && frame.steps) throw Error('paired projected frame rejected');");
  const previousPixels = await pixels(page);
  const bad = await change(lane, {game:pawn, render:badPaint}, ['game','render']);
  assert.equal(bad.latest.game.kind, 'retained'); assert.match(bad.latest.game.detail, /paired projected frame rejected/);
  assert.ok(bad.latest.game.stage); assert.equal(bad.latest.render.kind, 'retained');
  retained(isolated.state, bad.state); assert.deepEqual(await pixels(page), previousPixels);

  const threshold = bad.state.frame.steps;
  const laterFailure = entityScene('pawn', {fog:true}, `if (frame.phase === 'playing' && frame.steps > ${threshold}) throw Error('later render tick failed');`);
  // Correct the paired renderer. The game source on disk is still pawn, not the retained avatar.
  const fixedPair = await change(lane, {game:pawn, render:laterFailure}, ['game','render']);
  assert.equal(fixedPair.latest.render.kind, 'paint'); assert.ok(['direct','migrated'].includes(fixedPair.latest.game.kind));
  assert.deepEqual(fixedPair.state.frame.pawn, player);
  await page.keyboard.press('Escape');
  await wait(page, () => window.gameLab.inspect().fault === 'render');
  const fault = await inspect(page); assert.equal(fault.frame.phase, 'playing'); assert.ok(fault.frame.steps > threshold);
  assert.ok(fault.frame.score > fixedPair.state.frame.score, 'faulting gameplay tick must change observable HUD data');
  assert.match(await page.locator('#notice').textContent(), /later render tick failed/);
  const corrected = entityScene('pawn');
  const resumed = await change(lane, {render:corrected}, ['render']);
  assert.equal(resumed.latest.render.kind, 'paint'); assert.equal(resumed.state.fault, null);
  assert.equal(resumed.state.bundle, fault.bundle); assert.equal(resumed.state.edition, fault.edition);
  await wait(page, n => window.gameLab.inspect().frame.steps > n, resumed.state.frame.steps);
  await page.keyboard.press('Escape'); await wait(page, () => window.gameLab.inspect().frame.phase === 'paused');
  const paused = await inspect(page); assert.equal(await page.locator('#phase').textContent(), '已暂停');
  assert.equal(await page.locator('#score').textContent(), String(paused.frame.score));
  console.log('PASS joint incompatible fields, isolated game-only preflight, retained pair, independent latest receipts, render-fault clock/HUD/input recovery');

  // A real asynchronous WebGPU operation completes before either draw. First candidate frame is
  // valid; only the FINAL sampled draw submits invalid work on the candidate's actual GPU device.
  const invalidFinal = entityScene('pawn', {fog:true, prepare:`
    const device = renderer.backend.device;
    await device.createComputePipelineAsync({layout:'auto',compute:{module:device.createShaderModule({code:'@compute @workgroup_size(1) fn main() {}'}),entryPoint:'main'}});
    trace.gpuPrepared = true;`}, `if (trace.updates === 2) {
      const buffer = device.createBuffer({size:4, usage:GPUBufferUsage.STORAGE});
      const encoder = device.createCommandEncoder(); encoder.clearBuffer(buffer); // missing COPY_DST
      device.queue.submit([encoder.finish()]); buffer.destroy(); trace.invalidSubmitted = true;
    }`);
  const pausedPixels = await pixels(page);
  const gpu = await change(lane, {render:invalidFinal}, ['render']);
  assert.equal(gpu.latest.render.kind, 'retained', JSON.stringify(gpu.latest.render)); retained(paused, gpu.state);
  const trace = await page.evaluate(id => window.renderGate.traces[id], hash(invalidFinal));
  assert.ok(trace.gpuPrepared && trace.invalidSubmitted); assert.equal(trace.updates, 2);
  await verifyDisposal([lane], invalidFinal); assert.deepEqual(await pixels(page), pausedPixels);

  // Restore the render offer before intentionally faulting gameplay. Correct render code must
  // never be allowed to unfreeze an unrelated VM exception, even after a valid render-only swap.
  const restored = await change(lane, {render:corrected}, ['render']); assert.equal(restored.latest.render.kind, 'synced');
  const failingGame = pawn.replace('state.steps++;', `if (state.steps >= ${paused.frame.steps + 2}) throw Error('later game tick failed'); state.steps++;`);
  const gameApplied = await change(lane, {game:failingGame}, ['game']); assert.ok(['direct','migrated'].includes(gameApplied.latest.game.kind));
  await page.keyboard.press('Escape'); await wait(page, () => window.gameLab.inspect().fault === 'game');
  const frozen = await inspect(page); assert.match(await page.locator('#notice').textContent(), /later game tick failed/);
  const unrelated = await change(lane, {render:entityScene('pawn', {fog:true})}, ['render']);
  assert.equal(unrelated.latest.render.kind, 'paint'); assert.equal(unrelated.state.fault, 'game');
  await page.keyboard.press('Escape'); // an incorrectly recovered player would toggle/advance
  assert.deepEqual((await inspect(page)).frame, frozen.frame);
  console.log('PASS final WebGPU validation rollback on real invalid submission; render-only commit does not clear gameplay faults');
}

async function run() {
  await start(); const starter = await readFile(moduleFile, 'utf8'); await verifyPublished(starter);
  // Playwright's full bundled Chromium supports the GPU lane on Windows; its headless shell
  // can launch successfully there yet expose no WebGPU adapter.
  browser = await chromium.launch({headless:true, executablePath:process.env.CHROMIUM_PATH || chromium.executablePath(),
    args:['--enable-unsafe-webgpu','--enable-unsafe-swiftshader']});
  console.log(`Chrome ${browser.version()}`);
  const lanes = []; for (const backend of ['webgpu','webgl2']) lanes.push(await open(backend, starter));
  const screenshots = () => Promise.all(lanes.map(({page}) => pixels(page)));
  const clear = fixture(), fog = fixture({fog:true});
  await release(lanes, clear, 'paint', 'render.applied'); const white = await screenshots();
  await release(lanes, fog, 'paint', 'render.applied'); const red = await screenshots();
  await verifyDisposal(lanes, clear);
  for (let i = 0; i < lanes.length; i++) {
    const [r,g,b] = red[i].center;
    assert.ok(white[i].center.every(c => c > 190), `unfogged bright mesh: ${white[i].center}`);
    assert.ok(r > 140 && r > g * 2 && r > b * 2, `fog-colored mesh: ${red[i].center}`);
    assert.notEqual(white[i].digest, red[i].digest);
  }
  const broken = fixture({fail:true});
  await release(lanes, broken, 'retained', 'render.preflight'); await verifyDisposal(lanes, broken);
  assert.deepEqual(await screenshots(), red, 'preflight failure changed paused pixels');
  // Valid ESM source that fails during module evaluation, before a factory can acquire resources.
  await release(lanes, `throw Error('intentional gate import failure');\n${clear}`, 'retained', 'render.prepare');
  assert.deepEqual(await screenshots(), red, 'import failure changed paused pixels');
  await release(lanes, fog, 'synced', 'render.synced');
  assert.deepEqual(await screenshots(), red, 'restore to active hash changed pixels');

  // A manual promise barrier is deterministic, including on slow software GPUs. Wait for BOTH
  // factories to block; publish the winner and require its receipt BEFORE releasing either loser.
  const stale = fixture({slow:true, fog:true}); await publish(stale);
  await Promise.all(lanes.map(({page}) => wait(page, () => typeof window.renderGate.release === 'function')));
  await verifyPublished(stale); assert.deepEqual(await screenshots(), red, 'private candidate leaked onto board');
  await release(lanes, clear, 'paint', 'render.applied');
  await Promise.all(lanes.map(({page}) => page.evaluate(() => window.renderGate.release())));
  await verifyDisposal(lanes, stale); await verifyDisposal(lanes, fog);
  assert.deepEqual(await screenshots(), white, 'losing async scene replaced or disturbed the winner');
  for (const [i, lane] of lanes.entries()) {
    const state = await inspect(lane.page), last = state.reports.at(-1);
    assert.ok(!state.reports.some(r => r.channel === 'render' && r.renderHash === hash(stale)), 'stale completion emitted a receipt');
    assert.equal(state.render.hash, hash(clear)); assert.equal(last.activeRenderHash, hash(clear)); await verifyLane(lane, state, last);
    console.log(`PASS ${lane.backend}: round=${state.frame.round} steps=${state.frame.steps} mounts=${state.mounts}; fog ${white[i].center}→${red[i].center}; retained RGBA=${red[i].digest.slice(0,16)}; restore and stale disposal verified`);
  }

  // Keep one real game clock running while the candidate factory is waiting on assets.
  await lanes[1].page.close();
  const {page, session, baseline} = lanes[0];
  const running = clear.replace("frame.phase !== 'paused'", "!['paused','playing'].includes(frame.phase)");
  await release([lanes[0]], running, 'paint', 'render.applied');
  await page.keyboard.press('Escape');
  await wait(page, () => window.gameLab.inspect().frame.phase === 'playing');
  const delayed = running.replace('return {scene, camera, dispose()',
    'await new Promise(resolve => { globalThis.renderGate.readyToCommit = resolve; }); return {scene, camera, dispose()');
  await publish(delayed);
  await wait(page, () => typeof window.renderGate.readyToCommit === 'function');
  const preparing = await inspect(page); assert.equal(preparing.render.hash, hash(running));
  await wait(page, step => window.gameLab.inspect().frame.steps >= step + 8, preparing.frame.steps);
  await page.evaluate(() => window.renderGate.readyToCommit());
  await wait(page, id => window.gameLab.inspect().render.hash === id, hash(delayed));
  const receipt = (await inspect(page)).reports.at(-1);
  assert.equal(receipt.stage, 'render.applied'); assert.equal(receipt.session, session);
  assert.equal(receipt.before.phase, 'playing'); assert.ok(receipt.before.steps >= preparing.frame.steps + 8);
  assert.deepEqual(receipt.after, receipt.before); assert.equal(receipt.mounts, 1);
  assert.equal(receipt.revision, baseline.revision); assert.ok(receipt.sameCallbacks && receipt.sameBody);
  await wait(page, step => window.gameLab.inspect().frame.steps > step, receipt.after.steps);
  console.log(`PASS running WebGPU: steps ${preparing.frame.steps} → ${receipt.before.steps} during prepare; latest frame committed and clock continued`);
  await reviewReleases(lanes[0]);
}
try { await run(); }
finally {
  try { await browser?.close(); }
  finally {
    if (server?.pid && server.exitCode === null && server.signalCode === null) { const done = once(server, 'exit'); server.kill(); await done; }
    assert.equal(await realpath(temp), temp); assert.equal(path.dirname(temp), await realpath(tmpdir())); assert.ok(path.basename(temp).startsWith('qjs-render-gate-'));
    await rm(temp, {recursive:true});
  }
}
