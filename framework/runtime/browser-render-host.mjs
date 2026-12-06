// Browser render modules are trusted, same-origin ESM (not a sandbox). Each factory gets a
// fresh renderer, GPU context, ownership scope and detached drawing surface. No VM is exposed.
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
      const check = () => {
        signal.throwIfAborted(); if (lost || gl?.isContextLost()) throw Error('Three 图形设备已丢失');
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
      check(); return {renderer, backend, check, checkSubmission, probe, dispose};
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

let nextContext = 0;
async function prepare(board, dimension, hash, scope, allocate, requiredBackend) {
  const {signal,resources} = scope;
  const {createScene} = await import(`/render/${hash}.mjs`);
  signal.throwIfAborted(); if (typeof createScene !== 'function') throw Error('浏览器画法缺少 createScene');
  const gpu = await allocate(signal,requiredBackend);
  resources.defer(gpu.dispose); // late GPU init after cancellation is also disposed
  const {renderer,backend} = gpu;
  const image = newCanvas(board), snapshot = image.getContext('2d', {alpha:false});
  if (!snapshot) throw Error('无法分配私有画面缓冲');
  resources.defer(() => { image.width = image.height = 1; });
  const surface = Object.freeze({width:board.width,height:board.height,dimension,backend,protocol:1,contextId:++nextContext});
  let instance;
  await gpu.probe(async () => {
    instance = await createScene(Object.freeze({THREE,renderer,surface,resources,signal}));
    if (typeof instance?.dispose === 'function') resources.defer(() => instance.dispose());
  });
  signal.throwIfAborted();
  if (!instance?.scene?.isScene || !instance.camera?.isCamera || typeof instance.update !== 'function' ||
      (instance.dispose !== undefined && typeof instance.dispose !== 'function')) throw Error('createScene 必须提供 scene、camera 和同步 update(frame)');
  let staged = false, firstFrame = true;
  function stage(frame, validateSubmission = false) {
    staged = false; gpu.check();
    const result = instance.update(structuredClone(frame)); // never expose a mutable live player frame
    if (result?.then) { Promise.resolve(result).catch(()=>{}); throw Error('画法 update(frame) 不得异步'); }
    gpu.check(); renderer.setRenderTarget(null); renderer.render(instance.scene, instance.camera); gpu.check();
    if (firstFrame || validateSubmission) gpu.checkSubmission();
    if (snapshot.isContextLost?.()) throw Error('私有画面缓冲已丢失');
    snapshot.drawImage(renderer.domElement, 0, 0); staged = true; firstFrame = false;
  }
  return {hash,surface,stage,probe:gpu.probe,abort(){staged = false;},present(front) {
    gpu.check(); if (!staged) throw Error('没有通过预检的 Three 绘制帧');
    if (snapshot.isContextLost?.()) throw Error('私有画面缓冲已丢失');
    front.paint(image); staged = false; // never rerun user code to present a validated frame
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
    active = await cancellable(prepare(board,dimension,version(offer),boot,allocate), boot.signal);
    front = frontBuffer(board);
  } catch (e) { boot.controller.abort(); throw e; } finally { clearTimeout(timer); }

  // Publication ordering belongs to the player. Even a same-hash candidate must run the
  // factory anew: validation can mutate arbitrary scene-local state in update() or render().
  async function candidate(offer, signal, requiredBackend) {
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
      const trial = await cancellable(prepare(board,dimension,hash,scope,allocate,requiredBackend), scope.signal);
      scope.signal.throwIfAborted();
      let committed = false, validating = false, validated = false;
      function checkPending() {
        scope.signal.throwIfAborted(); if (committed) throw Error('浏览器画法候选已提交');
      }
      return Object.freeze({hash, surface:trial.surface,
        async validate(frame) {
          checkPending(); if (validating) throw Error('浏览器画法候选正在预检');
          validated = false; validating = true;
          try {
            // stage() snapshots the actual draw *before* yielding. Only that private image
            // becomes presentable, and only once asynchronous GPU checks have succeeded.
            await cancellable(trial.probe(() => trial.stage(frame,true)), scope.signal);
            scope.signal.throwIfAborted(); validated = true;
          } catch (e) { trial.abort(); throw e; } finally { validating = false; }
        },
        commit() {
          checkPending(); if (!validated) throw Error('浏览器画法候选没有通过预检的帧');
          trial.present(front);
          const old = active; active = trial; committed = true; unlink(); old.close();
        },
        close() { if (!committed) scope.controller.abort(); }
      });
    } catch (e) { scope.controller.abort(); throw e; }
  }
  function current() { if (closed) throw Error('浏览器画法宿主已关闭'); return active; }
  return {board,get surface(){return current().surface;},stage(frame){current().stage(frame);},present(){current().present(front);},
    abort(){active?.abort();},candidate,inspect(){return {hash:active?.hash??null,contextId:active?.surface.contextId??null,backend:active?.surface.backend??null};},
    close(){if (closed) return; closed = true; for (const scope of pending) scope.controller.abort(); active.close(); active = null; front.close();}};
}
