// An isolated generated 3D game. All saves after boot replace one asset at its existing path.
import assert from 'node:assert/strict';
import {mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';

const paintPath = 'assets/paint.png';
const modelPath = 'assets/models/boat.glb';
// Lossless, opaque 1×1 RGB PNGs. Their pixels are also checked through Canvas drawImage.
const red = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4ICICAAMQARkzdtKQAAAAAElFTkSuQmCC', 'base64');
const green = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQea0LAAJDAS1WUtFkAAAAAElFTkSuQmCC', 'base64');
const blue = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQEfkAAAFYARnLc0DHAAAAAElFTkSuQmCC', 'base64');

// One UV-mapped triangle and a named pivot. B is twice as wide in model space.
function triangleGLB(name, width, pivot = 'Rudder') {
  const floats = [-width, -.8, 0, width, -.8, 0, 0, .8, 0, 0, 1, 1, 1, .5, 0];
  const bin = Buffer.alloc(4 * floats.length);
  floats.forEach((value, i) => bin.writeFloatLE(value, i * 4));
  const json = Buffer.from(JSON.stringify({asset:{version:'2.0'}, scene:0, scenes:[{nodes:[0]}],
    nodes:[{name:pivot, children:[1]}, {name, mesh:0}], meshes:[{primitives:[{attributes:{POSITION:0, TEXCOORD_0:1}}]}],
    buffers:[{byteLength:bin.length}], bufferViews:[{buffer:0, byteLength:36}, {buffer:0, byteOffset:36, byteLength:24}],
    accessors:[{bufferView:0, componentType:5126, count:3, type:'VEC3', min:[-width,-.8,0], max:[width,.8,0]},
      {bufferView:1, componentType:5126, count:3, type:'VEC2'}]}));
  const padding = Buffer.alloc((4 - json.length % 4) % 4, 0x20);
  const header = Buffer.alloc(20), binHeader = Buffer.alloc(8);
  header.write('glTF'); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + json.length + padding.length + bin.length, 8);
  header.writeUInt32LE(json.length + padding.length, 12); header.write('JSON', 16);
  binHeader.writeUInt32LE(bin.length); binHeader.write('BIN\0', 4);
  return Buffer.concat([header, json, padding, binHeader, bin]);
}
const slim = triangleGLB('HullA', .65), wide = triangleGLB('HullB', 1.3);
const fixture = `export function createScene({THREE, surface, renderer, resources}) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x172737);
  const camera = new THREE.PerspectiveCamera(40, surface.width / surface.height, .1, 20);
  camera.position.z = 5;
  globalThis.assetGate = {scene, trackBuilds:0, renderer};
  const probe = globalThis.gpuProbe = {offscreen:false, sawTimedUpdate:false, hostElapsedDraw:false, hostTimestampDraw:false, checkedOwner:false, error:null};
  const target = resources.own(new THREE.RenderTarget(16,16));
  const offscreen = new THREE.Scene();
  offscreen.add(new THREE.Mesh(resources.own(new THREE.PlaneGeometry(1,1)), resources.own(new THREE.MeshBasicMaterial())));
  const previousBefore = scene.onBeforeRender, previousAfter = scene.onAfterRender;
  const device = renderer.backend.device;
  let encodeDeferred;
  if (!device) {
    const gl = renderer.getContext(), ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    probe.ext = ext;
    if (ext) {
      const elapsed = ext.TIME_ELAPSED_EXT;
      if (typeof gl.beginQuery === 'function') {
        const original = gl.beginQuery;
        gl.beginQuery = function(target, query) {
          if (probe.offscreen && target === elapsed) probe.hostElapsedDraw = true;
          return original.call(this, target, query);
        };
      }
      if (typeof ext.queryCounterEXT === 'function') {
        const original = ext.queryCounterEXT;
        ext.queryCounterEXT = function(query, target) {
          if (probe.offscreen && target === ext.TIMESTAMP_EXT) probe.hostTimestampDraw = true;
          return original.call(this, query, target);
        };
      }
      if (gl.getQuery(elapsed, ext.QUERY_COUNTER_BITS_EXT) > 0) {
        let own;
        scene.onBeforeRender = () => {
          if (!probe.checkOwner) return;
          own = gl.createQuery(); gl.beginQuery(elapsed, own);
          if (gl.getQuery(elapsed, gl.CURRENT_QUERY) !== own) probe.error = 'host occupied the elapsed target in onBeforeRender';
        };
        scene.onAfterRender = () => {
          if (!own) return;
          if (gl.getQuery(elapsed, gl.CURRENT_QUERY) !== own) probe.error = 'scene lost its elapsed query before onAfterRender';
          gl.endQuery(elapsed);
          if (gl.getError() !== gl.NO_ERROR) probe.error = 'query conflict produced a WebGL error';
          gl.deleteQuery(own); own = null;
          probe.checkedOwner = true; probe.checkOwner = false;
        };
      }
    }
  } else {
    const Encoder = globalThis.GPUCommandEncoder, begin = Encoder?.prototype.beginRenderPass;
    if (begin && !Encoder.prototype.__assetGateWrapped) {
      Encoder.prototype.beginRenderPass = function(descriptor) {
        const pass = begin.call(this, descriptor);
        if (probe.encodingDeferred) {
          probe.sawDeferredPass = true;
          probe.deferredTimestampWrites = descriptor.timestampWrites !== undefined;
        } else if (probe.offscreen && descriptor.timestampWrites?.querySet?.type === 'timestamp') {
          probe.sawTimedUpdate = true;
        }
        return pass;
      };
      Object.defineProperty(Encoder.prototype, '__assetGateWrapped', {value:true});
    }
    if (device.features.has('timestamp-query')) {
      const texture = device.createTexture({size:[1,1], format:'rgba8unorm', usage:GPUTextureUsage.RENDER_ATTACHMENT});
      resources.defer(() => texture.destroy());
      let deferred, encodingError;
      encodeDeferred = () => {
        // Record independent commands in the very same update as the timed Three.js pass.
        // Keep them unsubmitted until the test has observed a ready host GPU sample.
        device.pushErrorScope('validation');
        probe.encodingDeferred = true;
        try {
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginRenderPass({colorAttachments:[{view:texture.createView(),
            loadOp:'clear', storeOp:'store', clearValue:{r:0,g:0,b:0,a:1}}]});
          pass.end();
          deferred = encoder.finish();
        } finally {
          probe.encodingDeferred = false;
          encodingError = device.popErrorScope();
        }
      };
      probe.submitDeferred = async () => {
        if (!deferred) throw Error('custom commands were not recorded during the timed update');
        device.pushErrorScope('validation');
        let submittingError;
        try { device.queue.submit([deferred]); }
        finally { submittingError = device.popErrorScope(); deferred = undefined; }
        const [encoding, submitting] = await Promise.all([encodingError, submittingError, device.queue.onSubmittedWorkDone()]);
        return {observed:probe.sawDeferredPass, timestampWrites:probe.deferredTimestampWrites,
          encodingError:encoding?.message ?? null, submittingError:submitting?.message ?? null};
      };
    }
  }
  globalThis.assetGate.restoreProbe = () => { scene.onBeforeRender = previousBefore; scene.onAfterRender = previousAfter; };
  return {scene, camera, update(frame) {
    if (frame.phase !== 'playing' || probe.sawTimedUpdate) return;
    probe.offscreen = true;
    const previous = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(target); renderer.render(offscreen,camera);
      if (probe.sawTimedUpdate) encodeDeferred?.();
    } finally { renderer.setRenderTarget(previous); probe.offscreen = false; }
    // WebGPU sets sawTimedUpdate from the timestampWrites descriptor. WebGL records a real
    // host query around a native draw; the panel's ready sample is checked by the caller.
    probe.sawTimedUpdate ||= probe.hostElapsedDraw || probe.hostTimestampDraw;
    if (probe.sawTimedUpdate && probe.ext) probe.checkOwner = true;
  }};
}
function player({THREE, group, assets, resources, state}) {
  const model = assets.model('hull');
  const pivot = model.getObjectByName('Rudder');
  if (!pivot) throw Error('fixture requires node Rudder');
  const mesh = pivot.children[0];
  const material = resources.own(new THREE.MeshBasicMaterial({side:THREE.DoubleSide, toneMapped:false}));
  if (assets.bindTexture('paint', material) !== undefined) throw Error('bindTexture must not expose the texture');
  mesh.material = material;
  group.add(model);
  const trimMaterial = resources.own(new THREE.MeshBasicMaterial({toneMapped:false}));
  assets.bindTexture('paint', trimMaterial);
  const trim = new THREE.Mesh(resources.own(new THREE.PlaneGeometry(.12,.12)), trimMaterial);
  trim.name = 'Trim'; trim.position.set(1.7,.9,0); group.add(trim);
  group.userData.inherited = state.angle ?? 0;
  state.angle ??= 0;
  return {update(frame) {
    // Only running frames advance the joint. The paused frame cannot recreate this pose.
    if (frame.phase === 'playing' && frame.steps !== state.step) {
      state.step = frame.steps;
      state.angle = Math.min(.45, state.angle + .03);
    }
    pivot.rotation.z = state.angle;
  }};
}
function swatch({THREE, group, assets, resources}) {
  const image = assets.image('paint'), canvas = new OffscreenCanvas(1, 1);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const texture = assets.texture('paint');
  const patch = new THREE.Mesh(resources.own(new THREE.PlaneGeometry(.12,.12)),
    resources.own(new THREE.MeshBasicMaterial({map:texture,toneMapped:false})));
  patch.position.set(-1.7,.9,0); group.add(patch);
  if (!texture.isTexture || texture.colorSpace !== THREE.SRGBColorSpace) throw Error('expected an sRGB color texture');
  group.userData.rgba = Array.from(ctx.getImageData(0, 0, 1, 1).data);
  return {update() {
    if (group.userData.rgba[2] > 200) throw Error('fixture rejects blue paint during preview');
  }};
}
function track({THREE, group, resources}) {
  globalThis.assetGate.trackBuilds++;
  const geometry = resources.own(new THREE.BoxGeometry(.4, .15, .1));
  const material = resources.own(new THREE.MeshBasicMaterial({color:0x888888}));
  group.position.set(1.6, -1, 0);
  group.add(new THREE.Mesh(geometry, material));
  // Keep the visible fixture unchanged while exercising the whole-scene inventory.
  const hidden = new THREE.Group(); hidden.visible = false; group.add(hidden);
  globalThis.assetGate.testGeometryOwner = hidden;
  const copies = resources.own(new THREE.InstancedMesh(geometry, material, 5));
  copies.count = 2; hidden.add(copies); // 2 × 12 faces, with room for 5 instances

  const plain = resources.own(new THREE.BufferGeometry());
  plain.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12 * 3), 3));
  plain.addGroup(0, 3, 0); // single-material Mesh ignores groups
  plain.setDrawRange(3, 30);
  const repeated = new THREE.Mesh(plain, material);
  repeated.count = 3; hidden.add(repeated); // 3 × 3 non-indexed faces after clipping

  const grouped = resources.own(new THREE.InstancedBufferGeometry());
  grouped.setIndex(geometry.index); grouped.setAttribute('position', geometry.attributes.position);
  grouped.addGroup(0, 9, 0); grouped.addGroup(9, 6, 2); grouped.addGroup(15, 21, 1);
  grouped.setDrawRange(4, 18); grouped.instanceCount = 4;
  const hiddenMaterial = resources.own(new THREE.MeshBasicMaterial({visible:false}));
  const instanced = new THREE.Mesh(grouped, [material, hiddenMaterial]);
  instanced.count = 7; hidden.add(instanced); // 4 × (floor(5/3) + floor(7/3)), missing slot 2

  const batch = resources.own(new THREE.BatchedMesh(8, 80, 120, material));
  const box = batch.addGeometry(geometry, 30, 42);
  const planeGeometry = resources.own(new THREE.PlaneGeometry(1, 1));
  planeGeometry.setDrawRange(0, 3); // r180 copies the full geometry range into the batch
  const plane = batch.addGeometry(planeGeometry, 9, 18);
  batch.addInstance(box);
  const deleted = batch.addInstance(box);
  batch.setVisibleAt(batch.addInstance(plane), false);
  batch.addInstance(plane);
  batch.deleteInstance(deleted); // live IDs 0, 2, 3 account for 12 + 2 + 2 faces
  hidden.add(batch);
  return {};
}
export const renderParts = {player, swatch, track};
`;

export async function installRenderAssetsFixture(dir) {
  const file = name => path.join(dir, name);
  assert.deepEqual(JSON.parse(await readFile(file('render-assets.json'), 'utf8')), {}, 'new Three projects ship an empty manifest');
  assert.ok((await stat(file('assets'))).isDirectory());
  const source = await readFile(file('game.mjs'), 'utf8');
  const scored = source.replace('state.steps++;', 'state.steps++; state.score++;');
  assert.notEqual(scored, source);
  await mkdir(file('assets/models'));
  await Promise.all([
    writeFile(file(modelPath), slim), writeFile(file(paintPath), red),
    writeFile(file('render-assets.json'), JSON.stringify({player:{hull:modelPath, paint:paintPath}, swatch:{paint:paintPath}})),
    writeFile(file('game.mjs'), scored), writeFile(file('render-scene.mjs'), fixture),
  ]);
}

async function snapshot(page) {
  return page.evaluate(async () => {
    const {scene, trackBuilds} = window.assetGate;
    const player = scene.getObjectByName('player'), pivot = player.getObjectByName('Rudder'), hull = pivot.children[0];
    const swatch = scene.getObjectByName('swatch'), track = scene.getObjectByName('track'), rail = track.children[0];
    // Detect disposal even if a cache hands a later factory the same stale geometry object.
    const counts = window.assetGate.disposals ??= new WeakMap();
    if (!counts.has(hull.geometry)) {
      const geometry = hull.geometry;
      counts.set(geometry, 0);
      geometry.addEventListener('dispose', () => counts.set(geometry, counts.get(geometry) + 1));
    }
    const board = document.querySelector('#board');
    const pixels = board.getContext('2d').getImageData(0, 0, board.width, board.height).data;
    let red = 0, green = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] > 150 && pixels[i + 1] < 80 && pixels[i + 2] < 80) red++;
      if (pixels[i + 1] > 150 && pixels[i] < 80 && pixels[i + 2] < 80) green++;
    }
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', pixels)), v => v.toString(16).padStart(2,'0')).join('');
    const trimMaterial = player.getObjectByName('Trim').material;
    return {root:scene.uuid, track:[trackBuilds, track.uuid, rail.uuid, rail.geometry.uuid, rail.material.uuid],
      hull:{group:player.uuid, model:player.children[0].uuid, pivot:pivot.uuid, mesh:hull.uuid, geometry:hull.geometry.uuid,
        material:hull.material.uuid, trimMaterial:trimMaterial.uuid},
      name:hull.name, angle:pivot.rotation.z, inherited:player.userData.inherited, disposed:counts.get(hull.geometry),
      map:hull.material.map.uuid, trimMap:trimMaterial.map.uuid, rgba:swatch.userData.rgba, red, green, digest};
  });
}

export async function verifyRenderAssets({project, open, inspect}) {
  const pages = [];
  const views = () => Promise.all(pages.map(snapshot));
  const states = () => Promise.all(pages.map(inspect));
  const lanes = ['webgpu', 'webgl2'];
  async function save(name, bytes, kind, detail) {
    const before = await states();
    await writeFile(path.join(project.dir, name), bytes);
    await Promise.all(pages.map(async (page, i) => {
      const old = before[i], prior = old.latestReports.render;
      await page.waitForFunction(seq => window.gameLab.inspect().latestReports.render.receiptSequence > seq, prior.receiptSequence);
      const now = await inspect(page), r = now.latestReports.render;
      assert.equal(r.kind, kind, `${name} ${JSON.stringify(r)}`);
      if (detail) assert.match(r.detail, detail);
      assert.equal(r.channel, 'render'); assert.equal(r.session, prior.session);
      assert.notEqual(r.renderHash, prior.renderHash, 'asset bytes must change the offered render version');
      assert.equal((await fetch(project.url + 'render').then(r => r.json())).hash, r.renderHash);
      assert.equal(r.activeRenderHash, now.render.hash);
      if (kind === 'retained') {
        assert.match(r.stage, /^render\.(prepare|preflight)$/); assert.deepEqual(now.render, old.render);
      } else {
        assert.equal(r.stage, kind === 'paint' ? 'render.applied' : 'render.synced'); assert.equal(r.renderHash, now.render.hash);
      }
      assert.deepEqual(r.before, r.after); assert.equal(r.after.steps, old.frame.steps); assert.equal(r.after.score, old.frame.score);
      for (const key of ['frame','input','bundle','revision','edition','mounts','fault']) assert.deepEqual(now[key], old[key], key);
      assert.equal(now.mounts, 1); assert.ok(now.sameBody && now.sameCallbacks && r.sameBody && r.sameCallbacks);
      assert.equal(now.render.contextId, old.render.contextId); assert.deepEqual(now.latestReports.game, old.latestReports.game);
      await page.waitForFunction(async ({session, receiptSequence, renderHash, activeRenderHash}) => {
        const {reports} = await fetch('/status').then(res => res.json());
        return reports.some(r => r.session === session && r.channel === 'render' && r.receiptSequence === receiptSequence &&
          r.renderHash === renderHash && r.activeRenderHash === activeRenderHash);
      }, r);
    }));
    return views();
  }
  try {
    for (const lane of lanes) {
      const p = await open(project, lane, '3d'); pages.push(p);
      await p.waitForFunction(() => window.gameLab.inspect().latestReports.render?.stage === 'render.synced');
      await p.keyboard.down('ArrowRight');
      try { await p.waitForFunction(() => window.gameLab.inspect().frame.player.x >= 115); }
      finally { await p.keyboard.up('ArrowRight'); }
      const canTime=await p.evaluate(()=>{
        const {renderer}=window.assetGate;
        if(renderer.backend.device)return renderer.backend.device.features.has('timestamp-query');
        const gl=renderer.getContext(), ext=gl.getExtension('EXT_disjoint_timer_query_webgl2');
        return !!ext && ((typeof ext.queryCounterEXT === 'function' && gl.getQuery(ext.TIMESTAMP_EXT,ext.QUERY_COUNTER_BITS_EXT)>0) ||
          gl.getQuery(ext.TIME_ELAPSED_EXT,ext.QUERY_COUNTER_BITS_EXT)>0);
      });
      try { await p.waitForFunction(available=>{
        const text=document.querySelector('.qjs-performance-panel')?.textContent??'';
        return /帧间隔\s*\d+[.]\d+ ms/.test(text) && /更新\s*\d+[.]\d{2}/.test(text) && /提交\s*\d+[.]\d{2}/.test(text) &&
          (available ? /GPU\s*\d+[.]\d+ ms/ : /GPU\s*不可用/).test(text);
      },canTime,{timeout:12000}); } catch(error) {
        console.error(`GPU sample failed (${lane}, canTime=${canTime}):`,await p.locator('.qjs-performance-panel').innerText());
        throw error;
      }
      if (canTime) {
        await p.waitForFunction(webgpu => {
          const probe = window.gpuProbe;
          return probe?.sawTimedUpdate && (webgpu || probe.checkedOwner);
        }, lane === 'webgpu', {timeout:12000});
        const probe = await p.evaluate(() => window.gpuProbe && ({...window.gpuProbe}));
        assert.equal(probe.error, null, `${lane} scene-owned timer query conflict: ${JSON.stringify(probe)}`);
        assert.ok(probe.hostElapsedDraw || probe.hostTimestampDraw || lane === 'webgpu',
          `${lane} offscreen render was not inside a host GPU query: ${JSON.stringify(probe)}`);
        if (lane === 'webgpu') {
          const deferred = await p.evaluate(() => window.gpuProbe.submitDeferred());
          assert.deepEqual(deferred, {observed:true, timestampWrites:false, encodingError:null, submittingError:null},
            'a custom pass recorded during GPU sampling must be unmodified and remain valid when submitted later');
        }
      }
      await p.keyboard.press('Escape');
      await p.waitForFunction(() => window.gameLab.inspect().frame.phase === 'paused' && document.querySelector('#phase').textContent === '已暂停');
      const panel=await p.locator('.qjs-performance-panel').innerText();
      assert.match(panel,/三角面\s*78\b/,'17 visible faces + 24 instanced + 9 repeated + 12 grouped + 16 batched');
      assert.match(panel,/网格实例\s*16\b/,'4 visible meshes + 2 instanced + 3 repeated + 4 grouped + 3 live batch slots');
      assert.doesNotMatch(panel,/FPS|P95|资源|paint\.png|boat\.glb/);
    }
    for (const page of pages) await page.evaluate(() => {
      window.assetGate.testGeometryOwner?.removeFromParent();
      window.assetGate.restoreProbe?.();
    });
    const initial = await views(), started = await states();
    const repainted = await save(paintPath, green, 'paint');
    const remodeled = await save(modelPath, wide, 'paint');
    for (const [i, a] of initial.entries()) {
      const b = repainted[i], c = remodeled[i];
      assert.ok(started[i].frame.score > 0 && started[i].frame.steps > 0 && started[i].frame.player.x > 100);
      assert.equal(a.name, 'HullA'); assert.ok(a.angle > 0); assert.equal(a.inherited, 0);
      assert.deepEqual(a.rgba, [240,20,20,255]); assert.ok(a.red > 100 && a.green === 0);
      assert.deepEqual(b.rgba, [20,235,45,255]); assert.ok(b.green > 100 && b.red === 0);
      assert.notEqual(b.digest, a.digest); assert.deepEqual(b.hull, a.hull, 'texture binding must preserve mounted model, geometry and material');
      assert.equal(b.angle, a.angle); assert.equal(c.name, 'HullB');
      assert.notEqual(c.hull.mesh, b.hull.mesh, 'new named mesh must be mounted');
      assert.equal(c.inherited, a.angle); assert.equal(c.angle, a.angle); assert.deepEqual(c.rgba, b.rgba);
      assert.ok(c.green > 1.8 * b.green, `wider replacement model must reach board (${b.green} → ${c.green} pixels)`);
      assert.notEqual(b.map, a.map, 'a texture-only save must install a new texture');
      for (const state of [a,b,c]) {
        assert.equal(state.trimMap, state.map, 'both material slots must use the current texture');
        assert.equal(state.root, a.root); assert.deepEqual(state.track, a.track); assert.equal(state.disposed, 0);
      }
    }
    // A malformed resource and a valid GLB missing a gameplay node both keep the complete active result.
    for (const [file, bad, good, detail] of [
      [modelPath, Buffer.from('broken GLB'), wide, /GLB/i],
      [modelPath, triangleGLB('HullC', 1.3, 'OtherJoint'), wide, /Rudder/],
      [paintPath, green.subarray(0, 16), green, /paint\.png/i], // valid signature, invalid image data
      [paintPath, blue, green, /rejects blue paint/], // bound map is already swapped during preview
    ]) {
      assert.deepEqual(await save(file, bad, 'retained', detail), remodeled);
      assert.deepEqual(await save(file, good, 'synced'), remodeled, 'restoring accepted bytes must retain mounted resources and pixels');
    }
    await save(modelPath, slim, 'paint');
    const restored = await save(paintPath, red, 'paint'), final = await states();
    for (const [i, value] of restored.entries()) {
      const old = initial[i], lane = final[i];
      assert.equal(lane.render.hash, started[i].render.hash, 'same module and original bytes must restore the original version');
      assert.equal(value.digest, old.digest); assert.deepEqual(value.rgba, old.rgba); assert.equal(value.name, old.name);
      assert.deepEqual(value.track, old.track); assert.equal(value.angle, old.angle); assert.equal(value.disposed, 0);
      console.log(`PASS render assets ${lanes[i]}: round=${lane.frame.round}, steps=${lane.frame.steps}, score=${lane.frame.score}, mounts=1, pose=${value.angle}, red/green/wide pixels=${old.red}/${repainted[i].green}/${remodeled[i].green}, restored=${lane.render.hash}`);
    }
    assert.equal(await readFile(path.join(project.dir, 'render-scene.mjs'), 'utf8'), fixture);
  } finally { await Promise.all(pages.map(page => page.close())); }
}
