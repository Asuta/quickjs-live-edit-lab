import {LoadingManager, SRGBColorSpace, Texture} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {clone as cloneSkeleton} from 'three/addons/utils/SkeletonUtils.js';

// Entries exist only while a prepare scope or a consumer holds their immutable content.
const cache = new Map();
// Native extensions of the pinned r180 loader that need no external decoder.
// GLTFLoader otherwise only warns about unknown required extensions.
const supportedExtensions = new Set([
  'KHR_lights_punctual', 'KHR_mesh_quantization', 'KHR_texture_transform', 'EXT_texture_webp',
  'EXT_mesh_gpu_instancing', 'EXT_materials_bump', 'KHR_materials_unlit', 'KHR_materials_clearcoat',
  'KHR_materials_dispersion', 'KHR_materials_ior', 'KHR_materials_sheen', 'KHR_materials_specular',
  'KHR_materials_transmission', 'KHR_materials_iridescence', 'KHR_materials_anisotropy',
  'KHR_materials_volume', 'KHR_materials_emissive_strength',
]);

function assetKind(path) {
  if (/\.glb$/i.test(path)) return 'model';
  if (/\.(png|jpe?g|webp)$/i.test(path)) return 'image';
  throw Error(`不支持的浏览器资源格式：${path}`);
}

async function loadImage(blob, signal) {
  const image = new Image(), url = URL.createObjectURL(blob);
  const clear = () => image.removeAttribute('src');
  signal.addEventListener('abort', clear, {once:true});
  try {
    signal.throwIfAborted();
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    // Color textures follow glTF UVs: (0,0) is the top left of the image.
    const texture = new Texture(image);
    managedTextures.add(texture);
    texture.flipY = false;
    texture.colorSpace = SRGBColorSpace;
    texture.needsUpdate = true;
    return {image, texture, dispose() { texture.dispose(); clear(); }};
  } catch (error) {
    clear(); throw error;
  } finally {
    signal.removeEventListener('abort', clear);
    URL.revokeObjectURL(url);
  }
}

function disposeScenes(scenes) {
  const objects = new Set(), images = new Set();
  for (const scene of scenes) scene.traverse(node => {
    if (node.isInstancedMesh) objects.add(node);
    if (node.geometry) objects.add(node.geometry);
    if (node.skeleton) objects.add(node.skeleton);
    for (const material of [].concat(node.material ?? [])) {
      objects.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) {
        objects.add(value);
        if (value.image?.close) images.add(value.image);
      }
    }
  });
  for (const obj of objects) obj.dispose();
  for (const image of images) image.close();
}

async function loadModel(bytes, signal) {
  const header = new DataView(bytes);
  if (bytes.byteLength < 20 || header.getUint32(0, true) !== 0x46546c67 ||
      header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== bytes.byteLength)
    throw Error('需要有效的 GLB 2.0 文件');
  const manager = new LoadingManager(), loader = new GLTFLoader(manager);
  let failed = false, parser, result;
  manager.setURLModifier(url => {
    // The manifest check below excludes authored blob: URLs. Any blob: here was
    // created by GLTFLoader for an embedded bufferView; never allow a network URL.
    if (!/^(blob:|data:)/i.test(url)) throw Error('GLB 引用了外部 URL');
    if (failed || signal.aborted) {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      throw Error('GLB 已取消加载');
    }
    return url;
  });
  manager.onError = url => {
    failed = true; // GLTFLoader otherwise resolves a broken texture as null.
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  };
  loader.register(p => {
    parser = p;
    for (const extension of p.json.extensionsRequired ?? []) {
      if (!supportedExtensions.has(extension) || !p.json.extensionsUsed?.includes(extension))
        throw Error(`GLB 需要不受支持的扩展：${extension}`);
    }
    for (const def of [...(p.json.buffers ?? []), ...(p.json.images ?? [])]) {
      if (def.uri !== undefined && !(typeof def.uri === 'string' && /^data:/i.test(def.uri)))
        throw Error('GLB 的缓冲与图片必须自包含，不能引用外部 URL');
    }
    return {name:'selfContainedAssets'};
  });
  const abort = () => manager.abort();
  signal.addEventListener('abort', abort, {once:true});
  try {
    signal.throwIfAborted();
    result = await loader.parseAsync(bytes, '');
    signal.throwIfAborted();
    if (failed || (await Promise.all(Object.values(parser.textureCache))).includes(null))
      throw Error('GLB 内嵌贴图解码失败');
    if (!result.scene?.isObject3D) throw Error('GLB 缺少可用场景');
    const {scene, scenes, animations} = result;
    return {scene, animations, dispose:() => disposeScenes(scenes)};
  } catch (error) {
    failed = true;
    abort();
    if (result) disposeScenes(result.scenes);
    else {
      // A different scene/animation may fail while an embedded bitmap is still
      // decoding. No scene reached the renderer, but each decoded bitmap needs closing.
      for (const pending of Object.values(parser?.sourceCache ?? {}))
        pending.then(texture => texture.image?.close?.(), () => {});
    }
    throw error;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function load(binding, kind, signal) {
  try {
    const response = await fetch(binding.url, {signal});
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    if (kind === 'model') return await loadModel(await response.arrayBuffer(), signal);
    return await loadImage(await response.blob(), signal);
  } catch (error) {
    signal.throwIfAborted();
    throw Error(`资源 ${binding.path} 加载失败：${error.message}`, {cause:error});
  }
}

function entryFor(binding) {
  if (typeof binding?.path !== 'string' || !binding.hash || typeof binding.hash !== 'string' ||
      !binding.url || typeof binding.url !== 'string') throw Error('浏览器资源绑定缺少 path、hash 或 url');
  const kind = assetKind(binding.path), key = `${kind}:${binding.hash}`;
  let entry = cache.get(key);
  if (!entry) {
    const controller = new AbortController();
    entry = {key, kind, controller, refs:0, asset:null};
    cache.set(key, entry);
    entry.ready = load(binding, kind, controller.signal).then(asset => {
      if (entry.refs) entry.asset = asset;
      else asset.dispose(); // Decoding completed after the last holder left.
    });
    // A later invalid binding can reject prepare before it waits on the batch.
    entry.ready.catch(() => {});
  }
  return entry;
}

function release(entry) {
  if (--entry.refs) return;
  cache.delete(entry.key);
  entry.controller.abort();
  const asset = entry.asset;
  entry.asset = null;
  asset?.dispose();
}

function defer(resources, cleanup) {
  // A revoked/full resource owner may call cleanup and then throw.
  try { resources.defer(cleanup); }
  catch (error) { cleanup(); throw error; }
}

// Three r180 caches sampled-texture bindings with the node-builder state. Disposing a
// texture clears its sampler; a different asset version must not clone that cached sampler.
const materialSlots = new WeakMap();
const managedTextures = new WeakSet();
// A caller may put assets.texture(alias) straight into a material constructor. Discover
// these slots before the first draw and before speculative draws, never on ordinary ticks.
export function trackAssetMaterials(scene) {
  scene?.traverse(object => {
    for (const material of [object.material,object.overrideMaterial].flat()) {
      if (!material) continue;
      for (const [slot,value] of Object.entries(material)) {
        if (managedTextures.has(value)) trackTextureSlot(material,slot);
      }
    }
  });
}
function trackTextureSlot(material, slot) {
  let slots = materialSlots.get(material);
  if (!slots) {
    slots = new Set();
    materialSlots.set(material,slots);
    const baseKey = material.customProgramCacheKey;
    material.customProgramCacheKey = function () {
      let key = baseKey.call(this);
      for (const name of slots) key += `|asset:${name}:${this[name]?.uuid ?? ''}`;
      return key;
    };
  }
  slots.add(slot);
}

function instantiate({scene, animations}, resources) {
  const root = cloneSkeleton(scene), materials = new Map(), privateObjects = new Set();
  function materialFor(source) {
    if (!materials.has(source)) {
      const material = source.clone();
      for (const [slot,value] of Object.entries(material)) if (value?.isTexture) trackTextureSlot(material,slot);
      materials.set(source, material);
      privateObjects.add(material);
    }
    return materials.get(source);
  }
  function cleanup() {
    for (const object of privateObjects) object.dispose();
    privateObjects.clear();
  }
  try {
    root.traverse(node => {
      if (node.isSpotLight || node.isDirectionalLight) {
        // GLTFLoader r180 adds the -Z target first, before any authored children.
        // Three clones light.target separately from that child, even for reused light definitions.
        node.target = node.children[0];
      }
      if (node.isInstancedMesh) privateObjects.add(node);
      if (node.isSkinnedMesh) {
        // SkeletonUtils remaps the bones; Skeleton.clone() shares the inverse matrices.
        node.skeleton.boneInverses = node.skeleton.boneInverses.map(matrix => matrix.clone());
        privateObjects.add(node.skeleton);
      }
      if (node.material) node.material = Array.isArray(node.material) ? node.material.map(materialFor) : materialFor(node.material);
    });
    root.animations = animations.map(clip => clip.clone());
    if (animations.length) {
      // GLTFLoader addresses unnamed animation targets by their original UUID.
      // Parallel traversal of a SkeletonUtils clone preserves child order.
      const sourceNodes = [], cloneIds = new Map();
      scene.traverse(node => sourceNodes.push(node));
      let index = 0;
      root.traverse(node => {
        const source = sourceNodes[index++];
        if (!source.name) cloneIds.set(source.uuid, node.uuid);
      });
      for (const clip of root.animations) for (const track of clip.tracks) {
        const dot = track.name.lastIndexOf('.'), id = cloneIds.get(track.name.slice(0, dot));
        if (id) track.name = id + track.name.slice(dot);
      }
    }
    resources.defer(cleanup);
    return root;
  } catch (error) { cleanup(); throw error; }
}

function bind(ownerId, aliases, resources) {
  const held = new Set(aliases.values());
  for (const entry of held) entry.refs++;
  let open = true;
  defer(resources, () => {
    if (!open) return;
    open = false;
    for (const entry of held) release(entry);
  });
  function get(alias, kind) {
    if (!open) throw Error(`资源使用者 ${ownerId} 已释放`);
    const entry = aliases.get(alias);
    if (!entry) throw Error(`资源使用者 ${ownerId} 未绑定别名 ${alias}`);
    if (entry.kind !== kind) throw Error(`资源 ${ownerId}.${alias} 的类型应为 ${kind}`);
    return entry.asset;
  }
  return Object.freeze({
    model:alias => instantiate(get(alias, 'model'), resources),
    image:alias => get(alias, 'image').image,
    texture:alias => get(alias, 'image').texture,
    bindTexture(alias, material, slot = 'map') {
      const texture = get(alias, 'image').texture;
      trackTextureSlot(material,slot);
      material[slot] = texture;
      material.needsUpdate = true;
    },
  });
}

/** Prepare once per offer. Bind to the consuming part's own resources before commit.
 * Each consumer can synchronously access its aliases until its own scope closes.
 * With onlyAlias, lease just that binding (for independently replaceable material slots).
 * Geometry, textures and image pixels are shared and owned by the cache. */
export async function prepareAssets(bindings, scope) {
  const {signal, resources} = scope;
  signal.throwIfAborted();
  const owners = new Map(), entries = new Set();
  let open = true, cancelWait;
  function close() {
    if (!open) return;
    open = false;
    signal.removeEventListener('abort', close);
    cancelWait?.(signal.reason ?? Error('资源准备已取消'));
    for (const entry of entries) release(entry);
    entries.clear();
    owners.clear();
  }
  try {
    for (const [ownerId, bindingsForOwner] of Object.entries(bindings ?? {})) {
      const aliases = new Map();
      for (const [alias, binding] of Object.entries(bindingsForOwner)) {
        const entry = entryFor(binding);
        if (!entries.has(entry)) { entries.add(entry); entry.refs++; }
        aliases.set(alias, entry);
      }
      owners.set(ownerId, aliases);
    }
    defer(resources, close);
    signal.addEventListener('abort', close, {once:true});
    await Promise.race([
      Promise.all(Array.from(entries, entry => entry.ready)),
      new Promise((_, reject) => { cancelWait = reject; }),
    ]);
    signal.throwIfAborted();
    return (ownerId, consumerResources, onlyAlias) => {
      if (!open) throw Error('资源准备作用域已释放');
      const aliases = owners.get(ownerId) ?? new Map();
      if (onlyAlias === undefined) return bind(ownerId, aliases, consumerResources);
      if (!aliases.has(onlyAlias)) throw Error(`资源使用者 ${ownerId} 未绑定别名 ${onlyAlias}`);
      return bind(ownerId, new Map([[onlyAlias, aliases.get(onlyAlias)]]), consumerResources);
    };
  } catch (error) { close(); throw error; }
  finally { cancelWait = null; }
}
