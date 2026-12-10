import {constants} from 'node:fs';
import {lstat, open, realpath} from 'node:fs/promises';
import path from 'node:path';
import {sourceHash} from './publication.mjs';

const manifest = 'render-assets.json';
const fileLimit = 32 * 1024 * 1024, totalLimit = 64 * 1024 * 1024;
const types = new Map(Object.entries({glb:'model/gltf-binary', png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp'}));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const utf8 = new TextDecoder('utf-8', {fatal:true});
const stamp = info => `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
const retry = Symbol('assets changed during read');

function extension(name) { return path.posix.extname(name).slice(1).toLowerCase(); }
function checkPath(name) {
  if (typeof name !== 'string' || name.length > 512 || !types.has(extension(name)) ||
      /[\\:%?#<>"|*\x00-\x1f\x7f]/.test(name) || name.split('/').some(part =>
        !part || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)))
    throw Error(`资源路径需要项目内的 GLB/PNG/JPEG/WebP 文件：${String(name).slice(0, 512)}`);
}
function parseManifest(bytes) {
  const config = JSON.parse(utf8.decode(bytes));
  if (!object(config)) throw Error(`${manifest} 需要 owner 到绑定表的映射`);
  const bindings = [], paths = new Set();
  for (const owner of Object.keys(config).sort()) {
    if (!owner || !object(config[owner])) throw Error(`无效的资源 owner：${owner}`);
    for (const alias of Object.keys(config[owner]).sort()) {
      if (!alias || bindings.length >= 256) throw Error('资源别名不能为空，绑定最多 256 项');
      const name = config[owner][alias]; checkPath(name);
      bindings.push({owner, alias, name}); paths.add(name);
    }
  }
  return {owners:Object.keys(config), bindings, paths:[...paths]};
}

// Walk each component from the canonical project root; never resolve a request URL onto disk.
async function inspect(root, name) {
  let current = root, info;
  try {
    for (const segment of name.split('/')) {
      current = path.join(current, segment);
      info = await lstat(current, {bigint:true});
      if (info.isSymbolicLink()) throw Error('不允许符号链接');
    }
    if (!info.isFile()) throw Error('需要普通文件');
    if (path.relative(current, await realpath(current))) throw Error('资源路径经过符号链接');
    return {current, size:Number(info.size), stamp:stamp(info)};
  } catch (e) {
    const reason = e.code ?? e.message;
    return {stamp:`error:${reason}`, missing:e.code === 'ENOENT', error:`${name}：${reason}`};
  }
}
async function boundedRead(info, limit, name) {
  if (info.error) throw Error(info.error);
  if (info.size > limit) throw Error(`${name} 超限：${info.size} / ${limit} 字节`);
  const handle = await open(info.current, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat({bigint:true});
    if (!opened.isFile() || stamp(opened) !== info.stamp) throw retry;
    const bytes = Buffer.allocUnsafe(info.size);
    for (let offset = 0; offset < bytes.length;) {
      const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw retry;
      offset += bytesRead;
    }
    if (stamp(await handle.stat({bigint:true})) !== info.stamp) throw retry;
    return bytes;
  } finally { await handle.close(); }
}

function validateBytes(bytes, ext) {
  const text = (start, end) => bytes.toString('latin1', start, end);
  if (ext === 'glb') {
    if (bytes.length < 20 || text(0, 4) !== 'glTF' || bytes.readUInt32LE(4) !== 2 ||
        bytes.readUInt32LE(8) !== bytes.length || text(16, 20) !== 'JSON') throw Error('无效的 GLB 2 文件头');
    const length = bytes.readUInt32LE(12);
    if (!length || length % 4 || length > bytes.length - 20) throw Error('无效的 GLB JSON 块');
    const jsonEnd = 20 + length;
    for (let offset = jsonEnd; offset < bytes.length;) {
      if (offset + 8 > bytes.length) throw Error('GLB 块头截断');
      const size = bytes.readUInt32LE(offset), type = text(offset + 4, offset + 8);
      if (size % 4 || size > bytes.length - offset - 8 || type === 'JSON' || (type === 'BIN\0' && offset !== jsonEnd))
        throw Error('无效的 GLB 块');
      offset += 8 + size;
    }
    const gltf = JSON.parse(utf8.decode(bytes.subarray(20, jsonEnd)));
    if (gltf?.asset?.version !== '2.0') throw Error('需要 glTF 2.0');
    for (const records of [gltf.buffers, gltf.images]) {
      if (records !== undefined && !Array.isArray(records)) throw Error('无效的 GLB 资源表');
      for (const item of records ?? []) {
        if (item.uri !== undefined && !(typeof item.uri === 'string' && /^data:(application\/(?:octet-stream|gltf-buffer)|image\/(?:png|jpeg|webp));base64,/i.test(item.uri)))
          throw Error('GLB 仅支持内嵌数据，不能引用外部 URI');
      }
    }
  } else if (ext === 'png' ? text(0, 8) !== '\x89PNG\r\n\x1a\n' :
    ext === 'webp' ? text(0, 4) !== 'RIFF' || text(8, 12) !== 'WEBP' : text(0, 3) !== '\xff\xd8\xff') {
    throw Error(`无效的 ${ext.toUpperCase()} 文件头`);
  }
}

async function readAsset(info, name) {
  const ext = extension(name), bytes = await boundedRead(info, fileLimit, name);
  const hash = sourceHash(bytes);
  try { validateBytes(bytes, ext); }
  catch (e) {
    return {stamp:info.stamp, error:Object.assign(Error(`${name}：${e.message}`), {assetHash:hash})};
  }
  return {stamp:info.stamp, bytes, type:types.get(ext), descriptor:{path:name, hash, url:`/render-assets/${hash}.${ext}`}};
}

export async function createProjectAssets(directory) {
  const root = await realpath(directory);
  let previous = new Map();
  async function read() {
    const config = await inspect(root, manifest);
    if (config.missing) { previous.clear(); return; }
    const plan = parseManifest(await boundedRead(config, 64 * 1024, manifest));
    const inspectPaths = () => Promise.all(plan.paths.map(name => inspect(root, name)));
    const before = await inspectPaths(), next = new Map(), files = new Map();
    let failure;
    try {
      let total = 0;
      for (const [i, name] of plan.paths.entries()) {
        const info = before[i];
        if (info.error) throw Error(info.error);
        total += info.size;
        if (total > totalLimit) throw Error(`绑定资源超过 ${totalLimit} 字节`);
        let file = previous.get(name);
        if (file?.stamp !== info.stamp) file = await readAsset(info, name);
        next.set(name, file);
        if (file.error) throw file.error;
        const url = file.descriptor.url, duplicate = files.get(url);
        if (duplicate && duplicate.bytes !== file.bytes && !duplicate.bytes.equals(file.bytes)) throw Error('资源内容哈希冲突');
        files.set(url, file);
      }
    } catch (e) { failure = e; }
    const after = await inspectPaths();
    if (failure === retry || before.some((info, i) => info.stamp !== after[i].stamp)) throw retry;
    // Keep only entries inspected in this stable batch, including a rejected file's diagnostic.
    previous = next;
    if (failure) throw failure;
    const assets = Object.create(null);
    for (const {owner, alias, name} of plan.bindings) {
      (assets[owner] ??= Object.create(null))[alias] = next.get(name).descriptor;
    }
    return {owners:plan.owners, assets, files};
  }
  return {read, retry};
}

export function bindProjectAssets(sourceVersion, parts, publication) {
  const offer = parts ? {hash:sourceVersion, parts} : {hash:sourceVersion};
  if (!publication) return offer;
  const {owners, assets} = publication;
  for (const owner of owners) if (owner !== '$root' && !Object.hasOwn(parts?.entries ?? {}, owner))
    throw Error(`未知资源 owner：${owner}`);
  if (!Object.keys(assets).length) return offer;
  if (parts) {
    const version = (owner, base) => Object.hasOwn(assets, owner) ? sourceHash(JSON.stringify([base, assets[owner]])) : base;
    offer.parts = {root:version('$root', parts.root), entries:Object.fromEntries(
      Object.entries(parts.entries).map(([owner, base]) => [owner, version(owner, base)]))};
  }
  offer.sourceHash = sourceVersion;
  offer.assets = assets;
  offer.hash = sourceHash(JSON.stringify([sourceVersion, assets]));
  return offer;
}
