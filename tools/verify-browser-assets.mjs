// node tools/verify-browser-assets.mjs <generated Three game's node_modules/three>
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const three = resolve(process.argv[2] ?? 'node_modules/three');
const files = new Map([['/browser-assets.mjs', fileURLToPath(new URL('../framework/runtime/browser-assets.mjs', import.meta.url))]]);
for (const file of ['three.webgpu.js','three.core.js']) files.set(`/three/${file}`, resolve(three, 'build', file));
for (const file of ['loaders/GLTFLoader.js','utils/BufferGeometryUtils.js','utils/SkeletonUtils.js'])
  files.set(`/three/addons/${file}`, resolve(three, 'examples/jsm', file));
const modules = new Map(await Promise.all(Array.from(files, async ([url, path]) => [url, await readFile(path)])));
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || chromium.executablePath()});
try {
  const page = await browser.newPage();
  await page.route('http://assets.test/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({contentType:'text/html', body:'<script type="importmap">{"imports":{"three":"/three/three.webgpu.js","three/addons/":"/three/addons/"}}</script>'});
    if (!modules.has(path)) throw Error(`Unexpected request: ${path}`);
    return route.fulfill({contentType:'text/javascript', body:modules.get(path)});
  });
  await page.goto('http://assets.test/');
  await page.evaluate(async () => {
    const {prepareAssets} = await import('/browser-assets.mjs');
    const {AnimationMixer, Object3D, SRGBColorSpace} = await import('three');
    const check = (condition, message) => { if (!condition) throw Error(message); };
    const rejected = async (fn, pattern) => {
      try { await fn(); } catch (error) { if (pattern.test(error.message)) return; throw error; }
      throw Error(`Expected rejection matching ${pattern}`);
    };
    function owner() {
      const controller = new AbortController(), stack = [];
      controller.signal.addEventListener('abort', () => { while (stack.length) stack.pop()(); });
      return {signal:controller.signal, close:() => controller.abort(), resources:{defer:fn => stack.push(fn)}};
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 2;
    const context = canvas.getContext('2d');
    context.fillStyle = '#00ff00'; context.fillRect(0, 0, 2, 2);
    const png = await new Promise(resolve => canvas.toBlob(resolve));
    const imageBytes = new Uint8Array(await png.arrayBuffer());
    function glb(change = () => {}) {
      const chunks = [], bufferViews = [], accessors = [];
      let size = 0;
      function add(view) {
        const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
        chunks.push(bytes);
        bufferViews.push({buffer:0, byteOffset:size, byteLength:bytes.length});
        size += (bytes.length + 3) & ~3;
        return bufferViews.length - 1;
      }
      function accessor(view, componentType, count, type, bounds) {
        accessors.push({bufferView:add(view), componentType, count, type, ...bounds}); return accessors.length - 1;
      }
      const attributes = {
        POSITION:accessor(new Float32Array([0,0,0,1,0,0,0,1,0]),5126,3,'VEC3',{min:[0,0,0],max:[1,1,0]}),
        TEXCOORD_0:accessor(new Float32Array([0,0,1,0,0,1]),5126,3,'VEC2'),
        JOINTS_0:accessor(new Uint8Array(12),5121,3,'VEC4'),
        WEIGHTS_0:accessor(new Float32Array([1,0,0,0,1,0,0,0,1,0,0,0]),5126,3,'VEC4'),
      };
      const input = accessor(new Float32Array([0,1]),5126,2,'SCALAR',{min:[0],max:[1]});
      const output = accessor(new Float32Array([0,0,0,1,0,0]),5126,2,'VEC3');
      const imageView = add(imageBytes);
      const json = {asset:{version:'2.0'}, buffers:[{byteLength:size}], bufferViews, accessors,
        images:[{bufferView:imageView,mimeType:'image/png'}], textures:[{source:0}],
        materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0}}}],
        meshes:[{primitives:[{attributes,material:0}]}], skins:[{joints:[1]}],
        nodes:[{mesh:0,skin:0,name:'body'},{}], scenes:[{nodes:[0,1]}], scene:0,
        animations:[{name:'motion',samplers:[{input,output}],channels:[{sampler:0,target:{node:1,path:'translation'}}]}]};
      change(json);
      const text = new TextEncoder().encode(JSON.stringify(json)), jsonSize = (text.length + 3) & ~3;
      const bytes = new Uint8Array(28 + jsonSize + size), header = new DataView(bytes.buffer);
      const word = (i, n) => header.setUint32(i, n, true);
      word(0,0x46546c67); word(4,2); word(8,bytes.length); word(12,jsonSize); word(16,0x4e4f534a);
      bytes.fill(32,20,20 + jsonSize); bytes.set(text,20);
      word(20 + jsonSize,size); word(24 + jsonSize,0x004e4942);
      chunks.forEach((chunk, i) => bytes.set(chunk, 28 + jsonSize + bufferViews[i].byteOffset));
      return bytes;
    }
    const sources = new Map(), counts = new Map();
    const descriptor = (name, content) => {
      const binding = {path:name, hash:name, url:`/immutable/${name}`};
      sources.set(binding.url, content); return binding;
    };
    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (/^(blob:|data:)/.test(url)) return nativeFetch(url, init);
      counts.set(url, (counts.get(url) ?? 0) + 1);
      if (!sources.has(url)) throw Error(`Unexpected external request ${url}`);
      const source = sources.get(url);
      return new Response(typeof source === 'function' ? await source(init.signal) : source);
    };
    const body = descriptor('skin.glb', glb()), paint = descriptor('paint.png', png);
    const bindings = {player:{body,paint}, shadow:{body:{...body,path:'renamed.glb',url:'/unrequested'}}};
    const trial = owner(), other = owner(), player = owner(), shadow = owner(), slot = owner();
    const [bind, otherBind] = await Promise.all([prepareAssets(bindings, trial), prepareAssets(bindings, other)]);
    check(counts.get(body.url) === 1 && counts.get(paint.url) === 1, 'deduplicate simultaneous scopes and aliases');
    const api = bind('player', player.resources), shadowApi = otherBind('shadow', shadow.resources);
    const slotApi = bind('player', slot.resources, 'paint');
    trial.close(); other.close();
    const a = api.model('body'), b = shadowApi.model('body'), c = api.model('body');
    const mesh = a.getObjectByName('body'), sibling = b.getObjectByName('body');
    check(a instanceof Object3D && mesh.isSkinnedMesh && a !== c, 'independent model per call');
    check(mesh.skeleton !== sibling.skeleton && mesh.skeleton.bones[0] === a.children.find(node => node.isBone), 'bind cloned bones');
    mesh.skeleton.bones[0].position.y = 8; mesh.skeleton.boneInverses[0].elements[0] = 5;
    check(sibling.skeleton.bones[0].position.y === 0 && sibling.skeleton.boneInverses[0].elements[0] === 1, 'isolate bone transforms and bind matrices');
    check(a.animations.length === 1 && a.animations[0].tracks.length && a.animations[0] !== b.animations[0], 'expose animation clips');
    const mixer = new AnimationMixer(a);
    mixer.clipAction(a.animations[0]).play(); mixer.update(0.5);
    check(mesh.skeleton.bones[0].position.x === 0.5 && sibling.skeleton.bones[0].position.x === 0, 'retarget unnamed animated bone to clone');
    check(mesh.geometry === sibling.geometry && mesh.material !== sibling.material && mesh.material.map === sibling.material.map, 'share geometry/texture only');
    check(mesh.material.map.image.width === 2 && mesh.material.map.colorSpace === SRGBColorSpace, 'decode embedded PNG');
    const image = api.image('paint');
    context.clearRect(0,0,2,2); context.drawImage(image,0,0);
    check(context.getImageData(0,0,1,1).data[1] === 255, 'draw decoded standalone PNG');
    check(api.bindTexture('paint',mesh.material) === undefined, 'binding a material slot must not expose a raw texture');
    const tex = slotApi.texture('paint');
    check(mesh.material.map === tex && !tex.flipY && tex.colorSpace === SRGBColorSpace, 'bind color map with glTF UV orientation');
    await rejected(() => slotApi.model('body'), /未绑定/);
    await rejected(() => api.model('paint'), /类型/);
    let geometryDisposals = 0, materialDisposals = 0, textureDisposals = 0;
    mesh.geometry.addEventListener('dispose', () => geometryDisposals++);
    mesh.material.addEventListener('dispose', () => materialDisposals++);
    tex.addEventListener('dispose', () => textureDisposals++);
    player.close();
    check(materialDisposals === 1 && geometryDisposals === 0 && textureDisposals === 0, 'part owns material and leases shared pixels');
    shadow.close();
    check(geometryDisposals === 1 && textureDisposals === 0, 'onlyAlias holds just its selected resource');
    slot.close();
    check(textureDisposals === 1 && !image.hasAttribute('src'), 'release final image lease');
    await rejected(() => api.model('body'), /已释放/);
    const lights = descriptor('lights.glb', glb(json => {
      const extension = 'KHR_lights_punctual';
      const node = (name, light) => ({name, extensions:{[extension]:{light}}});
      json.extensionsUsed = json.extensionsRequired = [extension];
      json.extensions = {[extension]:{lights:[{type:'spot'}, {type:'directional'}]}};
      json.nodes.push(node('otherSun', 1), {...node('spot', 0), children:[5]}, node('sun', 1), {name:'marker'});
      json.scenes[0].nodes.push(2);
      json.scenes.push({nodes:[3,4]});
      json.scene = 1;
      delete json.animations;
    }));
    const lightScope = owner();
    const lightApi = (await prepareAssets({rig:{lights}}, lightScope))('rig', lightScope.resources);
    const rig = lightApi.model('lights'), otherRig = lightApi.model('lights');
    rig.position.x = 7; rig.updateMatrixWorld(true); otherRig.updateMatrixWorld(true);
    check(!rig.getObjectByName('otherSun'), 'instantiate the selected GLB scene');
    for (const name of ['spot','sun']) {
      const light = rig.getObjectByName(name), otherLight = otherRig.getObjectByName(name);
      check(light.target.parent === light && otherLight.target.parent === otherLight, `attach ${name} target to each cloned light`);
      check(light.target.matrixWorld.elements[12] === 7 && light.target.matrixWorld.elements[14] === -1, `transform ${name} target with its instance`);
      light.target.position.z = -3;
      check(otherLight.target.position.z === -1 && otherLight.target.matrixWorld.elements[12] === 0, `isolate ${name} targets`);
    }
    lightScope.close();
    for (const uri of ['/external','https://example.com/model.png','blob:http://assets.test/arbitrary']) {
      const asset = descriptor('bad.glb', glb(json => json.images.push({uri})));
      await rejected(() => prepareAssets({x:{asset}}, owner()), /外部 URL/);
      check(!counts.has(uri), 'reject even unused manifest URLs before fetch');
    }
    for (const extension of ['KHR_draco_mesh_compression','EXT_meshopt_compression','KHR_texture_basisu','UNKNOWN_required']) {
      const unsupported = descriptor('required.glb', glb(json => {
        json.extensionsUsed = [extension]; json.extensionsRequired = [extension];
      }));
      await rejected(() => prepareAssets({x:{unsupported}}, owner()), new RegExp(`不受支持的扩展：${extension}`));
    }
    const invalid = descriptor('bad.glb',glb(json => { json.images[0] = {uri:'data:image/png;base64,AA=='}; }));
    await rejected(() => prepareAssets({x:{invalid}}, owner()), /贴图解码失败/);
    const empty = owner();
    const emptyApi = (await prepareAssets(undefined, empty))('root', empty.resources);
    await rejected(() => emptyApi.texture('missing'), /root 未绑定别名 missing/); empty.close();

    let finish, sharedSignal;
    const delayed = descriptor('late.png', signal => { sharedSignal = signal; return new Promise(resolve => { finish = resolve; }); });
    const first = owner(), second = owner(), data = {x:{delayed}};
    const waiting = prepareAssets(data, first), survivor = prepareAssets(data, second);
    first.close(); await rejected(() => waiting, /abort/i);
    check(!sharedSignal.aborted, 'one cancellation keeps the shared fetch alive');
    finish(png); const again = await survivor;
    check(again('x', second.resources).image('delayed').width === 2, 'remaining waiter succeeds'); second.close();
    const last = owner(), cancelled = prepareAssets(data, last);
    last.close(); await rejected(() => cancelled, /abort/i);
    check(sharedSignal.aborted, 'last cancellation aborts underlying fetch');
    finish(png);
    const recovered = owner(); sources.set(delayed.url, png);
    const afterRetry = await prepareAssets(data, recovered);
    check(afterRetry('x', recovered.resources).image('delayed').width === 2 && counts.get(delayed.url) === 3, 'retry uses fresh entry');
    recovered.close();
  });
  console.log('浏览器资源加载器通过 GLB、图片、并发、独立实例、取消与租约验证');
} finally { await browser.close(); }
