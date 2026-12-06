// Three r180, served by the generated project. Only the frozen descriptor crosses into QuickJS.
import * as THREE from '/three/three.webgpu.js';

const MAX_MESHES = 1024;
const number = n => Number.isFinite(n) && Math.abs(n) <= 16384;
const vector = v => Array.isArray(v) && v.length === 3 && number(v[0]) && number(v[1]) && number(v[2]);
const color = s => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s);
const models = new Map([
  ['box', () => new THREE.BoxGeometry(1, 1, 1)],
  ['plane', () => new THREE.PlaneGeometry(1, 1)], // XY, normal +Z
  ['sphere', () => new THREE.SphereGeometry(0.5, 16, 12)],
]);

function validate(list, dimension) {
  if (!Array.isArray(list) || list.length < 2 || list.length > MAX_MESHES + 2)
    throw Error(`Three 绘制帧需要 fill、camera 和最多 ${MAX_MESHES} 个 mesh`);
  const [fill, camera] = list;
  if (!Array.isArray(fill) || fill.length !== 2 || fill[0] !== 'fill' || !color(fill[1]))
    throw Error('Three 绘制帧必须以 fill 与 #rrggbb 颜色开头');
  if (!Array.isArray(camera) || camera.length !== 4 || camera[0] !== 'camera' ||
      !vector(camera[1]) || !vector(camera[2]) || camera[1].every((v,i) => v === camera[2][i]) ||
      !number(camera[3]) || camera[3] < 0.001 || (dimension === '3d' && camera[3] >= 180))
    throw Error('无效的 Three camera：检查视点、注视点和视野');
  const ids = new Set();
  for (let i = 2; i < list.length; i++) {
    const cmd = list[i];
    if (!Array.isArray(cmd) || cmd.length !== 7 || cmd[0] !== 'mesh') throw Error('未知或参数错误的 Three mesh 指令');
    const [, id, model, tint, pos, rot, scale] = cmd;
    if (typeof id !== 'string' || !id.length || id.length > 128 || ids.has(id)) throw Error('mesh id 必须是唯一的 1–128 字符串');
    if (!models.has(model) || !color(tint) || !vector(pos) || !vector(rot) || !vector(scale)) throw Error('mesh 模型、颜色或变换不合法');
    ids.add(id);
  }
  return ids;
}

// r180's Renderer.dispose() re-enters async init on a failed init, and its WebGPU
// backend doesn't destroy the device. The devices here are exclusively ours.
function releaseGPU(backend) {
  if (backend?.isWebGPUBackend) {
    try { backend.context?.unconfigure(); } finally { backend.device?.destroy(); }
  }
}

function makeDisplay(renderer, dimension, backend, checkDevice) {
  const board = renderer.domElement;
  const {width, height} = board;
  const surface = Object.freeze({width, height, protocol: 1, backend, dimension});
  const aspect = width / height;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color();
  const camera = dimension === '3d' ? new THREE.PerspectiveCamera(45, aspect, 0.01, 65536)
    : new THREE.OrthographicCamera(-aspect, aspect, 1, -1, 0.01, 65536);
  const target = new THREE.RenderTarget(width, height, {colorSpace: THREE.SRGBColorSpace});
  const blit = new THREE.QuadMesh(new THREE.MeshBasicMaterial({map: target.texture, depthTest: false, depthWrite: false}));
  const meshes = new Map(), geometry = new Map();
  let staged = false, closed = false;

  function remove(id, mesh) {
    scene.remove(mesh);
    mesh.material.dispose();
    meshes.delete(id);
  }
  function abort() {
    staged = false;
    // The visible frame is already composed; this scene is only a staging cache.
    for (const [id, mesh] of meshes) remove(id, mesh);
  }
  function check() {
    if (closed) throw Error('Three 绘制宿主已关闭');
    checkDevice();
  }
  function stage(list) {
    staged = false;
    check();
    const ids = validate(list, dimension); // Validate the entire JSON tree before changing any Three object.
    const [, eye, look, view] = list[1];
    scene.background.set(list[0][1]);
    camera.position.fromArray(eye);
    camera.lookAt(...look);
    if (dimension === '3d') camera.fov = view;
    else {
      camera.top = view / 2; camera.bottom = -camera.top;
      camera.right = camera.top * aspect; camera.left = -camera.right;
    }
    camera.updateProjectionMatrix();
    for (const [id, mesh] of meshes) if (!ids.has(id)) remove(id, mesh);
    for (let i = 2; i < list.length; i++) {
      const [, id, model, tint, pos, rot, scale] = list[i];
      if (!geometry.has(model)) geometry.set(model, models.get(model)());
      let mesh = meshes.get(id);
      if (!mesh) {
        mesh = new THREE.Mesh(geometry.get(model), new THREE.MeshBasicMaterial({side: THREE.DoubleSide}));
        scene.add(mesh);
        meshes.set(id, mesh);
      } else mesh.geometry = geometry.get(model);
      mesh.material.color.set(tint);
      mesh.position.fromArray(pos); mesh.rotation.set(...rot); mesh.scale.fromArray(scale);
      mesh.renderOrder = i; // deterministic ordering for coplanar 2D sprites; depth still applies
    }
    renderer.setRenderTarget(target);
    try { renderer.render(scene, camera); } finally { renderer.setRenderTarget(null); }
    check();
    staged = true;
  }
  function present() {
    check();
    if (!staged) throw Error('没有通过预检的 Three 绘制帧');
    staged = false;
    blit.render(renderer);
    check();
  }
  function close() {
    if (closed) return;
    closed = true;
    try {
      abort();
      for (const g of geometry.values()) g.dispose();
      geometry.clear();
      blit.material.dispose(); // QuadMesh geometry is a Three module singleton.
      target.dispose();
    } finally {
      try { renderer.dispose(); } finally { releaseGPU(renderer.backend); }
    }
  }
  return {board, surface, stage, present, abort, close};
}

export async function createThreeSurface(board, {dimension}) {
  if (dimension !== '2d' && dimension !== '3d') throw Error('Three 维度必须为 2d 或 3d');
  let lastError;
  // r180 itself can fall back during init(). Once getContext succeeded, however,
  // that canvas is locked to its API even if configure/render then throws.
  for (const forceWebGL of navigator.gpu ? [false, true] : [true]) {
    let renderer, initial, display, initialized = false, lost = false;
    try {
      const canvas = board.cloneNode(true);
      // WebGL 2 doesn't require floating-point color attachments. Use the LDR
      // output pass on devices without either float framebuffer extension.
      const glContext = forceWebGL ? canvas.getContext('webgl2', {antialias: false}) : undefined;
      if (forceWebGL && !glContext) throw Error('缺少 WebGL 2 上下文');
      const floatColor = gl => gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
      const colorBufferType = glContext && !floatColor(glContext) ? THREE.UnsignedByteType : THREE.HalfFloatType;
      renderer = new THREE.WebGPURenderer({canvas, forceWebGL, context: glContext, colorBufferType, alpha: false});
      initial = renderer.backend;
      renderer.onDeviceLost = info => {
        if ((info.api === 'WebGPU') === !!renderer.backend.isWebGPUBackend) lost = true;
      };
      await renderer.init(); // r180's async init, not the legacy renderAsync entrypoint
      initialized = true;
      if (renderer.backend !== initial) { releaseGPU(initial); initial = renderer.backend; }
      const backend = renderer.backend.isWebGPUBackend ? 'webgpu' : renderer.backend.isWebGLBackend ? 'webgl2' : null;
      if (!backend) throw Error('未知的 Three 后端');
      renderer.setSize(board.width, board.height, false);
      const gl = backend === 'webgl2' ? renderer.getContext() : null;
      if (gl && !forceWebGL && !floatColor(gl)) throw Error('改用 WebGL 2 的 LDR 输出');
      const checkDevice = () => { if (lost || gl?.isContextLost()) throw Error('Three 图形设备已丢失'); };
      display = makeDisplay(renderer, dimension, backend, checkDevice);
      // Exercise both private and screen targets before replacing an event target
      // or allowing the player to create a VM. No candidate scene touches the DOM.
      display.stage([['fill','#000000'], ['camera',[0,0,4],[0,0,0],45],
        ['mesh','probe','box','#000000',[0,0,0],[0,0,0],[1,1,1]]]);
      display.present(); display.abort();
      board.replaceWith(canvas);
      return display;
    } catch (e) {
      lastError = e;
      try {
        if (display) display.close();
        else if (renderer) {
          try {
            if (initialized) renderer.dispose();
            else renderer.backend.gl?.getExtension('WEBGL_lose_context')?.loseContext();
          } finally {
            releaseGPU(renderer.backend);
            if (initial !== renderer.backend) releaseGPU(initial);
          }
        }
      } catch (cleanupError) { lastError = new AggregateError([e, cleanupError], 'Three 后端初始化/清理失败'); }
    }
  }
  throw Error('此游戏需要 WebGPU 或 WebGL 2', {cause: lastError});
}
