// Browser render modules are trusted same-origin ESM. Legacy scenes use a private GPU per
// candidate. Component edits retain the mounted scene, GPU and unaffected groups.
import * as THREE from '/three/three.webgpu.js';

const MAX_RESOURCES = 8192, PREPARE_MS = 45000;
const detail = e => String(e?.message ?? e).slice(0, 2000);
function version(offer) {
  if (offer?.error) throw Error(detail(offer.error));
  if (typeof offer?.hash !== 'string' || !/^[0-9a-f]{16}$/.test(offer.hash)) throw Error('无效的浏览器画法版本');
  return offer.hash;
}
function cleanup(fn) {
  try { const result = fn(); if (result?.then) Promise.resolve(result).catch(e => console.error('画法资源释放失败', e)); }
  catch (e) { console.error('画法资源释放失败', e); }
}
function owner() {
  const controller = new AbortController(), {signal} = controller;
  const stack = [], owned = new WeakSet();
  function defer(fn) {
    if (typeof fn !== 'function') throw Error('resources.defer 需要清理函数');
    if (signal.aborted || stack.length >= MAX_RESOURCES) {
      cleanup(fn); signal.throwIfAborted(); throw Error('画法资源数量超出上限');
    }
    stack.push(fn);
  }
  function own(obj) {
    if (typeof obj?.dispose !== 'function') throw Error('resources.own 需要可 dispose 的资源');
    if (!owned.has(obj)) { owned.add(obj); defer(() => obj.dispose()); }
    signal.throwIfAborted(); return obj;
  }
  signal.addEventListener('abort', () => { while (stack.length) cleanup(stack.pop()); }, {once:true});
  return {controller, signal, resources:Object.freeze({own, defer})};
}
// Import, GPU init and user factories need not cooperate with cancellation. Stop waiting now;
// allocations returned later are handed to the already revoked owner and released immediately.
function cancellable(promise, signal) {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    if (signal.aborted) cancel(); else signal.addEventListener('abort', cancel, {once:true});
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}
function newCanvas(board) {
  const canvas = board.ownerDocument.createElement('canvas');
  canvas.width = board.width; canvas.height = board.height;
  return canvas;
}
function releaseBackend(backend) {
  if (backend?.isWebGPUBackend) {
    cleanup(() => backend.context?.unconfigure()); cleanup(() => backend.device?.destroy());
  }
}
async function openGPU(board, signal, requiredBackend) {
  let failure;
  // An edit preflight must use the active API. Ordinary scene releases may still fall back.
  const attempts=requiredBackend?[requiredBackend==='webgl2']:(navigator.gpu?[false,true]:[true]);
  // Three may itself switch backend during init. Use a fresh canvas for each explicit retry:
  // even a partially initialized canvas can be locked to the first context type forever.
  for (const forceWebGL of attempts) {
    signal.throwIfAborted();
    let renderer, initial, gl, initialized = false, lost = false;
    function dispose() {
      if (initialized) cleanup(() => renderer.dispose()); // r180 dispose() otherwise re-enters init
      if (gl && !gl.isContextLost()) cleanup(() => gl.getExtension('WEBGL_lose_context')?.loseContext());
      releaseBackend(renderer?.backend); if (initial !== renderer?.backend) releaseBackend(initial);
    }
    try {
      const canvas = newCanvas(board);
      const floatColor = g => g.getExtension('EXT_color_buffer_float') || g.getExtension('EXT_color_buffer_half_float');
      gl = forceWebGL ? canvas.getContext('webgl2', {antialias:false}) : undefined;
      if (forceWebGL && !gl) throw Error('缺少 WebGL 2 上下文');
      renderer = new THREE.WebGPURenderer({canvas, forceWebGL, context:gl, alpha:false,
        colorBufferType:gl && !floatColor(gl) ? THREE.UnsignedByteType : THREE.HalfFloatType});
      initial = renderer.backend;
      renderer.onDeviceLost = info => { if ((info.api === 'WebGPU') === !!renderer.backend.isWebGPUBackend) lost = true; };
      await renderer.init(); initialized = true; signal.throwIfAborted();
      if (initial !== renderer.backend) { releaseBackend(initial); initial = renderer.backend; }
      const backend = renderer.backend.isWebGPUBackend ? 'webgpu' : renderer.backend.isWebGLBackend ? 'webgl2' : null;
      if (!backend) throw Error('未知的 Three 后端');
      if (requiredBackend&&backend!==requiredBackend)throw Error(`编辑预检需要活动后端 ${requiredBackend}，实际取得 ${backend}`);
      if (backend === 'webgl2') {
        gl = renderer.getContext();
        if (!forceWebGL && !floatColor(gl)) throw Error('改用 WebGL 2 的 LDR 输出');
        renderer.debug.onShaderError = (g,p) => { throw Error(g.getProgramInfoLog(p) || 'WebGL 着色器链接失败'); };
      }
      const isDeviceLost = () => lost || !!gl?.isContextLost();
      const check = () => {
        if (isDeviceLost()) throw Error('Three 图形设备已丢失');
      };
      // Error scopes belong to this private device. A render() return alone doesn't mean the
      // submission was valid: collect the GPU's asynchronous errors for the work just issued.
      const checkSubmission = () => {
        check(); if (gl) { const code = gl.getError(); if (code !== gl.NO_ERROR) throw Error(`WebGL 错误 ${code}`); }
      };
      async function probe(draw) {
        const device = renderer.backend.device;
        if (!device) { await draw(); checkSubmission(); return; }
        device.pushErrorScope('internal'); device.pushErrorScope('validation'); device.pushErrorScope('out-of-memory');
        try {
          const result = draw(); if (result?.then) await result;
        } finally {
          // Pop in the same turn as a synchronous draw, before any unrelated callbacks can
          // issue more commands. Wait for both the scope results and the queue completion.
          const errors = await Promise.all([device.popErrorScope(), device.popErrorScope(),
            device.popErrorScope(), device.queue.onSubmittedWorkDone()]);
          const err = errors.find(Boolean); if (err) throw Error(detail(err), {cause:err});
        }
        check();
      }
      renderer.setSize(board.width, board.height, false);
      await cancellable(probe(() => renderer.render(new THREE.Scene(), new THREE.PerspectiveCamera())), signal);
      signal.throwIfAborted(); check();
      let references = 1;
      const startTimer = timerSource(renderer);
      const gpu = {renderer, backend, isDeviceLost, check, checkSubmission, probe, startTimer, contextId:++nextContext,
        retain() { references++; return gpu; },
        dispose() { if (--references === 0) { if (startTimer?.dispose) cleanup(startTimer.dispose); dispose(); } },
      };
      return gpu;
    } catch (e) { failure = e; gl ??= renderer?.backend?.gl; dispose(); signal.throwIfAborted(); }
  }
  if(requiredBackend)throw Error(`编辑预检无法取得活动后端 ${requiredBackend}：${detail(failure)}`,{cause:failure});
  throw Error(`此游戏需要 WebGPU 或 WebGL 2：${detail(failure)}`, {cause:failure});
}

// The real #board is both the event target and a persistent front buffer. A 2D drawImage is
// just a presentation copy: all scene drawing uses the detached Three GPU renderer. Keeping a
// private, persistent staging bitmap also works when the GPU drawing buffer is not preserved.
// If a previous context type locked #board, use an adjacent, pointer-transparent front instead.
function frontBuffer(board) {
  let front = board, context = board.getContext('2d', {alpha:false}), wrapper;
  if (!context) {
    front = newCanvas(board); context = front.getContext('2d', {alpha:false});
    if (!context) throw Error('浏览器不支持画面合成');
    front.setAttribute('aria-hidden','true');
    Object.assign(front.style,{position:'absolute',inset:'0',width:'100%',height:'100%',pointerEvents:'none',objectFit:'contain'});
    if (!board.parentElement?.matches('.viewport')) {
      wrapper = board.ownerDocument.createElement('div'); wrapper.style.position = 'relative';
      board.before(wrapper); wrapper.append(board);
    }
    board.after(front);
  }
  return {paint(image) {
    if (context.isContextLost?.()) throw Error('画面合成上下文已丢失');
    context.drawImage(image, 0, 0);
  }, close() {
    if (front !== board) front.remove(); if (wrapper?.parentNode && board.parentNode === wrapper) wrapper.replaceWith(board);
  }};
}

// Only the synchronous capture scope owns these overrides. A project can retain a
// method or install its own during a callback; leave its replacement in place.
function intercept(restore, target, key, wrap) {
  const own = Object.getOwnPropertyDescriptor(target, key), value = wrap(target[key]);
  Object.defineProperty(target, key, {configurable:true, writable:true, value});
  restore.push(() => {
    if (Object.getOwnPropertyDescriptor(target, key)?.value !== value) return;
    if (own) Object.defineProperty(target, key, own); else delete target[key];
  });
}
function restoreMethods(restore) { while (restore.length) restore.pop()(); }

// r180 creates and submits these encoders in backend methods. Limit the overrides
// to those methods so commands a scene records for later submission stay untouched.
function webGpuTimer(backend) {
  const {device} = backend;
  const maxPasses = 128, restore = [], resources = [], ownedEncoders = new WeakSet();
  let count = 0, valid = true, collecting = true, ms;
  function dispose() {
    collecting = valid = false;
    restoreMethods(restore);
    while (resources.length) resources.pop().destroy();
  }
  try {
    const querySet = device.createQuerySet({type:'timestamp', count:maxPasses * 2});
    resources.push(querySet);
    function markPass(scope, encoder) {
      intercept(scope, encoder, 'beginRenderPass', begin => function (descriptor) {
        if (collecting && (count === maxPasses || descriptor.timestampWrites)) valid = false;
        if (!collecting || !valid) return begin.call(this, descriptor);
        const start = 2 * count++;
        return begin.call(this, {...descriptor, timestampWrites:{querySet,
          beginningOfPassWriteIndex:start, endOfPassWriteIndex:start + 1}});
      });
    }
    for (const [method, labelFor] of [['beginRender', context => 'renderContext_' + context.id], ['clear', () => 'clear']]) {
      intercept(restore, backend, method, original => function (...args) {
        if (this !== backend || !collecting || !valid) return original.apply(this, args);
        const scope = [], label = labelFor(args[0]);
        try {
          intercept(scope, device, 'createCommandEncoder', create => function (descriptor) {
            const encoder = create.call(this, descriptor);
            if (this === device && descriptor?.label === label) {
              ownedEncoders.add(encoder);
              try { markPass(scope, encoder); } catch { valid = false; }
            }
            return encoder;
          });
        } catch { valid = false; }
        try { return original.apply(this, args); }
        finally { restoreMethods(scope); }
      });
    }
    // Array-camera passes and a pass reopened after a framebuffer copy reuse an
    // encoder from beginRender. Instrument that encoder only while Three uses it.
    for (const [method, contextIndex] of [['finishRender', 0], ['copyFramebufferToTexture', 1]]) {
      intercept(restore, backend, method, original => function (...args) {
        if (this !== backend || !collecting || !valid) return original.apply(this, args);
        const scope = [];
        try {
          const encoder = backend.get(args[contextIndex]).encoder;
          if (ownedEncoders.has(encoder)) markPass(scope, encoder);
        } catch { valid = false; }
        try { return original.apply(this, args); }
        finally { restoreMethods(scope); }
      });
    }
    return {dispose, read:() => valid ? ms : null, end() {
      collecting = false; restoreMethods(restore);
      if (!valid || !count) { valid = false; return; }
      const size = count * 16;
      const resolve = device.createBuffer({size, usage:GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC});
      resources.push(resolve);
      const result = device.createBuffer({size, usage:GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
      resources.push(result);
      const encoder = device.createCommandEncoder();
      encoder.resolveQuerySet(querySet, 0, count * 2, resolve, 0);
      encoder.copyBufferToBuffer(resolve, 0, result, 0, size);
      device.queue.submit([encoder.finish()]);
      result.mapAsync(GPUMapMode.READ).then(() => {
        if (!valid) return;
        const times = new BigUint64Array(result.getMappedRange());
        let ns = 0n;
        for (let i = 0; i < times.length; i += 2) {
          if (times[i] === 0n || times[i + 1] < times[i]) { valid = false; break; }
          ns += times[i + 1] - times[i];
        }
        result.unmap();
        ms = Number(ns) / 1e6;
      }).catch(() => { valid = false; });
    }};
  } catch { dispose(); return null; }
}

// GPU_DISJOINT_EXT is read-to-clear. Keep a generation for host samples and
// preserve any host-observed event until the scene reads it for itself.
function shareWebGlDisjoint(gl, parameter) {
  const restore = [];
  let generation = 0, unreadByScene = false, sharedGetParameter, readNative;
  const observe = value => { if (value === true) generation++; return value; };
  intercept(restore, gl, 'getParameter', original => {
    readNative = () => original.call(gl, parameter);
    return sharedGetParameter = function (p) {
      const value = original.apply(this, arguments);
      if (this !== gl || p !== parameter || typeof value !== 'boolean') return value;
      const disjoint = observe(value) || unreadByScene;
      unreadByScene = false;
      return disjoint;
    };
  });
  return {checkpoint() {
    // If the scene replaces the shared getter, do not consume a flag we cannot relay.
    if (gl.getParameter !== sharedGetParameter || gl.isContextLost()) return null;
    const value = observe(readNative());
    if (value === true) unreadByScene = true;
    return typeof value === 'boolean' ? generation : null;
  }, dispose:() => restoreMethods(restore)};
}

// Use native timestamp markers if available. With elapsed-only devices the target
// is private to the panel for exactly one native GPU call, never across scene callbacks.
function webGlTimer(gl, ext, timestamps, multiDraw, disjoint) {
  const generation = disjoint.checkpoint();
  if (generation === null) return null;
  const restore = [], queries = [], elapsed = ext.TIME_ELAPSED_EXT;
  let valid = true, collecting = true;
  function end() { collecting = false; restoreMethods(restore); }
  function dispose() { end(); for (const query of queries.splice(0)) gl.deleteQuery(query); }
  function wrap(original) {
    return function(...args) {
      if (!collecting || !valid) return original.apply(this,args);
      // A cached beginQuery function can bypass a JS wrapper. Ask the context itself.
      if (queries.length >= (timestamps ? 1024 : 512) || (!timestamps && gl.getQuery(elapsed,gl.CURRENT_QUERY))) {
        valid = false;
        return original.apply(this,args);
      }
      let first, last;
      try {
        first = gl.createQuery(); if (!first) throw Error(); queries.push(first);
        if (timestamps) {
          last = gl.createQuery(); if (!last) throw Error(); queries.push(last);
          ext.queryCounterEXT(first,ext.TIMESTAMP_EXT);
        } else gl.beginQuery(elapsed,first);
      } catch { valid = false; return original.apply(this,args); }
      try { return original.apply(this,args); }
      finally {
        try {
          if (timestamps) ext.queryCounterEXT(last,ext.TIMESTAMP_EXT);
          else if (gl.getQuery(elapsed,gl.CURRENT_QUERY) === first) gl.endQuery(elapsed);
          else valid = false;
        } catch { valid = false; }
      }
    };
  }
  try {
    for (const key of ['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced','drawRangeElements',
      'clear','clearBufferfv','clearBufferiv','clearBufferuiv','clearBufferfi','blitFramebuffer','generateMipmap']) intercept(restore,gl,key,wrap);
    if (multiDraw) for (const key of ['multiDrawArraysWEBGL','multiDrawElementsWEBGL','multiDrawArraysInstancedWEBGL','multiDrawElementsInstancedWEBGL']) {
      if (typeof multiDraw[key] === 'function') intercept(restore,multiDraw,key,wrap);
    }
    return {end, dispose, read() {
      if (!valid || gl.isContextLost() || !queries.length) return null;
      let ns = 0;
      for (let i = 0; i < queries.length; i++) {
        if (!gl.getQueryParameter(queries[i],gl.QUERY_RESULT_AVAILABLE)) return undefined;
        const value = gl.getQueryParameter(queries[i],gl.QUERY_RESULT);
        if (!Number.isFinite(value) || value < 0) return null;
        ns += timestamps && i % 2 === 0 ? -value : value;
      }
      return ns >= 0 && disjoint.checkpoint() === generation ? ns / 1e6 : null;
    }};
  } catch { dispose(); return null; }
}
function timerSource(renderer) {
  try {
    const device = renderer.backend.device;
    if (device) return device.features.has('timestamp-query') ? () => webGpuTimer(renderer.backend) : null;
    const gl = renderer.getContext(), ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    if (!ext) return null;
    const timestamps = typeof ext.queryCounterEXT === 'function' && gl.getQuery(ext.TIMESTAMP_EXT,ext.QUERY_COUNTER_BITS_EXT) > 0;
    if (!timestamps && !(gl.getQuery(ext.TIME_ELAPSED_EXT,ext.QUERY_COUNTER_BITS_EXT) > 0)) return null;
    const multiDraw = gl.getExtension('WEBGL_multi_draw');
    const disjoint = shareWebGlDisjoint(gl, ext.GPU_DISJOINT_EXT);
    return Object.assign(() => webGlTimer(gl,ext,timestamps,multiDraw,disjoint), {dispose:disjoint.dispose});
  } catch { return null; }
}
// Capture an entire synchronous stage, including all offscreen renders inside update().
// A separately drawn overlay contributes a second timer only on frames that redraw it.
function captureGpu(frame, gpu, run) {
  if (!frame || frame.invalid) return run();
  let query;
  try { if (!gpu.renderer.backend.trackTimestamp) query = gpu.startTimer?.(); } catch { /* unsupported */ }
  if (!query) { frame.invalid = true; return run(); }
  frame.queries.push(query);
  try { return run(); }
  finally { try { query.end(); } catch { frame.invalid = true; } }
}
function createGpuTiming(gpu) {
  const windowMs = 500;
  let pending, due = 0, latestLiveFrame = 0, samples = [], unavailable = false;
  function discard(frame) {
    if (!frame || pending !== frame) return;
    pending = undefined;
    for (const query of frame.queries) cleanup(() => query.dispose?.());
  }
  function reset() { discard(pending); samples = []; due = 0; unavailable = false; }
  function poll(now) {
    const frame = pending;
    if (!frame?.presented || now < frame.nextPoll) return;
    frame.nextPoll = now + 32;
    let values;
    if (!frame.invalid) try {
      values = frame.queries.map(query => query.read());
    } catch { /* unavailable */ }
    if (values?.length && !values.includes(null)) {
      if (values.includes(undefined) && now - frame.at <= windowMs) return;
      if (values.every(v => Number.isFinite(v) && v >= 0)) {
        samples = samples.filter(s => latestLiveFrame - s.at <= windowMs);
        samples.push({at:frame.at, ms:values.reduce((sum, v) => sum + v, 0)}); unavailable = false; discard(frame); return;
      }
    }
    // A missed query does not invalidate earlier successful measurements.
    unavailable = true; discard(frame);
  }
  return {reset, discard, begin() {
    const now = performance.now(); poll(now);
    if (!gpu.startTimer || pending || now < due) return;
    due = now + 125;
    return pending = {at:now, nextPoll:now, queries:[]};
  }, present(frame, live) {
    if (live) latestLiveFrame = performance.now();
    if (frame) { frame.presented = true; frame.at = latestLiveFrame; }
  }, snapshot() {
    poll(performance.now()); samples = samples.filter(s => latestLiveFrame - s.at <= windowMs);
    const supported = gpu.startTimer && !gpu.isDeviceLost();
    if (supported && samples.length) return {gpuMs:samples.reduce((sum, s) => sum + s.ms, 0) / samples.length, gpuStatus:'ready'};
    return {gpuMs:null, gpuStatus:supported && !unavailable ? 'pending' : 'unavailable'};
  }};
}

// Whole-scene geometry, including hidden objects, materials and batch instances.
function sceneInventory(...scenes) {
  let instances = 0, triangles = 0;
  for (const scene of scenes) scene?.traverse(object => {
    if (!object.isMesh) return;
    if (object.isBatchedMesh) {
      // r180 has no public iterator over live IDs. Deletion leaves holes, and
      // the last multi-draw list omits culled/hidden slots. These are the same
      // live slots and geometry ranges that BatchedMesh.onBeforeRender reads.
      for (const slot of object._instanceInfo) {
        if (!slot.active) continue;
        instances++;
        triangles += Math.floor(object._geometryInfo[slot.geometryIndex].count / 3);
      }
      return;
    }
    const {geometry, material} = object;
    // Both host backends use r180 RenderObject.getDrawParameters. The geometry
    // overrides Mesh.count. Its default Infinity declares no finite draw count.
    const requested = geometry?.isInstancedBufferGeometry ? geometry.instanceCount : object.count ?? 1;
    const count = Number.isFinite(requested) ? Math.max(0, Math.floor(requested)) : 0;
    instances += count;
    if (count && geometry) triangles += count * meshRangeTriangles(geometry, material);
  });
  return {instances, triangles};
}

function meshRangeTriangles(geometry, material) {
  const {start, count} = geometry.drawRange;
  const first = Math.max(0, start);
  const end = Math.min(start + count, geometry.index?.count ?? geometry.attributes.position?.count ?? Infinity);
  if (!Array.isArray(material)) return completeTriangles(end - first);
  let triangles = 0;
  for (const group of geometry.groups) {
    if (!material[group.materialIndex]) continue;
    triangles += completeTriangles(Math.min(end, group.start + group.count) - Math.max(first, group.start));
  }
  return triangles;
}

function completeTriangles(elements) {
  return Number.isFinite(elements) ? Math.max(0, Math.floor(elements / 3)) : 0;
}


let trackAssetMaterials;
async function loadAssets(offer, scope) {
  if (!offer.assets) return id => {
    const missing = alias => { throw Error(`资源使用者 ${id} 未绑定别名 ${alias}`); };
    return Object.freeze({model:missing, image:missing, texture:missing, bindTexture:missing});
  };
  const library = await import('/browser-assets.mjs');
  trackAssetMaterials = library.trackAssetMaterials;
  scope.signal.throwIfAborted();
  return library.prepareAssets(offer.assets, scope);
}

let nextContext = 0;
async function prepare(board, dimension, offer, scope, allocate, requiredBackend, previous, sharedGPU, mark) {
  const {signal,resources} = scope;
  mark?.('release');
  const hash = version(offer), module = await import(`/render/${hash}.mjs`);
  const manifest = offer.parts;
  if (module.renderParts && !manifest && !module.createRenderRoot) throw Error('渲染服务未提供部件清单');
  const createScene = manifest ? module.createRenderRoot ?? module.createScene : module.createScene;
  signal.throwIfAborted(); if (typeof createScene !== 'function') throw Error('浏览器画法缺少 createScene');
  // Load and decode outside the gameplay hold. The mounted root and parts take their own leases.
  const assetStage = owner();
  resources.defer(() => assetStage.controller.abort());
  let bindAssets = await loadAssets(offer, assetStage);
  signal.throwIfAborted();
  const gpu = sharedGPU?.retain() ?? await allocate(signal,requiredBackend);
  resources.defer(gpu.dispose); // late GPU init after cancellation is also disposed
  const {renderer,backend} = gpu;
  const image = newCanvas(board), snapshot = image.getContext('2d', {alpha:false});
  if (!snapshot) throw Error('无法分配私有画面缓冲');
  resources.defer(() => { image.width = image.height = 1; });
  const surface = Object.freeze({width:board.width,height:board.height,dimension,backend,protocol:1,contextId:gpu.contextId});
  let instance, parts, createParts;
  await gpu.probe(async () => {
    mark?.('scene.update');
    instance = await createScene(Object.freeze({THREE,renderer,surface,resources,signal,assets:bindAssets?.('$root',resources)}));
    if (typeof instance?.dispose === 'function') resources.defer(() => instance.dispose());
    if (manifest) {
      const {createPartScene} = await import('/render-parts.mjs');
      createParts = (history, markParts) => {
        signal.throwIfAborted();
        markParts?.('scene.update');
        parts = createPartScene({THREE,surface,root:instance,owner,manifest,factories:module.renderParts,previous:history,assetBindings:offer.assets,bindAssets});
        resources.defer(parts.close);
        assetStage.controller.abort(); bindAssets = undefined;
      };
      // A paired projection captures running history only after resource preparation and hold.
      if (typeof previous !== 'function') createParts(previous,mark);
    } else { assetStage.controller.abort(); bindAssets = undefined; }
  });
  signal.throwIfAborted();
  if (!instance?.scene?.isScene || !instance.camera?.isCamera || typeof instance.update !== 'function' ||
      (instance.dispose !== undefined && typeof instance.dispose !== 'function')) throw Error('createScene 必须提供 scene、camera 和同步 update(frame)');
  const timing = createGpuTiming(gpu);
  resources.defer(timing.reset);
  let staged = false, firstFrame = true, stagedSample, stagedLive = false;
  function abort() {
    timing.discard(stagedSample);
    stagedSample = undefined;
    staged = false;
  }
  function stage(frame, validateSubmission = false, live = false, measure = run => run(), mark) {
    mark?.('draw.submit',frame);
    abort(); gpu.check();
    if (createParts && !parts) {
      mark?.('scene.update',frame);
      createParts(previous(),mark);
      previous = undefined;
    }
    stagedLive = live;
    stagedSample = live ? timing.begin() : undefined;
    try {
      captureGpu(stagedSample,gpu,() => {
        measure(() => {
          mark?.('scene.update',frame);
          const sample = structuredClone(frame);
          const result = instance.update(sample);
          if (result?.then) { Promise.resolve(result).catch(()=>{}); throw Error('画法 update(frame) 不得异步'); }
          parts?.update(sample, validateSubmission);
        }, 'update');
        drawScene(validateSubmission,mark);
      });
    } catch (err) { abort(); throw err; }
  }
  function draw(validateSubmission, mark) {
    mark?.('draw.submit');
    abort(); stagedLive = false;
    drawScene(validateSubmission,mark);
  }
  function drawScene(validateSubmission,mark) {
    mark?.('draw.submit');
    if (firstFrame || validateSubmission) trackAssetMaterials?.(instance.scene);
    gpu.check(); renderer.setRenderTarget(null);
    renderer.render(instance.scene, instance.camera); gpu.check();
    if (firstFrame || validateSubmission) gpu.checkSubmission();
    mark?.('draw.copy');
    if (snapshot.isContextLost?.()) throw Error('私有画面缓冲已丢失');
    snapshot.drawImage(renderer.domElement, 0, 0); staged = true; firstFrame = false;
  }
  function performanceSnapshot() {
    return {...timing.snapshot(), ...sceneInventory(instance.scene)};
  }
  return {hash,offer,surface,gpu,get parts(){return parts;},stage,draw,performanceSnapshot,isDeviceLost:gpu.isDeviceLost,probe:gpu.probe,abort,present(front) {
    try {
      gpu.check(); if (!staged) throw Error('没有通过预检的 Three 绘制帧');
      if (snapshot.isContextLost?.()) throw Error('私有画面缓冲已丢失');
      front.paint(image); // never rerun user code to present a validated frame
      timing.present(stagedSample, stagedLive);
      stagedSample = undefined; staged = false;
    } catch (err) { abort(); throw err; }
  },close(){scope.controller.abort();}};
}

export async function createBrowserRenderHost(board, {dimension,offer}) {
  if (dimension !== '2d' && dimension !== '3d') throw Error('Three 维度必须为 2d 或 3d');
  if (![board.width,board.height].every(n => Number.isInteger(n) && n > 0 && n <= 8192) || board.width*board.height > 16777216)
    throw Error('绘制面尺寸超出上限');
  const pending = new Set();
  let active, front, closed = false, allocating = Promise.resolve();
  // init() cannot be interrupted. Do not briefly exhaust the browser's device/context quota
  // during a burst of saves. Only GPU allocation is sequenced, never gameplay or scene factories.
  function allocate(signal,requiredBackend) {
    const result = allocating.then(() => openGPU(board,signal,requiredBackend)); allocating = result.then(()=>{},()=>{}); return result;
  }
  function deadline(scope) { return setTimeout(() => scope.controller.abort(Error('浏览器画法准备超时')), PREPARE_MS); }
  const boot = owner(), timer = deadline(boot);
  try {
    active = await cancellable(prepare(board,dimension,offer,boot,allocate), boot.signal);
    front = frontBuffer(board);
  } catch (e) { boot.controller.abort(); throw e; } finally { clearTimeout(timer); }

  // The player serializes publications and holds the final gameplay frame during validation.
  // Editor previews and paired synthetic frames always run in a private scene.
  async function candidate(offer, signal, requiredBackend, mode = 'render', mark) {
    mark?.('release');
    current(); signal?.throwIfAborted();
    const hash = version(offer);
    if(requiredBackend!==undefined&&!['webgpu','webgl2'].includes(requiredBackend))throw Error('编辑预检后端无效');
    const scope = owner(), timer = deadline(scope);
    const cancel = () => scope.controller.abort(signal.reason);
    function unlink() {
      clearTimeout(timer); pending.delete(scope);
      signal?.removeEventListener('abort', cancel); scope.signal.removeEventListener('abort', unlink);
    }
    pending.add(scope); scope.signal.addEventListener('abort', unlink, {once:true});
    signal?.addEventListener('abort', cancel, {once:true});
    try {
      const live = current();
      // The editor requests its current hash and backend only; its probe always stays private.
      const manifest = offer.parts ?? (hash === live.hash ? live.parts?.manifest : undefined);
      const nextOffer = hash === live.hash ? {...live.offer,...offer,parts:manifest} : {...offer,parts:manifest};
      const history = live.parts?.history();
      const replaceLostDevice = live.isDeviceLost();
      // Editor previews stay independent. For a live parts scene, decide whether the
      // new code can edit the mounted root or needs an isolated replacement scene.
      const partsRelease = !requiredBackend && !!(live.parts || manifest);
      const sameRoot = partsRelease && !!live.parts && manifest?.root === live.parts.manifest.root;
      let trial, samples, sampleScope;
      if (sameRoot && mode === 'render' && !replaceLostDevice) {
        const module = await cancellable(import(`/render/${hash}.mjs`), scope.signal);
        const {partTrial} = await cancellable(import('/render-parts.mjs'), scope.signal);
        const bindAssets = await cancellable(loadAssets(nextOffer,scope),scope.signal);
        trial = partTrial(live,nextOffer,manifest,module.renderParts,scope.signal,bindAssets);
        scope.resources.defer(trial.close);
      } else {
        // An updated gameplay projection can change every object's output. Stage an isolated
        // graph, then install that same graph and its validated pixels, with no second update.
        if (mode === 'paired' && partsRelease) {
          const fresh = owner();
          sampleScope = fresh;
          scope.resources.defer(() => fresh.controller.abort());
          samples = await cancellable(prepare(board,dimension,nextOffer,sampleScope,allocate,live.surface.backend,undefined,undefined,mark),scope.signal);
        }
        // An edited root can change renderer settings, so give it a private GPU.
        const historyAtCapture = partsRelease && live.parts && manifest ? () => live.parts.history() : history;
        trial = await cancellable(prepare(board,dimension,nextOffer,scope,allocate,requiredBackend,historyAtCapture,
          sameRoot && !replaceLostDevice ? live.gpu : undefined,mark),scope.signal);
      }
      scope.signal.throwIfAborted();
      let committed = false, validating = false, validated = false;
      function checkPending() {
        scope.signal.throwIfAborted(); if (committed) throw Error('浏览器画法候选已提交');
      }
      return Object.freeze({hash, surface:trial.surface, local:!!trial.local, finalOnly:partsRelease, get installed() { return committed || !!trial.installed; },
        async validate(frame, final = true) {
          checkPending(); if (validating) throw Error('浏览器画法候选正在预检');
          validated = false; validating = true;
          try {
            // stage() snapshots the actual draw *before* yielding. Only that private image
            // becomes presentable, and only once asynchronous GPU checks have succeeded.
            const target = !final && samples ? samples : trial;
            if (final && sampleScope) { sampleScope.controller.abort(); samples = sampleScope = null; }
            await cancellable(target.local ? target.validate(frame,mark) : target.probe(() => target.stage(frame,true,false,undefined,mark)), scope.signal);
            scope.signal.throwIfAborted(); validated = final;
          } catch (e) { trial.abort(); throw e; } finally { validating = false; }
        },
        commit() {
          checkPending(); if (!validated) throw Error('浏览器画法候选没有通过预检的帧');
          trial.present(front);
          committed = true; unlink();
          if (trial.local) scope.controller.abort();
          else { const old = active; active = trial; old.close(); }
        },
        close() { if (!committed) scope.controller.abort(); }
      });
    } catch (e) { scope.controller.abort(); throw e; }
  }
  function current() { if (closed) throw Error('浏览器画法宿主已关闭'); return active; }
  return {board,get surface(){return current().surface;},stage(frame,measure,mark){current().stage(frame,false,frame.phase === 'playing',measure,mark);},present(){current().present(front);},
    performanceSnapshot:() => current().performanceSnapshot(),
    abort(){active?.abort();},candidate,inspect(){return {hash:active?.hash??null,contextId:active?.surface.contextId??null,backend:active?.surface.backend??null,...(active?.parts?{parts:Object.keys(active.parts.manifest.entries)}:{})};},
    close(){if (closed) return; closed = true; for (const scope of pending) scope.controller.abort(); active.close(); active = null; front.close();}};
}
